import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { ServiceError } from "../service.js";
import { BIO_MAX, BODY_MAX, DISPLAY_NAME_MAX, type FeedTab, type SocialService } from "./service.js";
import { postShareHtml, postShareImage } from "./page.js";

export interface SocialRouteOpts {
  social: SocialService;
  origin: string;
  /** The signed-in wallet, or undefined. Never throws for a missing or bad token. */
  viewer: (req: FastifyRequest) => Promise<string | undefined>;
}

const ID_RE = /^[A-Za-z0-9_.:-]{1,96}$/;
const id = z.string().regex(ID_RE);
const TABS = ["for-you", "following", "funded", "challenges"] as const;

const postBody = z.object({
  body: z.string().max(BODY_MAX * 2).optional(),
  card: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("trade"), accountId: id, id }).strict(),
      z.object({ kind: z.literal("payout"), id }).strict(),
      z.object({ kind: z.literal("live_trade"), challengeId: id, symbol: z.string().min(1).max(24) }).strict(),
    ])
    .optional(),
  parentId: id.optional(),
}).strict();
const meBody = z.object({
  handle: z.string().max(40).optional(),
  displayName: z.string().max(DISPLAY_NAME_MAX * 2).nullable().optional(),
  bio: z.string().max(BIO_MAX * 2).nullable().optional(),
  avatar: z.string().max(200_000).nullable().optional(),
}).strict();
const viewsBody = z.object({ ids: z.array(id).min(1).max(50) }).strict();
const hideBody = z.object({ hidden: z.boolean().default(true) }).strict();

export function registerSocialRoutes(app: FastifyInstance, opts: SocialRouteOpts) {
  const s = opts.social;
  const signedIn = async (req: FastifyRequest): Promise<string> => {
    const w = await opts.viewer(req);
    if (!w) throw new ServiceError(401, "unauthorized", "Sign in to use Garuda Social");
    return w;
  };
  const cursor = (req: FastifyRequest) => (req.query as { cursor?: string } | undefined)?.cursor;
  const noStore = (reply: FastifyReply) => reply.header("cache-control", "no-store");

  app.get<{ Querystring: { tab?: string; cursor?: string } }>("/social/feed", async (req, reply) => {
    const tab = (req.query.tab ?? "for-you") as FeedTab;
    if (!TABS.includes(tab)) throw new ServiceError(400, "invalid_tab", `tab is one of ${TABS.join(", ")}`);
    noStore(reply);
    return s.feed(tab, await opts.viewer(req), req.query.cursor);
  });

  app.post("/social/posts", async (req, reply) => {
    const wallet = await signedIn(req);
    const body = postBody.parse(req.body ?? {});
    return reply.status(201).send(await s.createPost(wallet, body));
  });
  app.post("/social/posts/views", async (req) => {
    const body = viewsBody.parse(req.body ?? {});
    return s.recordViews((await opts.viewer(req)) ?? `ip:${req.ip}`, body.ids);
  });
  app.get<{ Params: { id: string } }>("/social/posts/:id", async (req, reply) => {
    noStore(reply);
    return s.getPost(id.parse(req.params.id), await opts.viewer(req));
  });
  app.delete<{ Params: { id: string } }>("/social/posts/:id", async (req) => s.deletePost(await signedIn(req), id.parse(req.params.id)));

  for (const kind of ["like", "repost", "bookmark"] as const) {
    app.post<{ Params: { id: string } }>(`/social/posts/:id/${kind}`, async (req) => s.react(await signedIn(req), kind, id.parse(req.params.id), true));
    app.delete<{ Params: { id: string } }>(`/social/posts/:id/${kind}`, async (req) => s.react(await signedIn(req), kind, id.parse(req.params.id), false));
  }

  app.get("/social/bookmarks", async (req, reply) => {
    noStore(reply);
    return s.bookmarks(await signedIn(req), cursor(req));
  });

  app.get("/social/me", async (req, reply) => {
    noStore(reply);
    return s.me(await signedIn(req));
  });
  app.post("/social/me", { bodyLimit: 220_000 }, async (req) => s.updateMe(await signedIn(req), meBody.parse(req.body ?? {})));
  app.get<{ Params: { handle: string } }>("/social/avatars/:handle", async (req, reply) => {
    const image = await s.avatarImage(req.params.handle);
    if (!image) throw new ServiceError(404, "not_found", "No profile photo");
    return reply
      .header("content-type", image.mime)
      .header("cache-control", "public, max-age=60")
      .header("x-content-type-options", "nosniff")
      .header("content-security-policy", "default-src 'none'; sandbox")
      .send(image.bytes);
  });
  app.get("/social/me/attachable", async (req, reply) => {
    noStore(reply);
    return s.attachable(await signedIn(req));
  });

  app.get<{ Params: { handle: string } }>("/social/profiles/:handle", async (req, reply) => {
    noStore(reply);
    return s.profile(req.params.handle, await opts.viewer(req));
  });
  app.get<{ Params: { handle: string } }>("/social/profiles/:handle/posts", async (req) => s.profilePosts(req.params.handle, await opts.viewer(req), cursor(req)));
  app.get<{ Params: { handle: string } }>("/social/profiles/:handle/trades", async (req) => s.profileTrades(req.params.handle));
  app.get<{ Params: { handle: string } }>("/social/profiles/:handle/payouts", async (req) => s.profilePayouts(req.params.handle));
  app.get<{ Params: { handle: string } }>("/social/profiles/:handle/followers", async (req) => s.followList(req.params.handle, "followers"));
  app.get<{ Params: { handle: string } }>("/social/profiles/:handle/following", async (req) => s.followList(req.params.handle, "following"));

  app.post<{ Params: { handle: string } }>("/social/follows/:handle", async (req) => s.follow(await signedIn(req), req.params.handle, true));
  app.delete<{ Params: { handle: string } }>("/social/follows/:handle", async (req) => s.follow(await signedIn(req), req.params.handle, false));

  app.get<{ Querystring: { q?: string } }>("/social/search", async (req) => s.search(String(req.query.q ?? "").slice(0, 40)));

  app.get("/social/notifications", async (req, reply) => {
    noStore(reply);
    return s.notifications(await signedIn(req), cursor(req));
  });
  app.post("/social/notifications/read", async (req) => s.markNotificationsRead(await signedIn(req)));

  // Link previews for X and Farcaster. The app never posts anywhere: people share with intent links.
  app.get<{ Params: { id: string } }>("/social/share/:id", async (req, reply) => {
    const pid = id.safeParse(req.params.id);
    const post = pid.success ? await s.publicPost(pid.data) : undefined;
    return reply.header("content-type", "text/html; charset=utf-8").header("cache-control", "public, max-age=60").send(postShareHtml(opts.origin, pid.success ? pid.data : "gone", post));
  });
  app.get<{ Params: { file: string } }>("/social/og/post/:file", async (req, reply) => {
    const raw = req.params.file.replace(/\.png$/, "");
    const pid = id.safeParse(raw);
    const post = pid.success ? await s.publicPost(pid.data) : undefined;
    return reply.header("content-type", "image/png").header("cache-control", "public, max-age=60").send(postShareImage(post));
  });

  // Moderation. /admin/* is behind the admin token or an allowlisted admin wallet (app.ts).
  app.post<{ Params: { id: string } }>("/admin/social/posts/:id/hide", async (req) => {
    const body = hideBody.parse(req.body ?? {});
    return s.hidePost(id.parse(req.params.id), body.hidden);
  });
}

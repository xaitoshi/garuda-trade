import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { FundedLivePort } from "../funded-live-port.js";
import type { Payout, PayoutService } from "../payouts.js";
import { ServiceError, type ChallengeService } from "../service.js";
import {
  findTrade,
  homeView,
  payoutCard,
  progressCard,
  traderSnapshot,
  weekBoard,
  type VenueFill,
} from "./cards.js";
import { InMemoryTraderStore, normalizeHandle, toPublicHandle, type TraderStore } from "./handles.js";
import { CAST_SHARE_PATH, FARCASTER_OWNER, HOSTED_MANIFEST_URL, WEBHOOK_PATH, miniappOrigin } from "./manifest.js";
import { InMemoryNotificationStore, acceptWebhook, type NotificationStore } from "./notifications.js";
import {
  homeHtml,
  homeShare,
  iconPng,
  leaderboardHtml,
  leaderboardShare,
  payoutHtml,
  payoutShare,
  progressHtml,
  progressShare,
  shareCastImage,
  shareHtml,
  splashPng,
  startHtml,
  startShare,
  tradeHtml,
  tradeShare,
  traderHtml,
  traderShare,
} from "./page.js";

const ID_RE = /^[A-Za-z0-9_.:-]{1,96}$/;

export interface FarcasterRouteOpts {
  service: ChallengeService;
  payouts?: PayoutService;
  fundedLive?: FundedLivePort;
  traders?: TraderStore;
  origin?: string;
  now: () => number;
  auth: boolean;
  buyer: (req: FastifyRequest, bodyWallet?: string) => string;
  venueFills?: (challengeId: string) => Promise<VenueFill[]>;
  notifications?: NotificationStore;
}

const wantsJson = (req: FastifyRequest) => {
  const accept = req.headers.accept ?? "";
  const format = (req.query as { format?: string } | undefined)?.format;
  return accept.includes("application/json") || format === "json";
};

const png = (reply: FastifyReply, body: Buffer) => reply.header("content-type", "image/png").header("cache-control", "public, max-age=60").send(body);

export function registerFarcasterRoutes(app: FastifyInstance, opts: FarcasterRouteOpts) {
  const traders = opts.traders ?? new InMemoryTraderStore();
  const notifications = opts.notifications ?? new InMemoryNotificationStore();
  const origin = miniappOrigin({ GARUDA_PUBLIC_URL: opts.origin });
  const venues = async (id: string): Promise<VenueFill[]> => {
    if (opts.venueFills) return opts.venueFills(id);
    if (opts.fundedLive) return opts.fundedLive.publicFills(id);
    return [];
  };
  const challenges = () => opts.service.store.list();
  const payoutRows = async (): Promise<Payout[] | null> => (opts.payouts ? opts.payouts.list({}) : null);

  async function readPayout(id: string): Promise<Payout | undefined> {
    if (!opts.payouts) return undefined;
    try {
      return await opts.payouts.get(id);
    } catch (e) {
      if (e instanceof ServiceError && e.status === 404) return undefined;
      throw e;
    }
  }

  app.get("/.well-known/farcaster.json", async (_req, reply) => reply.code(307).header("location", HOSTED_MANIFEST_URL).send());

  app.post(WEBHOOK_PATH, async (req, reply) => {
    const type = String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
    if (type !== "application/json") throw new ServiceError(415, "unsupported_media_type", "Unsupported Media Type");
    await acceptWebhook(req.body, notifications, opts.now());
    return reply.status(200).send({ ok: true });
  });

  app.get("/m/icon.png", async (_req, reply) => png(reply, iconPng()));
  app.get("/m/splash.png", async (_req, reply) => png(reply, splashPng()));
  app.get("/m/og/home.png", async (_req, reply) => png(reply, homeShare()));
  app.get("/m/og/leaderboard.png", async (_req, reply) => png(reply, leaderboardShare(weekBoard(await challenges(), opts.now()).rows)));
  app.get("/m/og/start.png", async (_req, reply) => png(reply, startShare()));
  app.get("/m/og/share.png", async (_req, reply) => png(reply, shareCastImage()));

  app.get<{ Params: { file: string } }>("/m/og/trade/:file", async (req, reply) => {
    const id = decodeURIComponent(req.params.file).replace(/\.png$/, "");
    const list = await challenges();
    const venueMap = new Map<string, VenueFill[]>();
    if (ID_RE.test(id)) {
      for (const c of list) {
        if (c.account.fills.some((f) => f.id === id)) venueMap.set(c.id, await venues(c.id));
      }
    }
    const trade = ID_RE.test(id) ? findTrade(list, id, (cid) => venueMap.get(cid) ?? []) : undefined;
    return png(reply, tradeShare(trade));
  });

  app.get<{ Params: { file: string } }>("/m/og/trader/:file", async (req, reply) => {
    const handle = decodeURIComponent(req.params.file).replace(/\.png$/, "").toLowerCase();
    const profile = await traders.getByHandle(handle);
    const trader = profile ? traderSnapshot(profile, await challenges(), await payoutRows(), origin) : undefined;
    return png(reply, traderShare(trader));
  });
  app.get<{ Params: { file: string } }>("/m/og/payout/:file", async (req, reply) => {
    const id = decodeURIComponent(req.params.file).replace(/\.png$/, "");
    const row = ID_RE.test(id) ? await readPayout(id) : undefined;
    return png(reply, payoutShare(row ? payoutCard(row, await challenges()) : undefined));
  });
  app.get<{ Params: { file: string } }>("/m/og/challenge/:file", async (req, reply) => {
    const id = decodeURIComponent(req.params.file).replace(/\.png$/, "");
    const ch = ID_RE.test(id) ? (await challenges()).find((c) => c.id === id) : undefined;
    return png(reply, progressShare(ch ? progressCard(ch) : undefined));
  });

  app.get("/m", async (req, reply) => {
    if (wantsJson(req)) return { ...homeView(), owner: { username: FARCASTER_OWNER.username, fid: FARCASTER_OWNER.fid } };
    return reply.type("text/html; charset=utf-8").send(homeHtml(origin));
  });

  app.get("/m/leaderboard", async (req, reply) => {
    const board = weekBoard(await challenges(), opts.now());
    if (wantsJson(req)) {
      return {
        screen: "leaderboard",
        title: "This week by R",
        note: "Rolling 7 days. Sum of R on closed trades that have a stored stop. A trade with no stop is left out. It is not scored as zero.",
        from: board.from,
        to: board.to,
        rows: board.rows,
      };
    }
    return reply.type("text/html; charset=utf-8").send(leaderboardHtml(origin, board.from, board.rows));
  });

  app.get("/m/start", async (req, reply) => {
    if (wantsJson(req)) {
      return {
        screen: "start",
        title: "Start a challenge",
        note: "USDC checkout is the same flow as garuda.markets. The Farcaster Solana wallet is off unless this web build sets VITE_FARCASTER_WALLET=1.",
        owner: { username: FARCASTER_OWNER.username, fid: FARCASTER_OWNER.fid },
      };
    }
    return reply.type("text/html; charset=utf-8").send(startHtml(origin));
  });

  app.get(CAST_SHARE_PATH, async (req, reply) => {
    const q = req.query as { castHash?: string; castFid?: string };
    const hash = typeof q.castHash === "string" ? q.castHash.slice(0, 80) : undefined;
    const fid = typeof q.castFid === "string" && /^\d{1,12}$/.test(q.castFid) ? q.castFid : undefined;
    if (wantsJson(req)) return { screen: "share", title: "Shared to Garuda", home: "/m", castHash: hash ?? null, castFid: fid ?? null };
    return reply.type("text/html; charset=utf-8").send(shareHtml(origin, { hash, fid }));
  });

  app.get<{ Params: { id: string } }>("/m/trade/:id", async (req, reply) => {
    const id = req.params.id;
    if (!ID_RE.test(id)) return reply.status(404).type("text/html; charset=utf-8").send(tradeHtml(origin, id, undefined));
    const list = await challenges();
    const venueMap = new Map<string, VenueFill[]>();
    for (const c of list) {
      if (c.account.fills.some((f) => f.id === id)) venueMap.set(c.id, await venues(c.id));
    }
    const trade = findTrade(list, id, (cid) => venueMap.get(cid) ?? []);
    if (wantsJson(req)) return { screen: "trade", trade: trade ?? null };
    return reply.type("text/html; charset=utf-8").send(tradeHtml(origin, id, trade));
  });

  app.get<{ Params: { handle: string } }>("/m/trader/:handle", async (req, reply) => {
    let handle = "";
    try {
      handle = normalizeHandle(req.params.handle);
    } catch {
      const html = traderHtml(origin, req.params.handle, undefined);
      if (wantsJson(req)) return reply.status(404).send({ screen: "trader", trader: null });
      return reply.status(404).type("text/html; charset=utf-8").send(html);
    }
    const profile = await traders.getByHandle(handle);
    const trader = profile ? traderSnapshot(profile, await challenges(), await payoutRows(), origin) : undefined;
    if (wantsJson(req)) return { screen: "trader", trader: trader ?? null };
    return reply.type("text/html; charset=utf-8").send(traderHtml(origin, handle, trader));
  });

  app.get<{ Params: { id: string } }>("/m/payout/:id", async (req, reply) => {
    const id = req.params.id;
    const row = ID_RE.test(id) ? await readPayout(id) : undefined;
    const card = row ? payoutCard(row, await challenges()) : undefined;
    if (wantsJson(req)) return { screen: "payout", payout: card ?? null };
    return reply.type("text/html; charset=utf-8").send(payoutHtml(origin, id, card));
  });

  app.get<{ Params: { id: string } }>("/m/challenge/:id", async (req, reply) => {
    const id = req.params.id;
    const ch = ID_RE.test(id) ? (await challenges()).find((c) => c.id === id) : undefined;
    const card = ch ? progressCard(ch) : undefined;
    if (wantsJson(req)) return { screen: "progress", progress: card ?? null };
    return reply.type("text/html; charset=utf-8").send(progressHtml(origin, id, card));
  });

  const handleBody = z.object({
    handle: z.string(),
    fid: z.number().int().positive().max(2_000_000_000).nullable().optional(),
    wallet: z.string().min(32).max(64).optional(),
  });

  app.put("/account/handle", async (req) => {
    const body = handleBody.parse(req.body ?? {});
    const handle = normalizeHandle(body.handle);
    const wallet = opts.buyer(req, opts.auth ? undefined : body.wallet);
    const prev = await traders.getByWallet(wallet);
    const fid = body.fid === undefined ? (prev?.fid ?? null) : body.fid;
    const saved = await traders.put({ handle, wallet, fid, updatedAt: opts.now() });
    return toPublicHandle(saved);
  });
}

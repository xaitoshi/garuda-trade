import { randomUUID } from "node:crypto";
import type { Challenge } from "../store.js";
import type { Payout } from "../payouts.js";
import { RateLimiter } from "../rate-limit.js";
import { ServiceError } from "../service.js";
import type { VenueFill } from "../farcaster/cards.js";
import { normalizeHandle, type TraderStore } from "../farcaster/handles.js";
import { hydrateLiveTrade, liveTradeCard, payoutSocialCard, profileStats, tradeCard, tradeCards, type LiveTradeCard, type PayoutSocialCard, type ProfileStats, type SocialCard, type TradeCard } from "./cards.js";
import type { CardTag, NotificationKind, NotificationRow, PostRow, Reaction, SocialProfileRow, SocialStore } from "./store.js";
import { avatarUrl, parseAvatar } from "./avatar.js";

/**
 * Garuda Social, Phase 1 (docs/prd/garuda-social.md). Garuda-native only: every card is built from our own records.
 * The wallet is the internal key. Nothing returned from here carries a wallet: authors are handles.
 */

export const BODY_MAX = 500;
export const DISPLAY_NAME_MAX = 40;
export const BIO_MAX = 160;
export const MAX_LINKS = 2;
export const MAX_MENTIONS = 5;
export const PAGE_SIZE = 20;
const DUPLICATE_WINDOW_MS = 24 * 60 * 60 * 1000;
const FOR_YOU_POOL = 200;
const PER_AUTHOR_PER_PAGE = 2;

export type FeedTab = "for-you" | "following" | "funded" | "challenges";

export interface SocialLimits {
  posts: { limit: number; windowMs: number };
  actions: { limit: number; windowMs: number };
  views: { limit: number; windowMs: number };
}

export const DEFAULT_SOCIAL_LIMITS: SocialLimits = {
  posts: { limit: 10, windowMs: 10 * 60_000 },
  actions: { limit: 120, windowMs: 10 * 60_000 },
  views: { limit: 60, windowMs: 60_000 },
};

export interface SocialDeps {
  store: SocialStore;
  traders: TraderStore;
  /** Challenges of one wallet, or all when omitted. */
  challenges: (wallet?: string) => Promise<Challenge[]>;
  /** Null when this process has no payout ledger. */
  payouts: (wallet?: string) => Promise<Payout[] | null>;
  payout: (id: string) => Promise<Payout | undefined>;
  venues: (challengeId: string) => Promise<VenueFill[]>;
  now: () => number;
  origin: string;
  limits?: SocialLimits;
  newId?: () => string;
}

export interface AuthorView {
  handle: string;
  displayName: string | null;
  /** Public image path, or null when the trader has no profile photo. */
  avatarUrl: string | null;
  /** Has at least one paid (non-demo) Garuda account: the check mark. */
  verified: boolean;
  /** Largest active funded account: the orange Funded badge. */
  funded: { accountSize: number } | null;
}

export interface PostView {
  id: string;
  author: AuthorView;
  body: string;
  card: SocialCard | null;
  createdAt: number;
  parentId: string | null;
  replyTo: string | null;
  counts: { likes: number; replies: number; reposts: number; views: number };
  viewer: { liked: boolean; reposted: boolean; bookmarked: boolean; mine: boolean } | null;
  /** Set on feed items that appear because someone the viewer follows reposted them. */
  repostedBy?: string;
  shareUrl: string;
}

export interface FeedPage {
  tab: FeedTab | "bookmarks" | "profile";
  items: PostView[];
  nextCursor: string | null;
}

export interface ProfileView {
  handle: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl: string | null;
  joined: boolean;
  joinedAt: number | null;
  verified: boolean;
  funded: { accountSize: number; tier: string } | null;
  stats: ProfileStats;
  counts: { followers: number; following: number; posts: number };
  viewer: { following: boolean; self: boolean } | null;
  shareUrl: string;
}

export interface NotificationView {
  id: string;
  kind: NotificationKind;
  actor: string;
  postId: string | null;
  createdAt: number;
  read: boolean;
}

/** Fill ids are per account, so a trade is named by its account and fill. A payout id is global. */
export type CardInput = { kind: "trade"; accountId: string; id: string } | { kind: "payout"; id: string } | { kind: "live_trade"; challengeId: string; symbol: string };

/** An attachable trade: the card, plus where it comes from. Only the owner sees `source`. */
export type AttachableTrade = TradeCard & { source: { accountId: string; fillId: string } };
export type AttachableLiveTrade = LiveTradeCard & { source: { challengeId: string; symbol: string } };

const LINK_RE = /\bhttps?:\/\/\S+/gi;
const MENTION_RE = /(^|[^a-z0-9_@])@([a-z0-9_]{2,20})\b/gi;
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Strip control and direction-override characters, normalise newlines, cap blank lines at one. */
export function cleanBody(raw: string): string {
  return raw.replace(/\r\n?/g, "\n").replace(CONTROL_RE, "").replace(/\n{3,}/g, "\n\n").trim();
}

export function mentionsIn(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(MENTION_RE)) out.add(m[2]!.toLowerCase());
  return [...out];
}

export function linksIn(body: string): number {
  return (body.match(LINK_RE) ?? []).length;
}

const TRUST: Record<string, number> = { T1: 1.5, none: 1.0 };

/** PRD section 9. Age in hours. Trust: T1 card 1.5, no card 1.0 (T2 and T3 arrive in Phase 2). */
export function rankScore(p: Pick<PostRow, "likeCount" | "replyCount" | "repostCount" | "createdAt" | "card">, now: number): number {
  const trust = p.card ? TRUST[p.card.verification] ?? 1 : TRUST.none!;
  const ageH = Math.max(0, now - p.createdAt) / 3_600_000;
  return (trust * (1 + p.likeCount + 2 * p.replyCount + 3 * p.repostCount)) / Math.pow(ageH + 2, 1.5);
}

function parseCursor(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new ServiceError(400, "invalid_cursor", "cursor is not valid");
  return Math.floor(n);
}

export class SocialService {
  private readonly store: SocialStore;
  private readonly limits: SocialLimits;
  private readonly postLimiter: RateLimiter;
  private readonly actionLimiter: RateLimiter;
  private readonly viewLimiter: RateLimiter;
  private readonly seen = new Map<string, number>();
  private readonly newId: () => string;

  constructor(private readonly deps: SocialDeps) {
    this.store = deps.store;
    this.limits = deps.limits ?? DEFAULT_SOCIAL_LIMITS;
    this.postLimiter = new RateLimiter(this.limits.posts, deps.now);
    this.actionLimiter = new RateLimiter(this.limits.actions, deps.now);
    this.viewLimiter = new RateLimiter(this.limits.views, deps.now);
    this.newId = deps.newId ?? (() => randomUUID().replace(/-/g, "").slice(0, 20));
  }

  private gate(l: RateLimiter, key: string, scope: string) {
    const d = l.check(key);
    if (!d.allowed) {
      throw new ServiceError(429, "rate_limited", `Too many requests (${scope})`, { scope, retryAfterSeconds: Math.max(1, Math.ceil(d.resetMs / 1000)) });
    }
  }

  // ------------------------------------------------------------------ identity

  private async handleOf(wallet: string): Promise<string | undefined> {
    return (await this.deps.traders.getByWallet(wallet))?.handle;
  }

  private async walletOf(handle: string): Promise<string> {
    let h: string;
    try {
      h = normalizeHandle(handle.replace(/^@/, ""));
    } catch {
      throw new ServiceError(404, "profile_not_found", "No trader with that handle");
    }
    const t = await this.deps.traders.getByHandle(h);
    if (!t) throw new ServiceError(404, "profile_not_found", "No trader with that handle");
    return t.wallet;
  }

  /** The poster must have a handle and must have joined Social (which states that their Garuda stats become public). */
  private async requireMember(wallet: string): Promise<{ handle: string; profile: SocialProfileRow }> {
    const handle = await this.handleOf(wallet);
    const profile = await this.store.getProfile(wallet);
    if (!handle || !profile) throw new ServiceError(403, "handle_required", "Pick a handle to join Garuda Social first");
    return { handle, profile };
  }

  private async authorViews(wallets: string[]): Promise<Map<string, AuthorView>> {
    const out = new Map<string, AuthorView>();
    for (const w of new Set(wallets)) {
      const handle = await this.handleOf(w);
      if (!handle) continue;
      const profile = await this.store.getProfile(w);
      const mine = (await this.deps.challenges(w)).filter((c) => c.wallet === w && c.tier !== "demo");
      const funded = mine.filter((c) => c.stage === "funded" && c.lifecycle !== "archived").sort((a, b) => b.account.startingBalance - a.account.startingBalance)[0];
      out.set(w, { handle, displayName: profile?.displayName ?? null, avatarUrl: avatarUrl(handle, profile?.updatedAt, Boolean(profile?.avatarB64)), verified: mine.length > 0, funded: funded ? { accountSize: funded.account.startingBalance } : null });
    }
    return out;
  }

  private shareUrl(postId: string) {
    return `${this.deps.origin}/social/share/${encodeURIComponent(postId)}`;
  }

  private async views(rows: PostRow[], viewer: string | undefined, extra: Map<string, { repostedBy?: string }> = new Map()): Promise<PostView[]> {
    const parents = new Map<string, string>();
    for (const r of rows) {
      if (!r.parentId) continue;
      const p = await this.store.getPost(r.parentId);
      if (p) parents.set(r.id, p.author);
    }
    const authors = await this.authorViews([...rows.map((r) => r.author), ...parents.values()]);
    const ids = rows.map((r) => r.id);
    const [liked, reposted, bookmarked] = viewer
      ? await Promise.all((["like", "repost", "bookmark"] as Reaction[]).map((k) => this.store.reactedTo(k, viewer, ids)))
      : [new Set<string>(), new Set<string>(), new Set<string>()];
    const out: PostView[] = [];
    for (const r of rows) {
      const author = authors.get(r.author);
      if (!author) continue;
      const parentAuthor = parents.get(r.id);
      const x = extra.get(r.id);
      out.push({
        id: r.id,
        author,
        body: r.body,
        card: await this.hydrateCard(r),
        createdAt: r.createdAt,
        parentId: r.parentId,
        replyTo: parentAuthor ? authors.get(parentAuthor)?.handle ?? null : null,
        counts: { likes: r.likeCount, replies: r.replyCount, reposts: r.repostCount, views: r.viewCount },
        viewer: viewer ? { liked: liked!.has(r.id), reposted: reposted!.has(r.id), bookmarked: bookmarked!.has(r.id), mine: r.author === viewer } : null,
        ...(x?.repostedBy ? { repostedBy: x.repostedBy } : {}),
        shareUrl: this.shareUrl(r.id),
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ me

  async me(wallet: string) {
    const handle = (await this.handleOf(wallet)) ?? null;
    const profile = await this.store.getProfile(wallet);
    return {
      handle,
      displayName: profile?.displayName ?? null,
      bio: profile?.bio ?? null,
      avatarUrl: handle ? avatarUrl(handle, profile?.updatedAt, Boolean(profile?.avatarB64)) : null,
      joined: Boolean(profile && handle),
      unread: await this.store.unreadCount(wallet),
    };
  }

  /** Join Social or edit the profile. Setting a handle here is the same as PUT /account/handle. */
  async updateMe(wallet: string, input: { handle?: string; displayName?: string | null; bio?: string | null; avatar?: string | null }) {
    this.gate(this.actionLimiter, wallet, "social");
    if (input.handle !== undefined) {
      const handle = normalizeHandle(input.handle);
      const prev = await this.deps.traders.getByWallet(wallet);
      if (prev?.handle !== handle) await this.deps.traders.put({ handle, wallet, fid: prev?.fid ?? null, updatedAt: this.deps.now() });
    }
    if (!(await this.handleOf(wallet))) throw new ServiceError(400, "handle_required", "Pick a handle first");
    const prev = await this.store.getProfile(wallet);
    const clean = (v: string | null | undefined, max: number, fallback: string | null) => {
      if (v === undefined) return fallback;
      if (v === null) return null;
      const s = cleanBody(v).replace(/\n/g, " ");
      if (s.length > max) throw new ServiceError(400, "too_long", `Keep it under ${max} characters`);
      return s || null;
    };
    const t = this.deps.now();
    let avatarMime = prev?.avatarMime ?? null;
    let avatarB64 = prev?.avatarB64 ?? null;
    if (input.avatar === null) {
      avatarMime = null;
      avatarB64 = null;
    } else if (input.avatar !== undefined) {
      const image = parseAvatar(input.avatar);
      avatarMime = image.mime;
      avatarB64 = image.bytes.toString("base64");
    }
    await this.store.putProfile({
      wallet,
      displayName: clean(input.displayName, DISPLAY_NAME_MAX, prev?.displayName ?? null),
      bio: clean(input.bio, BIO_MAX, prev?.bio ?? null),
      avatarMime,
      avatarB64,
      createdAt: prev?.createdAt ?? t,
      updatedAt: t,
    });
    return this.me(wallet);
  }

  async avatarImage(handle: string): Promise<{ mime: string; bytes: Buffer } | undefined> {
    const wallet = await this.walletOf(handle);
    const profile = await this.store.getProfile(wallet);
    if (!profile?.avatarB64 || !profile.avatarMime) return undefined;
    return { mime: profile.avatarMime, bytes: Buffer.from(profile.avatarB64, "base64") };
  }

  /** The viewer's own closed trades, open positions, and paid payouts, ready to attach. */
  async attachable(wallet: string): Promise<{ trades: AttachableTrade[]; liveTrades: AttachableLiveTrade[]; payouts: PayoutSocialCard[] }> {
    const mine = (await this.deps.challenges(wallet)).filter((c) => c.wallet === wallet && c.tier !== "demo");
    const trades: AttachableTrade[] = [];
    const liveTrades: AttachableLiveTrade[] = [];
    for (const c of mine) {
      const venues = await this.deps.venues(c.id);
      for (const f of c.account.fills) {
        const card = tradeCard(c, f, venues);
        if (card) trades.push({ ...card, source: { accountId: c.id, fillId: f.id } });
      }
      for (const symbol of c.account.positions.keys()) {
        const card = liveTradeCard(c, symbol);
        if (card) liveTrades.push({ ...card, source: { challengeId: c.id, symbol } });
      }
    }
    trades.sort((a, b) => b.ts - a.ts);
    trades.splice(50);
    liveTrades.sort((a, b) => b.openedAt - a.openedAt);
    const payouts = await this.payoutCards(wallet, mine);
    return { trades, liveTrades, payouts };
  }

  private async hydrateCard(row: PostRow): Promise<SocialCard | null> {
    if (!row.card || row.card.kind !== "live_trade") return row.card;
    const id = row.liveChallengeId;
    const all = id ? await this.deps.challenges() : [];
    const challenge = id ? all.find((c) => c.id === id) : undefined;
    return hydrateLiveTrade(row.card, challenge, id);
  }

  private async venueMap(challenges: Challenge[]) {
    const m = new Map<string, VenueFill[]>();
    for (const c of challenges) if (c.tier !== "demo" && c.account.fills.length > 0) m.set(c.id, await this.deps.venues(c.id));
    return m;
  }

  private async payoutCards(wallet: string, challenges: Challenge[]): Promise<PayoutSocialCard[]> {
    const rows = (await this.deps.payouts(wallet)) ?? [];
    const byId = new Map(challenges.filter((c) => c.wallet === wallet).map((c) => [c.id, c]));
    const out: PayoutSocialCard[] = [];
    for (const p of rows) {
      const c = byId.get(p.challengeId);
      const card = c && payoutSocialCard(p, c);
      if (card) out.push(card);
    }
    return out.sort((a, b) => b.paidAt - a.paidAt);
  }

  private async buildCard(wallet: string, input: CardInput): Promise<{ card: SocialCard; tag: CardTag; ref: string; liveChallengeId: string | null; liveSymbol: string | null }> {
    const mine = (await this.deps.challenges(wallet)).filter((c) => c.wallet === wallet);
    if (input.kind === "live_trade") {
      const c = mine.find((x) => x.id === input.challengeId);
      const card = c && c.tier !== "demo" ? liveTradeCard(c, input.symbol) : undefined;
      if (c && card) {
        return { card, tag: c.stage === "funded" ? "funded" : "challenge", ref: `live:${c.id}:${input.symbol}:${card.openedAt}`, liveChallengeId: c.id, liveSymbol: input.symbol };
      }
      throw new ServiceError(404, "live_trade_not_found", "No open position with that symbol on your Garuda accounts");
    }
    if (input.kind === "trade") {
      const c = mine.find((x) => x.id === input.accountId);
      const fill = c?.account.fills.find((f) => f.id === input.id);
      const card = c && fill ? tradeCard(c, fill, await this.deps.venues(c.id)) : undefined;
      if (c && card) return { card, tag: c.stage === "funded" ? "funded" : "challenge", ref: `trade:${c.id}:${input.id}`, liveChallengeId: null, liveSymbol: null };
      throw new ServiceError(404, "trade_not_found", "No closed trade with that id on your Garuda accounts");
    }
    const p = await this.deps.payout(input.id);
    const c = p && mine.find((x) => x.id === p.challengeId);
    const card = p && c ? payoutSocialCard(p, c) : undefined;
    if (!card) throw new ServiceError(404, "payout_not_found", "No paid payout with that id on your Garuda accounts");
    return { card, tag: "funded", ref: `payout:${input.id}`, liveChallengeId: null, liveSymbol: null };
  }

  // ------------------------------------------------------------------ posts

  async createPost(wallet: string, input: { body?: string; card?: CardInput; parentId?: string }): Promise<PostView> {
    const { handle } = await this.requireMember(wallet);
    const body = cleanBody(input.body ?? "");
    if (body.length > BODY_MAX) throw new ServiceError(400, "body_too_long", `Posts are at most ${BODY_MAX} characters`);
    if (body.length === 0 && !input.card) throw new ServiceError(400, "body_required", "Write something or attach a trade");
    if (linksIn(body) > MAX_LINKS) throw new ServiceError(400, "too_many_links", `At most ${MAX_LINKS} links per post`);
    const mentions = mentionsIn(body).filter((m) => m !== handle);
    if (mentions.length > MAX_MENTIONS) throw new ServiceError(400, "too_many_mentions", `At most ${MAX_MENTIONS} mentions per post`);
    let parent: PostRow | undefined;
    if (input.parentId !== undefined) {
      parent = await this.store.getPost(input.parentId);
      if (!parent || parent.deletedAt !== null || parent.hiddenAt !== null) throw new ServiceError(404, "post_not_found", "That post is gone");
    }
    const t = this.deps.now();
    if (body.length > 0 && (await this.store.findRecentDuplicate(wallet, body, t - DUPLICATE_WINDOW_MS))) {
      throw new ServiceError(409, "duplicate_post", "You already posted that");
    }
    const built = input.card ? await this.buildCard(wallet, input.card) : undefined;
    if (built && (await this.store.findByCardRef(wallet, built.ref))) throw new ServiceError(409, "card_already_posted", "You already shared that card");
    this.gate(this.postLimiter, wallet, "posts");
    const row: PostRow = {
      id: this.newId(),
      author: wallet,
      parentId: parent?.id ?? null,
      body,
      card: built?.card ?? null,
      cardTag: built?.tag ?? null,
      cardRef: built?.ref ?? null,
      liveChallengeId: built?.liveChallengeId ?? null,
      liveSymbol: built?.liveSymbol ?? null,
      likeCount: 0,
      repostCount: 0,
      replyCount: 0,
      viewCount: 0,
      createdAt: t,
      deletedAt: null,
      hiddenAt: null,
    };
    if (parent) await this.store.insertReply(row);
    else await this.store.insertPost(row);
    if (parent) await this.notify(parent.author, "reply", wallet, row.id);
    for (const m of mentions) {
      const target = await this.deps.traders.getByHandle(m);
      if (target && target.wallet !== parent?.author) await this.notify(target.wallet, "mention", wallet, row.id);
    }
    return (await this.views([row], wallet))[0]!;
  }

  async getPost(id: string, viewer?: string): Promise<{ post: PostView; replies: PostView[]; parent: PostView | null }> {
    const row = await this.store.getPost(id);
    if (!row || row.deletedAt !== null || row.hiddenAt !== null) throw new ServiceError(404, "post_not_found", "That post is gone");
    const [post] = await this.views([row], viewer);
    if (!post) throw new ServiceError(404, "post_not_found", "That post is gone");
    const replies = await this.views(await this.store.listPosts({ parentId: id, limit: 100, ascending: true }), viewer);
    let parent: PostView | null = null;
    if (row.parentId) {
      const p = await this.store.getPost(row.parentId);
      if (p && p.deletedAt === null && p.hiddenAt === null) parent = (await this.views([p], viewer))[0] ?? null;
    }
    return { post, replies, parent };
  }

  /** Raw row for share pages. Undefined when gone. */
  async publicPost(id: string): Promise<PostView | undefined> {
    const row = await this.store.getPost(id);
    if (!row || row.deletedAt !== null || row.hiddenAt !== null) return undefined;
    return (await this.views([row], undefined))[0];
  }

  async deletePost(wallet: string, id: string) {
    const row = await this.store.getPost(id);
    if (!row || row.deletedAt !== null) throw new ServiceError(404, "post_not_found", "That post is gone");
    if (row.author !== wallet) throw new ServiceError(403, "not_author", "You can only delete your own posts");
    await this.store.markDeleted(id, this.deps.now());
    return { id, deleted: true };
  }

  async hidePost(id: string, hidden: boolean) {
    const row = await this.store.getPost(id);
    if (!row) throw new ServiceError(404, "post_not_found", "No such post");
    await this.store.markHidden(id, hidden ? this.deps.now() : null);
    return { id, hidden };
  }

  async react(wallet: string, kind: Reaction, id: string, on: boolean) {
    await this.requireMember(wallet);
    this.gate(this.actionLimiter, wallet, "social");
    const row = await this.store.getPost(id);
    if (!row || row.deletedAt !== null || row.hiddenAt !== null) throw new ServiceError(404, "post_not_found", "That post is gone");
    if (kind === "repost" && row.author === wallet && on) throw new ServiceError(400, "own_post", "You cannot repost your own post");
    const changed = on ? await this.store.addReaction(kind, wallet, id, this.deps.now()) : await this.store.removeReaction(kind, wallet, id);
    if (on && changed && kind !== "bookmark") await this.notify(row.author, kind, wallet, id);
    const after = (await this.store.getPost(id))!;
    return { id, [kind === "like" ? "liked" : kind === "repost" ? "reposted" : "bookmarked"]: on, counts: { likes: after.likeCount, replies: after.replyCount, reposts: after.repostCount, views: after.viewCount } };
  }

  /** Counts each post once per viewer per hour. `viewerKey` is the wallet, or the IP when signed out. */
  async recordViews(viewerKey: string, ids: string[]) {
    this.gate(this.viewLimiter, viewerKey, "views");
    const t = this.deps.now();
    if (this.seen.size > 50_000) for (const [k, at] of this.seen) if (t - at > 3_600_000) this.seen.delete(k);
    const fresh: string[] = [];
    for (const id of new Set(ids)) {
      const k = `${viewerKey}\u0000${id}`;
      const at = this.seen.get(k);
      if (at !== undefined && t - at < 3_600_000) continue;
      this.seen.set(k, t);
      fresh.push(id);
    }
    await this.store.addViews(fresh);
    return { counted: fresh.length };
  }

  // ------------------------------------------------------------------ feeds

  async feed(tab: FeedTab, viewer: string | undefined, cursor?: string): Promise<FeedPage> {
    const c = parseCursor(cursor);
    if (tab === "for-you") return this.forYou(viewer, c ?? 0);
    if (tab === "following") {
      if (!viewer) throw new ServiceError(401, "unauthorized", "Sign in to see who you follow");
      return this.following(viewer, c);
    }
    const tag: CardTag = tab === "funded" ? "funded" : "challenge";
    const rows = await this.store.listPosts({ tag, before: c, limit: PAGE_SIZE + 1 });
    return this.page(tab, rows, viewer);
  }

  private async page(tab: FeedPage["tab"], rows: PostRow[], viewer: string | undefined): Promise<FeedPage> {
    const more = rows.length > PAGE_SIZE;
    const slice = rows.slice(0, PAGE_SIZE);
    return { tab, items: await this.views(slice, viewer), nextCursor: more ? String(slice[slice.length - 1]!.createdAt) : null };
  }

  /** Ranked by PRD section 9 over the latest posts, at most two posts per author per page. Cursor is the page offset. */
  private async forYou(viewer: string | undefined, offset: number): Promise<FeedPage> {
    const t = this.deps.now();
    const pool = await this.store.listPosts({ limit: FOR_YOU_POOL });
    const ranked = pool.map((p) => ({ p, s: rankScore(p, t) })).sort((a, b) => b.s - a.s || b.p.createdAt - a.p.createdAt);
    // Spread authors: fill each page of 20 with at most two posts per author, carrying the rest to later pages.
    const ordered: PostRow[] = [];
    let queue = ranked.map((x) => x.p);
    while (queue.length > 0) {
      const per = new Map<string, number>();
      const page: PostRow[] = [];
      const rest: PostRow[] = [];
      for (const p of queue) {
        const n = per.get(p.author) ?? 0;
        if (page.length < PAGE_SIZE && n < PER_AUTHOR_PER_PAGE) {
          page.push(p);
          per.set(p.author, n + 1);
        } else rest.push(p);
      }
      if (page.length === 0) break;
      ordered.push(...page);
      queue = rest;
    }
    const slice = ordered.slice(offset, offset + PAGE_SIZE);
    const next = offset + PAGE_SIZE < ordered.length ? String(offset + PAGE_SIZE) : null;
    return { tab: "for-you", items: await this.views(slice, viewer), nextCursor: next };
  }

  /** Posts and reposts by people the viewer follows, plus the viewer's own, by activity time. */
  private async following(viewer: string, before: number | undefined): Promise<FeedPage> {
    const posts = await this.store.listPosts({ followedBy: viewer, before, limit: PAGE_SIZE + 1 });
    const reposts = await this.store.listReposts({ followedBy: viewer, before, limit: PAGE_SIZE + 1 });
    type Item = { at: number; row: PostRow; repostedBy?: string };
    const items: Item[] = posts.map((row) => ({ at: row.createdAt, row }));
    for (const r of reposts) {
      const row = await this.store.getPost(r.postId);
      if (!row || row.deletedAt !== null || row.hiddenAt !== null || row.parentId !== null) continue;
      items.push({ at: r.createdAt, row, repostedBy: r.wallet });
    }
    items.sort((a, b) => b.at - a.at);
    // One entry per post: the latest activity wins.
    const seen = new Set<string>();
    const unique = items.filter((i) => (seen.has(i.row.id) ? false : (seen.add(i.row.id), true)));
    const more = unique.length > PAGE_SIZE;
    const slice = unique.slice(0, PAGE_SIZE);
    const handles = new Map<string, string>();
    for (const i of slice) if (i.repostedBy && !handles.has(i.repostedBy)) handles.set(i.repostedBy, (await this.handleOf(i.repostedBy)) ?? "");
    const extra = new Map<string, { repostedBy?: string }>();
    for (const i of slice) if (i.repostedBy && handles.get(i.repostedBy)) extra.set(i.row.id, { repostedBy: handles.get(i.repostedBy) });
    return { tab: "following", items: await this.views(slice.map((i) => i.row), viewer, extra), nextCursor: more ? String(slice[slice.length - 1]!.at) : null };
  }

  async bookmarks(wallet: string, cursor?: string): Promise<FeedPage> {
    const marks = await this.store.listBookmarks(wallet, parseCursor(cursor), PAGE_SIZE + 1);
    const rows: PostRow[] = [];
    for (const m of marks.slice(0, PAGE_SIZE)) {
      const r = await this.store.getPost(m.postId);
      if (r && r.deletedAt === null && r.hiddenAt === null) rows.push(r);
    }
    return { tab: "bookmarks", items: await this.views(rows, wallet), nextCursor: marks.length > PAGE_SIZE ? String(marks[PAGE_SIZE - 1]!.createdAt) : null };
  }

  // ------------------------------------------------------------------ profiles

  async profile(handle: string, viewer?: string): Promise<ProfileView> {
    const wallet = await this.walletOf(handle);
    const profile = await this.store.getProfile(wallet);
    const joined = Boolean(profile);
    const challenges = await this.deps.challenges(wallet);
    const stats = profileStats(wallet, challenges, await this.deps.payouts(wallet), joined ? "all" : "listed");
    const h = (await this.handleOf(wallet))!;
    return {
      handle: h,
      displayName: profile?.displayName ?? null,
      bio: profile?.bio ?? null,
      avatarUrl: avatarUrl(h, profile?.updatedAt, Boolean(profile?.avatarB64)),
      joined,
      joinedAt: profile?.createdAt ?? null,
      verified: challenges.some((c) => c.wallet === wallet && c.tier !== "demo"),
      funded: stats.funded,
      stats,
      counts: { ...(await this.store.followCounts(wallet)), posts: await this.store.countPosts(wallet) },
      viewer: viewer ? { following: await this.store.isFollowing(viewer, wallet), self: viewer === wallet } : null,
      shareUrl: `${this.deps.origin}/social/u/${h}`,
    };
  }

  async profilePosts(handle: string, viewer: string | undefined, cursor?: string): Promise<FeedPage> {
    const wallet = await this.walletOf(handle);
    const rows = await this.store.listPosts({ authors: [wallet], before: parseCursor(cursor), limit: PAGE_SIZE + 1 });
    return this.page("profile", rows, viewer);
  }

  /** Before joining Social only publicly listed accounts show. After joining, every paid account does. */
  async profileTrades(handle: string): Promise<{ items: TradeCard[]; scope: "all" | "listed" }> {
    const wallet = await this.walletOf(handle);
    const joined = Boolean(await this.store.getProfile(wallet));
    const challenges = await this.deps.challenges(wallet);
    const venues = await this.venueMap(challenges);
    return { items: tradeCards(wallet, challenges, (id) => venues.get(id) ?? [], { listedOnly: !joined, limit: 50 }), scope: joined ? "all" : "listed" };
  }

  /** Paid payouts only. An empty list is the empty state; nothing is made up. */
  async profilePayouts(handle: string): Promise<{ items: PayoutSocialCard[]; ledger: boolean }> {
    const wallet = await this.walletOf(handle);
    const joined = Boolean(await this.store.getProfile(wallet));
    const ledger = (await this.deps.payouts(wallet)) !== null;
    const challenges = (await this.deps.challenges(wallet)).filter((c) => joined || (c.listing?.listed && c.tier !== "demo"));
    return { items: await this.payoutCards(wallet, challenges), ledger };
  }

  async follow(wallet: string, handle: string, on: boolean) {
    await this.requireMember(wallet);
    this.gate(this.actionLimiter, wallet, "social");
    const target = await this.walletOf(handle);
    if (target === wallet) throw new ServiceError(400, "self_follow", "You cannot follow yourself");
    const changed = on ? await this.store.follow(wallet, target, this.deps.now()) : await this.store.unfollow(wallet, target);
    if (on && changed) await this.notify(target, "follow", wallet, null);
    return { handle: (await this.handleOf(target))!, following: on, counts: await this.store.followCounts(target) };
  }

  async followList(handle: string, side: "followers" | "following") {
    const wallet = await this.walletOf(handle);
    const wallets = side === "followers" ? await this.store.listFollowers(wallet, 100) : await this.store.listFollowing(wallet, 100);
    const authors = await this.authorViews(wallets);
    return { items: wallets.map((w) => authors.get(w)).filter((a): a is AuthorView => Boolean(a)) };
  }

  async search(q: string) {
    const term = q.trim().replace(/^@/, "").toLowerCase();
    if (term.length < 2) return { items: [] as AuthorView[] };
    let wallets: string[] = [];
    try {
      const h = normalizeHandle(term);
      const hit = await this.deps.traders.getByHandle(h);
      if (hit) wallets.push(hit.wallet);
    } catch {
      /* not a handle shape: no exact match */
    }
    wallets = [...wallets, ...(await this.store.searchProfiles(term, 10))];
    const authors = await this.authorViews(wallets);
    return { items: [...new Set(wallets)].map((w) => authors.get(w)).filter((a): a is AuthorView => Boolean(a)).slice(0, 10) };
  }

  // ------------------------------------------------------------------ notifications

  private async notify(to: string, kind: NotificationKind, actor: string, postId: string | null) {
    if (to === actor) return;
    const row: NotificationRow = { id: this.newId(), wallet: to, kind, actor, postId, createdAt: this.deps.now(), readAt: null };
    await this.store.insertNotification(row);
  }

  async notifications(wallet: string, cursor?: string): Promise<{ items: NotificationView[]; unread: number; nextCursor: string | null }> {
    const rows = await this.store.listNotifications(wallet, parseCursor(cursor), PAGE_SIZE + 1);
    const slice = rows.slice(0, PAGE_SIZE);
    const items: NotificationView[] = [];
    for (const n of slice) {
      const actor = await this.handleOf(n.actor);
      if (!actor) continue;
      items.push({ id: n.id, kind: n.kind, actor, postId: n.postId, createdAt: n.createdAt, read: n.readAt !== null });
    }
    return { items, unread: await this.store.unreadCount(wallet), nextCursor: rows.length > PAGE_SIZE ? String(slice[slice.length - 1]!.createdAt) : null };
  }

  async markNotificationsRead(wallet: string) {
    await this.store.markRead(wallet, this.deps.now());
    return { unread: 0 };
  }
}

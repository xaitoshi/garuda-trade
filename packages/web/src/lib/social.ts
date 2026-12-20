import { apiCall } from "./api";

/** Garuda Social client (docs/prd/garuda-social.md, Phase 1). Nothing here ever carries a wallet: authors are handles. */

export type FeedTab = "for-you" | "following" | "funded" | "challenges";

export interface TradeCard {
  kind: "trade";
  verification: "T1";
  id: string;
  pair: string;
  side: "long" | "short";
  r: number | null;
  pnlUsd: number;
  pnlPct: number;
  entry: number | null;
  exit: number;
  size: number;
  accountSize: number;
  stage: "evaluation" | "funded";
  stageLabel: "Challenge" | "Funded";
  status: string;
  knight: string;
  tier: string;
  ts: number;
  accountId?: string;
  proof: { kind: "venue"; signature: string; explorerUrl: string } | { kind: "simulated"; note: string };
}

export interface PayoutCard {
  kind: "payout";
  verification: "T1";
  id: string;
  amountUsd: number;
  paidAt: number;
  stageLabel: "Challenge" | "Funded";
  knight: string;
  accountSize: number;
  explorerUrl?: string;
}

export interface LiveTradeCard {
  kind: "live_trade";
  verification: "T1";
  symbol: string;
  side: "long" | "short";
  leverage: number;
  size: number;
  notional: number;
  entry: number;
  mark: number;
  upnlUsd: number;
  roePct: number;
  status: "live" | "closed";
  knight: string;
  tier: string;
  stage: "evaluation" | "funded";
  stageLabel: "Challenge" | "Funded";
  openedAt: number;
  positionId?: string;
  accountId?: string;
  closedPnlUsd?: number;
}

export type SocialCard = TradeCard | PayoutCard | LiveTradeCard;
export type AttachableTrade = TradeCard & { source: { accountId: string; fillId: string } };
export type AttachableLiveTrade = LiveTradeCard & { source: { challengeId: string; symbol: string } };

export interface Author {
  handle: string;
  displayName: string | null;
  avatarUrl?: string | null;
  verified: boolean;
  funded: { accountSize: number } | null;
}

export interface Post {
  id: string;
  author: Author;
  body: string;
  card: SocialCard | null;
  createdAt: number;
  parentId: string | null;
  replyTo: string | null;
  counts: { likes: number; replies: number; reposts: number; views: number };
  viewer: { liked: boolean; reposted: boolean; bookmarked: boolean; mine: boolean } | null;
  repostedBy?: string;
  shareUrl: string;
}

export interface FeedPage {
  items: Post[];
  nextCursor: string | null;
}

export interface ProfileAccount {
  knight: string;
  tier: string;
  stage: "evaluation" | "funded";
  stageLabel: "Evaluation" | "Funded";
  status: "active" | "passed" | "breached";
  size: number;
  equity: number;
  pnlUsd: number;
  returnPct: number;
  accountId?: string;
}

export interface Stats {
  scope: "all" | "listed";
  accounts: number;
  avgR: number | null;
  ratedTrades: number;
  winRate: number | null;
  closedTrades: number;
  fills?: number;
  challengesPassed: number;
  activeChallenges?: number;
  fundedAccounts: number;
  equityUsd?: number;
  bestReturnPct?: number | null;
  payouts: { count: number; totalUsd: number } | null;
  funded: { accountSize: number; tier: string } | null;
  rows?: ProfileAccount[];
}

export interface Profile {
  handle: string;
  displayName: string | null;
  bio: string | null;
  avatarUrl?: string | null;
  joined: boolean;
  joinedAt: number | null;
  verified: boolean;
  funded: { accountSize: number; tier: string } | null;
  stats: Stats;
  counts: { followers: number; following: number; posts: number };
  viewer: { following: boolean; self: boolean } | null;
  shareUrl: string;
}

export interface Me {
  handle: string | null;
  displayName: string | null;
  bio: string | null;
  avatarUrl?: string | null;
  joined: boolean;
  unread: number;
}

export interface Notice {
  id: string;
  kind: "follow" | "like" | "reply" | "repost" | "mention";
  actor: string;
  postId: string | null;
  createdAt: number;
  read: boolean;
}

export type CardInput = { kind: "trade"; accountId: string; id: string } | { kind: "payout"; id: string } | { kind: "live_trade"; challengeId: string; symbol: string };
type Reaction = "like" | "repost" | "bookmark";

const q = (cursor?: string | null) => (cursor ? `cursor=${encodeURIComponent(cursor)}` : "");
const enc = encodeURIComponent;

export const social = {
  feed: (tab: FeedTab, cursor?: string | null) => apiCall<FeedPage>(`/social/feed?tab=${tab}${cursor ? `&${q(cursor)}` : ""}`),
  post: (id: string) => apiCall<{ post: Post; replies: Post[]; parent: Post | null }>(`/social/posts/${enc(id)}`),
  create: (body: string, card?: CardInput, parentId?: string) =>
    apiCall<Post>("/social/posts", { method: "POST", body: { body, ...(card ? { card } : {}), ...(parentId ? { parentId } : {}) } }),
  remove: (id: string) => apiCall<{ id: string; deleted: true }>(`/social/posts/${enc(id)}`, { method: "DELETE" }),
  react: (id: string, kind: Reaction, on: boolean) =>
    apiCall<{ counts: Post["counts"] }>(`/social/posts/${enc(id)}/${kind}`, { method: on ? "POST" : "DELETE", ...(on ? { body: {} } : {}) }),
  views: (ids: string[]) => apiCall<{ counted: number }>("/social/posts/views", { method: "POST", body: { ids } }),
  me: () => apiCall<Me>("/social/me"),
  join: (input: { handle?: string; displayName?: string | null; bio?: string | null; avatar?: string | null }) => apiCall<Me>("/social/me", { method: "POST", body: input }),
  attachable: () => apiCall<{ trades: AttachableTrade[]; liveTrades: AttachableLiveTrade[]; payouts: PayoutCard[] }>("/social/me/attachable"),
  profile: (handle: string) => apiCall<Profile>(`/social/profiles/${enc(handle)}`),
  profilePosts: (handle: string, cursor?: string | null) => apiCall<FeedPage>(`/social/profiles/${enc(handle)}/posts?${q(cursor)}`),
  profileTrades: (handle: string) => apiCall<{ items: TradeCard[]; scope: "all" | "listed" }>(`/social/profiles/${enc(handle)}/trades`),
  profilePayouts: (handle: string) => apiCall<{ items: PayoutCard[]; ledger: boolean }>(`/social/profiles/${enc(handle)}/payouts`),
  follow: (handle: string, on: boolean) => apiCall<{ following: boolean; counts: { followers: number; following: number } }>(`/social/follows/${enc(handle)}`, { method: on ? "POST" : "DELETE", ...(on ? { body: {} } : {}) }),
  search: (term: string) => apiCall<{ items: Author[] }>(`/social/search?q=${enc(term)}`),
  notifications: () => apiCall<{ items: Notice[]; unread: number }>("/social/notifications"),
  readAll: () => apiCall<{ unread: 0 }>("/social/notifications/read", { method: "POST", body: {} }),
};

// ---------------------------------------------------------------- pure helpers (tested in test/social.test.ts)

/** X compose intent. Opens X with the text and link filled in; the user posts it, Garuda never does. */
export function xIntent(text: string, url: string): string {
  return `https://x.com/intent/tweet?text=${enc(text)}&url=${enc(url)}`;
}

/** Farcaster compose intent with the share page as the embed (it carries the fc:miniapp card). */
export function farcasterIntent(text: string, url: string): string {
  return `https://farcaster.xyz/~/compose?text=${enc(text)}&embeds[]=${enc(url)}`;
}

export const usd = (n: number, signed = false) => {
  const sign = signed ? (n > 0 ? "+" : n < 0 ? "-" : "") : n < 0 ? "-" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};

/** Short account size, e.g. $100K. */
export const sizeLabel = (n: number) => (n >= 1000 ? `$${Math.round(n / 1000)}K` : `$${n}`);

export const rLabel = (r: number | null) => {
  if (r === null) return "no stop";
  const v = Math.abs(r) < 0.05 ? 0 : r;
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}R`;
};

/** Average R as the mockup's risk:reward ("1:2.6"). Null shows a dash, never 1:0. */
export const rrLabel = (r: number | null) => (r === null ? "—" : r > 0 ? `1:${r.toFixed(1)}` : rLabel(r));

export const pctLabel = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);

export function ago(ts: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return new Date(ts).toLocaleDateString("en-US", { day: "numeric", month: "short" });
}

/** What the share text says. Numbers come from the stored card only. */
export function shareText(p: Pick<Post, "author" | "card" | "body">): string {
  const c = p.card;
  if (c?.kind === "trade") return `${c.pair} ${c.side} ${usd(c.pnlUsd, true)} (${rLabel(c.r)}) on a ${sizeLabel(c.accountSize)} Garuda ${c.stageLabel.toLowerCase()} account. Verified by Garuda.`;
  if (c?.kind === "live_trade") return `${c.symbol} ${c.side} ${c.status === "live" ? "live" : "closed"} ${usd(c.upnlUsd, true)} (${c.roePct > 0 ? "+" : ""}${c.roePct.toFixed(2)}%) on ${c.knight}. Verified by Garuda.`;
  if (c?.kind === "payout") return `Paid ${usd(c.amountUsd)} from a ${sizeLabel(c.accountSize)} Garuda account. Verified by Garuda.`;
  const body = p.body.length > 200 ? `${p.body.slice(0, 197)}…` : p.body;
  return `${body} @${p.author.handle} on Garuda`;
}

// ---------------------------------------------------------------- terminal share (prefill)

/** `/social?attach=trade:<accountId>:<fillId>`. Ids are letters, digits, _ . - so ":" is only a separator. */
export const ATTACH_ID_RE = /^[A-Za-z0-9_.-]{1,96}$/;

export type AttachPrefill = { kind: "trade"; accountId: string; id: string };

export function parseAttachParam(raw: string | null | undefined): AttachPrefill | null {
  if (!raw) return null;
  const parts = raw.split(":");
  if (parts.length !== 3 || parts[0] !== "trade") return null;
  const [, accountId, id] = parts as [string, string, string];
  if (!ATTACH_ID_RE.test(accountId) || !ATTACH_ID_RE.test(id)) return null;
  return { kind: "trade", accountId, id };
}

export const attachParam = (accountId: string, fillId: string) => `trade:${accountId}:${fillId}`;

export const socialAttachHref = (accountId: string, fillId: string) => `/social?attach=${encodeURIComponent(attachParam(accountId, fillId))}`;

export const AVATAR_ACCEPT = "image/png,image/jpeg,image/webp,image/gif";
export const KNIGHT_AVATARS = ["/art/icons/icon-pixel.png", "/art/icons/icon-1.png", "/art/icons/icon-2.png", "/art/icons/icon-3.png", "/art/icons/icon-4.png"] as const;

/** Center-crop and resize to a 256×256 JPEG data URL. Rejects non-image types before decode. */
export async function squareAvatar(source: Blob | string): Promise<string> {
  if (typeof source !== "string") {
    const type = source.type.toLowerCase();
    if (type.includes("svg") || type.includes("html") || (type && !AVATAR_ACCEPT.split(",").includes(type) && type !== "image/jpg")) {
      throw new Error("Use a PNG, JPG, WEBP or GIF image");
    }
  }
  const url = typeof source === "string" ? source : URL.createObjectURL(source);
  try {
    const img = await loadImage(url);
    const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
    if (!(side > 0)) throw new Error("That image could not be read");
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not prepare the photo");
    const sx = ((img.naturalWidth || img.width) - side) / 2;
    const sy = ((img.naturalHeight || img.height) - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, 256, 256);
    return canvas.toDataURL("image/jpeg", 0.86);
  } finally {
    if (typeof source !== "string") URL.revokeObjectURL(url);
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("That image could not be read"));
    img.src = src;
  });
}

/**
 * Same eligibility as the server's attachable trades (social/cards.ts tradeCard): a closing fill
 * (it reduced exposure, so closedSize > 0 and it has a closed direction) on a paid, non-demo account.
 */
export function canShareToSocial(account: { id: string; tier: string; demo?: boolean }, fill: { closedSize?: number; closedDirection?: string; size: number }): boolean {
  if (account.demo || account.tier === "demo") return false;
  if (!ATTACH_ID_RE.test(account.id)) return false;
  return (fill.closedSize ?? 0) > 0 && Boolean(fill.closedDirection) && fill.size > 0;
}

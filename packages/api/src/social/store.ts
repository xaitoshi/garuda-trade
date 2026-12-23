import type { Db, Queryable } from "@garuda/db";
import type { SocialCard } from "./cards.js";

/** Rows are keyed by wallet on the server. The service maps wallets to handles before anything leaves the API. */
export interface SocialProfileRow {
  wallet: string;
  displayName: string | null;
  bio: string | null;
  avatarMime: string | null;
  avatarB64: string | null;
  createdAt: number;
  updatedAt: number;
}

export type CardTag = "funded" | "challenge";

export interface PostRow {
  id: string;
  author: string;
  parentId: string | null;
  body: string;
  card: SocialCard | null;
  cardTag: CardTag | null;
  cardRef: string | null;
  liveChallengeId: string | null;
  liveSymbol: string | null;
  likeCount: number;
  repostCount: number;
  replyCount: number;
  viewCount: number;
  createdAt: number;
  deletedAt: number | null;
  hiddenAt: number | null;
}

export type NotificationKind = "follow" | "like" | "reply" | "repost" | "mention";

export interface NotificationRow {
  id: string;
  wallet: string;
  kind: NotificationKind;
  actor: string;
  postId: string | null;
  createdAt: number;
  readAt: number | null;
}

export type Reaction = "like" | "repost" | "bookmark";

export interface RepostRow {
  wallet: string;
  postId: string;
  createdAt: number;
}

export interface PostQuery {
  /** Top-level posts only (no replies). Default true. */
  topLevel?: boolean;
  /** Only these authors (a page is at most a few hundred wallets). */
  authors?: string[];
  /** Only posts by people this wallet follows, plus the wallet itself. */
  followedBy?: string;
  tag?: CardTag;
  /** Only posts that carry a card. */
  withCard?: boolean;
  /** Replies to this post (sets topLevel false). */
  parentId?: string;
  /** created_at strictly before this. */
  before?: number;
  /** created_at at or after this. */
  since?: number;
  limit: number;
  /** Oldest first instead of newest first (replies). */
  ascending?: boolean;
}

export interface SocialStore {
  getProfile(wallet: string): Promise<SocialProfileRow | undefined>;
  putProfile(row: SocialProfileRow): Promise<void>;
  /** Members whose handle starts with, or display name contains, `term` (lowercase). Wallets, at most `limit`. */
  searchProfiles(term: string, limit: number): Promise<string[]>;

  insertPost(row: PostRow): Promise<void>;
  getPost(id: string): Promise<PostRow | undefined>;
  listPosts(q: PostQuery): Promise<PostRow[]>;
  /** Visible posts only (not deleted, not hidden). */
  countPosts(author: string): Promise<number>;
  /** Latest post by this author with this exact body, for the duplicate guard. */
  findRecentDuplicate(author: string, body: string, since: number): Promise<PostRow | undefined>;
  findByCardRef(author: string, cardRef: string): Promise<PostRow | undefined>;
  markDeleted(id: string, at: number): Promise<void>;
  markHidden(id: string, at: number | null): Promise<void>;
  /** Adds to the reply count of the parent in the same transaction as the insert. */
  insertReply(row: PostRow): Promise<void>;
  addViews(ids: string[]): Promise<void>;

  /** False when it was already set. Keeps the post counter in step. */
  addReaction(kind: Reaction, wallet: string, postId: string, at: number): Promise<boolean>;
  /** False when it was not set. */
  removeReaction(kind: Reaction, wallet: string, postId: string): Promise<boolean>;
  /** Which of these posts this wallet has reacted to with `kind`. */
  reactedTo(kind: Reaction, wallet: string, postIds: string[]): Promise<Set<string>>;
  /** Reposts by people this wallet follows (and the wallet itself), newest first. */
  listReposts(q: { followedBy?: string; wallet?: string; before?: number; limit: number }): Promise<RepostRow[]>;
  listBookmarks(wallet: string, before: number | undefined, limit: number): Promise<{ postId: string; createdAt: number }[]>;

  /** False when already following. */
  follow(follower: string, followee: string, at: number): Promise<boolean>;
  unfollow(follower: string, followee: string): Promise<boolean>;
  isFollowing(follower: string, followee: string): Promise<boolean>;
  followCounts(wallet: string): Promise<{ followers: number; following: number }>;
  listFollowers(wallet: string, limit: number): Promise<string[]>;
  listFollowing(wallet: string, limit: number): Promise<string[]>;

  insertNotification(row: NotificationRow): Promise<void>;
  listNotifications(wallet: string, before: number | undefined, limit: number): Promise<NotificationRow[]>;
  unreadCount(wallet: string): Promise<number>;
  markRead(wallet: string, at: number): Promise<void>;
}

const REACTION_TABLE: Record<Reaction, string> = { like: "social_likes", repost: "social_reposts", bookmark: "social_bookmarks" };
const REACTION_COUNTER: Record<Reaction, string | null> = { like: "like_count", repost: "repost_count", bookmark: null };

function visible(p: PostRow): boolean {
  return p.deletedAt === null && p.hiddenAt === null;
}

export class MemorySocialStore implements SocialStore {
  profiles = new Map<string, SocialProfileRow>();
  posts = new Map<string, PostRow>();
  reactions: Record<Reaction, Map<string, number>> = { like: new Map(), repost: new Map(), bookmark: new Map() };
  follows = new Map<string, number>();
  notifications: NotificationRow[] = [];

  private key = (a: string, b: string) => `${a}\u0000${b}`;

  async getProfile(wallet: string) {
    const p = this.profiles.get(wallet);
    return p && { ...p };
  }
  async putProfile(row: SocialProfileRow) {
    this.profiles.set(row.wallet, { ...row });
  }
  /** Memory mode has no handle table, so only display names match here. The service adds the exact handle. */
  async searchProfiles(term: string, limit: number) {
    return [...this.profiles.values()].filter((p) => p.displayName?.toLowerCase().includes(term)).slice(0, limit).map((p) => p.wallet);
  }
  async insertPost(row: PostRow) {
    if (this.posts.has(row.id)) throw new Error("duplicate key value violates unique constraint");
    this.posts.set(row.id, { ...row });
  }
  async getPost(id: string) {
    const p = this.posts.get(id);
    return p && { ...p };
  }
  async listPosts(q: PostQuery) {
    const topLevel = q.parentId ? false : q.topLevel ?? true;
    const authors = q.authors ? new Set(q.authors) : undefined;
    const followees = q.followedBy !== undefined ? new Set([q.followedBy, ...[...this.follows.keys()].filter((k) => k.startsWith(`${q.followedBy}\u0000`)).map((k) => k.split("\u0000")[1]!)]) : undefined;
    const rows = [...this.posts.values()].filter((p) => {
      if (!visible(p)) return false;
      if (q.parentId !== undefined && p.parentId !== q.parentId) return false;
      if (topLevel && p.parentId !== null) return false;
      if (authors && !authors.has(p.author)) return false;
      if (followees && !followees.has(p.author)) return false;
      if (q.tag && p.cardTag !== q.tag) return false;
      if (q.withCard && p.card === null) return false;
      if (q.before !== undefined && !(p.createdAt < q.before)) return false;
      if (q.since !== undefined && p.createdAt < q.since) return false;
      return true;
    });
    rows.sort((a, b) => (q.ascending ? a.createdAt - b.createdAt || a.id.localeCompare(b.id) : b.createdAt - a.createdAt || b.id.localeCompare(a.id)));
    return rows.slice(0, q.limit).map((p) => ({ ...p }));
  }
  async countPosts(author: string) {
    return [...this.posts.values()].filter((p) => p.author === author && visible(p) && p.parentId === null).length;
  }
  async findRecentDuplicate(author: string, body: string, since: number) {
    return [...this.posts.values()].find((p) => p.author === author && p.body === body && p.createdAt >= since && p.deletedAt === null);
  }
  async findByCardRef(author: string, cardRef: string) {
    return [...this.posts.values()].find((p) => p.author === author && p.cardRef === cardRef && p.deletedAt === null);
  }
  async markDeleted(id: string, at: number) {
    const p = this.posts.get(id);
    if (p) p.deletedAt = at;
  }
  async markHidden(id: string, at: number | null) {
    const p = this.posts.get(id);
    if (p) p.hiddenAt = at;
  }
  async insertReply(row: PostRow) {
    await this.insertPost(row);
    const parent = row.parentId ? this.posts.get(row.parentId) : undefined;
    if (parent) parent.replyCount += 1;
  }
  async addViews(ids: string[]) {
    for (const id of ids) {
      const p = this.posts.get(id);
      if (p) p.viewCount += 1;
    }
  }
  async addReaction(kind: Reaction, wallet: string, postId: string, at: number) {
    const m = this.reactions[kind];
    const k = this.key(wallet, postId);
    if (m.has(k)) return false;
    m.set(k, at);
    const p = this.posts.get(postId);
    if (p && kind === "like") p.likeCount += 1;
    if (p && kind === "repost") p.repostCount += 1;
    return true;
  }
  async removeReaction(kind: Reaction, wallet: string, postId: string) {
    const m = this.reactions[kind];
    if (!m.delete(this.key(wallet, postId))) return false;
    const p = this.posts.get(postId);
    if (p && kind === "like") p.likeCount = Math.max(0, p.likeCount - 1);
    if (p && kind === "repost") p.repostCount = Math.max(0, p.repostCount - 1);
    return true;
  }
  async reactedTo(kind: Reaction, wallet: string, postIds: string[]) {
    const m = this.reactions[kind];
    return new Set(postIds.filter((id) => m.has(this.key(wallet, id))));
  }
  async listReposts(q: { followedBy?: string; wallet?: string; before?: number; limit: number }) {
    const who = q.followedBy !== undefined
      ? new Set([q.followedBy, ...[...this.follows.keys()].filter((k) => k.startsWith(`${q.followedBy}\u0000`)).map((k) => k.split("\u0000")[1]!)])
      : new Set(q.wallet ? [q.wallet] : []);
    const rows: RepostRow[] = [];
    for (const [k, at] of this.reactions.repost) {
      const [wallet, postId] = k.split("\u0000") as [string, string];
      if (!who.has(wallet)) continue;
      if (q.before !== undefined && !(at < q.before)) continue;
      rows.push({ wallet, postId, createdAt: at });
    }
    rows.sort((a, b) => b.createdAt - a.createdAt);
    return rows.slice(0, q.limit);
  }
  async listBookmarks(wallet: string, before: number | undefined, limit: number) {
    const rows: { postId: string; createdAt: number }[] = [];
    for (const [k, at] of this.reactions.bookmark) {
      const [w, postId] = k.split("\u0000") as [string, string];
      if (w !== wallet || (before !== undefined && !(at < before))) continue;
      rows.push({ postId, createdAt: at });
    }
    rows.sort((a, b) => b.createdAt - a.createdAt);
    return rows.slice(0, limit);
  }
  async follow(follower: string, followee: string, at: number) {
    const k = this.key(follower, followee);
    if (this.follows.has(k)) return false;
    this.follows.set(k, at);
    return true;
  }
  async unfollow(follower: string, followee: string) {
    return this.follows.delete(this.key(follower, followee));
  }
  async isFollowing(follower: string, followee: string) {
    return this.follows.has(this.key(follower, followee));
  }
  async followCounts(wallet: string) {
    let followers = 0;
    let following = 0;
    for (const k of this.follows.keys()) {
      const [a, b] = k.split("\u0000");
      if (a === wallet) following += 1;
      if (b === wallet) followers += 1;
    }
    return { followers, following };
  }
  private edges(wallet: string, side: 0 | 1, limit: number) {
    return [...this.follows.entries()]
      .map(([k, at]) => ({ pair: k.split("\u0000") as [string, string], at }))
      .filter((e) => e.pair[side] === wallet)
      .sort((a, b) => b.at - a.at)
      .slice(0, limit)
      .map((e) => e.pair[side === 0 ? 1 : 0]);
  }
  async listFollowers(wallet: string, limit: number) {
    return this.edges(wallet, 1, limit);
  }
  async listFollowing(wallet: string, limit: number) {
    return this.edges(wallet, 0, limit);
  }
  async insertNotification(row: NotificationRow) {
    this.notifications.push({ ...row });
  }
  async listNotifications(wallet: string, before: number | undefined, limit: number) {
    return this.notifications
      .filter((n) => n.wallet === wallet && (before === undefined || n.createdAt < before))
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .slice(0, limit)
      .map((n) => ({ ...n }));
  }
  async unreadCount(wallet: string) {
    return this.notifications.filter((n) => n.wallet === wallet && n.readAt === null).length;
  }
  async markRead(wallet: string, at: number) {
    for (const n of this.notifications) if (n.wallet === wallet && n.readAt === null) n.readAt = at;
  }
}

type Raw = Record<string, unknown>;
const num = (v: unknown) => Number(v);
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

function postFrom(r: Raw): PostRow {
  const card = r.card === null || r.card === undefined ? null : ((typeof r.card === "string" ? JSON.parse(r.card) : r.card) as SocialCard);
  return {
    id: String(r.id),
    author: String(r.author),
    parentId: strOrNull(r.parent_id),
    body: String(r.body),
    card,
    cardTag: strOrNull(r.card_tag) as CardTag | null,
    cardRef: strOrNull(r.card_ref),
    liveChallengeId: strOrNull(r.live_challenge_id),
    liveSymbol: strOrNull(r.live_symbol),
    likeCount: num(r.like_count),
    repostCount: num(r.repost_count),
    replyCount: num(r.reply_count),
    viewCount: num(r.view_count),
    createdAt: num(r.created_at),
    deletedAt: numOrNull(r.deleted_at),
    hiddenAt: numOrNull(r.hidden_at),
  };
}

const POST_COLS = "id, author, parent_id, body, card, card_tag, card_ref, live_challenge_id, live_symbol, like_count, repost_count, reply_count, view_count, created_at, deleted_at, hidden_at";

/** `IN ($n, ...)` placeholders. pg-mem ignores `= ANY($1)`, so lists are expanded instead. */
function inList(values: string[], params: unknown[]): string {
  const marks = values.map((v) => {
    params.push(v);
    return `$${params.length}`;
  });
  return `(${marks.join(", ")})`;
}

async function insertPostRow(q: Queryable, row: PostRow) {
  await q.query(
    `INSERT INTO social_posts (${POST_COLS}) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [row.id, row.author, row.parentId, row.body, row.card === null ? null : JSON.stringify(row.card), row.cardTag, row.cardRef, row.liveChallengeId, row.liveSymbol, row.likeCount, row.repostCount, row.replyCount, row.viewCount, row.createdAt, row.deletedAt, row.hiddenAt],
  );
}

export class PgSocialStore implements SocialStore {
  constructor(private readonly db: Db) {}

  async getProfile(wallet: string) {
    const r = (await this.db.query<Raw>("SELECT wallet, display_name, bio, avatar_mime, avatar_b64, created_at, updated_at FROM social_profiles WHERE wallet = $1", [wallet])).rows[0];
    return r && { wallet: String(r.wallet), displayName: strOrNull(r.display_name), bio: strOrNull(r.bio), avatarMime: strOrNull(r.avatar_mime), avatarB64: strOrNull(r.avatar_b64), createdAt: num(r.created_at), updatedAt: num(r.updated_at) };
  }
  async putProfile(row: SocialProfileRow) {
    await this.db.tx(async (q) => {
      const n = await q.query("UPDATE social_profiles SET display_name = $2, bio = $3, avatar_mime = $4, avatar_b64 = $5, updated_at = $6 WHERE wallet = $1", [row.wallet, row.displayName, row.bio, row.avatarMime, row.avatarB64, row.updatedAt]);
      if (!n.rowCount) {
        await q.query("INSERT INTO social_profiles (wallet, display_name, bio, avatar_mime, avatar_b64, created_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", [row.wallet, row.displayName, row.bio, row.avatarMime, row.avatarB64, row.createdAt, row.updatedAt]);
      }
    });
  }
  async searchProfiles(term: string, limit: number) {
    const r = await this.db.query<{ wallet: string }>(
      "SELECT p.wallet AS wallet FROM social_profiles p JOIN trader_handles h ON h.wallet = p.wallet WHERE h.handle LIKE $1 OR lower(p.display_name) LIKE $2 ORDER BY h.handle LIMIT $3",
      [`${term}%`, `%${term}%`, limit],
    );
    return r.rows.map((x) => x.wallet);
  }
  async insertPost(row: PostRow) {
    await insertPostRow(this.db, row);
  }
  async getPost(id: string) {
    const r = (await this.db.query<Raw>(`SELECT ${POST_COLS} FROM social_posts WHERE id = $1`, [id])).rows[0];
    return r && postFrom(r);
  }
  async listPosts(q: PostQuery) {
    const params: unknown[] = [];
    const where = ["deleted_at IS NULL", "hidden_at IS NULL"];
    const topLevel = q.parentId ? false : q.topLevel ?? true;
    if (q.parentId !== undefined) {
      params.push(q.parentId);
      where.push(`parent_id = $${params.length}`);
    }
    if (topLevel) where.push("parent_id IS NULL");
    if (q.authors) {
      if (q.authors.length === 0) return [];
      where.push(`author IN ${inList(q.authors, params)}`);
    }
    if (q.followedBy !== undefined) {
      params.push(q.followedBy);
      const me = `$${params.length}`;
      where.push(`(author = ${me} OR author IN (SELECT followee FROM social_follows WHERE follower = ${me}))`);
    }
    if (q.tag) {
      params.push(q.tag);
      where.push(`card_tag = $${params.length}`);
    }
    if (q.withCard) where.push("card IS NOT NULL");
    if (q.before !== undefined) {
      params.push(q.before);
      where.push(`created_at < $${params.length}`);
    }
    if (q.since !== undefined) {
      params.push(q.since);
      where.push(`created_at >= $${params.length}`);
    }
    params.push(q.limit);
    const dir = q.ascending ? "ASC" : "DESC";
    const r = await this.db.query<Raw>(`SELECT ${POST_COLS} FROM social_posts WHERE ${where.join(" AND ")} ORDER BY created_at ${dir}, id ${dir} LIMIT $${params.length}`, params);
    return r.rows.map(postFrom);
  }
  async countPosts(author: string) {
    const r = await this.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM social_posts WHERE author = $1 AND parent_id IS NULL AND deleted_at IS NULL AND hidden_at IS NULL", [author]);
    return Number(r.rows[0]?.n ?? 0);
  }
  async findRecentDuplicate(author: string, body: string, since: number) {
    const r = (await this.db.query<Raw>(`SELECT ${POST_COLS} FROM social_posts WHERE author = $1 AND body = $2 AND created_at >= $3 AND deleted_at IS NULL LIMIT 1`, [author, body, since])).rows[0];
    return r && postFrom(r);
  }
  async findByCardRef(author: string, cardRef: string) {
    const r = (await this.db.query<Raw>(`SELECT ${POST_COLS} FROM social_posts WHERE author = $1 AND card_ref = $2 AND deleted_at IS NULL LIMIT 1`, [author, cardRef])).rows[0];
    return r && postFrom(r);
  }
  async markDeleted(id: string, at: number) {
    await this.db.query("UPDATE social_posts SET deleted_at = $2 WHERE id = $1", [id, at]);
  }
  async markHidden(id: string, at: number | null) {
    await this.db.query("UPDATE social_posts SET hidden_at = $2 WHERE id = $1", [id, at]);
  }
  async insertReply(row: PostRow) {
    await this.db.tx(async (q) => {
      await insertPostRow(q, row);
      await q.query("UPDATE social_posts SET reply_count = reply_count + 1 WHERE id = $1", [row.parentId]);
    });
  }
  async addViews(ids: string[]) {
    if (ids.length === 0) return;
    const params: unknown[] = [];
    await this.db.query(`UPDATE social_posts SET view_count = view_count + 1 WHERE id IN ${inList(ids, params)}`, params);
  }
  async addReaction(kind: Reaction, wallet: string, postId: string, at: number) {
    const table = REACTION_TABLE[kind];
    const counter = REACTION_COUNTER[kind];
    return this.db.tx(async (q) => {
      const has = await q.query(`SELECT 1 FROM ${table} WHERE wallet = $1 AND post_id = $2`, [wallet, postId]);
      if (has.rows.length > 0) return false;
      await q.query(`INSERT INTO ${table} (wallet, post_id, created_at) VALUES ($1, $2, $3)`, [wallet, postId, at]);
      if (counter) await q.query(`UPDATE social_posts SET ${counter} = ${counter} + 1 WHERE id = $1`, [postId]);
      return true;
    });
  }
  async removeReaction(kind: Reaction, wallet: string, postId: string) {
    const table = REACTION_TABLE[kind];
    const counter = REACTION_COUNTER[kind];
    return this.db.tx(async (q) => {
      const r = await q.query(`DELETE FROM ${table} WHERE wallet = $1 AND post_id = $2`, [wallet, postId]);
      if (!r.rowCount) return false;
      if (counter) await q.query(`UPDATE social_posts SET ${counter} = ${counter} - 1 WHERE id = $1 AND ${counter} > 0`, [postId]);
      return true;
    });
  }
  async reactedTo(kind: Reaction, wallet: string, postIds: string[]) {
    if (postIds.length === 0) return new Set<string>();
    const params: unknown[] = [wallet];
    const r = await this.db.query<{ post_id: string }>(`SELECT post_id FROM ${REACTION_TABLE[kind]} WHERE wallet = $1 AND post_id IN ${inList(postIds, params)}`, params);
    return new Set(r.rows.map((x) => x.post_id));
  }
  async listReposts(q: { followedBy?: string; wallet?: string; before?: number; limit: number }) {
    const params: unknown[] = [];
    const where: string[] = [];
    if (q.followedBy !== undefined) {
      params.push(q.followedBy);
      const me = `$${params.length}`;
      where.push(`(wallet = ${me} OR wallet IN (SELECT followee FROM social_follows WHERE follower = ${me}))`);
    } else {
      params.push(q.wallet ?? "");
      where.push(`wallet = $${params.length}`);
    }
    if (q.before !== undefined) {
      params.push(q.before);
      where.push(`created_at < $${params.length}`);
    }
    params.push(q.limit);
    const r = await this.db.query<Raw>(`SELECT wallet, post_id, created_at FROM social_reposts WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT $${params.length}`, params);
    return r.rows.map((x) => ({ wallet: String(x.wallet), postId: String(x.post_id), createdAt: num(x.created_at) }));
  }
  async listBookmarks(wallet: string, before: number | undefined, limit: number) {
    const params: unknown[] = [wallet];
    let where = "wallet = $1";
    if (before !== undefined) {
      params.push(before);
      where += ` AND created_at < $${params.length}`;
    }
    params.push(limit);
    const r = await this.db.query<Raw>(`SELECT post_id, created_at FROM social_bookmarks WHERE ${where} ORDER BY created_at DESC LIMIT $${params.length}`, params);
    return r.rows.map((x) => ({ postId: String(x.post_id), createdAt: num(x.created_at) }));
  }
  async follow(follower: string, followee: string, at: number) {
    return this.db.tx(async (q) => {
      const has = await q.query("SELECT 1 FROM social_follows WHERE follower = $1 AND followee = $2", [follower, followee]);
      if (has.rows.length > 0) return false;
      await q.query("INSERT INTO social_follows (follower, followee, created_at) VALUES ($1, $2, $3)", [follower, followee, at]);
      return true;
    });
  }
  async unfollow(follower: string, followee: string) {
    const r = await this.db.query("DELETE FROM social_follows WHERE follower = $1 AND followee = $2", [follower, followee]);
    return Boolean(r.rowCount);
  }
  async isFollowing(follower: string, followee: string) {
    const r = await this.db.query("SELECT 1 FROM social_follows WHERE follower = $1 AND followee = $2", [follower, followee]);
    return r.rows.length > 0;
  }
  async followCounts(wallet: string) {
    const a = await this.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM social_follows WHERE followee = $1", [wallet]);
    const b = await this.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM social_follows WHERE follower = $1", [wallet]);
    return { followers: Number(a.rows[0]?.n ?? 0), following: Number(b.rows[0]?.n ?? 0) };
  }
  async listFollowers(wallet: string, limit: number) {
    const r = await this.db.query<{ follower: string }>("SELECT follower FROM social_follows WHERE followee = $1 ORDER BY created_at DESC LIMIT $2", [wallet, limit]);
    return r.rows.map((x) => x.follower);
  }
  async listFollowing(wallet: string, limit: number) {
    const r = await this.db.query<{ followee: string }>("SELECT followee FROM social_follows WHERE follower = $1 ORDER BY created_at DESC LIMIT $2", [wallet, limit]);
    return r.rows.map((x) => x.followee);
  }
  async insertNotification(row: NotificationRow) {
    await this.db.query("INSERT INTO social_notifications (id, wallet, kind, actor, post_id, created_at, read_at) VALUES ($1, $2, $3, $4, $5, $6, $7)", [row.id, row.wallet, row.kind, row.actor, row.postId, row.createdAt, row.readAt]);
  }
  async listNotifications(wallet: string, before: number | undefined, limit: number) {
    const params: unknown[] = [wallet];
    let where = "wallet = $1";
    if (before !== undefined) {
      params.push(before);
      where += ` AND created_at < $${params.length}`;
    }
    params.push(limit);
    const r = await this.db.query<Raw>(`SELECT id, wallet, kind, actor, post_id, created_at, read_at FROM social_notifications WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length}`, params);
    return r.rows.map((x) => ({ id: String(x.id), wallet: String(x.wallet), kind: String(x.kind) as NotificationKind, actor: String(x.actor), postId: strOrNull(x.post_id), createdAt: num(x.created_at), readAt: numOrNull(x.read_at) }));
  }
  async unreadCount(wallet: string) {
    const r = await this.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM social_notifications WHERE wallet = $1 AND read_at IS NULL", [wallet]);
    return Number(r.rows[0]?.n ?? 0);
  }
  async markRead(wallet: string, at: number) {
    await this.db.query("UPDATE social_notifications SET read_at = $2 WHERE wallet = $1 AND read_at IS NULL", [wallet, at]);
  }
}

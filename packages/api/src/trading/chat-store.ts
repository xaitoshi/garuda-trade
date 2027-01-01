import type { Db } from "@garuda/db";

export interface ChatThread {
  id: string;
  owner: string;
  /** Display title, usually the first prompt. */
  title?: string;
  /** JSON of the last parsed strategy spec. */
  spec?: string;
  lastBacktestId?: string;
  createdAt: number;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  threadId: string;
  seq: number;
  role: "user" | "assistant";
  content: string;
  /** JSON: the run card (spec, backtestId, stats) for an assistant message that ran a backtest. */
  meta?: string;
  createdAt: number;
}

export interface ChatUsage {
  costMicroUsd: number;
  tokensIn: number;
  tokensOut: number;
  requests: number;
}

/** Owner key `*` holds the process-wide total for a day. */
export const GLOBAL_OWNER = "*";

export interface ChatStore {
  createThread(t: ChatThread): Promise<void>;
  getThread(id: string): Promise<ChatThread | undefined>;
  latestThread(owner: string, since: number): Promise<ChatThread | undefined>;
  listThreads(owner: string, since: number, limit: number): Promise<ChatThread[]>;
  updateThread(id: string, patch: { spec?: string; lastBacktestId?: string; title?: string; updatedAt: number }): Promise<void>;
  deleteThread(id: string): Promise<void>;
  addMessage(m: ChatMessage): Promise<void>;
  messages(threadId: string): Promise<ChatMessage[]>;
  /** Delete threads (and their messages) last touched before `olderThan`. Returns the thread count. */
  pruneThreads(olderThan: number): Promise<number>;
  addUsage(owner: string, day: string, delta: Omit<ChatUsage, "requests">): Promise<void>;
  usage(owner: string, day: string): Promise<ChatUsage>;
}

const zero = (): ChatUsage => ({ costMicroUsd: 0, tokensIn: 0, tokensOut: 0, requests: 0 });

export class MemoryChatStore implements ChatStore {
  threads = new Map<string, ChatThread>();
  msgs: ChatMessage[] = [];
  usages = new Map<string, ChatUsage>();

  async createThread(t: ChatThread) {
    this.threads.set(t.id, { ...t });
  }
  async getThread(id: string) {
    const t = this.threads.get(id);
    return t ? { ...t } : undefined;
  }
  async latestThread(owner: string, since: number) {
    return [...this.threads.values()].filter((t) => t.owner === owner && t.updatedAt >= since).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  }
  async listThreads(owner: string, since: number, limit: number) {
    return [...this.threads.values()].filter((t) => t.owner === owner && t.updatedAt >= since).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }
  async updateThread(id: string, patch: { spec?: string; lastBacktestId?: string; title?: string; updatedAt: number }) {
    const t = this.threads.get(id);
    if (!t) return;
    if (patch.spec !== undefined) t.spec = patch.spec;
    if (patch.lastBacktestId !== undefined) t.lastBacktestId = patch.lastBacktestId;
    if (patch.title !== undefined) t.title = patch.title;
    t.updatedAt = patch.updatedAt;
  }
  async deleteThread(id: string) {
    this.threads.delete(id);
    this.msgs = this.msgs.filter((m) => m.threadId !== id);
  }
  async addMessage(m: ChatMessage) {
    this.msgs.push({ ...m });
  }
  async messages(threadId: string) {
    return this.msgs.filter((m) => m.threadId === threadId).sort((a, b) => a.seq - b.seq).map((m) => ({ ...m }));
  }
  async pruneThreads(olderThan: number) {
    const dead = [...this.threads.values()].filter((t) => t.updatedAt < olderThan).map((t) => t.id);
    for (const id of dead) this.threads.delete(id);
    this.msgs = this.msgs.filter((m) => !dead.includes(m.threadId));
    return dead.length;
  }
  async addUsage(owner: string, day: string, d: Omit<ChatUsage, "requests">) {
    const k = `${owner}|${day}`;
    const u = this.usages.get(k) ?? zero();
    u.costMicroUsd += d.costMicroUsd;
    u.tokensIn += d.tokensIn;
    u.tokensOut += d.tokensOut;
    u.requests += 1;
    this.usages.set(k, u);
  }
  async usage(owner: string, day: string) {
    return { ...(this.usages.get(`${owner}|${day}`) ?? zero()) };
  }
}

function threadFrom(row: Record<string, unknown>): ChatThread {
  return {
    id: String(row.id),
    owner: String(row.owner),
    title: row.title == null || row.title === "" ? undefined : String(row.title),
    spec: row.spec == null ? undefined : String(row.spec),
    lastBacktestId: row.last_backtest_id == null ? undefined : String(row.last_backtest_id),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

export class PgChatStore implements ChatStore {
  constructor(private readonly db: Db) {}

  async createThread(t: ChatThread) {
    await this.db.query(
      "INSERT INTO sandbox_chat_threads (id, owner, title, spec, last_backtest_id, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [t.id, t.owner, t.title ?? null, t.spec ?? null, t.lastBacktestId ?? null, t.createdAt, t.updatedAt],
    );
  }
  async getThread(id: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM sandbox_chat_threads WHERE id = $1", [id]);
    return r.rows[0] ? threadFrom(r.rows[0]) : undefined;
  }
  async latestThread(owner: string, since: number) {
    const r = await this.db.query<Record<string, unknown>>(
      "SELECT * FROM sandbox_chat_threads WHERE owner = $1 AND updated_at >= $2 ORDER BY updated_at DESC LIMIT 1",
      [owner, since],
    );
    return r.rows[0] ? threadFrom(r.rows[0]) : undefined;
  }
  async listThreads(owner: string, since: number, limit: number) {
    const r = await this.db.query<Record<string, unknown>>(
      "SELECT * FROM sandbox_chat_threads WHERE owner = $1 AND updated_at >= $2 ORDER BY updated_at DESC LIMIT $3",
      [owner, since, limit],
    );
    return r.rows.map(threadFrom);
  }
  async updateThread(id: string, patch: { spec?: string; lastBacktestId?: string; title?: string; updatedAt: number }) {
    await this.db.query(
      "UPDATE sandbox_chat_threads SET spec = COALESCE($1, spec), last_backtest_id = COALESCE($2, last_backtest_id), title = COALESCE($3, title), updated_at = $4 WHERE id = $5",
      [patch.spec ?? null, patch.lastBacktestId ?? null, patch.title ?? null, patch.updatedAt, id],
    );
  }
  async deleteThread(id: string) {
    await this.db.query("DELETE FROM sandbox_chat_messages WHERE thread_id = $1", [id]);
    await this.db.query("DELETE FROM sandbox_chat_threads WHERE id = $1", [id]);
  }
  async addMessage(m: ChatMessage) {
    await this.db.query(
      "INSERT INTO sandbox_chat_messages (id, thread_id, seq, role, content, meta, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [m.id, m.threadId, m.seq, m.role, m.content, m.meta ?? null, m.createdAt],
    );
  }
  async messages(threadId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM sandbox_chat_messages WHERE thread_id = $1 ORDER BY seq", [threadId]);
    return r.rows.map((row) => ({
      id: String(row.id),
      threadId: String(row.thread_id),
      seq: Number(row.seq),
      role: String(row.role) as ChatMessage["role"],
      content: String(row.content),
      meta: row.meta == null ? undefined : String(row.meta),
      createdAt: Number(row.created_at),
    }));
  }
  async pruneThreads(olderThan: number) {
    const dead = await this.db.query<Record<string, unknown>>("SELECT id FROM sandbox_chat_threads WHERE updated_at < $1", [olderThan]);
    for (const row of dead.rows) {
      await this.db.query("DELETE FROM sandbox_chat_messages WHERE thread_id = $1", [row.id]);
      await this.db.query("DELETE FROM sandbox_chat_threads WHERE id = $1", [row.id]);
    }
    return dead.rows.length;
  }
  async addUsage(owner: string, day: string, d: Omit<ChatUsage, "requests">) {
    await this.db.query("INSERT INTO sandbox_chat_usage (owner, day) VALUES ($1,$2) ON CONFLICT (owner, day) DO NOTHING", [owner, day]);
    await this.db.query(
      "UPDATE sandbox_chat_usage SET cost_micro_usd = cost_micro_usd + $1, tokens_in = tokens_in + $2, tokens_out = tokens_out + $3, requests = requests + 1 WHERE owner = $4 AND day = $5",
      [d.costMicroUsd, d.tokensIn, d.tokensOut, owner, day],
    );
  }
  async usage(owner: string, day: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM sandbox_chat_usage WHERE owner = $1 AND day = $2", [owner, day]);
    const row = r.rows[0];
    if (!row) return zero();
    return { costMicroUsd: Number(row.cost_micro_usd), tokensIn: Number(row.tokens_in), tokensOut: Number(row.tokens_out), requests: Number(row.requests) };
  }
}

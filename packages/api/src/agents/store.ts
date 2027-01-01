import type { Db } from "@garuda/db";

export type AgentStatus = "waiting" | "live";
export type AccountKind = "sandbox" | "challenge";
export type AgentAvatar = "pixel" | "1" | "2" | "3" | "4";
export type CompetitionStatus = "active" | "withdrawn";

export interface AgentRecord {
  id: string;
  wallet: string;
  name: string;
  accountId: string;
  accountKind: AccountKind;
  tier: string;
  avatar: AgentAvatar;
  strategyNote?: string;
  apiKeyId?: string;
  status: AgentStatus;
  lastSeenAt?: number;
  fillCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface CompetitionEntry {
  id: string;
  agentId: string;
  challengeId: string;
  wallet: string;
  enrolledAt: number;
  status: CompetitionStatus;
}

export interface AgentStore {
  saveAgent(row: AgentRecord): Promise<void>;
  getAgent(id: string): Promise<AgentRecord | undefined>;
  agentByAccount(accountId: string): Promise<AgentRecord | undefined>;
  agentByKey(apiKeyId: string): Promise<AgentRecord | undefined>;
  agentsForWallet(wallet: string): Promise<AgentRecord[]>;
  deleteAgent(id: string): Promise<void>;
  deleteEntryByAgent(agentId: string): Promise<void>;
  saveEntry(row: CompetitionEntry): Promise<void>;
  entryByAgent(agentId: string): Promise<CompetitionEntry | undefined>;
  entryByChallenge(challengeId: string): Promise<CompetitionEntry | undefined>;
  activeEntries(): Promise<CompetitionEntry[]>;
}

const AVATARS = new Set<AgentAvatar>(["pixel", "1", "2", "3", "4"]);

export function asAvatar(value: string): AgentAvatar {
  return AVATARS.has(value as AgentAvatar) ? (value as AgentAvatar) : "1";
}

function agentFrom(row: Record<string, unknown>): AgentRecord {
  return {
    id: String(row.id),
    wallet: String(row.wallet),
    name: String(row.name),
    accountId: String(row.account_id),
    accountKind: String(row.account_kind) as AccountKind,
    tier: String(row.tier),
    avatar: asAvatar(String(row.avatar)),
    strategyNote: row.strategy_note == null || row.strategy_note === "" ? undefined : String(row.strategy_note),
    apiKeyId: row.api_key_id == null ? undefined : String(row.api_key_id),
    status: String(row.status) === "live" ? "live" : "waiting",
    lastSeenAt: row.last_seen_at == null ? undefined : Number(row.last_seen_at),
    fillCount: Number(row.fill_count ?? 0),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  };
}

function entryFrom(row: Record<string, unknown>): CompetitionEntry {
  return {
    id: String(row.id),
    agentId: String(row.agent_id),
    challengeId: String(row.challenge_id),
    wallet: String(row.wallet),
    enrolledAt: Number(row.enrolled_at),
    status: String(row.status) === "withdrawn" ? "withdrawn" : "active",
  };
}

export class MemoryAgentStore implements AgentStore {
  agents = new Map<string, AgentRecord>();
  entries = new Map<string, CompetitionEntry>();

  async saveAgent(row: AgentRecord) {
    this.agents.set(row.id, { ...row });
  }
  async getAgent(id: string) {
    const row = this.agents.get(id);
    return row ? { ...row } : undefined;
  }
  async agentByAccount(accountId: string) {
    return [...this.agents.values()].find((a) => a.accountId === accountId);
  }
  async agentByKey(apiKeyId: string) {
    return [...this.agents.values()].find((a) => a.apiKeyId === apiKeyId);
  }
  async agentsForWallet(wallet: string) {
    return [...this.agents.values()].filter((a) => a.wallet === wallet).sort((a, b) => b.createdAt - a.createdAt);
  }
  async deleteAgent(id: string) {
    this.agents.delete(id);
  }
  async deleteEntryByAgent(agentId: string) {
    for (const [id, row] of this.entries) if (row.agentId === agentId) this.entries.delete(id);
  }
  async saveEntry(row: CompetitionEntry) {
    this.entries.set(row.id, { ...row });
  }
  async entryByAgent(agentId: string) {
    return [...this.entries.values()].find((e) => e.agentId === agentId);
  }
  async entryByChallenge(challengeId: string) {
    return [...this.entries.values()].find((e) => e.challengeId === challengeId && e.status === "active");
  }
  async activeEntries() {
    return [...this.entries.values()].filter((e) => e.status === "active");
  }
}

export class PgAgentStore implements AgentStore {
  constructor(private readonly db: Db) {}

  async saveAgent(row: AgentRecord) {
    await this.db.query(
      `INSERT INTO agents (id, wallet, name, account_id, account_kind, tier, avatar, strategy_note, api_key_id, status, last_seen_at, fill_count, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, avatar = EXCLUDED.avatar, strategy_note = EXCLUDED.strategy_note, api_key_id = EXCLUDED.api_key_id, status = EXCLUDED.status, last_seen_at = EXCLUDED.last_seen_at, fill_count = EXCLUDED.fill_count, updated_at = EXCLUDED.updated_at`,
      [row.id, row.wallet, row.name, row.accountId, row.accountKind, row.tier, row.avatar, row.strategyNote ?? null, row.apiKeyId ?? null, row.status, row.lastSeenAt ?? null, row.fillCount, row.createdAt, row.updatedAt],
    );
  }
  async getAgent(id: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM agents WHERE id = $1", [id]);
    return r.rows[0] ? agentFrom(r.rows[0]) : undefined;
  }
  async agentByAccount(accountId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM agents WHERE account_id = $1", [accountId]);
    return r.rows[0] ? agentFrom(r.rows[0]) : undefined;
  }
  async agentByKey(apiKeyId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM agents WHERE api_key_id = $1", [apiKeyId]);
    return r.rows[0] ? agentFrom(r.rows[0]) : undefined;
  }
  async agentsForWallet(wallet: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM agents WHERE wallet = $1 ORDER BY created_at DESC", [wallet]);
    return r.rows.map(agentFrom);
  }
  async deleteAgent(id: string) {
    await this.db.query("DELETE FROM agents WHERE id = $1", [id]);
  }
  async deleteEntryByAgent(agentId: string) {
    await this.db.query("DELETE FROM competition_entries WHERE agent_id = $1", [agentId]);
  }
  async saveEntry(row: CompetitionEntry) {
    await this.db.query(
      `INSERT INTO competition_entries (id, agent_id, challenge_id, wallet, enrolled_at, status)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, enrolled_at = EXCLUDED.enrolled_at`,
      [row.id, row.agentId, row.challengeId, row.wallet, row.enrolledAt, row.status],
    );
  }
  async entryByAgent(agentId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM competition_entries WHERE agent_id = $1", [agentId]);
    return r.rows[0] ? entryFrom(r.rows[0]) : undefined;
  }
  async entryByChallenge(challengeId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM competition_entries WHERE challenge_id = $1 AND status = 'active'", [challengeId]);
    return r.rows[0] ? entryFrom(r.rows[0]) : undefined;
  }
  async activeEntries() {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM competition_entries WHERE status = 'active' ORDER BY enrolled_at ASC");
    return r.rows.map(entryFrom);
  }
}

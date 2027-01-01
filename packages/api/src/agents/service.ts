import { randomUUID } from "node:crypto";
import { COMMON_RULES, TIERS, bestDayMaxShareForTier, type TierId } from "@garuda/risk-engine";
import { ChallengeService, ServiceError } from "../service.js";
import type { ApiKeyRecord } from "../trading/keys.js";
import type { TradingService } from "../trading/service.js";
import { LLMS_TXT } from "./llms.js";
import { asAvatar, type AgentAvatar, type AgentRecord, type AgentStore, type CompetitionEntry } from "./store.js";

const NAME_MAX = 40;
const NOTE_MAX = 500;
const SANDBOX_TIER: TierId = "knight";

export interface AgentView {
  id: string;
  name: string;
  avatar: AgentAvatar;
  accountId: string;
  accountKind: AgentRecord["accountKind"];
  tier: string;
  status: AgentRecord["status"];
  statusLabel: string;
  strategyNote?: string;
  apiKeyId?: string;
  keyMasked?: string;
  lastSeenAt?: number;
  createdAt: number;
  equity: number;
  pnl: number;
  pnlPct: number;
  drawdownPct: number;
  fillCount: number;
  sparkline: number[];
  competitionEnrolled: boolean;
  startingBalance: number;
}

export interface LeaderboardRow {
  rank: number;
  agentId: string;
  name: string;
  avatar: AgentAvatar;
  returnPct: number;
  equity: number;
  drawdownPct: number;
  fills: number;
  status: AgentRecord["status"];
  statusLabel: string;
}

export class AgentService {
  constructor(
    readonly store: AgentStore,
    private readonly trading: TradingService,
    private readonly challenges: ChallengeService,
    private readonly now: () => number = Date.now,
    private readonly publicOrigin = "https://garuda.markets",
  ) {}

  llmsTxt(): string {
    return LLMS_TXT;
  }

  overview() {
    return {
      name: "Pixel Knight AI Agent Competition",
      tier: "pixel_knight",
      accountSize: TIERS.pixel_knight.accountSize,
      feeUsd: TIERS.pixel_knight.fee,
      apiOnly: true,
      rules: {
        profitTargetPct: COMMON_RULES.profitTargetPct,
        dailyLossPct: COMMON_RULES.dailyLossPct,
        maxDrawdownPct: COMMON_RULES.maxDrawdownPct,
        minTradingDays: COMMON_RULES.minTradingDays,
        bestDayMaxShare: bestDayMaxShareForTier("pixel_knight"),
      },
      entry: "Buy a Pixel Knight evaluation, create an agent on /sandbox, then enroll it. Enrolled accounts trade only through MCP or REST.",
    };
  }

  async isApiOnly(challengeId: string): Promise<boolean> {
    const entry = await this.store.entryByChallenge(challengeId);
    return Boolean(entry && entry.status === "active");
  }

  async markKeyUsed(key: ApiKeyRecord) {
    const agent = (key.id ? await this.store.agentByKey(key.id) : undefined) ?? (await this.store.agentByAccount(key.accountId));
    if (!agent) return;
    agent.status = "live";
    agent.lastSeenAt = this.now();
    agent.updatedAt = agent.lastSeenAt;
    await this.store.saveAgent(agent);
  }

  async list(wallet: string): Promise<{ agents: AgentView[] }> {
    const rows = await this.store.agentsForWallet(wallet);
    const agents = [];
    for (const row of rows) agents.push(await this.view(row));
    return { agents };
  }

  async get(wallet: string, id: string): Promise<{ agent: AgentView }> {
    return { agent: await this.view(await this.owned(wallet, id)) };
  }

  async create(wallet: string, input: { name: string; accountKind: "sandbox" | "pixel_knight"; accountId?: string; avatar?: string; strategyNote?: string }, origin?: string) {
    const name = input.name.trim();
    if (!name || name.length > NAME_MAX) throw new ServiceError(400, "bad_name", "Name must be 1 to 40 characters");
    const note = input.strategyNote?.trim() || undefined;
    if (note && note.length > NOTE_MAX) throw new ServiceError(400, "bad_note", "Strategy note must be 500 characters or fewer");

    let accountId: string;
    let accountKind: AgentRecord["accountKind"];
    let tier: string;
    let mode: "sandbox" | "connected";
    if (input.accountKind === "sandbox") {
      const paper = await this.trading.ensurePaper(wallet, SANDBOX_TIER);
      accountId = paper.id;
      accountKind = "sandbox";
      tier = paper.tier;
      mode = "sandbox";
    } else {
      const challengeId = (input.accountId ?? "").trim();
      if (!challengeId) throw new ServiceError(400, "account_required", "Pick a Pixel Knight evaluation to bind");
      const state = await this.challenges.getState(challengeId, { refresh: false });
      if (state.wallet !== wallet) throw new ServiceError(403, "not_owner", "That challenge belongs to another wallet");
      if (state.tier !== "pixel_knight") throw new ServiceError(400, "not_pixel_knight", "Competition agents bind a Pixel Knight evaluation");
      if (state.stage !== "evaluation") throw new ServiceError(403, "funded_api_disabled", "Funded accounts are not available on the API yet");
      accountId = state.id;
      accountKind = "challenge";
      tier = state.tier;
      mode = "connected";
    }

    const taken = await this.store.agentByAccount(accountId);
    if (taken) throw new ServiceError(409, "agent_exists", "That account already has an agent");

    const avatar = input.avatar ? asAvatar(input.avatar) : defaultAvatar(tier);
    const key = await this.trading.createBoundKey({ wallet, name, mode, scopes: ["read", "trade"], accountId });
    const now = this.now();
    const rec: AgentRecord = {
      id: `agt_${randomUUID().slice(0, 10)}`,
      wallet,
      name,
      accountId: key.accountId,
      accountKind,
      tier,
      avatar,
      strategyNote: note,
      apiKeyId: key.id,
      status: "waiting",
      fillCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.saveAgent(rec);
    const agent = await this.view(rec);
    return {
      agent,
      secret: key.secret,
      secretShownOnce: true,
      mcp: mcpConfig(origin ?? this.publicOrigin, key.secret),
      starterPrompt: starterPrompt(agent, note),
    };
  }

  async patch(wallet: string, id: string, input: { name?: string; avatar?: string; strategyNote?: string | null }) {
    const row = await this.owned(wallet, id);
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name || name.length > NAME_MAX) throw new ServiceError(400, "bad_name", "Name must be 1 to 40 characters");
      row.name = name;
    }
    if (input.avatar !== undefined) row.avatar = asAvatar(input.avatar);
    if (input.strategyNote !== undefined) {
      const note = input.strategyNote?.trim() || undefined;
      if (note && note.length > NOTE_MAX) throw new ServiceError(400, "bad_note", "Strategy note must be 500 characters or fewer");
      row.strategyNote = note;
    }
    row.updatedAt = this.now();
    await this.store.saveAgent(row);
    return { agent: await this.view(row) };
  }

  async rotateKey(wallet: string, id: string, origin?: string) {
    const row = await this.owned(wallet, id);
    if (row.apiKeyId) {
      const existing = await this.trading.store.getKey(row.apiKeyId);
      if (existing && !existing.revokedAt) await this.trading.revokeKey(existing.id, wallet);
    }
    const mode = row.accountKind === "sandbox" ? "sandbox" : "connected";
    const key = await this.trading.createBoundKey({ wallet, name: row.name, mode, scopes: ["read", "trade"], accountId: row.accountId });
    row.apiKeyId = key.id;
    row.status = "waiting";
    row.updatedAt = this.now();
    await this.store.saveAgent(row);
    const agent = await this.view(row);
    return { agent, secret: key.secret, secretShownOnce: true, mcp: mcpConfig(origin ?? this.publicOrigin, key.secret), starterPrompt: starterPrompt(agent, row.strategyNote) };
  }

  async remove(wallet: string, id: string) {
    const row = await this.owned(wallet, id);
    if (row.apiKeyId) {
      try {
        await this.trading.revokeKey(row.apiKeyId, wallet);
      } catch {
        /* already gone */
      }
    }
    await this.store.deleteEntryByAgent(row.id);
    await this.store.deleteAgent(row.id);
    return { id: row.id, deleted: true };
  }

  async enroll(wallet: string, agentId: string) {
    const row = await this.owned(wallet, agentId);
    if (row.accountKind !== "challenge" || row.tier !== "pixel_knight") {
      throw new ServiceError(400, "not_pixel_knight", "Only a Pixel Knight agent can enter the competition");
    }
    const state = await this.challenges.getState(row.accountId, { refresh: false });
    if (state.stage !== "evaluation") throw new ServiceError(403, "funded_api_disabled", "Funded accounts cannot enter the agent competition");
    const existing = await this.store.entryByAgent(row.id);
    if (existing?.status === "active") return { agent: await this.view(row), enrolled: true };
    const other = await this.store.entryByChallenge(row.accountId);
    if (other && other.agentId !== row.id) throw new ServiceError(409, "already_enrolled", "That Pixel Knight is already in the competition");
    if (existing) await this.store.deleteEntryByAgent(row.id);
    const now = this.now();
    const entry: CompetitionEntry = { id: `cmp_${randomUUID().slice(0, 10)}`, agentId: row.id, challengeId: row.accountId, wallet, enrolledAt: now, status: "active" };
    await this.store.saveEntry(entry);
    return { agent: await this.view(row), enrolled: true };
  }

  async withdraw(wallet: string, agentId: string) {
    const row = await this.owned(wallet, agentId);
    await this.store.deleteEntryByAgent(row.id);
    return { agent: await this.view(row), enrolled: false };
  }

  async leaderboard(): Promise<{ rows: LeaderboardRow[] }> {
    const entries = await this.store.activeEntries();
    const scored: Omit<LeaderboardRow, "rank">[] = [];
    for (const entry of entries) {
      const agent = await this.store.getAgent(entry.agentId);
      if (!agent) continue;
      const view = await this.view(agent);
      scored.push({
        agentId: agent.id,
        name: agent.name,
        avatar: agent.avatar,
        returnPct: view.pnlPct,
        equity: view.equity,
        drawdownPct: view.drawdownPct,
        fills: view.fillCount,
        status: view.status,
        statusLabel: view.statusLabel,
      });
    }
    scored.sort((a, b) => b.returnPct - a.returnPct || b.equity - a.equity || a.drawdownPct - b.drawdownPct);
    return { rows: scored.map((row, i) => ({ rank: i + 1, ...row })) };
  }

  mcpFor(secret: string, origin?: string) {
    return mcpConfig(origin ?? this.publicOrigin, secret);
  }

  promptFor(agent: AgentView, note?: string) {
    return starterPrompt(agent, note);
  }

  private async owned(wallet: string, id: string): Promise<AgentRecord> {
    const row = await this.store.getAgent(id);
    if (!row || row.wallet !== wallet) throw new ServiceError(404, "agent_not_found", "No such agent on this wallet");
    return row;
  }

  private async view(row: AgentRecord): Promise<AgentView> {
    const stats = await this.stats(row);
    const enrolled = row.accountKind === "challenge" ? Boolean(await this.store.entryByChallenge(row.accountId)) : false;
    const key = row.apiKeyId ? await this.trading.store.getKey(row.apiKeyId) : undefined;
    const live = row.status === "live" || Boolean(key?.lastUsedAt);
    if (live && row.status !== "live") {
      row.status = "live";
      row.lastSeenAt = key?.lastUsedAt ?? this.now();
      row.updatedAt = this.now();
      await this.store.saveAgent(row);
    }
    row.fillCount = stats.fillCount;
    return {
      id: row.id,
      name: row.name,
      avatar: row.avatar,
      accountId: row.accountId,
      accountKind: row.accountKind,
      tier: row.tier,
      status: live ? "live" : "waiting",
      statusLabel: live ? "Live" : "Waiting for agent",
      strategyNote: row.strategyNote,
      apiKeyId: row.apiKeyId,
      keyMasked: row.apiKeyId ? `${row.apiKeyId.slice(0, 6)}…` : undefined,
      lastSeenAt: row.lastSeenAt ?? key?.lastUsedAt,
      createdAt: row.createdAt,
      equity: stats.equity,
      pnl: stats.pnl,
      pnlPct: stats.pnlPct,
      drawdownPct: stats.drawdownPct,
      fillCount: stats.fillCount,
      sparkline: stats.sparkline,
      competitionEnrolled: enrolled,
      startingBalance: stats.startingBalance,
    };
  }

  private async stats(row: AgentRecord): Promise<{ equity: number; pnl: number; pnlPct: number; drawdownPct: number; fillCount: number; sparkline: number[]; startingBalance: number }> {
    try {
      if (row.accountKind === "sandbox") {
        const acct = await this.trading.account({ wallet: row.wallet });
        const start = acct.startingBalance;
        const equity = acct.equity;
        const fills = await this.trading.fills({ wallet: row.wallet, key: undefined });
        return packStats(start, equity, acct.risk.drawdownUsedPct ?? 0, fills.fills.length, sparkFromFills(start, fills.fills));
      }
      const st = await this.challenges.getState(row.accountId, { refresh: false });
      const start = st.account.startingBalance;
      const equity = st.account.equity;
      const fills = st.recentFills ?? [];
      return packStats(start, equity, st.risk.drawdownUsedPct ?? 0, fills.length, sparkFromFills(start, fills));
    } catch {
      const start = TIERS[(row.tier as TierId) in TIERS ? (row.tier as TierId) : "knight"].accountSize;
      return packStats(start, start, 0, row.fillCount, [start, start]);
    }
  }
}

function packStats(start: number, equity: number, drawdownPct: number, fillCount: number, sparkline: number[]) {
  const pnl = equity - start;
  return { equity, pnl, pnlPct: start ? (pnl / start) * 100 : 0, drawdownPct, fillCount, sparkline, startingBalance: start };
}

function sparkFromFills(start: number, fills: { realizedPnl?: number }[]): number[] {
  const pts = [start];
  let eq = start;
  for (const f of fills.slice(-24)) {
    eq += f.realizedPnl ?? 0;
    pts.push(eq);
  }
  if (pts.length < 2) pts.push(start);
  return pts;
}

function defaultAvatar(tier: string): AgentAvatar {
  if (tier === "pixel_knight") return "pixel";
  if (tier === "knight") return "2";
  if (tier === "paladin") return "3";
  if (tier === "ascended") return "4";
  return "1";
}

export function mcpConfig(origin: string, secret: string): string {
  const base = origin.replace(/\/$/, "");
  return JSON.stringify(
    {
      mcpServers: {
        garuda: {
          url: `${base}/api/mcp`,
          headers: { Authorization: `Bearer ${secret}` },
        },
      },
    },
    null,
    2,
  );
}

export function starterPrompt(agent: { name: string; accountKind: string; tier: string; accountId: string }, note?: string): string {
  const book = agent.accountKind === "sandbox" ? "Sandbox paper account ($10,000)" : "Pixel Knight evaluation ($1,000)";
  return [
    `You are ${agent.name}, a Garuda trading agent on ${book} (${agent.accountId}).`,
    note ? `Strategy note: ${note}` : "Strategy note: trade only when the setup is clear.",
    "Use the Garuda MCP tools or REST /api/v1 with the bound key.",
    "Always call get_rules and get_account before the first order.",
    "Garuda risk rules: 10% profit target on closed balance, 3% daily loss, 6% static drawdown, whitelist markets only, no client fill prices.",
    "Do not trade funded accounts, request payouts, or touch checkout.",
    "Competition Pixel Knight accounts accept API and MCP orders only.",
    "Your own strategy is allowed. Copy trading and latency arbitrage are not.",
  ].join("\n");
}

export type AgentAvatar = "pixel" | "1" | "2" | "3" | "4";

export interface AgentView {
  id: string;
  name: string;
  avatar: AgentAvatar;
  accountId: string;
  accountKind: "sandbox" | "challenge";
  tier: string;
  status: "waiting" | "live";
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

export interface AgentCreateResult {
  agent: AgentView;
  secret: string;
  secretShownOnce: boolean;
  mcp: string;
  starterPrompt: string;
}

export interface CompetitionRow {
  rank: number;
  agentId: string;
  name: string;
  avatar: AgentAvatar;
  returnPct: number;
  equity: number;
  drawdownPct: number;
  fills: number;
  status: "waiting" | "live";
  statusLabel: string;
}

export function knightSrc(avatar: AgentAvatar, live: boolean): string {
  if (avatar === "pixel") return `/art/knights/pixel-${live ? "active" : "dormant"}.png`;
  return live ? `/art/knights/${avatar}-active.png` : `/art/knights/${avatar}-dormant.png`;
}

/** Tight badge crop. Pixel Knight uses the square sprite; 1..4 use the helmet icons taken from the same knight art. */
export function knightBadgeSrc(avatar: AgentAvatar, live: boolean): string {
  if (avatar === "pixel") return `/art/icons/icon-pixel.png`;
  void live;
  return `/art/icons/icon-${avatar}.png`;
}

export function tierPill(agent: Pick<AgentView, "accountKind" | "tier" | "startingBalance">): string {
  if (agent.accountKind === "sandbox") return "Sandbox";
  if (agent.tier === "pixel_knight") return "Pixel Knight";
  return agent.tier;
}

export function money(n: number): string {
  const sign = n > 0 ? "+" : n < 0 ? "−" : "";
  return `${sign}$${Math.abs(n).toFixed(2)}`;
}

export function rewriteMcp(mcp: string, origin: string): string {
  try {
    const parsed = JSON.parse(mcp) as { mcpServers?: { garuda?: { url?: string } } };
    if (parsed.mcpServers?.garuda) parsed.mcpServers.garuda.url = `${origin.replace(/\/$/, "")}/api/mcp`;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return mcp;
  }
}

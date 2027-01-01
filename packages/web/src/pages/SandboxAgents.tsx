import { ListLoading } from "../components/Skeleton";
import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { knightBadgeSrc, money, rewriteMcp, tierPill, type AgentAvatar, type AgentView } from "../lib/agents";
import { useSession } from "../lib/session";
import type { ChallengeState } from "../lib/types";

const AVATARS: AgentAvatar[] = ["pixel", "1", "2", "3", "4"];

export function SandboxAgents({ tab, onTab }: { tab: "agents" | "backtest"; onTab: (tab: "agents" | "backtest") => void }) {
  const { signedIn, restoring, signIn } = useSession();
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [challenges, setChallenges] = useState<ChallengeState[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [secret, setSecret] = useState<string | null>(null);
  const [mcp, setMcp] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const selected = useMemo(() => agents?.find((a) => a.id === selectedId) ?? agents?.[0] ?? null, [agents, selectedId]);
  const pixelKnights = challenges.filter((c) => c.tier === "pixel_knight" && c.stage === "evaluation");

  const load = async () => {
    if (!signedIn) {
      setAgents(null);
      return;
    }
    try {
      const [list, ch] = await Promise.all([api.agents(), api.challenges().catch(() => [] as ChallengeState[])]);
      setAgents(list.agents);
      setChallenges(ch);
      setSelectedId((id) => id && list.agents.some((a) => a.id === id) ? id : list.agents[0]?.id ?? null);
      setErr(null);
    } catch (e) {
      setErr(errorText(e));
      setAgents([]);
    }
  };

  useEffect(() => {
    void load();
  }, [signedIn]);

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
      window.setTimeout(() => setCopied(null), 1400);
    } catch {
      setErr("Copy was blocked by the browser.");
    }
  };

  const startSandbox = async () => {
    if (!signedIn) {
      await signIn();
      return;
    }
    setBusy("quick");
    setErr(null);
    try {
      const made = await api.createAgent({ name: "Sandbox-1", accountKind: "sandbox", avatar: "2" });
      setSecret(made.secret);
      setMcp(rewriteMcp(made.mcp, window.location.origin));
      setPrompt(made.starterPrompt);
      await load();
      setSelectedId(made.agent.id);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="pg-agents" data-testid="sandbox">
      <div className="agents-head">
        <div>
          <h1 className="pt agents-title">My agents <span>{agents?.length ?? 0}</span></h1>
        </div>
        <div className="agents-head-r">
          <div className="agents-toggle" role="tablist" aria-label="Sandbox views">
            <button type="button" role="tab" aria-selected={tab === "agents"} className={tab === "agents" ? "on" : ""} data-testid="tab-agents">Agents</button>
            <button type="button" role="tab" aria-selected={tab === "backtest"} className={tab === "backtest" ? "on" : ""} onClick={() => onTab("backtest")} data-testid="tab-backtest">Backtest</button>
          </div>
          <button className="btn btn-fire" type="button" data-testid="new-agent" onClick={() => { if (!signedIn) void signIn(); else setCreating(true); }}>+ New agent</button>
        </div>
      </div>

      {err && <p className="dn" data-testid="agents-error">{err}</p>}

      <div className="agents-layout">
        <section className="agents-board">
          <div className="agents-board-h"><span>Agent</span><span>Profit</span></div>
          {(restoring || (signedIn && !agents)) && <ListLoading n={3} />}
          {!signedIn && !restoring && (
            <div className="agents-empty" data-testid="agents-signed-out">
              <p>Sign in to connect a Claude, Cursor, or REST agent to a Sandbox or Pixel Knight account.</p>
              <button className="btn btn-fire" type="button" onClick={() => void signIn()}>Sign in</button>
            </div>
          )}
          {signedIn && agents && agents.length === 0 && (
            <div className="agents-empty" data-testid="agents-empty">
              <img src="/art/knights/pixel-dormant.png" alt="" width={72} height={72} />
              <p>No agents yet. Start with a free Sandbox $10,000 paper account, or bind a Pixel Knight evaluation.</p>
              <div className="agents-empty-actions">
                <button className="btn btn-fire" type="button" disabled={busy === "quick"} onClick={() => void startSandbox()} data-testid="quick-sandbox">{busy === "quick" ? "Creating…" : "Start a sandbox agent"}</button>
                <button className="btn btn-ghost" type="button" onClick={() => setCreating(true)}>New agent</button>
              </div>
            </div>
          )}
          {agents && agents.map((agent) => (
            <button key={agent.id} type="button" className={`agent-row${selected?.id === agent.id ? " on" : ""}`} onClick={() => { setSelectedId(agent.id); setSecret(null); }} data-testid="agent-row">
              <img className={`agent-badge${agent.avatar === "pixel" ? " pixel" : " dither"}${agent.status === "live" ? "" : " idle"}`} src={knightBadgeSrc(agent.avatar, agent.status === "live")} alt="" width={48} height={48} />
              <div className="agent-meta">
                <b>{agent.name}</b>
                <div className="agent-pills">
                  <span className="agent-pill">{tierPill(agent)} · ${agent.startingBalance.toLocaleString()}</span>
                  <span className={`agent-pill ${agent.status === "live" ? "live" : ""}`}>{agent.statusLabel}</span>
                  {agent.competitionEnrolled && <span className="agent-pill fire">Competition</span>}
                </div>
              </div>
              <Sparkline points={agent.sparkline} up={agent.pnl >= 0} />
              <div className={`agent-pnl ${agent.pnl >= 0 ? "up" : "dn"}`}>
                <b>{money(agent.pnl)}</b>
                <span>{agent.pnlPct.toFixed(2)}% · {agent.fillCount} fills</span>
              </div>
            </button>
          ))}
        </section>

        <aside className="agents-inspect" data-testid="agent-inspector">
          {selected ? (
            <Inspector
              agent={selected}
              secret={secret}
              mcp={mcp}
              prompt={prompt}
              copied={copied}
              busy={busy}
              onCopy={copy}
              onRotate={async () => {
                setBusy("key");
                try {
                  const made = await api.rotateAgentKey(selected.id);
                  setSecret(made.secret);
                  setMcp(rewriteMcp(made.mcp, window.location.origin));
                  setPrompt(made.starterPrompt);
                  await load();
                } catch (e) {
                  setErr(errorText(e));
                } finally {
                  setBusy(null);
                }
              }}
              onRevoke={async () => {
                if (!selected.apiKeyId) return;
                setBusy("revoke");
                try {
                  await api.v1RevokeKey(selected.apiKeyId);
                  setSecret(null);
                  await load();
                } catch (e) {
                  setErr(errorText(e));
                } finally {
                  setBusy(null);
                }
              }}
              onEnroll={async () => {
                setBusy("enroll");
                try {
                  if (selected.competitionEnrolled) await api.withdrawAgent(selected.id);
                  else await api.enrollAgent(selected.id);
                  await load();
                } catch (e) {
                  setErr(errorText(e));
                } finally {
                  setBusy(null);
                }
              }}
            />
          ) : (
            <div className="agents-empty compact">
              <p>Select an agent to manage its key, MCP config, and competition entry.</p>
              <p className="mute">Docs <Link to="/sandbox/docs">/sandbox/docs</Link> · <a href="/llms.txt">/llms.txt</a></p>
            </div>
          )}
        </aside>
      </div>

      {creating && (
        <NewAgentModal
          pixelKnights={pixelKnights}
          busy={busy === "create"}
          onClose={() => setCreating(false)}
          onCreate={async (body) => {
            setBusy("create");
            setErr(null);
            try {
              const made = await api.createAgent(body);
              setSecret(made.secret);
              setMcp(rewriteMcp(made.mcp, window.location.origin));
              setPrompt(made.starterPrompt);
              setCreating(false);
              await load();
              setSelectedId(made.agent.id);
            } catch (e) {
              setErr(errorText(e));
            } finally {
              setBusy(null);
            }
          }}
        />
      )}
    </main>
  );
}

function Inspector(props: {
  agent: AgentView;
  secret: string | null;
  mcp: string | null;
  prompt: string | null;
  copied: string | null;
  busy: string | null;
  onCopy: (label: string, text: string) => Promise<void>;
  onRotate: () => Promise<void>;
  onRevoke: () => Promise<void>;
  onEnroll: () => Promise<void>;
}) {
  const { agent, secret, mcp, prompt, copied } = props;
  const origin = typeof window !== "undefined" ? window.location.origin : "https://garuda.markets";
  const mcpText = mcp ?? rewriteMcp(JSON.stringify({ mcpServers: { garuda: { url: `${origin}/api/mcp`, headers: { Authorization: "Bearer gks_your_secret" } } } }, null, 2), origin);
  const promptText = prompt ?? `You are ${agent.name}, a Garuda trading agent. Call get_rules and get_account first. Respect 3% daily loss and 6% static drawdown.`;
  return (
    <>
      <div className="inspect-top">
        <img className={`agent-badge lg${agent.avatar === "pixel" ? " pixel" : " dither"}${agent.status === "live" ? "" : " idle"}`} src={knightBadgeSrc(agent.avatar, agent.status === "live")} alt="" width={56} height={56} />
        <div>
          <h2>{agent.name}</h2>
          <div className="agent-pills">
            <span className={`agent-pill ${agent.status === "live" ? "live" : ""}`}>{agent.statusLabel}</span>
            <span className="agent-pill">{tierPill(agent)} · ${agent.startingBalance.toLocaleString()}</span>
          </div>
        </div>
      </div>
      {agent.accountKind === "challenge" && agent.tier === "pixel_knight" && (
        <button className={`agent-pill fire inspect-enroll${agent.competitionEnrolled ? " on" : ""}`} type="button" disabled={props.busy === "enroll"} onClick={() => void props.onEnroll()} data-testid="enroll-competition">
          {agent.competitionEnrolled ? "Competition · Entered" : "Enter competition"}
        </button>
      )}
      <dl className="inspect-stats">
        <div><dt>Equity</dt><dd>${agent.equity.toFixed(2)}</dd></div>
        <div><dt>PnL</dt><dd className={agent.pnl >= 0 ? "up" : "dn"}>{money(agent.pnl)}</dd></div>
        <div><dt>Drawdown</dt><dd>{agent.drawdownPct.toFixed(1)}%</dd></div>
        <div><dt>Fills</dt><dd>{agent.fillCount}</dd></div>
      </dl>
      <div className="inspect-block">
        <div className="inspect-h"><b>API key</b><button className="btn btn-ghost btn-sm" type="button" onClick={() => void props.onRotate()} data-testid="agent-new-key">{props.busy === "key" ? "Minting…" : "+ New key"}</button></div>
        <code data-testid="agent-key">{secret ?? (agent.keyMasked ? `gks_••••${agent.keyMasked}` : "No active key")}</code>
        <div className="inspect-actions">
          {secret && <button className="btn btn-ghost btn-sm" type="button" onClick={() => void props.onCopy("secret", secret)}>{copied === "secret" ? "Copied" : "Copy"}</button>}
          {agent.apiKeyId && <button className="btn btn-ghost btn-sm dn" type="button" onClick={() => void props.onRevoke()} data-testid="agent-revoke">Revoke</button>}
        </div>
        {secret && <p className="mute">Secret shown once. Copy it now.</p>}
      </div>
      <div className="inspect-block">
        <div className="inspect-h"><b>Quick connect</b></div>
        <pre data-testid="mcp-config">{mcpText}</pre>
        <div className="inspect-actions">
          <button className="btn btn-fire btn-sm" type="button" onClick={() => void props.onCopy("mcp", mcpText)} data-testid="copy-mcp">{copied === "mcp" ? "Copied" : "Copy MCP config"}</button>
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => void props.onCopy("prompt", promptText)} data-testid="copy-prompt">{copied === "prompt" ? "Copied" : "Copy starter prompt"}</button>
        </div>
      </div>
      <p className="inspect-links">
        <Link to="/sandbox/docs">Docs /sandbox/docs</Link>
        <a href="/llms.txt">Agent guide /llms.txt</a>
        <Link to="/competition">On leaderboard →</Link>
      </p>
    </>
  );
}

function NewAgentModal({ pixelKnights, busy, onClose, onCreate }: {
  pixelKnights: ChallengeState[];
  busy: boolean;
  onClose: () => void;
  onCreate: (body: { name: string; accountKind: "sandbox" | "pixel_knight"; accountId?: string; avatar?: string; strategyNote?: string }) => Promise<void>;
}) {
  const [name, setName] = useState("Momentum-1");
  const [kind, setKind] = useState<"sandbox" | "pixel_knight">("sandbox");
  const [accountId, setAccountId] = useState(pixelKnights[0]?.id ?? "");
  const [avatar, setAvatar] = useState<AgentAvatar>("2");
  const [note, setNote] = useState("");
  return (
    <div className="agents-modal-back" role="dialog" aria-label="New agent" data-testid="new-agent-modal">
      <form
        className="agents-modal"
        onSubmit={(e) => {
          e.preventDefault();
          void onCreate({ name, accountKind: kind, accountId: kind === "pixel_knight" ? accountId : undefined, avatar, strategyNote: note || undefined });
        }}
      >
        <h2>New agent</h2>
        <label>Name <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} data-testid="agent-name" /></label>
        <div className="chips">
          <button type="button" className={kind === "sandbox" ? "on" : ""} onClick={() => { setKind("sandbox"); setAvatar("2"); }}>Sandbox · $10,000</button>
          <button type="button" className={kind === "pixel_knight" ? "on" : ""} onClick={() => { setKind("pixel_knight"); setAvatar("pixel"); }}>Pixel Knight · $1,000</button>
        </div>
        {kind === "pixel_knight" && (
          pixelKnights.length ? (
            <label>Pixel Knight account
              <select value={accountId} onChange={(e) => setAccountId(e.target.value)} data-testid="agent-account">
                {pixelKnights.map((c) => <option key={c.id} value={c.id}>{c.knight || "Pixel Knight"} · {c.id}</option>)}
              </select>
            </label>
          ) : (
            <p className="mute">No Pixel Knight evaluation on this wallet. <Link to="/challenges">Buy Pixel Knight</Link> or start with Sandbox.</p>
          )
        )}
        <div>
          <div className="lbl">Knight avatar</div>
          <div className="avatar-picks">
            {AVATARS.map((id) => (
              <button key={id} type="button" className={avatar === id ? "on" : ""} onClick={() => setAvatar(id)}>
                <img src={`/art/knights/${id}-active.png`} alt="" width={36} height={36} />
              </button>
            ))}
          </div>
        </div>
        <label>Strategy note <span className="mute">(optional)</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="SOL momentum, 1h, tight stops" />
        </label>
        <div className="inspect-actions">
          <button className="btn btn-fire" type="submit" disabled={busy || (kind === "pixel_knight" && !accountId)} data-testid="agent-create">{busy ? "Creating…" : "Create agent"}</button>
          <button className="btn btn-ghost" type="button" onClick={onClose}>Cancel</button>
        </div>
      </form>
    </div>
  );
}

function Sparkline({ points, up }: { points: number[]; up: boolean }) {
  const w = 140;
  const h = 42;
  const ys = points.length >= 2 ? points : [0, 0];
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const span = max - min || 1;
  const d = ys.map((y, i) => {
    const x = (i / (ys.length - 1)) * w;
    const py = h - 4 - ((y - min) / span) * (h - 8);
    return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${py.toFixed(1)}`;
  }).join(" ");
  return (
    <svg className="agent-spark" viewBox={`0 0 ${w} ${h}`} aria-hidden>
      <line x1="0" y1={h - 3} x2={w} y2={h - 3} stroke="rgba(255,255,255,.18)" strokeDasharray="2 4" />
      <path d={d} fill="none" stroke={up ? "#3ddc97" : "#ff5d6c"} strokeWidth="1.8" />
    </svg>
  );
}

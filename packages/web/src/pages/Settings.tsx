import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { api, errorText, type SandboxAccount } from "../lib/api";
import { tierDisplayName } from "../lib/knight";
import { usePrivyState } from "../lib/privyState";
import { useSession } from "../lib/session";
import type { ChallengeState } from "../lib/types";
import { ChartStyleToggle } from "../components/ChartStyleToggle";
import { EmailField } from "../components/EmailField";
import { Gate } from "../components/Gate";

const PAPER_TIERS = [
  ["pixel_knight", "Pixel Knight"],
  ["squire", "Squire"],
  ["knight", "Knight"],
  ["paladin", "Paladin"],
  ["ascended", "Ascended"],
] as const;

/** Must match apiKeyMessage in packages/api/src/trading/keys.ts. */
function keyMessage(p: { wallet: string; name: string; mode: string; scopes: string[]; accountId: string; timestamp: number; caps: string }): string {
  return ["Garuda API key", `wallet: ${p.wallet}`, `name: ${p.name}`, `mode: ${p.mode}`, `scopes: ${[...p.scopes].sort().join(",")}`, `account: ${p.accountId}`, `caps: ${p.caps}`, `timestamp: ${p.timestamp}`].join("\n");
}

interface ListedKey {
  id: string;
  name: string;
  mode: string;
  revokedAt?: number;
}

export function Settings() {
  return <Gate title="Settings" note="Sign in to change your settings."><SettingsBody /></Gate>;
}

function SettingsBody() {
  return (
    <main className="pg-narrow" data-testid="settings">
      <h1 className="pt">Settings</h1>
      <section className="panel set" data-testid="account-email">
        <h2>Email alerts</h2>
        <p className="mute">Payouts, breach warnings and early drops. Only you can see it.</p>
        <EmailField id="settings-email" />
      </section>
      <section className="panel set" data-testid="account-chart-style">
        <h2>Chart style</h2>
        <ChartStyleToggle />
      </section>
      <WalletSection />
      <Developer />
    </main>
  );
}

function WalletSection() {
  const { wallet, via } = useSession();
  const privy = usePrivyState();
  const [copied, setCopied] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!wallet) return null;
  const embedded = via === "privy" && privy.wallets.some((w) => w.address === wallet && w.embedded);
  const copy = () => navigator.clipboard.writeText(wallet).then(() => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); }, () => setErr("Copy was blocked by the browser. Select the address and copy it."));
  return (
    <section className="panel set" data-testid="account-wallet">
      <h2>Wallet</h2>
      <p className="mute">{embedded ? "We made this Solana wallet for you. Payouts and spare USDC are kept here. Export the key to use it in Phantom." : "Your payouts arrive in this wallet."}</p>
      <code className="acct-link" data-testid="wallet-address">{wallet}</code>
      <div className="acct-actions">
        <button className="btn btn-ghost btn-sm" type="button" onClick={() => void copy()} data-testid="copy-address">{copied ? "Copied" : "Copy address"}</button>
        {embedded && privy.exportWallet && (
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => void privy.exportWallet!(wallet).catch((e) => setErr(errorText(e)))} data-testid="export-wallet">Export key</button>
        )}
      </div>
      {err && <p className="dn">{err}</p>}
    </section>
  );
}

/** For bots and Claude: paper account and API keys. Closed by default, most traders never need it. */
function Developer() {
  const { wallet: sessionWallet } = useSession();
  const { signMessage } = useWallet();
  const [accounts, setAccounts] = useState<ChallengeState[] | null>(null);
  const [keys, setKeys] = useState<ListedKey[] | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("Claude");
  const [paper, setPaper] = useState<SandboxAccount | null | undefined>(undefined);
  const [tier, setTier] = useState<(typeof PAPER_TIERS)[number][0]>("knight");
  const [challengeId, setChallengeId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.allSettled([api.challenges(), api.v1Keys(), api.v1Account()]).then(([a, k, p]) => {
      if (!live) return;
      if (a.status === "fulfilled") {
        setAccounts(a.value);
        setChallengeId(a.value.find((c) => c.stage === "evaluation")?.id ?? "");
      }
      if (k.status === "fulfilled") setKeys(k.value.keys);
      setPaper(p.status === "fulfilled" ? p.value.account : null);
    });
    return () => {
      live = false;
    };
  }, []);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const copy = (text: string) => navigator.clipboard.writeText(text).catch(() => setErr("Copy was blocked by the browser. Select the text and copy it."));

  const refreshKeys = async () => {
    const list = await api.v1Keys();
    setKeys(list.keys);
  };

  const createKey = () =>
    run("key", async () => {
      const made = await api.createPersonalKey(keyName.trim() || "Claude");
      setSecret(made.secret);
      await refreshKeys();
    });

  const revoke = (id: string) =>
    run("revoke", async () => {
      await api.v1RevokeKey(id);
      if (secret) setSecret(null);
      await refreshKeys();
    });

  const openPaper = (reset: boolean) =>
    run(reset ? "reset" : "paper", async () => {
      const out = await api.v1Paper(tier, reset);
      setPaper(out.account);
    });

  const mintKey = (keyMode: "sandbox" | "connected") =>
    run(keyMode, async () => {
      if (!sessionWallet || !signMessage) throw new Error("Connect a wallet that can sign, then try again.");
      const evals = (accounts ?? []).filter((c) => c.stage === "evaluation");
      const accountId = keyMode === "sandbox" ? "sandbox" : (challengeId || evals[0]?.id);
      if (!accountId) throw new Error(keyMode === "sandbox" ? "Open a sandbox account first." : "You have no evaluation challenge to bind.");
      const timestamp = Date.now();
      const scopes = ["read", "trade"];
      const name = keyMode === "sandbox" ? "Sandbox" : "Challenge";
      const message = keyMessage({ wallet: sessionWallet, name, mode: keyMode, scopes, accountId, timestamp, caps: "none" });
      const sig = await signMessage(new TextEncoder().encode(message));
      const made = await api.v1CreateKey({ wallet: sessionWallet, name, mode: keyMode, scopes, accountId, timestamp, signature: bs58.encode(sig), caps: undefined });
      setSecret(made.secret);
      await refreshKeys();
      if (keyMode === "sandbox") {
        const acct = await api.v1Account().catch(() => null);
        if (acct) setPaper(acct.account);
      }
    });

  const activePersonal = (keys ?? []).filter((k) => !k.revokedAt && k.mode === "personal");

  return (
    <details className="panel set set-dev">
      <summary><h2>API and paper account</h2><span className="mute">For bots and Claude</span></summary>
      <div className="set-dev-b" data-testid="account-api-keys">
        <h3>API keys</h3>
        <p className="mute">A personal key can read and trade your sandbox and your evaluation challenges. It cannot touch a funded account, a payout, or checkout. <Link to="/sandbox/docs">API and Claude docs</Link></p>
        {secret && (
          <div className="acct-secret" data-testid="api-key-secret">
            <div className="lbl">Secret, shown once</div>
            <code data-testid="api-secret">{secret}</code>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void copy(secret)}>Copy secret</button>
          </div>
        )}
        <label className="acct-field">Name
          <input value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={40} data-testid="api-key-name" />
        </label>
        <button className="btn btn-fire btn-sm" type="button" disabled={busy === "key" || activePersonal.length >= 3} onClick={() => void createKey()} data-testid="api-key-create">
          {busy === "key" ? "Creating…" : "Create key"}
        </button>
        {signMessage && (<>
        <p className="mute">A sandbox key cannot touch a challenge. A connected key trades one challenge you own. Both need a wallet signature. Funded accounts are refused.</p>
        {(accounts ?? []).some((c) => c.stage === "evaluation") && (
          <label className="acct-field">Challenge
            <select value={challengeId} onChange={(e) => setChallengeId(e.target.value)} data-testid="challenge-key-account">
              {(accounts ?? []).filter((c) => c.stage === "evaluation").map((c) => (
                <option key={c.id} value={c.id}>{c.knight || "Knight"} · {tierDisplayName(c.tier)}</option>
              ))}
            </select>
          </label>
        )}
        <div className="acct-actions">
          <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "sandbox"} onClick={() => void mintKey("sandbox")} data-testid="sandbox-key">{busy === "sandbox" ? "Signing…" : "Sandbox key"}</button>
          <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "connected"} onClick={() => void mintKey("connected")} data-testid="challenge-key">{busy === "connected" ? "Signing…" : "Challenge key"}</button>
        </div>
        </>)}
        <ul className="acct-keys">
          {(keys ?? []).map((k) => (
            <li key={k.id} data-testid="api-key-row">
              <span>{k.name} <span className="mute">{k.revokedAt ? "revoked" : `${k.mode} · ${k.id}`}</span></span>
              {!k.revokedAt && <button className="btn btn-ghost btn-sm" type="button" onClick={() => void revoke(k.id)} data-testid={`api-key-revoke-${k.id}`}>Revoke</button>}
            </li>
          ))}
        </ul>
        <h3>Paper account</h3>
        <p className="mute">One paper account per wallet. It marks on the live Phoenix book and uses the same risk engine. It cannot pass you into a funded account.</p>
        {paper === undefined && <p className="mute">Loading…</p>}
        {paper === null && <p className="mute">No paper account yet.</p>}
        {paper && <p data-testid="paper-account">{paper.id} · {paper.status} · equity {paper.equity.toFixed(2)} · {paper.positions.length} positions</p>}
        <div className="acct-tiers">
          {PAPER_TIERS.map(([id, label]) => (
            <button key={id} type="button" className={tier === id ? "on" : ""} onClick={() => setTier(id)}>{label}</button>
          ))}
        </div>
        <div className="acct-actions">
          <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "paper"} onClick={() => void openPaper(false)} data-testid="paper-open">{busy === "paper" ? "Opening…" : `Open ${tier}`}</button>
          <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "reset"} onClick={() => void openPaper(true)} data-testid="paper-reset">{busy === "reset" ? "Resetting…" : "Reset"}</button>
        </div>
        {err && <p className="dn" data-testid="account-error">{err}</p>}
      </div>
    </details>
  );
}

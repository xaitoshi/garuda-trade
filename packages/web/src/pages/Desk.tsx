import { useEffect, useState } from "react";
import { api, setApiToken } from "../lib/api";
import { GARUDA_TERMINAL, deskOrdersAllowed, signInWithSolanaProvider, tradingWalletStatus, type DeskWalletKind, type MiniappSigner } from "../lib/desk";
import { MINIAPP_TRADING } from "../lib/farcasterFlag";
import { useSession } from "../lib/session";
import { TerminalHostProvider } from "../lib/terminalHost";
import { Gate } from "../components/Gate";
import { Terminal } from "./Terminal";

const SESSION_KEY = "garuda.session";

function readSessionWallet(): string | null {
  try {
    const s = JSON.parse(sessionStorage.getItem(SESSION_KEY) ?? "null") as { wallet?: string; expiresAt?: number } | null;
    return s?.wallet && s.expiresAt && s.expiresAt > Date.now() ? s.wallet : null;
  } catch {
    return null;
  }
}

function DeskOff() {
  return (
    <main data-testid="desk-off">
      <p className="kicker">Desk</p>
      <h1>Trading in the mini app is off</h1>
      <p className="lede">The desk is not placing orders.</p>
      <a className="btn btn-fire" href={GARUDA_TERMINAL}>Open on garuda.markets</a>
    </main>
  );
}

function WalletMissing() {
  return (
    <main data-testid="wallet-missing">
      <p className="kicker">Wallet</p>
      <h1>Open on garuda.markets</h1>
      <p className="lede">This Farcaster app has no Solana wallet, so it cannot sign in. Open the terminal in a browser that has one.</p>
      <a className="btn btn-fire" href={GARUDA_TERMINAL}>Open on garuda.markets</a>
    </main>
  );
}

function DeskSignIn() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const sign = async () => {
    setBusy(true);
    setErr(null);
    try {
      const { sdk } = await import("@farcaster/miniapp-sdk");
      const provider = await sdk.wallet.getSolanaProvider();
      if (!provider || typeof provider.signMessage !== "function") {
        setErr("This Farcaster app has no Solana wallet.");
        return;
      }
      const signer: MiniappSigner = {
        request: (req) => provider.request(req),
        signMessage: async (message) => provider.signMessage(typeof message === "string" ? message : new TextDecoder().decode(message)),
      };
      const out = await signInWithSolanaProvider(signer, {
        nonce: (wallet) => api.nonce(wallet),
        verify: (wallet, nonce, signature) => api.verify(wallet, nonce, signature),
      });
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ token: out.token, wallet: out.wallet, expiresAt: out.expiresAt, via: "wallet" }));
      setApiToken(out.token);
      window.dispatchEvent(new Event("garuda-session"));
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not sign in");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main data-testid="desk-signin">
      <p className="kicker">Sign in</p>
      <h1>Sign in with your Farcaster wallet</h1>
      <p className="lede">It signs the same message the site uses. It costs nothing and moves no funds.</p>
      <button className="btn btn-fire" type="button" onClick={() => void sign()} disabled={busy} data-testid="desk-sign-in">
        {busy ? "Waiting for signature..." : "Sign in"}
      </button>
      {err && <p className="dn">{err}</p>}
    </main>
  );
}

/** /m/desk: the current terminal, with the funded block, the wallet fallback, and the two flags in front of it. */
export function MiniDesk() {
  const { health, signedIn, offline } = useSession();
  const [kind, setKind] = useState<DeskWalletKind | "loading">("loading");
  const [sessionWallet, setSessionWallet] = useState<string | null>(() => readSessionWallet());

  useEffect(() => {
    const onSession = () => setSessionWallet(readSessionWallet());
    window.addEventListener("garuda-session", onSession);
    return () => window.removeEventListener("garuda-session", onSession);
  }, []);

  useEffect(() => {
    if (!MINIAPP_TRADING) return;
    let live = true;
    void tradingWalletStatus({
      inMiniApp: async () => {
        const { sdk } = await import("@farcaster/miniapp-sdk");
        return sdk.isInMiniApp();
      },
      getSolanaProvider: async () => {
        const { sdk } = await import("@farcaster/miniapp-sdk");
        return sdk.wallet.getSolanaProvider();
      },
    }).then((k) => {
      if (live) setKind(k);
    }).catch(() => {
      if (live) setKind("browser");
    });
    return () => {
      live = false;
    };
  }, []);

  if (!MINIAPP_TRADING) return <DeskOff />;
  if (kind === "loading" || (!health && !offline)) return <main data-testid="desk-loading"><p className="lede">Loading…</p></main>;
  if (kind === "missing") return <WalletMissing />;
  if (!deskOrdersAllowed(true, health?.miniappTrading === true)) return <DeskOff />;

  const open = health?.authRequired === false;
  const terminal = (
    <TerminalHostProvider value={{ desk: true, placeOrder: (id, body) => api.deskOrder(id, body) }}>
      <Terminal desk />
    </TerminalHostProvider>
  );
  if (open || signedIn || sessionWallet) return terminal;
  if (kind === "ready") return <DeskSignIn />;
  return <Gate note="Your wallet signs the same message the site uses. It costs nothing and moves no funds.">{terminal}</Gate>;
}

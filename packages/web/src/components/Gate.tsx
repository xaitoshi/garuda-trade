import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useSession } from "../lib/session";
import { KnightImg } from "./Art";
import { PageSkeleton } from "./Skeleton";
import { WalletButton } from "./TopBar";

/** Children render once a wallet is connected and signed in; otherwise a short prompt in the app's style. */
export function Gate({ children, title, note, loading }: { children: ReactNode; title?: string; note?: string; loading?: ReactNode }) {
  const { connected, signedIn, restoring, signingIn, signIn, error, offline, privyEnabled, browserWallet } = useSession();
  if (offline) return <Notice title="The Garuda API is not reachable" note="Start the API (pnpm dev) or the stub server (pnpm web:stub), then reload." />;
  if (connected && signedIn) return <>{children}</>;
  if (restoring) return <>{loading ?? <PageSkeleton kind="cards" />}</>;
  return (
    <main>
      <div className="panel gate dots">
        <KnightImg level={1} size={140} />
        <h2 className="pt">{connected ? "Sign in to continue" : (title ?? (privyEnabled ? "Sign in" : "Connect your wallet"))}</h2>
        <p className="mute">
          {note ??
            (privyEnabled
              ? "Use your wallet, or Google, Discord or email. It costs nothing and moves no funds."
              : "Your wallet is your account. Signing a message proves it is yours. It costs nothing and moves no funds.")}
        </p>
        {browserWallet ? (
          <button className="btn btn-fire" onClick={() => void signIn()} disabled={signingIn}>
            {signingIn ? "Waiting for signature..." : "Sign in with wallet"}
          </button>
        ) : (
          <WalletButton />
        )}
        <p><Link className="gate-link" to="/challenges">New here? See how challenges work</Link></p>
        {error && <p className="dn" style={{ fontSize: 13 }}>{error}</p>}
      </div>
    </main>
  );
}

export function Notice({ title, note, children }: { title: string; note?: string; children?: ReactNode }) {
  return (
    <main>
      <div className="panel gate dots">
        <KnightImg level={1} state="dormant" size={120} />
        <h2 className="pt">{title}</h2>
        {note && <p className="mute">{note}</p>}
        {children}
      </div>
    </main>
  );
}

import { useState } from "react";
import { errorText } from "../lib/api";
import { isFundingCancel } from "../lib/cardFund";
import { usd } from "../lib/format";
import { sponsorMode } from "../lib/pay";
import { usePrivyState } from "../lib/privyState";
import { useSession } from "../lib/session";
import { useUsdcBalance } from "../lib/wallet";
import { Deposit } from "../components/Deposit";
import { Gate } from "../components/Gate";

/** The amount the card window opens with. The buyer can change it there. */
const CARD_DEFAULT_USD = "50.00";

export function Wallet() {
  return <Gate title="Wallet" note="Sign in to see your wallet."><WalletBody /></Gate>;
}

function WalletBody() {
  const { wallet, via, health, paySigner } = useSession();
  const privy = usePrivyState();
  const balance = useUsdcBalance(wallet);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!wallet) return null;
  const embedded = via === "privy" && privy.wallets.some((w) => w.address === wallet && w.embedded);
  const feeCovered = sponsorMode({ signer: paySigner, sponsor: health?.checkoutFeeSponsor }) !== null;

  async function card() {
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      await privy.fundWithCard(wallet!, CARD_DEFAULT_USD);
      setNote("USDC usually arrives within a few minutes. The balance updates by itself.");
      void balance.reload();
    } catch (e) {
      if (!isFundingCancel(e)) setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="pg-narrow" data-testid="wallet-page">
      <h1 className="pt">Wallet</h1>
      <section className="panel set">
        <h2>Balance</h2>
        <div className="dep-bal" data-testid="wallet-balance">{balance.usd === undefined ? "…" : usd(balance.usd, 2)} <span>USDC</span></div>
        {balance.failed && <p className="mute">Could not read the balance. Trying again.</p>}
        <p className="mute">Pays for challenges, and payouts arrive here.{feeCovered ? " You do not need SOL, we cover the network fee." : " Keep a little SOL for the network fee."}</p>
      </section>
      <section className="panel set">
        <h2>Add USDC</h2>
        <Deposit address={wallet} />
        {privy.authenticated && (
          <>
            <button className="btn btn-ghost dep-card" type="button" disabled={busy} onClick={() => void card()} data-testid="wallet-card">{busy ? "Card window is open…" : "Buy USDC with a card"}</button>
            <p className="mute">Card is not offered in some countries, including Ukraine.</p>
          </>
        )}
        {note && <p>{note}</p>}
        {err && <p className="dn" role="alert">{err}</p>}
      </section>
      {embedded && privy.exportWallet && (
        <section className="panel set">
          <h2>Use it in Phantom</h2>
          <p className="mute">This wallet is yours. Export its key to open it in Phantom and send your USDC anywhere. Never share the key.</p>
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => void privy.exportWallet!(wallet).catch((e) => setErr(errorText(e)))} data-testid="export-wallet">Export key</button>
        </section>
      )}
    </main>
  );
}

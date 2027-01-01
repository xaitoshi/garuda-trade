import { useMemo, useState } from "react";
import encodeQR from "@paulmillr/qr";

/** Where to send USDC: the wallet's address as text, a copy button and a QR code. */
export function Deposit({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const qr = useMemo(() => `data:image/svg+xml;utf8,${encodeURIComponent(encodeQR(address, "svg", { border: 2 }))}`, [address]);
  const copy = () =>
    navigator.clipboard.writeText(address).then(
      () => { setCopied(true); window.setTimeout(() => setCopied(false), 1600); },
      () => setBlocked(true),
    );
  return (
    <div className="dep" data-testid="deposit">
      <div className="dep-row">
        <img className="dep-qr" src={qr} alt="QR code of your wallet address" />
        <div>
          <span className="mute">Your Solana address</span>
          <code data-testid="wallet-address">{address}</code>
        </div>
      </div>
      <button className="btn btn-fire" type="button" onClick={() => void copy()} data-testid="copy-address">{copied ? "Copied" : "Copy address"}</button>
      {blocked && <p className="dn">Copy was blocked by the browser. Select the address and copy it.</p>}
      <p className="mute">In your exchange or wallet, send <b>USDC</b> and pick the <b>Solana</b> network. USDC sent on another network will not arrive.</p>
    </div>
  );
}

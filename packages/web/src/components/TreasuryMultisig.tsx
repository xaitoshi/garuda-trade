import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { TREASURY, formatTreasurySol, formatTreasuryUsdc } from "../lib/treasury";

type Balances = { sol: number | null; usdc: number | null };

/** Garuda treasury vault: address, copy, Solscan. Optional live SOL/USDC from the public API read. */
export function TreasuryMultisig() {
  const [copied, setCopied] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [bal, setBal] = useState<Balances | null>(null);

  useEffect(() => {
    let alive = true;
    void api.treasury().then(
      (v) => {
        if (alive) setBal({ sol: v.sol, usdc: v.usdc });
      },
      () => {
        if (alive) setBal({ sol: null, usdc: null });
      },
    );
    return () => {
      alive = false;
    };
  }, []);

  const copy = () =>
    navigator.clipboard.writeText(TREASURY.address).then(
      () => {
        setCopied(true);
        setBlocked(false);
        window.setTimeout(() => setCopied(false), 1600);
      },
      () => setBlocked(true),
    );

  const usdc = bal?.usdc;
  const sol = bal?.sol;
  const showBal = typeof usdc === "number" || typeof sol === "number";
  const failed = bal !== null && usdc === null && sol === null;

  return (
    <section className="panel treasury-block" data-testid="treasury-multisig">
      <h2>{TREASURY.label}</h2>
      {typeof usdc === "number" && (
        <p className="treasury-usdc" data-testid="treasury-balances">
          {formatTreasuryUsdc(usdc)}
        </p>
      )}
      {typeof sol === "number" && (
        <p className="mute treasury-sol" data-testid="treasury-sol">
          {formatTreasurySol(sol)}
        </p>
      )}
      {showBal && typeof usdc !== "number" && (
        <p className="mute" data-testid="treasury-balances">
          USDC unavailable
        </p>
      )}
      {failed && (
        <p className="mute" data-testid="treasury-balance-unavailable">
          Balance unavailable.
        </p>
      )}
      <p className="treasury-addr">
        <a href={TREASURY.explorerUrl} target="_blank" rel="noreferrer" data-testid="treasury-address">
          {TREASURY.address}
        </a>
      </p>
      <div className="treasury-actions">
        <button className="btn btn-ghost btn-sm" type="button" data-testid="treasury-copy" onClick={() => void copy()}>
          {copied ? "Copied" : "Copy address"}
        </button>
        <a href={TREASURY.explorerUrl} target="_blank" rel="noreferrer" data-testid="treasury-solscan">
          View on Solscan
        </a>
      </div>
      {blocked && <p className="dn">Copy was blocked by the browser. Select the address and copy it.</p>}
    </section>
  );
}

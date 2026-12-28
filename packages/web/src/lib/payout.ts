import type { PayoutStatus, PayoutView } from "./types";

/** Explorer link for a payout signature. Mainnet omits `?cluster=`; devnet keeps `?cluster=devnet`. */
export const explorerTxUrl = (signature: string, cluster = "devnet"): string => {
  const base = `https://explorer.solana.com/tx/${signature}`;
  return cluster === "mainnet-beta" || cluster === "mainnet" ? base : `${base}?cluster=devnet`;
};

/** Request-panel note under the payout button. `autoMaxUsd === 0` means every payout waits for review. */
export function payoutRequestNote(opts: { minLabel: string; autoApprove?: boolean; autoMaxUsd: number; reason: string }): string {
  if (opts.reason) return opts.reason;
  const review =
    opts.autoMaxUsd <= 0
      ? " Garuda reviews every payout before it is sent."
      : opts.autoApprove === false
        ? " This one is above the auto-approve limit, so Garuda reviews it first."
        : "";
  return `Minimum payout ${opts.minLabel}.${review} Requesting takes your whole profit and resets the balance to the starting size.`;
}

/** Still moving: the trader cannot request another payout for this account. */
export const isOpenPayout = (p: Pick<PayoutView, "status">): boolean => p.status !== "paid" && p.status !== "rejected";

/** Plain words for a payout, including the cases where nothing is wrong but it is not instant. */
export function payoutStatusText(p: Pick<PayoutView, "status" | "needsApproval" | "delayed">): { label: string; tone: "up" | "dn" | "warn" | "dim"; hint: string } {
  const s: PayoutStatus = p.status;
  switch (s) {
    case "paid":
      return { label: "Paid", tone: "up", hint: "Sent to your wallet." };
    case "rejected":
      return { label: "Rejected", tone: "dn", hint: "Not paid. The profit was returned to your account." };
    case "pending_approval":
      return { label: "Awaiting approval", tone: "warn", hint: "Garuda reviews this payout before it is sent." };
    case "failed":
      return { label: "Needs attention", tone: "dn", hint: "The transfer could not be completed. Garuda has been alerted; your funds are held, not lost." };
    case "submitted":
      return { label: "Confirming", tone: "warn", hint: "Sent, waiting for the network to confirm." };
    case "approved":
    case "sending":
      return p.delayed
        ? { label: "Delayed", tone: "warn", hint: "The transfer is being retried automatically. You do not need to do anything." }
        : { label: "Sending", tone: "warn", hint: "Your USDC is on its way." };
    default:
      return { label: String(s), tone: "dim", hint: "" };
  }
}

/** The payout the account page should show as "in progress", if any (newest open one). */
export const openPayout = (payouts: PayoutView[], challengeId: string): PayoutView | undefined =>
  payouts.filter((p) => p.challengeId === challengeId && isOpenPayout(p)).sort((a, b) => b.createdAt - a.createdAt)[0];

/** Total USDC actually paid, from the settled rows only. */
export const totalPaid = (payouts: PayoutView[]): number => payouts.filter((p) => p.status === "paid").reduce((n, p) => n + p.amountUsd, 0);

/** Why a payout cannot be requested right now, in words ("" when it can). */
export function notEligibleText(q: { eligible: boolean; reason?: string; bestDay?: { share: number | null; maxShare: number } } | null | undefined, minUsd: number): string {
  if (!q || q.eligible) return "";
  if (q.reason === "open_positions") return "Close all open positions to request a payout.";
  if (q.reason === "best_day_rule") return `Best day rule: no single day can be more than ${Math.round((q.bestDay?.maxShare ?? 0.5) * 100)}% of your profitable days this cycle${q.bestDay?.share != null ? ` (yours is ${Math.round(q.bestDay.share * 100)}%)` : ""}. Keep trading to spread the profit.`;
  if (q.reason === "below_minimum") return `Your share is below the $${minUsd} minimum payout.`;
  return "No profit above the starting balance yet.";
}

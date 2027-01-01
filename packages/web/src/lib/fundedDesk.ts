import { ApiError } from "./api";

/** Shown when POST .../fund returns funding_manual. The app never moves USDC. */
export const FUNDING_MANUAL_TEXT =
  "Funding is manual: deposit USDC to the firm Phoenix account yourself, then press Activate. The app never moves USDC.";

const REASON_TEXT: Record<string, string> = {
  funding_manual: FUNDING_MANUAL_TEXT,
  not_ready_to_activate: "This account is not ready to activate yet.",
  deposit_not_confirmed: "The deposit is not confirmed yet. Activate after the required USDC is on the account.",
  subaccount_missing: "This funded account has no Phoenix subaccount.",
  not_active: "Only an active funded account can be paused.",
};

/** Map a funded-desk reason code to plain text. Unknown codes keep the code and say it failed. */
export function fundedReasonText(code: string): string {
  return REASON_TEXT[code] ?? `${code} failed`;
}

/** Readable error for any funded-desk button: mapped reason, network text, or a generic failure. */
export function fundedDeskError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.status === 0 || err.code === "network" || err.code === "timeout") return err.message;
    if (err.code) return fundedReasonText(err.code);
    return err.message || "Request failed";
  }
  if (err instanceof Error && err.message) return err.message;
  return "Request failed";
}

export type FundedAccountMode = "main" | "subaccount";

/** Main mode: awaiting_activation or deposit_confirmed. Subaccount mode: deposit_confirmed only. */
export function canActivateFunded(status: string, accountMode?: FundedAccountMode): boolean {
  if (accountMode === "subaccount") return status === "deposit_confirmed";
  return status === "awaiting_activation" || status === "deposit_confirmed";
}

/** Fund is a subaccount-mode control. Main mode funds the firm Phoenix account by hand, outside this desk. */
export function showFundButton(accountMode?: FundedAccountMode): boolean {
  return accountMode === "subaccount";
}

export function showPauseButton(status: string): boolean {
  return status === "funded";
}

export function showUnpauseButton(status: string): boolean {
  return status === "paused";
}

/** Halt/resume apply once the account can trade. Unactivated rows only need Activate (and Fund in subaccount mode). */
export function showHaltControls(status: string): boolean {
  return status === "funded" || status === "paused";
}

import { describe, expect, it } from "vitest";
import { ApiError } from "../src/lib/api";
import {
  FUNDING_MANUAL_TEXT,
  canActivateFunded,
  fundedDeskError,
  fundedReasonText,
  showFundButton,
  showHaltControls,
  showPauseButton,
  showUnpauseButton,
} from "../src/lib/fundedDesk";

describe("funded desk activate rules and error mapping", () => {
  it("shows Activate for main-mode awaiting_activation and deposit_confirmed, and only deposit_confirmed in subaccount mode", () => {
    expect(canActivateFunded("awaiting_activation", "main")).toBe(true);
    expect(canActivateFunded("deposit_confirmed", "main")).toBe(true);
    expect(canActivateFunded("funded", "main")).toBe(false);
    expect(canActivateFunded("awaiting_activation")).toBe(true);
    expect(canActivateFunded("awaiting_activation", "subaccount")).toBe(false);
    expect(canActivateFunded("deposit_confirmed", "subaccount")).toBe(true);
    expect(canActivateFunded("awaiting_deposit", "subaccount")).toBe(false);
  });

  it("hides Fund in main mode and shows it in subaccount mode", () => {
    expect(showFundButton("main")).toBe(false);
    expect(showFundButton(undefined)).toBe(false);
    expect(showFundButton("subaccount")).toBe(true);
  });

  it("shows Pause, Resume trading, and Halt only for statuses that can trade", () => {
    expect(showPauseButton("funded")).toBe(true);
    expect(showPauseButton("paused")).toBe(false);
    expect(showUnpauseButton("paused")).toBe(true);
    expect(showUnpauseButton("funded")).toBe(false);
    expect(showHaltControls("funded")).toBe(true);
    expect(showHaltControls("paused")).toBe(true);
    expect(showHaltControls("awaiting_activation")).toBe(false);
  });

  it("maps known reason codes to plain text and unknown codes to '<code> failed'", () => {
    expect(fundedReasonText("funding_manual")).toBe(FUNDING_MANUAL_TEXT);
    expect(fundedReasonText("not_ready_to_activate")).toMatch(/not ready to activate/i);
    expect(fundedReasonText("deposit_not_confirmed")).toMatch(/deposit is not confirmed/i);
    expect(fundedReasonText("subaccount_missing")).toMatch(/no Phoenix subaccount/i);
    expect(fundedReasonText("not_active")).toMatch(/active funded account can be paused/i);
    expect(fundedReasonText("activate_failed")).toBe("activate_failed failed");
  });

  it("turns API and network failures into a readable desk error", () => {
    expect(fundedDeskError(new ApiError(409, "not_ready_to_activate", "This account is not ready to activate"))).toMatch(/not ready to activate/i);
    expect(fundedDeskError(new ApiError(409, "deposit_not_confirmed", "Activate is available after the deposit is confirmed"))).toMatch(/deposit is not confirmed/i);
    expect(fundedDeskError(new ApiError(404, "subaccount_missing", "No subaccount for this account"))).toMatch(/no Phoenix subaccount/i);
    expect(fundedDeskError(new ApiError(409, "not_active", "Only an active funded account can be paused"))).toMatch(/paused/i);
    expect(fundedDeskError(new ApiError(0, "network", "Cannot reach the Garuda API"))).toBe("Cannot reach the Garuda API");
    expect(fundedDeskError(new ApiError(500, "internal_error", "boom"))).toBe("internal_error failed");
  });
});

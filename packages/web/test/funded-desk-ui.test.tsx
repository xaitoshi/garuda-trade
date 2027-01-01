/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/lib/api";
import { FUNDING_MANUAL_TEXT } from "../src/lib/fundedDesk";
import { FundedDesk } from "../src/pages/Admin";

const admin = vi.fn();

vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      admin: (...args: unknown[]) => admin(...args),
    },
  };
});

const waiting = {
  challengeId: "awaitingacct01",
  subaccountIndex: 0,
  status: "awaiting_activation",
  onchain: true,
  accountSizeUsd: 5000,
  collateralUsd: 0,
  halted: false,
  drift: false,
  positions: [],
};

const live = {
  challengeId: "fundedacct0002",
  subaccountIndex: 0,
  status: "funded",
  onchain: true,
  accountSizeUsd: 5000,
  collateralUsd: 5000,
  halted: false,
  drift: false,
  positions: [],
};

const paused = { ...live, challengeId: "pausedacct0003", status: "paused" };
const halted = { ...live, challengeId: "haltedacct0004", halted: true };

function desk(accountMode: "main" | "subaccount", accounts: typeof waiting[]) {
  return {
    mode: "dry_run",
    halted: false,
    accountMode,
    cluster: "devnet",
    accounts,
  };
}

describe("FundedDesk buttons", () => {
  beforeEach(() => {
    admin.mockReset();
    admin.mockResolvedValue({});
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("in main mode shows Activate on awaiting_activation, hides Fund, and Pause/Halt on a funded row", () => {
    render(<FundedDesk token="t" live={desk("main", [waiting, live, paused, halted])} onDone={() => undefined} onError={() => undefined} />);
    expect(screen.getByTestId("funded-activate-awaitingacct01")).toHaveTextContent("Activate");
    expect(screen.queryByTestId("funded-fund-awaitingacct01")).toBeNull();
    expect(screen.queryByTestId("funded-halt-awaitingacct01")).toBeNull();
    expect(screen.getByTestId("funded-pause-fundedacct0002")).toBeTruthy();
    expect(screen.getByTestId("funded-halt-fundedacct0002")).toBeTruthy();
    expect(screen.queryByTestId("funded-activate-fundedacct0002")).toBeNull();
    expect(screen.getByTestId("funded-unpause-pausedacct0003")).toBeTruthy();
    expect(screen.getByTestId("funded-resume-haltedacct0004")).toBeTruthy();
  });

  it("asks for confirm, posts activate, and refreshes the row", async () => {
    const onDone = vi.fn();
    const user = userEvent.setup();
    render(<FundedDesk token="tok" live={desk("main", [waiting])} onDone={onDone} onError={() => undefined} />);
    await user.click(screen.getByTestId("funded-activate-awaitingacct01"));
    expect(window.confirm).toHaveBeenCalled();
    await waitFor(() => expect(admin).toHaveBeenCalledWith("tok", "/admin/funded-live/accounts/awaitingacct01/activate", "POST", {}));
    expect(onDone).toHaveBeenCalled();
  });

  it("does not activate when the confirm dialog is cancelled", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const user = userEvent.setup();
    render(<FundedDesk token="tok" live={desk("main", [waiting])} onDone={() => undefined} onError={() => undefined} />);
    await user.click(screen.getByTestId("funded-activate-awaitingacct01"));
    expect(admin).not.toHaveBeenCalled();
  });

  it("in subaccount mode shows Fund and maps funding_manual to the readable message", async () => {
    admin.mockResolvedValue({ fund: { ok: false, reason: "funding_manual" } });
    const onError = vi.fn();
    const user = userEvent.setup();
    const confirmed = { ...waiting, challengeId: "depositok00005", status: "deposit_confirmed", subaccountIndex: 3 };
    render(<FundedDesk token="tok" live={desk("subaccount", [confirmed])} onDone={() => undefined} onError={onError} />);
    expect(screen.getByTestId("funded-activate-depositok00005")).toBeTruthy();
    await user.click(screen.getByTestId("funded-fund-depositok00005"));
    await waitFor(() => expect(screen.getByTestId("funded-note")).toHaveTextContent(FUNDING_MANUAL_TEXT));
    expect(onError).toHaveBeenCalledWith(FUNDING_MANUAL_TEXT);
  });

  it("shows a mapped error when activate is refused", async () => {
    admin.mockRejectedValue(new ApiError(409, "not_ready_to_activate", "This account is not ready to activate"));
    const user = userEvent.setup();
    render(<FundedDesk token="tok" live={desk("main", [waiting])} onDone={() => undefined} onError={() => undefined} />);
    await user.click(screen.getByTestId("funded-activate-awaitingacct01"));
    await waitFor(() => expect(screen.getByTestId("funded-note")).toHaveTextContent(/not ready to activate/i));
  });

  it("shows a readable network error on Halt", async () => {
    admin.mockRejectedValue(new ApiError(0, "network", "Cannot reach the Garuda API"));
    const user = userEvent.setup();
    render(<FundedDesk token="tok" live={desk("main", [live])} onDone={() => undefined} onError={() => undefined} />);
    await user.click(screen.getByTestId("funded-halt-fundedacct0002"));
    await waitFor(() => expect(screen.getByTestId("funded-note")).toHaveTextContent("Cannot reach the Garuda API"));
  });
});

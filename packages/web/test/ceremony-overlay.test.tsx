/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CeremonyOverlay } from "../src/components/Ceremony";
import { LevelUpCelebration } from "../src/components/LevelUp";
import { PREVIEW_CEREMONY, type Ceremony } from "../src/lib/ceremony";
import type { ChallengeState } from "../src/lib/types";

const markCeremony = vi.fn();

vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      markCeremony: (...args: unknown[]) => markCeremony(...args),
    },
  };
});

const FUNDED: Ceremony = {
  ...PREVIEW_CEREMONY,
  id: "funded:sq",
  kind: "funded",
  fromTier: "squire",
  fromLevel: 0,
  fromSize: 5_000,
  toTier: "squire",
  toLevel: 1,
  toSize: 5_000,
};

const UNLOCK: Ceremony = {
  ...PREVIEW_CEREMONY,
  id: "unlock:sq",
  kind: "unlock",
  fromTier: "none",
  fromLevel: 0,
  fromSize: 0,
  toTier: "squire",
  toLevel: 1,
  toSize: 5_000,
};

function account(partial: Partial<ChallengeState> & Pick<ChallengeState, "id">): ChallengeState {
  return {
    simulated: true,
    tier: "squire",
    stage: "evaluation",
    knight: "Pip",
    demo: false,
    status: "active",
    lifecycle: "active",
    lastActivityAt: 0,
    payoutsEnabled: false,
    scars: 0,
    createdAt: 0,
    ceremonies: [],
    account: {
      startingBalance: 5_000,
      balance: 5_000,
      equity: 5_000,
      unrealizedPnl: 0,
      realizedPnl: 0,
      feesPaid: 0,
      fundingPaid: 0,
      grossNotional: 0,
      requiredMargin: 0,
      effectiveLeverage: 0,
    },
    risk: {
      status: "active",
      ts: 0,
      dayKey: "2026-12-22",
      startingBalance: 5_000,
      startOfDayBalance: 5_000,
      balance: 5_000,
      equity: 5_000,
      dailyLossLimit: 250,
      dailyFloor: 4_750,
      drawdownFloor: 4_500,
      effectiveFloor: 4_750,
      dailyUsedPct: 0,
      drawdownUsedPct: 0,
      dailyRemaining: 250,
      drawdownRemaining: 500,
      bufferRemaining: 250,
      targetEquity: 5_400,
      targetProgressPct: 0,
      profitLoss: 0,
      msUntilReset: 0,
    },
    positions: [],
    openOrders: [],
    recentFills: [],
    combatLog: [],
    ...partial,
  };
}

describe("ceremony overlay", () => {
  beforeEach(() => {
    markCeremony.mockReset();
    markCeremony.mockResolvedValue({});
    HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    cleanup();
  });

  it("plays the checkout halftone host and reveals a funded confirmation", async () => {
    render(<CeremonyOverlay ceremony={FUNDED} onClose={() => undefined} />);
    const card = await screen.findByTestId("ceremony");
    expect(card.className).toMatch(/checkout-fx/);
    expect(card.querySelector("canvas.checkout-halftone")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("ceremony-reveal")).toBeTruthy();
    });
    expect(screen.getByTestId("ceremony-badge").textContent).toBe("Funded");
    expect(screen.getByRole("heading", { name: "Squire Lv.1" })).toBeTruthy();
    expect(screen.getByText("$5,000")).toBeTruthy();
    expect(screen.getByTestId("ceremony-share")).toBeTruthy();
    expect(screen.getByTestId("ceremony-download")).toBeTruthy();
    expect(screen.getByTestId("ceremony-close").textContent).toBe("Continue");
    expect(screen.queryByText("Unsworn")).toBeNull();
    expect(screen.queryByText("Sworn")).toBeNull();
  });

  it("reveals a level-up confirmation on the same halftone card", async () => {
    render(<CeremonyOverlay ceremony={PREVIEW_CEREMONY} onClose={() => undefined} />);
    await waitFor(() => {
      expect(screen.getByTestId("ceremony-reveal")).toBeTruthy();
    });
    expect(screen.getByTestId("ceremony").querySelector("canvas.checkout-halftone")).toBeTruthy();
    expect(screen.getByTestId("ceremony-badge").textContent).toBe("Graduation");
    expect(screen.getByRole("heading", { name: "Knight Lv.1" })).toBeTruthy();
  });

  it("dismisses with Continue, Escape, and a backdrop click after the reveal", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const { rerender } = render(<CeremonyOverlay ceremony={FUNDED} onClose={onClose} />);
    await screen.findByTestId("ceremony-close");
    await user.click(screen.getByTestId("ceremony-close"));
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockReset();
    rerender(<CeremonyOverlay ceremony={FUNDED} onClose={onClose} />);
    await screen.findByTestId("ceremony-reveal");
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    onClose.mockReset();
    rerender(<CeremonyOverlay ceremony={FUNDED} onClose={onClose} />);
    await screen.findByTestId("ceremony-reveal");
    fireEvent.click(screen.getByTestId("ceremony-back"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ceremony triggers", () => {
  beforeEach(() => {
    markCeremony.mockReset();
    markCeremony.mockResolvedValue({});
    HTMLCanvasElement.prototype.getContext = vi.fn(() => null) as typeof HTMLCanvasElement.prototype.getContext;
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("does not open Ceremony on first eval entry or an unlock record", () => {
    const { rerender } = render(<LevelUpCelebration c={account({ id: "eval-1", ceremonies: [UNLOCK] })} />);
    expect(screen.queryByTestId("ceremony")).toBeNull();
    rerender(<LevelUpCelebration c={account({ id: "eval-2", ceremonies: [] })} />);
    expect(screen.queryByTestId("ceremony")).toBeNull();
    expect(screen.queryByText("Sworn")).toBeNull();
    expect(screen.queryByText("Unsworn")).toBeNull();
  });

  it("opens Ceremony for a funded transition and a level-up", async () => {
    const { rerender } = render(
      <LevelUpCelebration c={account({ id: "funded-1", stage: "funded", ceremonies: [FUNDED] })} />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("ceremony-reveal")).toBeTruthy();
    });
    expect(screen.getByTestId("ceremony-badge").textContent).toBe("Funded");
    expect(screen.getByTestId("ceremony").querySelector("canvas.checkout-halftone")).toBeTruthy();

    rerender(
      <LevelUpCelebration
        c={account({
          id: "funded-2",
          stage: "funded",
          ceremonies: [{ ...PREVIEW_CEREMONY, id: "level_up:1" }],
        })}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId("ceremony-badge").textContent).toBe("Graduation");
    });
  });

  it("Continue on a funded ceremony marks it seen", async () => {
    const user = userEvent.setup();
    render(<LevelUpCelebration c={account({ id: "funded-3", stage: "funded", ceremonies: [FUNDED] })} />);
    await screen.findByTestId("ceremony-close");
    await user.click(screen.getByTestId("ceremony-close"));
    await waitFor(() => {
      expect(screen.queryByTestId("ceremony")).toBeNull();
    });
    expect(markCeremony).toHaveBeenCalledWith("funded-3", "funded:sq");
  });
});

describe("ceremony trigger sources", () => {
  it("does not mount Ceremony from claim, unlock preview, or eval-start paths", () => {
    const root = resolve(import.meta.dirname, "..");
    const claim = readFileSync(resolve(root, "src/pages/Claim.tsx"), "utf8");
    const preview = readFileSync(resolve(root, "src/pages/LevelPreview.tsx"), "utf8");
    const terminal = readFileSync(resolve(root, "src/pages/Terminal.tsx"), "utf8");
    const overlay = readFileSync(resolve(root, "src/components/Ceremony.tsx"), "utf8");
    const css = readFileSync(resolve(root, "src/ceremony.css"), "utf8");
    expect(claim).not.toMatch(/CeremonyOverlay|unseenCeremony|kind === "unlock"/);
    expect(preview).not.toMatch(/kind === "unlock"|preview-unlock/);
    expect(terminal).toMatch(/LevelUpCelebration/);
    expect(overlay).toMatch(/CheckoutTransition/);
    expect(overlay).not.toMatch(/ceremony-knights|ceremony-empty|ceremony-fire|ceremony-bg/);
    expect(css).not.toMatch(/ceremony-knights|ceremony-empty|ceremony-fire|ceremony-slash|ceremony-rise/);
  });
});

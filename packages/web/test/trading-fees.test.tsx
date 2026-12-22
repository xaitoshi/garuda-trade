/** @vitest-environment jsdom */
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHOENIX_FEE_RATES } from "@garuda/rules";
import { feeRatePct, tradingFeesFaqAnswer, tradingFeesVerifyLine } from "../src/lib/tradingFees";
import { Verify } from "../src/pages/Verify";
import { ChallengeFaq } from "../src/pages/ChallengeInfo";
import { Landing } from "../src/pages/Landing";

const transparency = vi.fn();

vi.mock("../src/lib/api", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/api")>("../src/lib/api");
  return {
    ...actual,
    api: {
      ...actual.api,
      transparency: (...args: unknown[]) => transparency(...args),
    },
  };
});

vi.mock("../src/lib/session", () => ({
  useSession: () => ({ rules: undefined }),
}));

vi.mock("../src/components/HeroFx", () => ({
  HeroFx: () => null,
}));

const FAQ = tradingFeesFaqAnswer(PHOENIX_FEE_RATES);
const VERIFY_LINE = tradingFeesVerifyLine(PHOENIX_FEE_RATES);

describe("trading fees copy", () => {
  it("formats Phoenix taker and maker rates from the live constants", () => {
    expect(PHOENIX_FEE_RATES).toEqual({ takerFeeRate: 0.00035, makerFeeRate: 0.00005 });
    expect(feeRatePct(PHOENIX_FEE_RATES.takerFeeRate)).toBe("0.035%");
    expect(feeRatePct(PHOENIX_FEE_RATES.makerFeeRate)).toBe("0.005%");
    expect(FAQ).toMatch(/0\.035%/);
    expect(FAQ).toMatch(/0\.005%/);
    expect(FAQ).toMatch(/no Garuda markup/);
    expect(FAQ).toMatch(/no inactivity, platform, data, or withdrawal fees/);
    expect(VERIFY_LINE).toMatch(/^Trading fees 0\.035% taker, 0\.005% maker/);
    expect(VERIFY_LINE).toMatch(/Phoenix pass-through at cost, no Garuda markup/);
  });
});

describe("trading fees on /verify and the FAQ surfaces", () => {
  beforeEach(() => {
    transparency.mockReset();
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) as typeof window.matchMedia;
    class Observer {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("IntersectionObserver", Observer);
    vi.stubGlobal("ResizeObserver", Observer);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("renders the trading fees row from the /verify document", async () => {
    transparency.mockResolvedValue({
      entity: { name: "Garuda", venue: "Phoenix Perps (Solana)" },
      version: "1.8.0",
      source: "https://example.test/rules",
      rules: {
        common: { dailyLossPct: 0.03, maxDrawdownPct: 0.06, profitTargetPct: 0.1, profitSplit: 0.8 },
        fundedLiveMarkets: ["EURUSD"],
        fees: PHOENIX_FEE_RATES,
      },
      fees: PHOENIX_FEE_RATES,
      payouts: [],
      payoutStats: { count: 0, totalUsd: 0, medianTimeToPayMs: null },
      reserve: { address: null, balanceUsd: null },
    });
    render(
      <MemoryRouter>
        <Verify />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId("verify-trading-fees").textContent).toBe(VERIFY_LINE));
    expect(screen.getByTestId("verify").textContent).toMatch(/0\.035% taker/);
    expect(screen.getByTestId("verify").textContent).toMatch(/0\.005% maker/);
  });

  it("renders the trading fees FAQ on the landing page and /challenges/faq", () => {
    const landing = render(
      <MemoryRouter>
        <Landing />
      </MemoryRouter>,
    );
    expect(landing.getByText("What are the trading fees?")).toBeTruthy();
    expect(landing.getByText(FAQ)).toBeTruthy();
    landing.unmount();

    render(
      <MemoryRouter>
        <ChallengeFaq />
      </MemoryRouter>,
    );
    expect(screen.getByText("What are the trading fees?")).toBeTruthy();
    expect(screen.getByText(FAQ)).toBeTruthy();
  });
});

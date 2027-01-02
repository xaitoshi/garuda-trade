import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { TokenIcon } from "../components/MarketPicker";
import { useSession } from "../lib/session";
import { pct, usd } from "../lib/format";
import { COMMON_RULES, SCALING_RULES, TIER_ORDER, TIERS, bestDayMaxShareForTier } from "@garuda/rules";
import { fallbackScalingTable } from "../lib/knight";
import type { Rules, TierSpec } from "../lib/types";

const ORDER = TIER_ORDER;
const CLASS_LABEL: Record<string, string> = {
  major_crypto: "Major crypto",
  other_crypto: "Other crypto",
  equity: "Stocks",
  index_sp500_nasdaq: "S&P 500 and Nasdaq",
  index_other: "Other funds",
  commodity_major: "Gold, silver and oil",
  commodity_other: "Other commodities",
  fx: "Currencies",
  compute: "GPU prices",
  pre_ipo: "Companies before IPO",
};
/** Tradable in a challenge, not on a funded account. */
const CHALLENGE_ONLY = new Set(["compute", "pre_ipo"]);

const FALLBACK_TIERS = TIERS;

function useGuide() {
  const { rules } = useSession();
  const common = rules?.common ?? COMMON_RULES;
  const tiers = rules?.tiers ?? (FALLBACK_TIERS as unknown as Rules["tiers"]);
  const scaling = rules?.scaling ?? { ...SCALING_RULES, table: fallbackScalingTable() };
  return { rules, common, tiers, scaling };
}

function Shell({ title, kicker, lead, children }: { title: string; kicker: string; lead: string; children: ReactNode }) {
  return (
    <main className="pg-info" data-testid={`page-${kicker.toLowerCase()}`}>
      <div className="info-hd">
        <h1 className="pt">{title}</h1>
        <p className="lead">{lead}</p>
      </div>
      {children}
    </main>
  );
}

/** Funded scaling ladder: every level size per tier, Lv.3 graduating into the next tier, Ascended a single $25K level. */
function ScalingTable({ table }: { table: NonNullable<Rules["scaling"]>["table"] }) {
  const squad = table.filter((r) => r.graduatesTo);
  const asc = table.find((r) => r.tier === "ascended");
  return (
    <div className="table-scroll">
      <table className="rule-table scaling-table" data-testid="scaling-table">
        <thead>
          <tr>
            <th>Tier</th>
            <th>Lv.1</th>
            <th>Lv.2</th>
            <th>Lv.3</th>
            <th>Next level up</th>
          </tr>
        </thead>
        <tbody>
          {squad.map((r) => {
            const up = table.find((x) => x.tier === r.graduatesTo);
            return (
              <tr key={r.tier}>
                <td>{r.name}</td>
                {r.levels.map((l) => <td key={l.level}>{usd(l.size, l.size % 1 ? 2 : 0)}</td>)}
                <td>{up ? `${up.name} Lv.1 at ${usd(up.levels[0]!.size)}` : ""}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {asc && (
        <table className="rule-table scaling-table" data-testid="scaling-table-ascended">
          <thead>
            <tr>
              <th>Ascended</th>
              {asc.levels.length === 1
                ? <th key={asc.levels[0]!.level}>Lv.{asc.levels[0]!.level} · Max level</th>
                : asc.levels.filter((_, i) => i % 3 === 0 || i === asc.levels.length - 1).map((l) => <th key={l.level}>Lv.{l.level}</th>)}
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Account</td>
              {asc.levels.filter((_, i) => i % 3 === 0 || i === asc.levels.length - 1).map((l) => <td key={l.level}>{usd(l.size)}</td>)}
            </tr>
          </tbody>
        </table>
      )}
    </div>
  );
}

export function ChallengeRules() {
  const { common, tiers, scaling } = useGuide();
  const target = pct(common.profitTargetPct, 0);
  const daily = pct(common.dailyLossPct, 0);
  const dd = pct(common.maxDrawdownPct, 0);
  const split = pct(common.profitSplit, 0);
  const minDays = common.minTradingDays ?? 3;
  const best = pct(common.bestDayMaxShare ?? 0.5, 0);
  return (
    <Shell
      kicker="Rules"
      title="Rules"
      lead="One step evaluation. The same percentages apply at every size. Meet the Path to Funded requirements without breaking either equity limit, claim your funded account, then level it up. Pixel Knight has no best-day rule."
    >
      <h2>Tiers</h2>
      <div className="table-scroll">
      <table className="rule-table">
        <thead>
          <tr>
            <th>Tier</th>
            <th>Account</th>
            <th>Fee</th>
            <th>Target ({target}, closed)</th>
            <th>Daily loss</th>
            <th>Max drawdown</th>
            <th>Split</th>
            <th>Best day</th>
          </tr>
        </thead>
        <tbody>
          {ORDER.map((id) => {
            const t = tiers[id];
            const size = t.accountSize;
            return (
              <tr key={id}>
                <td>{t.name}</td>
                <td>{usd(size)}</td>
                <td>{t.fee === 0 ? "Free" : usd(t.fee)}</td>
                <td>{usd(Math.round(size * common.profitTargetPct))}</td>
                <td>{daily}</td>
                <td>{dd} static</td>
                <td>{t.payouts ? split : "None"}</td>
                <td>{bestDayMaxShareForTier(id) >= 1 ? "None" : best}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      <h2>How a challenge works</h2>
      <ul>
        <li>Pay the fee in USDC, or start the free demo. Every paid challenge opens your challenge account with a knight of that tier: a Paladin challenge opens a Paladin account.</li>
        <li>Pixel Knight passes into a funded $1,000 account. It keeps the 80% split, does not level up to Squire, and has no best-day consistency rule.</li>
        <li>There is no time limit. Trade until you meet every requirement below, or until a limit ends the account.</li>
      </ul>
      <h2 id="path-to-funded">Path to funded</h2>
      <p>You pass when every requirement for your tier is met at the same time. Passing does not change your knight's tier or level. It earns the right to claim a funded account at Lv.1 of the same tier. Pixel Knight skips the best day rule.</p>
      <ol className="ptf-rules" data-testid="path-to-funded-rules">
        <li><b>Profit target on closed trades.</b> Your closed balance must reach {target} above the starting balance. Open profit does not count, so a floating spike never passes.</li>
        <li><b>Be flat to pass.</b> Close every position. Garuda never closes positions for you on a pass.</li>
        <li><b>At least {minDays} trading days.</b> A UTC day counts when you open or close at least one position. The days do not need to be in a row, so hitting {target} on day one is not enough.</li>
        <li><b>Best day rule.</b> On Squire, Knight, Paladin, Ascended and Demo, your best single UTC day can be at most {best} of the total profit from all your profitable days. Losing days are ignored. This never ends the account: if one day is too big, keep trading until the profit is spread out. Pixel Knight has no best day rule.</li>
        <li><b>Claim your funded account.</b> Once the pass requirements are met, press Claim. Nothing opens on its own.</li>
        <li><b>Risk review, about one business day.</b> Garuda checks for hedging across accounts or outside Garuda, collusion, feed or latency exploits, account sharing, and all in lottery style cycling. Approval opens the funded account. No identity documents are required.</li>
        <li><b>First payout on demand.</b> Once funded and in profit, with every position closed and at least {usd(common.minPayoutUsd)} due to you, request a payout. Squire, Knight, Paladin and Ascended also need the best day rule met for the payout cycle. Pixel Knight does not. There is no waiting period.</li>
      </ol>
      <ul>
        <li>The funded account opens at Lv.1 of its tier, at the same starting balance, with no profit target, and stays bound to your knight. Challenge profit is never paid out or carried over.</li>
      </ul>
      <h2 id="funded-scaling">Funded scaling</h2>
      <p data-testid="scaling-rule">
        One rule, the same at every level and every tier. Your funded account levels up when you have made <b>{pct(scaling.levelUpProfitPct, 0)} of its current size</b> in closed profit since your last level up (profit you were paid counts), <b>and</b> at least {scaling.levelUpPayouts === 1 ? "one payout" : `${scaling.levelUpPayouts} payouts`} you requested since then has been paid.
      </p>
      <ul>
        <li>The level up is applied automatically, usually the moment that payout is paid. If you hold an open position at that time, it applies as soon as you are flat.</li>
        <li>Each level moves the account to the next size below. The {dd} max drawdown floor and the {daily} daily loss limit reset to the new size. The split stays {split}.</li>
        <li>Squire, Knight and Paladin have three levels. Levelling up from Lv.3 graduates your account into Lv.1 of the next tier, and your knight becomes that tier, with its art.</li>
        <li>Ascended is a single {usd(scaling.ascendedMaxUsd)} level. There is no scaling above it.</li>
        <li>A breach ends the funded account as usual. A revive restarts a challenge at your knight's current tier, and the next funded account starts at Lv.1.</li>
      </ul>
      <ScalingTable table={scaling.table} />
      <h2>The two limits</h2>
      <ul>
        <li>Daily loss is {daily} of your balance at the start of the current 24-hour window, checked against equity. The window starts at your first trade. There is no fixed daily reset time. Hitting the limit flattens open positions and locks new opens for 24 hours from that moment. The account stays alive.</li>
        <li>Max drawdown is {dd} of the starting balance. It is static and never trails. Hitting it is the hard breach: positions close and the knight becomes Wounded.</li>
        <li>You never owe trading losses. A max-drawdown breach only ends that account.</li>
      </ul>
      <h2 id="api">Sandbox and API</h2>
      <p data-testid="rules-api">
        Your own strategy is allowed, including a bot or your own Claude project. Third-party copy trading and latency arbitrage are not. Orders from an API key are ordinary account orders and are logged with the key id. The API cannot move funds, request a payout, or trade a funded account. Try a strategy on the <Link to="/sandbox">sandbox</Link> before connecting a challenge.
      </p>
      <h2>Payouts and revive</h2>
      <ul>
        <li>Funded accounts keep {split} of profit, paid in USDC. The minimum payout is {usd(common.minPayoutUsd)}.</li>
        <li>Requests up to $500 are approved automatically. Larger ones wait for review. All positions must be closed, each payout sweeps the full profit, and Squire through Ascended also need the best day rule since the last payout. Pixel Knight has no best day rule.</li>
        <li>A Wounded knight can be revived at 20% off the same tier fee, up to 3 times, 24 hours after the breach. Revive starts a new challenge, not the old account.</li>
        <li>Demo has the same risk rules, no knight and no payouts.</li>
      </ul>
      <p>
        <Link to="/challenges">See challenge tiers</Link>
        {" · "}
        <Link to="/challenges/markets">Markets</Link>
        {" · "}
        <Link to="/challenges/faq">FAQ</Link>
      </p>
      <p>See also the <Link to="/terms">Terms</Link> you accept when you buy.</p>
    </Shell>
  );
}

export function ChallengeMarkets() {
  const { rules } = useGuide();
  const markets = rules?.markets ?? [];
  const groups = new Map<string, { symbol: string; maxLeverage: number }[]>();
  for (const m of markets) {
    const list = groups.get(m.class) ?? [];
    list.push({ symbol: m.symbol, maxLeverage: m.maxLeverage });
    groups.set(m.class, list);
  }
  const classes = [...groups.keys()];
  return (
    <Shell
      kicker="Markets"
      title="Markets"
      lead="Crypto, stocks, currencies and commodities, all from one account. The number is the most leverage you can use."
    >
      {!rules && <p>Loading the live market list.</p>}
      {rules && markets.length === 0 && <p>No markets were returned by the rules endpoint.</p>}
      <div className="ml">
        {classes.map((cls) => {
          const rows = groups.get(cls)!;
          return (
            <section key={cls}>
              <div>
                <h3>{CLASS_LABEL[cls] ?? cls}</h3>
                <p>Up to {Math.max(...rows.map((r) => r.maxLeverage))}x{CHALLENGE_ONLY.has(cls) ? " · challenges only" : ""}</p>
              </div>
              <ul>
                {rows.map((r) => (
                  <li key={r.symbol}><TokenIcon symbol={r.symbol} size={20} />{r.symbol}</li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
      <h2>Good to know</h2>
      <ul>
        <li>If a market is removed, you can still close a position you hold.</li>
        <li>GPU prices and companies before IPO trade in challenges only, not on funded accounts.</li>
        <li>Stocks and commodities follow market hours. While they are closed you may only be able to hold or reduce a position.</li>
        <li>New orders can pause for a moment when there are too few buyers and sellers. Your limits still apply.</li>
      </ul>
    </Shell>
  );
}

/** FAQ sentence for demo versus the paid ladder. Pixel Knight is the $10 entry, then Squire. */
export function demoVersusPaidCopy(a: { demoSize: number; pixelFee: number; pixelSize: number; squireFee: number; squireSize: number; ascendedFee: number; ascendedSize: number }): string {
  return `The demo is a free ${usd(a.demoSize)} practice account with the same risk rules. It does not open a knight and has no payouts. Paid tiers start at ${usd(a.pixelFee)} for a ${usd(a.pixelSize)} Pixel Knight account, then ${usd(a.squireFee)} for a ${usd(a.squireSize)} Squire account, and go up to ${usd(a.ascendedFee)} for a ${usd(a.ascendedSize)} Ascended account.`;
}

export function ChallengeFaq() {
  const { common, tiers, rules, scaling } = useGuide();
  const auto = rules?.payouts?.autoApproveUpToUsd ?? 500;
  const min = rules?.payouts?.minUsd ?? common.minPayoutUsd ?? 20;
  const split = pct(rules?.payouts?.split ?? common.profitSplit, 0);
  const pixel = tiers.pixel_knight;
  const squire = tiers.squire;
  const ascended = tiers.ascended;
  const items: [string, string][] = [
    [
      "How do challenges work?",
      `You pick a tier, pay the fee in USDC, and trade a simulated account against the live Phoenix book. There is no time limit. Stay inside the ${pct(common.dailyLossPct, 0)} daily loss and ${pct(common.maxDrawdownPct, 0)} static drawdown, and pass by meeting the Path to Funded rules.`,
    ],
    [
      "What happens if I hit the daily loss?",
      `Hitting the ${pct(common.dailyLossPct, 0)} daily loss flattens open positions and locks new opens for 24 hours from that moment. There is no fixed daily reset time. The account stays alive. The terminal shows a countdown to unlock. Closing and reducing orders still work while you are locked.`,
    ],
    [
      "When do I get a funded account?",
      `You pass when these are true at once: your closed balance is up ${pct(common.profitTargetPct, 0)} (open profit does not count), you have no open positions, and you traded on at least ${common.minTradingDays ?? 3} UTC days. Squire, Knight, Paladin, Ascended and Demo also need the best day at no more than ${pct(common.bestDayMaxShare ?? 0.5, 0)} of profitable days. Pixel Knight has no best day rule. Then you claim the funded account and Garuda runs a risk review that takes about one business day. Approval opens the funded account at Lv.1 of your tier, at the same starting balance. No identity documents are required.`,
    ],
    [
      "Does passing pay me anything?",
      `No. The challenge is the test, so challenge profit is never paid out or carried over. The ${pct(common.profitSplit, 0)} split applies to profit you make on the funded account, and you can request your first payout as soon as you are funded and in profit, with positions closed. Squire through Ascended also need the best day rule met. Pixel Knight does not. There is no waiting period.`,
    ],
    [
      "What is the difference between demo and paid?",
      demoVersusPaidCopy({ demoSize: tiers.demo.accountSize, pixelFee: pixel.fee, pixelSize: pixel.accountSize, squireFee: squire.fee, squireSize: squire.accountSize, ascendedFee: ascended.fee, ascendedSize: ascended.accountSize }),
    ],
    [
      "How do payouts work?",
      `Funded accounts keep ${split} of profit, paid in USDC. The minimum payout is ${usd(min)}. Requests up to ${usd(auto)} are approved automatically; larger ones wait for review. All positions must be closed, each payout sweeps the full profit and resets the balance to the account size, and Squire through Ascended also need the best day rule since the last payout. Pixel Knight has no best day rule.`,
    ],
    [
      "How does my funded account grow?",
      `Each funded account has a level, shown as tier and level, for example Squire Lv.2. It levels up when you have made ${pct(scaling.levelUpProfitPct, 0)} of its current size in closed profit since the last level up, and a payout you requested since then has been paid. Squire, Knight and Paladin have three levels each, and levelling up from Lv.3 moves you into Lv.1 of the next tier. Ascended is a single ${usd(scaling.ascendedMaxUsd)} level, with no scaling above it. The limits move to the new size and the split stays ${split}.`,
    ],
    [
      "Is this live mainnet trading?",
      "Challenge accounts are simulated and fill against the live Phoenix order book. Fees and payouts use USDC on Solana. Every screen shows a simulated account badge.",
    ],
    [
      "What does my knight do?",
      "Every paid challenge opens your challenge account with a knight of the tier you bought. It shows your tier, funded level and status. Passing does not change it; when your funded account levels up the knight's level follows, and when it graduates the knight becomes the next tier with new art. Rarity is cosmetic and never changes rules, size, or payouts.",
    ],
    [
      "How do I sign in?",
      "Sign in with a Solana wallet, or with email through Privy. Email creates an embedded Solana wallet for you. Signing in does not ask for identity documents, and neither does claiming a funded account. Payouts go to the wallet you are signed in with.",
    ],
    [
      "Can I use a bot or Claude?",
      "Yes, for your own strategy. Third-party copy trading and latency arbitrage are not allowed. The sandbox at /sandbox backtests and paper-trades without touching a paid account. A connected API key trades a challenge you own. Funded accounts are not on the API. Every API order is logged with the key id.",
    ],
  ];
  return (
    <Shell kicker="FAQ" title="FAQ" lead="Short answers from how the product actually works today.">
      <div className="faq-list">
        {items.map(([q, a], i) => (
          <details key={q} open={i === 0}>
            <summary>{q}</summary>
            <p>{a}</p>
          </details>
        ))}
      </div>
    </Shell>
  );
}

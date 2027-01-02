import { COMMON_RULES, TIERS } from "@garuda/rules";
import { pct, usd } from "../../lib/format";
import { useSession } from "../../lib/session";

/* Words that the wide and the phone home page share. */
type Common = { profitTargetPct: number; dailyLossPct: number; maxDrawdownPct: number; minTradingDays?: number };
const kfmt = (n: number) => `$${n % 1000 ? (n / 1000).toFixed(1) : Math.round(n / 1000)}k`;

/** The first is the heading of the three that follow. */
export const stepsOf = (c: Common): [string, string][] => [
  ["Three steps.\nOne boss.", "Pay once. Trade live Phoenix markets. Your PnL is the sword."],
  ["Open your account", `Every paid challenge opens your challenge account, with your knight. A ${pct(c.dailyLossPct, 0)} daily loss locks new opens for 24 hours. The account stays alive.`],
  ["Tame the Phoenix", `Profit chips the boss. Losses hurt your knight. Max drawdown is ${pct(c.maxDrawdownPct, 0)}, static, from the starting balance.`],
  ["Ascend, get funded", `Bank ${pct(c.profitTargetPct, 0)} in closed profit over at least ${c.minTradingDays ?? COMMON_RULES.minTradingDays} trading days inside the limits, then claim a funded account.`],
];

export function Facts() {
  const { rules } = useSession(), c = rules?.common ?? COMMON_RULES, t = rules?.tiers ?? TIERS;
  return (
    <dl className="al-facts">
      <div><dd>{pct(c.profitSplit, 0)}</dd><dt>Profit split</dt></div>
      <div><dd>USDC</dd><dt>Fees</dt></div>
      <div><dd>{usd(t.pixel_knight.fee)}</dd><dt>Challenges from</dt></div>
      <div><dd>{kfmt(t.ascended.accountSize)}</dd><dt>Largest account</dt></div>
    </dl>
  );
}

export function Questions() {
  const { rules } = useSession(), c = rules?.common ?? COMMON_RULES;
  return (
    <>
      <details open><summary>What is Garuda?</summary><p>A gamified prop firm on Phoenix perps. Trade a challenge, fight the Phoenix, get funded.</p></details>
      <details><summary>When do I get funded?</summary><p>Bank {pct(c.profitTargetPct, 0)} in closed profit, end flat, and trade on at least 3 days. Squire, Knight, Paladin and Ascended also keep the best day under half of profit. Pixel Knight has no best-day rule. Then claim and pass a risk review of about one business day. No identity documents are required.</p></details>
      <details><summary>What does the knight do?</summary><p>Every paid challenge opens your challenge account with a knight of that tier. Squire, Knight, Paladin and Ascended track a funded level and graduate with new art. Pixel Knight stays a $1,000 account. Rarity is cosmetic only.</p></details>
      <details><summary>How do I level up?</summary><p>On a funded Squire, Knight or Paladin, make {pct(rules?.scaling?.levelUpProfitPct ?? 0.05, 0)} of the current size in closed profit and get one payout paid. The account grows to the next level and the limits follow. Squire Lv.3 graduates to Knight Lv.1. Ascended is a single $25K level. Pixel Knight does not level up.</p></details>
      <details><summary>What if I fail?</summary><p>Hitting the {pct(c.dailyLossPct, 0)} daily loss flattens positions and pauses new opens for 24 hours from that moment. Hitting the {pct(c.maxDrawdownPct, 0)} max drawdown wounds the knight. Revive it at {pct(rules?.revive.discount ?? 0.2, 0)} off and retry.</p></details>
      <details><summary>How do payouts work?</summary><p>Funded accounts keep {pct(c.profitSplit, 0)} of profit, paid in USDC.</p></details>
      <details><summary>Is this real money?</summary><p>Challenge accounts are simulated and fill against the live Phoenix orderbook. Challenge fees are paid in USDC.</p></details>
    </>
  );
}

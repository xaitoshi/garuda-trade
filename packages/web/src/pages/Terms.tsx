import { Link } from "react-router-dom";
import { COMMON_RULES } from "@garuda/rules";
import { pct, usd } from "../lib/format";
import { useSession } from "../lib/session";

/** Plain-language terms. The numbers come from the live rules, so this page cannot disagree with them. */
export function Terms() {
  const { rules } = useSession();
  const c = rules?.common ?? COMMON_RULES, min = rules?.payouts?.minUsd ?? c.minPayoutUsd ?? 20;
  return (
    <main className="pg-info" data-testid="terms">
      <h1 className="pt">Terms</h1>
      <p className="lead">What you agree to when you buy a challenge on Garuda. Last changed on 28 December 2026.</p>

      <h2>1. What you buy</h2>
      <ul>
        <li>A challenge: a trading test on a simulated account, and a collectible knight. You do not buy an investment, a deposit or a share in anything.</li>
        <li>All trading is simulated. Orders fill against live market prices, but no real trades are made for you, and the balance on the screen is not your money.</li>
        <li>You need to be at least 18 and allowed to use a service like this where you live.</li>
      </ul>

      <h2>2. Fee and refunds</h2>
      <ul>
        <li>The fee is paid once, in USDC or by card through our payment partner. There is no monthly fee.</li>
        <li>Once the account is open the fee is not refunded, whether you pass or not. If you paid and no account opened, we return the money.</li>
      </ul>

      <h2>3. Passing and failing</h2>
      <ul>
        <li>To pass: {pct(c.profitTargetPct, 0)} profit on closed trades, at least {c.minTradingDays ?? 3} trading days, no open positions, and the best-day rule where it applies. The full list is in the <Link to="/challenges/rules">rules</Link>, which are part of these terms.</li>
        <li>Losing {pct(c.dailyLossPct, 0)} in the current 24-hour window pauses new opens for 24 hours from that moment. Losing {pct(c.maxDrawdownPct, 0)} in total ends the account. You never owe us for trading losses.</li>
        <li>After you pass, we review the account before opening the funded one. This takes about one business day.</li>
      </ul>

      <h2>4. Payouts</h2>
      <ul>
        <li>You keep {pct(c.profitSplit, 0)} of the profit made on a funded account. Profit in a challenge or a demo is not paid out.</li>
        <li>The smallest payout is {usd(min)}. It is sent in USDC on Solana to the wallet you signed in with. Close your positions first.</li>
        <li>Payouts are checked and sent by a person. A payout can wait while we look into a possible rule break.</li>
      </ul>

      <h2>5. Not allowed</h2>
      <ul>
        <li>Holding opposite positions across accounts, or on another platform, to cancel the risk.</li>
        <li>Copying other people's trades, trading together to beat the limits, or sharing and selling accounts.</li>
        <li>Using several wallets to get around the limits on accounts.</li>
        <li>Profiting from price delays, errors or bugs. Your own strategy or your own bot is fine.</li>
        <li>If you break these rules we can pause payouts, close the account without a payout, and refuse new purchases.</li>
      </ul>

      <h2>6. Your wallet and your data</h2>
      <ul>
        <li>You look after your wallet and your sign-in. If you lose access to the email or account you sign in with, we cannot restore the wallet.</li>
        <li>We keep your wallet address, your orders and actions on the site, and your email if you give it. We use them to run accounts, send alerts, count visitors and find rule breaks. We do not sell them.</li>
        <li>The leaderboard shows paid accounts without the wallet. You can hide yours in <Link to="/barracks">Accounts</Link>.</li>
      </ul>

      <h2>7. Risk and responsibility</h2>
      <ul>
        <li>Most people do not pass. Past results do not promise future ones. Nothing here is financial advice.</li>
        <li>A knight is a collectible. We promise no value for it.</li>
        <li>The site is offered as it is. It can be down, and prices can be late or wrong. If an error on our side changed your result, we correct the account.</li>
      </ul>

      <h2>8. Changes</h2>
      <ul>
        <li>We can change these terms for new purchases. A challenge you already bought keeps the rules it started with.</li>
      </ul>
    </main>
  );
}

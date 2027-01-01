/**
 * Print, or apply, a trade correction.
 *
 * The admin route is the one to use while the API is running: it updates the in-memory account and the ledger
 * together. `--apply` writes through a fresh process and must only be used while the API is stopped, or the running
 * process's ledger cursor will collide with the new row.
 *
 *   pnpm exec tsx scripts/trade-correction.ts \
 *     --id clm_f9eeeab9df870310d7c6 \
 *     --amount 240.6379 \
 *     --day 2026-12-16 \
 *     --reference <stop order id> \
 *     --reason "Balance correction: stale-book stop fill 16 Dec, restated at mark +$240.64"
 *
 * The stop order id is the filled reduce-only GOLD buy stop at 2026-12-16 10:55:09 UTC:
 *
 *   SELECT id, symbol, side, type, status, to_timestamp(updated_at / 1000.0) AT TIME ZONE 'UTC'
 *   FROM orders
 *   WHERE challenge_id = 'clm_f9eeeab9df870310d7c6'
 *     AND symbol IN ('GOLD', 'XAU')
 *     AND type = 'stop'
 *     AND status = 'filled'
 *   ORDER BY updated_at;
 */
import { ChallengeService, PgChallengeStore } from "@garuda/api";
import { openDb } from "@garuda/db";
import type { MarketDataProvider } from "@garuda/market-data";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const id = arg("id") ?? "clm_f9eeeab9df870310d7c6";
const amount = Number(arg("amount") ?? "240.6379");
const day = arg("day") ?? "2026-12-16";
const reference = arg("reference");
const reason = arg("reason") ?? "Balance correction: stale-book stop fill 16 Dec, restated at mark +$240.64";
const base = arg("base") ?? "https://api.garuda.markets";

const body = { amount, day, reason, ...(reference ? { reference } : {}) };
const curl = [
  `curl -sS -X POST ${base}/admin/challenges/${id}/corrections`,
  `-H "Authorization: Bearer $GARUDA_ADMIN_TOKEN"`,
  `-H "Content-Type: application/json"`,
  `-d '${JSON.stringify(body)}'`,
].join(" \\\n  ");

console.log(curl);

if (!process.argv.includes("--apply")) {
  console.log("\nNot applied. Pass --apply only while the API process is stopped.");
  process.exit(0);
}

if (!reference) {
  console.error("Refusing to apply without --reference (the stop order id). The same reference cannot be applied twice.");
  process.exit(1);
}

const offline: MarketDataProvider = {
  name: "offline",
  snapshot: async () => {
    throw new Error("offline");
  },
  listMarkets: async () => [],
  ping: async () => false,
  close: async () => {},
};
const db = await openDb(process.env.DATABASE_URL);
const svc = new ChallengeService({ market: offline, store: new PgChallengeStore(db) });
const out = await svc.applyTradeCorrection(id, { amount, day, reason, reference });
console.log(JSON.stringify({ id: out.id, balance: out.balance }, null, 2));
await db.close();

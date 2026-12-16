/**
 * Read-only check that the Phoenix FX books stream and marks come through (docs/prd/phoenix-fx-markets.md).
 * Usage: npx tsx scripts/fx-live-check.ts. Public reads only: no keys, no orders, no transactions.
 */
import { PhoenixSdkProvider } from "@garuda/market-data";

const SYMBOLS = (process.env.FX_SYMBOLS ?? "USDKRW,USDCHF,USDCAD,AUDUSD,EURUSD,GBPUSD,USDJPY").split(",");
const p = new PhoenixSdkProvider({ stream: true, maxLevels: 10 });
for (let round = 1; round <= 3; round++) {
  for (const s of SYMBOLS) {
    const t0 = Date.now();
    const snap = await p.snapshot(s);
    const bid = snap.book.bids[0], ask = snap.book.asks[0];
    const spreadBps = bid && ask ? (((ask[0] - bid[0]) / snap.markPrice) * 10_000).toFixed(1) : "n/a";
    console.log(`round ${round} ${s.padEnd(6)} mark ${snap.markPrice} bid ${bid?.[0]} ask ${ask?.[0]} spread ${spreadBps}bps levels ${snap.book.bids.length}x${snap.book.asks.length} tradable ${snap.tradable}${snap.tradableReason ? " (" + snap.tradableReason + ")" : ""} funding/h ${snap.fundingRateHourly} slot ${snap.slot} age ${Date.now() - snap.fetchedAt}ms in ${Date.now() - t0}ms`);
  }
  if (round < 3) await new Promise((r) => setTimeout(r, 5_000));
}
await p.close();

# PRD: stale book must not fire a stop

Version 1.0 · 2026-12-17 · Status: spec, then build on `cursor/stale-book-stop-guard` off `dbd142f`.

Not a deploy. No live-money flag, no funded-routing change, no env change, no schema change for the guard itself. The trade-correction ledger that credits the affected account is specified in `docs/prd/trade-correction.md` and ships on this same branch.

## 1. Problem

On 16 Dec 2026 an evaluation account (Pip) was short 4.6069 oz of gold, average entry 3,659.80, with a buy stop at 3,671. At 10:55:09 UTC the background price checker triggered that stop and filled it in 16 pieces from 3,703.80 to 3,705.30 (average 3,704.52), realizing about −$205.99 plus a $5.97 fee.

The platform's gold mark at that minute was 3,652.1–3,652.3. Phoenix gold candles that minute were 3,651.8–3,652.6. Gold last traded near 3,704 around 05:00–05:45 UTC+7 the same morning. The fills match a real gold book (0.1 price steps, about 0.301 oz per level) from that morning, not the market that was trading at 10:55 UTC. The other gold stop fills on the platform were within about $1.50 of their trigger. The API process had restarted at 17:20:29 UTC+7, while the position was still open.

## 2. Cause

Stops trigger on the order-book mid, and the book mid is allowed to be a different price from the mark.

`PhoenixSdkProvider` (`packages/market-data/src/phoenix.ts`) listens to Phoenix `l2Book` and `markPrice` as two streams. Each l2 message carries an exchange `timestamp` (Rise SDK `L2BookUpdate.ts`, milliseconds). The handler throws that timestamp away and stamps `bookAt = Date.now()` when the frame arrives. A snapshot the venue dated at the morning session is therefore "fresh" the moment it is delivered.

That book is then served while its local stamp is under 30s and any stream on the shared socket (any market's book or mark) has ticked in the last 3s (`lastMsgAt`). A live mark at 3,652 keeps the socket "alive". The fresh mark is paired with whatever bids and asks were stored. Nothing compares the book's mid to the mark. When the mark stream itself is quiet, the code substitutes the book mid as the mark, which hides the gap.

The restart at 17:20 cleared process memory, so the book used at 17:55 was received after the restart. The only way a morning gold book is still eligible is that the l2 stream delivered it again (the subscribe snapshot, or a stuck book) and the local stamp made it look new. REST was not consulted, because the local stamp and the socket heartbeat both passed.

`ChallengeService.applySnapshot` sets the account mark from `snap.markPrice` (the 3,652 mark). `SimEngine.onBook` then overwrites that mark with the book mid and triggers resting stops on the mid (`packages/sim-engine/src/engine.ts`). The buy stop at 3,671 saw a mid near 3,704 and fired. `triggerStop` walked the stale asks. Funding and the quote use the mark. The fill did not.

A wrong market is not the cause. The Rise l2 adapter drops a frame whose coin does not match the subscription, and 3,704 is a gold price.

## 3. Design

### 3.1 Source

A streamed book is usable only when all of the following hold:

- This symbol's book was delivered within 30s, and the exchange timestamp on that delivery (when Phoenix sent one) is also within 30s. A frame whose exchange timestamp is older does not replace the stored book and does not refresh its age. After the restart, a replayed morning snapshot never becomes the book we fill against.
- A newer slot is not replaced by an older slot.
- The socket has carried some frame in the last 3s (unchanged: a dead socket falls through to REST).
- The mark stream for this symbol is itself within 30s. A quiet mark is no longer replaced by the book mid; REST answers, and REST has `mark_price`.
- `|book mid − mark| / mark` is within the threshold below. Past the threshold the stored book is dropped and REST answers.

`L2Book.ts` stays the local time we accepted the book, so out-of-order checks stay monotonic. `L2Book.exchangeTs` is the venue time when we have it. Age for a fill is the older of the two.

### 3.2 Fill guard

Before a stop or take-profit is evaluated, and before a market order or a triggered stop walks the book:

- Compare the book mid to the mark (the same price funding and PnL use).
- If the book is older than 30s, or the mid diverges by more than the threshold, do not fill off it. Invalidate the cached snapshot, read once more, and test again.
- Still bad: skip this tick for resting stops and take-profits (they stay working). Reject a simulated market order with `book_mark_divergence` or `stale_book`.
- A book that passes is walked as today. Stops and reduce-only take-profits trigger on the mark, not the mid. The account mark is not replaced by the mid when a mark was supplied.
- A breach close walks only a book that passes the same test. A book that fails uses the existing mark haircut (100 bps) instead of the stale prices.
- Live funded venue orders are not rejected by this guard. The venue prices those. Dry-run and every simulated fill are guarded. Stops are always simulated.

Thresholds:

| Book | Max `|mid − mark| / mark` |
| --- | --- |
| GOLD, SILVER, WTIOIL, COPPER | 0.5% (about $18 on a $3,650 gold; the recorded gold book sits on the mark; this incident was 1.43%) |
| Everything else, including FX | 1% |

USDKRW's book is about 50 bps wide, but its mid and mark in the recorded book differ by under 1 bp, so 1% does not reject it. Crypto keeps 1% so a fast market whose book leads the mark by less than that still fills.

A divergence or a stale book logs one warning per symbol per 10s, with the market, mid, mark, and book age. No account ids, no keys.

### 3.3 What this does to a normal fill

A stop whose mark and book agree still fills by walking that book, near the trigger. A market order on a book that matches the mark is unchanged. A quiet book younger than 30s is still served from the stream. A quiet book older than 30s already fell through to REST; that is unchanged, except the clock is the exchange timestamp when we have one.

The new rejection is a book that is old or more than the threshold away from the mark, after one refresh. In a fast market, a book that genuinely leads the mark by more than 1% (0.5% on gold) is not filled that tick. The order can be sent again when the two prices agree. A stop waits for the next aligned tick instead of filling at a price the market did not trade.

## 4. Tests

- Pip: short 4.6069 GOLD, stop 3,671, mark about 3,652, book mid about 3,704 with a fresh local stamp. The stop does not fill. The position and the stop stay. A warning names GOLD, the mid, the mark, and the age.
- The same stop fills once the mark and the book both trade through 3,671, and the average fill is within $1.50 of 3,671.
- A market order against a divergent book is rejected with `book_mark_divergence` and does not trade.
- A book whose exchange timestamp is hours old is not served as fresh, even when the frame just arrived and another market is ticking the socket.
- A 20s-old book whose mid matches the mark is still served.
- Existing stop, take-profit, and leverage-at-fill tests still pass. Root `tsc` gains no new errors.

import type { Db } from "@garuda/db";
import type { FundedLiveAttempt, FundedLiveStore } from "./funded-live.js";

type Row = Record<string, unknown>;

function mapRow(r: Row): FundedLiveAttempt {
  const num = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
  return {
    id: String(r.id),
    clientOrderId: String(r.client_order_id),
    challengeId: String(r.challenge_id),
    symbol: String(r.symbol),
    ...(r.side ? { side: r.side as "buy" | "sell" } : {}),
    size: Number(r.size),
    ...(num(r.price) !== undefined ? { price: num(r.price) } : {}),
    notional: Number(r.notional),
    status: r.status as FundedLiveAttempt["status"],
    ...(r.signature ? { signature: String(r.signature) } : {}),
    ...(r.error ? { error: String(r.error) } : {}),
    subaccountIndex: Number(r.subaccount_index ?? 0),
    attempts: Number(r.attempts),
    ts: Number(r.ts),
  };
}

export class PgFundedLiveStore implements FundedLiveStore {
  constructor(private readonly db: Db) {}

  async getByClient(challengeId: string, clientOrderId: string) {
    const row = (
      await this.db.query<Row>(
        "SELECT * FROM funded_live_orders WHERE challenge_id = $1 AND client_order_id = $2 AND status = 'sent' ORDER BY ts DESC LIMIT 1",
        [challengeId, clientOrderId],
      )
    ).rows[0];
    return row ? mapRow(row) : undefined;
  }

  async insert(row: FundedLiveAttempt) {
    await this.db.query(
      `INSERT INTO funded_live_orders
        (id, client_order_id, challenge_id, symbol, side, size, price, notional, status, signature, error, subaccount_index, attempts, ts)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        row.id,
        row.clientOrderId,
        row.challengeId,
        row.symbol,
        row.side ?? null,
        row.size,
        row.price ?? null,
        row.notional,
        row.status,
        row.signature ?? null,
        row.error ?? null,
        row.subaccountIndex,
        row.attempts,
        row.ts,
      ],
    );
  }

  async getState(key: string) {
    const row = (await this.db.query<Row>("SELECT value FROM funded_live_state WHERE key = $1", [key])).rows[0];
    return row ? String(row.value) : undefined;
  }

  async setState(key: string, value: string, now: number) {
    await this.db.query(
      `INSERT INTO funded_live_state (key, value, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [key, value, now],
    );
  }

  async list(challengeId?: string) {
    const rows = challengeId
      ? (await this.db.query<Row>("SELECT * FROM funded_live_orders WHERE challenge_id = $1 ORDER BY ts DESC", [challengeId])).rows
      : (await this.db.query<Row>("SELECT * FROM funded_live_orders ORDER BY ts DESC LIMIT 500")).rows;
    return rows.map(mapRow);
  }
}

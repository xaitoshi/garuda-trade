import type { Db, Queryable } from "@garuda/db";
import type { FundedLiveAttempt, FundedLiveStore, FundedPosition, FundedSubaccount } from "./funded-live.js";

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

  async settle(id: string, patch: { status: "sent" | "failed"; size?: number; price?: number; error?: string }) {
    await this.db.query(
      `UPDATE funded_live_orders SET status = $2, size = COALESCE($3, size), price = COALESCE($4, price),
        notional = CASE WHEN $3::double precision IS NULL OR $4::double precision IS NULL THEN notional ELSE $3::double precision * $4::double precision END, error = $5
       WHERE id = $1`,
      [id, patch.status, patch.size ?? null, patch.price ?? null, patch.error ?? null],
    );
  }

  async pending() {
    return (await this.db.query<Row>("SELECT * FROM funded_live_orders WHERE status = 'pending' ORDER BY ts")).rows.map(mapRow);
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

  async getSubaccount(challengeId: string) {
    const row = (await this.db.query<Row>("SELECT * FROM funded_subaccounts WHERE challenge_id = $1", [challengeId])).rows[0];
    if (!row) return undefined;
    const positions = (await this.db.query<Row>("SELECT * FROM funded_subaccount_positions WHERE challenge_id = $1", [challengeId])).rows;
    return mapSub(row, positions);
  }

  async listSubaccounts() {
    const rows = (await this.db.query<Row>("SELECT * FROM funded_subaccounts ORDER BY subaccount_index")).rows;
    const positions = (await this.db.query<Row>("SELECT * FROM funded_subaccount_positions")).rows;
    return rows.map((row) => mapSub(row, positions.filter((p) => p.challenge_id === row.challenge_id)));
  }

  async saveSubaccount(row: FundedSubaccount) {
    await this.db.tx(async (q) => {
      await q.query(
        `INSERT INTO funded_subaccounts
          (challenge_id, subaccount_index, trader_pda_index, status, onchain, account_size_usd, collateral_usd, halted, drift, drift_detail, error, last_reconcile_at, created_at, funded_at, updated_at, activated_at, activated_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (challenge_id) DO UPDATE SET
          subaccount_index = EXCLUDED.subaccount_index,
          trader_pda_index = EXCLUDED.trader_pda_index,
          status = EXCLUDED.status,
          onchain = EXCLUDED.onchain,
          account_size_usd = EXCLUDED.account_size_usd,
          collateral_usd = EXCLUDED.collateral_usd,
          halted = EXCLUDED.halted,
          drift = EXCLUDED.drift,
          drift_detail = EXCLUDED.drift_detail,
          error = EXCLUDED.error,
          last_reconcile_at = EXCLUDED.last_reconcile_at,
          funded_at = EXCLUDED.funded_at,
          updated_at = EXCLUDED.updated_at,
          activated_at = EXCLUDED.activated_at,
          activated_by = EXCLUDED.activated_by`,
        [
          row.challengeId,
          row.subaccountIndex,
          row.traderPdaIndex,
          row.status,
          row.onchain ? 1 : 0,
          row.accountSizeUsd,
          row.collateralUsd,
          row.halted ? 1 : 0,
          row.drift ? 1 : 0,
          row.driftDetail ?? null,
          row.error ?? null,
          row.lastReconcileAt ?? null,
          row.createdAt,
          row.fundedAt ?? null,
          row.updatedAt,
          row.activatedAt ?? null,
          row.activatedBy ?? null,
        ],
      );
      await replacePositions(q, row);
    });
  }

  async nextSubaccountIndex() {
    const row = (await this.db.query<Row>("SELECT COALESCE(MAX(subaccount_index), 0) AS n FROM funded_subaccounts WHERE trader_pda_index = 0")).rows[0];
    const n = Number(row?.n ?? 0) + 1;
    if (n > 255) throw new Error("Phoenix isolated subaccounts stop at index 255 (0 is the treasury). No index left.");
    return Math.max(1, n);
  }
}

function normalizeStatus(raw: unknown): FundedSubaccount["status"] {
  const status = String(raw);
  if (status === "awaiting_funding") return "awaiting_deposit";
  if (status === "awaiting_registration" || status === "awaiting_deposit" || status === "deposit_confirmed" || status === "awaiting_activation" || status === "funded" || status === "paused") return status;
  return "awaiting_deposit";
}

function mapSub(r: Row, positions: Row[]): FundedSubaccount {
  const num = (v: unknown) => (v === null || v === undefined || v === "" ? undefined : Number(v));
  const flag = (v: unknown) => Number(v) === 1 || v === true;
  return {
    challengeId: String(r.challenge_id),
    subaccountIndex: Number(r.subaccount_index),
    traderPdaIndex: Number(r.trader_pda_index ?? 0),
    status: normalizeStatus(r.status),
    onchain: flag(r.onchain),
    accountSizeUsd: Number(r.account_size_usd),
    collateralUsd: Number(r.collateral_usd ?? 0),
    halted: flag(r.halted),
    drift: flag(r.drift),
    ...(r.drift_detail ? { driftDetail: String(r.drift_detail) } : {}),
    ...(r.error ? { error: String(r.error) } : {}),
    ...(num(r.last_reconcile_at) !== undefined ? { lastReconcileAt: num(r.last_reconcile_at) } : {}),
    createdAt: Number(r.created_at),
    ...(num(r.funded_at) !== undefined ? { fundedAt: num(r.funded_at) } : {}),
    ...(num(r.activated_at) !== undefined ? { activatedAt: num(r.activated_at) } : {}),
    ...(r.activated_by ? { activatedBy: String(r.activated_by) } : {}),
    updatedAt: Number(r.updated_at),
    positions: positions.map((p) => ({ symbol: String(p.symbol), size: Number(p.size), price: Number(p.price) })),
  };
}

async function replacePositions(q: Queryable, row: FundedSubaccount) {
  await q.query("DELETE FROM funded_subaccount_positions WHERE challenge_id = $1", [row.challengeId]);
  for (const p of row.positions) {
    const pos: FundedPosition = p;
    await q.query(
      `INSERT INTO funded_subaccount_positions (challenge_id, symbol, size, price, updated_at) VALUES ($1,$2,$3,$4,$5)`,
      [row.challengeId, pos.symbol, pos.size, pos.price, row.updatedAt],
    );
  }
}

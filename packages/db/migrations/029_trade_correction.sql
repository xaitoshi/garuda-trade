-- Trade corrections. `kind` is already free text, so `trade_correction` needs no check change.
-- `reason` is the sentence shown to the trader. `day` is the UTC day (YYYY-MM-DD) the PnL belongs to.
-- Both are nullable: payout sweeps and level-ups do not set them. Append-only triggers are unchanged.

ALTER TABLE balance_adjustments ADD COLUMN reason text;
ALTER TABLE balance_adjustments ADD COLUMN day text;

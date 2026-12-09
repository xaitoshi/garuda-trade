import type { Db } from "@garuda/db";

export interface ReviewSettings {
  minReviewHours: number;
  reviewTargetText: string;
  claimsPaused: boolean;
  updatedAt: number;
}

export const DEFAULT_REVIEW_SETTINGS: ReviewSettings = {
  minReviewHours: 24,
  reviewTargetText: "1–3 business days",
  claimsPaused: false,
  updatedAt: 0,
};

export interface ReviewSettingsStore {
  get(): Promise<ReviewSettings | undefined>;
  save(settings: ReviewSettings): Promise<void>;
}

export class MemoryReviewSettingsStore implements ReviewSettingsStore {
  row: ReviewSettings | undefined;
  async get() {
    return this.row ? { ...this.row } : undefined;
  }
  async save(settings: ReviewSettings) {
    this.row = { ...settings };
  }
}

export class PgReviewSettingsStore implements ReviewSettingsStore {
  constructor(private readonly db: Db) {}

  async get() {
    const row = (await this.db.query<Record<string, unknown>>("SELECT * FROM review_settings WHERE id = 'default'")).rows[0];
    if (!row) return undefined;
    return {
      minReviewHours: Number(row.min_review_hours),
      reviewTargetText: String(row.review_target_text),
      claimsPaused: Number(row.claims_paused) === 1 || row.claims_paused === true,
      updatedAt: Number(row.updated_at),
    };
  }

  async save(settings: ReviewSettings) {
    await this.db.query(
      `INSERT INTO review_settings (id, min_review_hours, review_target_text, claims_paused, updated_at)
       VALUES ('default', $1, $2, $3, $4)
       ON CONFLICT (id) DO UPDATE SET
         min_review_hours = EXCLUDED.min_review_hours,
         review_target_text = EXCLUDED.review_target_text,
         claims_paused = EXCLUDED.claims_paused,
         updated_at = EXCLUDED.updated_at`,
      [settings.minReviewHours, settings.reviewTargetText, settings.claimsPaused ? 1 : 0, settings.updatedAt],
    );
  }
}

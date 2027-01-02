import type { Db } from "@garuda/db";

/** Checkout names stay within the existing 24-character field. */
export const KNIGHT_NAME_MAX = 24;
/** Same window as a default checkout quote. */
export const KNIGHT_NAME_HOLD_MS = 30 * 60_000;

const TITLES = ["", "Sir", "Lady", "Dame"] as const;
const ADJECTIVES = [
  "Amber", "Bold", "Brave", "Bright", "Calm", "Copper", "Crimson", "Dusk", "Eager", "Fair",
  "Gentle", "Golden", "Hollow", "Iron", "Keen", "Lucky", "Misty", "Noble", "Proud", "Quick",
  "Quiet", "Rapid", "Royal", "Scarlet", "Silent", "Silver", "Steady", "Still", "Storm", "Sunny",
  "Swift", "True", "Wild", "Wise",
] as const;
const NOUNS = [
  "Ash", "Badger", "Brook", "Cedar", "Crow", "Dawn", "Elm", "Falcon", "Finch", "Fox",
  "Gale", "Grove", "Hawk", "Heron", "Lark", "Lynx", "Maple", "Marsh", "Oak", "Otter",
  "Owl", "Pike", "Pine", "Raven", "Reed", "Ridge", "Rook", "Sage", "Sparrow", "Thorn",
  "Vale", "Wolf", "Wren", "Yew",
] as const;

/** Original checkout names, kept so Roll still feels familiar. */
const CLASSIC = ["Sir Pudding", "Lady Ember", "Sir Rook", "Bramble", "Pip", "Tiny", "Dame Ash", "Sir Lag", "Moonpaw", "Nightowl"] as const;

const BANNED = new Set(["sir unnamed", "unnamed", "squire"]);

export function normalizeKnightName(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\s+/g, " ").slice(0, KNIGHT_NAME_MAX);
}

export function knightNameKey(raw: string | undefined): string {
  return normalizeKnightName(raw).toLowerCase();
}

export function isBlankKnightName(raw: string | undefined): boolean {
  const key = knightNameKey(raw);
  return !key || key === "sir unnamed";
}

function pushName(out: string[], seen: Set<string>, name: string): void {
  const n = normalizeKnightName(name);
  const key = n.toLowerCase();
  if (!n || n.length > KNIGHT_NAME_MAX || BANNED.has(key) || seen.has(key)) return;
  seen.add(key);
  out.push(n);
}

/** Combined word lists. Large enough that a suffix is only a last resort. */
export function knightNamePool(): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const n of CLASSIC) pushName(out, seen, n);
  for (const title of TITLES) {
    for (const adj of ADJECTIVES) {
      for (const noun of NOUNS) {
        pushName(out, seen, title ? `${title} ${adj} ${noun}` : `${adj} ${noun}`);
      }
    }
  }
  return out;
}

export const KNIGHT_NAME_POOL = knightNamePool();

export function withNumberSuffix(base: string, n: number): string {
  const suffix = ` ${n}`;
  return `${normalizeKnightName(base).slice(0, KNIGHT_NAME_MAX - suffix.length).trimEnd()}${suffix}`;
}

export interface KnightNameHold {
  nameKey: string;
  name: string;
  holder: string;
  expiresAt: number;
  createdAt: number;
}

export interface KnightNameHoldStore {
  get(nameKey: string): Promise<KnightNameHold | undefined>;
  listLive(now: number): Promise<KnightNameHold[]>;
  /** True when this holder owns the live hold afterwards. */
  tryHold(hold: KnightNameHold, now: number): Promise<boolean>;
  releaseHolder(holder: string): Promise<void>;
  prune(now: number): Promise<void>;
}

export class InMemoryKnightNameHoldStore implements KnightNameHoldStore {
  private rows = new Map<string, KnightNameHold>();
  private chain: Promise<unknown> = Promise.resolve();

  private serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async get(nameKey: string) {
    const row = this.rows.get(nameKey);
    return row ? { ...row } : undefined;
  }

  async listLive(now: number) {
    return [...this.rows.values()].filter((r) => r.expiresAt > now).map((r) => ({ ...r }));
  }

  tryHold(hold: KnightNameHold, now: number): Promise<boolean> {
    return this.serial(() => {
      const cur = this.rows.get(hold.nameKey);
      if (cur && cur.expiresAt > now && cur.holder !== hold.holder) return false;
      this.rows.set(hold.nameKey, { ...hold });
      return true;
    });
  }

  async releaseHolder(holder: string) {
    for (const [k, r] of this.rows) if (r.holder === holder) this.rows.delete(k);
  }

  async prune(now: number) {
    for (const [k, r] of this.rows) if (r.expiresAt <= now) this.rows.delete(k);
  }
}

export class PgKnightNameHoldStore implements KnightNameHoldStore {
  constructor(private readonly db: Db) {}

  private static parse(r: Record<string, unknown>): KnightNameHold {
    return {
      nameKey: String(r.name_key),
      name: String(r.name),
      holder: String(r.holder),
      expiresAt: Number(r.expires_at),
      createdAt: Number(r.created_at),
    };
  }

  async get(nameKey: string) {
    const r = (await this.db.query<Record<string, unknown>>("SELECT name_key, name, holder, expires_at, created_at FROM knight_name_holds WHERE name_key = $1", [nameKey])).rows[0];
    return r ? PgKnightNameHoldStore.parse(r) : undefined;
  }

  async listLive(now: number) {
    const rows = (await this.db.query<Record<string, unknown>>("SELECT name_key, name, holder, expires_at, created_at FROM knight_name_holds WHERE expires_at > $1", [now])).rows;
    return rows.map(PgKnightNameHoldStore.parse);
  }

  async tryHold(hold: KnightNameHold, now: number): Promise<boolean> {
    await this.prune(now);
    try {
      await this.db.query(
        "INSERT INTO knight_name_holds (name_key, name, holder, expires_at, created_at) VALUES ($1, $2, $3, $4, $5)",
        [hold.nameKey, hold.name, hold.holder, hold.expiresAt, hold.createdAt],
      );
      return true;
    } catch (e) {
      if (!/unique|duplicate|primary/i.test((e as Error).message)) throw e;
    }
    const cur = await this.get(hold.nameKey);
    if (!cur) return this.tryHold(hold, now);
    if (cur.expiresAt > now && cur.holder !== hold.holder) return false;
    await this.db.query(
      "UPDATE knight_name_holds SET name = $2, holder = $3, expires_at = $4, created_at = $5 WHERE name_key = $1 AND (expires_at <= $6 OR holder = $3)",
      [hold.nameKey, hold.name, hold.holder, hold.expiresAt, hold.createdAt, now],
    );
    const again = await this.get(hold.nameKey);
    return Boolean(again && again.holder === hold.holder && again.expiresAt === hold.expiresAt);
  }

  async releaseHolder(holder: string) {
    await this.db.query("DELETE FROM knight_name_holds WHERE holder = $1", [holder]);
  }

  async prune(now: number) {
    await this.db.query("DELETE FROM knight_name_holds WHERE expires_at <= $1", [now]);
  }
}

export interface KnightNameServiceOptions {
  holds?: KnightNameHoldStore;
  listAccountNames: () => Promise<string[]>;
  /** Pending or paid checkout names. `exceptHolder` skips that wallet's own quotes so a re-quote can keep the name. */
  listOrderNames?: (exceptHolder?: string) => Promise<string[]>;
  now?: () => number;
  holdMs?: number;
  random?: () => number;
}

export interface KnightNameSuggestion {
  name: string;
  expiresAt: number;
}

export interface KnightNameCheck {
  name: string;
  available: boolean;
  alternative?: string;
}

export class KnightNameService {
  private readonly holds: KnightNameHoldStore;
  private readonly listAccountNames: () => Promise<string[]>;
  private readonly listOrderNames: (exceptHolder?: string) => Promise<string[]>;
  private readonly now: () => number;
  private readonly holdMs: number;
  private readonly random: () => number;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(o: KnightNameServiceOptions) {
    this.holds = o.holds ?? new InMemoryKnightNameHoldStore();
    this.listAccountNames = o.listAccountNames;
    this.listOrderNames = o.listOrderNames ?? (async () => []);
    this.now = o.now ?? Date.now;
    this.holdMs = o.holdMs ?? KNIGHT_NAME_HOLD_MS;
    this.random = o.random ?? Math.random;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  private async takenKeys(holder?: string): Promise<Set<string>> {
    const now = this.now();
    await this.holds.prune(now);
    const taken = new Set<string>();
    for (const n of await this.listAccountNames()) {
      const k = knightNameKey(n);
      if (k) taken.add(k);
    }
    for (const n of await this.listOrderNames(holder)) {
      const k = knightNameKey(n);
      if (k) taken.add(k);
    }
    for (const h of await this.holds.listLive(now)) {
      if (holder && h.holder === holder) continue;
      taken.add(h.nameKey);
    }
    return taken;
  }

  private pick(taken: Set<string>): string {
    const pool = KNIGHT_NAME_POOL;
    const start = Math.floor(this.random() * pool.length) % pool.length;
    for (let i = 0; i < pool.length; i++) {
      const name = pool[(start + i) % pool.length]!;
      if (!taken.has(name.toLowerCase())) return name;
    }
    for (let n = 2; n < 10_000; n++) {
      for (const base of pool) {
        const name = withNumberSuffix(base, n);
        if (!taken.has(name.toLowerCase())) return name;
      }
    }
    return withNumberSuffix("Knight", this.now() % 100_000);
  }

  private async hold(name: string, holder: string): Promise<KnightNameSuggestion | undefined> {
    const now = this.now();
    const expiresAt = now + this.holdMs;
    const ok = await this.holds.tryHold({ nameKey: knightNameKey(name), name, holder, expiresAt, createdAt: now }, now);
    return ok ? { name, expiresAt } : undefined;
  }

  /** The live name already held for `holder`, if any. */
  async heldName(holder: string): Promise<string | undefined> {
    const now = this.now();
    const live = (await this.holds.listLive(now)).filter((h) => h.holder === holder);
    return live[0]?.name;
  }

  /** One unused name, reserved for `holder`. A re-roll releases that holder's previous suggestion. */
  suggest(holder: string): Promise<KnightNameSuggestion> {
    return this.serial(async () => {
      await this.holds.releaseHolder(holder);
      for (let attempt = 0; attempt < 40; attempt++) {
        const taken = await this.takenKeys(holder);
        const name = this.pick(taken);
        const held = await this.hold(name, holder);
        if (held) return held;
      }
      const taken = await this.takenKeys(holder);
      const name = this.pick(taken);
      const held = await this.hold(name, holder);
      if (held) return held;
      throw new Error("knight_name_pool_exhausted");
    });
  }

  async check(raw: string, holder?: string): Promise<KnightNameCheck> {
    const name = normalizeKnightName(raw);
    if (!name) {
      const alt = await this.suggest(holder ?? `check:${this.now()}`);
      return { name, available: false, alternative: alt.name };
    }
    const taken = await this.takenKeys(holder);
    if (!taken.has(knightNameKey(name))) return { name, available: true };
    const alt = await this.suggest(holder ?? `check:${knightNameKey(name)}`);
    return { name, available: false, alternative: alt.name };
  }

  /** Hold `name` for `holder` when it is free. */
  reserve(raw: string, holder: string): Promise<boolean> {
    return this.serial(async () => {
      const name = normalizeKnightName(raw);
      if (!name || isBlankKnightName(name)) return false;
      const taken = await this.takenKeys(holder);
      if (taken.has(knightNameKey(name))) return false;
      return Boolean(await this.hold(name, holder));
    });
  }

  /**
   * Name to store on a new account. Blank or `Sir Unnamed` becomes a fresh suggestion.
   * `reroll` keeps a paid or claim open from failing on a collision.
   */
  async allocateForOpen(raw: string | undefined, holder: string, reroll: boolean): Promise<string> {
    if (isBlankKnightName(raw)) return (await this.suggest(holder)).name;
    const name = normalizeKnightName(raw);
    const reserved = await this.reserve(name, holder);
    if (reserved) return name;
    const taken = await this.takenKeys(holder);
    if (!taken.has(knightNameKey(name))) return name;
    if (!reroll) return name;
    return (await this.suggest(holder)).name;
  }

  release(holder: string): Promise<void> {
    return this.holds.releaseHolder(holder);
  }
}

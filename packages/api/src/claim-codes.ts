import { createHash, randomBytes } from "node:crypto";
import type { Db } from "@garuda/db";
import { CHALLENGE_FEES_USD, UserMintError, type KnightNft, type UserPaidKnightMint } from "@garuda/chain";
import { TIERS } from "@garuda/risk-engine";
import { ServiceError, type ChallengeService } from "./service.js";
import type { KnightNameService } from "./knight-names.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type ClaimCodeStatus = "unused" | "claimed" | "expired" | "revoked";

/** free_squire: opens a free $5,000 Squire. usd_off / pct_off: a discount on a paid checkout (docs/prd/checkout-claim-code.md part 2). */
export type ClaimKind = "free_squire" | "usd_off" | "pct_off";
export const CLAIM_KINDS: readonly ClaimKind[] = ["free_squire", "usd_off", "pct_off"];

export interface ClaimRedemption {
  id: string;
  wallet: string;
  challengeId: string;
  createdAt: number;
  /** used (default, and every free Squire redemption) or reserved (a discount quote waiting for payment). */
  status?: "used" | "reserved";
  /** Discount codes: the checkout order this use belongs to. */
  orderId?: string;
  /** Reserved only: when the reservation stops counting (the order's expiry). */
  expiresAt?: number;
}

export interface ClaimCode {
  code: string;
  kind: ClaimKind;
  /** usd_off: dollars. pct_off: percent. Absent for free_squire. */
  value?: number;
  label?: string;
  note?: string;
  maxUses: number;
  uses: number;
  expiresAt?: number;
  revokedAt?: number;
  createdAt: number;
  createdBy: string;
  redemptions: ClaimRedemption[];
}

export interface ClaimCodeView {
  code: string;
  kind: ClaimKind;
  value?: number;
  label?: string;
  note?: string;
  maxUses: number;
  uses: number;
  expiresAt?: number;
  revokedAt?: number;
  createdAt: number;
  createdBy: string;
  status: ClaimCodeStatus;
  /** Truncated. The full wallet stays in the store for the unique constraint. */
  claimers: { wallet: string; challengeId: string; createdAt: number }[];
}

export function truncateWallet(wallet: string): string {
  if (wallet.length < 10) return "••••";
  return `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
}

export function claimCodeStatus(row: ClaimCode, now: number): ClaimCodeStatus {
  if (row.revokedAt) return "revoked";
  if (row.expiresAt !== undefined && row.expiresAt <= now && row.uses < row.maxUses) return "expired";
  if (row.uses > 0) return "claimed";
  return "unused";
}

const isUsed = (r: ClaimRedemption) => (r.status ?? "used") === "used";
const isLiveReservation = (r: ClaimRedemption, now: number) => r.status === "reserved" && (r.expiresAt ?? 0) > now;

export function toClaimCodeView(row: ClaimCode, now: number): ClaimCodeView {
  return {
    code: row.code,
    kind: row.kind,
    ...(row.value !== undefined ? { value: row.value } : {}),
    label: row.label,
    note: row.note,
    maxUses: row.maxUses,
    uses: row.uses,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    status: claimCodeStatus(row, now),
    claimers: row.redemptions.filter(isUsed).map((r) => ({ wallet: truncateWallet(r.wallet), challengeId: r.challengeId, createdAt: r.createdAt })),
  };
}

export interface ClaimStore {
  insert(rows: ClaimCode[]): Promise<void>;
  list(): Promise<ClaimCode[]>;
  get(code: string): Promise<ClaimCode | undefined>;
  /** Serialise work for one code. The function sees the current row and may mutate it. */
  withCode<T>(code: string, fn: (row: ClaimCode | undefined) => Promise<T>): Promise<T>;
  save(row: ClaimCode): Promise<void>;
  /** Free-code Squires counted against the sale cap: opened accounts (used) and live knight-mint holds (held). */
  freeSquireUsage(now: number): Promise<{ used: number; held: number }>;
  /** Free Squire codes this wallet has a redemption on (used or held), for the one-free-claim-per-wallet rule. */
  freeCodesForWallet(wallet: string): Promise<ClaimCode[]>;
}

export class InMemoryClaimStore implements ClaimStore {
  private rows = new Map<string, ClaimCode>();
  private chains = new Map<string, Promise<unknown>>();

  async insert(rows: ClaimCode[]) {
    for (const r of rows) this.rows.set(r.code, r);
  }
  async list() {
    return [...this.rows.values()].sort((a, b) => b.createdAt - a.createdAt || a.code.localeCompare(b.code));
  }
  async get(code: string) {
    const row = this.rows.get(code);
    return row ? structuredClone(row) : undefined;
  }
  async save(row: ClaimCode) {
    this.rows.set(row.code, structuredClone(row));
  }
  async freeSquireUsage(now: number) {
    let used = 0;
    let held = 0;
    for (const row of this.rows.values()) {
      if (row.kind !== "free_squire") continue;
      for (const r of row.redemptions) {
        if (isUsed(r)) used++;
        else if (isLiveReservation(r, now)) held++;
      }
    }
    return { used, held };
  }

  async freeCodesForWallet(wallet: string) {
    return [...this.rows.values()].filter((r) => r.kind === "free_squire" && r.redemptions.some((d) => d.wallet === wallet)).map((r) => structuredClone(r));
  }
  withCode<T>(code: string, fn: (row: ClaimCode | undefined) => Promise<T>): Promise<T> {
    const prev = this.chains.get(code) ?? Promise.resolve();
    const run = prev.then(() => fn(this.rows.get(code)), () => fn(this.rows.get(code)));
    this.chains.set(code, run.then(() => undefined, () => undefined));
    return run;
  }
}

function newCode(kind: ClaimKind = "free_squire", bytes = randomBytes(8)): string {
  let out = kind === "free_squire" ? "SQ" : "DC";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out.slice(0, 10);
}

export function challengeIdForClaim(code: string, wallet: string): string {
  return `clm_${createHash("sha256").update(`${code}:${wallet}`).digest("hex").slice(0, 20)}`;
}

/** Free Squire claims that mint the knight in a transaction the user signs (docs/prd/claim-knight-mint.md). */
export interface ClaimMintOptions {
  /** Knight chain with the buyer-paid mint. Set: a free code opens only through prepare + the user's signed mint + confirm. */
  knights?: KnightNft & UserPaidKnightMint;
  cluster?: "devnet" | "mainnet-beta";
  /** How long a prepared claim holds its use of the code. Default 10 minutes. */
  mintTtlMs?: number;
  knightNames?: KnightNameService;
}

export const CLAIM_MINT_TTL_MS = 10 * 60_000;

/** One free Squire claim per wallet (docs/prd/claim-one-per-wallet.md). */
export const WALLET_ALREADY_CLAIMED = "wallet_already_claimed";
export const WALLET_ALREADY_CLAIMED_MESSAGE = "This wallet has already claimed a free account. To claim another code, sign in with a different wallet.";

type ChallengeView = Awaited<ReturnType<ChallengeService["create"]>>;

export type PrepareClaimResult =
  | { status: "sign"; challengeId: string; asset: string; transaction: string; ticket: string; blockhash: string; lastValidBlockHeight: number; expiresAt: number; cluster: "devnet" | "mainnet-beta" }
  | { status: "minted"; challengeId: string; asset: string }
  | { status: "opened"; state: ChallengeView; replayed: boolean };

/** How many Squires the sale can still give out. Free claims stop at 0, the same number checkout stops at. */
export interface SquireCapacity {
  squireLeft(): Promise<number>;
}

export class ClaimCodeService {
  private capacity: SquireCapacity | undefined;
  private walletChains = new Map<string, Promise<unknown>>();

  constructor(
    private readonly store: ClaimStore,
    private readonly challenges: ChallengeService,
    private readonly now: () => number = Date.now,
    private readonly mint: ClaimMintOptions = {},
  ) {}

  /** Free claims share the Squire cap with paid checkout: once it reads 0, new claims get sold_out. Set once at startup. */
  useCapacity(capacity: SquireCapacity): void {
    this.capacity = capacity;
  }

  useKnightNames(names: KnightNameService): void {
    this.mint.knightNames = names;
  }

  /** Custom name that is taken is refused. A missing name becomes a unique suggestion. */
  private async resolveClaimKnight(wallet: string, knight?: string): Promise<string> {
    const names = this.mint.knightNames ?? this.challenges.knightNameService;
    const trimmed = knight?.trim();
    if (!names) return trimmed || "Squire";
    if (!trimmed) return (await names.heldName(wallet)) ?? (await names.suggest(wallet)).name;
    const check = await names.check(trimmed, wallet);
    if (!check.available) throw new ClaimError(409, "knight_name_taken", `The name ${check.name} is taken`, undefined, { alternative: check.alternative, name: check.name });
    await names.reserve(trimmed, wallet);
    return trimmed.slice(0, 24);
  }

  /** Free-code Squires that count against the cap (accounts opened, claims being minted). */
  freeSquireUsage(now = this.now()): Promise<{ used: number; held: number }> {
    return this.store.freeSquireUsage(now);
  }

  /** Throws sold_out when no Squire is left for a new free claim. `ownHold`: this wallet's live hold already counts in the number, so renewing it needs no extra slot. */
  private async assertSquireLeft(ownHold = false): Promise<void> {
    if (!this.capacity) return;
    const left = (await this.capacity.squireLeft()) + (ownHold ? 1 : 0);
    if (left <= 0) throw new ClaimError(409, "sold_out", "Squire is sold out: every account is taken, so this code cannot open a new one.");
  }

  /** Serialise free-claim work per wallet, so two different codes cannot be prepared for one wallet at the same time. */
  private withWallet<T>(wallet: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.walletChains.get(wallet) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.walletChains.set(wallet, tail);
    void tail.then(() => {
      if (this.walletChains.get(wallet) === tail) this.walletChains.delete(wallet);
    });
    return run;
  }

  /**
   * One free claim per wallet: refuse when this wallet already has a completed free claim, or a live prepare hold, on a DIFFERENT
   * code. The same code is never refused here (retries and finishing an in-progress claim stay idempotent; a repeat of a used
   * code keeps its own error). Runs before anything is built, held or consumed.
   */
  private async assertWalletFree(wallet: string, code: string, now: number): Promise<void> {
    for (const other of await this.store.freeCodesForWallet(wallet)) {
      if (other.code === code) continue;
      if (other.redemptions.some((r) => r.wallet === wallet && (isUsed(r) || isLiveReservation(r, now)))) {
        throw new ClaimError(409, WALLET_ALREADY_CLAIMED, WALLET_ALREADY_CLAIMED_MESSAGE);
      }
    }
  }

  /** True when a free code must go through the user-signed knight mint (knights configured). */
  get mintsKnight(): boolean {
    return Boolean(this.mint.knights);
  }

  async generate(input: { count?: number; maxUses?: number; expiresAt?: number; label?: string; note?: string; kind?: ClaimKind; value?: number; actor: string }): Promise<ClaimCodeView[]> {
    const kind = input.kind ?? "free_squire";
    if (!CLAIM_KINDS.includes(kind)) throw new ClaimError(400, "bad_kind", "kind must be free_squire, usd_off or pct_off");
    let value: number | undefined;
    if (kind === "usd_off") {
      const v = input.value;
      if (typeof v !== "number" || !Number.isFinite(v) || v < 0.01 || v > 10_000) throw new ClaimError(400, "bad_value", "A dollar-off code needs a value from 0.01 to 10,000");
      value = Math.round(v * 100) / 100;
    } else if (kind === "pct_off") {
      const v = input.value;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > 99) throw new ClaimError(400, "bad_value", "A percent-off code needs a whole number from 1 to 99");
      value = v;
    }
    const count = input.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new ClaimError(400, "bad_count", "count must be 1 to 50");
    const maxUses = input.maxUses ?? 1;
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1_000) throw new ClaimError(400, "bad_max_uses", "maxUses must be 1 to 1000");
    const now = this.now();
    if (input.expiresAt !== undefined && input.expiresAt <= now) throw new ClaimError(400, "bad_expiry", "expiresAt must be in the future");
    const rows: ClaimCode[] = [];
    const seen = new Set((await this.store.list()).map((r) => r.code));
    while (rows.length < count) {
      const code = newCode(kind);
      if (seen.has(code)) continue;
      seen.add(code);
      rows.push({
        code,
        kind,
        ...(value !== undefined ? { value } : {}),
        ...(input.label?.trim() ? { label: input.label.trim().slice(0, 80) } : {}),
        ...(input.note?.trim() ? { note: input.note.trim().slice(0, 280) } : {}),
        maxUses,
        uses: 0,
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        createdAt: now,
        createdBy: input.actor,
        redemptions: [],
      });
    }
    await this.store.insert(rows);
    return rows.map((r) => toClaimCodeView(r, now));
  }

  async list(): Promise<ClaimCodeView[]> {
    const now = this.now();
    return (await this.store.list()).map((r) => toClaimCodeView(r, now));
  }

  /**
   * Used free Squire redemptions for admin aggregates. Wallets stay on the server: the funnel board never returns them.
   */
  async usedFreeClaims(): Promise<{ wallet: string; createdAt: number }[]> {
    const out: { wallet: string; createdAt: number }[] = [];
    for (const row of await this.store.list()) {
      if (row.kind !== "free_squire") continue;
      for (const r of row.redemptions) {
        if ((r.status ?? "used") === "used") out.push({ wallet: r.wallet, createdAt: r.createdAt });
      }
    }
    return out;
  }

  async revoke(code: string): Promise<ClaimCodeView> {
    const now = this.now();
    return this.store.withCode(code, async (row) => {
      if (!row) throw new ClaimError(404, "code_not_found", "No claim code with that id");
      if (!row.revokedAt) {
        row.revokedAt = now;
        await this.store.save(row);
      }
      return toClaimCodeView(row, now);
    });
  }

  csv(): Promise<string> {
    return this.list().then((rows) => {
      // kind and value are appended so the original columns keep their position.
      const header = "code,status,uses,maxUses,expiresAt,label,createdAt,kind,value";
      const lines = rows.map((r) => [r.code, r.status, r.uses, r.maxUses, r.expiresAt ?? "", csvCell(r.label ?? ""), r.createdAt, r.kind, r.value ?? ""].join(","));
      return [header, ...lines].join("\n") + "\n";
    });
  }

  /** Public check. Does not say who redeemed it. */
  async lookup(code: string): Promise<{ code: string; status: ClaimCodeStatus; kind: ClaimKind; value?: number; tier?: "squire"; accountSize?: number; expiresAt?: number }> {
    const row = await this.store.get(normalise(code));
    if (!row) throw new ClaimError(404, "code_not_found", "That code is not valid", "invalid");
    const status = claimCodeStatus(row, this.now());
    const free = row.kind === "free_squire";
    return {
      code: row.code,
      status,
      kind: row.kind,
      ...(row.value !== undefined ? { value: row.value } : {}),
      ...(free ? { tier: "squire" as const, accountSize: TIERS.squire.accountSize } : {}),
      ...(row.expiresAt !== undefined ? { expiresAt: row.expiresAt } : {}),
    };
  }

  /**
   * Validate only (checkout "Have a code?"). Same checks and errors as redeem or a quote, in the same order, and writes
   * nothing. A free Squire code is Squire only. A discount code works on any paid tier and returns the server's price.
   */
  async check(code: string, wallet: string, tier?: string, quantity = 1): Promise<CheckResult> {
    const key = normalise(code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    const row = await this.store.get(key);
    if (row && row.kind !== "free_squire") {
      const q = this.discountQuote(row, wallet, this.now(), tier ?? "squire", quantity);
      return { valid: true, ...q, ...(row.expiresAt !== undefined ? { expiresAt: row.expiresAt } : {}) };
    }
    assertSquireTier(tier);
    assertRedeemable(row, wallet, this.now());
    await this.assertWalletFree(wallet, row.code, this.now());
    return { code: row.code, valid: true, kind: "free_squire", tier: "squire", accountSize: TIERS.squire.accountSize, priceUsd: 0, ...(row.expiresAt !== undefined ? { expiresAt: row.expiresAt } : {}) };
  }

  /**
   * Direct redeem, no signature: only when knights are not configured (dev, stub). With knights every free claim goes through
   * prepareMint / confirmMint so the account never opens without its knight.
   */
  async redeem(code: string, wallet: string, knight?: string, tier?: string): Promise<{ state: ChallengeView; replayed: boolean }> {
    if (this.mint.knights) throw new ClaimError(409, "mint_required", "Claim from the checkout: your wallet signs the knight mint (you pay only the network fee).");
    return this.redeemDirect(code, wallet, knight, tier);
  }

  /**
   * Step 1 of a free claim with knights on: validate, check the account can open, build the knight mint the USER pays for
   * (fee and rent), and hold one use of the code for this wallet. Without knights it opens the account directly ("opened").
   * The asset address comes from the claim id, which comes from (code, wallet): one code and one wallet can only ever mint one knight.
   */
  async prepareMint(code: string, wallet: string, knight?: string, tier?: string): Promise<PrepareClaimResult> {
    assertSquireTier(tier);
    const knights = this.mint.knights;
    if (!knights) return { status: "opened", ...(await this.redeemDirect(code, wallet, knight, tier)) };
    const key = normalise(code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    return this.withWallet(wallet, () => this.store.withCode(key, async (row) => {
      const now = this.now();
      if (row && row.kind === "free_squire") await this.assertWalletFree(wallet, row.code, now);
      if (row && row.kind === "free_squire" && !row.redemptions.some((r) => r.wallet === wallet && isUsed(r))) {
        const id = challengeIdForClaim(row.code, wallet);
        const asset = knights.assetAddress(id);
        // Signed and landed before, but confirm never ran (tab closed): go straight to confirm.
        if (await knights.get(asset)) return { status: "minted" as const, challengeId: id, asset };
      }
      assertRedeemable(row, wallet, now);
      await this.assertSquireLeft(row.redemptions.some((r) => r.wallet === wallet && isLiveReservation(r, now)));
      const claimed = await this.resolveClaimKnight(wallet, knight);
      await this.challenges.assertCanCreate({ tier: "squire", wallet, knight: claimed });
      const id = challengeIdForClaim(row.code, wallet);
      const name = ("Knight " + claimed.slice(0, 24)).slice(0, 32);
      let tx: Awaited<ReturnType<typeof knights.buildUserMint>>;
      try {
        // Unsigned: the wallet signs first, the server co-signs in submitMint (docs/prd/claim-user-signs-first.md).
        tx = await knights.buildUserMint({
          owner: wallet,
          payer: wallet,
          name,
          orderId: id,
          frozen: true,
          attrs: { tier: "squire", level: 1, status: "active", challengeId: id, wins: 0, revives: 0 },
        });
      } catch (e) {
        if (e instanceof UserMintError) throw userMintClaimError(e);
        throw e;
      }
      const expiresAt = now + (this.mint.mintTtlMs ?? CLAIM_MINT_TTL_MS);
      row.redemptions = row.redemptions.filter((r) => !(r.status === "reserved" && (r.wallet === wallet || (r.expiresAt ?? 0) <= now)));
      row.redemptions.push({ id: "rdm_" + id, wallet, challengeId: id, createdAt: now, status: "reserved", orderId: id, expiresAt });
      await this.store.save(row);
      return { status: "sign" as const, challengeId: id, asset: tx.asset, transaction: tx.transaction, ticket: tx.ticket, blockhash: tx.blockhash, lastValidBlockHeight: tx.lastValidBlockHeight, expiresAt, cluster: this.mint.cluster ?? "devnet" };
    }));
  }

  /**
   * Step 2: the user's transaction landed. Opens the Squire once this claim's knight exists onchain, is genuine and is owned by
   * the wallet, links it, and turns the hold into a use. Idempotent. The knight is the proof the user paid, so a hold that
   * lapsed (or a code revoked or used up meanwhile) does not stop it opening.
   */
  async confirmMint(code: string, wallet: string): Promise<{ state: ChallengeView; replayed: boolean; asset: string }> {
    const knights = this.mint.knights;
    if (!knights) throw new ClaimError(400, "mint_not_needed", "Knights are not minted here: redeem the code directly");
    const key = normalise(code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    return this.withWallet(wallet, () => this.store.withCode(key, async (row) => {
      if (!row) throw new ClaimError(404, "code_not_found", "That code is not valid", "invalid");
      if (row.kind !== "free_squire") throw new ClaimError(400, "code_not_free", "This is a discount code. Enter it at checkout.");
      const id = challengeIdForClaim(row.code, wallet);
      const asset = knights.assetAddress(id);
      const used = row.redemptions.find((r) => r.wallet === wallet && isUsed(r));
      if (used) return { state: await this.challenges.getState(used.challengeId, { refresh: false }), replayed: true, asset };
      await this.assertWalletFree(wallet, row.code, this.now());
      return this.openFromKnight(row, wallet, id, asset);
    }));
  }

  /**
   * Step 2 (user signs first): the wallet signed the unsigned mint from prepareMint. The server checks the canonical mint
   * matches the ticket (a priority fee, a Lighthouse assertion, or a new blockhash is allowed), adds the asset and
   * authority signatures, sends that transaction, then opens the account like confirmMint. Idempotent under the per-code
   * lock: a used claim replays, a knight that already landed is not sent again. docs/prd/claim-lighthouse-fix.md.
   */
  async submitMint(code: string, wallet: string, transaction: string, ticket: string): Promise<{ state: ChallengeView; replayed: boolean; asset: string; signature?: string }> {
    const knights = this.mint.knights;
    if (!knights) throw new ClaimError(400, "mint_not_needed", "Knights are not minted here: redeem the code directly");
    const key = normalise(code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    return this.withWallet(wallet, () => this.store.withCode(key, async (row) => {
      if (!row) throw new ClaimError(404, "code_not_found", "That code is not valid", "invalid");
      if (row.kind !== "free_squire") throw new ClaimError(400, "code_not_free", "This is a discount code. Enter it at checkout.");
      const id = challengeIdForClaim(row.code, wallet);
      const asset = knights.assetAddress(id);
      const used = row.redemptions.find((r) => r.wallet === wallet && isUsed(r));
      if (used) return { state: await this.challenges.getState(used.challengeId, { refresh: false }), replayed: true, asset };
      await this.assertWalletFree(wallet, row.code, this.now());
      let signature: string | undefined;
      if (!(await knights.get(asset))) {
        const now = this.now();
        if (!row.redemptions.some((r) => r.wallet === wallet && isLiveReservation(r, now))) {
          throw new ClaimError(409, "hold_expired", "Your claim hold ran out. Press Claim again.");
        }
        try {
          const minted = await knights.submitUserMint({ transaction, orderId: id, payer: wallet, ticket });
          signature = minted.signature;
          if (minted.changes) console.info("[claim-submit] accepted payer=" + shortClaimKey(wallet) + " " + minted.changes);
        } catch (e) {
          if (e instanceof UserMintError) {
            console.error("[claim-submit] " + e.code + " payer=" + shortClaimKey(wallet) + (e.detail.diff ? " " + e.detail.diff : ""));
            throw userMintClaimError(e);
          }
          throw e;
        }
      }
      const out = await this.openFromKnight(row, wallet, id, asset);
      return signature ? { ...out, signature } : out;
    }));
  }

  /** The claim's knight is onchain: open the Squire, link the knight, turn the hold into a use. Runs under the code lock. */
  private async openFromKnight(row: ClaimCode, wallet: string, id: string, asset: string): Promise<{ state: ChallengeView; replayed: boolean; asset: string }> {
    const knights = this.mint.knights!;
    const info = await knights.get(asset);
    if (!info) throw new ClaimError(409, "mint_not_found", "Your knight is not on chain yet. Keep this page open.");
    if (!info.genuine || info.owner !== wallet) throw new ClaimError(409, "mint_mismatch", "That knight does not belong to this wallet");
    const name = info.name.replace(/^Knight /, "").trim() || "Squire";
    await this.challenges.create({ tier: "squire", stage: "evaluation", wallet, knight: name }, { id, claimCode: row.code });
    await this.challenges.ensureKnightLinked(id, asset);
    const now = this.now();
    const mine = row.redemptions.find((r) => r.wallet === wallet);
    if (mine) {
      mine.status = "used";
      mine.challengeId = id;
      mine.orderId = id;
      delete mine.expiresAt;
    } else {
      row.redemptions.push({ id: "rdm_" + id, wallet, challengeId: id, createdAt: now, status: "used", orderId: id });
    }
    row.uses = row.redemptions.filter(isUsed).length;
    await this.saveClaim(row);
    return { state: await this.challenges.getState(id, { refresh: false }), replayed: false, asset };
  }

  private async redeemDirect(code: string, wallet: string, knight?: string, tier?: string): Promise<{ state: ChallengeView; replayed: boolean }> {
    assertSquireTier(tier);
    const key = normalise(code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    return this.withWallet(wallet, () => this.store.withCode(key, async (row) => {
      const now = this.now();
      assertRedeemable(row, wallet, now);
      await this.assertWalletFree(wallet, row.code, now);
      await this.assertSquireLeft();
      const id = challengeIdForClaim(row.code, wallet);
      const state = await this.challenges.create(
        { tier: "squire", stage: "evaluation", wallet, knight: await this.resolveClaimKnight(wallet, knight) },
        { id, claimCode: row.code },
      );
      row.uses += 1;
      row.redemptions.push({ id: `rdm_${id}`, wallet, challengeId: state.id, createdAt: now });
      await this.saveClaim(row);
      return { state, replayed: false };
    }));
  }

  /** Save a completed free claim. The unique index on the wallet is the backstop for the app check: a violation is the same error. */
  private async saveClaim(row: ClaimCode): Promise<void> {
    try {
      await this.store.save(row);
    } catch (e) {
      if (isFreeWalletViolation(e)) throw new ClaimError(409, WALLET_ALREADY_CLAIMED, WALLET_ALREADY_CLAIMED_MESSAGE);
      throw e;
    }
  }

  /** The discount this code gives on this order, or the reason it cannot be used. Pure: no writes. */
  private discountQuote(row: ClaimCode, wallet: string, now: number, tier: string, quantity: number): DiscountQuote {
    if (tier === "demo" || !(tier in CHALLENGE_FEES_USD)) throw new ClaimError(400, "unknown_tier", "Codes apply to paid challenges");
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new ClaimError(400, "bad_quantity", "Buy between 1 and 10 accounts at a time");
    assertDiscountUsable(row, wallet, now);
    const fee = CHALLENGE_FEES_USD[tier as keyof typeof CHALLENGE_FEES_USD];
    const list = Math.round(fee * quantity * 100) / 100;
    const name = TIERS[tier as keyof typeof TIERS]?.name ?? tier;
    const { discountUsd, totalUsd } = priceWithDiscount(row, list, name + " order total");
    return { code: row.code, kind: row.kind as "usd_off" | "pct_off", value: row.value!, tier, quantity, listUsd: list, discountUsd, totalUsd };
  }

  /**
   * Hold one use of a discount code for a checkout order, under the per-code lock. Everything is checked again here
   * (revoked, expired, this wallet, max uses including other live reservations, the price). The wallet's own older
   * reservations are dropped (the caller expires those orders first). Returns the price to charge.
   */
  async reserveDiscount(i: { code: string; wallet: string; orderId: string; tier: string; quantity: number; expiresAt: number }): Promise<DiscountQuote> {
    const key = normalise(i.code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    return this.store.withCode(key, async (row) => {
      const now = this.now();
      if (!row) throw new ClaimError(404, "code_not_found", "That code is not valid", "invalid");
      if (row.kind === "free_squire") throw new ClaimError(400, "code_is_free_squire", "This code gives a free Squire. Use Claim free Squire instead of paying.");
      const q = this.discountQuote(row, i.wallet, now, i.tier, i.quantity);
      row.redemptions = row.redemptions.filter((r) => !(r.status === "reserved" && (r.wallet === i.wallet || (r.expiresAt ?? 0) <= now)));
      row.redemptions.push({ id: `rsv_${i.orderId}`, wallet: i.wallet, challengeId: "", createdAt: now, status: "reserved", orderId: i.orderId, expiresAt: i.expiresAt });
      await this.store.save(row);
      return q;
    });
  }

  /** Payment confirmed: the reservation becomes a use. Idempotent. A reservation that already lapsed is recorded anyway. */
  async consumeDiscount(code: string, orderId: string, wallet: string): Promise<void> {
    await this.store.withCode(normalise(code), async (row) => {
      if (!row) return;
      const now = this.now();
      const mine = row.redemptions.find((r) => r.orderId === orderId);
      if (mine) {
        if (isUsed(mine)) return;
        mine.status = "used";
        delete mine.expiresAt;
      } else {
        if (row.redemptions.some((r) => r.wallet === wallet && isUsed(r))) return; // one use per wallet, ever
        row.redemptions = row.redemptions.filter((r) => !(r.status === "reserved" && r.wallet === wallet));
        row.redemptions.push({ id: `rdm_${orderId}`, wallet, challengeId: "", createdAt: now, status: "used", orderId });
      }
      row.uses = row.redemptions.filter(isUsed).length;
      await this.store.save(row);
    });
  }

  /** The order expired, was replaced, or was refunded: give the use back. Idempotent. */
  async releaseDiscount(code: string, orderId: string): Promise<void> {
    await this.store.withCode(normalise(code), async (row) => {
      if (!row) return;
      const before = row.redemptions.length;
      row.redemptions = row.redemptions.filter((r) => r.orderId !== orderId);
      if (row.redemptions.length === before) return;
      row.uses = row.redemptions.filter(isUsed).length;
      await this.store.save(row);
    });
  }

  counts(now = this.now()): Promise<{ issued: number; unused: number; claimed: number; expired: number; revoked: number }> {
    return this.store.list().then((rows) => {
      const counts = { issued: rows.length, unused: 0, claimed: 0, expired: 0, revoked: 0 };
      for (const r of rows) counts[claimCodeStatus(r, now)] += 1;
      return counts;
    });
  }
}

/** Postgres 23505 on the free-claim wallet index (pg-mem words it differently, so the message is checked too). */
function isFreeWalletViolation(e: unknown): boolean {
  const x = e as { code?: string; constraint?: string; message?: string } | undefined;
  return Boolean(x && (x.constraint === "claim_redemptions_free_claim_wallet" || /claim_redemptions_free_claim_wallet/.test(x.message ?? "")));
}

/** Claim codes open Squire evaluations only. An omitted tier means Squire (the /claim page sends none). */
function assertSquireTier(tier: string | undefined): void {
  if (tier !== undefined && tier !== "squire") throw new ClaimError(400, "code_squire_only", "Codes only work for the Squire challenge");
}

/** The redeem gates, shared by redeem and the validate-only check. Fails closed on revoked and expired codes. */
function assertRedeemable(row: ClaimCode | undefined, wallet: string, now: number): asserts row is ClaimCode {
  if (row && row.kind !== "free_squire") throw new ClaimError(400, "code_not_free", "This is a discount code. Enter it at checkout.");
  if (!row) throw new ClaimError(404, "code_not_found", "That code is not valid", "invalid");
  if (row.revokedAt) throw new ClaimError(410, "code_revoked", "This code has been revoked", "revoked");
  if (row.redemptions.some((r) => r.wallet === wallet && isUsed(r))) throw new ClaimError(409, "code_already_redeemed", "This wallet already redeemed that code", "already_used_by_wallet");
  if (row.expiresAt !== undefined && row.expiresAt <= now) throw new ClaimError(410, "code_expired", "This code has expired", "expired");
  // Used plus other wallets' live claim holds (a prepared, unsigned knight mint). This wallet's own hold does not count.
  const taken = row.redemptions.filter((r) => r.wallet !== wallet && (isUsed(r) || isLiveReservation(r, now))).length;
  if (row.uses >= row.maxUses || taken >= row.maxUses) throw new ClaimError(409, "code_exhausted", "This code has already been used", exhaustedReason(row));
}

export interface DiscountQuote {
  code: string;
  kind: "usd_off" | "pct_off";
  value: number;
  tier: string;
  quantity: number;
  /** Tier fee x quantity, before the code. */
  listUsd: number;
  discountUsd: number;
  /** What is paid. Always at least $0.01. */
  totalUsd: number;
}

export type CheckResult =
  | { code: string; valid: true; kind: "free_squire"; tier: "squire"; accountSize: number; priceUsd: 0; expiresAt?: number }
  | ({ valid: true; expiresAt?: number } & DiscountQuote);

/** Revoked, expired, this wallet already used it, or every use taken (used plus other wallets' live reservations). Fails closed. */
function assertDiscountUsable(row: ClaimCode, wallet: string, now: number): void {
  if (row.revokedAt) throw new ClaimError(410, "code_revoked", "This code has been revoked", "revoked");
  if (row.redemptions.some((r) => r.wallet === wallet && isUsed(r))) throw new ClaimError(409, "code_already_redeemed", "This wallet already used that code", "already_used_by_wallet");
  if (row.expiresAt !== undefined && row.expiresAt <= now) throw new ClaimError(410, "code_expired", "This code has expired", "expired");
  const taken = row.redemptions.filter((r) => r.wallet !== wallet && (isUsed(r) || isLiveReservation(r, now))).length;
  if (taken >= row.maxUses) throw new ClaimError(409, "code_exhausted", "This code has already been used", exhaustedReason(row));
}

/** The discount in whole cents. A discount at or above the total (or a total under one cent) is not allowed: no $0 order. */
export function priceWithDiscount(row: Pick<ClaimCode, "kind" | "value">, listUsd: number, what: string): { discountUsd: number; totalUsd: number } {
  const listCents = Math.round(listUsd * 100);
  const off = row.kind === "usd_off" ? Math.round((row.value ?? 0) * 100) : row.kind === "pct_off" ? Math.round((listCents * (row.value ?? 0)) / 100) : 0;
  if (off <= 0 || listCents - off < 1) {
    const label = row.kind === "pct_off" ? row.value + "%" : "$" + (off / 100).toFixed(2);
    throw new ClaimError(400, "discount_exceeds_price", "This code takes " + label + " off, which is not less than the " + what + " of $" + listUsd.toFixed(2) + ".");
  }
  return { discountUsd: off / 100, totalUsd: (listCents - off) / 100 };
}

/** Why a code cannot be used, for the checkout notice (docs/prd/used-code-notice.md). */
export type CodeReason = "used" | "exhausted" | "already_used_by_wallet" | "expired" | "revoked" | "invalid";

export class ClaimError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    /** Set on code failures the checkout explains (used, exhausted, already_used_by_wallet, expired, revoked, invalid). */
    readonly reason?: CodeReason,
    readonly detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

const USER_MINT_STATUS: Record<UserMintError["code"], number> = {
  insufficient_sol: 409,
  simulation_failed: 409,
  message_mismatch: 400,
  wrong_payer: 400,
  bad_signers: 400,
  bad_signature: 400,
  blockhash_expired: 409,
  send_failed: 502,
  not_confirmed: 503,
};

/** A chain-side refusal of a buyer-paid mint as the ClaimError the routes answer with. The log line keeps `diff`; the HTTP body does not. */
export function userMintClaimError(e: UserMintError): ClaimError {
  const { diff: _diff, ...rest } = e.detail;
  return new ClaimError(USER_MINT_STATUS[e.code] ?? 502, e.code, e.message, undefined, Object.keys(rest).length ? rest : undefined);
}

/** First 4 and last 4. Claim submit logs never carry a full wallet address. */
function shortClaimKey(value: string): string {
  return value.length <= 10 ? value : value.slice(0, 4) + ".." + value.slice(-4);
}

/** A ClaimError as the ServiceError the routes throw, keeping its reason for the response body. */
export function claimServiceError(e: ClaimError): ServiceError {
  return new ServiceError(e.status, e.code, e.message, e.reason ? { reason: e.reason } : e.detail);
}

/** Single-use code already used: "used". Multi-use code out of uses: "exhausted". */
const exhaustedReason = (row: ClaimCode): CodeReason => (row.maxUses <= 1 ? "used" : "exhausted");

export function normaliseClaimCode(code: string): string {
  return normalise(code);
}

function normalise(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

type Row = Record<string, unknown>;

/** Postgres / pg-mem. The per-code promise chain plus a unique (code, wallet) index. */
export class PgClaimStore implements ClaimStore {
  private chains = new Map<string, Promise<unknown>>();
  constructor(private readonly db: Db) {}

  async insert(rows: ClaimCode[]) {
    await this.db.tx(async (q) => {
      for (const r of rows) {
        await q.query(
          `INSERT INTO claim_codes (code, label, note, max_uses, uses, expires_at, revoked_at, created_at, created_by, kind, value)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [r.code, r.label ?? null, r.note ?? null, r.maxUses, r.uses, r.expiresAt ?? null, r.revokedAt ?? null, r.createdAt, r.createdBy, r.kind, r.value ?? null],
        );
      }
    });
  }

  async list() {
    const rows = (await this.db.query<Row>("SELECT * FROM claim_codes ORDER BY created_at DESC, code")).rows;
    const redemptions = (await this.db.query<Row>("SELECT * FROM claim_redemptions ORDER BY created_at")).rows;
    return rows.map((r) => this.hydrate(r, redemptions.filter((d) => d.code === r.code)));
  }

  async get(code: string) {
    const row = (await this.db.query<Row>("SELECT * FROM claim_codes WHERE code = $1", [code])).rows[0];
    if (!row) return undefined;
    const redemptions = (await this.db.query<Row>("SELECT * FROM claim_redemptions WHERE code = $1 ORDER BY created_at", [code])).rows;
    return this.hydrate(row, redemptions);
  }

  async freeSquireUsage(now: number) {
    const rows = (
      await this.db.query<{ status: string; n: string | number }>(
        `SELECT r.status AS status, count(*) AS n FROM claim_redemptions r JOIN claim_codes c ON c.code = r.code
         WHERE c.kind = 'free_squire' AND (r.status = 'used' OR (r.status = 'reserved' AND r.expires_at > $1)) GROUP BY r.status`,
        [now],
      )
    ).rows;
    const n = (s: string) => Number(rows.find((r) => r.status === s)?.n ?? 0);
    return { used: n("used"), held: n("reserved") };
  }

  async freeCodesForWallet(wallet: string) {
    const codes = (await this.db.query<Row>("SELECT DISTINCT code FROM claim_redemptions WHERE wallet = $1", [wallet])).rows.map((r) => String(r.code));
    const rows = await Promise.all(codes.map((c) => this.get(c)));
    return rows.filter((r): r is ClaimCode => Boolean(r) && r!.kind === "free_squire");
  }

  async save(row: ClaimCode) {
    await this.db.tx(async (q) => {
      await q.query(
        `UPDATE claim_codes SET label = $2, note = $3, max_uses = $4, uses = $5, expires_at = $6, revoked_at = $7 WHERE code = $1`,
        [row.code, row.label ?? null, row.note ?? null, row.maxUses, row.uses, row.expiresAt ?? null, row.revokedAt ?? null],
      );
      // The row is the whole truth for this code: drop redemptions it no longer has (a released reservation), then upsert.
      const keep = new Set(row.redemptions.map((r) => r.id));
      const existing = (await q.query<Row>("SELECT id, status, free_claim_wallet FROM claim_redemptions WHERE code = $1", [row.code])).rows;
      for (const x of existing) if (!keep.has(String(x.id))) await q.query("DELETE FROM claim_redemptions WHERE id = $1", [String(x.id)]);
      const before = new Map(existing.map((x) => [String(x.id), x]));
      for (const r of row.redemptions) {
        await q.query(
          `INSERT INTO claim_redemptions (id, code, wallet, challenge_id, created_at, status, order_id, expires_at, free_claim_wallet) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           ON CONFLICT (id) DO UPDATE SET status = $6, order_id = $7, expires_at = $8, free_claim_wallet = $9`,
          [r.id, row.code, r.wallet, r.challengeId, r.createdAt, r.status ?? "used", r.orderId ?? null, r.expiresAt ?? null, this.freeClaimWallet(row, r, before.get(r.id))],
        );
      }
    });
  }

  /**
   * The wallet to index for one-free-claim-per-wallet: set when a free-Squire redemption becomes used. A row that was already
   * used keeps what migration 030 gave it (NULL for a legacy duplicate), so saving an old code never trips the unique index.
   */
  private freeClaimWallet(row: ClaimCode, r: ClaimRedemption, was: Row | undefined): string | null {
    if (was && was.status === "used") return was.free_claim_wallet ? String(was.free_claim_wallet) : null;
    return row.kind === "free_squire" && (r.status ?? "used") === "used" ? r.wallet : null;
  }

  withCode<T>(code: string, fn: (row: ClaimCode | undefined) => Promise<T>): Promise<T> {
    const prev = this.chains.get(code) ?? Promise.resolve();
    const run = prev.then(async () => fn(await this.get(code)));
    this.chains.set(code, run.then(() => undefined, () => undefined));
    return run;
  }

  private hydrate(row: Row, redemptions: Row[]): ClaimCode {
    const num = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
    return {
      code: String(row.code),
      kind: (row.kind ? String(row.kind) : "free_squire") as ClaimKind,
      ...(num(row.value) !== undefined ? { value: num(row.value) } : {}),
      ...(row.label ? { label: String(row.label) } : {}),
      ...(row.note ? { note: String(row.note) } : {}),
      maxUses: Number(row.max_uses),
      uses: Number(row.uses),
      ...(num(row.expires_at) !== undefined ? { expiresAt: num(row.expires_at) } : {}),
      ...(num(row.revoked_at) !== undefined ? { revokedAt: num(row.revoked_at) } : {}),
      createdAt: Number(row.created_at),
      createdBy: String(row.created_by),
      redemptions: redemptions.map((r) => ({
        id: String(r.id),
        wallet: String(r.wallet),
        challengeId: String(r.challenge_id),
        createdAt: Number(r.created_at),
        status: (r.status === "reserved" ? "reserved" : "used") as "used" | "reserved",
        ...(r.order_id ? { orderId: String(r.order_id) } : {}),
        ...(num(r.expires_at) !== undefined ? { expiresAt: num(r.expires_at) } : {}),
      })),
    };
  }
}

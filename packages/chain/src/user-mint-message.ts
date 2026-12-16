import { base58 } from "@metaplex-foundation/umi/serializers";
import { COMPUTE_BUDGET_PROGRAM_ID, type Transaction, type TransactionMessage } from "@metaplex-foundation/umi";

/**
 * The prepared knight mint, with wallet edits that do not change it removed.
 * docs/prd/claim-mismatch-fix.md and docs/prd/claim-lighthouse-fix.md. The ticket is an HMAC of these bytes.
 * Blockhash, message version, ComputeBudget instructions, and Lighthouse assertions are not part of it.
 */
export interface UserMintView {
  ok: true;
  canonical: Uint8Array;
  /** Empty when the submitted transaction is a plain legacy mint. Safe to log. */
  changes: string;
  /** Shape of the transaction. Truncated program ids only. Safe to log. */
  summary: string;
}

export interface UserMintReject {
  ok: false;
  summary: string;
}

const BUDGET = String(COMPUTE_BUDGET_PROGRAM_ID);

/**
 * Phantom's Lighthouse program. The deployed program is immutable (upgrade authority removed), so this
 * discriminator table cannot change underneath us. docs/prd/claim-lighthouse-fix.md.
 */
export const LIGHTHOUSE_PROGRAM_ID = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";
const LIGHTHOUSE = LIGHTHOUSE_PROGRAM_ID;

/** First 4 and last 4 characters. Long enough to tell programs apart, short enough that a key is not the key. */
export function shortKey(value: string): string {
  return value.length <= 10 ? value : value.slice(0, 4) + ".." + value.slice(-4);
}

function pkBytes(value: string): Uint8Array {
  return base58.serialize(value);
}

interface Role {
  pubkey: string;
  isSigner: boolean;
  isWritable: boolean;
}

function rolesOf(message: TransactionMessage): Role[] {
  const n = message.accounts.length;
  const nSig = message.header.numRequiredSignatures;
  const writableSigners = nSig - message.header.numReadonlySignedAccounts;
  const firstReadonlyUnsigned = n - message.header.numReadonlyUnsignedAccounts;
  return message.accounts.map((pubkey, i) => ({
    pubkey: String(pubkey),
    isSigner: i < nSig,
    isWritable: i < nSig ? i < writableSigners : i < firstReadonlyUnsigned,
  }));
}

/**
 * SetComputeUnitLimit / price, RequestHeapFrame, SetLoadedAccountsDataSizeLimit.
 * No accounts: a budget instruction that names accounts is not stripped (it could smuggle a writable account).
 * Op 0 (deprecated RequestUnits) is not stripped.
 */
export function isHarmlessBudgetInstruction(program: string, data: Uint8Array, accountCount: number): boolean {
  if (program !== BUDGET || accountCount !== 0 || data.length === 0) return false;
  const op = data[0];
  if (op === 3) return data.length === 9;
  if (op === 1 || op === 2 || op === 4) return data.length === 5;
  return false;
}

/**
 * Lighthouse assertions (Borsh discriminants 2 through 17) only read accounts and abort when the check fails.
 * 0 MemoryWrite and 1 MemoryClose are not assertions: MemoryWrite's payer is a writable signer and the program
 * moves rent from that signer into a memory account through the System program. The mint authority is one of
 * the three signers we co-sign, so accepting MemoryWrite would let a claim spend the authority's SOL.
 * MemoryClose moves the memory account's lamports to a signer. Empty data and any other discriminant stay in
 * the mint and fail the ticket. AssertMerkleTreeAccount (16) does CPI, but only to verify a leaf, and every
 * account in that CPI is readonly and not a signer, so it cannot move lamports either.
 */
export function isHarmlessLighthouseInstruction(program: string, data: Uint8Array): boolean {
  if (program !== LIGHTHOUSE || data.length === 0) return false;
  const op = data[0]!;
  return op >= 2 && op <= 17;
}

function flags(role: Role): number {
  return (role.isSigner ? 1 : 0) | (role.isWritable ? 2 : 0);
}

function cmpPk(a: string, b: string): number {
  const x = pkBytes(a);
  const y = pkBytes(b);
  for (let i = 0; i < x.length && i < y.length; i++) {
    if (x[i] !== y[i]) return x[i]! - y[i]!;
  }
  return x.length - y.length;
}

/**
 * Canonical mint, or a log-safe reason the transaction cannot be one.
 * Lookup tables are rejected: the signature does not commit to the addresses they load.
 */
export function readUserMint(tx: Transaction): UserMintView | UserMintReject {
  const message = tx.message;
  const version = message.version === "legacy" ? "legacy" : message.version === 0 ? "v0" : "v1";
  const alts = message.addressLookupTables?.length ?? 0;
  const roles = rolesOf(message);
  const signers = message.header.numRequiredSignatures;
  if (alts > 0) return { ok: false, summary: `version=${version} signers=${signers} alts=${alts} note=address-lookup` };
  if (roles.length === 0) return { ok: false, summary: `version=${version} note=empty` };

  let budget = 0;
  let badBudget = 0;
  let lighthouse = 0;
  let badLighthouse = 0;
  const kept: { program: string; data: Uint8Array; keys: Role[] }[] = [];
  /** Pubkeys that appear only because a stripped Lighthouse assertion mentioned them. */
  const lighthouseOnly = new Set<string>();
  for (const ix of message.instructions) {
    if (ix.programIndex >= roles.length || ix.accountIndexes.some((i) => i >= roles.length)) {
      return { ok: false, summary: `version=${version} signers=${signers} note=lookup-index` };
    }
    const program = roles[ix.programIndex]!.pubkey;
    const keys = ix.accountIndexes.map((i) => roles[i]!);
    if (isHarmlessBudgetInstruction(program, ix.data, ix.accountIndexes.length)) {
      budget++;
      continue;
    }
    if (program === BUDGET) badBudget++;
    if (isHarmlessLighthouseInstruction(program, ix.data)) {
      lighthouse++;
      lighthouseOnly.add(program);
      for (const k of keys) lighthouseOnly.add(k.pubkey);
      continue;
    }
    if (program === LIGHTHOUSE) badLighthouse++;
    kept.push({ program, data: ix.data, keys });
  }

  const used = new Set<string>();
  for (const ix of kept) {
    used.add(ix.program);
    for (const k of ix.keys) used.add(k.pubkey);
  }
  // Drop the budget program, the Lighthouse program, and accounts that only an assertion named.
  // An account the mint itself uses stays, with the writable/signer flags from this message.
  const accounts = roles.filter((r) => {
    if (used.has(r.pubkey)) return true;
    if (r.pubkey === BUDGET) return false;
    if (lighthouseOnly.has(r.pubkey)) return false;
    return true;
  });
  const sawLighthouse = lighthouse > 0 || badLighthouse > 0;
  const summary = [
    `version=${version}`,
    `signers=${signers}`,
    `budget=${budget}`,
    badBudget ? `badBudget=${badBudget}` : "",
    `lighthouse=${lighthouse}`,
    badLighthouse ? `badLighthouse=${badLighthouse}` : "",
    sawLighthouse ? shortKey(LIGHTHOUSE) : "",
    `alts=0`,
    `ixs=${kept.length}`,
    `programs=${kept.map((ix) => shortKey(ix.program)).join(",") || "-"}`,
  ]
    .filter(Boolean)
    .join(" ");
  // A required signer has to be one the mint already requires. An assertion cannot introduce another,
  // and it cannot be the only reason the payer, the asset, or the authority signs.
  for (let i = 0; i < signers; i++) {
    if (!used.has(roles[i]!.pubkey)) return { ok: false, summary: summary + " note=extra-signer" };
  }

  const out: number[] = [2];
  for (const b of pkBytes(roles[0]!.pubkey)) out.push(b);
  out.push(kept.length);
  for (const ix of kept) {
    for (const b of pkBytes(ix.program)) out.push(b);
    out.push(ix.data.length & 0xff, (ix.data.length >> 8) & 0xff);
    for (const b of ix.data) out.push(b);
    out.push(ix.keys.length);
    for (const k of ix.keys) {
      for (const b of pkBytes(k.pubkey)) out.push(b);
      out.push(flags(k));
    }
  }
  const sorted = [...accounts].sort((a, b) => cmpPk(a.pubkey, b.pubkey));
  out.push(sorted.length);
  for (const k of sorted) {
    for (const b of pkBytes(k.pubkey)) out.push(b);
    out.push(flags(k));
  }

  const changes = [
    version !== "legacy" ? `version=${version}` : "",
    budget ? `budget=${budget}` : "",
    lighthouse ? `lighthouse=${lighthouse} ${shortKey(LIGHTHOUSE)}` : "",
  ]
    .filter(Boolean)
    .join(" ");
  return { ok: true, canonical: Uint8Array.from(out), changes, summary };
}

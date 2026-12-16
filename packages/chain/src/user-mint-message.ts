import { base58 } from "@metaplex-foundation/umi/serializers";
import { COMPUTE_BUDGET_PROGRAM_ID, type Transaction, type TransactionMessage } from "@metaplex-foundation/umi";

/**
 * The prepared knight mint, with wallet edits that do not change it removed.
 * docs/prd/claim-mismatch-fix.md. The ticket is an HMAC of these bytes.
 * Blockhash, message version, and ComputeBudget instructions are not part of it.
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
  const kept: { program: string; data: Uint8Array; keys: Role[] }[] = [];
  for (const ix of message.instructions) {
    if (ix.programIndex >= roles.length || ix.accountIndexes.some((i) => i >= roles.length)) {
      return { ok: false, summary: `version=${version} signers=${signers} note=lookup-index` };
    }
    const program = roles[ix.programIndex]!.pubkey;
    if (isHarmlessBudgetInstruction(program, ix.data, ix.accountIndexes.length)) {
      budget++;
      continue;
    }
    if (program === BUDGET) badBudget++;
    kept.push({
      program,
      data: ix.data,
      keys: ix.accountIndexes.map((i) => roles[i]!),
    });
  }

  const used = new Set<string>();
  for (const ix of kept) {
    used.add(ix.program);
    for (const k of ix.keys) used.add(k.pubkey);
  }
  const accounts = roles.filter((r) => r.pubkey !== BUDGET || used.has(BUDGET));
  const summary = [
    `version=${version}`,
    `signers=${signers}`,
    `budget=${budget}`,
    badBudget ? `badBudget=${badBudget}` : "",
    `alts=0`,
    `ixs=${kept.length}`,
    `programs=${kept.map((ix) => shortKey(ix.program)).join(",") || "-"}`,
  ]
    .filter(Boolean)
    .join(" ");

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

  const changes = [version !== "legacy" ? `version=${version}` : "", budget ? `budget=${budget}` : ""].filter(Boolean).join(" ");
  return { ok: true, canonical: Uint8Array.from(out), changes, summary };
}

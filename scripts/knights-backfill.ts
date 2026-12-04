/**
 * Mint knights for fulfilled Squire orders that do not have one. Dry-run unless --yes.
 * Dry-run prints `orderId asset` and sends nothing. Never prints the mint secret.
 *
 *   DATABASE_URL=postgres://... KNIGHT_MINT_KEYPAIR_PATH=.keys/knight-mint.json \
 *     pnpm --filter @garuda/api knights:backfill -- --dry-run
 *
 *   ... same env plus KNIGHT_COLLECTION, KNIGHT_MINT_RPC_URL, GARUDA_PUBLIC_URL \
 *     pnpm --filter @garuda/api knights:backfill -- --yes
 */
import {
  HttpRpc,
  MetaplexCoreKnights,
  assertMainnetCluster,
  isKnightTier,
  knightAssetAddress,
  knightBackfillWillMint,
  loadKeypairFile,
} from "@garuda/chain";
import { PgChallengeStore, PgOrderStore, orderChallengeId, runKnightBackfill, type PaymentOrder } from "@garuda/api";
import { openDb } from "@garuda/db";

const env = process.env;
const willMint = knightBackfillWillMint(process.argv.slice(2));
const url = (env.DATABASE_URL ?? "").trim();
if (!url) {
  console.error("Set DATABASE_URL");
  process.exit(1);
}
const keyPath = (env.KNIGHT_MINT_KEYPAIR_PATH ?? "").trim().replace(/^~(?=$|\/)/, env.HOME ?? "~");
if (!keyPath) {
  console.error("Set KNIGHT_MINT_KEYPAIR_PATH");
  process.exit(1);
}

function redact(msg: string): string {
  return msg.replace(/\[[\d,\s]{8,}\]/g, "[redacted]").slice(0, 240);
}

async function mintOne(knights: MetaplexCoreKnights, challenges: PgChallengeStore, orders: PgOrderStore, order: PaymentOrder): Promise<{ asset: string }> {
  const challengeId = order.challengeId ?? orderChallengeId(order.id);
  const ch = await challenges.get(challengeId);
  if (!ch?.wallet) throw new Error(`challenge ${challengeId} is missing`);
  if (!isKnightTier(ch.tier)) throw new Error(`challenge ${challengeId} is not a knight tier`);
  const tier = ch.tier;
  try {
    const res = await knights.mint({
      owner: ch.wallet,
      name: `Knight ${ch.knight}`.slice(0, 32),
      orderId: order.id,
      frozen: true,
      attrs: { tier, level: 1, status: "active", challengeId: ch.id, wins: 0, revives: 0 },
    });
    ch.knightId = res.asset;
    await challenges.save(ch);
    order.knightMint = "minted";
    order.knightId = res.asset;
    order.knightMintError = undefined;
    order.updatedAt = Date.now();
    await orders.save(order);
    return { asset: res.asset };
  } catch (e) {
    order.knightMint = "failed";
    order.knightId = knights.assetAddress(order.id);
    order.knightMintError = redact(e instanceof Error ? e.message : String(e));
    order.updatedAt = Date.now();
    await orders.save(order);
    throw e;
  }
}

const authority = loadKeypairFile(keyPath);
const db = await openDb(url);
const orders = new PgOrderStore(db);
const challenges = new PgChallengeStore(db);
let code = 0;
try {
  const rows = await orders.list({ status: ["fulfilled"] });
  if (!willMint) {
    const result = await runKnightBackfill({ orders: rows, dryRun: true, assetFor: (id) => knightAssetAddress(authority, id) });
    if (result.dryRun) {
      for (const row of result.planned) process.stdout.write(`${row.orderId} ${row.asset}\n`);
      console.error(`dry-run: ${result.planned.length} orders, nothing sent`);
    }
  } else {
    const rpcUrl = (env.KNIGHT_MINT_RPC_URL ?? "").trim() || (env.CHECKOUT_RPC_URL ?? "").trim();
    const collection = (env.KNIGHT_COLLECTION ?? "").trim();
    const baseUrl = (env.GARUDA_PUBLIC_URL ?? "").trim();
    if (!rpcUrl || !collection || !baseUrl) {
      console.error("Set KNIGHT_MINT_RPC_URL (or CHECKOUT_RPC_URL), KNIGHT_COLLECTION and GARUDA_PUBLIC_URL");
      code = 1;
    } else {
      await assertMainnetCluster(new HttpRpc(rpcUrl, undefined, { allowMainnet: true }));
      const knights = new MetaplexCoreKnights({ rpcUrl, authority, baseUrl, collection, allowMainnet: true });
      const result = await runKnightBackfill({
        orders: rows,
        dryRun: false,
        assetFor: (id) => knights.assetAddress(id),
        mint: (order) => mintOne(knights, challenges, orders, order),
      });
      if (!result.dryRun) {
        for (const id of result.minted) process.stdout.write(`${id} ${knights.assetAddress(id)}\n`);
        for (const f of result.failed) console.error(`${f.orderId} ${redact(f.error)}`);
        console.error(`minted ${result.minted.length}, failed ${result.failed.length}`);
        if (result.failed.length) code = 1;
      }
    }
  }
} catch (e) {
  console.error(redact(e instanceof Error ? e.message : String(e)));
  code = 1;
} finally {
  await db.close();
}
process.exit(code);

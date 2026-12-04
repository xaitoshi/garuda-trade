/**
 * Create the Garuda Knights Metaplex Core collection on mainnet. The mint key is the update authority.
 * Dry-run unless --yes. Prints only the collection address (the same address either way). Never prints the secret.
 *
 *   KNIGHT_MINT_KEYPAIR_PATH=.keys/knight-mint.json pnpm --filter @garuda/chain knights:collection
 *   KNIGHT_MINT_KEYPAIR_PATH=.keys/knight-mint.json KNIGHT_MINT_RPC_URL=https://... \
 *     GARUDA_PUBLIC_URL=https://garuda.markets pnpm --filter @garuda/chain knights:collection -- --yes
 */
import {
  HttpRpc,
  MetaplexCoreKnights,
  assertMainnetCluster,
  knightCollectionAddress,
  knightCollectionWillSend,
  loadKeypairFile,
} from "@garuda/chain";

const env = process.env;
const send = knightCollectionWillSend(process.argv.slice(2));
const keyPath = (env.KNIGHT_MINT_KEYPAIR_PATH ?? "").trim().replace(/^~(?=$|\/)/, env.HOME ?? "~");
if (!keyPath) {
  console.error("Set KNIGHT_MINT_KEYPAIR_PATH");
  process.exit(1);
}
const authority = loadKeypairFile(keyPath);
const address = knightCollectionAddress(authority);
if (!send) {
  process.stdout.write(`${address}\n`);
  process.exit(0);
}
const rpcUrl = (env.KNIGHT_MINT_RPC_URL ?? "").trim() || (env.CHECKOUT_RPC_URL ?? "").trim();
if (!rpcUrl) {
  console.error("Set KNIGHT_MINT_RPC_URL or CHECKOUT_RPC_URL");
  process.exit(1);
}
const baseUrl = (env.GARUDA_PUBLIC_URL ?? "").trim();
if (!baseUrl) {
  console.error("Set GARUDA_PUBLIC_URL (written into the collection metadata URI)");
  process.exit(1);
}
await assertMainnetCluster(new HttpRpc(rpcUrl, undefined, { allowMainnet: true }));
const knights = new MetaplexCoreKnights({ rpcUrl, authority, baseUrl, allowMainnet: true });
const created = await knights.ensureFixedCollection();
if (created.collection !== address) {
  console.error("collection address did not match the derived key");
  process.exit(1);
}
process.stdout.write(`${address}\n`);

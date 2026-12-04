/**
 * Write a new mainnet knight-mint keypair (mode 0600). Prints only the public key.
 * Refuses to overwrite. The secret stays in the file.
 *
 *   pnpm --filter @garuda/chain knights:keygen -- .keys/knight-mint.json
 */
import { createMintKeypairFile } from "@garuda/chain";

const path = process.argv.slice(2).find((a) => a !== "--" && !a.startsWith("-"));
if (!path) {
  console.error("usage: knights:keygen <path>");
  process.exit(1);
}
try {
  process.stdout.write(`${createMintKeypairFile(path)}\n`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}

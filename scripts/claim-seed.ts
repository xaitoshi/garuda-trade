export {};

/**
 * Seed one Squire claim code against a running API.
 *   GARUDA_ADMIN_TOKEN=… pnpm tsx scripts/claim-seed.ts
 * Prints the claim path. Does not redeem it and does not print any wallet.
 */
const base = (process.env.GARUDA_API ?? "http://127.0.0.1:3000").replace(/\/$/, "");
const token = process.env.GARUDA_ADMIN_TOKEN?.trim();
if (!token) {
  console.error("Set GARUDA_ADMIN_TOKEN (at least 24 characters).");
  process.exit(1);
}
const res = await fetch(`${base}/admin/claim-codes`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
  body: JSON.stringify({ count: 1, label: "seed", maxUses: 1 }),
});
const text = await res.text();
if (!res.ok) {
  console.error(`Seed failed (${res.status}): ${text}`);
  process.exit(1);
}
const body = JSON.parse(text) as { codes: { code: string; status: string }[] };
const code = body.codes[0]?.code;
if (!code) {
  console.error("The API returned no code.");
  process.exit(1);
}
console.log(`code ${code}`);
console.log(`claim path /claim?code=${code}`);
console.log("Open that path signed in as a fresh user. The account is a $5,000 Squire evaluation.");

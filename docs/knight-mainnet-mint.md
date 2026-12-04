# Mainnet knight mint (Squire checkout)

Squire buyers on the mainnet USDC checkout can receive a Metaplex Core knight. The switch is separate from `GARUDA_CHAIN`, which stays devnet-only and still refuses to start on any other value.

With the switch off, checkout is unchanged: the order gets an off-chain `kn_` id and nothing is minted.

With the switch on, the account is opened first. The mint runs after that. A mint error does not fail the order, does not free the slot, and does not refund. The order stays `fulfilled` with `knightMint` of `pending` or `failed` and the asset address. The mainnet reconcile loop retries those, and syncs knight state the same way the devnet loop does. The asset address is an HMAC of the order id, so a retry cannot mint a second knight.

The knight is minted frozen (non-transferable) to the buyer's wallet. The mint key is the collection update authority and pays the rent.

## Env

| Key | Value |
| --- | --- |
| `KNIGHT_MINT_ENABLED` | `true` (exact). Anything else keeps minting off |
| `KNIGHT_MINT_KEYPAIR_PATH` | Solana CLI keypair file, mode 0600. Never commit it |
| `KNIGHT_COLLECTION` | Collection address printed by the collection CLI |
| `KNIGHT_MINT_RPC_URL` | Mainnet RPC. Falls back to `CHECKOUT_RPC_URL` |
| `GARUDA_PUBLIC_URL` | Public API origin written into the metadata URIs (`/nft/...`) |
| `CHECKOUT_MAINNET` | Must already be `true`, with `GARUDA_PAYMENT_RECEIVER` set |

Leave `GARUDA_CHAIN` unset.

## Go-live

1. Generate the mint key. This prints only the public key:

   ```sh
   pnpm --silent --filter @garuda/chain knights:keygen -- .keys/knight-mint.json
   ```

2. Fund that address with about 0.5 SOL. The mint key pays for the collection and for each knight (about 0.003 SOL each on Core, same shape as the Beta Access mint). 0.5 SOL covers the collection and the 101-cap sale with headroom.

3. Preview the collection address (no transaction):

   ```sh
   KNIGHT_MINT_KEYPAIR_PATH=.keys/knight-mint.json pnpm --silent --filter @garuda/chain knights:collection
   ```

4. Create it once. This spends SOL. Set the printed address as `KNIGHT_COLLECTION`:

   ```sh
   KNIGHT_MINT_KEYPAIR_PATH=.keys/knight-mint.json \
   KNIGHT_MINT_RPC_URL=https://<mainnet-rpc> \
   GARUDA_PUBLIC_URL=https://garuda.markets \
   pnpm --silent --filter @garuda/chain knights:collection -- --yes
   ```

5. Put the key file on the API host at `KNIGHT_MINT_KEYPAIR_PATH` (mode 0600). Set the env vars above. Restart the API. The log line is `[garuda-knights] mainnet mint on, collection <address>`. A bad setting logs `mainnet mint stays OFF` and checkout keeps running. `/nft/collection.json`, `/nft/metadata/<tier>.json` and `/nft/images/knight-N.png` are served from the API.

6. Buy one Squire yourself. The confirm response should show `knightMint: "minted"` and a knight address. The asset is frozen and owned by the buyer. If the mint fails, the account is still open and `knightMint` is `failed`. The reconcile loop retries it.

7. Orders fulfilled before this was turned on have an off-chain `kn_` id. Preview, then mint (stop the API first so a later save cannot drop the new id, then start it again):

   ```sh
   DATABASE_URL=postgres://... KNIGHT_MINT_KEYPAIR_PATH=.keys/knight-mint.json \
     pnpm --silent --filter @garuda/api knights:backfill -- --dry-run
   DATABASE_URL=postgres://... KNIGHT_MINT_KEYPAIR_PATH=.keys/knight-mint.json \
     KNIGHT_COLLECTION=... KNIGHT_MINT_RPC_URL=https://... GARUDA_PUBLIC_URL=https://garuda.markets \
     pnpm --silent --filter @garuda/api knights:backfill -- --yes
   ```

   Dry-run is the default. It prints `orderId asset` and sends nothing.

## Rollback

Set `KNIGHT_MINT_ENABLED=false` (or delete it) and restart. Checkout keeps selling. New orders get an off-chain `kn_` id again. Knights already minted stay minted. Nothing is refunded.

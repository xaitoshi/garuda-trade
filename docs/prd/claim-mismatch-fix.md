# PRD: free-claim submit accepts harmless wallet edits

Version 1.0 · 2026-12-16 · Status: spec, then build on `cursor/claim-mismatch-fix-f093` off `8bfab95`.

Lighthouse assertions are no longer a mismatch. See docs/prd/claim-lighthouse-fix.md. MemoryWrite and MemoryClose still are.

Follows docs/prd/claim-user-signs-first.md. Not a deploy. No env flags, no mainnet sends.

## 1. Cause

`POST /claim/submit` binds the ticket to the exact serialized message (`userMintTicket` over `tx.serializedMessage`). One changed byte is `message_mismatch` (HTTP 400) before the payer, signer, or signature checks. That matches the live replies: 10 of 11 real submits since the 11:16 SGT deploy were 400s whose body size is `message_mismatch`. One wallet failed four times in a row; another failed three times and then succeeded. The failed transactions are not on chain and are not in logs we can read.

What the code does, and what wallets do with `signTransaction` (not `signAndSendTransaction`):

- The web client parses the unsigned legacy transaction and serializes it again after signing. `@solana/web3.js` `Transaction.from` keeps the original message bytes, and `partialSign` on that object signs those same bytes. A wallet that only fills the payer signature does not change the message. That path is the success.
- Phantom, Solflare, Backpack, mobile wallets, in-app browsers, and Wallet Standard `signTransaction` may still edit the message before signing. The usual edit is a ComputeBudget instruction: `SetComputeUnitLimit` and `SetComputeUnitPrice` (priority fee), and sometimes `RequestHeapFrame` or `SetLoadedAccountsDataSizeLimit`. Solflare's auto priority fee and Phantom's priority setting do this on sign, not only on send. Privy's embedded signer and some mobile wallets also refresh the recent blockhash when the approval sheet sits open. A refresh done by recompiling (web3.js sorts accounts inside each role) changes account order as well as the blockhash: this mint's Core program and System program swap places. The signature is over the edited message, so the server sees different bytes and returns `message_mismatch`.
- A signature in a different slot does not change the message. That fails later as `bad_signature`. The live 400s are the message check, so the bytes changed.
- Legacy → v0 with no address lookup table is a re-encode of the same accounts and instructions. v0 with a lookup table is not safe: the signature does not commit to the loaded addresses. Phantom's Lighthouse program (`L2TE…`) is an extra instruction, not a compute-budget op. It stays a mismatch; the log names the program id so we can see it if it shows up.
- Confidence: high that the ticket's byte compare is why those submits died, and that the common edit is a priority-fee ComputeBudget instruction (the risk the previous PRD named, and the pattern of repeated failures with one clean success). Medium that some of the failures are a refreshed blockhash plus the account reorder that comes with recompiling. Lower that the live 400s are Lighthouse or v0: those are less common on `signTransaction`, and a v0 the client cannot parse with `Transaction.from` never reaches submit.

## 2. Design

The ticket stays an HMAC only the server can make. It now binds the canonical mint, not the raw message. Canonical means:

- fee payer (account 0)
- the non-budget instructions, in order: program, data, and each account's pubkey and signer/writable role
- the set of account keys and those roles, order ignored
- not the blockhash, not the message version, not ComputeBudget instructions

A ComputeBudget instruction is removed only when its program is `ComputeBudget111111111111111111111111111111`, it has no accounts, and its data is one of: request heap (op 1, 5 bytes), set compute unit limit (op 2, 5 bytes), set compute unit price (op 3, 9 bytes), set loaded accounts data size (op 4, 5 bytes). Any other instruction to that program stays in the mint and fails the ticket.

On submit, in order: deserialize; reject address lookup tables and account indexes that point past the static keys; recompute the ticket from the canonical mint; require account 0 to be the signed-in wallet and a writable signer; require the required signers to be exactly payer, this claim's asset, and the mint authority; verify the payer's ed25519 signature over the serialized message that was actually submitted. Then the server signs that same transaction as the asset and the authority and sends it. A wallet-chosen blockhash or priority fee is what lands. `blockhash_expired` is unchanged when the network no longer knows that blockhash.

A different recent blockhash is allowed when the canonical mint matches. It is safe because the blockhash only sets the landing window: it does not choose the asset, owner, collection, or program. The user signed that blockhash (the signature is over the submitted message, not a message we rebuild). An unknown or expired hash still fails at send as `blockhash_expired`. Replay stays limited to that hash's lifetime. A blockhash from another cluster cannot land on our RPC.

The client prepends a compute unit limit (400_000) and a small compute unit price (50_000 microlamports) when the prepared transaction has neither. Wallets that add a fee only when one is missing then leave the message alone. A wallet that replaces the price is still accepted. The user pays the fee; the mint key does not.

Logs (API, no secrets): on every `UserMintError`, the code and a truncated payer (`Ab3d..wxyz`). On mismatch, a short shape: version, signer count, budget instruction count, lookup-table count, and the remaining program ids truncated the same way. No full keys, no transaction bytes, no signatures. An accepted edit logs `budget=` and `version=` the same way.

## 3. Security invariants

- The server never signs or sends a transaction whose canonical mint is not the one it prepared for this claim id and this payer.
- The payer signature is checked against the submitted message bytes. It is not checked against a rebuilt or stripped message.
- Required signers stay exactly the payer, the asset, and the authority. No new signer.
- Account roles (signer, writable) for every mint account stay the ones in the prepared transaction. Reordering keys is allowed. Changing a role is not.
- Address lookup tables are rejected. An index that would load an account from a table is rejected.
- Extra instructions (a transfer, a different program, a Lighthouse MemoryWrite or MemoryClose, an unrecognised ComputeBudget op, a ComputeBudget instruction that carries accounts) fail `message_mismatch`. A Lighthouse assertion does not; see docs/prd/claim-lighthouse-fix.md.
- A different asset, owner, collection, or instruction data fails `message_mismatch`.
- The fee payer is the signed-in wallet. The mint authority is never account 0, so a reorder cannot make Garuda pay.

## 4. Tests

- Unchanged legacy transaction: ticket matches, three valid signatures, the message that was signed is the message that is sent.
- ComputeBudget limit + price added the way web3.js recompiles (accounts reordered): accepted; the sent message is the wallet's message, including the fee instructions; the payer signature verifies over that message.
- Heap frame and loaded-accounts-data-size instructions accepted. A deprecated or account-bearing ComputeBudget instruction rejected.
- Refreshed blockhash, with the reorder a recompile causes: accepted. The sent blockhash is the wallet's. A blockhash the RPC rejects is still `blockhash_expired`.
- v0 with no lookup table, same mint: accepted. v0 with a lookup table: `message_mismatch`.
- Tampered owner, collection, asset, extra system transfer, extra signer: `message_mismatch`, nothing sent. The mismatch detail has no full address.
- Bad or missing payer signature: `bad_signature`, nothing sent.
- API: a second prepare's new blockhash still matches the first ticket; a message that names another wallet does not. The submit log line contains the error code and does not contain the full wallet or the transaction.

## 5. Acceptance

- A wallet that only adds a priority fee, a compute-unit limit, a heap frame, or a loaded-accounts cap, or that only refreshes the blockhash, gets the knight minted. The transaction on chain is the one the user signed.
- A transaction that changes who receives the knight, which asset or collection it is, which program runs, or who signs, still gets `message_mismatch` and is not sent.
- After deploy, a mismatch log line is enough to tell a leftover Lighthouse instruction from a real tamper. Deploy is API and web together (`pm2 restart garuda-api`, then the web build). Old in-flight tickets fail closed; the page prepares again.

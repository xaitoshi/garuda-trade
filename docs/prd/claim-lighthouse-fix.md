# PRD: free-claim submit accepts Phantom Lighthouse assertions

Version 1.0 · 2026-12-16 · Status: spec, then build on `cursor/claim-lighthouse-fix-ff0a` off `b3e32e5`.

Follows docs/prd/claim-mismatch-fix.md. Not a deploy. No env flags, no mainnet sends.

## 1. Cause

After the canonical-mint deploy (`b3e32e5`, 14:50 SGT on 16 Dec 2026), three `POST /claim/submit` calls from one wallet were still `400 message_mismatch`. Each log line was:

`version=legacy signers=3 budget=2 alts=0 ixs=4 programs=L2TE..3S95,L2TE..3S95,CoRE..hX7d,L2TE..3S95`

`L2TE..3S95` is Phantom's Lighthouse program, `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95`. The wallet inserted three Lighthouse instructions, two before the Metaplex Core mint and one after. `budget=2` means the page's own compute-budget instructions were present and were ignored. The transaction stayed legacy, with no lookup tables and the three expected signers. The previous spec left Lighthouse as a mismatch on purpose, until a live submit showed it.

## 2. Design

The ticket still binds the canonical mint. A Lighthouse assertion is now removed from that mint the same way a harmless ComputeBudget instruction is. The instruction stays in the transaction that is co-signed and sent, because the payer's signature covers it.

An instruction is an assertion only when its program is `L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95` and the first data byte is a Borsh discriminant from 2 through 17. That is the assertion half of the on-chain enum (`AssertAccountData` through `AssertBubblegumTreeConfigAccount`). The deployed program is immutable: its upgrade authority was removed, and it was last deployed on 7 Oct 2024, so those numbers cannot be swapped for something else later.

These are not assertions, and they stay in the canonical mint:

- `0` MemoryWrite. The payer account is a writable signer. The program creates or grows a memory account and pays the rent from that signer through the System program.
- `1` MemoryClose. The program sends the memory account's lamports to a signer.
- Empty data, and any other first byte.

Accounts that appear only on a stripped assertion are left out of the canonical account set, including the Lighthouse program id itself. An account the mint already uses stays, with the signer and writable flags this message actually has. A refreshed blockhash is still allowed. Lookup tables are still rejected.

On an accepted claim the API log is the existing `accepted` line. `changes` now includes `lighthouse=<count> L2TE..3S95` (and `budget=` when a fee was added). A mismatch summary includes `lighthouse=`, `badLighthouse=` when a non-assertion was left in the mint, and the same truncated program id. No full keys, no transaction bytes, no signatures.

## 3. Security invariants

The checks from the previous spec stay: account 0 is the payer and a writable signer; the required signers are exactly the payer, this claim's asset, and the mint authority; lookup tables are rejected; the payer signature is checked against the submitted message, not against a stripped one.

Lighthouse cannot add a signer. Signer and writable are properties of the message, not of one instruction. A new required signer is not an account the mint instruction uses, so the canonical reader rejects it (`note=extra-signer`) before the existing "exactly these three signers" check. Both refuse the transaction, and nothing is sent.

An assertion cannot move lamports from the payer or the mint authority.

- The assertion processors only read account data and return an error when the check fails. They do not assign lamports and they do not call the System program.
- `AssertMerkleTreeAccount` (discriminant 16) is the one assertion that does a cross-program call. The call is SPL Account Compression `verify_leaf`, and every account in it is passed readonly and not as a signer, so the callee cannot debit anyone.
- The runtime rejects a program that subtracts lamports from an account it does not own. Lighthouse does not own the payer or the authority.
- Writability is message-wide. If an assertion caused a mint account to become writable when the prepared mint had it readonly, that account's flag in the canonical mint changes and the ticket fails. The payer is already writable, because the mint pays the knight's rent from the payer. Referencing the payer does not add a debit the mint did not already have.
- A new account that only an assertion names is not passed to the Core mint. The assertion cannot debit it. It is not a signer, or the transaction was already rejected.

MemoryWrite is the case that would move funds. Its writable signer can be the mint authority, and we co-sign the authority. Stripping that instruction would let a claim pull SOL from the authority into a Lighthouse memory account. It is not stripped. MemoryClose moves lamports too, so it is not stripped either. Empty data and an unknown discriminant are not stripped: the immutable program has no further instructions, and a byte we do not recognise stays a mismatch.

Still rejected: a different owner, collection, asset, or instruction data; an extra transfer; an extra signer; any other program; a lookup table.

## 4. Tests

- Two Lighthouse assertions before the Core mint and one after, naming the payer: accepted. The sent message is the wallet's message, assertions included, and all three signatures verify over it. `changes` is `lighthouse=3 L2TE..3S95` and does not contain the full program id.
- Those assertions plus a compute-unit limit, a compute-unit price, and a refreshed blockhash: accepted. The sent blockhash is the wallet's. The sent transaction still contains both budget instructions and both assertions.
- An assertion that names a new writable non-signer: accepted. The account is in the sent transaction. The signer count stays 3.
- An assertion that adds a required signer: `message_mismatch`, `signers=4`, `note=extra-signer`, nothing sent. The diff has `L2TE..3S95` and no full address.
- An assertion plus a system transfer: `message_mismatch`, the diff names `1111..1111`, nothing sent.
- MemoryWrite, MemoryClose, an unknown discriminant, and empty Lighthouse data: `message_mismatch` with `badLighthouse=1`, nothing sent.
- An assertion that promotes a readonly mint account to writable: `message_mismatch`.
- The previous claim tests still pass, including a tampered owner, collection, asset, extra signer on the mint itself, bad signature, and lookup table.

## 5. Acceptance

- A wallet whose only edits are ComputeBudget instructions, Lighthouse assertions, and a new blockhash gets the knight minted. The transaction on chain is the one the user signed, assertions included.
- A transaction that changes who receives the knight, which asset or collection it is, which program runs, or who signs, still gets `message_mismatch` and is not sent. So does a Lighthouse MemoryWrite or MemoryClose.
- Deploy the API only (`pm2 restart garuda-api`). The web client already submits the signed transaction unchanged, so it does not need another build. Old in-flight tickets still match: the canonical mint of a plain prepare is the same once assertions are stripped.

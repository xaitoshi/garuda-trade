import { Transaction } from "@solana/web3.js";

/** Privy chain id for a Garuda cluster name ("devnet", "mainnet-beta"...). */
export const privyChain = (cluster: string): "solana:devnet" | "solana:mainnet" | "solana:testnet" =>
  cluster.startsWith("mainnet") ? "solana:mainnet" : cluster === "testnet" ? "solana:testnet" : "solana:devnet";

/**
 * The bytes Privy's signAndSendTransaction takes: the legacy transaction in wire format with empty signature slots
 * (the embedded wallet fills in its own). Fee payer and blockhash must already be set.
 */
export const wireTransaction = (tx: Transaction): Uint8Array => new Uint8Array(tx.serialize({ requireAllSignatures: false, verifySignatures: false }));

/** Privy's sign-only hook, as far as Garuda uses it. */
export type PrivySignTransactionFn<W> = (input: { transaction: Uint8Array; wallet: W; chain: ReturnType<typeof privyChain> }) => Promise<{ signedTransaction: Uint8Array }>;

/**
 * Sign only (no send) with a Privy wallet: the free-claim mint goes back to the server, which adds its own signatures and sends
 * (docs/prd/claim-user-signs-first.md). Returns the signed transaction with the message unchanged.
 */
export async function privySignOnly<W>(signTransaction: PrivySignTransactionFn<W>, wallet: W, tx: Transaction, cluster: string): Promise<Transaction> {
  const out = await signTransaction({ transaction: wireTransaction(tx), wallet, chain: privyChain(cluster) });
  return Transaction.from(out.signedTransaction);
}

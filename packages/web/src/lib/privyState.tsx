import { createContext, useContext } from "react";
import type { Transaction } from "@solana/web3.js";

/** A Solana wallet Privy has connected for the signed-in user (embedded for email logins, external otherwise). */
export interface PrivyWalletInfo {
  address: string;
  embedded: boolean;
}

export type PrivyLoginMethod = "google" | "discord" | "email" | "all";

/** What the rest of the app needs from Privy. Inactive (enabled=false) when VITE_PRIVY_APP_ID is not set. */
export interface PrivyState {
  enabled: boolean;
  ready: boolean;
  authenticated: boolean;
  /** True once Privy has settled on the set of connected wallets (an embedded wallet may still be created on login). */
  walletsReady: boolean;
  wallets: PrivyWalletInfo[];
  /** A new account is getting its embedded wallet. */
  creatingWallet?: boolean;
  walletError?: string;
  email?: string;
  /** Opens the Privy modal: email, or connect Phantom/Solflare/Backpack. */
  login: () => void;
  /** Go straight to one way of signing in. "all" opens the full Privy window. */
  loginWith: (method: PrivyLoginMethod) => Promise<void>;
  logout: () => Promise<void>;
  /** Privy's own window with the embedded wallet's private key, so its owner can move it to Phantom. */
  exportWallet?: (address: string) => Promise<void>;
  /** Short-lived Privy access token for POST /auth/privy. */
  getAccessToken: () => Promise<string | null>;
  /** Sign with the given Privy wallet and send. Returns the base58 signature. */
  sendTransaction: (address: string, tx: Transaction, cluster: string) => Promise<string>;
  /** Sign only with the given Privy wallet (no send). Returns the signed transaction. */
  signTransaction: (address: string, tx: Transaction, cluster: string) => Promise<Transaction>;
  /** Sign and send with Privy gas sponsorship (`sponsor: true`). Throws when sponsorship is not available. */
  sendSponsoredTransaction: (address: string, tx: Transaction, cluster: string) => Promise<string>;
  /**
   * Buy USDC on Solana into `address` with a card (Privy onramp). Resolves when the provider flow finishes or the
   * user submitted. Rejects on cancel. `amountUsd` is the fiat/USDC amount to request.
   */
  fundWithCard: (address: string, amountUsd: string) => Promise<{ status: "submitted" | "confirmed" }>;
}

export const INACTIVE_PRIVY: PrivyState = {
  enabled: false,
  ready: true,
  authenticated: false,
  walletsReady: true,
  wallets: [],
  login: () => undefined,
  loginWith: async () => undefined,
  logout: async () => undefined,
  getAccessToken: async () => null,
  sendTransaction: async () => {
    throw new Error("Privy is not configured");
  },
  signTransaction: async () => {
    throw new Error("Privy is not configured");
  },
  sendSponsoredTransaction: async () => {
    throw new Error("Privy is not configured");
  },
  fundWithCard: async () => {
    throw new Error("Privy is not configured");
  },
};

export const PrivyCtx = createContext<PrivyState>(INACTIVE_PRIVY);
export const usePrivyState = (): PrivyState => useContext(PrivyCtx);

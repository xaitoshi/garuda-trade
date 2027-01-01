/** What is known about a visitor while the page starts. */
export interface StartState {
  signedIn: boolean;
  error: boolean;
  /** A session kept from before, not confirmed yet because its wallet has not come back. */
  stored: boolean;
  /** The browser wallet is reconnecting by itself. */
  connecting: boolean;
  /** GET /health has answered or failed. Until then it is unknown whether Privy is used at all. */
  healthSettled: boolean;
  /** The API names a Privy app that has not started here yet. */
  privyExpected: boolean;
  privy: { enabled: boolean; ready: boolean; authenticated: boolean };
}

/** True while it is not known yet whether this visitor is signed in: show a placeholder, not "Sign in" or "no accounts". */
export function isRestoring(s: StartState): boolean {
  if (s.signedIn || s.error) return false;
  if (s.stored || s.connecting) return true;
  // Authenticated without a Garuda session: the exchange (and a new wallet, if needed) is still running.
  if (s.privy.enabled) return !s.privy.ready || s.privy.authenticated;
  return !s.healthSettled || s.privyExpected;
}

/** Something never answered: stop waiting and offer the sign-in button. */
export const RESTORE_LIMIT_MS = 12_000;

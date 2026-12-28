import { describe, expect, it } from "vitest";
import { isRestoring, type StartState } from "../src/lib/restoring";

const base: StartState = { signedIn: false, error: false, stored: false, connecting: false, healthSettled: true, privyExpected: false, privy: { enabled: true, ready: true, authenticated: false } };

describe("isRestoring", () => {
  it("waits while Privy starts and while its login is exchanged for a session", () => {
    expect(isRestoring({ ...base, privy: { enabled: true, ready: false, authenticated: false } })).toBe(true);
    expect(isRestoring({ ...base, privy: { enabled: true, ready: true, authenticated: true } })).toBe(true);
  });
  it("waits for a kept session, a reconnecting wallet, and a Privy app that is still to load", () => {
    expect(isRestoring({ ...base, stored: true })).toBe(true);
    expect(isRestoring({ ...base, connecting: true })).toBe(true);
    const off = { enabled: false, ready: true, authenticated: false };
    expect(isRestoring({ ...base, privy: off, healthSettled: false })).toBe(true);
    expect(isRestoring({ ...base, privy: off, privyExpected: true })).toBe(true);
    expect(isRestoring({ ...base, privy: off })).toBe(false);
  });
  it("is over once the answer is known", () => {
    expect(isRestoring(base)).toBe(false);
    expect(isRestoring({ ...base, stored: true, signedIn: true })).toBe(false);
    expect(isRestoring({ ...base, privy: { enabled: true, ready: true, authenticated: true }, error: true })).toBe(false);
  });
});

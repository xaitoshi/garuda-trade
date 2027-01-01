import { ComputeBudgetProgram, Keypair, SendTransactionError, Transaction, type Connection } from "@solana/web3.js";
import bs58 from "bs58";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BALANCE_CHECK_TIMEOUT_MS, BROWSER_CONFIRM_TIMEOUT_MS, EXPIRED_MESSAGE, NOT_ENOUGH_SOL_MESSAGE, NOT_SENT_MESSAGE, UNCLEAR_PAYMENT_MESSAGE, WOULD_FAIL_MESSAGE, assertCanFinishCheckout, readUsdcBalance, buildPaymentTx, confirmPayment, payQuote, replaceMainnetConnection, waitForSignature } from "../src/lib/pay";
import { api, ApiError } from "../src/lib/api";
import { privyChain, wireTransaction } from "../src/lib/privyTx";
import type { PaySigner } from "../src/lib/session";
import type { PaymentInstructions } from "../src/lib/types";

const k = () => Keypair.generate().publicKey;
const quote = (): PaymentInstructions =>
  ({
    orderId: "ord_1",
    mint: k().toBase58(),
    treasury: k().toBase58(),
    reference: k().toBase58(),
    amountBaseUnits: "25000000",
    amountUsd: 25,
    decimals: 6,
    cluster: "devnet",
  }) as unknown as PaymentInstructions;

const connection = (balance: string | Error) =>
  ({
    getTokenAccountBalance: vi.fn(async () => {
      if (balance instanceof Error) throw balance;
      return { value: { amount: balance } };
    }),
    getLatestBlockhash: vi.fn(async () => ({ blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 100 })),
    getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })),
  }) as unknown as Connection;

describe("USDC checkout with an embedded (Privy) wallet signer", () => {
  it("pays the same transferChecked through the signer's send(), with the quote's cluster", async () => {
    const payer = k();
    const q = quote();
    const send = vi.fn(async (_tx: Transaction, _c: Connection, _cluster: string) => "5".repeat(88));
    const signer: PaySigner = { publicKey: payer, send };
    const steps: string[] = [];
    const sig = await payQuote(q, { signer, connection: connection("30000000"), stub: false }, (s) => steps.push(s));
    expect(sig).toBe("5".repeat(88));
    expect(steps).toEqual(["wallet", "confirming"]);
    const [tx, , cluster] = send.mock.calls[0]!;
    expect(cluster).toBe("devnet");
    expect(tx.feePayer?.equals(payer)).toBe(true);
    expect(tx.recentBlockhash).toBeTruthy();
    // the transfer is exactly what the API verifies: transferChecked of the quoted amount, reference attached read-only
    const ix = tx.instructions[0]!;
    expect(ix.keys.at(-1)!.pubkey.toBase58()).toBe(q.reference);
    expect(ix.keys.at(-1)!.isSigner).toBe(false);
    expect(ix.data.readBigUInt64LE(1)).toBe(25_000_000n);
  });

  it("refuses with a readable message when the embedded wallet has too little USDC", async () => {
    const signer: PaySigner = { publicKey: k(), send: vi.fn() };
    await expect(payQuote(quote(), { signer, connection: connection("1000"), stub: false })).rejects.toThrow(/Not enough USDC: this needs \$25\.00 on Solana/);
    expect(signer.send).not.toHaveBeenCalled();
  });

  it("tells the user which address to fund when the wallet has no USDC account yet", async () => {
    const payer = k();
    const signer: PaySigner = { publicKey: payer, send: vi.fn() };
    await expect(payQuote(quote(), { signer, connection: connection(new Error("could not find account")), stub: false })).rejects.toThrow(payer.toBase58());
  });

  it("needs a wallet that can send", async () => {
    await expect(payQuote(quote(), { signer: { publicKey: null }, connection: connection("0"), stub: false })).rejects.toThrow(/Connect a wallet/);
    await expect(payQuote(quote(), { signer: { publicKey: k() }, connection: connection("0"), stub: false })).rejects.toThrow(/Connect a wallet/);
  });

  it("keeps the buyer as fee payer when sponsorship is off, even for an embedded wallet", async () => {
    const payer = k();
    const send = vi.fn(async (tx: Transaction) => {
      expect(tx.feePayer?.equals(payer)).toBe(true);
      return "5".repeat(88);
    });
    const sendSponsored = vi.fn(async () => "6".repeat(88));
    await payQuote(quote(), { signer: { publicKey: payer, send, sendSponsored, embedded: true }, connection: connection("30000000"), stub: false });
    expect(send).toHaveBeenCalledTimes(1);
    expect(sendSponsored).not.toHaveBeenCalled();
  });

  it("uses Privy sponsorship for an embedded wallet when the flag is on", async () => {
    const payer = k();
    const send = vi.fn(async () => "5".repeat(88));
    const sendSponsored = vi.fn(async () => "6".repeat(88));
    const sig = await payQuote(quote(), {
      signer: { publicKey: payer, send, sendSponsored, embedded: true },
      connection: connection("30000000"),
      stub: false,
      sponsor: { enabled: true, privy: true },
    });
    expect(sig).toBe("6".repeat(88));
    expect(sendSponsored).toHaveBeenCalledTimes(1);
    expect(send).not.toHaveBeenCalled();
  });
});

describe("Privy transaction plumbing", () => {
  it("serializes the payment with empty signature slots so the embedded wallet can sign it", () => {
    const payer = k();
    const tx = buildPaymentTx(quote(), payer);
    tx.feePayer = payer;
    tx.recentBlockhash = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
    const bytes = wireTransaction(tx);
    const back = Transaction.from(bytes);
    expect(back.instructions).toHaveLength(1);
    expect(back.feePayer?.equals(payer)).toBe(true);
    expect(back.signatures[0]!.signature).toBeNull(); // unsigned: Privy signs with the wallet key
  });

  it("maps Garuda clusters to Privy chain ids", () => {
    expect(privyChain("devnet")).toBe("solana:devnet");
    expect(privyChain("testnet")).toBe("solana:testnet");
    expect(privyChain("mainnet-beta")).toBe("solana:mainnet");
    expect(privyChain("weird")).toBe("solana:devnet");
  });
});

describe("checkout does not get stuck on a hanging browser confirmation", () => {
  const hangingConn = () =>
    ({
      getTokenAccountBalance: vi.fn(async () => ({ value: { amount: "30000000" } })),
      getLatestBlockhash: vi.fn(async () => ({ blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 100 })),
      getSignatureStatuses: vi.fn(() => new Promise(() => undefined)), // never settles
    }) as unknown as Connection;

  it("payQuote returns after the short timeout and the server confirm is still called", async () => {
    vi.useFakeTimers();
    try {
      const confirmSpy = vi.spyOn(api, "confirm").mockResolvedValue({ status: "fulfilled", order: { id: "ord_1", status: "fulfilled" } } as never);
      const conn = hangingConn();
      const signer: PaySigner = { publicKey: k(), send: vi.fn(async () => "5".repeat(88)) };
      const q = quote();
      // Same order as usePurchase: payQuote, then the server confirm poll.
      const flow = (async () => {
        const sig = await payQuote(q, { signer, connection: conn, stub: false });
        return confirmPayment(q.orderId, sig, 60, 2000);
      })();
      await vi.advanceTimersByTimeAsync(BROWSER_CONFIRM_TIMEOUT_MS + 10);
      const out = await flow;
      expect(conn.getSignatureStatuses).toHaveBeenCalled();
      expect(confirmSpy).toHaveBeenCalledWith("ord_1", "5".repeat(88));
      expect(out.status).toBe("fulfilled");
      confirmSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a browser confirm error is not fatal", async () => {
    const conn = {
      getTokenAccountBalance: vi.fn(async () => ({ value: { amount: "30000000" } })),
      getLatestBlockhash: vi.fn(async () => ({ blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 100 })),
      getSignatureStatuses: vi.fn(async () => { throw new Error("rpc down"); }),
    } as unknown as Connection;
    const signer: PaySigner = { publicKey: k(), send: vi.fn(async () => "5".repeat(88)) };
    vi.useFakeTimers();
    try {
      const p = payQuote(quote(), { signer, connection: conn, stub: false });
      await vi.advanceTimersByTimeAsync(BROWSER_CONFIRM_TIMEOUT_MS + 10);
      await expect(p).resolves.toBe("5".repeat(88));
    } finally {
      vi.useRealTimers();
    }
  });

  it("when the server poll gives up while pending, it says the payment is processing and not to pay again", async () => {
    const confirmSpy = vi.spyOn(api, "confirm").mockResolvedValue({ status: "pending", order: { id: "ord_1" } } as never);
    await expect(confirmPayment("ord_1", "5".repeat(88), 3, 1)).rejects.toThrow(/still processing.*Do not pay again/);
    expect(confirmSpy).toHaveBeenCalledTimes(3);
    confirmSpy.mockRestore();
  });
});

describe("pre-sign balance check and signature polling", () => {
  const sigConn = (over: Record<string, unknown>) =>
    ({
      getLatestBlockhash: vi.fn(async () => ({ blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 100 })),
      getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })),
      ...over,
    }) as unknown as Connection;

  it("a hanging balance check times out, is not fatal, and the wallet still gets the transaction", async () => {
    vi.useFakeTimers();
    try {
      const conn = sigConn({ getTokenAccountBalance: vi.fn(() => new Promise(() => undefined)) });
      const send = vi.fn(async () => "5".repeat(88));
      const signer: PaySigner = { publicKey: k(), send };
      const p = payQuote(quote(), { signer, connection: conn, stub: false });
      await vi.advanceTimersByTimeAsync(BALANCE_CHECK_TIMEOUT_MS + 10);
      await vi.advanceTimersByTimeAsync(BROWSER_CONFIRM_TIMEOUT_MS + 10);
      await expect(p).resolves.toBe("5".repeat(88));
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("still refuses when the balance is known to be too low", async () => {
    const conn = sigConn({ getTokenAccountBalance: vi.fn(async () => ({ value: { amount: "1" } })) });
    const signer: PaySigner = { publicKey: k(), send: vi.fn() };
    await expect(payQuote(quote(), { signer, connection: conn, stub: false })).rejects.toThrow(/Not enough USDC/);
  });

  it("waitForSignature returns as soon as the status is confirmed, polls until then, and never throws", async () => {
    vi.useFakeTimers();
    try {
      let n = 0;
      const conn = { getSignatureStatuses: vi.fn(async () => (++n < 3 ? (n === 1 ? { value: [null] } : (() => { throw new Error("x"); })()) : { value: [{ confirmationStatus: "confirmed", err: null }] })) } as unknown as Connection;
      const p = waitForSignature(conn, "sig", 5000, 1000);
      await vi.advanceTimersByTimeAsync(2100);
      await p;
      expect(conn.getSignatureStatuses).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waitForSignature gives up after the deadline when the RPC never answers", async () => {
    vi.useFakeTimers();
    try {
      const conn = { getSignatureStatuses: vi.fn(() => new Promise(() => undefined)) } as unknown as Connection;
      const p = waitForSignature(conn, "sig", 5000, 1000);
      await vi.advanceTimersByTimeAsync(5010);
      await expect(p).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("mainnet checkout stops before the wallet when funds are confirmed missing", () => {
  const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
  const mainnetQuote = (): PaymentInstructions => ({ ...quote(), cluster: "mainnet-beta" });
  const presentAccount = { lamports: 2_039_280, owner: k(), data: Buffer.alloc(165), executable: false, rentEpoch: 0 };

  const mainnetConn = (over: Record<string, unknown> = {}) =>
    ({
      getAccountInfo: vi.fn(async () => presentAccount),
      getTokenAccountBalance: vi.fn(async () => ({ value: { amount: "30000000" } })),
      getBalance: vi.fn(async () => 1_000_000),
      getFeeForMessage: vi.fn(async () => ({ value: 5000 })),
      getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })),
      ...over,
    }) as unknown as Connection;

  afterEach(() => {
    replaceMainnetConnection(undefined);
    vi.restoreAllMocks();
  });

  const ready = (conn: Connection) => {
    replaceMainnetConnection(conn);
    vi.spyOn(api, "blockhash").mockResolvedValue({ blockhash: BH, lastValidBlockHeight: 100 });
  };

  it("pays when the USDC account holds enough and the wallet has SOL for the fee", async () => {
    const conn = mainnetConn();
    ready(conn);
    const send = vi.fn(async () => "5".repeat(88));
    const signer: PaySigner = { publicKey: k(), send };
    await expect(payQuote(mainnetQuote(), { signer, connection: conn, stub: false })).resolves.toBe("5".repeat(88));
    expect(send).toHaveBeenCalledTimes(1);
    expect(conn.getAccountInfo).toHaveBeenCalled();
    expect(conn.getBalance).toHaveBeenCalled();
  });

  it("stops with Not enough USDC when getAccountInfo confirms the USDC account is missing", async () => {
    const conn = mainnetConn({ getAccountInfo: vi.fn(async () => null) });
    ready(conn);
    const send = vi.fn();
    const signer: PaySigner = { publicKey: k(), send };
    await expect(payQuote(mainnetQuote(), { signer, connection: conn, stub: false })).rejects.toThrow(/Not enough USDC: this needs \$25\.00 on Solana/);
    expect(send).not.toHaveBeenCalled();
    expect(conn.getTokenAccountBalance).not.toHaveBeenCalled();
  });

  it("stops with Not enough USDC when getTokenAccountBalance confirms the account is missing", async () => {
    const conn = mainnetConn({
      getAccountInfo: vi.fn(async () => {
        throw new Error("failed to get info about account: 429 Too Many Requests");
      }),
      getTokenAccountBalance: vi.fn(async () => {
        throw new Error("failed to get token account balance: Invalid param: could not find account");
      }),
    });
    ready(conn);
    const send = vi.fn();
    const signer: PaySigner = { publicKey: k(), send };
    await expect(payQuote(mainnetQuote(), { signer, connection: conn, stub: false })).rejects.toThrow(/Not enough USDC: this needs \$25\.00 on Solana/);
    expect(send).not.toHaveBeenCalled();
  });

  it("stops with Not enough SOL when the confirmed balance cannot pay the network fee", async () => {
    const conn = mainnetConn({ getBalance: vi.fn(async () => 1000) });
    ready(conn);
    const send = vi.fn();
    const signer: PaySigner = { publicKey: k(), send };
    await expect(payQuote(mainnetQuote(), { signer, connection: conn, stub: false })).rejects.toThrow(NOT_ENOUGH_SOL_MESSAGE);
    expect(send).not.toHaveBeenCalled();
  });

  it("still opens the wallet when the USDC and SOL reads fail with RPC trouble", async () => {
    const rpcDown = async () => {
      throw new Error("failed to fetch: 429 Too Many Requests");
    };
    const conn = mainnetConn({
      getAccountInfo: vi.fn(rpcDown),
      getTokenAccountBalance: vi.fn(rpcDown),
      getBalance: vi.fn(rpcDown),
      getFeeForMessage: vi.fn(rpcDown),
    });
    ready(conn);
    const send = vi.fn(async () => "5".repeat(88));
    const signer: PaySigner = { publicKey: k(), send };
    await expect(payQuote(mainnetQuote(), { signer, connection: conn, stub: false })).resolves.toBe("5".repeat(88));
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("still opens the wallet when the USDC account read times out", async () => {
    vi.useFakeTimers();
    try {
      const conn = mainnetConn({
        getAccountInfo: vi.fn(() => new Promise(() => undefined)),
        getTokenAccountBalance: vi.fn(() => new Promise(() => undefined)),
        getBalance: vi.fn(() => new Promise(() => undefined)),
      });
      ready(conn);
      const send = vi.fn(async () => "5".repeat(88));
      const signer: PaySigner = { publicKey: k(), send };
      const p = payQuote(mainnetQuote(), { signer, connection: conn, stub: false });
      await vi.advanceTimersByTimeAsync(BALANCE_CHECK_TIMEOUT_MS + 10);
      await vi.advanceTimersByTimeAsync(BALANCE_CHECK_TIMEOUT_MS + 10);
      await vi.advanceTimersByTimeAsync(BALANCE_CHECK_TIMEOUT_MS + 10);
      await vi.advanceTimersByTimeAsync(BROWSER_CONFIRM_TIMEOUT_MS + 10);
      await expect(p).resolves.toBe("5".repeat(88));
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("wallet signs, Garuda sends (Phantom's guidance)", () => {
    const setup = (over: Record<string, unknown> = {}) => {
      const buyer = Keypair.generate();
      const conn = mainnetConn({ simulateTransaction: vi.fn(async () => ({ value: { err: null } })), sendRawTransaction: vi.fn(async () => "ignored"), ...over });
      ready(conn);
      const send = vi.fn(async () => "5".repeat(88));
      const sign = vi.fn(async (tx: Transaction) => { tx.partialSign(buyer); return tx; });
      const signer: PaySigner = { publicKey: buyer.publicKey, send, sign };
      return { conn, send, sign, pay: () => payQuote(mainnetQuote(), { signer, connection: conn, stub: false }) };
    };
    const preflight = (message: string) => vi.fn(async () => { throw new SendTransactionError({ action: "simulate", signature: "", transactionMessage: message, logs: [] }); });

    it("signs only, sends the signed bytes itself, and returns that signature", async () => {
      const r = setup();
      const sig = await r.pay();
      const signed = await r.sign.mock.results[0]!.value as Transaction;
      expect(sig).toBe(bs58.encode(signed.signature!));
      expect(r.send).not.toHaveBeenCalled();
      expect(r.conn.sendRawTransaction).toHaveBeenCalledTimes(1);
      expect(signed.instructions.filter((ix) => ix.programId.equals(ComputeBudgetProgram.programId))).toHaveLength(2);
      expect(signed.signatures).toHaveLength(1);
    });

    it("does not open the wallet when simulation says the payment fails", async () => {
      const r = setup({ simulateTransaction: vi.fn(async () => ({ value: { err: { InstructionError: [3, { Custom: 1 }] } } })) });
      await expect(r.pay()).rejects.toThrow(WOULD_FAIL_MESSAGE);
      expect(r.sign).not.toHaveBeenCalled();
    });

    it("a simulation outage does not block the buyer", async () => {
      const r = setup({ simulateTransaction: vi.fn(async () => { throw new Error("429"); }) });
      await expect(r.pay()).resolves.toBeTruthy();
    });

    it("a preflight rejection says nothing was charged; an expired blockhash asks to pay again", async () => {
      await expect(setup({ sendRawTransaction: preflight("Transaction simulation failed: custom program error: 0x1") }).pay()).rejects.toThrow(NOT_SENT_MESSAGE);
      await expect(setup({ sendRawTransaction: preflight("Transaction simulation failed: Blockhash not found") }).pay()).rejects.toThrow(EXPIRED_MESSAGE);
    });

    it("an unclear send still returns the signature so the server can check it", async () => {
      await expect(setup({ sendRawTransaction: vi.fn(async () => { throw new Error("Failed to fetch"); }) }).pay()).resolves.toBeTruthy();
      await expect(setup({ sendRawTransaction: preflight("Transaction simulation failed: This transaction has already been processed") }).pay()).resolves.toBeTruthy();
    });
  });

  describe("an email buyer whose SOL fee is covered", () => {
    const feePayer = Keypair.generate().publicKey;
    const setup = () => {
      const buyer = Keypair.generate();
      const conn = mainnetConn({ getBalance: vi.fn(async () => 0), simulateTransaction: vi.fn(async () => ({ value: { err: null } })) });
      ready(conn);
      const send = vi.fn(async () => "5".repeat(88));
      const sendSponsored = vi.fn(async () => "6".repeat(88));
      const sign = vi.fn(async (tx: Transaction) => { tx.partialSign(buyer); return tx; });
      const signer: PaySigner = { publicKey: buyer.publicKey, send, sendSponsored, sign, embedded: true };
      const pay = (sponsor: { enabled: boolean; privy?: boolean; feePayer?: string }) => payQuote(mainnetQuote(), { signer, connection: conn, stub: false, sponsor });
      return { buyer, conn, send, sendSponsored, sign, signer, pay };
    };
    const server = { enabled: true, privy: true, feePayer: feePayer.toBase58() };

    it("pays with zero SOL through Garuda's fee payer, which is also named for the treasury account rent", async () => {
      const r = setup();
      const spy = vi.spyOn(api, "sponsorPayment").mockResolvedValue({ signature: "7".repeat(88) } as never);
      await expect(r.pay(server)).resolves.toBe("7".repeat(88));
      const tx = Transaction.from(Buffer.from(spy.mock.calls[0]![1], "base64"));
      expect(tx.feePayer?.equals(feePayer)).toBe(true);
      expect(tx.instructions[2]!.keys[0]!.pubkey.equals(feePayer)).toBe(true);
      expect(r.sendSponsored).not.toHaveBeenCalled();
    });

    it("never tries a second route after an unclear failure", async () => {
      const r = setup();
      const spy = vi.spyOn(api, "sponsorPayment").mockRejectedValue(new ApiError(0, "timeout", "no answer"));
      await expect(r.pay(server)).rejects.toThrow(UNCLEAR_PAYMENT_MESSAGE);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(r.sendSponsored).not.toHaveBeenCalled();
      r.sendSponsored.mockRejectedValueOnce(new Error("Failed to fetch"));
      await expect(r.pay({ enabled: true, privy: true })).rejects.toThrow(UNCLEAR_PAYMENT_MESSAGE);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(r.send).not.toHaveBeenCalled();
    });

    it("shows the reason when the server refuses before sending", async () => {
      const r = setup();
      vi.spyOn(api, "sponsorPayment").mockRejectedValue(new ApiError(409, "sponsor_rejected", "nothing was charged"));
      await expect(r.pay(server)).rejects.toThrow("nothing was charged");
    });

    it("does not let a wallet without SOL buy USDC by card unless the fee is covered", async () => {
      const r = setup();
      await expect(assertCanFinishCheckout(r.conn, { signer: r.signer })).rejects.toThrow(/card was not charged/);
      await expect(assertCanFinishCheckout(r.conn, { signer: r.signer, sponsor: server })).resolves.toBeUndefined();
      const down = mainnetConn({ getBalance: vi.fn(async () => { throw new Error("429"); }) });
      await expect(assertCanFinishCheckout(down, { signer: r.signer })).rejects.toThrow(/card was not charged/);
    });

    it("reads a missing USDC account as zero, but not an RPC failure", async () => {
      const failing = (m: string) => mainnetConn({ getTokenAccountBalance: vi.fn(async () => { throw new Error(m); }) });
      await expect(readUsdcBalance(failing("Invalid param: could not find account"), k(), k())).resolves.toBe(0n);
      await expect(readUsdcBalance(failing("429 Too Many Requests"), k(), k())).rejects.toThrow("429");
    });
  });
});

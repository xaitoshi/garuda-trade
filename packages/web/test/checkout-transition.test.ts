import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONFIRMING_LABEL,
  FIRE_OUT,
  HALFTONE_FS,
  NOISE_WEIGHT,
  RADIAL_WEIGHT,
  T_ARRIVE,
  T_CLEAR,
  T_FDUR,
  T_PEAK,
  T_SWAP,
  T_TLEN,
  checkoutExplorerUrl,
  checkoutNetworkLabel,
  contentLocked,
  dissolveEase,
  fadeDriver,
  fireGate,
  halftoneLayout,
  knightMintLabel,
  linkHalftone,
  releaseHalftone,
  shouldPlayHalftone,
  shouldRevealReceipt,
  showConfirmingSpinner,
  sineEase,
  transitionPhase,
  type HalftoneContext,
  type HalftoneGl,
} from "../src/lib/checkoutTransition";

describe("checkout halftone timing", () => {
  it("keeps the approved v4 clock", () => {
    expect(T_PEAK).toBe(2.2);
    expect(T_FDUR).toBe(3.5);
    expect(T_TLEN).toBe(7.7);
    expect(T_ARRIVE).toBe(0.5);
    expect(T_PEAK - T_ARRIVE).toBeCloseTo(1.7);
    expect(T_CLEAR).toBeCloseTo(5.7);
    expect(T_TLEN).toBeGreaterThan(T_CLEAR);
  });

  it("arrives, holds, then dissolves, and swaps the receipt during the hold", () => {
    expect(transitionPhase(0)).toBe("arrive");
    expect(transitionPhase(0.49)).toBe("arrive");
    expect(transitionPhase(0.5)).toBe("hold");
    expect(transitionPhase(2.19)).toBe("hold");
    expect(transitionPhase(T_PEAK)).toBe("dissolve");
    expect(transitionPhase(T_CLEAR - 0.01)).toBe("dissolve");
    expect(transitionPhase(T_CLEAR)).toBe("clear");
    expect(transitionPhase(T_TLEN)).toBe("clear");
    expect(T_SWAP).toBeGreaterThan(T_ARRIVE);
    expect(T_SWAP).toBeLessThan(T_PEAK);
    expect(shouldRevealReceipt(T_SWAP - 0.01)).toBe(false);
    expect(shouldRevealReceipt(T_SWAP)).toBe(true);
    expect(shouldRevealReceipt(T_PEAK)).toBe(true);
  });

  it("dissolves on a sine ease-in-out, driven 62% by noise and 38% by the centre", () => {
    expect(sineEase(0)).toBe(0);
    expect(sineEase(0.5)).toBeCloseTo(0.5);
    expect(sineEase(1)).toBeCloseTo(1);
    expect(dissolveEase(T_PEAK)).toBe(0);
    expect(dissolveEase(T_PEAK + T_FDUR / 2)).toBeCloseTo(0.5);
    expect(dissolveEase(T_CLEAR)).toBeCloseTo(1);
    expect(NOISE_WEIGHT).toBeCloseTo(0.62);
    expect(RADIAL_WEIGHT).toBeCloseTo(0.38);
    expect(NOISE_WEIGHT + RADIAL_WEIGHT).toBeCloseTo(1);
    expect(fadeDriver(0, 1)).toBeCloseTo(0.62);
    expect(fadeDriver(1, 0)).toBeCloseTo(0.38);
    expect(fadeDriver(1, 1)).toBe(1);
    expect(fadeDriver(0.5, 0.5)).toBeCloseTo(0.5);
  });

  it("keeps fire off the dissolve", () => {
    expect(fireGate(0)).toBe(1);
    expect(fireGate(T_PEAK - FIRE_OUT)).toBeCloseTo(1);
    expect(fireGate(T_PEAK - FIRE_OUT / 2)).toBeGreaterThan(0);
    expect(fireGate(T_PEAK - FIRE_OUT / 2)).toBeLessThan(1);
    expect(fireGate(T_PEAK)).toBe(0);
    expect(fireGate(T_CLEAR)).toBe(0);
  });

  it("locks the card until the receipt is readable, then lets clicks through", () => {
    expect(contentLocked(0)).toBe(true);
    expect(contentLocked(T_PEAK)).toBe(true);
    expect(contentLocked(T_PEAK + T_FDUR * 0.35 - 0.01)).toBe(true);
    expect(contentLocked(T_PEAK + T_FDUR * 0.35)).toBe(false);
    expect(contentLocked(T_CLEAR)).toBe(false);
  });
});

describe("checkout halftone shader", () => {
  it("is an inline dot overlay: Garuda greys, fire only as the hot accent, no card texture", () => {
    expect(HALFTONE_FS).toContain("precision highp float");
    expect(HALFTONE_FS).toContain("vec3(1.,.373,.004)");
    expect(HALFTONE_FS).toContain(".38*r/(rMax*1.28)+.62*");
    expect(HALFTONE_FS).toContain(".5-.5*cos(3.14159265*tc)");
    expect(HALFTONE_FS).toContain("1.-smoothstep(uPeak-.28,uPeak,uT)");
    expect(HALFTONE_FS).not.toContain("texture");
    expect(HALFTONE_FS).not.toMatch(/Base|0x7a3f|250\.00|DEMO|has launched/i);
  });

  it("links when the driver accepts the shader, and releases every handle", () => {
    const gl = fakeGl(true);
    const linked = linkHalftone(gl);
    expect(gl.compiled).toEqual(["vertex", "fragment"]);
    expect(linked.program).toBe("program");
    const deleted: string[] = [];
    const lost: string[] = [];
    const live: HalftoneGl = {
      detachShader: () => deleted.push("detach"),
      deleteShader: () => deleted.push("shader"),
      deleteProgram: () => deleted.push("program"),
      deleteBuffer: () => deleted.push("buffer"),
      getExtension: () => ({ loseContext: () => lost.push("lost") }),
    };
    releaseHalftone(live, { program: linked.program, vertex: linked.vertex, fragment: linked.fragment, buffer: "buf" }, false);
    expect(deleted).toEqual(["detach", "detach", "shader", "shader", "program", "buffer"]);
    expect(lost).toEqual([]);
    releaseHalftone(live, { program: "p", vertex: "v", fragment: "f", buffer: "b" }, true);
    expect(lost).toEqual(["lost"]);
  });

  it("fails closed when the shader will not compile", () => {
    expect(() => linkHalftone(fakeGl(false))).toThrow(/compile failed/);
  });
});

describe("checkout receipt fields", () => {
  it("names Solana, and only links a real cluster", () => {
    expect(checkoutNetworkLabel("mainnet-beta")).toBe("Solana");
    expect(checkoutNetworkLabel("devnet")).toBe("Solana devnet");
    expect(checkoutNetworkLabel("testnet")).toBe("Solana testnet");
    expect(checkoutNetworkLabel("stub")).toBe("Solana");
    expect(checkoutNetworkLabel(undefined)).toBe("Solana");
    expect(checkoutExplorerUrl("sig", "mainnet-beta")).toBe("https://explorer.solana.com/tx/sig");
    expect(checkoutExplorerUrl("sig", "devnet")).toBe("https://explorer.solana.com/tx/sig?cluster=devnet");
    expect(checkoutExplorerUrl("sig", "stub")).toBeNull();
    expect(checkoutExplorerUrl(undefined, "devnet")).toBeNull();
    expect(checkoutNetworkLabel("mainnet-beta")).not.toMatch(/Base/);
  });

  it("shows a knight mint row only when the order carries one", () => {
    expect(knightMintLabel(undefined)).toBeNull();
    expect(knightMintLabel("pending")).toBe("Minting");
    expect(knightMintLabel("minted")).toBe("Minted");
    expect(knightMintLabel("failed")).toBe("Mint delayed");
    expect(knightMintLabel("minted")).not.toMatch(/launch/i);
  });

  it("shows the confirming spinner only while the payment is in flight or still covered", () => {
    expect(CONFIRMING_LABEL).toBe("Confirming\u2026");
    expect(showConfirmingSpinner("confirming", false, false)).toBe(true);
    expect(showConfirmingSpinner("done", true, false)).toBe(true);
    expect(showConfirmingSpinner("done", true, true)).toBe(false);
    expect(showConfirmingSpinner("wallet", false, false)).toBe(false);
    expect(showConfirmingSpinner("sending", false, false)).toBe(false);
    expect(showConfirmingSpinner("idle", false, false)).toBe(false);
  });

  it("skips the overlay for reduced motion or when WebGL is missing", () => {
    expect(shouldPlayHalftone(false, true)).toBe(true);
    expect(shouldPlayHalftone(true, true)).toBe(false);
    expect(shouldPlayHalftone(false, false)).toBe(false);
  });
});

describe("checkout halftone canvas", () => {
  it("sizes the bitmap to the card and caps the device pixel ratio", () => {
    expect(halftoneLayout(420, 560, 1, 16)).toEqual({ width: 420, height: 560, dpr: 1, cell: 6, radius: 16 });
    expect(halftoneLayout(420, 560, 2, 16)).toMatchObject({ width: 840, height: 1120, dpr: 2, cell: 11, radius: 32 });
    expect(halftoneLayout(420, 560, 4, 16).dpr).toBe(2);
    expect(halftoneLayout(0, 0, 1, 16)).toMatchObject({ width: 1, height: 1 });
    expect(halftoneLayout(100, 80, 1, 16).cell).toBeGreaterThanOrEqual(4);
  });
});

describe("checkout sources", () => {
  it("does not ship the prototype placeholders", () => {
    const root = resolve(import.meta.dirname, "..");
    const files = ["src/lib/checkoutTransition.ts", "src/components/CheckoutTransition.tsx", "src/pages/Challenges.tsx", "src/app.css"].map((f) =>
      readFileSync(resolve(root, f), "utf8"),
    );
    const joined = files.join("\n");
    expect(joined).not.toMatch(/250\.00|0x7a3f|Sample merchant|Sample receipt/);
    expect(joined).not.toMatch(/has launched/i);
    expect(joined).not.toMatch(/\bBase\b/);
  });
});

function fakeGl(compiles: boolean): HalftoneContext & { compiled: string[] } {
  const compiled: string[] = [];
  const gl: HalftoneContext & { compiled: string[] } = {
    compiled,
    VERTEX_SHADER: 1,
    FRAGMENT_SHADER: 2,
    COMPILE_STATUS: 3,
    LINK_STATUS: 4,
    createShader: () => "shader",
    shaderSource: (_shader, source) => compiled.push(source.includes("gl_Position") ? "vertex" : "fragment"),
    compileShader: () => undefined,
    getShaderParameter: () => compiles,
    getShaderInfoLog: () => (compiles ? "" : "compile failed"),
    createProgram: () => "program",
    attachShader: () => undefined,
    linkProgram: () => undefined,
    getProgramParameter: () => true,
    getProgramInfoLog: () => "",
    deleteShader: () => undefined,
  };
  return gl;
}

import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const pub = resolve("packages/web/public");

function pngInfo(name: string) {
  const buf = readFileSync(resolve(pub, name));
  expect(buf.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
  expect(buf.subarray(12, 16).toString("ascii")).toBe("IHDR");
  return {
    buf,
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    bitDepth: buf[24],
    colorType: buf[25],
  };
}

describe("farcaster manifest assets", () => {
  it("ships icon, splash, embed, and og at the public root", () => {
    for (const name of ["icon.png", "splash.png", "miniapp-embed.png", "og.png"]) {
      expect(existsSync(resolve(pub, name)), name).toBe(true);
    }
  });

  it("icon.png is 1024 RGB with no alpha", () => {
    const png = pngInfo("icon.png");
    expect(png.width).toBe(1024);
    expect(png.height).toBe(1024);
    expect(png.bitDepth).toBe(8);
    expect(png.colorType).toBe(2);
    expect(png.buf.includes(Buffer.from("tRNS"))).toBe(false);
  });

  it("splash, embed, and og have the sizes the hosted manifest needs", () => {
    expect(pngInfo("splash.png")).toMatchObject({ width: 200, height: 200, bitDepth: 8 });
    expect(pngInfo("miniapp-embed.png")).toMatchObject({ width: 1200, height: 800, bitDepth: 8 });
    expect(pngInfo("og.png")).toMatchObject({ width: 1200, height: 630, bitDepth: 8 });
  });

  it("miniapp-home.png is the 1200x800 home embed and stays under 1MB", () => {
    const png = pngInfo("miniapp-home.png");
    expect(png).toMatchObject({ width: 1200, height: 800, bitDepth: 8, colorType: 2 });
    expect(png.buf.length).toBeLessThan(1_000_000);
  });
});

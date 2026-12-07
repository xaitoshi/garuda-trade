import { deflateSync } from "node:zlib";

/** Garuda mini app palette. Fire is the accent. */
export const PALETTE = {
  ink: [0x08, 0x09, 0x0a],
  ink2: [0x12, 0x13, 0x14],
  panel: [0x18, 0x18, 0x1b],
  line: [0x2c, 0x2d, 0x30],
  mute: [0x9a, 0x9a, 0x9a],
  bone: [0xf2, 0xf0, 0xec],
  fire: [0xff, 0x5f, 0x01],
} as const;

export type Rgb = readonly [number, number, number];

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

/** RGB PNG, no alpha. Width and height are stored in the IHDR. */
export function encodePng(width: number, height: number, rgb: Buffer): Buffer {
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[(stride + 1) * y] = 0;
    rgb.copy(raw, (stride + 1) * y + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 1 })), chunk("IEND", Buffer.alloc(0))]);
}

export function pngSize(png: Buffer): { width: number; height: number } {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

/** 5×7 glyphs, one row of 5 bits per line. Uppercase text is drawn with these. */
const GLYPHS = `
A 01110 10001 10001 11111 10001 10001 10001
B 11110 10001 10001 11110 10001 10001 11110
C 01111 10000 10000 10000 10000 10000 01111
D 11110 10001 10001 10001 10001 10001 11110
E 11111 10000 10000 11110 10000 10000 11111
F 11111 10000 10000 11110 10000 10000 10000
G 01111 10000 10000 10111 10001 10001 01111
H 10001 10001 10001 11111 10001 10001 10001
I 11111 00100 00100 00100 00100 00100 11111
J 00111 00010 00010 00010 10010 10010 01100
K 10001 10010 10100 11000 10100 10010 10001
L 10000 10000 10000 10000 10000 10000 11111
M 10001 11011 10101 10101 10001 10001 10001
N 10001 11001 10101 10011 10001 10001 10001
O 01110 10001 10001 10001 10001 10001 01110
P 11110 10001 10001 11110 10000 10000 10000
Q 01110 10001 10001 10001 10101 10010 01101
R 11110 10001 10001 11110 10100 10010 10001
S 01111 10000 10000 01110 00001 00001 11110
T 11111 00100 00100 00100 00100 00100 00100
U 10001 10001 10001 10001 10001 10001 01110
V 10001 10001 10001 10001 10001 01010 00100
W 10001 10001 10001 10101 10101 10101 01010
X 10001 10001 01010 00100 01010 10001 10001
Y 10001 10001 01010 00100 00100 00100 00100
Z 11111 00001 00010 00100 01000 10000 11111
0 01110 10001 10011 10101 11001 10001 01110
1 00100 01100 00100 00100 00100 00100 01110
2 01110 10001 00001 00010 00100 01000 11111
3 11110 00001 00001 01110 00001 00001 11110
4 00010 00110 01010 10010 11111 00010 00010
5 11111 10000 10000 11110 00001 00001 11110
6 01110 10000 10000 11110 10001 10001 01110
7 11111 00001 00010 00100 01000 01000 01000
8 01110 10001 10001 01110 10001 10001 01110
9 01110 10001 10001 01111 00001 00001 01110
. 00000 00000 00000 00000 00000 01100 01100
, 00000 00000 00000 00000 00110 00100 01000
- 00000 00000 00000 11111 00000 00000 00000
+ 00100 00100 00100 11111 00100 00100 00100
$ 00100 01111 10100 01110 00101 11110 00100
% 11001 11010 00010 00100 01000 01011 10011
/ 00001 00010 00010 00100 01000 01000 10000
: 00000 01100 01100 00000 01100 01100 00000
( 00010 00100 01000 01000 01000 00100 00010
) 01000 00100 00010 00010 00010 00100 01000
_ 00000 00000 00000 00000 00000 00000 11111
`.trim();

const FONT = new Map<string, number[]>();
for (const line of GLYPHS.split("\n")) {
  const [ch, ...rows] = line.trim().split(/\s+/);
  if (!ch || rows.length !== 7) continue;
  FONT.set(ch, rows.map((row) => parseInt(row, 2)));
}

export class Canvas {
  readonly buf: Buffer;
  constructor(readonly width: number, readonly height: number, fill: Rgb = PALETTE.ink) {
    this.buf = Buffer.alloc(width * height * 3);
    this.clear(fill);
  }
  clear(c: Rgb) {
    for (let i = 0; i < this.width * this.height; i++) {
      const o = i * 3;
      this.buf[o] = c[0];
      this.buf[o + 1] = c[1];
      this.buf[o + 2] = c[2];
    }
  }
  set(x: number, y: number, c: Rgb) {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const o = (y * this.width + x) * 3;
    this.buf[o] = c[0];
    this.buf[o + 1] = c[1];
    this.buf[o + 2] = c[2];
  }
  rect(x: number, y: number, w: number, h: number, c: Rgb) {
    const x0 = Math.max(0, x);
    const y0 = Math.max(0, y);
    const x1 = Math.min(this.width, x + w);
    const y1 = Math.min(this.height, y + h);
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.set(xx, yy, c);
  }
  text(text: string, x: number, y: number, scale: number, c: Rgb): number {
    let cx = x;
    const gap = Math.max(1, Math.round(scale * 0.8));
    for (const raw of text.toUpperCase()) {
      if (raw === " ") {
        cx += 4 * scale;
        continue;
      }
      const rows = FONT.get(raw);
      if (!rows) continue;
      for (let row = 0; row < 7; row++) {
        const bits = rows[row]!;
        for (let col = 0; col < 5; col++) {
          if ((bits & (1 << (4 - col))) === 0) continue;
          this.rect(cx + col * scale, y + row * scale, scale, scale, c);
        }
      }
      cx += 5 * scale + gap;
    }
    return cx - x;
  }
  png(): Buffer {
    return encodePng(this.width, this.height, this.buf);
  }
}

export interface ShareCard {
  kicker: string;
  title: string;
  stat: string;
  rows: { k: string; v: string }[];
  foot: string;
}

/** 3:2 share image. 1200×800. Only the strings passed in are drawn. */
export function shareImage(card: ShareCard): Buffer {
  const c = new Canvas(1200, 800, PALETTE.ink);
  c.rect(0, 0, 1200, 10, PALETTE.fire);
  c.rect(48, 72, 1104, 680, PALETTE.panel);
  c.rect(48, 72, 1104, 2, PALETTE.line);
  c.text("GARUDA", 80, 100, 4, PALETTE.fire);
  c.text(card.kicker, 80, 160, 3, PALETTE.mute);
  c.text(card.title.slice(0, 18), 80, 220, 10, PALETTE.bone);
  c.text(card.stat.slice(0, 16), 80, 360, 8, PALETTE.bone);
  let y = 500;
  for (const row of card.rows.slice(0, 4)) {
    c.text(row.k.slice(0, 16), 80, y, 3, PALETTE.mute);
    c.text(row.v.slice(0, 22), 420, y, 3, PALETTE.bone);
    y += 40;
  }
  c.text(card.foot.slice(0, 42), 80, 700, 3, PALETTE.mute);
  return c.png();
}

export function brandImage(size: number): Buffer {
  const c = new Canvas(size, size, PALETTE.ink);
  const bar = Math.max(4, Math.round(size * 0.04));
  c.rect(0, 0, size, bar, PALETTE.fire);
  const scale = Math.max(2, Math.round(size / 48));
  const label = "GARUDA";
  const width = label.length * (5 * scale + Math.max(1, Math.round(scale * 0.8))) - scale;
  c.text(label, Math.round((size - width) / 2), Math.round(size * 0.42), scale, PALETTE.bone);
  return c.png();
}

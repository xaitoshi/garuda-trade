import { artLevel, ceremonyCopy, money, tierName, type Ceremony } from "./ceremony";

const W = 1200;
const H = 675;

/** Draw the share card. Knight art is same-origin, so the canvas stays exportable. */
export async function drawCeremonyCard(c: Ceremony): Promise<HTMLCanvasElement> {
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;
  ctx.fillStyle = "#08090a";
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = "rgba(255,95,1,0.35)";
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 28, W - 56, H - 56);
  const copy = ceremonyCopy(c);
  ctx.fillStyle = "#ff5f01";
  ctx.font = "600 22px Inter, sans-serif";
  ctx.fillText(copy.eyebrow.toUpperCase(), 72, 110);
  ctx.fillStyle = "#f4f4f5";
  ctx.font = "600 64px Inter, sans-serif";
  ctx.fillText(copy.to, 72, 190);
  ctx.fillStyle = "#948f90";
  ctx.font = "400 28px Inter, sans-serif";
  ctx.fillText(`${copy.from}  →  ${money(c.toSize)}`, 72, 246);
  ctx.fillStyle = "#f4f4f5";
  ctx.font = "500 22px Inter, sans-serif";
  ctx.fillText("Garuda  ·  garuda.markets", 72, H - 72);
  const from = await load(`/art/knights/${c.fromTier === "none" ? 1 : artLevel(c.fromTier)}-active.png`);
  const to = await load(`/art/knights/${artLevel(c.toTier)}-victory.png`);
  if (from && c.fromTier !== "none") ctx.drawImage(from, 700, 150, 180, 180);
  if (to) ctx.drawImage(to, 920, 120, 220, 220);
  ctx.fillStyle = "#948f90";
  ctx.font = "400 16px Inter, sans-serif";
  ctx.fillText(tierNameSafe(c.fromTier), 700, 360);
  ctx.fillText(tierNameSafe(c.toTier), 920, 360);
  return canvas;
}

function tierNameSafe(tier: string): string {
  return tier === "none" ? "" : tier[0]!.toUpperCase() + tier.slice(1);
}

function load(src: string): Promise<HTMLImageElement | undefined> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(undefined);
    img.src = src;
  });
}

export async function downloadCeremonyCard(c: Ceremony): Promise<void> {
  const canvas = await drawCeremonyCard(c);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `garuda-${c.kind}.png`;
  a.click();
  URL.revokeObjectURL(url);
}

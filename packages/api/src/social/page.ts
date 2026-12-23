import { miniappEmbed } from "../farcaster/page.js";
import { shareImage } from "../farcaster/png.js";
import type { PostView } from "./service.js";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const usd = (n: number, signed = true) => {
  const sign = !signed ? "" : n < 0 ? "-" : n > 0 ? "+" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const rText = (r: number | null) => (r === null ? "--" : `${r > 0 ? "+" : ""}${r.toFixed(2)}R`);

/** Title and description for a shared post. Only fields already public on the post. */
export function postSummary(post: PostView): { title: string; description: string } {
  const who = `@${post.author.handle}`;
  const card = post.card;
  if (card?.kind === "trade") return { title: `${who}: ${card.pair} ${card.side} ${rText(card.r)} · ${card.stageLabel}`, description: post.body || `Garuda-verified ${card.stageLabel.toLowerCase()} trade` };
  if (card?.kind === "live_trade") return { title: `${who}: ${card.symbol} ${card.side} ${card.status === "live" ? "LIVE" : "CLOSED"}`, description: post.body || `Garuda-verified live ${card.stageLabel.toLowerCase()} trade` };
  if (card?.kind === "payout") return { title: `${who}: paid ${usd(card.amountUsd, false)}`, description: post.body || "Garuda-verified payout" };
  return { title: `${who} on Garuda`, description: post.body };
}

/** OG card for a shared post. 1200×800, drawn from the post's own stored card. */
export function postShareImage(post: PostView | undefined): Buffer {
  if (!post) return shareImage({ kicker: "GARUDA SOCIAL", title: "POST GONE", stat: "--", rows: [], foot: "NOTHING PUBLIC" });
  const card = post.card;
  const handle = `@${post.author.handle}`.toUpperCase().slice(0, 18);
  if (card?.kind === "trade") {
    return shareImage({
      kicker: `${card.stageLabel.toUpperCase()} · VERIFIED`,
      title: `${card.pair} ${card.side}`.toUpperCase(),
      stat: rText(card.r),
      rows: [
        { k: "P AND L", v: usd(card.pnlUsd) },
        { k: "ACCOUNT", v: usd(card.accountSize, false) },
        { k: "TRADER", v: handle },
      ],
      foot: "GARUDA VERIFIED",
    });
  }
  if (card?.kind === "live_trade") {
    return shareImage({
      kicker: `${card.stageLabel.toUpperCase()} · ${card.status === "live" ? "LIVE" : "CLOSED"}`,
      title: `${card.symbol} ${card.side}`.toUpperCase(),
      stat: usd(card.upnlUsd),
      rows: [
        { k: "ENTRY", v: String(card.entry) },
        { k: "MARK", v: String(card.mark) },
        { k: "TRADER", v: handle },
      ],
      foot: "GARUDA VERIFIED",
    });
  }
  if (card?.kind === "payout") {
    return shareImage({ kicker: "PAYOUT · VERIFIED", title: usd(card.amountUsd, false), stat: "PAID", rows: [{ k: "TRADER", v: handle }], foot: "GARUDA VERIFIED" });
  }
  return shareImage({ kicker: "GARUDA SOCIAL", title: handle, stat: "POST", rows: [], foot: "GARUDA.MARKETS" });
}

/** Link-preview page for X and Farcaster. People who open it are sent to the post in the app. */
export function postShareHtml(origin: string, id: string, post: PostView | undefined): string {
  const base = origin.replace(/\/$/, "");
  const target = `/social/p/${encodeURIComponent(id)}`;
  const imagePath = `/social/og/post/${encodeURIComponent(id)}.png`;
  const { title, description } = post ? postSummary(post) : { title: "Garuda Social", description: "This post is gone." };
  const embed = miniappEmbed({ origin: base, imagePath, title: "Open on Garuda", url: target });
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="fc:miniapp" content="${esc(JSON.stringify(embed))}" />
<meta property="og:type" content="article" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description.slice(0, 200))}" />
<meta property="og:image" content="${esc(embed.imageUrl)}" />
<meta property="og:url" content="${esc(base + target)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:title" content="${esc(title)}" />
<meta name="twitter:image" content="${esc(embed.imageUrl)}" />
<meta http-equiv="refresh" content="0; url=${esc(target)}" />
</head>
<body><p><a href="${esc(target)}">${esc(title)}</a></p></body>
</html>`;
}

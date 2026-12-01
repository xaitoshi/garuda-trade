import propFirmsBody from "../content/prop-firms-will-bring-real-retail-traders-to-perps.md?raw";

/**
 * Blog catalog. The index and /blog/:slug render this list.
 * Add a later post by appending an entry. No per-post page component.
 * `date` is the last-edited day (YYYY-MM-DD). These posts have no publish date.
 */
export interface Post {
  title: string;
  slug: string;
  date: string;
  excerpt: string;
  body: string;
}

export const POSTS: readonly Post[] = [
  {
    title: "Prop Firms will bring real retail traders to perps",
    slug: "prop-firms-will-bring-real-retail-traders-to-perps",
    date: "2026-11-19",
    excerpt: "Onchain perps have a retail problem. Not too much retail. Almost none.",
    body: propFirmsBody.trim(),
  },
];

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

export function formatPostDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  const year = match[1];
  const month = Number(match[2]);
  const day = Number(match[3]);
  const name = MONTHS[month - 1];
  if (!year || !name || !Number.isFinite(day)) return iso;
  return `${day} ${name} ${year}`;
}

export function postBySlug(slug: string): Post | undefined {
  return POSTS.find((post) => post.slug === slug);
}

export function postsNewestFirst(): Post[] {
  return [...POSTS].sort((a, b) => b.date.localeCompare(a.date) || a.title.localeCompare(b.title));
}

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; text: string }
  | { type: "link"; text: string; href: string };

export type Block =
  | { type: "h2"; inlines: Inline[] }
  | { type: "p"; inlines: Inline[] }
  | { type: "ul"; items: Inline[][] };

export function inlineText(runs: Inline[]): string {
  return runs.map((run) => run.text).join("");
}

export function parseInlines(input: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (!buf) return;
    out.push({ type: "text", text: buf });
    buf = "";
  };
  let i = 0;
  while (i < input.length) {
    if (input.startsWith("**", i)) {
      const end = input.indexOf("**", i + 2);
      if (end !== -1) {
        flush();
        out.push({ type: "strong", text: input.slice(i + 2, end) });
        i = end + 2;
        continue;
      }
    }
    if (input[i] === "[") {
      const close = input.indexOf("]", i + 1);
      if (close !== -1 && input[close + 1] === "(") {
        const hrefEnd = input.indexOf(")", close + 2);
        const text = input.slice(i + 1, close);
        const href = hrefEnd === -1 ? "" : input.slice(close + 2, hrefEnd);
        if (hrefEnd !== -1 && text.length > 0 && href.length > 0 && !/\s/.test(href)) {
          flush();
          out.push({ type: "link", text, href });
          i = hrefEnd + 1;
          continue;
        }
      }
    }
    buf += input[i];
    i += 1;
  }
  flush();
  return out;
}

export function parseArticle(markdown: string): Block[] {
  const normalized = markdown.replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];
  const blocks: Block[] = [];
  for (const chunk of normalized.split(/\n{2,}/)) {
    const lines = chunk.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
    const first = lines[0];
    if (!first) continue;
    if (lines.length === 1 && first.startsWith("## ")) {
      blocks.push({ type: "h2", inlines: parseInlines(first.slice(3).trim()) });
      continue;
    }
    if (lines.every((line) => line.startsWith("- "))) {
      blocks.push({ type: "ul", items: lines.map((line) => parseInlines(line.slice(2))) });
      continue;
    }
    blocks.push({ type: "p", inlines: parseInlines(lines.join(" ")) });
  }
  return blocks;
}

export function articleText(markdown: string): string {
  return parseArticle(markdown)
    .map((block) => (block.type === "ul" ? block.items.map(inlineText).join("\n") : inlineText(block.inlines)))
    .join("\n\n");
}

export function articleLinks(markdown: string): { text: string; href: string }[] {
  const links: { text: string; href: string }[] = [];
  const take = (runs: Inline[]) => {
    for (const run of runs) {
      if (run.type === "link") links.push({ text: run.text, href: run.href });
    }
  };
  for (const block of parseArticle(markdown)) {
    if (block.type === "ul") block.items.forEach(take);
    else take(block.inlines);
  }
  return links;
}

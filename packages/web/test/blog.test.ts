import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  POSTS,
  articleLinks,
  articleText,
  formatPostDate,
  parseArticle,
  postBySlug,
  postsNewestFirst,
} from "../src/lib/posts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function visibleFromMarkdown(markdown: string): string {
  return markdown
    .trim()
    .split(/\n{2,}/)
    .map((chunk) => {
      const lines = chunk.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
      const joined = lines.every((line) => line.startsWith("- "))
        ? lines.map((line) => line.slice(2)).join("\n")
        : lines.map((line) => line.replace(/^## /, "")).join(" ");
      return joined.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1");
    })
    .join("\n\n");
}

describe("blog posts", () => {
  it("lists one post and keeps the Notion title, last-edited date, and exact prose", () => {
    expect(POSTS.map((post) => post.slug)).toEqual(["prop-firms-will-bring-real-retail-traders-to-perps"]);
    const post = postBySlug("prop-firms-will-bring-real-retail-traders-to-perps");
    expect(post?.title).toBe("Prop Firms will bring real retail traders to perps");
    expect(post?.title.toLowerCase()).not.toContain("mass adoption");
    expect(formatPostDate(post?.date ?? "")).toBe("19 Nov 2026");
    expect(postsNewestFirst()[0]?.slug).toBe(post?.slug);
    expect(post?.excerpt).toBe("Onchain perps have a retail problem. Not too much retail. Almost none.");
    expect(post?.body.startsWith(post.excerpt)).toBe(true);
    expect(post?.body).not.toMatch(/Source: Notion|Status in Notion|mass adoption|In review/);
    expect(post?.body).toContain("Trading carries real risk, and most challenges are not passed. This is not financial advice.");
    expect(articleText(post?.body ?? "")).toBe(visibleFromMarkdown(post?.body ?? ""));
  });

  it("keeps every source as a real link, including the closing site link", () => {
    const post = POSTS[0];
    expect(post).toBeTruthy();
    const links = articleLinks(post!.body);
    const hrefs = [...post!.body.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((match) => match[1]);
    expect(links.map((link) => link.href)).toEqual(hrefs);
    expect(links.some((link) => link.href === "https://garuda.markets" && link.text === "garuda.markets")).toBe(true);
    expect(links.filter((link) => link.href !== "https://garuda.markets")).toHaveLength(15);
    const blocks = parseArticle(post!.body);
    const sources = blocks[blocks.length - 1];
    expect(sources?.type).toBe("ul");
    if (sources?.type === "ul") expect(sources.items).toHaveLength(15);
    expect(blocks.some((block) => block.type === "h2" && block.inlines.some((run) => run.type === "text" && run.text === "Sources"))).toBe(true);
  });

  it("does not add /blog to public navigation", () => {
    for (const file of ["src/components/TopBar.tsx", "src/components/MobileNav.tsx", "src/components/Footer.tsx", "src/pages/Landing.tsx"]) {
      const text = readFileSync(join(root, file), "utf8");
      expect(text, file).not.toMatch(/\/blog/);
    }
    const app = readFileSync(join(root, "src/App.tsx"), "utf8");
    expect(app).toContain('path="/blog"');
    expect(app).toContain('path="/blog/:slug"');
    expect(app).toContain('path="/rev"');
  });
});

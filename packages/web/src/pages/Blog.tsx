import { useEffect } from "react";
import { Link, useParams } from "react-router-dom";
import {
  formatPostDate,
  inlineText,
  parseArticle,
  postBySlug,
  postsNewestFirst,
  type Inline,
} from "../lib/posts";
import "../blog.css";

const DISCLAIMER = "Trading carries real risk, and most challenges are not passed. This is not financial advice.";

function usePageTitle(title: string) {
  useEffect(() => {
    const previous = document.title;
    document.title = title;
    window.scrollTo(0, 0);
    return () => {
      document.title = previous;
    };
  }, [title]);
}

function safeHref(href: string): string | null {
  if (/^https?:\/\//i.test(href)) return href;
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  return null;
}

function Inlines({ runs }: { runs: Inline[] }) {
  return runs.map((run, index) => {
    if (run.type === "text") return <span key={index}>{run.text}</span>;
    if (run.type === "strong") return <strong key={index}>{run.text}</strong>;
    const href = safeHref(run.href);
    if (!href) return <span key={index}>{run.text}</span>;
    const external = /^https?:\/\//i.test(href);
    return (
      <a key={index} href={href} {...(external ? { target: "_blank", rel: "noreferrer" } : {})}>
        {run.text}
      </a>
    );
  });
}

export function BlogIndex() {
  const posts = postsNewestFirst();
  usePageTitle("Blog | Garuda");
  return (
    <main className="pg-blog" data-testid="blog-index">
      <header className="blog-hd">
        <h1>Blog</h1>
      </header>
      {posts.length === 0 ? <p className="blog-empty">No posts yet.</p> : null}
      <ul className="blog-index">
        {posts.map((post) => (
          <li key={post.slug} className="blog-card">
            <time dateTime={post.date}>Last edited {formatPostDate(post.date)}</time>
            <h2>
              <Link to={`/blog/${post.slug}`}>{post.title}</Link>
            </h2>
            <p>{post.excerpt}</p>
          </li>
        ))}
      </ul>
    </main>
  );
}

export function BlogPost() {
  const { slug } = useParams();
  const post = slug ? postBySlug(slug) : undefined;
  usePageTitle(post ? `${post.title} | Garuda` : "Blog | Garuda");
  if (!post) {
    return (
      <main className="pg-blog" data-testid="blog-missing">
        <header className="blog-hd">
          <p className="eyebrow">
            <Link to="/blog">Blog</Link>
          </p>
          <h1>This post is not on the blog.</h1>
        </header>
        <p className="blog-back">
          <Link to="/blog">Back to the blog</Link>
        </p>
      </main>
    );
  }
  const blocks = parseArticle(post.body);
  return (
    <main className="pg-blog" data-testid="blog-post">
      <header className="blog-hd">
        <p className="eyebrow">
          <Link to="/blog">Blog</Link>
        </p>
        <h1>{post.title}</h1>
        <p className="blog-meta">
          <time dateTime={post.date}>Last edited {formatPostDate(post.date)}</time>
        </p>
      </header>
      <article className="prose" data-testid="blog-article">
        {blocks.map((block, index) => {
          if (block.type === "h2") {
            return (
              <h2 key={index}>
                <Inlines runs={block.inlines} />
              </h2>
            );
          }
          if (block.type === "ul") {
            return (
              <ul key={index}>
                {block.items.map((item, itemIndex) => (
                  <li key={itemIndex}>
                    <Inlines runs={item} />
                  </li>
                ))}
              </ul>
            );
          }
          const text = inlineText(block.inlines);
          return (
            <p key={index} className={text === DISCLAIMER ? "disclaimer" : undefined}>
              <Inlines runs={block.inlines} />
            </p>
          );
        })}
      </article>
    </main>
  );
}

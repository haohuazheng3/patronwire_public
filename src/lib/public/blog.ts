/**
 * Blog loader. Posts are Markdown files with frontmatter in src/content/blog/posts/<slug>.md:
 *
 *   ---
 *   title: How to find podcast sponsors in your niche
 *   description: One or two sentences for search results and the post header.
 *   category: sponsorship-playbooks        (a slug from src/content/blog/categories.ts)
 *   publishedAt: 2027-01-15
 *   updatedAt: 2027-02-01                  (optional)
 *   image: /blog/find-sponsors.jpg         (optional, https or site path)
 *   imageAlt: Alt text for the image       (optional)
 *   draft: true                            (optional: never listed or built)
 *   ---
 *   Markdown body (lib/public/markdown.ts subset).
 *
 * Posts are read from disk at BUILD time only: every blog route is force-static with dynamicParams = false, so no
 * runtime function ever needs the files (and the public mirror, which drops .md files, still builds: no posts =
 * the honest empty state). A new post ships with a deploy.
 */
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { BLOG_CATEGORY_BY_SLUG } from "@/content/blog/categories";
import { parseFrontmatter, parseMarkdown, wordCount, type Block } from "./markdown";

const POSTS_DIR = join(process.cwd(), "src", "content", "blog", "posts");
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,98}[a-z0-9])?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface BlogPostMeta {
  slug: string;
  category: string;
  title: string;
  description: string;
  publishedAt: string; // YYYY-MM-DD
  updatedAt: string | null;
  image: string | null;
  imageAlt: string;
  readingMinutes: number;
  path: string;
}

export interface BlogPost extends BlogPostMeta {
  blocks: Block[];
}

/** Parse one post file; null (with a build-log warning) when its frontmatter is incomplete or invalid. */
export function parsePost(fileSlug: string, src: string): BlogPost | null {
  const { data, body } = parseFrontmatter(src);
  const slug = (data.slug || fileSlug).toLowerCase();
  const problems: string[] = [];
  if (!SLUG_RE.test(slug)) problems.push("slug");
  if (!data.title) problems.push("title");
  if (!data.description) problems.push("description");
  if (!BLOG_CATEGORY_BY_SLUG[data.category ?? ""]) problems.push("category");
  if (!DATE_RE.test(data.publishedAt ?? "")) problems.push("publishedAt");
  if (data.updatedAt && !DATE_RE.test(data.updatedAt)) problems.push("updatedAt");
  if (problems.length) {
    console.warn(`[blog] skipping ${fileSlug}.md: invalid ${problems.join(", ")}`);
    return null;
  }
  if (data.draft === "true") return null;
  const blocks = parseMarkdown(body);
  const image = data.image && (/^https:\/\//.test(data.image) || data.image.startsWith("/")) ? data.image : null;
  return {
    slug,
    category: data.category,
    title: data.title,
    description: data.description,
    publishedAt: data.publishedAt,
    updatedAt: data.updatedAt || null,
    image,
    imageAlt: data.imageAlt ?? "",
    readingMinutes: Math.max(1, Math.round(wordCount(blocks) / 230)),
    path: `/blog/${data.category}/${slug}`,
    blocks,
  };
}

let cache: BlogPost[] | null = null;

/** All published posts, newest first. Empty when the folder is missing (public mirror) or has no posts. */
export async function allPosts(): Promise<BlogPost[]> {
  if (cache && process.env.NODE_ENV === "production") return cache;
  let files: string[] = [];
  try {
    files = (await fs.readdir(POSTS_DIR)).filter((f) => f.endsWith(".md") && !f.startsWith("_"));
  } catch {
    files = [];
  }
  const posts: BlogPost[] = [];
  const now = new Date().toISOString().slice(0, 10);
  for (const f of files) {
    try {
      const post = parsePost(f.replace(/\.md$/, ""), await fs.readFile(join(POSTS_DIR, f), "utf8"));
      // Scheduled posts (publishedAt in the future) stay hidden until a build on or after that day.
      if (post && post.publishedAt <= now) posts.push(post);
    } catch (e) {
      console.warn(`[blog] could not read ${f}:`, e instanceof Error ? e.message : e);
    }
  }
  const seen = new Set<string>();
  const unique = posts.filter((p) => (seen.has(p.path) ? false : (seen.add(p.path), true)));
  unique.sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : a.publishedAt > b.publishedAt ? -1 : a.title.localeCompare(b.title)));
  cache = unique;
  return unique;
}

export async function postsIn(category: string): Promise<BlogPost[]> {
  return (await allPosts()).filter((p) => p.category === category);
}

export async function getPost(category: string, slug: string): Promise<BlogPost | null> {
  return (await allPosts()).find((p) => p.category === category && p.slug === slug) ?? null;
}

export function metaOf(p: BlogPost): BlogPostMeta {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { blocks, ...meta } = p;
  return meta;
}

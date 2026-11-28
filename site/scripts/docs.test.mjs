import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { collectDocs, docFile, docHref, renderDocs } from "./docs.mjs";
import { frontmatter, inline, markdown, slug } from "./markdown.mjs";
import { render } from "./lib.mjs";

const siteDir = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

test("markdown: headings get ids and feed the table of contents", () => {
  const { html, headings } = markdown("# Title\n\n## Ways in\n\ntext\n\n### Sub part\n\n## Ways in");
  assert.match(html, /<h1 id="title">Title<\/h1>/);
  assert.match(html, /<h2 id="ways-in">Ways in/);
  assert.match(html, /<h2 id="ways-in-1">/);
  assert.deepEqual(
    headings.map((h) => [h.level, h.id]),
    [
      [2, "ways-in"],
      [3, "sub-part"],
      [2, "ways-in-1"],
    ],
  );
});

test("markdown: lists, wrapped items, nesting and code inside an item", () => {
  const src = "1. First item\n   wraps here\n\n   ```bash\n   pnpm check\n\n   pnpm dev\n   ```\n\n2. Second\n   - child a\n   - child b\n";
  const { html } = markdown(src);
  assert.match(html, /^<ol><li>First item wraps here<pre data-lang="bash"><code>pnpm check\n\npnpm dev<\/code><\/pre><\/li>/);
  assert.match(html, /<li>Second<ul><li>child a<\/li><li>child b<\/li><\/ul><\/li><\/ol>$/);
});

test("markdown: tables, escaped pipes, callouts and no raw HTML", () => {
  const { html } = markdown("| A | B |\n| --- | --- |\n| `a\\|b` | <script>x</script> |\n\n> **Note:** careful\n\n> plain quote");
  assert.match(html, /<td><code>a\|b<\/code><\/td><td>&lt;script&gt;x&lt;\/script&gt;<\/td>/);
  assert.match(html, /<aside class="callout note"><p><strong>Note:<\/strong> careful<\/p><\/aside>/);
  assert.match(html, /<blockquote><p>plain quote<\/p><\/blockquote>/);
});

test("markdown: inline code keeps its text, links are mapped", () => {
  const out = inline("Use `**not bold**` and **bold**, *it*, [x](a.md#b)", (h) => `/mapped/${h}`);
  assert.equal(out, 'Use <code>**not bold**</code> and <strong>bold</strong>, <em>it</em>, <a href="/mapped/a.md#b">x</a>');
  assert.equal(slug("The `agents.md` file"), "the-agents-md-file");
  assert.deepEqual(frontmatter("---\ntitle: A: b\nstatus: planned\n---\nbody").data, { title: "A: b", status: "planned" });
});

test("docs: addresses and files", () => {
  assert.equal(docHref("index"), "/docs/");
  assert.equal(docHref("user/capture"), "/docs/user/capture");
  assert.equal(docHref("user/index"), "/docs/user/");
  assert.equal(docFile("index"), "docs/index.html");
  assert.equal(docFile("install/index"), "docs/install/index.html");
});

test("docs: every page has a title and description and is listed in nav.json exactly once", () => {
  const { sections, pages } = collectDocs(siteDir);
  assert.ok(pages.size > 10);
  for (const page of pages.values()) assert.ok(page.description, `${page.id} has no description`);
  assert.equal(sections.flatMap((s) => s.pages).length, pages.size);
});

test("docs: all pages render and every relative link resolves", () => {
  const strings = JSON.parse(read("../src/i18n/en.json"));
  const template = read("../src/docs.html");
  const values = { mark: "", fonts: "", siteUrl: "https://x", themeboot: "", themeToggle: "", codeUrl: "", imprintLink: "" };
  for (const [, name] of template.matchAll(/\{\{(icon:[a-z0-9-]+)\}\}/g)) values[name] = "";
  const out = renderDocs({ siteDir, template, render, strings, values, repoUrl: "https://github.com/o/r" });
  assert.equal(out.length, collectDocs(siteDir).pages.size);
  const hrefs = new Set(out.map((d) => d.href));
  for (const d of out) {
    for (const [, href] of d.html.matchAll(/href="(\/docs\/[^"#]*)/g)) assert.ok(hrefs.has(href), `${d.href} links to ${href}`);
  }
});

test("docs: a broken link and an unlisted page fail the build", () => {
  const dir = mkdtempSync(join(tmpdir(), "okx-docs-"));
  mkdirSync(join(dir, "docs"));
  writeFileSync(join(dir, "docs/nav.json"), JSON.stringify({ sections: [{ title: "S", pages: ["index"] }] }));
  writeFileSync(join(dir, "docs/index.md"), "---\ntitle: T\n---\n[gone](nope.md)");
  const args = { siteDir: dir, template: "{{docBody}}", render, strings: {}, values: { siteUrl: "" }, repoUrl: "" };
  assert.throws(() => renderDocs(args), /links to pages that do not exist/);
  writeFileSync(join(dir, "docs/extra.md"), "---\ntitle: X\n---\n");
  assert.throws(() => collectDocs(dir), /extra\.md is not in nav\.json/);
});

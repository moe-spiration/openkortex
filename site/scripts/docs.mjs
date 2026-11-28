// The documentation at /docs: Markdown pages in site/docs (the source of truth, kept next to the code they describe),
// ordered by site/docs/nav.json, rendered into the website's look by build.mjs. English only for now.
// Links between pages are relative .md links; `repo:<path>` links to a file in the repository on GitHub.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { escapeHtml as esc } from "./lib.mjs";
import { frontmatter, markdown } from "./markdown.mjs";

/** Every .md file under `dir`, as page ids ("index", "user/capture"). */
function mdFiles(dir, base = dir) {
  const ids = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) ids.push(...mdFiles(full, base));
    else if (name.endsWith(".md")) ids.push(relative(base, full).split("\\").join("/").replace(/\.md$/, ""));
  }
  return ids.sort();
}

/** Page id → its address on the site. */
export const docHref = (id) => (id === "index" ? "/docs/" : id.endsWith("/index") ? `/docs/${id.slice(0, -6)}/` : `/docs/${id}`);

/** Page id → output file below the site root. */
export const docFile = (id) => (id === "index" ? "docs/index.html" : `docs/${id}.html`);

/**
 * Reads site/docs: the navigation and every page with its frontmatter. Throws on a page without a title, a page that
 * the navigation does not list, or a navigation entry without a page.
 */
export function collectDocs(siteDir) {
  const dir = join(siteDir, "docs");
  if (!existsSync(join(dir, "nav.json"))) return { sections: [], pages: new Map() };
  const nav = JSON.parse(readFileSync(join(dir, "nav.json"), "utf8"));
  const files = mdFiles(dir);
  const pages = new Map();
  for (const id of files) {
    const { data, body } = frontmatter(readFileSync(join(dir, `${id}.md`), "utf8"));
    if (!data.title) throw new Error(`docs: ${id}.md has no title`);
    pages.set(id, { id, title: data.title, description: data.description ?? "", status: data.status ?? "", body });
  }
  const listed = nav.sections.flatMap((s) => s.pages);
  for (const id of listed) if (!pages.has(id)) throw new Error(`docs: nav.json lists "${id}", but site/docs/${id}.md does not exist`);
  for (const id of files) if (!listed.includes(id)) throw new Error(`docs: site/docs/${id}.md is not in nav.json`);
  if (new Set(listed).size !== listed.length) throw new Error("docs: nav.json lists a page twice");
  return { sections: nav.sections, pages };
}

/** Maps a link target of page `id` to its URL; records links to pages that do not exist in `broken`. */
function linker(id, pages, repoUrl, broken) {
  return (href) => {
    if (/^(https?:|mailto:|#)/.test(href) || href.startsWith("/")) return href;
    if (href.startsWith("repo:")) {
      const path = href.slice(5);
      return `${repoUrl}/${path.endsWith("/") || !path.includes(".") ? "tree" : "blob"}/main/${path}`;
    }
    const [file, hash] = href.split("#");
    if (!file.endsWith(".md")) {
      broken.push(`${id}: ${href} (relative links must point to a .md page)`);
      return href;
    }
    const target = posix.normalize(posix.join(posix.dirname(id), file)).replace(/\.md$/, "");
    if (!pages.has(target)) broken.push(`${id}: ${href}`);
    return docHref(target) + (hash ? `#${hash}` : "");
  };
}

/**
 * Renders every page with `template` (site/src/docs.html). `values` are the shared page values of build.mjs (icons,
 * header, footer); returns [{ file, html, href }]. Throws when a page links to a page that does not exist.
 */
export function renderDocs({ siteDir, template, render, strings, values, repoUrl }) {
  const { sections, pages } = collectDocs(siteDir);
  if (!pages.size) return [];
  const broken = [];
  const order = sections.flatMap((s) => s.pages);
  const results = [];
  for (const id of order) {
    const page = pages.get(id);
    const { html, headings } = markdown(page.body, { link: linker(id, pages, repoUrl, broken) });
    const nav = sections
      .map(
        (s) =>
          `<div class="dn-sec"><p>${esc(s.title)}</p><ul>${s.pages
            .map((p) => {
              const pg = pages.get(p);
              const keys = esc(`${pg.title} ${pg.description}`.toLowerCase());
              return `<li><a href="${docHref(p)}"${p === id ? ' aria-current="page"' : ""} data-keys="${keys}">${esc(pg.title)}${pg.status === "planned" ? `<span class="tag">${esc(strings["docs.planned"])}</span>` : ""}</a></li>`;
            })
            .join("")}</ul></div>`,
      )
      .join("");
    const toc = headings.filter((h) => h.level === 2).length > 1
      ? `<nav class="doc-toc" aria-label="${esc(strings["docs.toc"])}"><p>${esc(strings["docs.toc"])}</p><ul>${headings
          .map((h) => `<li class="l${h.level}"><a href="#${h.id}">${esc(h.text)}</a></li>`)
          .join("")}</ul></nav>`
      : "";
    const at = order.indexOf(id);
    const pager = [order[at - 1], order[at + 1]]
      .map((p, k) =>
        p
          ? `<a class="${k ? "next" : "prev"}" href="${docHref(p)}"><span>${esc(strings[k ? "docs.next" : "docs.prev"])}</span><b>${esc(pages.get(p).title)}</b></a>`
          : "<span></span>",
      )
      .join("");
    const section = sections.find((s) => s.pages.includes(id))?.title ?? "";
    const planned = page.status === "planned" ? `<aside class="callout planned"><p>${esc(strings["docs.plannedLead"])}</p></aside>` : "";
    results.push({
      file: docFile(id),
      href: docHref(id),
      html: render(template, strings, {
        ...values,
        pageTitle: esc(page.title),
        pageDescription: esc(page.description || page.title),
        canonical: `${values.siteUrl}${docHref(id)}`,
        docNav: nav,
        docSection: esc(section),
        docBody: planned ? html.replace(/<\/h1>/, `</h1>${planned}`) : html,
        docToc: toc,
        docPager: pager,
        editUrl: `${repoUrl}/edit/main/site/docs/${id}.md`,
      }),
    });
  }
  if (broken.length) throw new Error(`docs: links to pages that do not exist:\n  ${broken.join("\n  ")}`);
  return results;
}

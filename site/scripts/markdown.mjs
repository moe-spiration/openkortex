// A small Markdown renderer for the documentation pages (site/docs). It covers the subset the docs use:
// YAML-like frontmatter (key: value), ATX headings with ids, paragraphs, nested lists, task-free bullets and
// numbers, fenced code, tables, block quotes (a leading **Note:**, **Planned:** or **Warning:** makes a callout),
// rules, and inline code, bold, italics and links. No raw HTML passes through: every text is escaped.
import { escapeHtml as esc } from "./lib.mjs";

/** Splits `---` frontmatter (flat `key: value` lines) from the body. */
export function frontmatter(src) {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, body: src };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([\w-]+):\s*(.*)$/);
    if (kv) data[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
  }
  return { data, body: src.slice(m[0].length) };
}

/** Heading id: lower case, letters, digits and hyphens. */
export const slug = (s) =>
  s
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");

/** Inline Markdown → HTML. `link(href)` maps a link target (relative .md files, repo: links) to its URL. */
export function inline(text, link = (h) => h) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    const url = link(href.replace(/&amp;/g, "&"));
    const ext = /^https?:/.test(url);
    return `<a href="${esc(url)}"${ext ? ' rel="noopener"' : ""}>${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>").replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?!\w)/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[Number(i)])}</code>`);
}

const CALLOUTS = { "Note:": "note", "Planned:": "planned", "Warning:": "warning", "Tip:": "tip" };

/**
 * Renders a Markdown body. Returns the HTML and the h2/h3 headings (for the page's table of contents).
 * `link` maps link targets, see `inline`.
 */
export function markdown(body, { link } = {}) {
  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const headings = [];
  const used = new Map();
  const out = [];
  const inl = (t) => inline(t, link);
  let i = 0;

  const uniqueId = (text) => {
    const base = slug(text) || "section";
    const n = used.get(base) ?? 0;
    used.set(base, n + 1);
    return n ? `${base}-${n}` : base;
  };

  const isBlockStart = (l) => /^(#{1,6}\s|```|>|\s*([-*]|\d+\.)\s|\|.*\|\s*$|---\s*$)/.test(l);

  function list(start) {
    // Collects the lines of one list (same or deeper indentation) and renders it with nesting.
    const items = [];
    const indentOf = (l) => l.match(/^\s*/)[0].length;
    const base = indentOf(lines[start]);
    const ordered = /^\s*\d+\.\s/.test(lines[start]);
    let j = start;
    let prevBlank = false;
    while (j < lines.length) {
      const l = lines[j];
      if (!l.trim()) {
        prevBlank = true;
        // A blank line ends the list unless the next line continues it.
        const next = lines[j + 1] ?? "";
        if (next.trim() && indentOf(next) >= base && /^\s*([-*]|\d+\.)\s/.test(next)) {
          j++;
          continue;
        }
        if (next.trim() && indentOf(next) > base) {
          j++;
          continue;
        }
        break;
      }
      const ind = indentOf(l);
      const m = l.match(/^\s*([-*]|\d+\.)\s+(.*)$/);
      const last = items.at(-1);
      // A wrapped line of the item's own text (no blank line before it, no block of its own).
      const wrapped = last && !prevBlank && !last.children.length && ind > base && !isBlockStart(l.trimStart());
      if (m && ind === base) items.push({ text: [m[2]], children: [] });
      else if (wrapped) last.text.push(l.trim());
      else if (ind > base && items.length) {
        if (prevBlank && last.children.length) last.children.push("");
        last.children.push(l);
      }
      else if (!m && ind >= base && items.length && !isBlockStart(l)) items.at(-1).text.push(l.trim());
      else break;
      prevBlank = false;
      j++;
    }
    const html = items
      .map((it) => {
        let inner = inl(it.text.join(" "));
        if (it.children.length) {
          const strip = Math.min(...it.children.filter((c) => c.trim()).map(indentOf));
          const childBody = it.children.map((c) => c.slice(strip)).join("\n");
          inner += markdown(childBody, { link }).html;
        }
        return `<li>${inner}</li>`;
      })
      .join("");
    return { html: ordered ? `<ol>${html}</ol>` : `<ul>${html}</ul>`, next: j };
  }

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    // Fenced code
    const fence = line.match(/^```\s*([\w-]*)\s*$/);
    if (fence) {
      const code = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) code.push(lines[i++]);
      i++;
      const lang = fence[1];
      out.push(`<pre${lang ? ` data-lang="${esc(lang)}"` : ""}><code>${esc(code.join("\n"))}</code></pre>`);
      continue;
    }
    // Heading
    const h = line.match(/^(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      const level = h[1].length;
      const id = uniqueId(h[2]);
      if (level === 2 || level === 3) headings.push({ level, id, text: h[2].replace(/`/g, "") });
      out.push(`<h${level} id="${id}">${inl(h[2])}${level > 1 ? `<a class="anchor" href="#${id}" aria-hidden="true">#</a>` : ""}</h${level}>`);
      i++;
      continue;
    }
    // Rule
    if (/^---\s*$/.test(line)) {
      out.push("<hr>");
      i++;
      continue;
    }
    // Block quote / callout
    if (/^>/.test(line)) {
      const q = [];
      while (i < lines.length && /^>/.test(lines[i])) q.push(lines[i++].replace(/^>\s?/, ""));
      const first = q[0] ?? "";
      const tag = Object.keys(CALLOUTS).find((k) => first.startsWith(`**${k}**`));
      const inner = markdown(q.join("\n"), { link }).html;
      out.push(tag ? `<aside class="callout ${CALLOUTS[tag]}">${inner}</aside>` : `<blockquote>${inner}</blockquote>`);
      continue;
    }
    // Table: header row, separator row, body rows
    if (/^\|.*\|\s*$/.test(line) && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) {
      const cells = (l) => l.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
      const head = cells(line);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
      out.push(
        `<div class="table"><table><thead><tr>${head.map((c) => `<th>${inl(c)}</th>`).join("")}</tr></thead><tbody>${rows
          .map((r) => `<tr>${r.map((c) => `<td>${inl(c)}</td>`).join("")}</tr>`)
          .join("")}</tbody></table></div>`,
      );
      continue;
    }
    // List
    if (/^\s*([-*]|\d+\.)\s/.test(line)) {
      const l = list(i);
      out.push(l.html);
      i = l.next;
      continue;
    }
    // Paragraph
    const p = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines[i])) p.push(lines[i++].trim());
    if (!p.length) p.push(lines[i++].trim());
    out.push(`<p>${inl(p.join(" "))}</p>`);
  }
  return { html: out.join("\n"), headings };
}

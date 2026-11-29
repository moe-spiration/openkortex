import { strFromU8, unzipSync } from "fflate";
import { extractText, getDocumentProxy } from "unpdf";

/*
 * Local text of a file (file memory, tier 2): what md-sync reads on the PC before anything goes to
 * the server. No model call: PDF text layer via unpdf, Office files (docx, xlsx, pptx, odt, ods,
 * odp) by reading their XML, plain text as UTF-8. A scanned PDF has no text layer and comes back
 * empty; it needs OCR (tier 3).
 */

export interface LocalText {
  /** Whole text, whitespace tidied. */
  text: string;
  /** One entry per page (PDF) or sheet/slide (Office), when the format has them. */
  parts: { label: string | null; text: string }[];
}

/** Characters kept per file (a book-sized PDF is cut; the file memory is an index, not an archive). */
export const MAX_LOCAL_TEXT = 200_000;

const tidy = (s: string) =>
  s
    .replace(/\r\n?/g, "\n")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

const decodeEntities = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n: string) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, "&");

/** Text of an Office XML part: paragraph and cell ends become line breaks, tags go. */
function xmlText(xml: string): string {
  return decodeEntities(
    xml
      .replace(/<\/(w:p|a:p|text:p|text:h|row|w:tr)>/g, "\n")
      .replace(/<(w:tab|w:br|text:tab|text:line-break)\b[^>]*\/>/g, " ")
      .replace(/<\/(c|w:tc|table:table-cell)>/g, "\t")
      .replace(/<[^>]+>/g, ""),
  );
}

const cap = (parts: LocalText["parts"]): LocalText => {
  let left = MAX_LOCAL_TEXT;
  const out: LocalText["parts"] = [];
  for (const p of parts) {
    if (left <= 0) break;
    const text = tidy(p.text).slice(0, left);
    if (!text) continue;
    left -= text.length;
    out.push({ label: p.label, text });
  }
  return { text: out.map((p) => p.text).join("\n\n"), parts: out };
};

function office(bytes: Uint8Array, ext: string): LocalText {
  const files = unzipSync(bytes, {
    filter: (f) =>
      f.name === "word/document.xml" ||
      f.name === "xl/sharedStrings.xml" ||
      /^ppt\/slides\/slide\d+\.xml$/.test(f.name) ||
      f.name === "content.xml",
  });
  if (ext === "docx") return cap([{ label: null, text: xmlText(strFromU8(files["word/document.xml"] ?? new Uint8Array())) }]);
  if (ext === "xlsx") return cap([{ label: null, text: xmlText(strFromU8(files["xl/sharedStrings.xml"] ?? new Uint8Array())) }]);
  if (ext === "pptx") {
    const slides = Object.keys(files)
      .filter((n) => n.startsWith("ppt/slides/"))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)?.[1]) - Number(/(\d+)\.xml$/.exec(b)?.[1]));
    return cap(slides.map((n, i) => ({ label: `Slide ${i + 1}`, text: xmlText(strFromU8(files[n]!)) })));
  }
  return cap([{ label: null, text: xmlText(strFromU8(files["content.xml"] ?? new Uint8Array())) }]);
}

/**
 * Text of a local file, or null when the format has none Kortex reads locally (images, archives,
 * code) or the file cannot be parsed. Never throws.
 */
export async function extractLocalText(bytes: Uint8Array, ext: string): Promise<LocalText | null> {
  const e = ext.toLowerCase();
  try {
    if (e === "pdf") {
      const pdf = await getDocumentProxy(new Uint8Array(bytes));
      const { text } = await extractText(pdf, { mergePages: false });
      const pages = (Array.isArray(text) ? text : [text]).map((t, i) => ({ label: `Page ${i + 1}`, text: t }));
      const out = cap(pages);
      return out.text ? out : null;
    }
    if (["docx", "xlsx", "pptx", "odt", "ods", "odp"].includes(e)) {
      const out = office(bytes, e);
      return out.text ? out : null;
    }
    if (["txt", "md", "markdown", "csv", "tsv", "log", "json", "xml", "html", "htm", "eml", "rtf"].includes(e)) {
      let raw = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      if (e === "html" || e === "htm" || e === "xml") raw = decodeEntities(raw.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " "));
      if (e === "rtf") raw = raw.replace(/\\[a-z]+-?\d* ?|[{}]/gi, " ");
      const out = cap([{ label: null, text: raw }]);
      return out.text ? out : null;
    }
  } catch {
    return null;
  }
  return null;
}

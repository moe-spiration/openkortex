import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { extractLocalText } from "../src/files/local-text";

describe("extractLocalText", () => {
  it("reads a Word document's paragraphs", async () => {
    const xml =
      '<w:document><w:body><w:p><w:r><w:t>Hausratversicherung</w:t></w:r></w:p><w:p><w:r><w:t>Beitrag 120 &amp; Steuer</w:t></w:r></w:p></w:body></w:document>';
    const docx = zipSync({ "word/document.xml": strToU8(xml), "[Content_Types].xml": strToU8("<Types/>") });
    const out = await extractLocalText(docx, "docx");
    expect(out?.text).toBe("Hausratversicherung\nBeitrag 120 & Steuer");
  });

  it("reads slides in order", async () => {
    const slide = (s: string) => strToU8(`<p:sld><a:p><a:r><a:t>${s}</a:t></a:r></a:p></p:sld>`);
    const pptx = zipSync({ "ppt/slides/slide10.xml": slide("Zehn"), "ppt/slides/slide2.xml": slide("Zwei") });
    const out = await extractLocalText(pptx, "pptx");
    expect(out?.parts.map((p) => p.text)).toEqual(["Zwei", "Zehn"]);
  });

  it("reads text files and returns null for formats without local text or broken files", async () => {
    expect((await extractLocalText(strToU8("Hallo\r\nWelt"), "txt"))?.text).toBe("Hallo\nWelt");
    expect(await extractLocalText(strToU8("<p>x</p>"), "jpg")).toBeNull();
    expect(await extractLocalText(strToU8("not a zip"), "docx")).toBeNull();
    expect(await extractLocalText(strToU8("not a pdf"), "pdf")).toBeNull();
  });
});

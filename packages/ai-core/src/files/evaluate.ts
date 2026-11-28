import { generateText, Output } from "ai";
import { z } from "zod";
import { analyzeImage } from "../adapters/vision-ocr.adapter";
import { byLocale } from "../i18n";
import { modelFor, type ModelRouter } from "../router/model-router";

/*
 * Tier 3 of the file memory ("Auswerten"): for files of chosen folders or on request, within the
 * night budget. Images get OCR (vision_ocr route), every file a one-sentence description and its kind
 * (contract, policy, receipt, ...) from the summarize route. The caller decides whether the file may
 * be evaluated at all: a sensitive file never gets here.
 */

export const FILE_KINDS = ["contract", "policy", "receipt", "invoice", "letter", "statement", "certificate", "manual", "form", "photo", "other"] as const;

const EvaluationSchema = z.object({
  kind: z.string(),
  description: z.string(),
});

export interface FileEvaluation {
  /** One of FILE_KINDS (anything else becomes "other"). */
  kind: string;
  /** One sentence, at most 300 characters. */
  description: string;
  /** Text read from an image (OCR); null for documents with their own text. */
  ocr_text: string | null;
}

export interface EvaluateFileInput {
  name: string;
  /** Local text of the document (tier 2), cut by the caller. */
  text?: string | null;
  image?: { bytes: Uint8Array; mimeType: string } | null;
}

/** Characters of a document's text the model sees. */
export const EVALUATE_TEXT_CHARS = 6_000;

const prompt = (name: string, text: string) =>
  byLocale({
    en: `You index a file of the user's folders. File name: ${name}\n\nSay what kind of document it is (one of: ${FILE_KINDS.join(", ")}) and describe it in one short sentence (at most 25 words: who, what, which date or period). Answer in English.\n\nContent:\n${text}`,
    de: `Du indizierst eine Datei aus den Ordnern des Nutzers. Dateiname: ${name}\n\nSag, welche Art Dokument es ist (eins von: ${FILE_KINDS.join(", ")}), und beschreibe es in einem kurzen Satz (höchstens 25 Wörter: wer, was, welches Datum oder welcher Zeitraum). Antworte auf Deutsch.\n\nInhalt:\n${text}`,
  });

/** OCR (images) plus kind and description. Throws on model errors (the caller retries later). */
export async function evaluateSourceFile(models: ModelRouter, input: EvaluateFileInput): Promise<FileEvaluation> {
  let ocr: string | null = null;
  let text = (input.text ?? "").trim();
  let fallbackDescription = "";
  if (input.image) {
    const vision = await analyzeImage(models, input.image.bytes, input.image.mimeType);
    ocr = vision.ocr_text.trim() || null;
    fallbackDescription = (vision.scene || vision.description_md).replace(/\s+/g, " ").trim();
    if (!text) text = [vision.title_hint, vision.description_md, ocr ?? ""].filter(Boolean).join("\n");
  }
  if (!text) return { kind: "other", description: fallbackDescription.slice(0, 300), ocr_text: ocr };
  const { output } = await generateText({
    model: modelFor(models, "summarize"),
    output: Output.object({ schema: EvaluationSchema, name: "file_evaluation" }),
    temperature: 0,
    prompt: prompt(input.name, text.slice(0, EVALUATE_TEXT_CHARS)),
  });
  const kind = (FILE_KINDS as readonly string[]).includes(output.kind.trim().toLowerCase()) ? output.kind.trim().toLowerCase() : "other";
  const description = (output.description.replace(/\s+/g, " ").trim() || fallbackDescription).slice(0, 300);
  return { kind, description, ocr_text: ocr };
}

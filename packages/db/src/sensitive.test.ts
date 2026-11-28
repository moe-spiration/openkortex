import { describe, expect, it } from "vitest";
import type { KortexClient } from "./client";
import { resetMissingColumns } from "./missing-column";
import { NO_SENSITIVE, isSensitive, isSensitiveFolder, loadSensitiveSets } from "./sensitive";

const sets = { folders: ["60_Documents/Health"], tags: ["finance"] };

describe("sensitive entries", () => {
  it("covers the folder, its subfolders and tags below a marked tag", () => {
    expect(isSensitive({ folder_path: "60_Documents/Health" }, sets)).toBe(true);
    expect(isSensitive({ folder_path: "60_Documents/Health/2026" }, sets)).toBe(true);
    expect(isSensitive({ folder_path: "60_Documents/HealthX" }, sets)).toBe(false);
    expect(isSensitive({ folder_path: "10_Notes", tags: ["Finance/Taxes"] }, sets)).toBe(true);
    expect(isSensitive({ folder_path: "10_Notes", tags: ["#finance"] }, sets)).toBe(true);
    expect(isSensitive({ folder_path: "10_Notes", tags: ["financial"] }, sets)).toBe(false);
    expect(isSensitive({ folder_path: "60_Documents/Health" }, NO_SENSITIVE)).toBe(false);
    expect(isSensitiveFolder("60_Documents/Health/x", sets)).toBe(true);
  });

  it("treats a database without the columns as having nothing sensitive", async () => {
    const missing = { data: null, error: { code: "42703", message: "column folders.is_sensitive does not exist" } };
    const chain = { select: () => chain, eq: () => chain, limit: () => Promise.resolve(missing) };
    const client = { from: () => chain } as unknown as KortexClient;
    resetMissingColumns();
    expect(await loadSensitiveSets(client, "u")).toEqual({ folders: [], tags: [] });
  });

  it("asks a database without the columns only once for a while", async () => {
    resetMissingColumns();
    let calls = 0;
    const missing = { data: null, error: { code: "42703", message: "column does not exist" } };
    const chain = { select: () => chain, eq: () => chain, limit: () => (calls++, Promise.resolve(missing)) };
    const client = { from: () => chain } as unknown as KortexClient;
    await loadSensitiveSets(client, "u");
    await loadSensitiveSets(client, "u");
    expect(calls).toBe(2); // one query per table, then the negative cache answers
    resetMissingColumns();
  });

  it("fails closed: any other error throws instead of meaning 'nothing sensitive'", async () => {
    resetMissingColumns();
    const broken = { data: null, error: { code: "57014", message: "canceling statement due to statement timeout (is_sensitive)" } };
    const chain = { select: () => chain, eq: () => chain, limit: () => Promise.resolve(broken) };
    const client = { from: () => chain } as unknown as KortexClient;
    await expect(loadSensitiveSets(client, "u")).rejects.toThrow(/timeout/);
  });
});

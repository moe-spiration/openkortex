import { afterEach, describe, expect, it, vi } from "vitest";
import { uploadFile } from "./client";

/* The browser upload: a purchase photo carries the same fields as the Android "Purchase" mode. */

describe("uploadFile", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("marks a purchase photo as receipt with purchase=1, a plain upload not", async () => {
    const forms: FormData[] = [];
    vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
      forms.push(init.body as FormData);
      return new Response(JSON.stringify({ ok: true, item_id: "i" }), { status: 200 });
    });
    const photo = new File([new Uint8Array([1, 2, 3])], "bon.jpg", { type: "image/jpeg" });
    await uploadFile(photo, { purchase: true });
    await uploadFile(photo);
    expect(forms[0]!.get("type_hint")).toBe("receipt");
    expect(forms[0]!.get("purchase")).toBe("1");
    expect(forms[1]!.get("type_hint")).toBeNull();
    expect(forms[1]!.get("purchase")).toBeNull();
  });
});

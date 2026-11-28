---
title: Write an ingestion adapter
description: Teach OpenKortex to read a new kind of source: the adapter contract, priorities, declining, files and tests.
---

# Write an ingestion adapter

An ingestion adapter reads one kind of source and turns it into Markdown plus metadata. The pipeline does
the rest (organizer, tags, folder, chunks, embeddings), so an adapter stays small.

## The contract

From [packages/ai-core/src/adapters/base-adapter.ts](repo:packages/ai-core/src/adapters/base-adapter.ts):

```ts
interface IngestionAdapter {
  readonly id: string;                                  // unique, e.g. "my-site"
  canHandle(input: RawIngestInput): boolean;            // cheap check, no network
  extract(input: RawIngestInput): Promise<ExtractedPayload>;
}
```

`RawIngestInput` is the capture: `url`, `rawText` or `fileBuffer` (with `fileName`, `mimeType`), plus what
the client already knew (`clientHint`, `transcript`, `media`, `imageUrl`, `title`), the user's `typeHint`,
`manualTags` and target folder, and the `summaryLevel`.

`ExtractedPayload` is what you return:

| Field | Meaning |
| --- | --- |
| `type` | the item type (from the type registry) |
| `sourcePlatform` | where it came from, e.g. `"youtube"`, `"manual"` |
| `contentMd` | the content as clean Markdown |
| `titleHint` | a title, if the source has one |
| `metadata` | type fields and facts about the source (validated against the type's schema) |
| `coverImageUrl` | a cover candidate |
| `structuralChunks` | optional chunks with a heading and a page or timestamp, for better search hits |
| `file` | a file you stored through the `StorageGateway` |
| `sourceUrl` | the canonical URL, if it differs from the input |
| `actionItems` | tasks you extracted yourself (otherwise the organizer extracts them) |

## A minimal adapter

```ts
import type { ExtractedPayload, IngestionAdapter, RawIngestInput } from "./base-adapter";
import { AdapterDeclinedError } from "../errors";
import type { FetchLike } from "../http";

export function createMySiteAdapter(deps: { fetch: FetchLike }): IngestionAdapter {
  const id = "my-site";
  return {
    id,
    canHandle: (input: RawIngestInput) => !!input.url && /^https:\/\/my-site\.example\//.test(input.url),

    async extract(input: RawIngestInput): Promise<ExtractedPayload> {
      const res = await deps.fetch(input.url!);
      if (!res.ok) throw new AdapterDeclinedError(id, `HTTP ${res.status}`); // the next adapter tries
      const page = await res.json();
      return {
        type: "article",
        sourcePlatform: id,
        titleHint: page.title,
        contentMd: `# ${page.title}\n\n${page.body}`,
        metadata: { author: page.author },
      };
    },
  };
}
```

## Register it

Add it to `createDefaultRegistry` in
[packages/ai-core/src/adapters/index.ts](repo:packages/ai-core/src/adapters/index.ts) and give it a priority
in `ADAPTER_PRIORITY`. Higher priorities are tried first; the generic web article adapter (10) and the plain
note (0) are the last resort, so a site-specific adapter goes above them. The registry tries every adapter
whose `canHandle()` is true, in order:

- throw `AdapterDeclinedError` when this input is not for you after all, or the source refuses (the next
  candidate tries);
- throw `NotImplementedAdapterError` from a slot that is not built yet (see `adapters/future/`);
- any other error fails the capture with that error.

## Good practice

- Keep `canHandle()` cheap and exact. No network calls there.
- Do not call a model directly; take a `ModelRouter` in your dependencies and use the route of the task you
  need, so the user's routing applies. Never write a model id.
- Store files through the `StorageGateway` under `{user_id}/{item_id}.{ext}` (`input.itemId` is set before
  `extract` runs).
- Return Markdown that reads well in any editor; put structured facts into `metadata`.
- If the source has an external id (an ISBN, a video id), add it to the type's dedup keys in the type
  registry, so the same thing is never saved twice.
- Use the client's data when it has it (`transcript`, `clientHint`): servers in data centers are often
  blocked by the sites the user can read.

## Test it

Adapters are tested with vitest and fakes, without network: see `packages/ai-core/test/*.test.ts` (for
example `recipe.test.ts` or `youtube.test.ts`) and the shared helpers in `test/helpers.ts`. Run
`pnpm --filter @kortex/ai-core test`.

If the adapter introduces a new type, also follow [Add an item type](item-type.md).

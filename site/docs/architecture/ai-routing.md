---
title: AI routing
description: The multi-provider gateway, per-task routes, Auto mode, the model catalog and the embedding lock.
---

# AI routing

OpenKortex does not hardcode a model anywhere. It talks to up to three providers through one gateway and
lets each user decide, per task, which provider and model to use.

## Three providers

| Provider | Role |
| --- | --- |
| Anthropic (direct) | every intelligent text task: summaries, organizing, entity and task extraction, meeting coaching, digests, the copilot |
| OpenRouter | vision and OCR, embeddings, alternative language models; every request carries `provider.data_collection = "deny"` |
| Eden AI | speech-to-text, document parsing, OCR |

Optional direct keys (Deepgram, Groq, Jina, Firecrawl) can take over single jobs. Nothing may require them.

## Tasks and routes

The routing is stored per user in `kortex.user_settings.ai_routing_config`:

```json
{
  "summarize":      { "provider": "anthropic",  "model_id": null, "auto_mode": "cost_efficient" },
  "auto_organize":  { "provider": "anthropic",  "model_id": null, "auto_mode": "cost_efficient" },
  "chat_reasoning": { "provider": "anthropic",  "model_id": null, "auto_mode": "max_quality" },
  "meeting_coach":  { "provider": "anthropic",  "model_id": null, "auto_mode": "balanced" },
  "vision_ocr":     { "provider": "openrouter", "model_id": null },
  "audio_transcription": { "provider": "edenai", "model_id": null },
  "document_parsing":    { "provider": "edenai", "model_id": null },
  "embeddings":     { "provider": "openrouter", "model_id": null, "dimensions": 1536 }
}
```

`model_id: null` means **Auto**: the router picks a model from the catalog by `auto_mode`
(`cost_efficient`, `balanced` or `max_quality`). An exact `model_id` pins one. Types, Zod schemas, the
defaults and the helpers (`parseAiRouting`, `mergeAiRouting`, `resolveTaskRoute`) are in
[packages/db/src/routing.ts](repo:packages/db/src/routing.ts).

## The model catalog

Models are discovered from the providers' APIs and cached in `kortex.ai_model_catalog` (24 hours, written
only by the service role). `GET /api/models?provider=&task=&refresh=1` serves it to the settings page, which
offers Auto or an exact model per task and keeps only models that can serve the task.

## One router everywhere

`createUserModelRouter` in ai-core builds the router from the user's routing, the catalog and the embedding
lock. The web server, the Markdown sync and the MCP server use the same function, so a capture is processed
the same way wherever it arrives. Long-running processes use a live variant that reloads when the user
changes the routing (via Realtime) or the catalog refreshes.

## Embeddings: fixed size, pinned model

- Vectors are always **1536 dimensions** (`item_chunks.embedding vector(1536)`), enforced by a database
  check and by the schema. Only catalog models with 1536 dimensions may serve the embeddings route.
- The first process that embeds for a user writes `user_settings.embedding_lock` (provider, model,
  dimensions). From then on every writer and every search uses exactly that model, and each chunk records
  its model in `item_chunks.metadata.embedding_model`. The hybrid search compares only chunks of the locked
  model.
- Changing the model is an explicit re-embed: `pnpm --filter @kortex/md-sync reembed` does a dry run with a
  cost estimate; `-- --yes` rewrites every vector and then moves the lock. Search falls back to full text for
  items not yet rewritten.
- Changing the size needs a migration and a full re-embed.

## Search

`match_knowledge_hybrid` combines vector similarity and weighted full-text search with reciprocal rank
fusion. If no embedder is available or the call fails, search uses full text only and says so.

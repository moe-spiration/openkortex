---
title: AI providers
description: The three AI keys, which tasks each one covers, how models are chosen, and running without AI.
---

# AI providers

OpenKortex talks to at most three AI providers. One key is enough to start; each one covers different
tasks. Keys go into `selfhost/.env`, then `docker compose up -d`.

| Key | Used for |
| --- | --- |
| `ANTHROPIC_API_KEY` | text intelligence: summaries, tags, entities and tasks, the copilot and agent, weekly digests, meeting coaching |
| `OPENROUTER_API_KEY` | vision and OCR, embeddings (search by meaning), alternative language models. Every request carries `data_collection: deny`, so providers behind OpenRouter may not keep or train on your data. |
| `EDENAI_API_KEY` | speech-to-text, document parsing, OCR |

Optional direct keys (`DEEPGRAM_API_KEY`, `GROQ_API_KEY`, `JINA_API_KEY`, `FIRECRAWL_API_KEY`) can take over
single jobs such as live transcription or page reading. Nothing requires them. They and other web-app
settings go into `selfhost/.env.web`.

## Which model does what

No model is fixed in the code. For each task the settings (AI models & routing) hold a provider and either
an exact model or **Auto**. Auto picks from the provider's current model list by a mode: cost-efficient,
balanced or maximum quality. The defaults:

| Task | Provider | Auto mode |
| --- | --- | --- |
| summarize | Anthropic | cost-efficient |
| auto-organize | Anthropic | cost-efficient |
| chat and reasoning | Anthropic | maximum quality |
| meeting coach | Anthropic | balanced |
| vision and OCR | OpenRouter | |
| audio transcription | Eden AI | |
| document parsing | Eden AI | |
| embeddings | OpenRouter | (always 1536 dimensions) |

If the provider of a task has no key, the settings say so and the task does not run.

## Embeddings are pinned

The first time something is embedded, the embedding model is pinned for your account. Every later vector
and every search uses exactly that model, so search keeps working when catalogs change. Switching to
another embedding model means re-embedding all entries; see [AI routing](../architecture/ai-routing.md).

## Costs

Every model call is recorded with provider, task, model, tokens and an estimated cost. Each account has a
daily budget (2 EUR by default, Settings); when it is used up, AI features stop until midnight.

## Without any AI key

Capturing and writing work: entries are saved as you wrote them. Summaries, tags, search by meaning, the
copilot and the agent do not. `/api/readyz` answers `"ai":"none"` with a warning, and the inbox and the AI
settings say so too. Add a key later and run `docker compose up -d`.

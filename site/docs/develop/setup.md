---
title: Development setup
description: Clone, install, run the apps in watch mode, use mock data without a backend, and run the quality gate.
---

# Development setup

## Requirements

- Node 22 and pnpm (`corepack enable` installs the pinned version).
- Git.
- For the Windows app: Rust (MSVC toolchain) and the Visual Studio Build Tools.
- For the Android app: an Expo account for cloud builds, or Android Studio for local builds.
- For a real backend: Docker (the self-hosting stack) or any Supabase instance.

## Install and run

```bash
git clone https://github.com/moe-spiration/openkortex.git
cd openkortex
corepack enable
pnpm install
pnpm dev          # all apps and packages in watch mode (Turborepo)
```

Run one workspace with a filter, for example `pnpm --filter @kortex/web dev` (http://localhost:3000) or
`pnpm --filter @kortex/desktop dev` (a browser preview of the desktop app on http://localhost:3400).

## Mock mode: no backend needed

The web app runs with built-in sample data, no keys and no sign-in:

```bash
KORTEX_DATA_SOURCE=mock pnpm --filter @kortex/web dev
```

Without the two `NEXT_PUBLIC_SUPABASE_*` variables the app falls back to mock mode by itself. Mock mode saves
nothing. The [live demo](/home) on the website is exactly this mode, built into static files.

The other apps have previews as well: the desktop app's browser preview runs on a mock bridge, and the
extension has `pnpm --filter @kortex/extension preview` with an in-memory browser API.

## Against a real backend

The quickest backend is the self-hosting stack (see [Self-hosting](../install/index.md)). Put the values your
apps need into `apps/web/.env.local` (git-ignored); the names are in the root `.env.example`:

| Variable | For |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | sign-in and all workspace data (RLS as you) |
| `SUPABASE_SERVICE_ROLE_KEY` | server paths that act for a user (personal tokens, cron) |
| `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `EDENAI_API_KEY` | the AI pipeline (any one is enough to start) |
| `KORTEX_TIMEZONE` (optional) | "today" and item dates |

Database changes are migration files in `packages/db/supabase/migrations`; the self-hosting stack applies
them on start, and `packages/db` has scripts for applying them to another instance.

## The quality gate

```bash
pnpm check
```

runs typecheck, lint and tests in every workspace, the script tests, the i18n check and the vault
completeness check. It has to be green before a change is merged. Turborepo runs with `--concurrency=2`
and vitest with two thread workers, because more parallel workers fail on Windows. A pre-commit hook
(lefthook) runs typecheck and lint for the affected packages.

While you work, run only what you touched:

```bash
pnpm turbo run typecheck lint test --filter @kortex/web
pnpm --filter @kortex/ai-core test
```

## Building the apps

| App | Command | Output |
| --- | --- | --- |
| Web | `pnpm --filter @kortex/web build` | Next.js build (the Docker image builds it for you) |
| Extension | `pnpm --filter @kortex/extension build` (`build:firefox` for Firefox) | `apps/extension/.output/chrome-mv3` |
| Windows | `pnpm --filter @kortex/desktop tauri build` | NSIS installer under `src-tauri/target/release/bundle/nsis/` |
| Android | EAS build or `npx expo run:android` | APK |
| Website | `pnpm site:build` | `site/dist` (website, docs and live demo) |

Public release builds come only from the release pipeline of the public repository, never from a
developer's machine.

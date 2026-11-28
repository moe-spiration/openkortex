---
title: Contributing
description: How to propose a change, the contributor agreement, and what a good pull request looks like.
---

# Contributing

Thanks for helping. The short version is in [CONTRIBUTING.md](repo:CONTRIBUTING.md); this page adds context.

## Before you start

- For anything larger than a small fix, open an issue first and say what you plan. It saves both sides
  from work that cannot be merged.
- Security problems never go into issues; see [SECURITY.md](repo:SECURITY.md).

## Contributor agreement

Every contributor signs the [contributor license agreement](repo:CLA.md) once: the CLA check on your first
pull request asks you to post one sentence as a comment and records it. A pull request without it cannot be
merged. You keep the copyright in your contribution; the agreement keeps one clear owner of the rights,
which makes a hosted offering and future license decisions possible.

## A good pull request

- One topic per pull request.
- A description of what changed, why, and how you tested it.
- `pnpm check` green (see [Development setup](setup.md#the-quality-gate)).
- Every affected platform done, or a clear note why one is not affected.
- New texts in English through `@kortex/i18n`, with the German entry.
- Docs updated where the change is visible to users, operators or developers (see [Writing the docs](docs.md)).
- No secrets, no personal data, no real recordings in fixtures.

Workflows on pull requests from forks start only after a maintainer approves them and never see secrets.

## Ideas and bugs

Use the issue templates: *Bug report* for something broken, *Feature request* for an idea. Screenshots from
the [live demo](/home) are welcome; they show sample data only.

## Code of conduct

Be kind. The [code of conduct](repo:CODE_OF_CONDUCT.md) applies everywhere in this project.

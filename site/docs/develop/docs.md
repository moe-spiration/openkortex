---
title: Writing the docs
description: Where the documentation lives, how it is built, how to add a page, and when a change has to update it.
---

# Writing the docs

These pages are Markdown files in [site/docs](repo:site/docs/). The website build renders them into `/docs`
in the same look as the rest of the site. Because they live next to the code, a change and its
documentation go into the same pull request.

## When to update them

Update the matching page in the same pull request when a change

- adds, removes or changes something users see (a screen, a setting, a capture path, a shortcut),
- changes installation, configuration, environment variables, updates or backups,
- changes an API, an MCP tool or action, the vault format or the frontmatter,
- adds an item type, an ingestion adapter or another extension point,
- changes the architecture (a new service, a new table that matters, a new data flow).

Small fixes that change nothing visible need no docs change. When in doubt, add a sentence.

## Add or change a page

1. Write or edit `site/docs/<section>/<page>.md`. Every page starts with frontmatter:

   ```markdown
   ---
   title: Short page title
   description: One sentence for search results and link previews.
   status: planned        # optional: marks a page about something not built yet
   ---
   ```

2. List a new page in `site/docs/nav.json`, in the section and position where readers expect it. The build
   fails for a page that is missing there, and for an entry without a page.
3. Link other pages with relative links to their `.md` file (`[Capture](../user/capture.md#ways-in)`), and
   files in the repository with `repo:` (`[selfhost/README.md](repo:selfhost/README.md)`). The build fails
   on a link to a page that does not exist.
4. Preview: `node site/scripts/build.mjs --no-demo` writes the website and the docs to `site/dist` without
   building the demo, then `pnpm site:serve` serves them on http://localhost:4000/docs/.

## Markdown that works

Headings (`##` and `###` appear in the page's table of contents), paragraphs, lists (also nested), tables,
fenced code, block quotes, links, `inline code`, **bold** and *italics*. A block quote that starts with
`**Note:**`, `**Tip:**`, `**Warning:**` or `**Planned:**` becomes a callout. Raw HTML is not passed through.

## Style

- English, plain and short. Say what something does and how to use it.
- Describe what is built. Mark what is planned with `status: planned` or a `**Planned:**` callout.
- Write for one reader per section: users, operators (install), developers (architecture, develop) or
  plugin authors (extend).
- No personal data, no real names, no private server addresses or credentials. Use `example.com` addresses.
- Prefer a table over a long list when things have the same few properties.
- Diagrams are text in a code block, so they stay in the diff.

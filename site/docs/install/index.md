---
title: Self-hosting
description: Run OpenKortex on your own computer or server with one Docker Compose stack.
---

# Self-hosting

OpenKortex runs as one Docker Compose stack on your own machine or server. There is no hosted service: you
run it, you hold the data and the keys. This page is the short version; the complete guide with every
option is [selfhost/README.md](repo:selfhost/README.md) in the repository.

## What you need

- Docker with Compose v2 (Docker Desktop on Windows and macOS).
- About 4 GB of free memory for the first build, 2 GB afterwards, and 5 GB of disk.
- Node 22 for the setup script, or run the script through Docker.
- At least one AI key (see [AI providers](ai-providers.md)); OpenKortex also runs without one, with fewer
  features.
- To use it from your phone and other computers: a domain that points to the server, with ports 80 and 443
  open.

## Install

```bash
git clone https://github.com/moe-spiration/openkortex.git
cd openkortex

# 1. Write selfhost/.env: your address, your account, generated secrets.
node selfhost/init.mjs --url http://localhost:8000 --email you@example.com

# 2. Add at least one AI key to selfhost/.env
#    (ANTHROPIC_API_KEY, OPENROUTER_API_KEY, EDENAI_API_KEY).

# 3. Build and start. The first build takes several minutes.
cd selfhost
docker compose up -d --build
```

The script prints the password of your account once (or pass your own with `--password`). Open the address,
sign in with your email and that password, and you are in.

Check that everything is up:

```bash
docker compose ps                            # every service running or healthy; migrate and setup exited (0)
curl -fsS http://localhost:8000/api/readyz   # {"ok":true,…}
```

## Choose the address first

The address is built into the web app, so decide it before the first start.

| You want | `--url` |
| --- | --- |
| Try it on this computer | `http://localhost:8000` |
| Use it from phone and other computers | `https://kortex.example.com` (Caddy gets the certificate by itself) |
| You already run a reverse proxy (Traefik, nginx, a tunnel) | `https://kortex.example.com --behind-proxy` |
| Home network without a domain | `http://192.168.1.20:8000` (works with limits: no microphone, no MCP) |

## What runs

| Service | What it is |
| --- | --- |
| `web` | the web app, and the API for every other app |
| `mcp` | the MCP server for Claude and other agents |
| `db`, `auth`, `rest`, `realtime`, `storage` | Supabase: Postgres with pgvector, sign-in, REST API, live updates, file storage |
| `gateway` | Caddy: all of the above behind one address, with https |
| `migrate`, `setup` | run once per start: database schema, your account |
| `cron` | hourly jobs: weekly digests, standing orders, watched pages |

Only the gateway publishes a port. Nothing leaves the machine except the calls to the AI providers you
configure. How the pieces fit together is in [Architecture](../architecture/overview.md).

## Next

- [Install the apps](apps.md) and point them at your address.
- [Connect AI agents](agents.md) over MCP.
- [Operations](operations.md): more users, updates, backups, troubleshooting.

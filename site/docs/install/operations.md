---
title: Operations
description: More users, updates, backup and restore, logs, and the usual problems with their fixes.
---

# Operations

All commands run in the `selfhost` folder of your checkout.

## More than one user

OpenKortex is invite-only: an account can use it only when an owner or admin has put its email on the list
under Settings, Access. The invited person then creates an account with that email on the sign-in page.

> **Warning:** Without a mail server, new accounts are confirmed at once. On a public address that means
> whoever signs up first with an invited email gets the invitation. Before you invite people, set up SMTP in
> `selfhost/.env` (`SMTP_*`), set `ENABLE_EMAIL_AUTOCONFIRM=false` and run `docker compose up -d`.

## Update

```bash
git pull
cd selfhost
docker compose up -d --build
```

`migrate` applies new database migrations before the app starts. Your data lives in Docker volumes and is
not touched by a rebuild.

## Backup and restore

Everything worth keeping is in two volumes (`kortex_db-data`, `kortex_storage-data`) and in `selfhost/.env`.
Keep a copy of `.env`: without its secrets a restored database cannot be read by the services.

```bash
# database
docker compose exec -T db pg_dumpall -U postgres | gzip > kortex-db-$(date +%F).sql.gz
# uploaded files
docker run --rm -v kortex_storage-data:/data:ro -v "$PWD:/backup" alpine \
  tar czf /backup/kortex-files-$(date +%F).tar.gz -C /data .
```

To restore on a fresh installation: copy `.env` back, start only the database (`docker compose up -d db`),
load the dump (`gunzip -c kortex-db-….sql.gz | docker compose exec -T db psql -U postgres`), unpack the files
into the storage volume, then `docker compose up -d`.

Your Markdown folder is a second, independent copy of every entry's text.

## Logs, stop, remove

```bash
docker compose logs -f web          # or auth, rest, migrate, setup, gateway, mcp, cron
docker compose down                 # stop, keep data
docker compose down -v              # stop and DELETE all data of this installation
```

## Health checks

- `GET /api/readyz` on the web app: `{"ok":true}` when the database answers and the configuration is
  complete; a 503 lists what is missing by name.
- `GET /healthz` on the MCP server.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| `setup` exited with an error | `docker compose logs setup` says why, usually a password shorter than 8 characters |
| Sign-in works, then "No access" | the account is not on the access list; the owner from `.env` always is |
| `/api/readyz` answers 503 | the answer names what is missing, or says the database does not answer |
| Build fails with `SELF_SIGNED_CERT_IN_CHAIN` | a company proxy replaces certificates: add its CA certificate to the two Dockerfiles and set `NODE_EXTRA_CA_CERTS` |
| `toomanyrequests` while pulling images | Docker Hub limits anonymous pulls: `docker login`, wait, or set a registry mirror |
| Certificate errors on a domain | the domain must point to this server and ports 80 and 443 must reach it; see `docker compose logs gateway` |
| Port already in use | pick another port in the address on a fresh installation, or change `KORTEX_URL`, `KORTEX_SITE_ADDRESS` and `KORTEX_HTTP_PORT` in `.env` and rebuild |

More detail on every point is in [selfhost/README.md](repo:selfhost/README.md).

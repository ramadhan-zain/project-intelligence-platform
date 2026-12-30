# Deployment runbook

Production runs as Docker Compose on one host (D-002) behind Caddy with automatic TLS (OQ-024).
Rollback and hotfix: [`RELEASE.md`](RELEASE.md). Incidents: [`OPERATIONS.md`](OPERATIONS.md).
Commands run on the production host as a non-root user in the `docker` group, from `/opt/pip` unless noted.

## 0. What you need

* A Linux VM (Ubuntu 24.04 LTS or similar), 2 vCPU, 4 GB RAM, 40 GB disk minimum (sized for OQ-003 targets).
* A DNS name pointing at the VM (A / AAAA record); ports 80 and 443 open inbound, 22 for administration.
* Read access to the images `ghcr.io/ramadhan-zain/pip-{api,worker,mcp,web}` (public repository → public
  packages, or a GitHub token with `read:packages`).
* For Git sync: the GitHub App id, private key and webhook secret (T-040; T-003 uses documented example payloads, OQ-136).
* The release to deploy, e.g. `v0.1.0`.

## 1. Base system

```sh
sudo apt-get update && sudo apt-get -y upgrade
curl -fsSL https://get.docker.com | sudo sh          # Docker Engine + compose plugin
sudo usermod -aG docker "$USER" && newgrp docker
sudo timedatectl set-timezone UTC
sudo ufw allow 22,80,443/tcp && sudo ufw --force enable
```

## 2. Code and runtime files

Only the infra files are needed on the host, not the source:

```sh
sudo mkdir -p /opt/pip && sudo chown "$USER" /opt/pip && cd /opt/pip
git clone --depth 1 --branch v0.1.0 https://github.com/ramadhan-zain/project-intelligence-platform.git src
cp -r src/infra/prod src/infra/caddy . && mkdir -p backup
```

Result: `/opt/pip/prod/stack.yml`, `/opt/pip/caddy/Caddyfile`, `/opt/pip/backup/`.

## 3. Secrets and configuration

```sh
cd /opt/pip/prod
cp ../src/.env.example .env && chmod 600 .env
```

Edit `.env`:

| Variable | Value |
|---|---|
| `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` | `openssl rand -hex 24` each (owner role; app role `pip_app`) |
| `PUBLIC_URL` | `https://` + `SITE_ADDRESS` |
| `SESSION_SECRET`, `SECRETS_ENCRYPTION_KEY` | `openssl rand -hex 32` each; keep a copy of `SECRETS_ENCRYPTION_KEY` in the password manager — without it encrypted integration secrets are lost |
| `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_WEBHOOK_SECRET` | from the GitHub App settings (`docs/integrations/github.md`); the private key on one line with `\n` for newlines. Without the webhook secret `/api/webhooks/github` is not served; without the App id and key the worker cannot read repositories. Leave `GITHUB_API_URL` empty |
| `GITLAB_WEBHOOK_SECRET`, `GITLAB_TOKEN`, `GITLAB_API_URL` | optional, for GitLab repositories (`docs/integrations/gitlab.md`): the secret token set on the GitLab webhooks, an access token with `read_api` the worker reads repositories with, and `https://<host>/api/v4` for a self-managed instance (empty = gitlab.com). Without the secret `/api/webhooks/gitlab` is not served; without the token the worker cannot read GitLab repositories |
| `SMTP_URL`, `MAIL_FROM` | SMTP server URL (e.g. `smtps://user:change-me@smtp.example.org:465`) and sender address for invitation and password-reset e-mails. Without `SMTP_URL` nothing is sent; admins copy invitation links from the API response instead |
| `PIP_VERSION` | the release, e.g. `v0.1.0` (never `latest`) |
| `PIP_IMAGE_REGISTRY` | `ghcr.io/ramadhan-zain` |
| `SITE_ADDRESS` | the DNS name, e.g. `pip.example.org` |
| `RETENTION_*` | optional; empty keeps OQ-023's periods (raw payloads 180 days, audit 2 years, sync runs 180 days). `RETENTION_DRY_RUN=true` makes the daily 03:30 UTC job only log what it would drop (OQ-135) |

Leave `DATABASE_URL` / `REDIS_URL` as they are: the stack overrides them with the internal service names.

## 4. Start the stack

```sh
cd /opt/pip/prod
docker compose -f stack.yml pull
docker compose -f stack.yml up -d --wait
docker compose -f stack.yml ps            # every service "healthy"
```

The one-shot `migrate` service (the API image running `node dist/migrate.js`) creates or updates the app role and
applies pending migrations as the owner before `api` and `worker` start; `up --wait` fails if it fails, and
`docker compose -f stack.yml logs migrate` says why. It shows as exited (0) in `ps` (T-111).

## 5. Per-integration setup

**GitHub App** (T-040): App settings → Webhook URL `https://$SITE_ADDRESS/api/webhooks/github`, secret =
`GITHUB_WEBHOOK_SECRET`; permissions and events as `docs/fsd/github-integration.md`. Install the App on the
repositories to connect (after registering them in the project). Redeliver one webhook from the App's "Advanced"
page: it answers `202`; a push appears on the project timeline.

**Claude Code / MCP clients** (T-063): users create an API token (`POST /api/tokens`, no screen yet) and add
`https://$SITE_ADDRESS/mcp` as an MCP server with that token (`docs/integrations/mcp.md`). Check:
`curl -si -X POST https://$SITE_ADDRESS/mcp` answers `401` with `WWW-Authenticate: Bearer`.

## 6. Hand-over

Record in the operations log: version deployed, date, host, who deployed, backup location, where the
`.env` copy and `SECRETS_ENCRYPTION_KEY` are kept.

## 7. Acceptance checks on site

1. `curl -sI https://$SITE_ADDRESS/health` → `200`, `X-Release-Version` equals `PIP_VERSION`, body shows
   `postgres: up`, `redis: up`.
2. `https://$SITE_ADDRESS/` loads the dashboard over valid TLS.
3. Run the UAT sections in `docs/uat/UAT.md` that apply to this release.

## 8. Upgrade

1. Backup first (§10). Note the backup file name.
2. Note the running version (`X-Release-Version`) — the rollback target.
3. Read the release's **Deployment** section in `CHANGELOG.md` and do what it says.
4. Set `PIP_VERSION=vX.Y.Z` in `/opt/pip/prod/.env`; refresh infra files if they changed:
   `git -C ../src fetch --depth 1 origin tag vX.Y.Z && git -C ../src checkout vX.Y.Z && cp ../src/infra/caddy/Caddyfile ../caddy/ && cp ../src/infra/prod/stack.yml .`
5. `docker compose -f stack.yml pull && docker compose -f stack.yml up -d --wait`
6. Migrations run by themselves (`migrate` service) before the apps start; repeat §7 checks 1–2.

On failure: `RELEASE.md` §4 Rollback.

## 9. Secret rotation

| Secret | How |
|---|---|
| `POSTGRES_PASSWORD` | `docker compose exec postgres psql -U pip -c "ALTER USER pip PASSWORD '<new>'"`, update `.env`, `up -d` |
| `SESSION_SECRET` | change in `.env`, `up -d api` — all users are signed out |
| `SECRETS_ENCRYPTION_KEY` | move the old key to `SECRETS_ENCRYPTION_PREVIOUS_KEYS`, set a new `SECRETS_ENCRYPTION_KEY` (`openssl rand -hex 32`), restart `api worker`; run `make db-rotate-secrets` until it reports `0 left`; then remove the old key and restart again (OQ-046) |
| `GITHUB_WEBHOOK_SECRET` | set new value in the App settings and `.env` at the same time, `up -d api`; redeliver failed deliveries |
| GitHub App private key | generate a new key in the App settings, update `.env`, `up -d api worker`, delete the old key in GitHub |
| API / integration tokens | users and admins revoke and recreate them in the dashboard |

## 10. Backup

Nightly logical backup (cron on the host; restore drill in T-114):

```sh
# /etc/cron.d/pip-backup
15 2 * * * <deploy-user> cd /opt/pip/prod && docker compose -f stack.yml exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -Fc "$POSTGRES_DB"' > ../backup/pip-$(date +\%F).dump && find ../backup -name 'pip-*.dump' -mtime +14 -delete
```

Copy `/opt/pip/backup/` off the host daily (provider snapshot or `rsync` to another machine).
Restore:

```sh
docker compose -f stack.yml stop api worker mcp web
docker compose -f stack.yml exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < ../backup/pip-YYYY-MM-DD.dump
docker compose -f stack.yml up -d --wait
```

Redis holds only queues (NFR-2); it is not backed up. After a restore, the recovery job re-enqueues stored
events without a sync result (T-055).

## 11. Log archive

Container logs rotate at 20 MB × 5 files per service (`stack.yml`). For longer keeping, a daily cron:
`docker compose -f stack.yml logs --since 24h --no-color | gzip > ../backup/logs-$(date +%F).gz`, pruned
after 30 days.

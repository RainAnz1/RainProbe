<div align="center">

# RainProbe

[简体中文](README.md) · **English**

**Self-hosted monitoring for server uptime, latency, and SSL/TLS certificates**

[![CI](https://github.com/RainAnz1/RainProbe/actions/workflows/ci.yml/badge.svg)](https://github.com/RainAnz1/RainProbe/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D22-339933?logo=node.js&logoColor=white)](package.json)
[![Docker Compose](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)](docker-compose.yml)

[Features](#features) · [Quick start](#quick-start) · [Configuration](#configuration) · [API](#api) · [Development](#local-development)

</div>

RainProbe checks servers and websites from your own host. It tracks reachability and response time, warns you about certificate problems, and records outages and recoveries. It runs with SQLite by default and also supports PostgreSQL.

## Features

- **Availability and latency.** Run TCP, ICMP, and HTTP(S) checks against domains and IPv4 or IPv6 addresses. Set per-target timeouts, retry counts, and recovery thresholds. HTTP checks support custom paths, `GET` or `HEAD`, expected status ranges, and an optional `Host` header.
- **SSL/TLS monitoring.** Check expiry, hostname matching, certificate chain trust, and self-signed certificates. Inspect SANs, SHA-256 fingerprints, and chain summaries. Send expiry alerts at 30, 14, 7, 3, and 1 day.
- **Alerting.** Send alerts through Telegram, SMTP, webhooks with optional signing, or Feishu group bots. Each channel deduplicates alerts and retries failures independently. Configure quiet hours, maintenance windows, and escalation for ongoing outages.
- **Monitoring dashboard.** Review incident history and latency charts for the last 24 hours, 7 days, or 30 days. Organize targets with tags and import or export configurations as JSON. The system page shows the app version, worker heartbeat, and scheduled job status.
- **Optional public status page.** Publish selected targets under public names, arrange them into groups, and control whether visitors see latency or individual addresses.

## Architecture

A Next.js web process serves the dashboard and REST API. A separate Node.js worker schedules checks, evaluates incidents, and sends alerts. Both processes share a SQLite database in WAL mode or connect to the same PostgreSQL database. The standard Linux Compose setup binds the web service to `127.0.0.1:3000` and uses Caddy as the public reverse proxy.

## Quick start

### Deploy on Linux with Docker Compose

```bash
git clone https://github.com/RainAnz1/RainProbe.git
cd RainProbe
cp .env.example .env
openssl rand -hex 32
```

Set `ADMIN_TOKEN` in `.env` to the value printed by OpenSSL. Use it as the password for the default `admin` account. Keep `AUTH_ENABLED=true` on public or shared networks. When authentication is enabled, an empty token locks the admin dashboard.

For HTTPS, point a DNS record at the host and set `DOMAIN` in `.env` to that hostname. Caddy obtains and renews the certificate. The default `DOMAIN=:80` serves plain HTTP.

```bash
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

Open the configured hostname, or the host's IP if you kept the HTTP default. Sign in and add a target. Compose stores SQLite and runtime settings in `./data`. Keep this directory mounted across upgrades. IPv6-only checks require working IPv6 connectivity on the host.

### Deploy an offline image on an x86-64 NAS or LAN host

1. Run the [CI workflow](https://github.com/RainAnz1/RainProbe/actions/workflows/ci.yml) manually on `main` and download the `rainprobe-linux-amd64` artifact.
2. Copy both artifact files, [docker-compose.yml](docker-compose.yml), [deploy/compose.nas.yml](deploy/compose.nas.yml), and [.env.example](.env.example) to the host. Keep `deploy/compose.nas.yml` under `deploy/` and copy `.env.example` to `.env`.
3. Set `GIT_COMMIT` to the first 12 characters of the workflow run's commit SHA. Set `NAS_BIND_IP` to the host's private LAN IPv4 address and optionally set `NAS_BIND_PORT` (default `8765`). The web service binds directly to that address. Keep the port on your trusted LAN or VPN.

```bash
sha256sum -c rainprobe-linux-amd64.sha256
docker load -i rainprobe-linux-amd64.tar.gz
docker compose -p rainprobe -f docker-compose.yml -f deploy/compose.nas.yml up -d --no-build --pull never
```

## Configuration

| Variable | Purpose |
| --- | --- |
| `DATABASE_TYPE`, `DATABASE_URL` | SQLite is the default. Set `DATABASE_TYPE=postgres` and provide a connection URL to use PostgreSQL. [PostgreSQL setup and migration](docs/postgres.md) |
| `DATA_DIR` | Storage directory for SQLite and runtime settings. The default for local development is `./data`. |
| `AUTH_ENABLED`, `ADMIN_USERNAME`, `ADMIN_TOKEN` | Control administrator login. Set `AUTH_ENABLED=false` only on a trusted private network where every visitor can manage the instance. |
| `DOMAIN`, `TZ` | Set the Caddy site address and the time zone used for scheduled checks and quiet hours. |
| `ALERT_ESCALATION_STEPS` | Set escalation times in minutes. The default is `30,120,360`. An explicitly empty value disables global escalation. |
| `ALERT_BOT_URL`, `ALERT_BOT_SECRET`, `ALERT_BOT_PULL_TOKEN` | Configure push notifications with optional signing and token-protected polling for external bots. [Notification integration guide](docs/integrations.md) |

See [.env.example](.env.example) for channel credentials, login rate limits, session settings, and token rotation.

### Checks and alerts

- In **System** (`/system`), set the availability check interval from 1 to 1,440 minutes. The default is 5 minutes. A failed round can trigger an outage alert, while a round that succeeds after a retry can trigger an instability alert. A target recovers after its configured number of consecutive checks succeed without retries.
- In **Alerts** (`/alerts`), review delivery results and send test notifications. You can save a Feishu group bot webhook and optional signing secret in the dashboard. These settings take precedence over the corresponding environment variables.
- Set `ALERT_PANEL_URL` to a dashboard URL that group members can reach to add a diagnostic link to Feishu alerts. Cards include an incident ID to link outage, escalation, and recovery messages.

A separate [Feishu gateway](services/feishu-gateway/README.md) can route alerts from RainProbe, Prometheus Alertmanager, Grafana Alerting, and Sentry to multiple groups.

### Publish a status page

In **System** (`/system`), open the public status page settings. Give each target a public name, mark it for publication, and enable the page. Administrator authentication must be configured. Share `/status` or use the compatible `/show` URL. Both return `404` while publication is disabled.

Visitors can filter and collapse groups and inspect the daily status bars for the last 30 days. Each bar can show uptime, average latency, P95 latency, and an hourly latency trend for that day. Administrators can hide latency globally. A target's domain or IP appears only when address display is enabled for both the page and the target. Both address switches default to off.

## API

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health`, `/api/health/live`, `/api/health/ready` | Overall health, liveness, and readiness |
| `GET /api/auth/session`, `POST /api/auth/login`, `DELETE /api/auth/login` | Inspect, start, or end an administrator session |
| `GET /api/overview`, `GET /api/targets` | Read the dashboard summary or list monitored targets |
| `POST /api/targets`, `PATCH /api/targets/:id`, `DELETE /api/targets/:id` | Create, update, or delete a target |
| `POST /api/targets/:id/check` | Run an immediate check |
| `GET /api/targets/:id/probes` | Query latency history. Set `range` to `24h`, `7d`, or `30d`. |
| `GET /api/targets/:id/ssl`, `GET /api/targets/:id/incidents` | Read certificate snapshots or incident history |
| `POST /api/targets/batch`, `POST /api/targets/import`, `GET /api/targets/export` | Perform bulk operations or import and export target configurations |
| `GET /api/tags`, `POST /api/tags`, `PATCH /api/tags/:id`, `DELETE /api/tags/:id` | List and manage tags |
| `GET /api/admin/probe-settings`, `PUT /api/admin/probe-settings` | Read or update the check interval |
| `PUT /api/admin/show` | Update publication, group order, or target visibility |
| `GET /api/admin/alerts`, `POST /api/admin/alerts` | Read delivery history or send a test notification |
| `GET /api/admin/alerts/feishu`, `PUT /api/admin/alerts/feishu`, `DELETE /api/admin/alerts/feishu` | Read redacted status, save credentials, or clear the dashboard's Feishu settings |
| `GET /api/admin/security-audit` | Read recent security audit records |
| `GET /api/integrations/notifications` | Poll structured notifications with a cursor and the separate `ALERT_BOT_PULL_TOKEN` credential |

When authentication is enabled, scripts can use `Authorization: Bearer <ADMIN_TOKEN>` for administrator endpoints. The notification polling endpoint uses its own credential and returns `404` when that credential has not been configured. [Access control and token rotation](docs/security.md)

## Local development

Use Node.js 22 or newer. ICMP checks require the system `ping` command.

```bash
npm ci
cp .env.example .env
```

Set `ADMIN_TOKEN` in `.env`, run `npm run dev`, and sign in at `http://localhost:3000`. Start the worker in a second terminal so that checks run in the background. The command loads the same `.env` file as the web server.

```bash
node --env-file=.env --import tsx worker/index.ts
```

```bash
npm run typecheck
npm run lint
npm test
npm run build
```

## Further reading

- [Access control, rate limiting, and token rotation](docs/security.md)
- [Alert channels, maintenance windows, and escalation](docs/alerts.md)
- [Structured push and pull notifications](docs/integrations.md)
- [PostgreSQL configuration and SQLite migration](docs/postgres.md)
- [Feishu alert gateway](services/feishu-gateway/README.md)
- [Roadmap](docs/roadmap.md) and [development history](docs/development-plan.md)

## Contributing and license

Issues and pull requests are welcome. Read the [contribution guidelines](CONTRIBUTING.md), [code of conduct](CODE_OF_CONDUCT.md), and [security reporting policy](SECURITY.md).

RainProbe is licensed under the [MIT License](LICENSE).

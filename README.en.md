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
- **Alerting.** Send alerts through Telegram, SMTP, webhooks with optional signing, or Feishu group bots. Each channel deduplicates alerts and retries ongoing failures independently. Recovery and test notifications are sent once. Configure quiet hours, maintenance windows, and escalation for ongoing outages.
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
| `ALERT_ESCALATION_STEPS` | Set escalation times in minutes. The default is `30,120,360`. An explicitly empty value disables inherited escalations. Per-target overrides still apply. Recreate both web and worker containers to apply environment changes. |
| `ALERT_BOT_URL`, `ALERT_BOT_SECRET`, `ALERT_BOT_PULL_TOKEN` | Configure push notifications with optional signing and token-protected polling for external bots. [Notification integration guide](docs/integrations.md) |

See [.env.example](.env.example) for channel credentials, login rate limits, session settings, and token rotation.

### Checks and alerts

- Filter current HTTP failures by **HTTP 4xx** or **HTTP 5xx**. The dashboard and active incidents show the latest failed response, such as `HTTP 502 · 5xx`. Target details group failures by status family and show counts and last occurrence for each code. The configured status range determines success. Only the final attempt of each failed check counts. A successful retry stays in the retry metric.
- Search the dashboard by address and port, such as `api.example.com:443` or `[2001:db8::1]:443`, or by a custom Host header. Names, hosts and tags still support partial matches.
- Select **证书需关注** to find enabled targets with a certificate error or at most 30 days left. Open the certificate status to inspect the latest check. If TLS fails, a separate section shows the last certificate retrieved under the same configuration. When the fingerprint differs from the previous retrieval, expand the technical details to compare both SHA-256 fingerprints. Different servers can present different certificates.
- Paste an HTTP(S) URL in the host field and choose to fill in the scheme, port, and request path. Remove sensitive query parameters before saving. You can also split a host and port such as `[2001:db8::1]:443` without changing the check method. The HTTP Host override also determines the certificate hostname. ICMP checks ignore the port. The form leaves certificate monitoring off for new ICMP targets unless selected. Certificate checks use the configured port independently.
- Daily quiet hours follow the deployment time zone (`TZ`). Enter one-time maintenance deadlines in Beijing time (UTC+8). The API still takes Unix seconds.
- In **System** (`/system`), set the availability check interval from 1 to 1,440 minutes. The default is 5 minutes. A failed round can trigger an outage alert, while a round that succeeds after a retry can trigger an instability alert. A target recovers after its configured number of consecutive checks succeed without retries.
- The dashboard shows recovery progress until the incident closes. After three check intervals without new samples, the dashboard and public page mark the data as stale and hide the old latency. Check `/system#scheduler` for the worker heartbeat and overdue jobs. Disabling a target closes its incidents without sending a recovery message.
- Changing the host or re-enabling a target starts a fresh set of checks. The current state uses only samples for the active configuration. Uptime and latency history still include earlier samples for the same target. Changes to the certificate endpoint trigger a new check during the next five-minute scan.
- Dashboard refreshes pause in hidden tabs and resume when visible. Background checks continue. The latency chart breaks the line where a gap clearly exceeds three current check intervals. Missing samples do not count as failures.
- In **Alerts** (`/alerts`), match Feishu deliveries to incident IDs, review retries, open target diagnostics, or send a test notification. Clearing the dashboard settings may switch delivery to a different group configured through environment variables. Saving with a blank signing secret disables signing.
- Set `ALERT_PANEL_URL` to a dashboard URL that group members can reach to add a diagnostic link to Feishu alerts. Cards include an incident ID to link outage, escalation, and recovery messages.
- Paste an ID such as `#123` into **Incidents** or follow the incident number from target details or Feishu deliveries. The dashboard shows up to 20 recent notifications for that incident and up to 100 delivery attempts across them, including channel, time and result.

A separate [Feishu gateway](services/feishu-gateway/README.md) can route alerts from RainProbe, Prometheus Alertmanager, Grafana Alerting, and Sentry to multiple groups.

### Find intermittent problems

Sort the dashboard by lowest first-attempt success rate, lowest availability, or highest average latency over the last 24 hours. If 15 of 100 checks only succeed on retry, availability can reach 100% while first-attempt success is 85%. Open a target to see the last 24 hours, 7 days, or 30 days. The timeline distinguishes failures, successful retries, direct successes, and missing samples. Expand the failure breakdown for counts and last occurrences. Open connection incidents show the latest status separately from the original error.

Percentages use recorded local checks, including manual checks saved to history. Gaps do not count toward the totals. Older records without retry information count as zero retries. Latency statistics use the final successful attempt of each timed check. P95 uses the nearest rank on raw samples. TCP measures connection time, HTTP measures time to response headers including redirects, and ICMP measures round-trip time.

### Publish a status page

In **System** (`/system`), open the public status page settings. Give each target a public name, mark it for publication, and enable the page. Administrator authentication must be configured. Share `/status` or use the compatible `/show` URL. Both return `404` while publication is disabled.

The status banner, last check time, and availability summary follow the selected group. Each daily status bar can show uptime, average latency, P95 latency, and an hourly latency trend for that day. Administrators can hide latency globally. A target's domain or IP appears only when address display is enabled for both the page and the target. Both address switches default to off.

## API

**Back up the database before upgrading.** SQLite and PostgreSQL automatically migrate to schema v20 on startup. Version 19 starts existing targets and samples at revision zero. Version 20 restores missing links to existing primary tags and widens PostgreSQL certificate dates to 64-bit integers. Allow time for the table lock on large certificate histories. Upgrade the web and worker processes together. Restore the pre-upgrade backup if you roll back to an older release. No new environment variables are required.

- The dashboard route `/incidents?id=123` and certificate comparison use existing records and require no additional migration or configuration. Delivery records in `GET /api/admin/alerts` include `incidentAvailable` to indicate whether the linked incident still exists. The original `incidentId` is retained. `GET /api/targets/:id/ssl` still returns the latest 90 checks across configurations.
- The target list keeps the original `status` field. Use `monitoringStatus` for the current state and `recoveryCount` for progress. The summary counts `recovering`, `stale`, and `disabled` separately from `up`, `down`, `degraded`, and `pending`. All seven counts add up to `total`.
- `GET /api/targets` includes `lastHttpStatus` for a failed check with an unexpected HTTP response, otherwise `null`. Use it with `monitoringStatus: "down"` for current failures. In `GET /api/targets/:id/probes`, `quality.httpFailures` groups these checks by `status`, with `count` and `lastAt` in Unix seconds. The existing `http_status` aggregate includes them and errors without a code, such as a redirect limit.
- Overall health reports `degraded` (HTTP 200) while waiting for the first heartbeat or when jobs fail or run overdue. New SSL alert keys include the incident ID so a recurrence within ten days can trigger its own notification. Deduplicate using the complete [notification ID](docs/integrations.md#id-的去重语义).
- Changing a host hides its address on the public page. The alias and group remain. For stale edit protection on `PUT /api/admin/show`, send `expectedHost`, an explicit `published` flag, and `expectedDisplay` containing the previous `alias`, `published`, `showAddress`, and `groupId`. Use `null` for the first save. Group edits can include the previous `expectedGroups` list. Conflicts return HTTP 409.
- For target creation, edits, and bulk `setTags`, optional `expectedTagNames` must match the order of distinct `tagIds`. A renamed or deleted tag cancels the write with HTTP 409 and `STALE_TAG`. Stale target edits return `STALE_TARGET`.
- Bulk tag changes replace all existing tags. Pass `tagIds: []` to clear them. Missing targets or tags cancel the entire tag update. Bulk enable counts only targets that changed from disabled to enabled.
- The dashboard sends `settingsRevisions` alongside `ids` in bulk actions. These arrays match by position. A changed or missing target cancels the entire action with HTTP 409. Older clients may omit the revisions. Bulk enable and disable submit only targets whose state will change.
- For tag renames and deletions, optionally include both `expectedName` and `expectedTargetCount` in the JSON body. A missing counterpart returns HTTP 400. A changed name or count returns HTTP 409 with `STALE_TAG`. Changes to membership that preserve the count do not trigger a conflict.
- Target creation, editing, and import accept an optional decimal port from 1 to 65535. Use full IPv4 addresses without leading zeros. For HTTP or certificate checks, `httpHostHeader` accepts a hostname or bracketed IPv6 address and an optional port. Omit the scheme, path, and credentials.
- `GET /api/targets` includes `quality24h` per target with `total`, `failed`, `retried` (checks that succeeded after a retry), `firstTryPct`, and `avgLatencyMs`. Availability remains in `uptime24h`.
- `GET /api/targets/:id/probes` retains `uptime` and `series` and adds `probeRevision`, `scope`, and `quality`. The default scope, `all`, includes earlier configurations. Use `scope=current` to limit all metrics and the chart to the current probe revision. Timeout and retry changes preserve that revision. Other scopes return HTTP 400.
- `quality` also includes `direct`, `latencySamples`, `p50Ms` (median), `p95Ms`, `failures` by kind with counts and last occurrences, `hasEarlierSettings`, and `periods`. Each period starts at `start` in Unix seconds, spans `periodSeconds`, and contains `total`, `retried`, and `failed`. Both the full range and each period include `maxLatencyMs` and `maxLatencyAt`, the start time of the slowest successful check. Ties use the most recent occurrence. Percentages range from 0 to 100. Metrics without samples are `null`.
- When editing a target, include the original `settingsRevision` in the PATCH body to prevent overwriting a newer edit. The dashboard does this automatically. A stale edit returns HTTP 409.
- Manual checks and single-target deletion also accept the optional query parameter `settingsRevision`. The detail page sends the version it displayed. If it has changed, the server returns HTTP 409 before starting the check or deleting the target.
- If PostgreSQL migrations fail at startup, readiness and overall health return HTTP 503. Fix the cause and restart both the web and worker processes. See the [PostgreSQL guide](docs/postgres.md).

### Moving target configurations

Export uses the checked targets first, then the filtered list, or all targets when no filter is active. Files contain host addresses and HTTP settings. **Imports always create new targets.** If some fail, download the failed entries, correct them, and import only that file. If the request is interrupted or returns HTTP 503, check the target list before trying again.

- `GET /api/targets/export` exports all targets by default. Use `?ids=1,3` to request up to 500 specific targets. Invalid selections return HTTP 400. Missing targets return HTTP 409.
- `POST /api/targets/import` accepts a version 1 export, an object containing `targets`, or an array of 1–500 targets. Each target and its tags are saved together. Tags use names, with the primary tag first and a limit of 20 distinct names per target. Source database IDs are ignored.
- HTTP 201 indicates complete success. HTTP 207 indicates one or more failures. Check `created`, `failed`, and `results` for the zero-based input `index` with either the new `id` or an `error` per entry.

### Endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health`, `/api/health/live`, `/api/health/ready` | Overall health, liveness, and readiness |
| `GET /api/auth/session`, `POST /api/auth/login`, `DELETE /api/auth/login` | Inspect, start, or end an administrator session |
| `GET /api/overview`, `GET /api/targets` | Read the dashboard summary or list monitored targets |
| `POST /api/targets`, `PATCH /api/targets/:id`, `DELETE /api/targets/:id` | Create, update, or delete a target |
| `POST /api/targets/:id/check` | Run an availability check. Checks on disabled targets are diagnostic only. A target change during a check returns HTTP 409. |
| `GET /api/targets/:id/probes` | Query service quality, failure categories, and latency history. Set `range` to `24h`, `7d`, or `30d`. |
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

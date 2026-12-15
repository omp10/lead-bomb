# Appzeto AI

Install on a server with one command: `sudo ./install.sh` (see [docs/deploy.md](docs/deploy.md)).

Autonomous, agentic sales and business-development platform for [Appzeto](https://appzeto.com). It discovers businesses with real buying intent, researches and audits their websites, matches them to Appzeto's products, qualifies them, talks to them, and books meetings for the sales team, inside strict cost, safety and compliance limits.

> **Status: all 9 stages done (foundation, AI core, discovery + research, website audits, matching + qualification, conversations, meetings, dashboard, hardening + deploy).** API, database, auth, worker runtime, OpenAI layer with budgets and usage tracking, tool registry, knowledge base, campaigns, lead discovery (Brave / Google Places), safe website crawling with Playwright, company research, manual leads, CSV import, and website audits (speed, SEO, accessibility, mobile, conversion, security basics; HTML/PDF report), offering matching and evidence-backed qualification with deterministic scoring, human overrides and HOT-lead notifications, and compliant email/WhatsApp conversations (approval-first outreach, follow-ups, AI replies with escalation, human takeover, unsubscribe and suppression), and meeting booking (free slots from Google Calendar, booking with a Meet link only after the prospect picks a time, reschedules, reminders, AI briefings) all work, operated from an admin dashboard (overview, inbox, approvals, meetings, leads, campaigns, catalogue, knowledge, agents, usage, settings; light/dark; live updates). It ships as Docker images behind Nginx with TLS, nightly backups and CI; see [docs/deploy.md](docs/deploy.md). See [docs/architecture.md §9](docs/architecture.md#9-milestones).
>
> **AI modes:** `AI_MODE=mock` (default) uses a clearly labelled fake provider: keyword-style embeddings and canned `[MOCK]` answers, no cost, no network. `AI_MODE=live` uses real models from OpenAI, Anthropic or Google Gemini: each route in Settings → `ai.modelRouting` names `provider:model` (a bare name is OpenAI), and only the providers you route to need a key. To choose models by evidence, see the model comparison in [docs/decisions.md ADR-021](docs/decisions.md). After switching, call `POST /api/v1/knowledge/reindex-all`.
>
> **Discovery modes:** with `BRAVE_SEARCH_API_KEY` / `GOOGLE_PLACES_API_KEY` set, discovery uses the real APIs (quota-limited in settings `discovery.quotas`). `DISCOVERY_MOCK=true` uses fictional businesses on reserved `.invalid` domains served from built-in fixtures; no real business is contacted. With neither, discovery reports that no provider is configured.
>
> **Browser:** Playwright's bundled Chromium in Docker. On Windows with Smart App Control the bundled Chromium is blocked, so set `BROWSER_CHANNEL=chrome` to use installed Google Chrome.

## Documentation

| Doc | Contents |
|---|---|
| [docs/architecture.md](docs/architecture.md) | Verified Appzeto offerings, system design, agent workflows, dependencies, costs, security, milestones, blockers |
| [docs/decisions.md](docs/decisions.md) | Architecture decision records |
| [docs/database.md](docs/database.md) | ER diagram, table groups, idempotency, vector search |
| [docs/api.md](docs/api.md) | REST endpoints |
| [docs/deploy.md](docs/deploy.md) | VPS setup, TLS, backups and restore, updates and rollback, going live |
| [docs/security.md](docs/security.md) | Security checklist: what is enforced, what to do before go-live and regularly |

## Local development

Requirements: Node 22+, pnpm 10, Docker Desktop.

```powershell
pnpm install
copy .env.example .env      # then fill in secrets (see comments in the file)
pnpm db:up                  # Postgres + pgvector, Redis
pnpm db:deploy              # apply migrations
pnpm db:seed                # roles, first admin, settings, Appzeto catalogue
pnpm build
pnpm dev                    # API on :4000, worker, dashboard on :3000
```

Check it is running: `http://localhost:4000/health/ready` should return `{"status":"ok","database":"ok","redis":"ok"}`. Then open `http://localhost:3000` and sign in with `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` from `.env`.

The dashboard reaches the API server-side at `API_INTERNAL_URL` (default `http://localhost:4000`); the browser only talks to the dashboard. Set it in `apps/dashboard/.env.local` if the API runs elsewhere.

### On an 8 GB Windows laptop

Docker Desktop's Linux VM may otherwise take half the RAM and every CPU thread, which freezes the PC.

- Cap it in `%USERPROFILE%\.wslconfig` (then restart Docker Desktop):
  ```ini
  [wsl2]
  memory=3GB
  processors=4
  swap=2GB
  ```
- In Docker Desktop: Settings → Resources → turn on **Resource Saver**; Settings → General → turn off **Start Docker Desktop when you sign in**.
- Run one heavy thing at a time: don't build Docker images while `pnpm dev` and audits are running. Building the production images is best left to CI or the server.
- Set `BROWSER_MAX_CONCURRENCY=1` in `.env` so audits open one Chrome page at a time.

## Layout

```
apps/api          NestJS REST API (auth, RBAC, settings, catalogue, knowledge, campaigns, leads, usage)
apps/worker       BullMQ worker: agent runtime, browser pool + crawler, discovery and research agents, scheduler
apps/dashboard    Next.js admin dashboard (server-side session proxy, live updates over SSE)
packages/shared   env validation, permissions, queues, scoring engine, crypto, SSRF-safe fetch
packages/ai       OpenAI/Anthropic/Gemini/mock providers, model routing, budget guard, tool registry, RAG
packages/integrations  Brave Search, Google Places, Hunter clients + labelled mock discovery
packages/database Prisma schema, migrations, seed, company/lead dedupe helpers
infrastructure/   Dockerfile (api, worker, dashboard, tools targets), Nginx config, ops scripts (TLS, backup, restore, smoke test)
docs/             architecture, decisions, database, API, deploy, security
```

## Tests

```powershell
pnpm test
```

# Appzeto AI — System Architecture

Status: **All stages (0–9) complete** (design, foundation, AI core + knowledge base, discovery + research, website audits, matching + qualification, conversations, meetings, dashboard, hardening + deploy). Deployment: [deploy.md](deploy.md). Security checklist: [security.md](security.md). This is the source of truth for how the platform fits together. Decisions and trade-offs: [decisions.md](decisions.md). Data model: [database.md](database.md).

---

## 1. What we are building

An autonomous business-development platform for Appzeto that runs 24/7 on one Linux VPS. It:

1. **Discovers** businesses showing real buying intent (search APIs, Places, public news/job posts, CSV imports).
2. **Researches** them: browses their public website, audits it (performance, SEO, accessibility, UX, conversion) and builds a structured company profile.
3. **Matches** them to Appzeto products/services, including cross-sell opportunities.
4. **Qualifies** them: the LLM extracts evidence-backed signals; deterministic backend code computes the score.
5. **Converses** with prospects over email (and WhatsApp once they opt in), grounded in an approved knowledge base, with humans able to take over at any time.
6. **Books meetings** on the sales team's Google Calendar after explicit prospect confirmation, and writes a pre-meeting briefing.
7. **Reports** leads, conversations, agent activity and costs in an admin dashboard.

It is **not** a scraper farm or a spam cannon: it prioritises intent over volume, respects platform rules, consent and suppression, and never spends without limits.

---

## 2. Verified Appzeto offerings (appzeto.com, read 2026-12-12)

Legal entity: BudgetAddaa E-Commerce Services Pvt. Ltd. (brand "Appzeto"), Indore, MP. Public contact: support@appzeto.com.

### Ready-made platforms (white-label, source code included, "Ask for a demo", no public pricing)

| Product | URL | Apps included |
|---|---|---|
| Appzeto Food | /appzeto-food | Customer, Restaurant panel, Delivery partner, Admin |
| Appzeto Taxi | /appzeto-taxi | Rider, Driver, Admin (badge: "Arriving soon") |
| Appzeto Quick Commerce | /appzeto-quick-commerce | Customer, Store panel, Delivery partner, Admin |
| Appzeto Pharmacy | /appzeto-pharmacy | Customer, Pharmacy panel, Delivery partner, Admin |
| Appzeto Services (home services) | /appzeto-service-provider | Customer, Expert, Admin |
| Appzeto Hotels | /appzeto-hotel-booking | Guest, Hotel panel, Admin |
| Appzeto All-in-One (super app) | /appzeto-all-in-one | Combines the above |
| AI Custom Projects | /ai-custom-projects | Bespoke AI-assisted builds |

### Services

Websites (MERN / Next.js), Mobile apps (Flutter / React Native), AI & machine learning, DevOps & cloud, Blockchain, Maintenance & support, Digital marketing, SEO, Logo design, Graphic design.

### Items from the brief not offered as such on the site

| Brief item | Finding | Seed treatment |
|---|---|---|
| OTT platforms | No product/service page; one portfolio app ("In Play") | Seeded **inactive, unverified**: admin decides |
| E-commerce platforms | No product/service page; portfolio app "Indian Kart" | Seeded **inactive, unverified** |
| Business process automation | Only a bullet ("workflow automation") under AI & ML | Folded into AI & ML |
| Super-app | Offered as "Appzeto All-in-One" | Mapped |
| Custom mobile / web development | Offered as "Mobile apps" / "Websites" | Mapped |

Portfolio (Play Store apps, no client names given): In Play (OTT, 1.5L+ downloads), Abhi Karo (super app), Tiranga Cab (taxi), Foodywing (food + quick commerce), Indian Kart (e-commerce), Tuggo (food delivery).

The site's own figures conflict (1,000+ clients on the home page, 2k+ projects on About). **The AI will not quote any company statistic or price unless an admin has approved it in the knowledge base.** No pricing is public, so until approved pricing exists, any price question escalates to a human.

All of this lives in the database (`Offering`, `CaseStudy`, `KnowledgeDocument`) and is editable in the admin panel. The seed is a starting point, not hardcoded behaviour.

---

## 3. System architecture

A **modular monolith** run as three processes that share packages and one database.

```
                         ┌──────────────── VPS (Docker Compose) ────────────────┐
 Browser ──HTTPS──► Nginx ─┬─► dashboard (Next.js)                               │
 Webhooks (Gmail push,     └─► api (NestJS: REST + SSE + webhooks)              │
  WhatsApp, Calendar) ───────►   │  auth/RBAC · CRUD · approvals · inbox         │
                                 │  enqueue jobs ─────────┐                      │
                                 ▼                        ▼                      │
                          PostgreSQL+pgvector ◄──── worker (BullMQ processors)   │
                                 ▲                   │ agents · Playwright pool  │
                                 │                   │ discovery · audits · RAG  │
                               Redis ◄───────────────┘ outreach · follow-ups     │
                         └───────────────────────────────────────────────────────┘
                                │ outbound only, via allow-listed adapters
              OpenAI · Brave · Google Places/Gmail/Calendar · Meta WhatsApp · Hunter
```

| Process | Responsibility | Why separate |
|---|---|---|
| `apps/api` | HTTP API, auth, RBAC, webhooks (verify → store `WebhookEvent` → enqueue), live-update stream (SSE), admin operations | Must stay responsive; never runs a browser or a long LLM loop |
| `apps/worker` | All agents, queues, schedulers, Playwright pool | CPU/memory heavy; restartable on its own; keeps working when nobody has the dashboard open |
| `apps/dashboard` | Admin UI plus a thin server-side proxy (`/bff/*`) that holds the session in httpOnly cookies | Talks only to the API |

Real-time: the API streams small change notices to each signed-in dashboard over Server-Sent Events (`GET /events`). Every few seconds it compares cheap per-user fingerprints (unread notifications, pending approvals, inbox, meetings, leads, agent runs) and sends only the topics that changed; the dashboard then refetches those screens. See ADR-019.

### Shared packages

| Package | Contents |
|---|---|
| `packages/shared` | Env schema (Zod), enums, queue names, permission keys, scoring engine (pure functions), URL/SSRF guard, crypto helpers |
| `packages/database` | Prisma schema, migrations, generated client, seed |
| `packages/ai` | `AiService` (the only path to a model: route → model, per-run token cap, budget check, usage + cost logging), OpenAI and labelled mock providers, tool registry (allow-listed per agent, Zod-validated, every call logged), untrusted-content wrapper, RAG (heading-aware chunking, pgvector retrieval filtered to approved docs and the current embedding model, grounded Q&A) |
| `packages/agents` *(stage 3+)* | Agent workflows (LangGraph where state helps) |
| `packages/integrations` | Brave, Places, Hunter, Gmail, WhatsApp, Calendar adapters; each has a real and a clearly labelled mock implementation |

---

## 4. Agent execution workflows

Agents are **modules with a narrow instruction set and a narrow tool allow-list**, not separate services or models. They never chat with each other: the Supervisor moves work between them through queues and database state.

### 4.1 Discovery → qualification (background, low priority)

```
Scheduler (per campaign, inside its schedule window and daily limits)
  └─► Discovery: cheap LLM writes N search queries from campaign config
        └─► Brave / Places / CSV → raw results
              └─► Rule filter (no LLM): blocked domains, known companies,
                  suppression list, country/industry mismatch, directory spam
                    └─► Company upsert (dedupe by normalised domain/name) + Evidence rows
                          └─► Research: Playwright crawl (≤ N pages, same domain)
                                → Cheerio extraction → cheap LLM structured profile
                                └─► Audit: Playwright lab metrics (CWV, throttled mobile) + axe + link check + screenshots (ADR-014)
                                      → standard LLM reads metrics + 2 screenshots
                                      → findings marked CONFIRMED or INFERRED
                                └─► Matching: LLM ranks offerings from profile + findings
                                      └─► Qualification: LLM extracts signals with evidence
                                            → deterministic scoring → temperature
                                            └─► Outreach draft (if eligible) → approval queue
```

Each step is its own BullMQ job: a failure retries only that step, results are cached (audit per domain, research per company), and the pipeline stops cleanly when a budget is hit.

### 4.2 Conversation loop (highest priority)

```
Inbound email/WhatsApp → webhook verified → WebhookEvent (idempotent) → conversation queue
  └─► Supervisor: suppressed? opt-out phrase? human owns thread? budget OK?
        └─► Conversation agent
              context = rules + rolling summary + last K messages
                        + structured prospect facts + top-k RAG chunks
              tools   = search_knowledge, get_lead_profile, propose_meeting_slots,
                        request_human, record_fact, mark_opt_out
              output  = structured {reply, intent, facts[], escalate}
        └─► Guardrails: no prices/timelines/guarantees unless in retrieved approved docs;
            discloses it is an AI; tone/length checks
        └─► Send (idempotency key), or approval queue when policy requires
        └─► Re-qualify on new facts → score history → notify sales if HOT
```

### 4.3 Meeting booking

Prospect asks or agrees to meet → `propose_meeting_slots` (Google Calendar free/busy for the assigned reps, converted to the prospect's time zone) → 2–3 slots offered → prospect explicitly picks one → `book_meeting` (idempotency key, re-checks free/busy) → Calendar event with Meet link → confirmation → reminders → briefing for the rep. **No event is created without an explicit confirmation message from the prospect.**

### 4.4 Supervisor rules (deterministic code, not an LLM)

- Global kill switch, per-campaign pause, per-agent pause.
- Daily/monthly spend limits, global and per campaign; alert at 80%, auto-suspend at 100%.
- Per-run caps: agent iterations, tool calls, pages crawled, tokens.
- Escalate to a human for custom quotations, negotiation outside approved boundaries, legal/contract questions, angry prospects, low confidence, or when the prospect asks for a person.

---

## 5. Data model

See [database.md](database.md). Principles:

- **Unknown stays unknown.** Score dimensions are nullable; missing information lowers confidence and caps the score, and is never guessed.
- **Facts trace to a source:** `LeadFact.sourceMessageId`, `Evidence.sourceUrl`, `AuditFinding.basis` (CONFIRMED / INFERRED).
- **Idempotency by unique keys:** `WebhookEvent(provider, externalId)`, `Message.idempotencyKey`, `Meeting.idempotencyKey`, `Lead(companyId, campaignId)`, `Company.dedupeKey`.
- **Money stored in USD `Decimal(12,6)`**, shown in INR at a configurable rate.

---

## 6. Third-party dependencies

| Service | Purpose | Free tier | Needed from |
|---|---|---|---|
| OpenAI API | LLM + embeddings | None (pay per use) | Stage 2 |
| Brave Search API | Web discovery | Small monthly credit | Stage 3 |
| Google Places API (New) | Local business discovery | Monthly free usage per SKU | Stage 3 |
| Hunter.io | Public business email lookup | ~25 searches/month | Optional |
| Gmail API | Send/receive email | Free | Stage 6 |
| Google Calendar API (+ Meet) | Meetings | Free | Stage 7 |
| Meta WhatsApp Cloud API | Opted-in chats | Service replies free; templates charged | Stage 6 |

Self-hosted: PostgreSQL 17 + pgvector, Redis 7, Playwright Chromium, Lighthouse, axe-core, Nginx. Langfuse is **optional**: the built-in `UsageLog`/`AgentRun`/`ToolCall` tables cover the essentials and save ~1 GB RAM on the VPS.

### Model routing (OpenAI docs, 2026-12-12; stored in settings, not hardcoded)

| Route | Default model | $ in / out per 1M tokens | Used for |
|---|---|---|---|
| `background` | `gpt-6-luna` | 0.10 / 0.50 | Query generation, filtering, extraction, summaries, research profiles |
| `standard` | `gpt-6.1-terra` | 1.00 / 5.00 | Prospect conversations, outreach drafts, audit interpretation (vision) |
| `complex` | `gpt-6.2-sol` | 2.00 / 10.00 | Hard reasoning, multi-offering proposals |
| `embedding` | `text-embedding-3-small` (1536 d) | 0.02 | RAG |

Avoid `gpt-5*`, `o3*`, `gpt-4o*`, `gpt-4.1*`: shut down or shutting down by early 2027.

Any route can point at another provider instead, as `anthropic:<model>` or `gemini:<model>` (ADR-021). Decide with the model comparison script, not by default.

---

## 7. Estimated operating cost (pilot)

At ₹88/USD, 1,000 companies discovered, 300 audited, 300 outreach drafts and 50 conversations of ~8 AI replies a month:

| Item | Basis | ₹/month |
|---|---|---|
| Research profiles (luna) | 1,000 × ~30k in / 3k out | ~400 |
| Audit interpretation (terra, vision) | 300 × ~15k in / 2k out | ~650 |
| Outreach drafts (terra) | 300 × ~6k in / 0.6k out | ~240 |
| Conversation replies (terra, cached prefix) | 400 × ~8k in / 0.5k out | ~370 |
| Queries, qualification, summaries (luna) | — | ~100 |
| Embeddings | One-off + updates | < 20 |
| **OpenAI subtotal** | | **~1,800** |
| Brave Search | ~1,000 queries, partly free | 0–450 |
| Places, Gmail, Calendar, Hunter (free tiers) | | 0 |
| WhatsApp | Mostly free replies, a few templates | 0–300 |
| **Total (excl. VPS, domain, Workspace)** | | **~₹1,800–2,600** |

The real figures come from `UsageLog`; the spending caps hold regardless of the estimate.

---

## 8. Security and platform restrictions

**Enforced in code:**

- The LLM gets **no shell, no SQL, no arbitrary HTTP.** It can call only registered tools, each with a Zod-validated input, a permission check and a `ToolCall` audit row.
- Fetched web content is wrapped as untrusted data and **never** decides which tools run or authorises an action. Sends, bookings and approvals are gated by backend state, not model text.
- SSRF guard on every outbound URL: http/https only, standard ports, resolved IPs must not be private/loopback/link-local/metadata, re-checked on each redirect.
- Browser: isolated context per job, no persistent profile, downloads blocked, timeouts and page caps, global concurrency cap (2 on a 4 vCPU box).
- Integration credentials encrypted with AES-256-GCM (key from env) and never returned to the frontend.
- Webhooks: Meta `X-Hub-Signature-256` HMAC; replays ignored. Gmail is polled with the connected account's OAuth token, so it needs no public endpoint (ADR-017).
- Only three API paths are reachable from the internet (WhatsApp webhook, signed unsubscribe links, Google OAuth callback); Nginx returns 404 for the rest of `/api`, which the dashboard reaches internally.
- JWT access tokens (15 min) + rotating refresh tokens (hashed, reuse detection), argon2id passwords, rate limiting, Helmet headers, audit log on every mutation.

**Platform rules we design around, not against:**

| Platform | We do | We will not |
|---|---|---|
| LinkedIn / X | Use publicly indexed results via search APIs; draft messages for a human to send | Log in and scrape, automate DMs/connections, rotate accounts |
| WhatsApp | Talk to people who opted in or messaged first; templates outside the 24h window | Cold-message scraped numbers (Meta bans the number) |
| Email | Low-volume personalised B2B outreach from a separate sending domain with SPF/DKIM/DMARC, one-click unsubscribe, suppression, bounce handling | Bulk blasts, bought lists, hiding that it is automated |
| Websites | Respect robots.txt, polite rate limits, public pages only | CAPTCHA solving, anti-detection, logins, intrusive security scans |
| Data protection | India DPDP Act, GDPR for EU contacts, CAN-SPAM: business contacts only, deletion requests honoured (erasure + suppression), retention limits | Collect personal data beyond business contact details |

---

## 9. Milestones

| # | Milestone | Done when |
|---|---|---|
| 0 | Research + design | This doc, decisions, ER diagram |
| 1 | Foundation | Monorepo, Compose (Postgres+pgvector, Redis), Prisma schema + migration + seed, API with auth/RBAC/health/audit log, worker skeleton with graceful shutdown |
| 2 | AI core | OpenAI provider, model router, budget guard, usage logging, tool registry, knowledge base (upload → chunk → embed → retrieve) |
| 3 | Discovery + browser | Providers (Brave, Places, CSV, mocks), dedupe, rule filter, Playwright pool with SSRF guard, research agent |
| 4 | Audit engine | Lighthouse/axe/Cheerio/screenshots, AI interpretation, HTML/PDF report |
| 5 | Matching + qualification | Matching agent, signal extraction, deterministic scoring, history, notifications |
| 6 | Conversations | Gmail + WhatsApp, unified inbox, takeover locking, approvals, follow-ups, suppression/unsubscribe |
| 7 | Meetings | Free/busy, booking, Meet links, reminders, briefing |
| 8 | Dashboard | All modules, light/dark, live updates |
| 9 | Hardening + deploy | Tests, CI, Nginx/TLS, backups, log rotation, VPS guide, security checklist |

---

## 10. Repository structure

```
apps/
  api/            NestJS API (REST, SSE, webhooks)
  worker/         BullMQ processors, agents, Playwright pool
  dashboard/      Next.js admin dashboard
packages/
  shared/         env, enums, permissions, queues, scoring, URL guard, crypto
  database/       Prisma schema, migrations, seed
  ai/             provider, router, budget, prompts, tools, rag, memory (stage 2)
  agents/         workflows (stage 3+)
  integrations/   external adapters + mocks (stage 3+)
infrastructure/
  docker/         Dockerfile (targets: api, worker, dashboard, tools)
  nginx/          reverse proxy template + TLS/proxy snippets
  scripts/        init/renew TLS, backup, restore, smoke test
.github/          CI (typecheck, tests, build, image builds, config checks), Dependabot
docs/
docker-compose.yml        production stack
docker-compose.dev.yml    local Postgres + Redis only
```

The brief's `packages/validation` and `packages/config` are folded into `shared`: fewer packages, same separation. Turborepo is not used (see ADR-011); `pnpm -r` builds packages in dependency order.

---

## 11. Open items and blockers

| Needed | From | Blocks |
|---|---|---|
| OpenAI API key, with a monthly limit set in the OpenAI dashboard | Appzeto | Real AI calls in stage 2 (mocks until then) |
| Approved pricing ranges, discount limits, negotiation policy | Sales leadership | AI discussing price (it escalates until then) |
| Approved company stats and case studies | Marketing | Social proof in outreach |
| Decision: are OTT and e-commerce actively sold? | Management | Matching for those industries |
| Sales team: names, emails, time zones, hours, territories | Sales | Assignment, meeting booking |
| First campaign targets: countries, industries, products | Management | First real discovery run |
| Separate outreach domain + Workspace mailbox with SPF/DKIM/DMARC | IT | Real email outreach |
| Google Cloud project (OAuth consent, Gmail, Calendar, Places) | IT | Stages 3, 6, 7 |
| Meta Business verification, WhatsApp number, approved templates | IT/Marketing | WhatsApp |
| Brave Search API key | IT | Real discovery |
| VPS + domain (e.g. `ai.appzeto.com`) | IT | Deployment |
| Legal review of outreach wording, privacy notice, retention period | Legal | Production outreach |

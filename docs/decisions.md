# Architecture Decision Records

Each record: context, decision, trade-off. Newest last.

## ADR-001 Modular monolith with a separate worker process

**Context.** One 4 vCPU / 8 GB VPS, a small team, many logical "agents".
**Decision.** One codebase, three processes: `api`, `worker`, `dashboard`. Agents are modules inside the worker, not services.
**Trade-off.** No independent scaling per agent; in exchange there is one deploy, one database, no network hops or service discovery, and far less RAM. The worker can be split later along queue boundaries if volume demands it.

## ADR-002 PostgreSQL + pgvector for both CRM data and RAG

**Decision.** Embeddings live in `KnowledgeChunk.embedding vector(1536)` with an HNSW index, beside the relational data.
**Trade-off.** Slower than a dedicated vector DB at millions of vectors; we expect thousands. Gains: transactional consistency, metadata filters in SQL, zero extra cost. Prisma does not model `vector`, so similarity queries use `$queryRaw` behind one repository function.

## ADR-003 BullMQ on Redis for all background work

**Decision.** One queue per pipeline step, priorities (conversations highest), exponential backoff, dead-letter handling via `failed` jobs plus an `AgentRun` record, job IDs used for deduplication.
**Trade-off.** Redis becomes a hard dependency; it is cheap to self-host and BullMQ gives retries, rate limiting, repeatable jobs and graceful shutdown without writing our own scheduler.

## ADR-004 OpenAI Responses API as the only runtime LLM, behind a provider interface (superseded by ADR-021)

**Decision.** All model calls go through `packages/ai` (`LlmProvider` interface, OpenAI implementation). Models are chosen by *route* (`background`, `standard`, `complex`, `embedding`) and the route→model mapping is stored in `SystemSetting`.
**Trade-off.** A thin abstraction to maintain; in exchange, model changes (OpenAI retires models often) and a future second provider are configuration, not code changes.

## ADR-005 The LLM extracts signals; code computes scores

**Decision.** The qualification agent returns structured signals (each with value, evidence quote, source, confidence, or `unknown`). A pure function in `packages/shared/scoring` turns them into dimension scores, fit vs intent, temperature and an explanation.
**Trade-off.** Less "magic" than letting the model output a number, but scores are reproducible, testable, explainable and cannot be pushed up by prompt injection on a prospect's website.

## ADR-006 LangGraph only where state and branching earn it

**Decision.** The conversation agent (tool loop, escalation branches, human interrupt) uses LangGraph.js. Linear pipeline steps (research, audit, matching) are plain functions inside BullMQ jobs.
**Trade-off.** Two styles in the codebase; avoids paying LangGraph's complexity for straight-line code.

## ADR-007 Deterministic browsing first, AI navigation last

**Decision.** Playwright + Cheerio for crawling and extraction with fixed heuristics (sitemap, nav links, contact/about/services patterns). AI-assisted navigation (Stagehand) is an opt-in fallback with its own budget, for sites the heuristics cannot handle.
**Trade-off.** Some exotic sites are missed; costs stay predictable and nothing on a page can drive the browser.

## ADR-008 Compliance by design for outreach channels

**Decision.** Email is the only cold channel. WhatsApp is consent-only. LinkedIn/X produce drafts for humans. First outreach requires human approval by default (per-campaign setting).
**Trade-off.** Lower raw volume than an unrestricted bot, but no banned numbers, burned domains or legal exposure, which would end the project faster than low volume.

## ADR-009 Prisma 7 with the pg driver adapter, CommonJS output

**Decision.** Prisma 7 (`prisma-client` generator, `@prisma/adapter-pg`, `prisma.config.ts`). The generated client is emitted as CommonJS for NestJS compatibility.
**Trade-off.** Newer API than most online examples; it removes the Rust query engine binary (smaller images, simpler Docker builds).

## ADR-011 No Turborepo; pnpm recursive scripts

**Context.** Turborepo ships a native `turbo.exe`. On the development machine, Windows Smart App Control blocks it, and other developer machines may have the same policy.
**Decision.** Use `pnpm -r` (which runs workspace scripts in dependency order) instead of Turborepo.
**Trade-off.** No build caching; with five packages a full build takes well under a minute, so caching isn't worth an extra native binary.

## ADR-010 TypeScript 5.9, not 7.x

**Decision.** Pin TypeScript 5.9. NestJS relies on `experimentalDecorators` + `emitDecoratorMetadata`; we stay on the compiler line Nest is tested against.
**Trade-off.** Slower type-checking than the native TS 7 compiler; revisit when Nest officially supports it.

## ADR-012 Discovery: rules first, one cheap AI screen, mock businesses on `.invalid`

**Decision.** A discovery run is: plan a few queries (background model) → quota-gated searches → rule filter with no AI (duplicates, directories/social/job boards, suppressed domains, companies already in the campaign) → one batched intent screen (background model) → company/lead/evidence upsert → research job. Every paid search writes a UsageLog row and is checked against `discovery.quotas` and the budget first. The development mock returns fictional businesses on reserved `.invalid` domains (RFC 2606), served from fixtures by the worker, so the full pipeline runs without touching a real business. Mock is opt-in (`DISCOVERY_MOCK=true`), never a silent fallback.
**Trade-off.** One batched classification call is cheaper than one per result but gives the model less space per item; batches are capped at `maxCandidatesPerRun`.

## ADR-013 Crawling: deterministic, robots-respecting, guarded on every request

**Decision.** The research crawler picks pages by link heuristics (contact, about, services, booking, careers…), obeys robots.txt (and crawls nothing when robots.txt returns a server error), stays on the company's registrable domain, and caps pages per site. Each Playwright context is isolated (no shared cookies or storage, service workers and downloads blocked), and every request the page makes, sub-requests included, is checked against the SSRF rules and DNS-resolved to public IPs only. The bot identifies itself in its user agent; there is no fingerprint spoofing, CAPTCHA solving or login. Page text reaches the model only inside `<untrusted_content>` tags, and injection attempts are flagged on the company profile. `BROWSER_CHANNEL` selects an installed Chrome/Edge where the bundled Chromium cannot run (Windows Smart App Control).
**Trade-off.** JavaScript-heavy sites that need interaction to show content will give thinner research; AI-driven navigation is deferred (ADR-007).

## ADR-014 Audits measured in our guarded browser, not Lighthouse

**Decision.** Website audits run inside the same isolated, SSRF-guarded Playwright contexts as research. Desktop and a throttled mobile run (Chrome DevTools Protocol CPU slowdown + network profile, configurable in `audit.config`) measure Core Web Vitals (LCP, CLS, FCP, TTFB, long-task blocking time) via PerformanceObserver, page weight and requests, DOM facts (SEO tags, tap targets, overflow, CTAs, contact links), and accessibility with axe-core (WCAG 2 A/AA). Passive site checks: robots.txt, sitemap, HTTP→HTTPS redirect, response headers, up to N internal links. Every check produces a CONFIRMED finding with the measured value as evidence. One `standard` model call (with first-screen screenshots when `useVision` is on) writes the summary, picks priorities, maps findings to active offerings (slugs validated), and may add at most five INFERRED observations capped at MEDIUM. Area scores are 100 minus severity penalties of measured findings, explicitly not Lighthouse scores.
**Why not Lighthouse.** Lighthouse launches and drives its own Chrome, so page sub-requests would bypass our per-request private-network guard, and it adds a large ESM dependency. Our measurements use the same browser APIs for the vitals but stay inside the guard.
**Trade-off.** No Lighthouse score to quote, and our blocking-time figure approximates TBT. Lab numbers vary run to run; the report says so.

## ADR-015 Qualification: cited evidence, human overrides win, stages move only before contact

**Decision.** One background-model call per lead returns offering fit levels and five signals, each citing evidence-pack refs (E = evidence rows, C = contacts, P = research profile). Code validates every ref; a level without valid evidence becomes `unknown` and earns no points. Offering candidates are chosen deterministically (campaign, audit findings, industry, knowledge-base similarity), so the model never sees or invents other offerings; fit level maps to 0/33/67/100. `applyLeadScore` (packages/database) is the only code that changes a score: it merges human overrides (which always win and survive re-qualification), runs `computeLeadScore`, writes the score, a history row and the cached lead fields, moves NEW / RESEARCHING / QUALIFIED / UNQUALIFIED leads by the configured rules, and notifies the team the first time a lead reaches a notify temperature. Leads already contacted, won, lost or disqualified by a person are never moved by scoring.
**Trade-off.** Budget and authority are usually unknown from public data, so most leads top out at WARM until a person or a conversation supplies them. That is intended: HOT should mean confirmed.

## ADR-016 Conversation agent proposes, code decides

**Decision.** The reply agent does not call side-effecting tools. The backend runs `search_knowledge` itself through the tool registry (so it is logged and limited like any tool call), then the model returns one structured proposal: reply text, intent, confidence, facts each with an exact quote, an escalation flag and meeting interest. Deterministic code then decides: facts are kept only if the quote appears in the prospect's own words; opt-outs suppress; pricing, negotiation, legal, anger, requests for a person, low confidence, guardrail hits, mock text on a real channel and suspected prompt injection all route the draft to a person; otherwise it is queued for the single send path. Opt-outs, bounces and auto-replies are detected before any model runs.
**Trade-off.** The model cannot look things up in several steps within one reply. For a sales assistant whose answers must come from approved material, one retrieval on the prospect's message is enough, and nothing it outputs can act on its own.

## ADR-017 Channels: Gmail API polling, Meta Cloud API, labelled mocks

**Decision.** Email is sent and read through the Gmail API with a refresh token stored encrypted (`gmail.send` + `gmail.readonly` only). New mail is pulled every 2 minutes from Gmail history rather than via Pub/Sub push, which would need a public Google Cloud topic. WhatsApp uses Meta's Cloud API with signed webhooks; the Graph API version is configuration (`WHATSAPP_GRAPH_API_VERSION`), not hard-coded. Without credentials, development uses mock channels whose ids start with `mock-` and which the UI labels; production refuses to send rather than fall back to a mock.
**Trade-off.** Replies can take up to 2 minutes to be seen. Pub/Sub can replace polling later without changing anything after the WebhookEvent row.

## ADR-018 Meetings: code offers numbered slots, a prospect's pick books

**Decision.** The model never writes or confirms a time. Code computes free slots (calendar free/busy plus our own booked meetings, working hours, notice, buffer) and appends them as a numbered list; the list is stored on the message. A booking needs an open list, a valid number and the prospect's own quoted words choosing it; free/busy is re-checked before the event is created. Event ids derive from the proposal (idempotent retries), a list books at most once, and an existing upcoming meeting is moved rather than duplicated. Reminders carry the start time they were scheduled for, so moved or cancelled meetings never get stale reminders.
**Why.** The spec forbids booking without prospect confirmation, and models are unreliable with dates and time zones. Numbered choices are unambiguous in email and WhatsApp.
**Trade-off.** Free-text proposals ("Thursday at 4?") are not booked automatically: the AI offers fresh slots, and a person can still book by hand in the calendar.

## ADR-019 Dashboard: server-side session proxy and SSE change notices

**Decision.** The Next.js dashboard never hands API tokens to the browser. A small proxy in the dashboard (`/bff/*`) keeps the access and refresh tokens in httpOnly, SameSite=Lax cookies, forwards each call to the API with the bearer token, refreshes once on expiry (single-flight, because refresh tokens rotate and reuse revokes the family), and requires a custom header plus a same-origin check on every mutation. Live updates use Server-Sent Events from `GET /api/v1/events`: the API polls cheap per-user counts every 4 s and sends only the names of topics that changed (plus unread, approvals and emergency-stop state); the dashboard invalidates those queries and refetches through the normal permission-checked endpoints.
**Why.** Tokens in JavaScript are exposed to any XSS; cookies scoped to the dashboard are not, and one origin removes CORS and cookie-domain problems behind Nginx. SSE works through the same proxy and Nginx with no extra library, reconnects by itself, and sending topic names instead of data means the stream can never leak something a user's permissions would hide. Socket.IO (planned in stage 0) would add a second protocol and room logic for no benefit at this scale.
**Trade-off.** Updates arrive within about 4 s rather than instantly, and each open dashboard costs a few small queries every 4 s (bounded: streams end after 10 minutes and reconnect). Moving to Redis pub/sub later changes only the API side.

## ADR-020 Deployment: one VPS, Compose, Nginx in front, internal API

**Decision.** One Dockerfile with four targets (api, worker, dashboard, tools) built from the monorepo; Compose runs them with Postgres, Redis and Nginx. Only Nginx publishes ports. The API is internal except three paths the internet must reach (WhatsApp webhook, unsubscribe links, Google OAuth callback); people reach everything else through the dashboard's server-side proxy. Migrations and the seed run as one-off `tools` containers before `up`. TLS from Let's Encrypt (standalone for the first certificate, webroot renewals). Nightly `pg_dump` plus a storage archive, verified and optionally copied off-server with rclone. Images are tagged with the git commit for rollback. In production the processes refuse example secrets, the development database password and localhost URLs.
**Why.** The pilot budget fits one small VPS; Compose is enough to run and update it, and a single entry point keeps the attack surface to what Nginx allows. Keeping the API off the internet means a bug in an authenticated route cannot be reached without a dashboard session.
**Trade-off.** No high availability or zero-downtime deploys: an update restarts the containers (seconds), and a server loss means restoring from the off-server backup. Moving to managed Postgres or a second server later changes only Compose and the connection strings.

## ADR-021 Several model providers; pick the best model per job by measurement

**Decision.** `packages/ai` has OpenAI, Anthropic and Google Gemini adapters behind one router. Each route in `ai.modelRouting` (background, standard, complex, embedding) names `provider:model`; a bare name means OpenAI, so existing settings are unchanged. Every adapter receives the same strict JSON Schema, and output is still validated with Zod. Usage logs record the real provider. Anthropic has no embedding model, so embeddings stay on OpenAI or Gemini (changing the embedding model means re-indexing the knowledge base). On Claude models that support it, a safety refusal is retried server-side on a fallback model; the usage log names the model that answered.
**How to choose.** `apps/worker/src/scripts/compare-models.ts` replays real requests recorded with `AI_CAPTURE_DIR` (default plan: 20 first emails, 20 replies, 50 research profiles) against two or more models, behind a hard dollar cap and a dry run by default. It writes a blind review page (answers shuffled, labels hidden) and a report of average score, failure rate, cost per task and latency per model.
**Why.** No single vendor is best at every job or price; the decision should rest on our own tasks.
**Trade-off.** Three SDKs/APIs to keep current, and prices to maintain in Settings for every routed model (unpriced models are refused rather than treated as free). Gemini prices are not preset.

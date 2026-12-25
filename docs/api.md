# API reference (stages 1–5)

Base URL: `http://localhost:4000/api/v1` (health endpoints are at the root). All bodies are JSON and validated with Zod; a validation failure returns `400` with an `issues` array.

**Authentication:** `Authorization: Bearer <accessToken>` on every endpoint except those marked *public*. Access tokens last 15 minutes. Refresh tokens last 14 days, rotate on every use, and reusing an old one signs out that whole session.

**Rate limits:** 120 requests/min per IP overall; login 5/min; refresh 20/min.

## Health (public)

| Method | Path | Returns |
|---|---|---|
| GET | `/health` | `{ status, uptimeSeconds }`: the process is alive |
| GET | `/health/ready` | `{ status, database, redis }`, or `503` if a dependency is down |

## Auth

| Method | Path | Permission | Body → Response |
|---|---|---|---|
| POST | `/auth/login` | public | `{ email, password }` → `{ accessToken, accessTokenExpiresIn, refreshToken, refreshTokenExpiresAt }` |
| POST | `/auth/refresh` | public | `{ refreshToken }` → new token pair |
| POST | `/auth/logout` | signed in | `{ refreshToken }` → `204`, ends that session |
| GET | `/auth/me` | signed in | Profile, role and permissions |

## Users

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/users` | `users:read` | |
| GET | `/users/roles` | `users:read` | Roles with their permission keys |
| POST | `/users` | `users:manage` | `{ email, name, password (≥12), roleKey, timezone?, isSalesRep? }` |
| PATCH | `/users/:id` | `users:manage` | Any of name, password, roleKey, timezone, isSalesRep, isActive. A password/role change or deactivation ends the user's sessions |

## Offerings (product & service catalogue)

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/offerings?kind=PRODUCT\|SERVICE&active=true\|false` | `offerings:read` | |
| GET | `/offerings/:idOrSlug` | `offerings:read` | Includes case studies |
| POST | `/offerings` | `offerings:manage` | |
| PATCH | `/offerings/:id` | `offerings:manage` | Partial update |

## Settings and agent control

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/settings` | `settings:manage` | All runtime settings (model routing, prices, budgets, limits, outreach policy, scoring) |
| PUT | `/settings/:key` | `settings:manage` | Body is the full new value, validated against that key's schema. Audit-logged |
| GET | `/agents/control` | `agents:read` | `{ emergencyStop, pausedAgents }` |
| POST | `/agents/control/emergency-stop` | `agents:emergency_stop` | Stops all agent work within ~5 seconds |
| POST | `/agents/control/resume` | `agents:control` | |
| GET | `/agents/runs?status=&agent=&leadId=&limit=` | `agents:read` | Recent agent runs with lead, cost, error and output (max 200) |

## Dashboard

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/overview?tz=` | `leads:read` | Pipeline by stage and temperature, hot leads, upcoming meetings, inbox counts, pending approvals and failed runs (null without the permission), last 7 days of new leads and sent messages bucketed in `tz` (default Asia/Kolkata) |
| GET | `/events` | signed in | Server-Sent Events. `data: {"changed":[topics],"unread":n,"approvals":n,"emergencyStop":bool}` when something changed (approvals and emergencyStop are null without the permission); topics are `notifications`, `approvals`, `conversations`, `meetings`, `leads`, `agents`. A comment ping every 25 s; the stream ends after 10 minutes and the client reconnects |

**Two panels.** The panel shows India at `/` and all other countries under `/international`. It sends `x-az-desk: india` or `international` with each request; lists (today, overview, leads, calls, conversations, approvals, meetings, enquiries, campaigns, sales agents, demos, runs, notifications, events) then cover only that side. Without the header they cover both. It is a view, not a permission. A lead without a country, and an approval or enquiry without a lead, belong to India; a campaign for India and other countries shows on both. Records opened by id return `desks`.

## Knowledge base (RAG)

Documents are indexed in the background by the worker (chunk → embed → store). Status goes `PENDING → PROCESSING → READY` (or `FAILED` with `error`). **Only documents with `isApproved: true` are used in answers that can reach prospects.** New documents start unapproved.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/knowledge?kind=&status=&q=` | `knowledge:read` | List with chunk counts |
| GET | `/knowledge/:id` | `knowledge:read` | Includes chunks |
| POST | `/knowledge/text` | `knowledge:manage` | `{ title, kind, content, offeringId?, isApproved? }` |
| POST | `/knowledge/url` | `knowledge:manage` | `{ url, kind, title?, offeringId?, isApproved? }`. The worker fetches the page through the SSRF guard and extracts readable text. Private/internal addresses → `400` |
| POST | `/knowledge/upload` | `knowledge:manage` | Multipart: `file` (≤5 MB; .txt .md .html .csv .json), `kind`, `title?`, `offeringId?`, `isApproved?`. PDF/Word not supported yet |
| PATCH | `/knowledge/:id` | `knowledge:manage` | Any of title, kind, content, offeringId, isApproved, isActive. A content or title change re-indexes |
| POST | `/knowledge/:id/reprocess` | `knowledge:manage` | Force re-index |
| POST | `/knowledge/reindex-all` | `knowledge:manage` | Re-embed everything, **required after switching `AI_MODE` or the embedding model** |
| DELETE | `/knowledge/:id` | `knowledge:manage` | Permanent |
| POST | `/knowledge/sync-offerings` | `knowledge:manage` | Mirror the product/service catalogue into the knowledge base (idempotent). Offering documents are approved only when the offering is active and verified |
| POST | `/knowledge/search` | `knowledge:read` | `{ query, k?, approvedOnly? (default true), kinds? }` → passages with similarity |
| POST | `/knowledge/ask` | `knowledge:read` | `{ question }` → grounded answer with citations, `grounded`, `needsHuman`. 10/min |

`kind` values: PRODUCT_DOC, SERVICE_DOC, PRICING, SALES_POLICY, FEATURE, CASE_STUDY, PORTFOLIO, FAQ, TECHNICAL, NEGOTIATION, OBJECTION_HANDLING, COMPANY, OTHER.

## Campaigns

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/campaigns` | `campaigns:read` | With offerings and lead counts |
| GET | `/campaigns/:id` | `campaigns:read` | Plus `leadsByStage` and the last 10 discovery runs (queries, results, filtered, created, errors) |
| POST | `/campaigns` | `campaigns:manage` | `name`, `offeringIds`, `industries`, `countries`, `cities`, `discoverySources`, `channels`, daily research/outreach limits, daily/monthly budget (USD), `schedule {timezone, days (1=Mon), startHour, endHour, runsPerDay}`, approval flags. Starts as DRAFT |
| PATCH | `/campaigns/:id` | `campaigns:manage` | Any field above |
| POST | `/campaigns/:id/activate` | `campaigns:manage` | Needs at least one offering. The scheduler then runs discovery inside the schedule window |
| POST | `/campaigns/:id/pause` · `/archive` | `campaigns:manage` | |
| POST | `/campaigns/:id/run-discovery` | `campaigns:manage` | 202. Runs now, outside the schedule. Still bound by daily limits, search quotas and budgets |

## Leads

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/leads?campaignId=&stage=&temperature=&assignedToId=&q=&page=&pageSize=&sort=newest\|score` | `leads:read` | Without `leads:read_all` you only see leads assigned to you |
| GET | `/leads/:id` | `leads:read` | Company (profile, contacts, tech indicators), evidence with source URLs, matches, score, notes, agent runs |
| POST | `/leads/manual` | `leads:write` | `companyName`, `website`, `industry`, `country`, `city`, `phone`, `campaignId`, `contactName/Title/Email`, `note`, `research` (default true). Deduplicates by domain. Private/internal websites rejected |
| POST | `/leads/import` | `leads:write` | multipart: `file` (CSV, ≤2 MB, ≤2,000 rows), `campaignId`, `research`. Columns: `name`, `website`, `industry`, `country`, `city`, `phone`, `contact_name`, `title`, `email`, `notes`. Returns created / existing / per-row errors |
| PATCH | `/leads/:id` | `leads:write` | `stage`, `aiPaused`, `lostReason`, `primaryContactId`; `assignedToId` also needs `leads:assign` |
| POST | `/leads/:id/notes` | `leads:write` | `{ body }` |
| POST | `/leads/:id/research` | `leads:write` | 202. Re-run research now (ignores the research cache) |

Lead stage stays `RESEARCHING` after research; qualification and scoring (stage 5) move it on.

## Website audits

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/leads/:id/audit` | `leads:write` | 202. `{ force }`. Without `force`, an audit inside the cache period (`agents.limits.auditCacheDays`) is reused. Research queues an audit automatically when `audit.config.autoAuditAfterResearch` is on |
| GET | `/audits?companyId=&leadId=&limit=` | `leads:read` | Audit list with scores and finding counts |
| GET | `/audits/:id` | `leads:read` | Scores, Core Web Vitals (desktop + throttled mobile), tech indicators, summary, findings (severity, basis CONFIRMED = measured / INFERRED = AI observation, evidence, impact, recommendation, matched offering), screenshot and report URLs |
| GET | `/audits/:id/report` | `leads:read` | Self-contained HTML report, served with a no-script Content-Security-Policy |
| GET | `/audits/:id/report.pdf` | `leads:read` | PDF of the same report |
| GET | `/audits/:id/screenshots/desktop` · `/mobile` | `leads:read` | JPEG |

Users without `leads:read_all` only see audits of companies with a lead assigned to them. Successful audits add up to five `WEBSITE_GAP` evidence items to the lead (replaced on each re-audit).

## Qualification and scoring

Pipeline: research → audit → qualification (or research → qualification when there is no website). Qualification ranks candidate offerings (campaign offerings, audit findings, industry match, knowledge-base similarity), asks the background model for evidence-cited signals (need, intent, budget, urgency, authority), drops any signal whose cited evidence does not exist, then scores deterministically with `scoring.config`. Leads not yet contacted move to QUALIFIED / UNQUALIFIED by `qualification.config` (minimum temperature and minimum product fit; a campaign can override both in `qualificationRules`).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/leads/:id/score` | `leads:read` | Score (total, intent, fit, temperature, completeness, confidence, explanation), stored signals with evidence and human overrides, offering matches (primary marked), last 50 history entries |
| POST | `/leads/:id/qualify` | `leads:write` | 202. Re-run qualification. Requests while one is queued collapse into it |
| PUT | `/leads/:id/signals/:dimension` | `leads:write` | `{ level, note }` with level unknown / none / low / medium / high. Human override: recomputed immediately without AI, kept across AI re-qualification, audit-logged with a history row |
| DELETE | `/leads/:id/signals/:dimension` | `leads:write` | Remove the override |
| POST | `/scoring/rescore-all` | `settings:manage` | Recompute all scores from stored signals with the current `scoring.config` (no AI). Run after changing weights |
| GET | `/notifications?unread=true&limit=` | signed in | Your notifications (e.g. a lead became HOT) |
| POST | `/notifications/:id/read` · `/notifications/read-all` | signed in | |

`PUT /settings/scoring.config` rejects weights that do not add up to 100 and thresholds out of order.

## Conversations, outreach and compliance

Email is the only cold channel. WhatsApp is used only with contacts who messaged first (24-hour service window) or whose opt-in was recorded, and then only with an approved template. Every message is delivered by one worker function (`sendMessage`) that re-checks, at send time: message state, suppression (email, domain, phone), withdrawn consent, human takeover or AI pause, mock-AI text on a real channel, WhatsApp rules, the send window and daily limits (unsolicited mail only), and a per-conversation lock. Messages that must wait are rescheduled, not failed. Every email carries the sender's identity and address, an AI disclosure when AI-written, an unsubscribe link and RFC 8058 one-click `List-Unsubscribe` headers.

| Method | Path | Permission | Notes |
|---|---|---|---|
| POST | `/leads/:id/outreach` | `conversations:reply` | 202. Draft the first email (best reachable contact, cited facts, approved material only). Held for approval by default. Qualified leads in ACTIVE email campaigns get this automatically |
| GET | `/conversations?channel=&mode=&status=&mine=&leadId=&cursor=` | `conversations:read` | Inbox: last message, pending approvals, owner |
| GET | `/conversations/:id` | `conversations:read` | Messages (with meta: intent, guardrail results, mock flags), lead facts, follow-ups |
| POST | `/conversations/:id/takeover` · `/release` · `/pause` | `conversations:reply` | HUMAN mode stops AI replies; release hands it back; taking over someone else's thread needs `conversations:takeover` |
| POST | `/conversations/:id/messages` | `conversations:reply` | `{ body }`. A person replies (no AI disclosure); implies takeover and cancels pending AI drafts |
| GET | `/approvals?status=&type=` | `approvals:decide` | Pending first emails, follow-ups and escalated replies, with the reason |
| POST | `/approvals/:id/approve` | `approvals:decide` | `{ body?, subject?, note? }`. Edit then send. Refused while text still contains `[MOCK`. One decision per approval |
| POST | `/approvals/:id/reject` | `approvals:decide` | `{ note }` |
| GET | `/leads/:id/follow-ups` · POST `/follow-ups/:id/cancel` | `leads:read` / `conversations:reply` | Follow-ups stop on any real reply, opt-out or bounce |
| GET · POST | `/suppressions` | `compliance:manage` | `{ kind: EMAIL/PHONE/DOMAIN, value, note? }` |
| DELETE | `/suppressions/:id` | `compliance:manage` | Only MANUAL entries. Unsubscribes, opt-outs and bounces are permanent |
| PUT | `/contacts/:id/consent` | `leads:write` | `{ status: GRANTED/WITHDRAWN, source }`. Records opt-in collected elsewhere (form, call); refused for suppressed contacts |
| GET · POST | `/u/:token` | public | Unsubscribe. GET shows a confirm button (link scanners never unsubscribe anyone); POST (button or one-click) suppresses |
| GET · POST | `/webhooks/whatsapp` | public, signed | Meta verify challenge; messages and delivery statuses. `X-Hub-Signature-256` is checked over the raw body; replays are ignored |
| GET | `/integrations` | `integrations:manage` | Connected credentials (no secrets) and which channels are live or mock |
| POST | `/integrations/google/connect` | `integrations:manage` | Returns the Google consent URL (one-time state, 10 min) |
| GET | `/integrations/google/callback` | public | Stores the refresh token encrypted, redirects to the dashboard |
| DELETE | `/integrations/google` | `integrations:manage` | Disconnect |
| POST | `/dev/conversations/:id/simulate-inbound` | `conversations:reply` | **Development only** (404 in production): `{ text, subject?, from?, autoReply? }` simulates a prospect reply through the normal inbound path |

Inbound handling (worker, no AI): bounces mark the address BOUNCED and suppress it; auto-replies are recorded and do not stop follow-ups; opt-out phrases from `outreach.policy` suppress the contact before any AI runs; replies from unknown senders are never answered automatically. AI replies are debounced 15 s, use approved knowledge only, and go to a person for pricing, negotiation, legal, anger, requests for a person, low confidence, guardrail hits (prices, timelines, guarantees, discounts, links not backed by approved material) or instruction-like text in the prospect's message.

## WhatsApp campaigns

A campaign sends one approved template to people whose permission is on record (`consentStatus = GRANTED`), a few at a time. Numbers found online never qualify. When someone answers, the same AI conversation agent as everywhere else takes over; Meta, WATI and AiSensy only carry messages.

The worker checks every minute (`apps/worker/src/messaging/whatsapp.ts`): campaign and company limits over the last 24 hours, the send window, the market switch, the number of days since the last template, and the share of people who asked to stop. It pauses a campaign by itself when that share passes `pauseAtStopRate` (from 20 messages on) or when the provider reports a blocked account or a bad template. `sendMessage` checks permission again just before each message leaves. Within 24 hours of a person's last message the AI writes freely and, if the chat goes quiet, once more; after that only a template can go out.

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/whatsapp/overview` | `campaigns:read` | Provider, what it can do, last 30 days, limits |
| GET · POST | `/whatsapp/templates` | `campaigns:read` / `campaigns:manage` | POST adds one by hand (AiSensy) |
| POST | `/whatsapp/templates/sync` | `campaigns:manage` | Reads the approved templates from Meta or WATI |
| PUT | `/whatsapp/opening-template` | `settings:manage` | The template used after a call and outside the 24 hours |
| GET | `/whatsapp/opt-ins?search=&page=` | `leads:read` | Who agreed, how and when; who asked to stop |
| POST | `/whatsapp/opt-ins` | `campaigns:manage` | `{ method, proof, agreedOn, confirmed: true, agentKey?, people[] }`, up to 1,000. Suppressed and withdrawn people stay blocked |
| GET · POST | `/whatsapp/campaigns` | `campaigns:read` / `campaigns:manage` | With results: sent, delivered, read, replied, stopped, hot, meetings |
| PATCH · DELETE | `/whatsapp/campaigns/:id` | `campaigns:manage` | Daily limit and auto-add; only a campaign that never started can be deleted |
| POST | `/whatsapp/campaigns/:id/start` | `campaigns:manage` and `approvals:decide` | Starting approves the text for everyone on the list |
| POST | `/whatsapp/campaigns/:id/pause` | `campaigns:manage` | Queued messages go back in line |
| GET | `/whatsapp/campaigns/:id/people?page=` | `campaigns:read` | Status and reason per person |
| POST | `/webhooks/wati/:secret` | public, secret path | WATI messages and statuses. WATI does not sign its webhooks |

Limits are the setting `whatsapp.config`.

## Meetings

Times are offered by code, never by the model: free slots come from Google Calendar free/busy (plus every meeting we already booked), inside `meetings.config` working hours, after the notice period, with buffers, spread over different days, and shown in the prospect's time zone. When a prospect asks for a call, the AI writes one friendly line and the numbered slots are appended to it. A meeting is booked only when the prospect's own message picks one of the offered numbers (the model must quote their words, and the quote is checked); free/busy is checked again before booking, and a taken slot is re-offered. Booking creates the calendar event with a Google Meet link and an invite, sends a confirmation, moves the lead to MEETING_BOOKED, schedules reminders (`reminderHoursBefore`) and writes a briefing for the rep. If the lead already has an upcoming meeting, a new pick moves it instead of creating a second one. With `requireApprovalToBook` a person approves each booking (MEETING approval) after the prospect picks. Without Google connected, development uses a labelled mock calendar (`meet.invalid` links).

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/meetings?from=&to=&status=&leadId=&limit=` | `leads:read` | Own meetings and leads, or all with `leads:read_all` |
| GET | `/meetings/:id` | `leads:read` | With lead, contact, organizer, briefing |
| POST | `/conversations/:id/propose-meeting` | `meetings:manage` | 202. Offers free slots to the prospect in the thread |
| POST | `/meetings/:id/cancel` | `meetings:manage` | `{ reason, notifyProspect? }`. Deletes the calendar event (Google emails the attendee) and tells the prospect |
| POST | `/meetings/:id/outcome` | `meetings:manage` | `{ status: COMPLETED/NO_SHOW, note? }`. Only after the start time; the note goes on the lead |
| POST | `/meetings/:id/briefing` | `meetings:manage` | 202. Regenerate the briefing |
| POST | `/approvals/:id/approve` | `approvals:decide` | For MEETING approvals: books (or moves) the slot the prospect picked |

Prospect-driven: "can we move it?" gets fresh slots, and their pick moves the event (old reminders are ignored); "cancel" goes to a person. The worker asks the organizer for the outcome 30 minutes after each meeting ends. Google must be (re)connected with the calendar scopes; `GET /integrations` shows `calendar: google | mock | reconnect …`.

## Usage and costs

| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/usage/summary` | `usage:read` | `aiMode` (mock/live), today and month spend vs limits (USD and INR), per-model breakdown |
| GET | `/usage/logs?limit=&provider=` | `usage:read` | Individual calls |
| GET | `/agents/queues` | `agents:read` | Job counts per queue (waiting, active, delayed, failed, completed) |

## Error format

```json
{ "statusCode": 403, "message": "Missing permission: settings:manage" }
```

Common codes: `400` validation, `401` not signed in / bad token, `403` missing permission, `404` not found, `409` already exists, `429` rate limited.

## Team features

- **WhatsApp commands.** A message from a user's own number (Setup → Users → WhatsApp number) is an instruction, not a prospect: `take over`, `pause`, `resume`, `send the food demo`, `hot`, `today`, optionally with a company name. The sender's panel permissions apply and each action is in the audit log. Needs the Meta WhatsApp webhook; AiSensy does not deliver incoming messages here.
- **Hand-on.** An ultra-hot lead goes to its owner, then (after `alerts.config.handOnMinutes`) to the next desk owner or sales rep, 08:00–21:00 in their time zone. The lead is reassigned each time and returns to the first person if nobody responds.
- **Morning report.** Once a day per sales rep, in the app and, with an approved template, on WhatsApp.
- **Events.** `events.config` posts `lead.created`, `lead.ultra_hot`, `meeting.booked` and `deal.won` to an https address, signed and retried. See `infrastructure/n8n/README.md`.
- **Claude (MCP).** `POST /api/v1/mcp`, stateless, with a personal key from Setup → My settings. Tools: `my_day`, `hot_leads`, `search_leads`, `get_lead`, `meetings`. Read-only and limited to the leads the key's owner can see.

## Public pages (chat button, QR code, forms)

No sign-in. Set up in Setup → Integrations → "Chat button, QR code and forms" (`capture.config`).

| Path | What it does |
| --- | --- |
| `GET /api/v1/p/chat` | Opens WhatsApp with a typed greeting, or the enquiry form while no number is set. The button and QR code use it, so the number can change after printing. |
| `GET /api/v1/p/widget.js` | Script for a floating chat button: `<script src=".../api/v1/p/widget.js" async></script>` |
| `GET /api/v1/p/webchat` | Chat window where the AI answers (off until switched on in Integrations). The button opens it inside the visitor's page. |
| `POST /api/v1/p/webchat/start`, `POST .../send`, `GET .../messages` | Used by the chat window. `start` returns a token for that one chat, sent back in `x-chat-token`; only its hash is stored. `messages?seen=<version>` waits up to 25 seconds for news. Limits: `dailyFormLimit` new chats and forms a day, 60 messages a day per chat. |
| `GET, POST /api/v1/p/contact` | Enquiry form. Ticking the WhatsApp box is stored as an opt-in. |
| `GET, POST /api/v1/p/refer` | Referral form. The friend must have agreed; no WhatsApp opt-in is recorded. |

Entries become leads the same way as IndiaMART enquiries. At most `dailyFormLimit` are accepted in 24 hours.

Demo files (PDF or MP4, up to 16 MB) are uploaded with `POST /api/v1/demos/file` and served at `/api/v1/d/<token>/file`.

# Database design

PostgreSQL 17 + pgvector, managed with Prisma 7. Schema: [`packages/database/prisma/schema.prisma`](../packages/database/prisma/schema.prisma). Migrations: `packages/database/prisma/migrations`.

## Core relationships

```mermaid
erDiagram
    Role ||--o{ RolePermission : grants
    Permission ||--o{ RolePermission : "granted by"
    Role ||--o{ User : has
    User ||--o{ RefreshToken : owns

    Campaign ||--o{ CampaignOffering : targets
    Offering ||--o{ CampaignOffering : "targeted by"
    Offering ||--o{ CaseStudy : "proven by"
    Offering ||--o{ KnowledgeDocument : "documented by"
    KnowledgeDocument ||--o{ KnowledgeChunk : "split into (vector)"

    Company ||--o{ Contact : employs
    Company ||--o{ Lead : "pursued as"
    Company ||--o{ WebsiteAudit : "audited by"
    WebsiteAudit ||--o{ AuditFinding : contains
    AuditFinding }o--o| Offering : recommends

    Campaign ||--o{ Lead : produces
    User ||--o{ Lead : "assigned"
    Lead ||--o{ Evidence : "justified by"
    Lead ||--o{ LeadOfferingMatch : "matched to"
    Offering ||--o{ LeadOfferingMatch : "matched by"
    Lead ||--o| LeadScore : "current score"
    Lead ||--o{ LeadScoreHistory : "score changes"
    Lead ||--o{ LeadFact : remembers
    Lead ||--o{ Note : has

    Lead ||--o{ Conversation : has
    Contact ||--o{ Conversation : "talks in"
    Conversation ||--o{ Message : contains
    Message ||--o{ LeadFact : "source of"
    Lead ||--o{ Meeting : books
    Lead ||--o{ FollowUp : schedules
    Message ||--o| FollowUp : "sent as"
    Lead ||--o{ Approval : requires

    AgentRun ||--o{ ToolCall : made
    AgentRun ||--o{ UsageLog : cost
    AgentRun ||--o{ AgentRun : spawned
    Lead ||--o{ AgentRun : "worked on by"
```

Standalone tables: `Suppression`, `IntegrationCredential`, `WebhookEvent`, `SystemSetting`, `AuditLog`, `Notification`.

## Table groups

| Group | Tables | Notes |
|---|---|---|
| Identity | User, Role, Permission, RolePermission, RefreshToken | Code checks permission keys, not role names. Refresh tokens stored as SHA-256 hashes, grouped in families for reuse detection |
| Catalogue | Offering, CaseStudy | One `Offering` table with `kind` PRODUCT/SERVICE. `pricingGuidance = null` means the AI may not discuss price. `verifiedOnWebsite` separates confirmed offerings from ones taken from the brief |
| Campaigns | Campaign, CampaignOffering | Limits, schedule, channels, approval policy, budget per campaign |
| CRM | Company, Contact, Lead, Evidence, LeadOfferingMatch, Note | Company dedupe via `domain` / `dedupeKey`; one lead per company per campaign |
| Scoring | LeadScore, LeadScoreHistory | Signals + per-dimension points + explanation; history keeps every change and its cause |
| Memory | LeadFact, Conversation.summary, Lead.summary | Facts point to their source message/URL; summaries are a cache, never the source of truth |
| Conversations | Conversation, Message | `mode` AI/HUMAN/PAUSED + `lockToken` prevent AI and human replying at once; `idempotencyKey` prevents double sends |
| Audits | WebsiteAudit, AuditFinding | `basis` CONFIRMED vs INFERRED; `cacheUntil` avoids re-auditing |
| Knowledge | KnowledgeDocument, KnowledgeChunk | `embedding vector(1536)`; only `isApproved` documents are used in prospect-facing answers |
| Scheduling | Meeting, FollowUp | `Meeting.confirmationMessageId` records the prospect's explicit confirmation |
| Agents & cost | AgentRun, ToolCall, UsageLog | Every LLM/tool/API call is attributable to a run, lead and campaign; estimated vs actual cost |
| Governance | Approval, Suppression, IntegrationCredential, WebhookEvent, SystemSetting, AuditLog, Notification | Credentials AES-256-GCM encrypted; webhooks idempotent on `(provider, externalId)` |

## Idempotency keys

| Operation | Guarantee |
|---|---|
| Webhook processing | `WebhookEvent @@unique([provider, externalId])` |
| Sending a message | `Message.idempotencyKey @unique`, plus `@@unique([conversationId, externalId])` |
| Lead creation | `Lead @@unique([companyId, campaignId])`, `Company.dedupeKey @unique` |
| Meeting booking | `Meeting.idempotencyKey @unique`, `calendarEventId @unique` |
| Contacts | `Contact @@unique([companyId, emailNormalized])` |

## Vector search

The `vector` extension is created in the first migration. There is deliberately **no HNSW index yet**: Prisma cannot represent one, so it would try to drop it on every migration, and an exact scan over a few thousand chunks takes milliseconds. When the knowledge base passes roughly 50,000 chunks, add the index with a separate SQL step after `migrate deploy`:

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS "KnowledgeChunk_embedding_hnsw_idx"
  ON "KnowledgeChunk" USING hnsw ("embedding" vector_cosine_ops);
```

## Commands

| Task | Command |
|---|---|
| Start Postgres + Redis | `pnpm db:up` |
| Create a migration after editing the schema | `pnpm db:migrate --name <change>` |
| Apply migrations (production) | `pnpm db:deploy` |
| Seed roles, admin, settings, catalogue (safe to re-run) | `pnpm db:seed` |
| Browse data | `pnpm db:studio` |

# Security checklist

What the platform enforces, and what the operator must do. Go through **Before go-live** once, and **Regularly** on a schedule.

## Enforced by the code and configuration

**AI boundaries**
- [x] Models get no shell, SQL or arbitrary HTTP: only registered tools with validated input, permission checks and an audit row per call.
- [x] Website and message content is wrapped as untrusted data; instruction-like text is flagged and never authorises an action.
- [x] Sends, bookings and approvals are decided by backend state, not model text. Meetings book only after the prospect picks a numbered slot.
- [x] Hard daily and monthly spending limits across all AI and paid APIs; emergency stop and per-agent pause.

**Network**
- [x] Only Nginx publishes ports. Postgres and Redis are on the internal network; Redis requires a password.
- [x] Only three API paths are public (WhatsApp webhook, unsubscribe links, Google OAuth callback); the rest of the API is reachable only from the dashboard container.
- [x] TLS 1.2/1.3, HSTS, HTTP → HTTPS redirect, requests for unknown host names dropped.
- [x] Rate limits: sign-in 10/min per IP at Nginx plus 5/min in the API; public endpoints 30/min; general traffic 30/s.
- [x] Outbound fetches pass an SSRF guard (no private, loopback, link-local or metadata addresses; re-checked on redirects).

**Sessions and the dashboard**
- [x] API tokens never reach browser JavaScript: httpOnly, Secure, SameSite=Lax cookies held by the dashboard proxy.
- [x] Refresh tokens rotate; reuse of an old one revokes the whole session family.
- [x] Mutations need a custom header and a same-origin check (CSRF). Post-login redirects are limited to this site.
- [x] Content-Security-Policy, X-Frame-Options DENY, nosniff, strict Referrer-Policy on dashboard pages.
- [x] Role-based permissions on every API route; the live-update stream sends only topic names, never data.

**Data**
- [x] Passwords hashed with argon2id. Integration credentials encrypted with AES-256-GCM; never returned to the dashboard.
- [x] WhatsApp webhooks verified with the Meta signature; unsubscribe links are signed.
- [x] Unsubscribes, opt-out replies, bounces and complaints suppress contacts automatically; consent is recorded for WhatsApp.
- [x] Every mutation is written to the audit log.
- [x] Production refuses example secrets, the development database password and localhost URLs.
- [x] Containers run as the unprivileged `node` user; logs rotate; backups are written owner-only.

## Before go-live (operator)

- [ ] All secrets in `.env` generated on the server (`openssl rand`), `.env` is `chmod 600`, and a copy is in a password manager.
- [ ] SSH: keys only, root login off; `ufw` allows only 22, 80, 443; unattended security upgrades on.
- [ ] `infrastructure/scripts/smoke.sh` passes.
- [ ] Seed admin password changed in the dashboard and removed from `.env`; each person has their own account with the narrowest role that works.
- [ ] Backups run nightly, are copied off the server (`BACKUP_RCLONE_REMOTE`), and a restore has been tested.
- [ ] Spending limits set both in **Settings → budget.global** and in the OpenAI dashboard.
- [ ] Sending domain has SPF, DKIM and DMARC; outreach is from a separate domain, not appzeto.com's main mailbox.
- [ ] WhatsApp: only to people who opted in or wrote first; templates approved by Meta.
- [ ] Legal review of outreach wording, privacy notice and retention period (see architecture.md §11).
- [ ] First campaign runs with approval required for every first email.

## Regularly

| When | What |
|---|---|
| Weekly | Review **Agents** (failed runs) and **Usage**; merge Dependabot security updates after CI passes |
| Monthly | Review users and roles; deactivate leavers. Review the audit log for unexpected settings changes. Check that off-server backups are arriving |
| Quarterly | Restore drill on a spare server. Rotate `JWT_*` secrets (signs everyone out). Review the do-not-contact list and data retention |
| On suspicion of a leak | Emergency stop; rotate the affected secret (OpenAI key, Google OAuth client, Meta token, `JWT_*`); disconnect and reconnect Google; review the audit log |

`ENCRYPTION_KEY` cannot simply be rotated: changing it makes stored credentials unreadable. Rotate it by disconnecting integrations, changing the key, and connecting them again.

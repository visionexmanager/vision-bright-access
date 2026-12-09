# VisionEX ISP Management

An isolated, internal management layer around the existing **PI / Proradius** customer portal
(the owner's ISP portal). It gives authorised admins a web console and a WhatsApp admin channel to look
up customers, check RADIUS/session state, and — behind confirmation, audit and kill switches —
suspend, resume or activate service.

**It is not a VisionEX product feature.** It shares no database, no code path and no UI with the
public site, and the public WhatsApp assistant has no route into it.

## Status (read this first)

| Area | State |
| --- | --- |
| Service code, schema, RBAC, audit chain, WhatsApp admin, kill switch, admin UI | **Built and tested locally** (113 automated tests, in-process PostgreSQL) |
| PI read adapter | Built against the **API paths the PI web app itself calls**. Response shapes were never observed (no credentials during discovery), so field mapping is tolerant and fails safe to `UNKNOWN`. Run `npm run pi:probe` with a read-only account to replace the guesses with facts. |
| Owner desk on WhatsApp | The separate bridge (`src/bridge.ts`) answers **customer status**, **ping**, a customer's **plans** and **last sessions**, a **subscriber summary** and **who expires soon**, and does **Reset MAC** and **disconnect** by exact username, behind a confirm. **Suspend** and **activate** use PI's one toggle: the state is read before sending and again after. **New user** asks username, name, phone and address (either can be skipped), plan and password; the password is written to no table or log, and the account is called created only when it is in the list. A renewal confirm also offers **another speed**: for an expired account it is part of the renewal, for a running one it is PI's change of service, which does not renew. **Customer reminders** (off until turned on there, after a confirm showing both texts) message customers 2–3 days before the end, a day or less before, once ended, and when renewed (end date a week or more later), in daytime, from the hourly `trial-billing` task `isp_reminders`; the owner types the Whish number written in them; Meta must have approved the templates in `_shared/whatsappIspReminder.ts`. **Refill** (extra quota) and **add-on** list what PI offers the account, each with its price. **Refill**, **add-on**, **renew**, **change speed**, **add days** and **reset FUP** are charged (or refunded): the price is shown with the confirm, asked again before sending, and good once for ten minutes. Nothing else it can send changes a subscriber. **Staff** (up to five numbers the owner adds with `/isp staff add <number>`, removes with `/isp staff remove <number>`, lists with `/isp staff`) get the same desk with the reads only (status, ping, last sessions, summary without the owner's balance, expiring) and **Reset MAC** by exact username behind a confirm (it costs nothing); no plans, no prices, no renewal check; nothing that charges or changes a subscriber, and not the reminders, is in their menu or reachable by a tap or a typed word. **Edit details** (owner only, never staff): the bridge reads the subscriber through the panel's own edit endpoint (the record includes the password, held in memory only, never stored, logged or worded), rebuilds the panel's whole save body with exactly one detail changed (name, address, phone, email, note, password, region, nationality, building; no billing field), and `writeClient` lets through that one `PUT /api/user/` shape only. Quote, confirm, re-read (refuses if the record moved), send once, read back: anything else than the same record is reported as unsure. **Menu**: no "More" row. Two reads (summary, who expires), three groups (about a customer; subscriptions; account actions), new user, reminders. The list of who expires is also sent as taps: a tap opens that customer's card (renew, add days, reset MAC, edit and the rest, with the exact username already named), and a finished step for one username carries buttons (next step, the customer's actions, the menu). Staff get the same card with only their own actions. **Also**: *Lapsed* (expired in the last 90 days, not renewed; `/lapsed` is the summary route), *Find by name* (`/find`: up to nine matches to tap, owner only), *Recent customers* (the last five usernames, table `isp_desk_recent`, usernames only), and *Show password* (`/password`: one exact username, behind a confirm, sent only to the owner's chat, never stored or logged). Staff get none of these. |
| PI write operations (this service) | **Not implemented on purpose.** PI's bulk-action payloads were never observed. Writes are driven by a captured template file; with none, every write reports "not available". |
| Deployed to Hetzner | **No.** Needs inputs only the owner can give — see `docs/DEPLOYMENT.md`, "What is still required". |
| WhatsApp verified end to end | **No.** Needs Meta credentials and the relay hookup. Signature, replay, enrolment, unlock and the full button flow are tested with a recording sender. |

## Layout

```
services/isp-management/
  src/            API, worker, providers, WhatsApp admin
  migrations/     SQL (checksummed, idempotent; *.down.sql is manual-only)
  web/            React admin console (built and served by the API, same origin)
  deploy/         Dockerfile, compose, nginx, systemd, scripts
  scripts/        dev-server (fictional data), pi-contract-probe (read-only)
  test/           113 tests
  docs/           ARCHITECTURE, SECURITY, DEPLOYMENT, RADIUS, WHATSAPP-ADMIN, BACKUP-RESTORE, OPERATIONS, INCIDENT-RESPONSE
```

## Develop

```bash
npm ci && npm --prefix web ci
npm run typecheck && npm test
npm run build
```

Local run with fictional data (no real system is touched):

```bash
ISP_ENV=development ISP_PUBLIC_ORIGIN=http://localhost:8443 DATABASE_URL=postgres://unused \
ISP_ENCRYPTION_KEY=$(openssl rand -base64 32) ISP_SESSION_PEPPER=$(openssl rand -base64 32) \
ENABLE_RADIUS_WRITE=true ENABLE_CUSTOMER_SUSPENSION=true REQUIRE_MFA=false \
DEV_ADMIN_PASSWORD='choose-a-local-password-1' npx tsx scripts/dev-server.ts
```

`.env.example` lists every variable by name only. Real values live outside the repository.

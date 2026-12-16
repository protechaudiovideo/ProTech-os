# Go-live checklist

Prepared Dec 10 for the end of Phase 6. Nothing here has been done yet: the first production deploy, the final
data copy and every switch below happen only with Ben (plan §10). Items marked **you only** need Ben's login or a
secret.

## 1. Before the first production deploy

1. Phases 5 and 6 signed off (`docs/phase-5-exit.md`; the Phase 6 rehearsal, `docs/phase-6-plan.md`).
2. Merge the build branch into `main` (production deploys from `main`). The lead does this only after Ben says so.
3. Production settings in Vercel (**you only**; Production environment). Already set for production: `DATABASE_URL`
   and the Neon settings, `BLOB_READ_WRITE_TOKEN`, `CRON_SECRET`, `VAPID_*`, `GOOGLE_CLIENT_ID`/`SECRET`,
   `DTOOLS_API_KEY`/`DTOOLS_BASIC_AUTH`. Still to add:
   - `APP_URL`: the address people will use (e.g. the custom domain).
   - `DATA_ENCRYPTION_KEY` (32 random bytes, base64: `openssl rand -base64 32`): the same value as on Preview if rehearsal data should stay readable, otherwise a new one.
     It unlocks encrypted Intake fields, saved Account Balances logins and ProTrack's Gmail connection.
   - `ALLOW_PRODUCTION_MIGRATIONS=true` for the first deploy, so the database tables are created.
4. Domain: point the ProTech OS domain at the Vercel project (**you only**).
5. First admin: sign in and make the owner account (`scripts/create-owner.ts` or the setup code, as in Phase 1).

## 2. The final data copy

1. Add the `SRC_*_DATABASE_URL` settings to **Production** (the same values as for the rehearsal).
2. Set `ALLOW_PRODUCTION_DATAMOVE=true`. (`REHEARSAL_DATABASE_URL` is Preview-only and never affects production.)
3. Run each app's copy from Admin → Data move **before anyone uses that module in production** (see "Seeded defaults"
   in `docs/phase-6-plan.md`). Then run the file export per app.
4. Review the checks and unmatched lists, then remove `ALLOW_PRODUCTION_DATAMOVE` and the `SRC_*` settings.
5. The Replit apps keep running as the backup. From this day new work goes into ProTech OS.

## 3. What starts running on its own in production

Vercel runs scheduled jobs only on production. Once production is live, these run by themselves. Nothing leaves
ProTech OS until the switches in section 4 are on.

| Job | When | What it does in production |
| --- | --- | --- |
| `dtools-sync`, `projects-dtools-import` | hourly | Read D-Tools Cloud (read-only) |
| `crm-follow-ups` | daily | Follow-up reminders inside ProTech OS |
| `sign-worker` | every minute | Sign emails and reminders (held until `OUTBOUND_ENABLED`, and need `RESEND_API_KEY`) |
| `projects-inventory-sync` | every minute | Projects → Inventory stock deductions (inside ProTech OS) |
| `projects-package-sync` | every 30 min | Projects ↔ ProTrack (only if package sync is switched on) |
| `protrack-email-checks` | every minute | Reads the connected Gmail (only after Gmail is connected) |
| `timeclock-minute`, `timeclock-overtime-watch`, `timeclock-paychecks`, `timeclock-calendar-digest` | minute / hourly / daily | Reminders, overtime alerts, paycheck drafts, calendar digest (in-app notifications; Wise auto-send stays off) |
| `autosms-scheduler` | every 10 min | Prepares texts; they are **held** until ClickSend keys and `OUTBOUND_ENABLED` |
| `missioncontrol-outbox` | every 5 min | Sends held answers to Grok once `OUTBOUND_ENABLED` and the Grok webhook settings are set |
| `balances-snapav`, `-snapone`, `-origin`, `balances-summary` | every 15 min (each site due every 3 h); daily | **Log in to the distributor sites and read balances**, once their logins are set for Production |
| `datamove-worker` | every minute | Only while a data copy is running |
| `core-cleanup` | daily | Expired sessions and codes |

## 4. Switches Ben turns on, one at a time

| Setting | Turns on | Also needs |
| --- | --- | --- |
| `OUTBOUND_ENABLED=true` | Anything leaving ProTech OS: emails, texts, Grok answers, Inventory/Gavin alerts | Each service's keys (below) |
| `RESEND_API_KEY`, `SIGN_NOTIFY_EMAIL` | Sign emails | `OUTBOUND_ENABLED` |
| `CLICKSEND_USERNAME`, `CLICKSEND_API_KEY`, `CLICKSEND_FROM`, `AUTOSMS_WEBHOOK_SECRET` | Auto SMS texts and replies (rotate the old key first, A-SMS-03) | `OUTBOUND_ENABLED`, ClickSend inbound rule (attention 19) |
| `GROK_WEBHOOK_URL`, `GROK_WEBHOOK_KEY` | Mission Control answers to Grok | `OUTBOUND_ENABLED`; GrokBot bot token (attention 20) |
| `GAVIN_ALERT_WEBHOOK_URL`, `GAVIN_ALERT_WEBHOOK_SECRET` | Inventory's alerts to Gavin | `OUTBOUND_ENABLED` |
| `BALANCES_PAYMENTS_ENABLED=true` | Paying distributor invoices for real | `OUTBOUND_ENABLED`; Admin only; $25,000 stop |
| `SNAPAV_*`, `SNAPONE_*`, `ORIGIN_*` | Account Balances readers | `DATA_ENCRYPTION_KEY` |
| `OPENAI_API_KEY` | Only Fieldline's Studio transcript analysis in Proposals (to be merged into Consultations, B3). Inventory voice was removed (cut list A1) and Projects' AI checklist and manual identification use the Claude key (`ANTHROPIC_API_KEY` or the one pasted on Admin → Integrations) since cut list A11 | |
| `UPS_*`, `FEDEX_*`, `USPS_*` | ProTrack carrier tracking (read-only) | |
| `WISE_API_TOKEN`, `GOOGLE_PLACES_API_KEY` | Timeclock Wise status/quotes, address search | |
| Projects → Settings → Features → Package sync | Projects reading ProTrack | |

## 5. Never set in ProTech OS

These came from the Replit apps calling each other. In ProTech OS the modules talk to each other inside the server,
and these settings only take effect on Replit or for local tests: `INVENTORY_BASE_URL`, `INVENTORY_API_KEY`,
`PROJECTS_API_KEY`, `PACKAGE_TRACKER_API_KEY`, `REPLIT_DEPLOYMENT`, `PRIVATE_OBJECT_DIR`, `MC_PUSH_KEY`,
`MC_ACCESS_TOKEN`.

## 6. After go-live

- Point GrokBot (and Gavin) at ProTech OS: `docs/grokbot-switch.md`.
- Watch the first day: Admin → Data move checks, each module's settings page, and the notifications bell.
- The Replit apps stay running until Ben decides to retire them; nothing on Replit is changed by ProTech OS.

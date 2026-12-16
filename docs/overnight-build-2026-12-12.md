# Overnight build, Dec 12, 2026 (D-42)

Ben asked for everything in the platform plan (`docs/platform-review-2026-12.md`) to be built overnight with agents, without questions, and for a morning list of what he needs to know. This is that list. Everything is on branch `claude/phase-5` and runs on the preview at https://protech-os-git-claude-phase-2-pro-tech-audio-video.vercel.app.

Ground rules held throughout:
- Nothing is sent, paid or ordered by the app.
- Every outside connection stays off until its key is added and it is switched on.
- No data was deleted.
- Production and `main` are untouched.
- Notion was only read.

## What was built (plan section → where)

| Plan | Built | Feature doc |
|---|---|---|
| 5.1 Job spine | Every module links to the CRM job. The CRM project page is the job hub. One product catalog with rack fields. SOP equipment statuses (Staples → NextFab). D-Tools import merges with a difference report and "Reconciled". Inventory reservations count everywhere. | platform-spine.md |
| 4 / 7 Business rules | Admin → Business rules covers rates, terms, ship-to, PO naming, vendor routing, approval rules, order timing, visibility and proposal pricing. | platform-spine.md |
| 5.2 Today, inbox, notifications, search | Home is "Today", with role-based cards. One approvals inbox with dedupe and one-tap answers, wired to Mission Control, purchasing, change orders, invoices, service billing, renewals and meeting action items. One notification feed. Search covers everything. | today-inbox.md |
| 5.3 Lifecycle | Stage bar with "what's blocking". Kickoff checklist. T-2 readiness with pull list and sundries. Install dates and crew. Encrypted Logins. Client message schedule, prepared but all off. Closeout tab. | lifecycle.md, money-service.md |
| 5.4 Purchasing and GrokBot | Shortages become requests. Vendor routing produces prepared orders. Approvals follow your rules. GrokBot claims an order, places it and reports proof, and the app flags differences. Also the orders board, returns/RMA, vendor email inbox (off), tracking via EasyPost (off), and the 16th payment-run proposal. | purchasing.md |
| 5.5 Change orders | One rolling draft per job. Field capture by photo and note. Out-of-scope orders are added automatically. $125/hr per tech. Send → inbox → PDF. | lifecycle.md |
| 5.6 Daily report and My day | 8-section report: "to order" feeds Purchasing and scope changes feed the change order. Phone "My day" page. | lifecycle.md |
| 5.7 Money | Invoice milestones (50/40/10, 30/30/30/10) with a pre-send check and inbox approval. QuickBooks read-only (off). Labor variance. Timeclock now requires a job on on-site clock-ins, and warns about open clocks. | money-service.md |
| 5.8 Service desk | Tickets (covered vs billable), site equipment register, plans ($69/$169/$249/$489 a month), service billing approval. UniFi health (off). | money-service.md |
| 5.9 Proposals → replace D-Tools | Proposals start from a CRM customer. Pricing rules and crew labor rate. Payment schedules. Design racks. Client link with e-signature through Sign. Acceptance creates the job, a reconciled equipment list and milestones. Change-order proposals. | proposals-dtools-replacement.md |
| 5.10 Rack Builder | Rebuilt small: rack per job, size chips, "Add all from job", auto-arrange, three checks, lock for install, 3-page print with labels and QR. About 8 taps. | rack-builder.md |
| 5.11 One look | Shared page header and tabs everywhere. Intake, Sign, Proposals, Balances and calculators restyled. One component kit. Six-stage pipeline. One speaker and amp calculator. The customer page is the hub. | design-system.md, crm.md |
| 5.12 Communications | Integrations page for JustCall, Fireflies, Google Calendar (with the SOP rule checker) and Slack, all off. | integrations.md |

## Things Ben needs to know or decide

**To check or decide**

1. **Mike and money.** The Project Manager role has Proposals access, so Mike sees change-order prices, proposal pricing and plan list prices. He never sees invoices, payments, vendor balances or payment runs. If he shouldn't see prices at all, remove Proposals from the Project Manager role (Admin → Roles).
2. **Proposal pricing** (Admin → Business rules → Proposal pricing):
   - Invisible labor is set to 0%, because Notion lists both "mobilization 13%" and "invisible labor ~13%", and using both would charge twice.
   - PM is 4% of equipment plus labor.
   - Mobilization is 13% of labor.
   - The recommended-plan cutoffs are a guess: up to $15k Essentials+, up to $50k Priority, above that Proactive.
3. **Ship-to.** NextFab is the default, with ZIP 19122. Check the address.
4. **Service.**
   - Until you set a service rate, billing uses $125/hr per tech, rounded up to 15 minutes.
   - You still need to define what each plan tier covers.
5. **Inbox.**
   - Only you see it (it follows Mission Control's permission). Should Mike see items meant for him?
   - Reminders go after 1 day, 3 days, then weekly.
6. **Rack Builder.**
   - Project Managers can lock a rack but only Admins can unlock it. Raise Mike's Rack Builder access to "manage" if he should unlock.
   - The office printout uses device MSRP.
7. **Calendar rules.** Weekday service calls only get a warning. Bookings that break a rule are refused. Google events are created without guests.
8. **Projects statuses.** To add the missing SOP statuses to the dropdown, use Projects → Settings → Statuses → "Add missing SOP statuses". This isn't automatic because it changes package-sync order.

**To set up when you're ready.** Each of these is off until its key is added and switched on:
- GrokBot ordering: a bot token with Purchasing access (Admin → Bot tokens). Paste the "How GrokBot places orders" section of `docs/features/purchasing.md` into GrokBot's instructions.
- Vendor email inbox: `PURCHASING_INBOUND_EMAIL_SECRET`.
- Package tracking: `EASYPOST_API_KEY` and `EASYPOST_WEBHOOK_SECRET`.
- QuickBooks (read-only): `QBO_CLIENT_ID` and `QBO_CLIENT_SECRET`.
- UniFi health: `UNIFI_SITE_MANAGER_API_KEY`.
- JustCall, Fireflies, Google Calendar and Slack: the keys listed on the Integrations page.
- Client messages: Admin → Job settings. Each kind is off, and the "send from" address is empty.
- `OUTBOUND_ENABLED` stays off until you decide to let anything go out.

**Still open from before**
- KGEAR's database address (`SRC_KGEAR_DATABASE_URL`) for the data-move rehearsal.
- About 5 unmatched staff to invite (Admin → Data move → Unmatched).
- The file copy (photos, signed PDFs) through the Replit Shell.
- Snap One balances, which are blocked by its bot check. Check whether ADI shows them, or ask your rep for statements or API access.
- ADI ordering without D-Tools needs ADI API access (ask your rep), or emailed POs.

**Not built (by design or blocked)**
- Emailing proposals: sharing gives a link you copy.
- Writing invoices into QuickBooks.
- Stripe charging.
- "New proposal" from the customer page doesn't preselect the customer yet.

## Fixes found along the way
- Technicians could see D-Tools job prices through the customer and project APIs. Those prices are now sent only to people allowed to see money. The job hub hides the job price from technicians too.
- A helper's branch briefly broke the installed packages on the build machine. It was repaired with no effect on the app, and `.gitignore` now prevents it happening again.

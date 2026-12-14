# Feature lists

One file per app. Each feature has a stable ID, says what it does, why it works that way (with its source: code, `replit.md`, a Notion SOP, or marked "Inferred"), where it lives in the code, and how a test will prove it still works. Every module must pass all of its IDs before it is called done (plan §6–7).

Lists are built from the code running on Replit now. Where Replit and GitHub differ, Replit wins; see `../source-diff.md`. Some apps number IDs in blocks per area (for example Timeclock: 001–007, 010–021, …). Gaps are deliberate and IDs never get reused.

| App | File | ID prefix | Features | MCP tools | Open questions |
| --- | --- | --- | --- | --- | --- |
| ProTech Projects | [projects.md](projects.md) | PRJ | 105 (13 more removed, D-51) | 64 (10 D-Tools tools removed, D-51) | 10 |
| ProTrack | [protrack.md](protrack.md) | TRK | 121 | 35 | 12 |
| ProTech Inventory | [inventory.md](inventory.md) | INV | 71 (22 more removed, cut list A1/A2/A3/A9, Dec 14 2026) | 64 of 80 (16 removed, Dec 14 2026; 61 on ProTech OS MCP as inventory_*) | 9 |
| Timeclock Pro | [timeclock.md](timeclock.md) | TCK | 110 | 32 | 12 |
| Auto SMS | [auto-sms.md](auto-sms.md) | SMS | 67 | – | 12 |
| Rack Builder (rebuilt small, D-42) | [rack-builder.md](rack-builder.md) | RCK | 123 (old 001–113 marked kept/changed/removed) | 4 | 3 |
| Origin Calculator (one "Speaker & amp calculator" with KGEAR, plan 5.11) | [origin-calculator.md](origin-calculator.md) | ORG, DES | 81 + 6 | – | 8 |
| KGEAR Calculator | [kgear-calculator.md](kgear-calculator.md) | KGR | 33 | – | 6 |
| Project Intake Form | [intake-form.md](intake-form.md) | INT | 25 | – | 6 |
| ProTech Sign | [sign.md](sign.md) | SGN | 57 | – | 9 |
| Mission Control | [mission-control.md](mission-control.md) | MC | 49 | see file | 8 |
| Account Balances | [account-balances.md](account-balances.md) | BAL | 53 | – | 8 |
| Fieldline | [fieldline.md](fieldline.md) | FLD | 77 | see file | 9 |
| Customers (new, Phase 2; customer hub, plan 5.11) | [crm.md](crm.md) | CRM, CRM-HUB | 16 + 10 (5 removed, D-51) | 10 | 0 |
| Platform spine (new, Phase 7) | [platform-spine.md](platform-spine.md) | SPN | 28 (4 removed, D-51) | 5 | 0 |
| Integrations (new, plan 5.12; one admin Google Calendar, D-44) | [integrations.md](integrations.md) | INTG | 41 | 1 | 3 |
| One look across ProTech OS (plan 5.11; design system and phone navigation, D-45) | [design-system.md](design-system.md) | UI | 48 | – | 0 |
| Job lifecycle, readiness, change orders, daily report (plan 5.3, 5.5, 5.6) | [lifecycle.md](lifecycle.md) | LIF | 45 | 3 | 0 |
| Purchasing and the GrokBot connector (plan 5.4; request a return, Ben Dec 13) | [purchasing.md](purchasing.md) | PUR | 67 | 13 | 0 |
| Today, approvals inbox, notifications, search (plan 5.2) | [today-inbox.md](today-inbox.md) | TOD | 37 | 4 | 2 |
| Money, service desk and closeout (plan 5.7, 5.8, closeout in 5.3) | [money-service.md](money-service.md) | MNY, SVC | 53 | 4 | 0 |
| Proposals toward replacing D-Tools (plan 5.9, D-36) | [proposals-dtools-replacement.md](proposals-dtools-replacement.md) | FLD (100+) | 25 | 2 | 0 |
| Consultations: recording → transcript → draft proposal (wave 4B, D-43) | [consultations.md](consultations.md) | CNS | 40 | 3 | 0 |
| D-Tools move-out (D-43; removed from the OS, D-51) | [dtools-move.md](dtools-move.md) | DTM | 14 (24 rows removed, D-51) | 0 (1 removed, D-51) | 0 |
| Automations: proposal accepted → job set up, order approved → GrokBot, return requested → GrokBot, timing reminders, labor hours (Ben, Dec 13) | [automations.md](automations.md) | AUT | 30 | – | 0 |
| Payments and invoicing: invoices issued by ProTech OS, card and ACH through Stripe, the payments ledger, progress invoicing | [payments.md](payments.md) | PAY | 46 | – | 0 |
| Client portal: send, accept, sign and pay proposals and change orders | [client-portal.md](client-portal.md) | CLP | 36 | – | 0 |
| Accounting: QuickBooks Online sync (Ben, Dec 13) | [accounting.md](accounting.md) | ACC | 45 | – | 3 |
| Photos: CompanyCam-lite, take, mark up, caption, tag and organize job photos (Ben, Dec 13) | [photos.md](photos.md) | PHO | 53 | 2 | 0 |
| CompanyCam move: every CompanyCam photo into ProTech OS (Ben, Dec 13) | [companycam-move.md](companycam-move.md) | CCM | 47 | 1 | 0 |
| Files: company folders and a folder for every customer and job (Ben, Dec 13) | [files.md](files.md) | FIL | 29 | 2 | 0 |
| Parking tickets: photograph, read with Claude, Ben approves, Penny (GrokBot) pays on the PPA site (Ben, Dec 13) | [parking-tickets.md](parking-tickets.md) | PKT | 49 | 6 | 0 |
| ProTech Layout: floor-plan design plans tied to jobs (D-49; 37 built in ProTech OS, 7 roadmap) | [layout.md](layout.md) | LAY | 44 | – | 0 |
| Onboarding: Launchpad's technician training paths, practical sign-offs and readiness (D-49) | [onboarding.md](onboarding.md) | ONB | 37 | – | 0 |
| **Total** | | | **1,802** | | **125** |

Status: draft for Ben's review (Phase 0). Each app's open questions are at the end of its file.

Removed features (Ben, Dec 14 2026: the cut list in `../platform-redesign-2026-12.md` §3) stay in their files, marked "Removed (Ben, Dec 14 2026: cut list A…)", and are not counted above; their IDs are never reused. Cut list A4–A7, A9–A11: TRK-105 (and the delivery map in TRK-024); PRJ-023 and PRJ-066–071 (and the MCP tools `import_csv`, `import_excel`); FLD-001–003 and FLD-056; ORG-077; UI-012. Mission Control's in-shell inbox (A5) had no ID of its own: its MC features stay on the TV screen.

Removed in D-51 (Ben, Dec 14 2026: D-Tools is no longer used, so nothing is imported, synced, merged or compared with it), marked "Removed (D-51)" in their files and not counted above: PRJ-026, PRJ-027, PRJ-032, PRJ-076–080, PRJ-082–085, PRJ-087 and the ten `projects_*dtools*` MCP tools; CRM-001–005; SPN-050–053; the D-Tools move-out's run, page, job, cut-over and MCP rows (DTM). The tables and the data already copied stay.

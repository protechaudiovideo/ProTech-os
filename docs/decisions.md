# Decisions log

Ben's answers to Phase 0 questions. Each decision is also noted under the matching question in `docs/features/<app>.md`. Items marked **new feature** are additions Ben asked for, which the plan's "no unrequested features" rule now allows.

## 2026-12-09

| ID | Area | Decision | Effect on the build |
| --- | --- | --- | --- |
| D-01 | Fieldline (proposals) | Labor rates are editable data, not fixed from the SOPs. Admins can create several named labor rates. | **New feature:** a labor-rate list in proposals settings (create, edit, retire). A proposal or line picks a rate, and existing proposals keep the rate they were priced with. Replaces the hardcoded $125/h default. |
| D-02 | Fieldline | Payment options are created by the team with any percentages. | **New feature:** a list of named payment options (milestones and percentages totalling 100%). A proposal picks one and can still be adjusted. No built-in 30/30/30/10 and no SOP guard. |
| D-03 | Fieldline | Service plans are created and edited in Fieldline. | **New feature:** a service-plan library (name, description, price, terms) that proposals pick from. Nothing is taken from the SOPs. Each plan has a monthly and an annual price (D-17). |
| D-04 | Intake Form | Intakes are saved to a secure database, not just the browser. | **New feature:** submissions are stored in ProTech OS. Sensitive answers (alarm and lock codes, Wi-Fi and account passwords) are encrypted at rest and visible only to allowed roles. See D-15. |
| D-05 | Sign | ProTech Sign has never signed a real contract. It is being built to replace a paid DocuSign-type service. | No legal evidence to migrate; production rows are test data. The consent-wording fix (A-SGN-01) can be made freely. |
| D-06 | Timeclock | Reports use the QuickBooks Sunday–Saturday period. | Change: Admin Reports move from Monday-anchored to Sun–Sat periods (A-TCK-16 picked). TCK-053 and the reports features update accordingly. |
| D-07 | All apps | ProTech OS login replaces every public self sign-up. | No sign-up pages in Projects, ProTrack, Timeclock, Origin or KGEAR. Admins add users. Origin and KGEAR "dealer" accounts are not carried over. |
| D-08 | Rack Builder | Rack Builder needs serious rework later. | Ported as it is for now (Phase 4). Its open questions are deferred to that rework, which joins the "Later" list. |
| D-09 | Auto SMS | Text wording and date format can stay as they are. | No change. |
| D-10 | Timeclock | Notifications should be built into ProTech OS instead of Slack. | **New feature:** ProTech OS notifications for Timeclock events (overtime watch, reminders, clock events, approvals). Timeclock's Slack integration is not ported. Extended to every module, with phone push, in D-16. |

### Follow-up answers (same day)

| ID | Area | Decision | Effect on the build |
| --- | --- | --- | --- |
| D-11 | Timeclock | Drive time: the first 45 minutes of the drive to the job site in the morning and the first 45 minutes of the drive home are unpaid. Drives between jobs are paid. This applies across the board. | This is already the paycheck rule (TCK-100, per-worker allowance defaulting to 45 minutes). Every other hours figure must use it too: timesheet, Reports, the bots' hours summary (TCK-107 today counts all drive time) and the 32-hour warning. |
| D-12 | Timeclock | Overtime is any time over 40 hours in a week. | One rule everywhere: hours over 40 in a Sunday–Saturday week, after the drive-time rule. The four different overtime numbers become one. The 32-hour warning uses the same rule and also counts the shift in progress. Paid leave still does not count toward the 40. |
| D-13 | Origin | Fix the amp load labels so they make sense. | One scale on screen, in the PDF and in the rules doc: the calculator's own cutoffs (90%+ Risk, 85%+ High, 80%+ Above target, 30%+ Optimal, below Oversized), which match how it picks amps. |
| D-14 | Origin | Roles decide who can open Origin; drop the permission switches. | The five unenforced switches and Origin's own role-permission editor are not ported. ProTech OS roles (view/edit/manage) control the module. Resolves A-ORG-03. |
| D-15 | Intake Form | Both staff and clients fill it in. No intakes have been saved yet. | Staff fill it in inside ProTech OS. Clients use a public link, and their answers go to the same secure store (D-04). Nothing to recover or migrate. |
| D-16 | Notifications (all modules) | Everything moves off Slack. Notifications are in the app and pushed to phones; an iOS app comes later. | **New feature:** a ProTech OS notification centre with phone push. Built now on web push (works for an app saved to an iPhone home screen), with a native iOS app able to plug in later. Every Slack message in Projects, ProTrack, Inventory, Timeclock and the other modules becomes a notification with the same trigger and content. Slack buttons (snooze, day off, clock out now) become actions in the app. No Slack integration is ported. |
| D-17 | Fieldline | Service plans have both a monthly and an annual price. | Each plan in the service-plan library (D-03) stores both prices. |

## Phase 0 sign-off (2026-12-09)

| ID | Decision |
| --- | --- |
| D-18 | Ben approved all 13 feature lists as the parity baseline. Feature IDs are now fixed; later changes are recorded here. |
| D-19 | Ben picked **all of `audit.md` section 3** (52 items). Each is built into the module it belongs to. Phase 1 covers the shared ones: ProTech OS login with no public sign-up, roles checked on the server, scheduled jobs instead of in-process timers, secrets only in settings, private file storage, and recording who made each change. See D-20 for the rest of the audit. |
| D-20 | Ben picked **option A** in `audit-to-pick.md`: the 191 items marked ✓ (every bug plus every small, low-risk fix). The other 42 audit items are ported as they behave today. |

## Phase 1 (2026-12-09)

| ID | Decision | Effect on the build |
| --- | --- | --- |
| D-21 | Ben: let users sign in with Google. | **New feature:** a "Sign in with Google" button, alongside email and password. Google only proves who someone is: it lets in people who already have a ProTech OS account, matched by verified Google email and then linked to that Google account. It never creates accounts (D-07 still holds). An invited person can use Google instead of choosing a password. Admins see a "Google" badge and can unlink it. The button appears once `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set. |

## Phase 2 (2026-12-09)

| ID | Decision | Effect on the build |
| --- | --- | --- |
| D-22 | Ben, on the first matching report: the two John Day records (C-397, C-185) are the same person, and so are the two Jim Raitt records (C-405, C-179). Kevin Baker (C-215) can be deleted. | Each review item gets three choices: **same person** (the extra record folds into the kept one, and its leads, projects and history move over), **remove** (hidden in ProTech OS), or **different people**. ProTech OS never writes to D-Tools during the build, so a folded or removed record stays that way through the hourly import, and an admin can restore it. Applied on the preview: John Day C-397 and Jim Raitt C-405 are kept, since they carry the projects, and Kevin Baker is removed. |
| D-23 | Ben: the Notion **Clients Knowledge Base** counts as customer history. | Each Client Profile goes into its customer's timeline: one profile entry (who they are, how to talk to them, status, link to Notion), plus one entry per Decision Log line, dated and typed by its source. Matching uses name plus site address, taken from the profile and its Project Profiles. A profile that doesn't match becomes one review item, which offers customers with the same name. Once Ben picks the customer, later imports go straight there. Notion is only read. |
| D-24 | Ben: D-Tools **opportunities** are proposal drafts from before a client accepts. They should be created in ProTech OS, not imported. | Opportunities are not imported. Proposal drafts are built in the Proposals module (Fieldline, Phase 3). |

| D-25 | Ben (Dec 9): Technicians get Projects edit. | Built-in Technician role has Projects **edit** (the app's Manager level); migration 0010 switches existing databases unless an admin changed the role. |
| D-26 | Ben (Dec 9): fix the three bugs that were also in the Replit apps. | Projects Regenerate/Retry regenerates; Returned clears Tested; Inventory text commands only accept whole approved numbers. |
| D-27 | Ben (Dec 9): Sign should convert Word to PDF with a free option. | Headless Chromium inside the ProTech OS function draws the file and prints a PDF (`server/sign/docx.ts`); the Replit app's safety checks still apply. Replaces A-SGN-09's LibreOffice. |
| D-28 | Ben (Dec 9): side-by-side screenshots by running the Replit snapshots locally (option B), with packages from the public npm registry. | Done for Sign, Proposals, Projects and Inventory (`docs/parity/`). |
| D-29 | Ben (Dec 9): **Phase 3 approved.** | Phase 4 starts on branch `claude/phase-4`. |
| D-30 | Ben (Dec 9), Mission Control sign-in: yes to all. | (a) Ben uses Mission Control with his normal ProTech OS login. (b) A TV or wall screen gets a **device link** from Admin: a long-lived login for that one screen, limited to Mission Control and revocable; it replaces the app's secret `/k/<token>` link. (c) GrokBot keeps pushing questions with the same payloads, to the ProTech OS address with a ProTech OS bot token. |
| D-31 | Ben (Dec 9): technicians can save their own KGEAR projects. | Built-in Technician role has KGEAR **edit** (migration 0012 unless an admin changed it). Projects stay private to the person who saved them. |
| D-32 | Ben (Dec 10): **Phase 4 approved.** | Phase 5 (Account Balances, ported as it is) starts on branch `claude/phase-5`. Item 18a (Timeclock payroll access for Project Managers) is still open. |
| D-33 | Ben (Dec 10): Account Balances "needs a ton of work. Build it but we need to make it work." Today Snap AV, Snap One, Origin and the banks / Rocket Money all fail or give wrong numbers. Don't build banks (Plaid) or Rocket Money yet; drop Rocket Money. Payment runs use the SOP rule. | Phase 5 rebuilds the three distributor readers to be reliable rather than porting them as they are: saved logins kept encrypted in the database, the last good numbers kept when a site fails, a clear reason per site (login refused, verification needed, page changed, timed out), few login attempts so an account is never locked, runs as ProTech OS jobs on Vercel (headless Chromium, as Sign's Word → PDF). Payment runs pre-select every open invoice due through the 15th of next month and stop for Ben over $25,000 (Notion SnapAV ordering SOP); paying stays off until Ben switches it on (plan §1). Plaid and Rocket Money are not built now (plan "Later"). Admin only. |
| D-34 | Ben (Dec 10), attention item 18a: yes. | Built-in Project Manager role has Timeclock **edit** (migration 0019 unless an admin changed it), acting as the app's `project_manager`: Reports and everyone's time, no payroll, paychecks or Wise. Only Admin sees payroll. Bot tokens using the `timeclock_*` admin tools must belong to an Admin. |
| D-35 | Ben (Dec 10–11): the Phase 6 rehearsal uses the Neon branch `rehearsal-preview` (schema only, auto-delete off), through a Preview-only `REHEARSAL_DATABASE_URL`; the Neon integration's shared entries are not split. | Previews with that setting run on the rehearsal branch; production never reads it. The first preview build (Dec 11, 12:06 AM ET) cleared the branch's 175 empty tables and applied all migrations. The preview starts with no users: Ben creates the first admin at `/setup` (Preview-only `SETUP_TOKEN`) and invites the team before the copy. |
| D-36 | Ben (Dec 12): ProTech OS **replaces D-Tools completely**. Once the app is fully built, proposals are made and sent from ProTech OS instead of D-Tools. | Plan 5.9: mirror D-Tools until then; ProTech OS proposals take over (customer link, sign, deposit) and an accepted proposal creates the job and its equipment lines. D-Tools is switched off only when nothing is missing. ADI ordering then goes through the ADI API (ask the rep) or emailed POs, not D-Tools. |
| D-37 | Ben (Dec 12): ProTech OS **prepares** orders; **GrokBot places them** through a connector. | Purchasing (plan 5.4) builds the order per vendor (lines, PO name, ship-to, payment method, courier note) and applies the approval rules. GrokBot reads prepared orders through ProTech OS MCP tools, places them, and reports back the order number, total, ship method and proof, which the app checks against what was approved. |
| D-38 | Ben (Dec 12): bots are GrokBot only (OpenBot is not used). **Linear stays** for issues and outstanding topics. | ProTech OS does not replace Linear. Its approvals inbox covers decisions and purchase approvals inside the app. |
| D-39 | Ben (Dec 12): technicians have **no purchasing**. Mike may see prices of sundries, but not the business's finances. | Field roles see scope only; Mike (Project Manager) sees sundry prices, not costs or margins of project equipment, totals, payroll or payments. His purchase limit: none set (D-41). |
| D-40 | Ben (Dec 12): project labor is **$250/hr** when it's Mike and Jules, and **$295/hr** when Alman is on the project (most projects from now on). The 40% invoice is due on the **first install day, which is equipment delivery day**. | Proposal pricing rules (plan 5.9) and milestone invoicing (plan 5.7) use these. Change-order labor: $125/hr per technician (D-41). |
| D-41 | Ben (Dec 12): Mike has **no set purchase limit**. Change-order labor is **$125/hr per technician**. When orders are placed follows the existing Notion buy-out rules (no new rule needed). Quick fixes from the platform review: go ahead. | Overrides the $100 (S90) limit for Mike and the $150/hr change-order rate (S65, 11/18). Purchasing follows the Buy-Out Standing Rules: accepted project + deposit cleared + reconciled list + inventory check + exact cart match, timing about T-14 / T-4 courier / T-2 recheck, otherwise Ben's yes. |

Open questions in the feature files that are still unanswered are settled when their module is built. Each is either asked then, or ported as it behaves today.

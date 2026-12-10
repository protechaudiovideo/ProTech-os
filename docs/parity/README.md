# Side-by-side screenshots: original apps vs ProTech OS

Taken on Dec 9, 2026. Each original app was run on this machine from its Replit code snapshot (Fieldline from
its GitHub checkout), with its own scratch Postgres database. Nothing on Replit, Vercel or any production
database was touched. ProTech OS ran from the current working tree on its own scratch database.

Both sides got the same fictional sample data through each app's own API (Fieldline/Proposals: Fieldline's own
`npm run seed`, and the same script run against the Proposals module's services). Screenshots were taken with
Playwright in Chromium: desktop at 1440×900 (2× pixels), phone as a Pixel 7. Long pages are cut off at about two
screens (desktop) or three screens (phone).

## Fixed after this check (Dec 9)

| What the check found | Fix |
| --- | --- |
| Sign: accent text and the signing page's signature box, "For …" label, "Go to next field" and message edge almost invisible | Sign's own accent uses now take ProTech's strong blue (ProTech's "accent" is a pale background colour) |
| Sign (phone): pre-filled name and date too large for their boxes, date cut off | The signing fields are exempt from ProTech's 16 px phone input rule |
| Sign: extra Delete button in the draft editor | Intended: the original couldn't delete drafts at all (SGN-041) |
| Proposals: two left menus squeeze every page (Review tab broken, Opportunities column cut off, text wrapping) | On desktop the ProTech sidebar folds to its icon rail inside Proposals and opens again on leaving |
| Proposals: lists lost their bullets and numbers | Browser list styles restored inside Proposals |
| Sign: on the sent-document page the "…" button dropped below Remind and Download | The buttons stay on one row |
| Projects: Settings → Account still had the app's own Change Password form | Points to the ProTech OS account page |
| Projects: no package-sync button | Intended: package sync is off until ProTrack joins ProTech OS |

File names: `<page>-<desktop|phone>-<side>.png`, where side is `replit` (original; `fieldline` for Proposals) or
`protech-os`.

Intended changes are not listed below: the ProTech OS shell (left sidebar, top bar) around every module,
ProTech colours and fonts, no login, sign-up or user-admin pages, and Projects' sidebar turned into section tabs.

How the originals were run locally (so some things look different for reasons that are not app differences):

- **Sign** needs Clerk and Replit App Storage. The original ran with a local stand-in for both: one signed-in
  staff user ("Pat Manager"), files on disk, and an email sender that always fails. Its SQL migrations are not in
  the snapshot, so its tables were rebuilt from the column names in its code. Because of the storage stand-in its
  Settings page says "File storage: Needs attention".
- **Projects** and **Inventory** ran in development mode. Inventory needed a dummy AI key to start (never used).
- The browser was only allowed to reach the local servers, plus public fonts and product photos (GET only).
  Stripe.js was blocked on both sides.
- Times and IDs differ between the two sides because the data was entered a minute apart.

Older single screenshots from earlier work are still here and are not part of this set:
`inventory-location-desktop.png`, `projects/detail-desktop.png`, `proposals/editor-phone.png`,
`proposals/library-preview.png`, `proposals/overview-preview.png`. Intake is in `intake/`.

## Sign

Original: ProTech Sign (Replit). ProTech OS: `/sign`.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Dashboard (desktop) | [dashboard-desktop-replit.png](sign/dashboard-desktop-replit.png) | [dashboard-desktop-protech-os.png](sign/dashboard-desktop-protech-os.png) | Matches (label and "Awaiting signature" count now in ProTech blue). |
| Dashboard (phone) | [dashboard-phone-replit.png](sign/dashboard-phone-replit.png) | [dashboard-phone-protech-os.png](sign/dashboard-phone-protech-os.png) | Matches. Sign's bottom tab bar is replaced by top tabs that scroll sideways, so Contacts and Settings start off screen. |
| Documents (desktop) | [documents-desktop-replit.png](sign/documents-desktop-replit.png) | [documents-desktop-protech-os.png](sign/documents-desktop-protech-os.png) | Pale "DOCUMENTS" label. Rest matches. |
| Documents (phone) | [documents-phone-replit.png](sign/documents-phone-replit.png) | [documents-phone-protech-os.png](sign/documents-phone-protech-os.png) | Pale label. Rest matches. |
| New document | [document-new-desktop-replit.png](sign/document-new-desktop-replit.png) | [document-new-desktop-protech-os.png](sign/document-new-desktop-protech-os.png) | Matches (label and upload icon now visible in ProTech blue). |
| Field editor (draft) | [document-editor-desktop-replit.png](sign/document-editor-desktop-replit.png) | [document-editor-desktop-protech-os.png](sign/document-editor-desktop-protech-os.png) | ProTech OS has an extra red "Delete" button in the top bar. Fields, recipients and side panel match. |
| Document view (sent) | [document-detail-desktop-replit.png](sign/document-detail-desktop-replit.png) | [document-detail-desktop-protech-os.png](sign/document-detail-desktop-protech-os.png) | Matches after the fix (Dec 9): the buttons stay on one row; a long title may wrap because ProTech's title font is wider. "Pending" vs "Viewed" is only because the link wasn't opened in this run. |
| Signing page (desktop) | [signing-page-desktop-replit.png](sign/signing-page-desktop-replit.png) | [signing-page-desktop-protech-os.png](sign/signing-page-desktop-protech-os.png) | Matches. Signature box, "FOR JANE SMITH", "Go to next field" and the message edge are visible in ProTech blue. |
| Signing page (phone) | [signing-page-phone-replit.png](sign/signing-page-phone-replit.png) | [signing-page-phone-protech-os.png](sign/signing-page-phone-protech-os.png) | Matches. The pre-filled name and date now fit their boxes. |
| Templates | [templates-desktop-replit.png](sign/templates-desktop-replit.png) | [templates-desktop-protech-os.png](sign/templates-desktop-protech-os.png) | Pale label. Rest matches. |
| Contacts | [contacts-desktop-replit.png](sign/contacts-desktop-replit.png) | [contacts-desktop-protech-os.png](sign/contacts-desktop-protech-os.png) | Pale label. Rest matches. |
| Settings | [settings-desktop-replit.png](sign/settings-desktop-replit.png) | [settings-desktop-protech-os.png](sign/settings-desktop-protech-os.png) | Matches ("File storage: Needs attention" on the original comes from the local run). |

## Proposals (Fieldline)

Original: Fieldline (GitHub `4fb7107`). ProTech OS: `/proposals/...`. Fieldline keeps its own left menu inside the
ProTech shell. Overview, Opportunities, the editor's Quoting and Review tabs, the full-page preview, the fixed
snapshot, Projects, Clients, Payments and Accounting were retaken after the fixes above (the ProTech sidebar now
folds to its icon rail here). The other rows were taken before, when Fieldline pages had about 560 px less width,
so their wrapping notes may no longer apply.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Overview (desktop) | [overview-desktop-fieldline.png](proposals/overview-desktop-fieldline.png) | [overview-desktop-protech-os.png](proposals/overview-desktop-protech-os.png) | Matches. The ProTech sidebar folds to its icon rail, so the page has nearly the original width. Fieldline's own menu has an extra item, "Rates, payments & plans". |
| Overview (phone) | [overview-phone-fieldline.png](proposals/overview-phone-fieldline.png) | [overview-phone-protech-os.png](proposals/overview-phone-protech-os.png) | Matches. Two headers are stacked: the ProTech top bar and Fieldline's own mobile header. |
| Opportunities (desktop) | [opportunities-desktop-fieldline.png](proposals/opportunities-desktop-fieldline.png) | [opportunities-desktop-protech-os.png](proposals/opportunities-desktop-protech-os.png) | Matches; all four board columns fit. |
| Opportunities (phone) | [opportunities-phone-fieldline.png](proposals/opportunities-phone-fieldline.png) | [opportunities-phone-protech-os.png](proposals/opportunities-phone-protech-os.png) | Matches, except "New opportunity" and the Board/List switch each move to their own line. Two stacked headers. |
| Proposals list (desktop) | [proposals-list-desktop-fieldline.png](proposals/proposals-list-desktop-fieldline.png) | [proposals-list-desktop-protech-os.png](proposals/proposals-list-desktop-protech-os.png) | Matches; client names wrap. |
| Proposals list (phone) | [proposals-list-phone-fieldline.png](proposals/proposals-list-phone-fieldline.png) | [proposals-list-phone-protech-os.png](proposals/proposals-list-phone-protech-os.png) | Matches (the table is cut off on the right in both). |
| Editor, Quoting tab (desktop) | [proposal-editor-desktop-fieldline.png](proposals/proposal-editor-desktop-fieldline.png) | [proposal-editor-desktop-protech-os.png](proposals/proposal-editor-desktop-protech-os.png) | Matches. |
| Editor, Quoting tab (phone) | [proposal-editor-phone-fieldline.png](proposals/proposal-editor-phone-fieldline.png) | [proposal-editor-phone-protech-os.png](proposals/proposal-editor-phone-protech-os.png) | Matches. Two stacked headers. |
| Editor, Overview tab | [proposal-editor-overview-desktop-fieldline.png](proposals/proposal-editor-overview-desktop-fieldline.png) | [proposal-editor-overview-desktop-protech-os.png](proposals/proposal-editor-overview-desktop-protech-os.png) | ProTech OS adds a "Labor rate" picker in Pricing. The Pricing card is narrow, so its help texts wrap a lot. |
| Editor, Scope & terms tab | [proposal-editor-scope-desktop-fieldline.png](proposals/proposal-editor-scope-desktop-fieldline.png) | [proposal-editor-scope-desktop-protech-os.png](proposals/proposal-editor-scope-desktop-protech-os.png) | Matches; narrower columns. |
| Editor, Review tab | [proposal-editor-review-desktop-fieldline.png](proposals/proposal-editor-review-desktop-fieldline.png) | [proposal-editor-review-desktop-protech-os.png](proposals/proposal-editor-review-desktop-protech-os.png) | Matches; the document preview has its normal width again. |
| Full-page preview | [proposal-preview-desktop-fieldline.png](proposals/proposal-preview-desktop-fieldline.png) | [proposal-preview-desktop-protech-os.png](proposals/proposal-preview-desktop-protech-os.png) | Matches; scope bullets are back. Headings use ProTech's font instead of Fieldline's serif font (intended). |
| Fixed snapshot (proposal page) | [publication-desktop-fieldline.png](proposals/publication-desktop-fieldline.png) | [publication-desktop-protech-os.png](proposals/publication-desktop-protech-os.png) | Matches; bullets are back. |
| Proposal Studio | [studio-desktop-fieldline.png](proposals/studio-desktop-fieldline.png) | [studio-desktop-protech-os.png](proposals/studio-desktop-protech-os.png) | Matches; the transcript row stacks instead of being one line, and the header buttons move under the title. |
| Transcript | [transcript-desktop-fieldline.png](proposals/transcript-desktop-fieldline.png) | [transcript-desktop-protech-os.png](proposals/transcript-desktop-protech-os.png) | Matches; narrower columns. |
| Projects | [projects-desktop-fieldline.png](proposals/projects-desktop-fieldline.png) | [projects-desktop-protech-os.png](proposals/projects-desktop-protech-os.png) | Matches. |
| Project detail | [project-detail-desktop-fieldline.png](proposals/project-detail-desktop-fieldline.png) | [project-detail-desktop-protech-os.png](proposals/project-detail-desktop-protech-os.png) | Matches; the Status picker moves under the title and the equipment table wraps item names. |
| Clients | [clients-desktop-fieldline.png](proposals/clients-desktop-fieldline.png) | [clients-desktop-protech-os.png](proposals/clients-desktop-protech-os.png) | Matches. |
| Catalog | [catalog-desktop-fieldline.png](proposals/catalog-desktop-fieldline.png) | [catalog-desktop-protech-os.png](proposals/catalog-desktop-protech-os.png) | Matches. |
| Payments | [payments-desktop-fieldline.png](proposals/payments-desktop-fieldline.png) | [payments-desktop-protech-os.png](proposals/payments-desktop-protech-os.png) | Matches; bullets and step numbers are back. |
| Accounting | [accounting-desktop-fieldline.png](proposals/accounting-desktop-fieldline.png) | [accounting-desktop-protech-os.png](proposals/accounting-desktop-protech-os.png) | Matches; bullets and step numbers are back. |
| Agent connections | [agents-desktop-fieldline.png](proposals/agents-desktop-fieldline.png) | [agents-desktop-protech-os.png](proposals/agents-desktop-protech-os.png) | Tokens now point to ProTech OS bot tokens and tools are named `proposals_*` (intended). Layout matches. |
| Settings | [settings-desktop-fieldline.png](proposals/settings-desktop-fieldline.png) | [settings-desktop-protech-os.png](proposals/settings-desktop-protech-os.png) | Access & privacy text and Appearance changed to ProTech OS roles and theme (intended). The Access & privacy list lost its bullets. Rest matches. |

## Projects

Original: ProTech Projects (Replit). ProTech OS: `/jobs`.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Projects list (desktop) | [dashboard-desktop-replit.png](projects/dashboard-desktop-replit.png) | [dashboard-desktop-protech-os.png](projects/dashboard-desktop-protech-os.png) | Matches. The original's sidebar links under "Connected apps" (Inventory app, Package Tracker) and its theme toggle have no counterpart in the tabs. |
| Projects list (phone) | [dashboard-phone-replit.png](projects/dashboard-phone-replit.png) | [dashboard-phone-protech-os.png](projects/dashboard-phone-protech-os.png) | Matches. The section tabs scroll sideways (D-Tools Sync, Settings and Audit Log start off screen). |
| Project detail (desktop) | [project-detail-desktop-replit.png](projects/project-detail-desktop-replit.png) | [project-detail-desktop-protech-os.png](projects/project-detail-desktop-protech-os.png) | Matches, except the "Sync" (package tracking) button is missing. Cause: "Package Tracker — tracking sync" is off by default in ProTech OS and on in the original. The original also shows a "Package sync is off" notice on opening. |
| Project detail (phone) | [project-detail-phone-replit.png](projects/project-detail-phone-replit.png) | [project-detail-phone-protech-os.png](projects/project-detail-phone-protech-os.png) | Same as desktop (no Sync button). Rest matches. |
| Reports (desktop) | [reports-desktop-replit.png](projects/reports-desktop-replit.png) | [reports-desktop-protech-os.png](projects/reports-desktop-protech-os.png) | Matches (legend markers are round instead of square). Note: the original crashes when /reports is opened directly (an empty-value item in the project picker while loading), so it was opened from the menu. ProTech OS does not crash. |
| Reports (phone) | [reports-phone-replit.png](projects/reports-phone-replit.png) | [reports-phone-protech-os.png](projects/reports-phone-protech-os.png) | Matches. |
| Product manuals | [manuals-desktop-replit.png](projects/manuals-desktop-replit.png) | [manuals-desktop-protech-os.png](projects/manuals-desktop-protech-os.png) | Matches. |
| Settings, Account | [settings-desktop-replit.png](projects/settings-desktop-replit.png) | [settings-desktop-protech-os.png](projects/settings-desktop-protech-os.png) | The Change Password form is replaced by a note that points to the ProTech OS account page (intended). Rest matches. |
| Settings, Features | [settings-features-desktop-replit.png](projects/settings-features-desktop-replit.png) | [settings-features-desktop-protech-os.png](projects/settings-features-desktop-protech-os.png) | Matches, except "Package Tracker — tracking sync" is off. |
| Settings, Dropdown options | [settings-dropdown-options-desktop-replit.png](projects/settings-dropdown-options-desktop-replit.png) | [settings-dropdown-options-desktop-protech-os.png](projects/settings-dropdown-options-desktop-protech-os.png) | Matches. The clicked tab keeps a blue focus ring in ProTech OS. |
| D-Tools Sync | [dtools-desktop-replit.png](projects/dtools-desktop-replit.png) | [dtools-desktop-protech-os.png](projects/dtools-desktop-protech-os.png) | Matches (both "D-Tools Not Configured"; no key locally). |
| Audit log | [audit-log-desktop-replit.png](projects/audit-log-desktop-replit.png) | [audit-log-desktop-protech-os.png](projects/audit-log-desktop-protech-os.png) | Matches. |

## Inventory

Original: Inventory Pro (Replit). ProTech OS: `/inventory`. Inventory keeps its own left menu (Inventory, Search,
Low Stock, Logs, Settings, Locations) as a second column inside the ProTech shell, unlike Sign and Projects, which
use tabs. On phones, Inventory's own header (menu, theme toggle, account icon) sits under the ProTech top bar.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Home / search (desktop) | [search-home-desktop-replit.png](inventory/search-home-desktop-replit.png) | [search-home-desktop-protech-os.png](inventory/search-home-desktop-protech-os.png) | Matches. |
| Home / search (phone) | [search-home-phone-replit.png](inventory/search-home-phone-replit.png) | [search-home-phone-protech-os.png](inventory/search-home-phone-protech-os.png) | Matches; two stacked headers. |
| Search "sonos" (desktop) | [search-results-desktop-replit.png](inventory/search-results-desktop-replit.png) | [search-results-desktop-protech-os.png](inventory/search-results-desktop-protech-os.png) | Matches. |
| Search "sonos" (phone) | [search-results-phone-replit.png](inventory/search-results-phone-replit.png) | [search-results-phone-protech-os.png](inventory/search-results-phone-protech-os.png) | Matches; two stacked headers. |
| Inventory dashboard | [inventory-home-desktop-replit.png](inventory/inventory-home-desktop-replit.png) | [inventory-home-desktop-protech-os.png](inventory/inventory-home-desktop-protech-os.png) | Matches. |
| Location (Van Stock) | [location-desktop-replit.png](inventory/location-desktop-replit.png) | [location-desktop-protech-os.png](inventory/location-desktop-protech-os.png) | Matches. |
| Folder (Van Stock › Audio, desktop) | [folder-desktop-replit.png](inventory/folder-desktop-replit.png) | [folder-desktop-protech-os.png](inventory/folder-desktop-protech-os.png) | Matches. |
| Folder (phone) | [folder-phone-replit.png](inventory/folder-phone-replit.png) | [folder-phone-protech-os.png](inventory/folder-phone-protech-os.png) | Matches; two stacked headers. |
| Low stock (desktop) | [low-stock-desktop-replit.png](inventory/low-stock-desktop-replit.png) | [low-stock-desktop-protech-os.png](inventory/low-stock-desktop-protech-os.png) | Matches. |
| Low stock (phone) | [low-stock-phone-replit.png](inventory/low-stock-phone-replit.png) | [low-stock-phone-protech-os.png](inventory/low-stock-phone-protech-os.png) | Matches; two stacked headers. |
| Logs | [logs-desktop-replit.png](inventory/logs-desktop-replit.png) | [logs-desktop-protech-os.png](inventory/logs-desktop-protech-os.png) | Matches. |
| Settings | [settings-desktop-replit.png](inventory/settings-desktop-replit.png) | [settings-desktop-protech-os.png](inventory/settings-desktop-protech-os.png) | The MCP Access card is gone (intended: MCP moved to ProTech OS). The inbound SMS webhook URL shown (`/api/sms/inbound`) sits behind ProTech OS sign-in, so ClickSend can't reach it yet (already noted in `docs/features/inventory.md`). Rest matches. |

## Phase 4 modules (Dec 10, 2026)

Same method as above, for KGEAR, Origin, Rack Builder, Timeclock, Auto SMS, Mission Control and ProTrack (ProTrack
was added after it was merged). Each original ran on this machine from a copy of its Replit snapshot, with its
own scratch Postgres database (all dropped afterwards). Packages came from the public npm registry (D-28). ProTech OS
ran from the current working tree (`claude/phase-4`) on its own scratch database. Nothing on Replit, Vercel, Notion,
D-Tools or any production database was touched.

The same fictional sample data went into both sides, through each app's own API. Desktop is 1440×900 (2× pixels),
phone is a Pixel 7, and Mission Control's TV layout is 1920×1080. Timeclock, Auto SMS and Mission Control were viewed
in Eastern time. Times differ by a minute or two between the sides because the data was entered a minute apart.

### Found and fixed (Dec 10)

The ProTech OS side of these pages was taken again after the fixes (commit `4681d53`), on a fresh database with the
same sample data.

| Module | What the check found | Fix | Retaken screenshots |
| --- | --- | --- | --- |
| Mission Control | The priority badges lost their colours: P2's bright blue border and P3–P7's blue border showed as the dim card border. A border rule in `missioncontrol.css` sat outside any CSS layer and beat every border colour in the module. | The rule is back in the base layer, as in the app. Confirmed: P2 has the bright blue border, P3–P7 the blue one. | `mission-control/inbox-desktop-*`, `inbox-phone-*`, `tv-1920x1080-*` |
| Timeclock | The "Service Call" badge was grey, like "Warehouse" (the theme's chart colours replaced the app's). | Timeclock uses the app's chart colours. Confirmed: Service Call is purple again; Remote, Consultation and Drive have their own shades back. | `timeclock/timesheet-tech-*`, `reports-*` |
| Timeclock | Reports on desktop was squeezed: card labels cut off, numbers and table cells wrapped. | The sidebar folds to its icon rail on desktop. Confirmed: the day tables and side cards fit. One card label is still cut off ("REGULAR HOU…") because ProTech's font is wider; the numbers wrap to two lines in both apps. | `timeclock/reports-desktop-*` |
| Origin | The System Rack panel and Database table were narrower: speaker names cut off ("2x CIW…"), Series column wrapped. | The sidebar folds on desktop in all of Origin. Confirmed: speaker names show in full and the Database rows are one line. "8Ω ea → 4Ω load" still wraps to two lines (wider font). | `origin/builder-result-desktop-*`, `database-speakers-desktop-*` |
| Auto SMS | The four confirmation templates were in a different order. | Templates with the same priority list in the order they were made. Confirmed: Consultation, Meeting, Project, Service Call, as in the app. | `auto-sms/templates-*` |
| Auto SMS | Settings → Rules headings were in capitals. | Confirmed: "Consultation", "Meeting", "Project", "Service_call", as in the app. | `auto-sms/settings-rules-desktop-*` |

Known minor difference, not fixed: in Auto SMS Settings (and Projects, see above) the clicked tab keeps a blue focus
ring in ProTech OS.

### Found in ProTrack and fixed (Dec 10)

| Module | What differs | Screenshots |
| --- | --- | --- |
| ProTrack | On phones the floating bottom bar (Deployed / camera / Processed) has no background, border or shadow, so its text sits on top of the package cards. In the app it is a frosted white pill. Cause: the bar is drawn outside the module's `.protrack-app` wrapper (it is a portal into the page body), so the `.protrack-app .glass-panel` rule in `client/src/pages/protrack-app/protrack-app.css` never applies to it. The tap-delay rules under `.protrack-app` miss it for the same reason. **Fixed:** what ProTrack draws into the page body is marked `.protrack-portal` and those rules cover it (the package detail too); a phone browser test checks the bar's glass look. The screenshot was taken before the fix. | `protrack/dashboard-phone-*` (bottom of the shot) |

Intended changes are not listed as problems: the ProTech OS shell, ProTech colours and fonts (including light theme
where KGEAR and Origin were dark-only), no login or user-admin pages, section tabs instead of the apps' own menus, and
the decisions in `docs/decisions.md` and the feature files.

### How the Phase 4 originals were run

- **All originals:** every outgoing connection from their server processes was refused (a small preload that only
  allows this machine, plus a dead proxy address), so no text, email, webhook, AI or D-Tools call could leave. No
  ClickSend, Slack, Grok, Wise, OpenAI or D-Tools keys were given. Replit's path router was replaced by a small local
  router (`/api` to the API server, the rest to the page server).
- **KGEAR:** an account made through its own sign-up. It ran without `ADMIN_SEED_PASSWORD`, so no default admin.
- **Origin:** the first Super Admin made through its own `/setup`.
- **Rack Builder:** ran in its own "development-open" mode (the Replit dev workspace mode), so there is no Clerk
  sign-in and it shows "Local workspace". Its D-Tools Cloud client file was **not copied**; a stand-in that always
  answers "D-Tools Cloud API key is not configured on the server" took its place. It needed a dummy AI address to
  start (never used). Uploads and artwork (Replit storage) were not used.
- **Timeclock:** the first admin was written straight into its users table before the first start, so its demo seed
  (sample users, projects and entries) did not run. The server ran in Eastern time.
- **Auto SMS:** no login in the app. Dry Run mode, sending off (its defaults), no calendar connection.
- **ProTrack:** no Gmail, UPS, FedEx, USPS, Slack, Amazon or web-push keys, so its email scanner and carrier lookups
  failed locally ("No tracking data available"); its every-minute scan timer ran but had no mailbox to scan, and its
  keep-alive address was never called. The admin account was made through its own sign-up; the app only accepts
  `@protechaudiovideo.com` addresses there, so the local account used a made-up one, with `ADMIN_SEED_EMAIL` set to it so
  it became an admin (no seeded password). The server ran in Eastern time.
- **Mission Control:** Replit sign-in was replaced by a session row written straight into its sessions table for one
  allowed user ("Ada"). The TV used the app's own `/k/` link with a local dummy value. Grok's pushes used a local dummy
  push key; on ProTech OS they used a ProTech OS bot token, and the TV used a device link ("Office TV").

Not captured: login, sign-up, password and user-admin pages (replaced by ProTech OS); KGEAR and Origin Settings (user
admin); Rack Builder Team page and anything needing file uploads, AI or a live D-Tools connection; Timeclock's Slack
button pages; Mission Control's signed-out access page and ProTech OS's new Screens page (no counterpart);
Mission Control's `/dev-preview/tv` (development only, not ported); ProTrack's login and register pages (replaced), its photo camera, carrier refresh and Gmail connection (need a
camera or outside services).

### KGEAR

Original: KGEAR Calculator (Replit). ProTech OS: `/kgear`. Sample: saved project "Riverside Grill" (3 zones), loaded and calculated.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Builder, empty (desktop) | [builder-empty-desktop-replit.png](kgear/builder-empty-desktop-replit.png) | [builder-empty-desktop-protech-os.png](kgear/builder-empty-desktop-protech-os.png) | Matches. The original is dark-only; ProTech OS uses the light theme. |
| Builder, empty (phone) | [builder-empty-phone-replit.png](kgear/builder-empty-phone-replit.png) | [builder-empty-phone-protech-os.png](kgear/builder-empty-phone-protech-os.png) | Matches. |
| Load Projects (desktop) | [load-projects-desktop-replit.png](kgear/load-projects-desktop-replit.png) | [load-projects-desktop-protech-os.png](kgear/load-projects-desktop-protech-os.png) | Matches. |
| Load Projects (phone) | [load-projects-phone-replit.png](kgear/load-projects-phone-replit.png) | [load-projects-phone-protech-os.png](kgear/load-projects-phone-protech-os.png) | Matches. |
| Zones loaded (desktop) | [builder-zones-desktop-replit.png](kgear/builder-zones-desktop-replit.png) | [builder-zones-desktop-protech-os.png](kgear/builder-zones-desktop-protech-os.png) | Matches. |
| Zones loaded (phone) | [builder-zones-phone-replit.png](kgear/builder-zones-phone-replit.png) | [builder-zones-phone-protech-os.png](kgear/builder-zones-phone-protech-os.png) | Matches. |
| Results (desktop) | [results-desktop-replit.png](kgear/results-desktop-replit.png) | [results-desktop-protech-os.png](kgear/results-desktop-protech-os.png) | Same answer: 3 amps (GA41, GA43, GA46), 25 speakers, 9.6 kW, 100%. |
| Results (phone) | [results-phone-replit.png](kgear/results-phone-replit.png) | [results-phone-protech-os.png](kgear/results-phone-protech-os.png) | Matches. |
| Rack and shopping list (desktop) | [results-shopping-desktop-replit.png](kgear/results-shopping-desktop-replit.png) | [results-shopping-desktop-protech-os.png](kgear/results-shopping-desktop-protech-os.png) | Matches. Legend markers are round instead of square. |
| Rack and shopping list (phone) | [results-shopping-phone-replit.png](kgear/results-shopping-phone-replit.png) | [results-shopping-phone-protech-os.png](kgear/results-shopping-phone-protech-os.png) | Matches. |

### Origin

Original: Origin / ProA Amplifinder (Replit). ProTech OS: `/origin`. Sample: "Harbor House" (3 zones, Lo-Z and Hi-Z) and "Lakeside Cottage"; Harbor House shared.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Dashboard (desktop) | [dashboard-desktop-replit.png](origin/dashboard-desktop-replit.png) | [dashboard-desktop-protech-os.png](origin/dashboard-desktop-protech-os.png) | Matches. Origin's sidebar is now section tabs. |
| Dashboard (phone) | [dashboard-phone-replit.png](origin/dashboard-phone-replit.png) | [dashboard-phone-protech-os.png](origin/dashboard-phone-protech-os.png) | Matches. |
| Project Builder, empty (desktop) | [builder-empty-desktop-replit.png](origin/builder-empty-desktop-replit.png) | [builder-empty-desktop-protech-os.png](origin/builder-empty-desktop-protech-os.png) | Matches. |
| Project Builder, empty (phone) | [builder-empty-phone-replit.png](origin/builder-empty-phone-replit.png) | [builder-empty-phone-protech-os.png](origin/builder-empty-phone-protech-os.png) | Matches. |
| Project Builder with rack (desktop) | [builder-result-desktop-replit.png](origin/builder-result-desktop-replit.png) | [builder-result-desktop-protech-os.png](origin/builder-result-desktop-protech-os.png) | Same rack: ProA250.4 + ProA1000.2, $6,021. Retaken after the fix: the sidebar folds and speaker names show in full; "8Ω ea → 4Ω load" still wraps (wider font). |
| Project Builder with rack (phone) | [builder-result-phone-replit.png](origin/builder-result-phone-replit.png) | [builder-result-phone-protech-os.png](origin/builder-result-phone-protech-os.png) | Matches. |
| System Rack (phone) | [builder-rack-phone-replit.png](origin/builder-rack-phone-replit.png) | [builder-rack-phone-protech-os.png](origin/builder-rack-phone-protech-os.png) | Matches. Utilisation colours follow the D-13 scale (intended). |
| Database, speakers (desktop) | [database-speakers-desktop-replit.png](origin/database-speakers-desktop-replit.png) | [database-speakers-desktop-protech-os.png](origin/database-speakers-desktop-protech-os.png) | Matches (retaken after the fix: the sidebar folds and rows are one line). |
| Database, speakers (phone) | [database-speakers-phone-replit.png](origin/database-speakers-phone-replit.png) | [database-speakers-phone-protech-os.png](origin/database-speakers-phone-protech-os.png) | Matches. |
| Database, amplifiers | [database-amplifiers-desktop-replit.png](origin/database-amplifiers-desktop-replit.png) | [database-amplifiers-desktop-protech-os.png](origin/database-amplifiers-desktop-protech-os.png) | Matches. |
| Analytics | [analytics-desktop-replit.png](origin/analytics-desktop-replit.png) | [analytics-desktop-protech-os.png](origin/analytics-desktop-protech-os.png) | Matches. Total users is 4 (ProTech OS users) instead of 1 (intended). |
| Shared project, public (desktop) | [shared-desktop-replit.png](origin/shared-desktop-replit.png) | [shared-desktop-protech-os.png](origin/shared-desktop-protech-os.png) | Matches. 40% shows green, not yellow (D-13 scale, intended). No Origin sidebar or Sign In / Sign Up. |
| Shared project, public (phone) | [shared-phone-replit.png](origin/shared-phone-replit.png) | [shared-phone-protech-os.png](origin/shared-phone-protech-os.png) | Matches. |

### Rack Builder

Original: Rack Builder (Replit, development-open mode). ProTech OS: `/rack-builder`. Sample: 5 verified devices, projects "Maple Street Residence" (a 12U rack with 5 devices) and "Harbor Office", one device request. Both apps add their 10 starter devices themselves.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Editor, new draft (desktop) | [editor-desktop-replit.png](rack-builder/editor-desktop-replit.png) | [editor-desktop-protech-os.png](rack-builder/editor-desktop-protech-os.png) | Matches. The ProTech sidebar folds to icons; "Local workspace" becomes the "ADMIN" badge. |
| Editor, new draft (phone) | [editor-phone-replit.png](rack-builder/editor-phone-replit.png) | [editor-phone-protech-os.png](rack-builder/editor-phone-protech-os.png) | Matches. The app's ProTech/Menu row sits under the ProTech top bar. |
| Saved rack (desktop) | [saved-rack-desktop-replit.png](rack-builder/saved-rack-desktop-replit.png) | [saved-rack-desktop-protech-os.png](rack-builder/saved-rack-desktop-protech-os.png) | Matches (405 W, 1,381.9 BTU/h, 53 lb, one vent warning). |
| Saved rack (phone) | [saved-rack-phone-replit.png](rack-builder/saved-rack-phone-replit.png) | [saved-rack-phone-protech-os.png](rack-builder/saved-rack-phone-protech-os.png) | Matches. |
| Projects (desktop) | [projects-desktop-replit.png](rack-builder/projects-desktop-replit.png) | [projects-desktop-protech-os.png](rack-builder/projects-desktop-protech-os.png) | Matches. |
| Projects (phone) | [projects-phone-replit.png](rack-builder/projects-phone-replit.png) | [projects-phone-protech-os.png](rack-builder/projects-phone-protech-os.png) | Matches. |
| Project (desktop) | [project-detail-desktop-replit.png](rack-builder/project-detail-desktop-replit.png) | [project-detail-desktop-protech-os.png](rack-builder/project-detail-desktop-protech-os.png) | Matches. |
| Project (phone) | [project-detail-phone-replit.png](rack-builder/project-detail-phone-replit.png) | [project-detail-phone-protech-os.png](rack-builder/project-detail-phone-protech-os.png) | Matches. |
| Library (desktop) | [library-desktop-replit.png](rack-builder/library-desktop-replit.png) | [library-desktop-protech-os.png](rack-builder/library-desktop-protech-os.png) | Matches. |
| Library (phone) | [library-phone-replit.png](rack-builder/library-phone-replit.png) | [library-phone-protech-os.png](rack-builder/library-phone-protech-os.png) | Matches. |
| Device requests | [requests-desktop-replit.png](rack-builder/requests-desktop-replit.png) | [requests-desktop-protech-os.png](rack-builder/requests-desktop-protech-os.png) | Matches. |
| Import proposal | [import-desktop-replit.png](rack-builder/import-desktop-replit.png) | [import-desktop-protech-os.png](rack-builder/import-desktop-protech-os.png) | Matches. |
| D-Tools Cloud import | [dtools-cloud-desktop-replit.png](rack-builder/dtools-cloud-desktop-replit.png) | [dtools-cloud-desktop-protech-os.png](rack-builder/dtools-cloud-desktop-protech-os.png) | Matches: both "D-Tools Cloud API key is not configured on the server" (no keys locally). |
| Standards | [standards-desktop-replit.png](rack-builder/standards-desktop-replit.png) | [standards-desktop-protech-os.png](rack-builder/standards-desktop-protech-os.png) | Matches. |
| Arrange | [arrange-desktop-replit.png](rack-builder/arrange-desktop-replit.png) | [arrange-desktop-protech-os.png](rack-builder/arrange-desktop-protech-os.png) | Matches. |
| Alerts | [alerts-desktop-replit.png](rack-builder/alerts-desktop-replit.png) | [alerts-desktop-protech-os.png](rack-builder/alerts-desktop-protech-os.png) | Matches. |

### Timeclock

Original: TimeTrack Pro (Replit). ProTech OS: `/timeclock`. Sample: Ada Admin and Pat Manager (admins), Terry Tech and Val Assistant (technicians), 3 projects, 5 entries on Dec 7–9, and Terry clocked in at the warehouse. Pages are seen as Ada unless the name says "tech".

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Clock-In (desktop) | [home-desktop-replit.png](timeclock/home-desktop-replit.png) | [home-desktop-protech-os.png](timeclock/home-desktop-protech-os.png) | Matches. |
| Clock-In (phone) | [home-phone-replit.png](timeclock/home-phone-replit.png) | [home-phone-protech-os.png](timeclock/home-phone-protech-os.png) | Matches. |
| Current shift, technician (desktop) | [home-clocked-in-tech-desktop-replit.png](timeclock/home-clocked-in-tech-desktop-replit.png) | [home-clocked-in-tech-desktop-protech-os.png](timeclock/home-clocked-in-tech-desktop-protech-os.png) | Matches. |
| Current shift, technician (phone) | [home-clocked-in-tech-phone-replit.png](timeclock/home-clocked-in-tech-phone-replit.png) | [home-clocked-in-tech-phone-protech-os.png](timeclock/home-clocked-in-tech-phone-protech-os.png) | Matches. |
| Timesheet, technician (desktop) | [timesheet-tech-desktop-replit.png](timeclock/timesheet-tech-desktop-replit.png) | [timesheet-tech-desktop-protech-os.png](timeclock/timesheet-tech-desktop-protech-os.png) | Week is Sun–Sat instead of Mon–Sun (D-06/D-12, intended). Same hours. Retaken after the fix: Service Call is purple again. |
| Timesheet, technician (phone) | [timesheet-tech-phone-replit.png](timeclock/timesheet-tech-phone-replit.png) | [timesheet-tech-phone-protech-os.png](timeclock/timesheet-tech-phone-protech-os.png) | Same as desktop. |
| Timesheet, admin (desktop) | [timesheet-desktop-replit.png](timeclock/timesheet-desktop-replit.png) | [timesheet-desktop-protech-os.png](timeclock/timesheet-desktop-protech-os.png) | Same as above (not retaken; the Service Call colour fix applies here too). |
| Timesheet, admin (phone) | [timesheet-phone-replit.png](timeclock/timesheet-phone-replit.png) | [timesheet-phone-protech-os.png](timeclock/timesheet-phone-protech-os.png) | Same as above (not retaken; the Service Call colour fix applies here too). |
| Calendar | [calendar-desktop-replit.png](timeclock/calendar-desktop-replit.png) | [calendar-desktop-protech-os.png](timeclock/calendar-desktop-protech-os.png) | Adds "Google Calendar is not connected in ProTech OS yet." (intended). Week Sun–Sat. |
| Reports (desktop) | [reports-desktop-replit.png](timeclock/reports-desktop-replit.png) | [reports-desktop-protech-os.png](timeclock/reports-desktop-protech-os.png) | Period Sun Dec 6–Sat Dec 19 instead of Mon Dec 7–Sun Dec 20 (intended). Same totals. Retaken after the fix: the sidebar folds, tables and side cards fit, Service Call is purple; the "REGULAR HOU…" card label is still cut off (wider font). |
| Reports (phone) | [reports-phone-replit.png](timeclock/reports-phone-replit.png) | [reports-phone-protech-os.png](timeclock/reports-phone-protech-os.png) | Matches apart from the period (retaken after the Service Call colour fix). |
| Users (desktop) | [users-desktop-replit.png](timeclock/users-desktop-replit.png) | [users-desktop-protech-os.png](timeclock/users-desktop-protech-os.png) | Matches. |
| Users (phone) | [users-phone-replit.png](timeclock/users-phone-replit.png) | [users-phone-protech-os.png](timeclock/users-phone-protech-os.png) | Matches. |
| Projects (desktop) | [projects-desktop-replit.png](timeclock/projects-desktop-replit.png) | [projects-desktop-protech-os.png](timeclock/projects-desktop-protech-os.png) | Matches. |
| Projects (phone) | [projects-phone-replit.png](timeclock/projects-phone-replit.png) | [projects-phone-protech-os.png](timeclock/projects-phone-protech-os.png) | Matches. |
| Time requests | [requests-desktop-replit.png](timeclock/requests-desktop-replit.png) | [requests-desktop-protech-os.png](timeclock/requests-desktop-protech-os.png) | Matches. |
| My requests | [my-requests-desktop-replit.png](timeclock/my-requests-desktop-replit.png) | [my-requests-desktop-protech-os.png](timeclock/my-requests-desktop-protech-os.png) | Matches. |
| Paychecks (desktop) | [paychecks-desktop-replit.png](timeclock/paychecks-desktop-replit.png) | [paychecks-desktop-protech-os.png](timeclock/paychecks-desktop-protech-os.png) | Matches. |
| Paychecks (phone) | [paychecks-phone-replit.png](timeclock/paychecks-phone-replit.png) | [paychecks-phone-protech-os.png](timeclock/paychecks-phone-protech-os.png) | Matches (the end-date box runs off the right edge in both). |
| Settings (desktop) | [settings-desktop-replit.png](timeclock/settings-desktop-replit.png) | [settings-desktop-protech-os.png](timeclock/settings-desktop-protech-os.png) | GrokBot MCP credentials now point to ProTech OS bot tokens, Slack Notifications became Notifications, and Google Calendar Connect is off with "not connected in ProTech OS yet" (all intended). Rest matches. |
| Settings (phone) | [settings-phone-replit.png](timeclock/settings-phone-replit.png) | [settings-phone-protech-os.png](timeclock/settings-phone-protech-os.png) | Same as desktop. |

### Auto SMS

Original: ProTech SMS (Replit). ProTech OS: `/auto-sms`. Sample: 5 events (service call, consultation, project, a meeting with no phone, a skipped service call), Send Now on two of them in Dry Run (logged, nothing sent), one opt-out. Templates and rules are each app's own starting set.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Dashboard (desktop) | [dashboard-desktop-replit.png](auto-sms/dashboard-desktop-replit.png) | [dashboard-desktop-protech-os.png](auto-sms/dashboard-desktop-protech-os.png) | Matches. The app's sidebar is now section tabs with the Dry Run / Paused state at the end; a "Texting is switched off" banner shows on every page (intended). |
| Dashboard (phone) | [dashboard-phone-replit.png](auto-sms/dashboard-phone-replit.png) | [dashboard-phone-protech-os.png](auto-sms/dashboard-phone-protech-os.png) | Matches. |
| Event detail (desktop) | [event-detail-desktop-replit.png](auto-sms/event-detail-desktop-replit.png) | [event-detail-desktop-protech-os.png](auto-sms/event-detail-desktop-protech-os.png) | Matches. |
| Event detail (phone) | [event-detail-phone-replit.png](auto-sms/event-detail-phone-replit.png) | [event-detail-phone-protech-os.png](auto-sms/event-detail-phone-protech-os.png) | Matches. |
| Templates (desktop) | [templates-desktop-replit.png](auto-sms/templates-desktop-replit.png) | [templates-desktop-protech-os.png](auto-sms/templates-desktop-protech-os.png) | Matches (retaken after the fix: same order as the app). |
| Templates (phone) | [templates-phone-replit.png](auto-sms/templates-phone-replit.png) | [templates-phone-protech-os.png](auto-sms/templates-phone-protech-os.png) | Same as desktop. |
| Message logs (desktop) | [messages-desktop-replit.png](auto-sms/messages-desktop-replit.png) | [messages-desktop-protech-os.png](auto-sms/messages-desktop-protech-os.png) | Matches. |
| Message logs (phone) | [messages-phone-replit.png](auto-sms/messages-phone-replit.png) | [messages-phone-protech-os.png](auto-sms/messages-phone-protech-os.png) | Matches. |
| Conversations (desktop) | [conversations-desktop-replit.png](auto-sms/conversations-desktop-replit.png) | [conversations-desktop-protech-os.png](auto-sms/conversations-desktop-protech-os.png) | Matches. |
| Conversations (phone) | [conversations-phone-replit.png](auto-sms/conversations-phone-replit.png) | [conversations-phone-protech-os.png](auto-sms/conversations-phone-protech-os.png) | Matches. |
| Settings, General (desktop) | [settings-general-desktop-replit.png](auto-sms/settings-general-desktop-replit.png) | [settings-general-desktop-protech-os.png](auto-sms/settings-general-desktop-protech-os.png) | The Slack card is now a Notifications card (intended). |
| Settings, General (phone) | [settings-general-phone-replit.png](auto-sms/settings-general-phone-replit.png) | [settings-general-phone-protech-os.png](auto-sms/settings-general-phone-protech-os.png) | Same as desktop. |
| Settings, SMS (desktop) | [settings-clicksend-desktop-replit.png](auto-sms/settings-clicksend-desktop-replit.png) | [settings-clicksend-desktop-protech-os.png](auto-sms/settings-clicksend-desktop-protech-os.png) | ClickSend fields show "Not set" and two status lines; keys live in Vercel (intended). |
| Settings, SMS (phone) | [settings-clicksend-phone-replit.png](auto-sms/settings-clicksend-phone-replit.png) | [settings-clicksend-phone-protech-os.png](auto-sms/settings-clicksend-phone-protech-os.png) | Same as desktop. |
| Settings, Schedule | [settings-scheduling-desktop-replit.png](auto-sms/settings-scheduling-desktop-replit.png) | [settings-scheduling-desktop-protech-os.png](auto-sms/settings-scheduling-desktop-protech-os.png) | "Background Job Interval" is now "Early-Send Window" with new help text (A-SMS-13/16, intended). |
| Settings, Rules | [settings-rules-desktop-replit.png](auto-sms/settings-rules-desktop-replit.png) | [settings-rules-desktop-protech-os.png](auto-sms/settings-rules-desktop-protech-os.png) | The unused 2-hour consultation rule is gone (A-SMS-15, intended). Headings match after the fix. |
| Settings, Calendar | [settings-calendar-desktop-replit.png](auto-sms/settings-calendar-desktop-replit.png) | [settings-calendar-desktop-protech-os.png](auto-sms/settings-calendar-desktop-protech-os.png) | Adds "Google Calendar is not connected in ProTech OS yet." (intended). |
| Settings, Opt-Outs | [settings-optouts-desktop-replit.png](auto-sms/settings-optouts-desktop-replit.png) | [settings-optouts-desktop-protech-os.png](auto-sms/settings-optouts-desktop-protech-os.png) | Matches. |

### Mission Control

Original: Mission Control (Replit). ProTech OS: `/mission-control`. Sample: 7 tasks, 5 open questions for 3 clients and 1 older question, pushed the way Grok pushes them. Nothing was answered.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Inbox (desktop) | [inbox-desktop-replit.png](mission-control/inbox-desktop-replit.png) | [inbox-desktop-protech-os.png](mission-control/inbox-desktop-protech-os.png) | Matches (retaken after the badge border fix). ProTech shell with Inbox / Settings tabs; "Sending to Grok is off in ProTech OS" in the header (intended). ProTech fonts make text wrap a little more. |
| Inbox (phone) | [inbox-phone-replit.png](mission-control/inbox-phone-replit.png) | [inbox-phone-protech-os.png](mission-control/inbox-phone-protech-os.png) | Same. The two answer buttons of the first card stack because of the wider font. |
| TV, 1920×1080 | [tv-1920x1080-replit.png](mission-control/tv-1920x1080-replit.png) | [tv-1920x1080-protech-os.png](mission-control/tv-1920x1080-protech-os.png) | Original through its private link ("Private access"), ProTech OS through a device link ("Office TV"). Both full window, 3 cards per row, Page 1 of 2. Matches apart from the fonts (retaken after the badge border fix). |

Also: [tv-signed-in-1920x1080-protech-os.png](mission-control/tv-signed-in-1920x1080-protech-os.png), the inbox at 1920×1080 for a signed-in person (sidebar folded to icons).

### ProTrack

Original: ProTrack (Replit). ProTech OS: `/protrack`. Sample: labels Maple Street, Harbor Dental and Warehouse stock; six packages (UPS, FedEx, USPS, Amazon) set to Pending, In Transit, Out for Delivery, Delivered and Exception, with labels and P.O. numbers.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Dashboard, cards (desktop) | [dashboard-desktop-replit.png](protrack/dashboard-desktop-replit.png) | [dashboard-desktop-protech-os.png](protrack/dashboard-desktop-protech-os.png) | Matches (same counts, cards, labels and statuses). The page uses more of the width. |
| Dashboard (phone) | [dashboard-phone-replit.png](protrack/dashboard-phone-replit.png) | [dashboard-phone-protech-os.png](protrack/dashboard-phone-protech-os.png) | Cards match. The bottom bar has no background in this shot, taken before the fix (see "Found in ProTrack and fixed"). |
| Dashboard, list view | [dashboard-list-desktop-replit.png](protrack/dashboard-list-desktop-replit.png) | [dashboard-list-desktop-protech-os.png](protrack/dashboard-list-desktop-protech-os.png) | Matches. |
| In Transit tab | [tab-in-transit-desktop-replit.png](protrack/tab-in-transit-desktop-replit.png) | [tab-in-transit-desktop-protech-os.png](protrack/tab-in-transit-desktop-protech-os.png) | Matches. |
| Package detail (desktop) | [package-detail-desktop-replit.png](protrack/package-detail-desktop-replit.png) | [package-detail-desktop-protech-os.png](protrack/package-detail-desktop-protech-os.png) | Matches. |
| Package detail (phone) | [package-detail-phone-replit.png](protrack/package-detail-phone-replit.png) | [package-detail-phone-protech-os.png](protrack/package-detail-phone-protech-os.png) | Matches. |
| Add Package (desktop) | [add-package-desktop-replit.png](protrack/add-package-desktop-replit.png) | [add-package-desktop-protech-os.png](protrack/add-package-desktop-protech-os.png) | Matches. |
| Add Package (phone) | [add-package-phone-replit.png](protrack/add-package-phone-replit.png) | [add-package-phone-protech-os.png](protrack/add-package-phone-protech-os.png) | Matches. |
| Received photos (desktop) | [photos-desktop-replit.png](protrack/photos-desktop-replit.png) | [photos-desktop-protech-os.png](protrack/photos-desktop-protech-os.png) | Matches. |
| Received photos (phone) | [photos-phone-replit.png](protrack/photos-phone-replit.png) | [photos-phone-protech-os.png](protrack/photos-phone-protech-os.png) | Matches. |
| Settings (desktop) | [settings-desktop-replit.png](protrack/settings-desktop-replit.png) | [settings-desktop-protech-os.png](protrack/settings-desktop-protech-os.png) | Slack Notifications became Notifications (ProTech OS); the photo rule says 1 photo instead of 2 (A-TRK-08); User Management and MCP Integration are replaced by a "Users and bot access" note (all intended). Gmail and Amazon cards match. |
| Settings (phone) | [settings-phone-replit.png](protrack/settings-phone-replit.png) | [settings-phone-protech-os.png](protrack/settings-phone-protech-os.png) | Same as desktop. |
| Manage Labels (desktop) | [labels-desktop-replit.png](protrack/labels-desktop-replit.png) | [labels-desktop-protech-os.png](protrack/labels-desktop-protech-os.png) | Matches. |
| Manage Labels (phone) | [labels-phone-replit.png](protrack/labels-phone-replit.png) | [labels-phone-protech-os.png](protrack/labels-phone-protech-os.png) | Matches. |
| Activity log (desktop) | [audit-logs-desktop-replit.png](protrack/audit-logs-desktop-replit.png) | [audit-logs-desktop-protech-os.png](protrack/audit-logs-desktop-protech-os.png) | Matches. Entries say "by Ada Admin" (the ProTech OS name) instead of "by Ada". |
| Activity log (phone) | [audit-logs-phone-replit.png](protrack/audit-logs-phone-replit.png) | [audit-logs-phone-protech-os.png](protrack/audit-logs-phone-protech-os.png) | Same as desktop. |

## Phase 5: Account Balances (Dec 10, 2026)

Original: ProTech Account Dashboard (Replit). ProTech OS: `/balances` (branch `claude/phase-5`). Same method as Phase 4:
the original ran from a copy of its snapshot with packages from the public npm registry, ProTech OS ran from the
working tree on its own scratch database, and both were dropped or stopped afterwards.

**Sample data.** The original reads its numbers by logging in to Snap AV, Snap One and Origin with a robot browser.
That did not happen here. Instead the same fictional numbers went into both sides: the original's saved snapshot file
(`snapshot.json` in its data folder) and ProTech OS's `balances.sites` table. Three distributors with balances, credit
limits and available credit; Snap AV with four open invoices (one past due) and two saved cards; Snap One with two
invoices; Origin with two invoices, a saved card and two credit memos. Invoice numbers, P.O. names and card endings are
made up.

**How the original was run.**
- No Snap AV, Snap One, Origin, Plaid or Rocket Money settings of any kind. Every outgoing connection from its server
  was refused.
- Its scheduler was kept from starting (a small local preload skips its 30-second start-up refresh and its 3-hour
  timer). Without logins those runs would only have replaced the sample numbers with "Missing credentials" errors.
- Refresh All was pressed once on each side at the end, to show the no-login state ("After Refresh All with no logins").
  Without logins neither side starts a browser.
- The Pay invoices dialog was only opened. Pay and Validate were never pressed on either side.
- The browser blocked Plaid's script on the original (outside request).
- Its package install tried to download Playwright's Chromium into the shared browser folder; that download was
  removed again (the original never needs it here).

**Intended changes (D-33).** The Bank & credit accounts section and Rocket Money are not built. A failed site keeps
its last good numbers under a reason box, and the total says "(includes last good numbers — see card errors)". The pay
dialog pre-selects every invoice due through the 15th of next month (the SOP), shows a red stop above $25,000 that Ben
must confirm (not reached with this data), and says "Paying is switched off" with Validate instead of Pay. Run now and
the last run's details are new (manage only). ProTech OS shell, light theme and fonts.

**Looks like a problem:** nothing found on these pages.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Dashboard (desktop) | [dashboard-desktop-replit.png](balances/dashboard-desktop-replit.png) | [dashboard-desktop-protech-os.png](balances/dashboard-desktop-protech-os.png) | Same total ($10,970.15), "3 of 3 accounts loaded", same three cards and credit memos. Each card has a Run now button (manage). The Bank & credit accounts section is gone (D-33). The original is dark-only; ProTech OS uses the light theme. |
| Dashboard (phone) | [dashboard-phone-replit.png](balances/dashboard-phone-replit.png) | [dashboard-phone-protech-os.png](balances/dashboard-phone-protech-os.png) | Same as desktop. |
| Snap AV invoices (desktop) | [invoices-snapav-desktop-replit.png](balances/invoices-snapav-desktop-replit.png) | [invoices-snapav-desktop-protech-os.png](balances/invoices-snapav-desktop-protech-os.png) | Matches: 4 open invoices, $5,224.40, one past due. |
| Snap AV invoices (phone) | [invoices-snapav-phone-replit.png](balances/invoices-snapav-phone-replit.png) | [invoices-snapav-phone-protech-os.png](balances/invoices-snapav-phone-protech-os.png) | Matches. |
| Origin invoices (desktop) | [invoices-origin-desktop-replit.png](balances/invoices-origin-desktop-replit.png) | [invoices-origin-desktop-protech-os.png](balances/invoices-origin-desktop-protech-os.png) | Matches. |
| Pay invoices, Snap AV (desktop) | [pay-dialog-snapav-desktop-replit.png](balances/pay-dialog-snapav-desktop-replit.png) | [pay-dialog-snapav-desktop-protech-os.png](balances/pay-dialog-snapav-desktop-protech-os.png) | Opened only. ProTech OS adds the "Paying is switched off" banner and a Dry Run badge, and its button says Validate instead of Pay. It pre-selects every invoice due through the 15th of next month (3 of 4, $4,812.40); the original pre-ticks only the past-due one ($1,212.40). All intended (D-33). The dialog is taller, so its total and buttons sit lower. |
| Pay invoices, Snap AV (phone) | [pay-dialog-snapav-phone-replit.png](balances/pay-dialog-snapav-phone-replit.png) | [pay-dialog-snapav-phone-protech-os.png](balances/pay-dialog-snapav-phone-protech-os.png) | Same as desktop. With the banner and the note, the total and Validate button are below the fold (scroll inside the dialog, as in the original). |
| Pay invoices, Origin (desktop) | [pay-dialog-origin-desktop-replit.png](balances/pay-dialog-origin-desktop-replit.png) | [pay-dialog-origin-desktop-protech-os.png](balances/pay-dialog-origin-desktop-protech-os.png) | Same as Snap AV. Because both invoices are pre-selected, ProTech OS shows the $160.00 credit-memo note and "$160.00 credit applied first"; the original shows them only once something is ticked. |
| After Refresh All with no logins (desktop) | [dashboard-no-logins-desktop-replit.png](balances/dashboard-no-logins-desktop-replit.png) | [dashboard-no-logins-desktop-protech-os.png](balances/dashboard-no-logins-desktop-protech-os.png) | Original: every card blanks to "Failed to load data … Set Replit Secrets …", total empty, "0 of 3". ProTech OS: a "Not configured (login settings missing)" reason box naming the Vercel settings, the last good numbers kept (dimmed) with "Showing the last good numbers, from …", the total labelled "(includes last good numbers — see card errors)", and "Last run: error (not configured)". Intended (D-33). |
| After Refresh All with no logins (phone) | [dashboard-no-logins-phone-replit.png](balances/dashboard-no-logins-phone-replit.png) | [dashboard-no-logins-phone-protech-os.png](balances/dashboard-no-logins-phone-protech-os.png) | Same as desktop. |
| Snap AV invoices after a failed refresh | [invoices-snapav-no-logins-desktop-replit.png](balances/invoices-snapav-no-logins-desktop-replit.png) | [invoices-snapav-no-logins-desktop-protech-os.png](balances/invoices-snapav-no-logins-desktop-protech-os.png) | Original: "Couldn't load invoices", $0.00, no list. ProTech OS: "The latest refresh of this account failed", the reason, and the last good list under "Showing the last good list". Intended (D-33). |

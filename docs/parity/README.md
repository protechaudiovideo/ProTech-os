# Side-by-side screenshots: original apps vs ProTech OS

Taken on Dec 9, 2026. Each original app was run on this machine from its Replit code snapshot (Fieldline from
its GitHub checkout), with its own scratch Postgres database. Nothing on Replit, Vercel or any production
database was touched. ProTech OS ran from the current working tree on its own scratch database.

Both sides got the same fictional sample data through each app's own API (Fieldline/Proposals: Fieldline's own
`npm run seed`, and the same script run against the Proposals module's services). Screenshots were taken with
Playwright in Chromium: desktop at 1440×900 (2× pixels), phone as a Pixel 7. Long pages are cut off at about two
screens (desktop) or three screens (phone).

## Fixed after this check (Dec 9)

The ProTech OS screenshots below were taken before these fixes; a retake follows.

| What the check found | Fix |
| --- | --- |
| Sign: accent text and the signing page's signature box, "For …" label, "Go to next field" and message edge almost invisible | Sign's own accent uses now take ProTech's strong blue (ProTech's "accent" is a pale background colour) |
| Sign (phone): pre-filled name and date too large for their boxes, date cut off | The signing fields are exempt from ProTech's 16 px phone input rule |
| Sign: extra Delete button in the draft editor | Intended: the original couldn't delete drafts at all (SGN-041) |
| Proposals: two left menus squeeze every page (Review tab broken, Opportunities column cut off, text wrapping) | On desktop the ProTech sidebar folds to its icon rail inside Proposals and opens again on leaving |
| Proposals: lists lost their bullets and numbers | Browser list styles restored inside Proposals |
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
| Dashboard (desktop) | [dashboard-desktop-replit.png](sign/dashboard-desktop-replit.png) | [dashboard-desktop-protech-os.png](sign/dashboard-desktop-protech-os.png) | The small "OVERVIEW" label above the title is almost invisible (orange in the original). The "Awaiting signature" count is almost invisible too. Likely cause: Sign uses `text-accent`, and ProTech's `--accent` is a very pale blue meant for backgrounds. Rest matches. |
| Dashboard (phone) | [dashboard-phone-replit.png](sign/dashboard-phone-replit.png) | [dashboard-phone-protech-os.png](sign/dashboard-phone-protech-os.png) | Same pale label and count. Sign's bottom tab bar is gone; the section tabs at the top scroll sideways, so Contacts and Settings start off screen. |
| Documents (desktop) | [documents-desktop-replit.png](sign/documents-desktop-replit.png) | [documents-desktop-protech-os.png](sign/documents-desktop-protech-os.png) | Pale "DOCUMENTS" label. Rest matches. |
| Documents (phone) | [documents-phone-replit.png](sign/documents-phone-replit.png) | [documents-phone-protech-os.png](sign/documents-phone-protech-os.png) | Pale label. Rest matches. |
| New document | [document-new-desktop-replit.png](sign/document-new-desktop-replit.png) | [document-new-desktop-protech-os.png](sign/document-new-desktop-protech-os.png) | Pale label, and the upload icon in the drop zone is almost invisible (same cause). |
| Field editor (draft) | [document-editor-desktop-replit.png](sign/document-editor-desktop-replit.png) | [document-editor-desktop-protech-os.png](sign/document-editor-desktop-protech-os.png) | ProTech OS has an extra red "Delete" button in the top bar. Fields, recipients and side panel match. |
| Document view (sent) | [document-detail-desktop-replit.png](sign/document-detail-desktop-replit.png) | [document-detail-desktop-protech-os.png](sign/document-detail-desktop-protech-os.png) | The bigger title wraps to two lines and the "More" (…) button drops below Remind and Download. Rest matches. |
| Signing page (desktop) | [signing-page-desktop-replit.png](sign/signing-page-desktop-replit.png) | [signing-page-desktop-protech-os.png](sign/signing-page-desktop-protech-os.png) | The signature box ("Sign *") is almost invisible, so a signer cannot see where to sign. "FOR JANE SMITH" and "Go to next field" are almost invisible. The message box lost its coloured left edge. Same `text-accent` cause. |
| Signing page (phone) | [signing-page-phone-replit.png](sign/signing-page-phone-replit.png) | [signing-page-phone-protech-os.png](sign/signing-page-phone-protech-os.png) | Same as desktop. Also the pre-filled name and date use a much larger font than their boxes, and the date is cut off ("2026-1"). |
| Templates | [templates-desktop-replit.png](sign/templates-desktop-replit.png) | [templates-desktop-protech-os.png](sign/templates-desktop-protech-os.png) | Pale label. Rest matches. |
| Contacts | [contacts-desktop-replit.png](sign/contacts-desktop-replit.png) | [contacts-desktop-protech-os.png](sign/contacts-desktop-protech-os.png) | Pale label. Rest matches. |
| Settings | [settings-desktop-replit.png](sign/settings-desktop-replit.png) | [settings-desktop-protech-os.png](sign/settings-desktop-protech-os.png) | Pale label. Rest matches ("File storage: Needs attention" on the original comes from the local run). |

## Proposals (Fieldline)

Original: Fieldline (GitHub `4fb7107`). ProTech OS: `/proposals/...`. Fieldline keeps its own left menu inside the
ProTech shell, so its pages get about 560 px less width at 1440 px. Most differences below come from that.

| Page | Original | ProTech OS | Result |
| --- | --- | --- | --- |
| Overview (desktop) | [overview-desktop-fieldline.png](proposals/overview-desktop-fieldline.png) | [overview-desktop-protech-os.png](proposals/overview-desktop-protech-os.png) | Matches; text in the shortcut cards is cut off sooner. Fieldline's own menu has an extra item, "Rates, payments & plans". |
| Overview (phone) | [overview-phone-fieldline.png](proposals/overview-phone-fieldline.png) | [overview-phone-protech-os.png](proposals/overview-phone-protech-os.png) | Matches. Two headers are stacked: the ProTech top bar and Fieldline's own mobile header. |
| Opportunities (desktop) | [opportunities-desktop-fieldline.png](proposals/opportunities-desktop-fieldline.png) | [opportunities-desktop-protech-os.png](proposals/opportunities-desktop-protech-os.png) | The fourth board column ("Proposal") is cut off at the right edge. |
| Opportunities (phone) | [opportunities-phone-fieldline.png](proposals/opportunities-phone-fieldline.png) | [opportunities-phone-protech-os.png](proposals/opportunities-phone-protech-os.png) | Matches, except "New opportunity" and the Board/List switch each move to their own line. Two stacked headers. |
| Proposals list (desktop) | [proposals-list-desktop-fieldline.png](proposals/proposals-list-desktop-fieldline.png) | [proposals-list-desktop-protech-os.png](proposals/proposals-list-desktop-protech-os.png) | Matches; client names wrap. |
| Proposals list (phone) | [proposals-list-phone-fieldline.png](proposals/proposals-list-phone-fieldline.png) | [proposals-list-phone-protech-os.png](proposals/proposals-list-phone-protech-os.png) | Matches (the table is cut off on the right in both). |
| Editor, Quoting tab (desktop) | [proposal-editor-desktop-fieldline.png](proposals/proposal-editor-desktop-fieldline.png) | [proposal-editor-desktop-protech-os.png](proposals/proposal-editor-desktop-protech-os.png) | Same content, but cramped: line cards wrap (unit price on its own row, product names on two lines) and the title wraps. |
| Editor, Quoting tab (phone) | [proposal-editor-phone-fieldline.png](proposals/proposal-editor-phone-fieldline.png) | [proposal-editor-phone-protech-os.png](proposals/proposal-editor-phone-protech-os.png) | Matches. Two stacked headers. |
| Editor, Overview tab | [proposal-editor-overview-desktop-fieldline.png](proposals/proposal-editor-overview-desktop-fieldline.png) | [proposal-editor-overview-desktop-protech-os.png](proposals/proposal-editor-overview-desktop-protech-os.png) | ProTech OS adds a "Labor rate" picker in Pricing. The Pricing card is narrow, so its help texts wrap a lot. |
| Editor, Scope & terms tab | [proposal-editor-scope-desktop-fieldline.png](proposals/proposal-editor-scope-desktop-fieldline.png) | [proposal-editor-scope-desktop-protech-os.png](proposals/proposal-editor-scope-desktop-protech-os.png) | Matches; narrower columns. |
| Editor, Review tab | [proposal-editor-review-desktop-fieldline.png](proposals/proposal-editor-review-desktop-fieldline.png) | [proposal-editor-review-desktop-protech-os.png](proposals/proposal-editor-review-desktop-protech-os.png) | Broken layout: the document preview is squeezed into a narrow column. The total splits into "$9,72 / 3.41", labels break mid-word ("include d items"), and "Full-page preview & print" drops below its label. |
| Full-page preview | [proposal-preview-desktop-fieldline.png](proposals/proposal-preview-desktop-fieldline.png) | [proposal-preview-desktop-protech-os.png](proposals/proposal-preview-desktop-protech-os.png) | The scope-of-work list has no bullet points. Likely cause: ProTech's base CSS removes list bullets, and Fieldline relied on the browser default. Headings use ProTech's font instead of Fieldline's serif font (intended). |
| Fixed snapshot (proposal page) | [publication-desktop-fieldline.png](proposals/publication-desktop-fieldline.png) | [publication-desktop-protech-os.png](proposals/publication-desktop-protech-os.png) | Same missing bullets. Rest matches. |
| Proposal Studio | [studio-desktop-fieldline.png](proposals/studio-desktop-fieldline.png) | [studio-desktop-protech-os.png](proposals/studio-desktop-protech-os.png) | Matches; the transcript row stacks instead of being one line, and the header buttons move under the title. |
| Transcript | [transcript-desktop-fieldline.png](proposals/transcript-desktop-fieldline.png) | [transcript-desktop-protech-os.png](proposals/transcript-desktop-protech-os.png) | Matches; narrower columns. |
| Projects | [projects-desktop-fieldline.png](proposals/projects-desktop-fieldline.png) | [projects-desktop-protech-os.png](proposals/projects-desktop-protech-os.png) | Matches; client and next-task text wrap onto 3–4 lines. |
| Project detail | [project-detail-desktop-fieldline.png](proposals/project-detail-desktop-fieldline.png) | [project-detail-desktop-protech-os.png](proposals/project-detail-desktop-protech-os.png) | Matches; the Status picker moves under the title and the equipment table wraps item names. |
| Clients | [clients-desktop-fieldline.png](proposals/clients-desktop-fieldline.png) | [clients-desktop-protech-os.png](proposals/clients-desktop-protech-os.png) | Matches; names and addresses wrap onto several lines. |
| Catalog | [catalog-desktop-fieldline.png](proposals/catalog-desktop-fieldline.png) | [catalog-desktop-protech-os.png](proposals/catalog-desktop-protech-os.png) | Matches. |
| Payments | [payments-desktop-fieldline.png](proposals/payments-desktop-fieldline.png) | [payments-desktop-protech-os.png](proposals/payments-desktop-protech-os.png) | The setup steps and the "What this release does" list lost their bullets and numbers (same cause as the preview). "Reload" moves under the title. |
| Accounting | [accounting-desktop-fieldline.png](proposals/accounting-desktop-fieldline.png) | [accounting-desktop-protech-os.png](proposals/accounting-desktop-protech-os.png) | Same missing bullets and step numbers. Rest matches. |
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
| Settings, Account | [settings-desktop-replit.png](projects/settings-desktop-replit.png) | [settings-desktop-protech-os.png](projects/settings-desktop-protech-os.png) | Matches. ProTech OS still shows the app's own "Change Password" form. |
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

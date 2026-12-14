# ProTech Inventory — feature list

Repo `protechaudiovideo/protech-inventory` @ 64af036 · Replit app "ProTech Inventory" (replId 23ce8421-8c49-46e2-9c0e-ea3f14ebe970) · Template A
Status: **built in ProTech OS (Phase 3)**. See "ProTech OS status" at the end.
**Cut list A1/A2/A3/A9 (Ben, Dec 14 2026, `docs/platform-redesign-2026-12.md` §3):** voice search (INV-057 to
INV-066), inventory by text message (INV-067 to INV-072), the edit lock with its countdown (INV-008 to INV-011),
and the dead Slack card (INV-050) and user editor (INV-006) were removed from ProTech OS. Their IDs are marked
"Removed" below and are never reused; the descriptions stay as a record of the Replit app.

Source basis: the Replit code is the running version and wins where it differs from GitHub. The only
behavior-relevant difference found is the Replit `.replit` file, which sets
`PROJECT_DEDUCTION_REVERT_MODE = "flag"` for the published app (see INV-075); the other two differences
(`.gitignore`, a redacted dev-only fallback in `server/session-config.ts`) come from the snapshot process.
Two large files (`server/routes.ts`, `client/src/pages/location.tsx`) are over the Replit reader's 100 KB
limit and some client files were not compared because of rate limits; they are described from the GitHub
copy (see the Phase 0 diff report).

## Summary

ProTech Inventory is the source of truth for ProTech's own stock: what is on hand in the van, the
packout, the warehouse and the Projects lockers. Technicians use it on their phones (mobile-first; the
Replit app had an edit lock, removed in ProTech OS, where editing follows the person's Inventory role). Admins use it on a desktop for settings, users and the
audit log. Bots (GrokBot, Gavin, buyer bots) read and update it through the MCP endpoint. The Projects
app reserves, moves and deducts stock through API-key webhooks.

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/login` | `client/src/pages/login.tsx` | Email + password sign-in. Also the return point for MCP OAuth sign-in (`returnTo`). |
| `/signup` | `client/src/pages/signup.tsx` | Self sign-up (name, email, password, confirm). |
| `/forgot-password` | `client/src/pages/forgot-password.tsx` | Request a reset; always shows "if an account exists…". |
| `/` (and `/search` → redirect) | `client/src/pages/search.tsx` | Home = search. Search box, category/location filters, sort (name, quantity, status, updated), results grouped by folder with available/reserved counts and reserved rows. **Changed (D-45 redesign, Dec 14 2026):** home and search in one (`client/src/pages/inventory-app/pages/home.tsx`): "Inventory" with Low stock / Out of stock / Total items as filters, a search field with a filter sheet, then each location's folders as rows, or the matching items as rows that open the item page. |
| `/inventory` | `client/src/pages/home.tsx` | Location cards with folder count, item count and low-stock count, plus recent items (from `/api/stats`). **Changed (D-45 redesign, Dec 14 2026):** redirects to home. |
| `/location/:locationId` | `client/src/pages/location.tsx` | One location: its folders (cards with available/reserved quantities), inline rename/icon/color, add folder, delete, drag to reorder. **Changed (D-45 redesign, Dec 14 2026):** folders as rows; Select turns on rename, icon and colour, up/down and delete; "…" menu: Add folder, Edit location, Delete location. |
| `/location/:locationId/:folderId` | `client/src/pages/location.tsx` | One folder: subfolders, sections, groups and items; tag filter; folder search; A–Z vs manual sort; select, batch edit, move, delete; CSV import; reserved items that came from this folder. Accepts slugs or UUIDs. **Changed (D-45 redesign, Dec 14 2026):** subfolders, then section headings and group lists of item rows; search field, A–Z/Manual, tag chips; Select for checkbox rows and the bottom action bar; "…" menu: Add subfolder, Add group, Add section, Import CSV, Rename or recolour folder. Old `?highlight=<item>` links open that item's page. |
| `/item/:itemId` | `client/src/pages/inventory-app/pages/item.tsx` | New in the D-45 redesign (Dec 14 2026): one item. The amount in large figures with 56px steppers and tap-to-type (status buttons for sundries, the length for wire), Dismiss/Show again for low items, Edit, and Duplicate / Move / Delete behind "…"; bands for Stock by location (the same item everywhere, reserved copies included), Details (part or model, barcode, group, condition, tags, low-stock line; cost and sale price for people who can edit), Photo, and History (timeline from the audit log). |
| `/low-stock` | `client/src/pages/low-stock.tsx` | Summary cards (total, critical, low, wire), items grouped by location, restock suggestion text, progress bar, dismiss button. **Changed (D-45 redesign, Dec 14 2026):** three headline numbers that filter, rows grouped by location with Out/Low badges and the shortfall; rows open the item page. |
| `/low-stock/:locationSlug` | `client/src/pages/low-stock-location.tsx` | Low-stock items for one location, with dismiss. **Changed (D-45 redesign, Dec 14 2026):** the same rows for one location. |
| `/logs` | `client/src/pages/logs.tsx` | Audit log list with user and date filters, before/after values, CSV export. **Changed (D-45 redesign, Dec 14 2026):** "Activity": rows that open to before/after values. |
| `/settings` | `client/src/pages/settings.tsx` | Slack, SMS bridge (ClickSend), approved numbers, SMS test, inbound webhook URL, Product Catalog (voice aliases), CSV export, lock timeout, user management, MCP Access card. ProTech OS (Dec 14 2026): only CSV export and a link to ProTech OS Admin → Users and Bot tokens remain. **Changed (D-45 redesign, Dec 14 2026):** Export and Users and bot access bands; in the tabs' "…" menu for Inventory managers. |
| `/sms-logs` | `client/src/pages/sms-logs.tsx` | Inbound SMS history with status filter (accepted / failed / rejected). Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9). |
| (any other) | `client/src/pages/not-found.tsx` | 404 page. |
| `/oauth/authorize` (server-rendered) | `server/mcp/oauth-consent.ts` | MCP OAuth consent page (Allow / Deny). |
| Global shell | `client/src/components/layout/main-layout.tsx` | Sidebar (Inventory, Search, Low Stock, Logs, Settings + location list + add location), mobile bottom bar with search, voice button, add (+) button, lock toggle with countdown, theme toggle, logout, selection action bar (move / delete). ProTech OS (Dec 14 2026): the voice button and lock toggle are gone; the bar has add (+), search, and a select button that turns on select mode (move / delete / batch edit, and the folder organize controls). **Changed (D-45 redesign, Dec 14 2026):** the module's floating bars are retired: the shell's phone tab bar and + button (useFab "Add item"), section tabs Items / Low stock / Activity (+ Settings), and a Select button in page headers with a bottom action bar (`components/inventory/select-bar.tsx`). |

## Data

| Table | What it holds | Notes |
| --- | --- | --- |
| `users` | Accounts: name, email (stored lower-case), bcrypt hash, role (admin/technician/viewer), disabled flag, last login, reset token + expiry | First user becomes admin |
| `app_settings` | Singleton row id=1: allowed email domain, lock timeout, Slack webhook URL/enabled/channel, icon color, SMS enabled, ClickSend username/API key/number | Holds integration secrets in the DB (not env). Since Dec 14 2026 only `icon_color` is read; the lock, Slack and SMS/ClickSend columns are unused and wait for Ben's OK to drop |
| `locations` | Van / packout / warehouse locations, slug, icon color, sort order | "Projects" location is special (reserved stock) |
| `folders` | Nested folders per location (parentFolderId), slug, icon, color, order | Project folders live under "Projects" |
| `folder_groups` | Named item groups inside a folder | Unique (folder_id, name) |
| `folder_sections` | Header dividers inside a folder | Ordered together with groups and items |
| `items` | Stock records: category (device/equipment/consumable(=Sundries)/wire), quantity, low-stock threshold, wire length + low-stock length, consumable status, sundry tracking mode, cost, sale price, tags, image URL, barcode, group, variant label, condition, ordered flag, low-stock dismissed, sourceItemId (Projects line id), projectStatus, originFolderId, sort order | Links to Projects lines via `source_item_id` (partial unique index) |
| `audit_logs` | Every change: user, action, entity, location path, before/after JSON | Audit trail; user set null on user delete |
| `project_inventory_deductions` | Ledger of Projects deduction events per (project_item_id, deduct_cycle), result, reason, qty before/after, restore fields | Permanent dedup keys; no FK cascades on purpose |
| `project_item_inventory_links` | Manual Projects line → inventory item mapping | Set by a tech/admin |
| `project_deduction_flags` | Review flags: `revert` and `reserved_conflict`, details JSON, resolvedAt | One open flag per kind per line (partial unique indexes) |
| `alert_outbox` | Queued Gavin webhook alerts per flag, attempts, next attempt, status | Transactional outbox |
| `sms_approved_numbers` | Phone allowlist for the SMS bridge | Unused since Dec 14 2026 (cut list A2); kept until Ben approves dropping it |
| `sms_logs` | Every inbound SMS: sender, body, status, reason, parsed intent, result, audit id | Unique message_id for dedupe. Unused since Dec 14 2026 (cut list A2); kept until Ben approves dropping it |
| `voice_aliases` | Spoken name → canonical product name (D-Tools catalog) | Fed into GPT prompts. Unused since Dec 14 2026 (cut list A1/A2: nothing else read the catalog); kept until Ben approves dropping it |
| `mcp_tokens` | MCP bearer tokens (SHA-256 hash), owner, expiry, revoked, oauthGrantId | Manual tokens and OAuth access tokens |
| `oauth_clients`, `oauth_codes`, `oauth_grants`, `oauth_refresh_tokens` | MCP OAuth 2.1 dynamic clients, single-use codes, grants, rotating refresh tokens | Hashes only |
| `conversations`, `messages` | Replit AI chat template tables (`shared/models/chat.ts`) | Not used by any registered route (dead) |
| `session` (runtime) | connect-pg-simple sessions | Created at runtime, not in Drizzle |
| `api_keys` (legacy) | Not in code; docs/mcp.md says it exists in the DB and must be preserved | Check in production DB |

## Integrations and Replit-only pieces

| Service | Used for | Env var names / where configured | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| OpenAI GPT (Replit AI Integrations, model `gpt-5.1`) | Parse voice and SMS commands into JSON intents | `AI_INTEGRATIONS_OPENAI_API_KEY`, `AI_INTEGRATIONS_OPENAI_BASE_URL` | Removed with voice and SMS (cut list A1/A2, Dec 14 2026); Inventory no longer calls OpenAI |
| OpenAI Whisper | Voice transcription | `OPENAI_API_KEY` | Removed (cut list A1, Dec 14 2026) |
| ffmpeg (Replit nix package) | Convert recorded audio to 16 kHz mono WAV before Whisper | `.replit` `[nix] packages` | Removed (cut list A1, Dec 14 2026) |
| Slack incoming webhook | Low-stock, low-wire and "order placed" messages | Stored in `app_settings.slack_webhook_url` (DB, not env) | Slack webhooks (provider key in Vercel) |
| ClickSend | Inbound SMS commands webhook + reply texts | Stored in `app_settings` (`clicksend_username`, `clicksend_api_key`, `clicksend_number`) | Removed from Inventory (cut list A2, Dec 14 2026); Auto SMS keeps its own ClickSend client |
| MCP (Streamable HTTP + OAuth 2.1) | Bot access to all inventory functions | `SESSION_SECRET`; issuer hard-coded `https://protechinventory.replit.app` | One ProTech OS MCP endpoint, tools kept by name under an inventory prefix, GrokBot token |
| Projects app → Inventory | Legacy status webhook, exactly-once deductions, reserved notes, test alert | `PROJECTS_API_KEY` (`x-api-key`), `PROJECT_DEDUCTION_REVERT_MODE` | Becomes an in-codebase call between the Projects and Inventory modules (keep the HTTP routes until Projects moves) |
| Gavin alert webhook | Signed stock-conflict alerts to the Gavin bot | `GAVIN_ALERT_WEBHOOK_URL`, `GAVIN_ALERT_WEBHOOK_SECRET`, `REPLIT_DEPLOYMENT` | Outbound webhook / GrokBot notification; outbox sender → Vercel Schedule (every minute) |
| Background timer | `setInterval` every 60 s to drain `alert_outbox` (`server/integrations/gavin-alert-outbox.ts:191`) | — | Vercel Schedule |
| Replit local disk `uploads/` | Item photos (multer disk storage, served at `/uploads`) | — | Vercel Blob (private) |
| Replit login session store | express-session + connect-pg-simple, 1-year rolling cookie | `SESSION_SECRET`, `DATABASE_URL` | ProTech OS login |
| Replit dev tooling | `REPLIT_DEV_DOMAIN` (MCP origin check in dev), Replit Vite plugins, `heliumdb` dev DB guard in tests | — | Drop / replace with ProTech OS test DB guard |
| `server/replit_integrations/*` | Template chat, image generation, batch helpers | — | Not registered anywhere; do not port (dead code) |

## Features

### Accounts and access

#### INV-001 Email and password sign-in
- **What:** Users sign in with email and password. Disabled accounts are refused. The session ID is regenerated on login and `lastLoginAt` is updated.
- **Why:** replit.md "Authentication & Authorization"; regeneration keeps OAuth sign-in safe (code comment `server/routes.ts:409`).
- **Where:** `server/routes.ts:391` (`POST /api/auth/login`), `:426` (`POST /api/auth/logout`), `:435` (`GET /api/auth/me`), `client/src/pages/login.tsx`, `client/src/lib/auth.tsx`.
- **Proof:** Server test: valid login returns user without hash; disabled user gets 401.

#### INV-002 Self sign-up limited to the company email domain
- **What:** Anyone can sign up. The first user becomes admin and their email domain becomes the allowed domain; after that only that domain may sign up, and new users are technicians.
- **Why:** Inferred: lets the team join without an admin while keeping outsiders out.
- **Where:** `server/routes.ts:338` (`POST /api/auth/signup`), `client/src/pages/signup.tsx`.
- **Proof:** Server test: second sign-up with another domain is rejected; same domain becomes technician.

#### INV-003 Password rules
- **What:** Passwords need at least 10 characters and one number (sign-up, reset, admin create user).
- **Why:** replit.md "Password Requirements".
- **Where:** `shared/schema.ts:412-446`.
- **Proof:** Server test with short / no-digit passwords.

#### INV-004 Forgot / reset password
- **What:** Requesting a reset creates a 1-hour token. No email is sent; the token is only written to the server log. `POST /api/auth/reset-password` sets a new password with a valid token. There is no reset page in the client.
- **Why:** Inferred: half-built feature (see Open questions).
- **Where:** `server/routes.ts:441`, `:461`, `client/src/pages/forgot-password.tsx`.
- **Proof:** Server test: token works once within 1 hour; expired token fails.

#### INV-005 Three roles: admin, technician, viewer
- **What:** Admin: everything. Technician: edit inventory, no settings/users/locations/SMS/aliases. Viewer: read only (server blocks most writes with 403; client hides the unlock button).
- **Why:** replit.md "Roles"; docs/mcp.md "Access and safety".
- **Where:** `server/routes.ts:233` (`requireAdmin`), viewer checks on every folder/group/section/item write (`server/routes.ts:807`–`:1945`), `server/integrations/project-deduction-routes.ts:21` (`writer`), `client/src/lib/edit-mode.tsx` (`enableEditMode` refuses viewers).
- **Proof:** Role test per route (admin / technician / viewer).

#### INV-006 Admin user management — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Admins list users, create users with a role, change role, disable, and delete users. Admins cannot disable or delete themselves. Every change is audited.
- **Why:** replit.md; self-protection rules in code.
- **Where:** `server/routes.ts:2080`–`:2165`, `client/src/pages/settings.tsx` (User Management card).
- **Proof:** Server test incl. self-disable/self-delete refusal.

#### INV-007 Long-lived session
- **What:** Sessions are stored in Postgres, cookie is HTTP-only, SameSite=Lax, Secure in production, 1-year rolling expiry.
- **Why:** Technicians on phones stay signed in (Inferred); docs/mcp.md OAuth section.
- **Where:** `server/routes.ts:309-331`, `server/session-config.ts` (production refuses to start without `SESSION_SECRET`).
- **Proof:** Server test of cookie attributes.

### Edit lock (accidental-edit protection)

Removed in ProTech OS (cut list A3, Ben, Dec 14 2026). Editing follows the person's ProTech OS Inventory level
(view, edit, manage), checked on the server for every request as before. Every change is audited and alerts are
sent at once; `POST /api/alerts/flush` and `POST /api/audit-logs/flush` are gone, and the old `skipAuditLog` /
`deferAlerts` flags are ignored. Quick stock edits (steppers, typed quantities, status, the item menu, add) are
always there for people who can edit. Picking rows for Move, Delete and Batch edit, and renaming, recoloring,
reordering and deleting folders and sections, are behind a select button (INV-030) so a plain tap still opens a
folder; long-press on an item also turns select mode on.

#### INV-008 Lock / unlock with countdown — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** The app starts locked. Unlocking (toggle button or long-press on an item) enables editing; a countdown re-locks after the timeout (default 90 s). Every edit resets the timer.
- **Why:** replit.md "Lock Mechanism": prevents accidental edits on mobile.
- **Where:** `client/src/lib/edit-mode.tsx`, `client/src/hooks/use-long-press.ts`, `client/src/components/layout/main-layout.tsx` (lock toggle), `client/src/components/inventory/item-row.tsx:140`.
- **Proof:** Browser test: unlock, wait for timeout, controls lock again.

#### INV-009 Lock timeout setting — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Admin picks the lock timeout in Settings; saved to `app_settings.lock_timeout_seconds`.
- **Why:** replit.md "configurable timeout". Note: only the admin's open tab uses the new value; nobody else loads the saved value (audit A-INV-10).
- **Where:** `client/src/pages/settings.tsx:840-870`, `client/src/lib/edit-mode.tsx`.
- **Proof:** Browser test.

#### INV-010 Deferred audit entries while unlocked — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** While unlocked, item edits are saved immediately but sent with `skipAuditLog`; the client collects before/after per item and posts one merged audit entry per item when the lock re-engages. Folder moves are always audited at once.
- **Why:** Keeps the log readable (one entry per edit session) — replit.md "Deferred Alerts"; Inferred for audit.
- **Where:** `client/src/lib/edit-mode.tsx` (`flushPendingAuditLogs`), `server/routes.ts:555` (`POST /api/audit-logs/flush`), `server/routes.ts:1470-1502`.
- **Proof:** Browser test: three quantity taps while unlocked → one audit row after lock.

#### INV-011 Deferred Slack alerts while unlocked — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** While unlocked the server returns `pendingAlerts` instead of sending; the client queues them (one per item+type) and posts them on lock. The server re-checks the item's current state and only sends alerts that are still true.
- **Why:** replit.md "Deferred Alerts" and "Smart Validation".
- **Where:** `server/routes.ts:1504-1594`, `server/routes.ts:488` (`POST /api/alerts/flush`), `client/src/lib/edit-mode.tsx`.
- **Proof:** Server test: queued low-stock alert is skipped if the item was refilled before flush.

### Locations, folders, groups and sections

#### INV-012 Default locations and folders
- **What:** On an empty database the server creates Van Stock (10 folders), Packout (3) and Warehouse (3).
- **Why:** Inferred: ready-to-use starting layout.
- **Where:** `server/routes.ts` `seedDefaultData()` (end of file).
- **Proof:** Server test on empty DB.

#### INV-013 Location CRUD (admin) — Changed (D-45 redesign)
- **What:** Admins create, rename, recolor, reorder and delete locations. Delete is refused while the location has folders. Audited.
- **Why:** replit.md "Location Creation" / "Inline Editing".
- **Where:** `server/routes.ts:707`, `:721`, `:735`; `client/src/components/inventory/add-location-modal.tsx`, `edit-location-modal.tsx`, inline edit in `location.tsx`.
- **Proof:** Server test incl. non-empty delete refusal.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Admins add a location from home ("Add location" under the list); a location page's "…" menu has Edit location (name, icon, colour) and Delete location, behind a confirm sheet.

#### INV-014 Readable slugs for locations and folders
- **What:** Slugs are generated from names, kept unique (locations globally, folders per location, `-2`, `-3`…), regenerated on rename, and back-filled at startup. URLs accept slug or UUID.
- **Why:** replit.md "Readable URL Structure" (bookmarks keep working).
- **Where:** `server/utils/slug.ts`, `server/storage.ts:188-283`, `server/routes.ts:66-95` (`resolveLocation`/`resolveFolder`), `migrateSlugs()`.
- **Proof:** Server test: rename updates slug; UUID and slug both resolve.

#### INV-015 Nested folders — Changed (D-45 redesign)
- **What:** Folders and subfolders with icon and 9 preset colors; create, rename, change icon/color, reorder (drag), delete. Delete is refused if the folder has subfolders or items. Audited (create/update/delete).
- **Why:** replit.md "Folder Editing", "Icon Colors".
- **Where:** `server/routes.ts:753-916`, `client/src/components/inventory/add-folder-modal.tsx`, `edit-folder-modal.tsx`, `location.tsx`.
- **Proof:** Server + browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Folders are plain rows (folder colour tints the icon; item count and "to restock" in the meta line). With Select on, each folder row offers rename (tap the name), icon and colour (tap the icon), up and down, and delete behind a confirm sheet that names the folder. Add folder or subfolder is in the page's "…" menu.

#### INV-016 Breadcrumbs and location path — Changed (D-45 redesign)
- **What:** Folder pages show Location › Folder › Subfolder breadcrumbs; audit entries store the same path as text.
- **Why:** Inferred: orientation on phone.
- **Where:** `server/routes.ts:278` (`getBreadcrumbPath`), `:783` (`GET /api/folders/:id/breadcrumbs`), `:622` (page-data breadcrumbs).
- **Proof:** Server test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): A back link names the parent (folder or location) and the page's context line shows Location › Folder; the breadcrumb bar is gone. Audit paths are unchanged.

#### INV-017 One-call folder page data
- **What:** `GET /api/locations/:id/page-data?folderId=` returns location, folder, child folders, items, groups, sections, breadcrumbs and reserved data in one request. Mutations auto-refresh it.
- **Why:** replit.md "Global Mutation Cache".
- **Where:** `server/routes.ts:622`, `client/src/lib/queryClient.ts`.
- **Proof:** Server test of response shape.

#### INV-018 Item groups — Changed (D-45 redesign)
- **What:** Named groups inside a folder; create, rename, reorder, delete (client first ungroups the items). Setting an item's `groupName` creates the group if missing; reading a folder also creates missing groups for any `groupName` on items. Duplicate groups are merged at startup.
- **Why:** replit.md "Drag and Drop"; dedupe code `deduplicateFolderGroups()`.
- **Where:** `server/routes.ts:918-1001`, `:1104-1123`, `:1395-1409`, `:1441-1463`; `server/storage.ts:304` (create returns existing same-name group); `client/src/components/inventory/grouped-item-row.tsx`, `add-group-modal.tsx`.
- **Proof:** Server test: two creates with the same name return one group.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Each group is its own titled list. "Add group" is in the folder's "…" menu; with Select on, a group header renames it (the group record is renamed too, so no empty copy is left behind), moves it up or down, or deletes it (its items stay, ungrouped).

#### INV-019 Sections (header dividers) — Changed (D-45 redesign)
- **What:** Named section headers inside a folder; create, rename, delete; ordered together with groups and items.
- **Why:** Code comment `shared/schema.ts:165` ("different from groups").
- **Where:** `server/routes.ts:1004-1068`, `client/src/components/inventory/section-divider.tsx`.
- **Proof:** Server test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Sections are headings between lists. "Add section" is in the folder's "…" menu; with Select on, a section heading renames it, moves it up or down, or deletes it.

#### INV-020 Mixed manual ordering (drag and drop) — Changed (D-45 redesign)
- **What:** Drag to reorder folders, groups, items (also inside groups) and mixed section/group/item lists (desktop HTML5 drag). Touch drag is disabled; mobile uses select-and-move.
- **Why:** replit.md "Drag and Drop Implementation".
- **Where:** `server/routes.ts:899`, `:984`, `:1070`, `:1327`; `client/src/lib/drag-drop.tsx`, `location.tsx`, `grouped-item-row.tsx`.
- **Proof:** Browser test (desktop) + server test of saved order.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Drag and drop is replaced by Up and Down: in select mode on folder rows, group and section headers, and in the bottom action bar for one picked item (inside its group, or among the folder's entries). Manual order only: with A–Z or a search on, the page says to switch back first. Saved through the same reorder routes.

#### INV-021 A–Z vs manual sort per folder
- **What:** A toggle switches a folder between alphabetical and manual order; the choice is remembered per folder in the browser.
- **Why:** Inferred.
- **Where:** `client/src/pages/location.tsx:209-222` (localStorage `folder-sort-<id>`).
- **Proof:** Browser test.

### Items

#### INV-022 Item categories and fields
- **What:** Categories Device, Equipment, Sundries (`consumable`) and Wire, each with its own fields: quantity (device/equipment/quantity-sundries), condition (device: brand new / new opened / used), consumable status (status sundries), wire length + notes (wire), cost, sale price, tags, barcode, group, variant label, photo.
- **Why:** replit.md "Category Naming" ("consumable" shown as "Sundries").
- **Where:** `shared/schema.ts:174-205`, `client/src/components/inventory/add-item-modal.tsx:293-300`.
- **Proof:** Browser test per category.

#### INV-023 Sundry tracking modes
- **What:** A sundry is tracked either by status badge (filled / good / mid / low / empty / ordered — default) or by quantity with a low-stock threshold.
- **Why:** replit.md "Sundry Tracking Modes".
- **Where:** `shared/schema.ts:199`, add/edit item modals.
- **Proof:** Browser test.

#### INV-024 Add item (with location picker) — Changed (D-45 redesign)
- **What:** Add from a folder or from the global + button. The global picker defaults to Warehouse › Inventory and group "Devices". Optional fields are collapsible. Photo can be taken with the camera or chosen. Creating an item from a `groupName` creates/uses that group. Audited.
- **Why:** add-item-modal comment (line 192); Inferred for defaults.
- **Where:** `server/routes.ts:1386` (`POST /api/items`), `client/src/components/inventory/add-item-modal.tsx`, `client/src/lib/add-item-context.tsx`, `add-action-context.tsx`.
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): "Add item" is the page's + button on phones (the shell's floating button, useFab) and the header's primary button on desktop; from a folder it fills in that folder.

#### INV-025 Edit item
- **What:** Edit all fields in a modal (name, category, quantity, thresholds, wire length, prices, tags, group or custom group, condition, project status, photo). Only changed fields are written to the audit log.
- **Why:** Code comment `server/routes.ts:1474`.
- **Where:** `server/routes.ts:1427` (`PATCH /api/items/:id`), `client/src/components/inventory/edit-item-modal.tsx`, `client/src/lib/edit-modal-context.tsx`.
- **Proof:** Server test: audit row has only changed keys.

#### INV-026 Quick quantity steppers — Changed (D-45 redesign)
- **What:** +/– buttons and tap-to-type on each item row/card; changes are debounced 1.5 s then saved; quantity never below 0. Wire length can be edited inline.
- **Why:** Inferred: fewer requests while tapping.
- **Where:** `client/src/components/inventory/item-row.tsx:230-290`, `item-card.tsx:150-195`.
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Rows open the item page; the steppers live there as the screen's main control: the amount in large figures with 56px − and + buttons, tap the number to type one. Same 1.5 s pause and one save; a change still waiting when the page closes is saved at once instead of lost. Wire length is typed on the item page.

#### INV-027 Tap to cycle sundry status — Changed (D-45 redesign)
- **What:** Tapping a status badge cycles through the status order.
- **Why:** Inferred: one-tap update in the field.
- **Where:** `item-row.tsx:295`, `item-card.tsx:201`.
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): On the item page: tap the status to move to the next one, or pick any of the six from the buttons under it. Rows show the status as a badge.

#### INV-028 Duplicate item — Changed (D-45 redesign)
- **What:** Copy an item (UI and MCP `duplicate_item`); the copy never keeps the Projects identity (`sourceItemId`, `projectStatus`, origin) or group id.
- **Why:** `server/mcp/bridge.ts:38-49`; tool description.
- **Where:** `item-row.tsx` (`handleDuplicate`), `location.tsx` (`POST /api/items`), `server/mcp/bridge.ts`.
- **Proof:** Server test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): From the item page's "…" menu; the copy is placed right after the original and opens.

#### INV-029 Delete item(s) — Changed (D-45 redesign)
- **What:** Delete one item (confirm dialog) or many selected items. Each deletion is audited with the full item as "before".
- **Why:** replit.md audit logging.
- **Where:** `server/routes.ts:1658`, `:1601` (`DELETE /api/items/batch`), `client/src/components/inventory/delete-items-dialog.tsx`.
- **Proof:** Server test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): One item: the item page's "…" menu, behind a confirm sheet. Many: select mode's Delete.

#### INV-030 Multi-select — Changed (D-45 redesign)
- **What:** Select items; a selection bar offers Move, Batch edit and Delete. ProTech OS (Dec 14 2026): select mode has its own button (it used to come with unlocking) and also shows the folder rename, recolor, reorder and delete controls; long-press on an item also turns it on.
- **Why:** replit.md: "Select and Move" is the mobile alternative to drag.
- **Where:** `client/src/lib/selection-context.tsx`, `main-layout.tsx`.
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): A "Select" button in the page header (home results and folder pages) turns on select mode: rows get checkbox leads and a bottom action bar docks above the phone tab bar (bottom right on desktop) with Move, Edit (batch edit) and Delete, and Up/Down for one item. The module's floating bars (mobile search pill, desktop floating nav) are retired. Long-press on a row no longer starts select mode (rows are links that open the item page).

#### INV-031 Batch edit — Changed (D-45 redesign)
- **What:** For selected items: set quantity, add/subtract a delta (floored at 0), set status, or change folder. Each item gets a `batch_updated` audit entry.
- **Why:** Inferred.
- **Where:** `server/routes.ts:1818` (`POST /api/items/batch`), `client/src/components/inventory/batch-edit-modal.tsx`.
- **Proof:** Server test incl. delta floor at 0.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Opened from Edit in the select-mode action bar.

#### INV-032 Move items (with split) — Changed (D-45 redesign)
- **What:** Move selected items to another location/folder/group. Moving a single item with a smaller quantity splits it: the original keeps the rest, a copy with the moved quantity is created (`split` audit). Group-only moves inside a folder are supported. Move audit entries record source (ui / mcp / api / webhook) and actor.
- **Why:** Inferred for split; source tracking from `server/audit-source.ts`.
- **Where:** `server/routes.ts:1681` (`POST /api/items/move`), `server/storage.ts:539-556`, `client/src/components/inventory/move-items-modal.tsx`.
- **Proof:** Server test: split 3 of 10 → 7 + new 3.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Move is in the select-mode action bar and the item page's "…" menu.

#### INV-033 Item photos — Changed (D-45 redesign)
- **What:** Upload (JPEG/PNG/GIF/WebP, 5 MB) or remove an item photo; the old file is deleted. Photos are served from `/uploads/…`. Audited (`uploaded_image` / `deleted_image`).
- **Why:** Inferred.
- **Where:** `server/routes.ts:1895`, `:1942`, `:1981`; `item-card.tsx`, add/edit modals.
- **Proof:** Server test + file-count check during data move.
- **Status:** Changed (D-45 redesign, Dec 14 2026): The item page's Photo band: Take photo (camera), Choose photo, Remove.

#### INV-034 Tags and tag filter
- **What:** Items carry tags; a folder can be filtered by one or more tags.
- **Why:** Inferred.
- **Where:** `server/routes.ts:1355` (`GET /api/items/filter-by-tags`), `location.tsx` (tag badges, clear tags).
- **Proof:** Server test.

#### INV-035 "Ordered" flag
- **What:** Items can be marked ordered (`isOrdered` or status `ordered`); shows a badge and triggers an "Order placed" Slack message.
- **Why:** replit.md "Alert Types".
- **Where:** `server/routes.ts:1523-1543`, `item-row.tsx:365`.
- **Proof:** Server test with fake Slack.

#### INV-036 Barcode scanner
- **What:** Scan with the camera (html5-qrcode) or type a barcode; shows the matching item with its folder/location, lets you change the quantity, or open the item.
- **Why:** Inferred: fast stock counts.
- **Where:** `client/src/components/inventory/barcode-scanner.tsx`, `server/routes.ts:1368` (`GET /api/items/barcode/:barcode`).
- **Proof:** Browser test with manual barcode entry.

### Search and browsing

#### INV-037 Smart search — Changed (D-45 redesign)
- **What:** Search names, barcodes, tags, folder and group names (database ILIKE), then rank: name 10, barcode 8, tags 7, group/variant 5, folder/location 4, wire notes 2; exact 100, starts-with 80, prefix 60, acronym 50, tag-exact 45, contains 20 (min 3 chars); queries of 1–2 characters keep only real matches; ties sort by name; top 50.
- **Why:** attached prompt "Improve Search Accuracy/Relevance" (Replit `attached_assets`); weights in `server/search-scoring.ts:19-39`.
- **Where:** `server/routes.ts:1128`, `server/storage.ts:383`, `server/search-scoring.ts`.
- **Proof:** Same-data comparison of ranked results for a fixed query set.
- **Status:** Changed (D-45 redesign, Dec 14 2026): The search field is on the home page (the shell's tab bar replaces the module's search pill); results are item rows (name; location · part or model; quantity and one Low/Out badge) that open the item page.

#### INV-038 Search filters, sort and persisted query — Changed (D-45 redesign)
- **What:** Category and location filters (Projects is left out of the location list), sort by name/quantity/status/updated, ascending/descending; the query is kept in session storage and the mobile bottom-bar search drives the page.
- **Why:** Inferred.
- **Where:** `client/src/pages/search.tsx`, `main-layout.tsx:86-107`.
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Filters and sort are in a sheet (a dialog on desktop). The sort now applies to the list (it was stored but not used); the default is "Best match", the server's ranking, as before. Low stock, Out of stock and Total items at the top of home filter the list too.

#### INV-039 Search shows reserved stock separately — Changed (D-45 redesign)
- **What:** Results include reserved Projects copies, shown as reserved rows under their origin folder with "N available, M reserved" totals.
- **Why:** MCP `search_items` description; Notion "Purchasing and inventory - owner instructions" (S134 inventory gate) — https://app.notion.com/p/419ef63881a6812ab3a1db6e5102ba94. Note: Notion still says unscoped search skips Projects (Open question 3).
- **Where:** `client/src/pages/search.tsx:107-180`, `:290-320`, `client/src/components/inventory/reserved-item-row.tsx`.
- **Proof:** Browser + server test with a reserved fixture.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Reserved copies are rows with a lock icon: "Reserved for <project> · Not available · <origin>", or "Under review: origin unknown · Location unconfirmed"; they open the project.

#### INV-040 Inventory overview and stats — Changed (D-45 redesign)
- **What:** `/inventory` shows each location's folder, item and low-stock counts; `/api/stats` also returns the 10 most recently updated items and the low-stock list. Projects items are excluded from counts and recents.
- **Why:** Inferred.
- **Where:** `server/routes.ts:1983` (`GET /api/stats`), `client/src/pages/home.tsx`.
- **Proof:** Same-data comparison of counts.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Home is the overview and search in one: "Inventory" with Low stock, Out of stock and Total items, then each location's folders as rows. /inventory/inventory (the old overview) and /inventory/search open home.

#### INV-041 Folder search inside a location — Changed (D-45 redesign)
- **What:** A search box filters folders within the current location page.
- **Why:** Inferred.
- **Where:** `client/src/pages/location.tsx` (`input-folder-search`).
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): The folder's search field and A–Z/Manual button sit above its items.

#### INV-042 Mobile navigation niceties — Changed (D-45 redesign)
- **What:** Slide animation by direction, swipe-back gesture, keyboard-aware bottom bar, light/dark theme toggle, app icon color setting.
- **Why:** design_guidelines.md (mobile-first, 44 px targets); replit.md.
- **Where:** `client/src/App.tsx` (`AnimatedPageWrapper`), `client/src/hooks/use-swipe-back.ts`, `client/src/lib/navigation-direction.tsx`, `client/src/lib/theme.tsx`, `main-layout.tsx:109-139`, `server/routes.ts:2053` (`GET /api/settings/public`).
- **Proof:** Phone-width screenshot comparison.
- **Status:** Changed (D-45 redesign, Dec 14 2026): The keyboard-aware floating bar is gone with the floating bars; the slide animation and swipe-back stay.

### Low stock and alerts

#### INV-043 Low-stock rules
- **What:** An item is low stock when: sundry status is low/empty; device/equipment quantity is 0; or wire length ≤ its low-stock length. Projects items and dismissed items are excluded.
- **Why:** replit.md "Wire Low Stock Alerts"; `server/storage.ts:474`.
- **Where:** `server/storage.ts:474` (`getLowStockItems`), `server/routes.ts:1322`, `:1994-2001`.
- **Proof:** Same-data comparison of the low-stock list.

#### INV-044 Low-stock page — Changed (D-45 redesign)
- **What:** Summary cards (total, critical, low, wire), grouping by location, severity colors, progress bar, restock suggestion text ("Urgent: Restock immediately", "Order soon…", "No units available…", "Low wire: N ft remaining…"), refresh, per-location page.
- **Why:** Inferred.
- **Where:** `client/src/pages/low-stock.tsx`, `low-stock-location.tsx`.
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Three headline numbers that filter (To restock, Out, Running low), rows grouped by location (each location's title opens its own page), each row showing the folder and restock suggestion, how far under its line, and an Out or Low badge. The progress bars are gone.

#### INV-045 Dismiss a low-stock item — Changed (D-45 redesign)
- **What:** "Dismiss" sets `lowStockDismissed` so the item leaves the list.
- **Why:** Inferred (MCP `update_item` description mentions low-stock dismissal).
- **Where:** `client/src/pages/low-stock.tsx:65`.
- **Proof:** Server test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Dismiss is on the item page while the item is on the list; a dismissed low item shows "Show again".

#### INV-046 Slack low-stock alert (status)
- **What:** When a sundry status changes to low or empty (from anything else), send "Low stock alert: <item> is now LOW at <path>".
- **Why:** replit.md "Alert Types".
- **Where:** `server/routes.ts:1508-1521`, `:241` (`sendSlackNotification`).
- **Proof:** Server test with fake Slack.

#### INV-047 Slack low-stock alert (quantity threshold)
- **What:** For device/equipment with a threshold, alert when quantity crosses from above to at/below the threshold.
- **Why:** Code comment `server/routes.ts:1558`.
- **Where:** `server/routes.ts:1545-1568`.
- **Proof:** Server test.

#### INV-048 Slack low-wire alert
- **What:** For wire with a low-stock length, alert when length crosses to at/below it.
- **Why:** replit.md "Wire Low Stock Alerts".
- **Where:** `server/routes.ts:1570-1591`.
- **Proof:** Server test.

#### INV-049 Slack "order placed" alert
- **What:** When status becomes ordered or `isOrdered` is switched on: "Order placed: <item> … by <user>".
- **Why:** replit.md "Alert Types".
- **Where:** `server/routes.ts:1523-1543`.
- **Proof:** Server test.

#### INV-050 Slack settings — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Admin turns Slack on/off and sets the webhook URL and channel name.
- **Why:** replit.md "Slack Integration".
- **Where:** `client/src/pages/settings.tsx:371-430`, `server/routes.ts:2063` (`PATCH /api/settings`).
- **Proof:** Server test.

### Audit log

#### INV-051 Audit log of every change — Changed (D-45 redesign)
- **What:** Creates, updates (changed fields only), moves, splits, deletes, images, users, settings, MCP tokens, voice/SMS actions, Projects deductions, flags, restores and alert attempts are logged with user, entity, location path and before/after JSON.
- **Why:** replit.md Overview ("comprehensive audit logging").
- **Where:** `server/routes.ts:256` (`createAuditLog`), `server/storage.ts:539`, integration modules.
- **Proof:** Server test per action type.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Each item page shows its own history as a timeline (quantity and status changes, moves, photos).

#### INV-052 Move audit source and actor
- **What:** Move/split entries record `source` (ui, mcp, api, webhook), `actorName`, `fromFolderId`, `toFolderId`. MCP calls are proven by a per-process HMAC header so clients cannot fake "mcp".
- **Why:** Code comment `server/audit-source.ts:6-7`; `.agents/memory/reservation-provenance.md` (Replit-only notes).
- **Where:** `server/audit-source.ts`, `server/storage.ts:539-556`, `server/mcp/bridge.ts:96`.
- **Proof:** Server test: UI move → `ui`, MCP move → `mcp`.

#### INV-053 Audit log page — Changed (D-45 redesign)
- **What:** Latest 500 entries, filter by user and date range, before/after display, "Deleted User" for removed users.
- **Why:** attached prompt "Simplify Audit Log UI (before/after)".
- **Where:** `server/routes.ts:2167`, `client/src/pages/logs.tsx`.
- **Proof:** Browser test.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Named "Activity": rows that open to show before and after values.

#### INV-054 Audit log CSV export
- **What:** Download Timestamp, User, Action, Entity Type, Entity Name, Location Path as CSV.
- **Why:** Inferred.
- **Where:** `server/routes.ts:2189`, `logs.tsx` (`button-export-csv`).
- **Proof:** Server test of header and rows.

### Import and export

#### INV-055 Inventory CSV export — Changed (D-45 redesign)
- **What:** Download all non-reserved items: Name, Category, Quantity, Wire Length, Consumable Status, Barcode, Tags, Folder, Location.
- **Why:** Settings "Data Export" card.
- **Where:** `server/routes.ts:1148` (`GET /api/items/export`), `settings.tsx:814`.
- **Proof:** Same-data comparison of CSV.
- **Status:** Changed (D-45 redesign, Dec 14 2026): Settings is a two-band page (Export, Users and bot access), in the "…" menu of the module tabs for Inventory managers.

#### INV-056 Inventory CSV import into a folder — Changed (D-45 redesign)
- **What:** Upload a CSV (10 MB) into a folder. Needs a Name column; reads category, quantity, wire length, status, barcode, tags, cost, sale price, condition. Bad categories become equipment; bad status/condition are dropped. Returns imported count and first 10 row errors. Each row audited. Template download in the dialog.
- **Why:** Inferred.
- **Where:** `server/routes.ts:1184`, `:138` (`parseCSV`), `client/src/components/inventory/csv-import-modal.tsx`.
- **Proof:** Server test with a sample CSV.
- **Status:** Changed (D-45 redesign, Dec 14 2026): "Import CSV" is in the folder's "…" menu (the dialog was in the code but not reachable from any page).

### Voice inventory

Removed in ProTech OS (cut list A1, Ben, Dec 14 2026): the mic button, `/api/voice/*`, the transcript normalizer,
the matcher, the Product Catalog (voice aliases) card and routes, and the voice MCP tools.

#### INV-057 Record and transcribe voice — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Hold-to-speak or tap-to-speak recording (echo cancel, noise suppression). Server checks size (≥ 2,000 bytes), converts to WAV with ffmpeg, sends to Whisper with an AV-terms prompt, returns transcript + normalized transcript and an error code (EMPTY_TRANSCRIPT, FILE_TOO_SMALL, FORMAT_ERROR, TRANSCRIPTION_FAILED).
- **Why:** replit.md "OpenAI Integration"; attached prompts about iOS transcription failures.
- **Where:** `server/routes.ts:2315` (`POST /api/voice/transcribe`), `client/src/hooks/use-audio-recorder.ts`, `client/src/components/voice-inventory.tsx`.
- **Proof:** Server test with a fixture audio file and fake Whisper.

#### INV-058 Browser speech fallback — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** If Whisper fails, the client falls back to the browser's Web Speech API.
- **Why:** replit.md "Web Speech API Fallback".
- **Where:** `client/src/hooks/use-speech-to-text.ts`, `voice-inventory.tsx`.
- **Proof:** Browser test with Whisper fake failing.

#### INV-059 Transcript normalizer — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Converts spoken terms to inventory spellings ("LV one" → "LV1", "cat six" → "cat6", wire gauges, units, plurals).
- **Why:** replit.md "Transcript Normalizer".
- **Where:** `server/transcript-normalizer.ts`, `server/routes.ts:2442` (`POST /api/voice/normalize`).
- **Proof:** Unit test table of inputs/outputs.

#### INV-060 Edit transcript and debug panel — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** User can correct a misheard transcript (re-normalized on the server). A debug panel shows blob/MIME/conversion/STT info in dev or with `?debugVoice=1`.
- **Why:** replit.md "Manual Transcript Edit", "Debug Mode".
- **Where:** `voice-inventory.tsx`.
- **Proof:** Browser test.

#### INV-061 GPT intent parsing — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** GPT (`gpt-5.1`, JSON mode) turns the transcript into action (add / remove / set / status / item_create / item_delete), quantity, item text, status, location, folder, category, confidence and clarification. Location names (minus Projects) and up to 200 relevant catalog names are put in the prompt. Bad output falls back to "needs clarification".
- **Why:** replit.md "Voice Aliases … Integration"; prompt text in code.
- **Where:** `server/routes.ts:2456-2593` (`POST /api/voice/parse`).
- **Proof:** Server test with fake GPT returning fixed JSON.

#### INV-062 Voice item matching — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Items are filtered by spoken location (name, slug, then type) and folder, then fuzzy-matched (variants, synonyms, Levenshtein, token overlap; top 10). One candidate is auto-chosen only if its score ≥ 0.9; otherwise "item_ambiguous" or "item_not_found".
- **Why:** Code in `server/voice-matching.ts`; thresholds in `server/routes.ts:2678-2689`.
- **Where:** `server/voice-matching.ts`, `server/routes.ts:2595-2690`.
- **Proof:** Same-data comparison of match candidates for a fixed phrase set.

#### INV-063 Confirm voice change — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** User confirms (can change action, quantity, status, item). Add/remove/set or status is applied; removing more than on hand is refused. Audited as `voice_<action>`.
- **Why:** replit.md "Voice Commands".
- **Where:** `server/routes.ts:2706` (`POST /api/voice/confirm`), `voice-inventory.tsx`.
- **Proof:** Server test.

#### INV-064 Voice create item — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** "Add a new item called X" opens the Add Item modal pre-filled (UI). MCP/bot path `POST /api/voice/create` creates directly (sundries start "good"), audited `voice_create`.
- **Why:** replit.md "Voice Item Create".
- **Where:** `voice-inventory.tsx:242-260`, `server/routes.ts:2790`.
- **Proof:** Browser + server test.

#### INV-065 Voice delete item — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** "Delete the X" shows item details and asks for confirmation, then deletes and audits `voice_delete` with the transcript.
- **Why:** replit.md "Voice Item Delete".
- **Where:** `server/routes.ts:2867`, `voice-inventory.tsx`.
- **Proof:** Browser test.

#### INV-066 Product catalog (voice aliases) from D-Tools — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Admin uploads a CSV. D-Tools exports (Brand + Model columns) become aliases Model → "Brand Model", de-duplicated; otherwise two columns (spoken, item) with optional header. Add/replace all, list, delete one.
- **Why:** replit.md "Voice Aliases (CSV Upload)", "D-Tools Format". Note replit.md says Part Number/Short Description are also mapped; code maps Model only (Open question 6).
- **Where:** `server/routes.ts:3384-3497`, `settings.tsx:700-810`.
- **Proof:** Server test with a sample D-Tools CSV.

### SMS bridge (ClickSend)

Removed in ProTech OS (cut list A2, Ben, Dec 14 2026): `/api/sms/*` (inbound webhook, approved numbers, logs,
test), the SMS logs page, the SMS settings card and the SMS MCP tools. Auto SMS keeps its own ClickSend client.

#### INV-067 Inbound SMS commands — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** ClickSend posts inbound texts to `/api/sms/inbound`. If the bridge is on and the sender is approved, the text goes through the same GPT parse + matching pipeline and the change is applied. Always answers 200.
- **Why:** replit.md "ClickSend SMS Voice Bridge" (e.g. Siri dictation by techs).
- **Where:** `server/routes.ts:3985`, `:3500` (`processSmsCommand`).
- **Proof:** Server test with fake GPT and fake ClickSend.

#### INV-068 SMS safety rules — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Unclear/low-confidence commands are refused; "create item" and "delete item" are refused via SMS; one match needs score ≥ 0.6, and several matches need ≥ 0.9; removing more than on hand is refused.
- **Why:** replit.md "Safety Restrictions" / "Auto-Apply" (doc says ≥ 0.9; code uses the thresholds above — Open question 5).
- **Where:** `server/routes.ts:3598-3880`.
- **Proof:** Server test table.

#### INV-069 SMS auto-create when nothing matches — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** For add/set with a named location and no match (or best match < 0.6), a new item is created in the first top-level folder of that location (or a new "General" folder), audited `sms_item_create`.
- **Why:** Inferred (contradicts replit.md "item_create disabled via SMS" — Open question 5).
- **Where:** `server/routes.ts:3681-3750`, `:3760-3828`.
- **Proof:** Server test.

#### INV-070 SMS dedupe and logging — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Duplicate ClickSend message IDs are ignored (in-memory for 60 s plus DB). Every message is logged with status accepted / failed / rejected and the reason (not_in_approved_list, empty_message, …).
- **Why:** replit.md "message ID deduplication for idempotency".
- **Where:** `server/routes.ts:3981-4075`, `client/src/pages/sms-logs.tsx`, `server/routes.ts:3371` (`GET /api/sms/logs`).
- **Proof:** Server test sending the same message twice.

#### INV-071 SMS reply texts — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** After processing, a reply is sent in the background via ClickSend, e.g. "Added 5 Cat6: 4 → 9 (Warehouse > test)" or "Could not process: …". The from-number gets a +1 prefix.
- **Why:** replit.md "SMS Reply Confirmations".
- **Where:** `server/routes.ts:3916` (`sendSmsReply`), `:3956` (`buildReplyMessage`).
- **Proof:** Server test with fake ClickSend.

#### INV-072 SMS settings, approved numbers and test — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)
- **What:** Admin toggles the bridge, enters ClickSend credentials and number, manages approved numbers (E.164 check, no duplicates), sends a test message through the pipeline (logged as `test-…`), copies the inbound webhook URL, opens SMS logs.
- **Why:** replit.md "Admin UI".
- **Where:** `settings.tsx:441-700`, `server/routes.ts:3328-3368`, `server/routes.ts` (`POST /api/sms/test`, after `/api/sms/inbound`).
- **Proof:** Server + browser test.

### Projects integration

#### INV-073 Legacy Projects status webhook
- **What:** `POST /api/integrations/projects/webhook` (API key). Locker: create/find "Projects › <project>" folder and create/update the item (same-name items combine quantities). Inventory: move the matching non-Projects item into the project folder (recording its origin folder), else combine or create. Van / On-Site: delete the item from the project folder and delete the folder when empty. Auto-creates the "Projects" location. `itemId` is stored as `sourceItemId` for dedupe. All actions audited.
- **Why:** replit.md "External Projects Integration (API)".
- **Where:** `server/routes.ts:2930-3321`.
- **Proof:** Server test per status.

#### INV-074 Reserved-stock guard on the legacy webhook
- **What:** Before the legacy handler runs, a guard returns `needs_review` (no stock change) when the line has an open stock-conflict flag, when the target is reserved for another project, or when it would consume a reserved copy whose origin is unknown.
- **Why:** Code comment `project-deduction-routes.ts:55-56` ("Guard the legacy handler…"); Notion Gavin rules "never take another project's stock" — https://app.notion.com/p/419ef63881a6812ab3a1db6e5102ba94.
- **Where:** `server/integrations/project-deduction-routes.ts:57-103`.
- **Proof:** Server test (`npm run test:reserved` covers this today).

#### INV-075 Exactly-once deductions (deduct events)
- **What:** `POST /api/integrations/projects/deduct` (API key, strict body). Only Inventory → Van / Onsite / On-Site / Installed deducts; other transitions are recorded as `ignored`. One ledger row per (projectItemId, deductCycle); applied/ignored rows return `already_processed` forever. Runs in one transaction with an advisory lock per Projects line and row locks; stock never goes negative; one `project_deduction` audit per applied cycle. The production revert mode is `flag` (Replit `.replit` `[userenv.production]`).
- **Why:** replit.md "Exactly-once Projects Inventory Deductions".
- **Where:** `server/integrations/project-deductions.ts:192` (`receiveProjectDeduction`), `shared/project-deductions.ts`.
- **Proof:** Server test (`npm run test:projects:deduct`).

#### INV-076 Deduction matching order
- **What:** 1) the reserved copy in Projects › exact project folder; 2) an explicit link; 3) exactly one matching item outside Projects (name case-insensitive, barcode = modelPartSku exact). Ambiguous/no match → `needs_match` with candidate IDs.
- **Why:** replit.md "Matching".
- **Where:** `server/integrations/project-deductions.ts:68` (`matchingItem`).
- **Proof:** Server test.

#### INV-077 Deduction unit and location safety
- **What:** Wire / per-foot items → `needs_match` `non_each_unit`. Van stock → `needs_review` `van_stock`; packout → `packout_stock`; candidates spanning warehouse and van/packout → `van_vs_warehouse`. Status-tracked sundries, invalid or insufficient quantity, and reserved copies with unknown origin → `needs_review`.
- **Why:** replit.md "Units", "Location safety", "Stock safety" (never take mobile stock by guess).
- **Where:** `server/integrations/project-deductions.ts:136-170` (`attempt`).
- **Proof:** Server test table.

#### INV-078 Project isolation and stock-conflict flags
- **What:** Stock reserved for another project is never taken, even through a link. Instead a `reserved_conflict` flag opens (one open per line), with title "Stock conflict" or "Needs mount / stock conflict" (when category or a tag is exactly "mount"). While open, every deduct/retry/link on that line returns `needs_review`.
- **Why:** Notion "Purchasing and inventory - owner instructions" ("never take another project's stock"); code comments.
- **Where:** `project-deductions.ts:40-48`, `:172-215`; `server/integrations/reserved-conflict-presentation.ts`.
- **Proof:** Server test.

#### INV-079 Gavin stock-conflict alerts (outbox)
- **What:** A new conflict flag queues one alert in the same transaction. A sender (on wake and every 60 s) posts `{flagId, text}` signed with HMAC-SHA256 (`X-Hub-Signature-256`) and `Idempotency-Key`, HTTPS only, 8 s timeout, no redirects, up to 6 attempts with exponential backoff and a 60 s lease; each attempt is audited. Missing URL/secret leaves the queue untouched.
- **Why:** replit.md "Gavin stock-conflict alerts".
- **Where:** `server/integrations/gavin-alert-outbox.ts`, `server/index.ts` (`startGavinAlertSender`).
- **Proof:** Server test with a local mock (`npm run test:projects:link`).

#### INV-080 Gavin test alert
- **What:** `POST /api/integrations/projects/alerts/test` (API key) and MCP `send_test_reserved_conflict_alert` send one marked test alert; only the published app may send externally; the MCP tool has a 60 s cooldown per instance; no DB writes.
- **Why:** replit.md "Gavin test alert", "MCP Gavin test alert".
- **Where:** `gavin-alert-outbox.ts:112` (`sendTestGavinAlert`), `server/mcp/test-reserved-conflict-alert.ts`.
- **Proof:** Server test with loopback mock.

#### INV-081 Reverts in flag mode
- **What:** A revert to Inventory after an applied deduction opens one review flag (never restores stock); while open, later events are coalesced into it; replays return the original flag; no applied deduction → `ignored_no_deduction`.
- **Why:** replit.md "Flag-mode reverts".
- **Where:** `server/integrations/project-deduction-flags.ts:16` (`recordProjectRevert`).
- **Proof:** Server test.

#### INV-082 Reverts in restore mode and re-deduct cycles (off in production)
- **What:** With `PROJECT_DEDUCTION_REVERT_MODE=restore`, a revert restores exactly the deducted quantity to the same item once (tracked by restore event IDs); a missing item opens a `restore_target_missing` flag. Cycle N > 1 is allowed only after cycle N-1 was applied and restored, and prefers the previous item.
- **Why:** replit.md "Restore-mode reverts", "Re-deduct in restore mode".
- **Where:** `server/integrations/project-deduction-restores.ts`, `project-deduction-mode.ts`, `project-deductions.ts:57-66`.
- **Proof:** Server test (`project-deduction-restores.test.ts`).

#### INV-083 Deduction review tools
- **What:** List the ledger (filters, paging, current `revertMode`); link a Projects line to an item (then retry once); retry the latest pending deduction with its original quantity; list flags (open/resolved/all); resolve a flag (idempotent, audited, never changes stock). Viewers read only.
- **Why:** replit.md "Resolution API", "Flag review".
- **Where:** `server/integrations/project-deduction-routes.ts:123-171`.
- **Proof:** Server role test.

#### INV-084 Reserved notes for Projects
- **What:** `GET /api/integrations/projects/reserved-notes?itemIds=` (API key, 1–200 IDs) returns plain-text notes per Projects line: "Reserved for X. Not available", "Origin unknown", "Location unconfirmed", "Open flag: …", or "Available". Read only.
- **Why:** replit.md "Reservation notes".
- **Where:** `server/integrations/project-reserved-notes.ts`, route at `project-deduction-routes.ts:44`.
- **Proof:** Server test.

#### INV-085 Reserved stock and origin tracking
- **What:** Moving an item from a normal folder into Projects records its origin folder (forward only; clients cannot set it). Reserved items show available 0 / reserved N, the project name, a link, and "Location unconfirmed" when the origin is unknown. Location and folder pages list reserved items that came from them, with available/reserved totals per folder.
- **Why:** Code comment `server/storage.ts:447`; Notion Gavin standing rules (reserve exact usable stock).
- **Where:** `shared/reserved-items.ts`, `server/reserved-inventory.ts`, `server/storage.ts:446-468`, `server/routes.ts:1738-1744`, `location.tsx:953-969`, `:2222-2240`.
- **Proof:** Server test (`npm run test:reserved`).

### MCP (bot access)

#### INV-086 MCP endpoint with 80 tools
- **What:** `POST /mcp` (Streamable HTTP, stateless). Each tool calls the app's own REST route over loopback with the caller's bearer, so validation, audit and alerts are the same as the UI. Full list in the MCP table below.
- **Why:** docs/mcp.md; Notion "Replit Apps: Rowan SOP" §7 — https://app.notion.com/p/3feef63881a6812c8cc2db5f45825b93.
- **Where:** `server/mcp/server.ts:128`, `server/mcp/tools.ts`, `server/mcp/bridge.ts`.
- **Proof:** Server test: `tools/list` per role matches the expected names.

#### INV-087 MCP role filtering and live re-check
- **What:** Admin sees all 80 tools; technicians 61 (no admin tools); viewers only read tools (plus transcribe/normalize/parse). Role, expiry, revocation and disabled status are re-checked on every tool call.
- **Why:** docs/mcp.md "Access and safety"; code comment `server.ts:144`.
- **Where:** `server/mcp/tools.ts:163` (`canUseTool`), `server/routes.ts:204-221`.
- **Proof:** Server role test.

#### INV-088 Manual MCP tokens (Settings → MCP Access)
- **What:** Signed-in users create named tokens (`pti_mcp_…`, shown once, 90 days in UI, 1–365 via API), list and revoke them. Stored as SHA-256. Admins also see and revoke all OAuth connections. Creation/revocation audited. Requires a browser session and same origin.
- **Why:** docs/mcp.md "Connect with a manual bearer token"; Notion Rowan SOP §7 (Path A).
- **Where:** `server/mcp/server.ts:53-127`, `server/mcp/auth.ts`, `client/src/components/inventory/mcp-access-card.tsx`.
- **Proof:** Server test.

#### INV-089 MCP OAuth 2.1 sign-in
- **What:** Discovery (`/.well-known/…`), dynamic client registration, authorization code + mandatory S256 PKCE, signed 30-minute consent form with Allow/Deny, 10-minute single-use codes, 30-day access tokens, rotating refresh tokens (1-year grant; reuse revokes the connection). Exact redirect URIs (HTTPS, localhost, `cursor://`).
- **Why:** docs/mcp.md "Connect with OAuth (Cursor)".
- **Where:** `server/mcp/oauth.ts`, `oauth-consent.ts`, `oauth-consent-token.ts`, `oauth-callback.ts`, `oauth-config.ts`, `origin.ts`.
- **Proof:** Existing suites `npm run test:mcp:oauth`, `test:mcp:oauth:resilience`.

#### INV-090 MCP safety limits
- **What:** 180 requests/min per IP; cross-origin browser calls refused; secrets redacted from tool output; files ≤ 3 MB base64; `skipAuditLog`/`deferAlerts` stripped so bots always log and alert; fixed destinations only.
- **Why:** docs/mcp.md "Access and safety"; code comments in `bridge.ts`, `tools.ts:56-57`.
- **Where:** `server/mcp/server.ts:17-36`, `server/mcp/bridge.ts`, `server/routes.ts:212-215`.
- **Proof:** Server test.

### Platform

#### INV-091 Health check
- **What:** `GET /api/health` answers immediately without DB or session.
- **Why:** Code comment `server/routes.ts:303` (registered before sessions to avoid delays).
- **Where:** `server/routes.ts:305`.
- **Proof:** Server test.

#### INV-092 Safe request logging
- **What:** Logs method, path, status and time for API/OAuth/MCP calls, never bodies or query strings.
- **Why:** Code comment `server/index.ts:47-48`.
- **Where:** `server/index.ts:38-55`.
- **Proof:** Server test of log output.

#### INV-093 Postgres pool error handling
- **What:** Idle-connection errors are logged and the connection discarded instead of crashing.
- **Why:** Code comment `server/db.ts:15-17`.
- **Where:** `server/db.ts`.
- **Proof:** Not directly testable; keep in the new DB layer.

## MCP tools

All 80 tools from `server/mcp/tools.ts` (identical on Replit and GitHub). "Admin" = admin role only. Read = available to viewers.
Cut list A1/A2/A3 (Ben, Dec 14 2026) removed 16 of them (marked below): 64 remain in `server/inventory/mcp/tools.ts`, and
ProTech OS offers 61 as `inventory_*` (the four user tools are dropped; `check_availability` was added).

| Tool name | Read/write | What it does | Where |
| --- | --- | --- | --- |
| `get_current_user` | read | Account and role of this connection | `GET /api/auth/me` |
| `list_locations` | read | All locations incl. Projects | `GET /api/locations` |
| `get_location` | read | Location by ID or slug | `GET /api/locations/:id` |
| `get_location_page` | read | Folders, items, groups, sections, breadcrumbs | `GET /api/locations/:locationId/page-data` |
| `create_location` | write (admin) | Create location | `POST /api/locations` |
| `update_location` | write (admin) | Rename / icon / color / order | `PATCH /api/locations/:id` |
| `delete_location` | write (admin, destructive) | Delete empty location | `DELETE /api/locations/:id` |
| `list_folders` | read | Folders in a location or parent | `GET /api/folders` |
| `list_all_folders` | read | All folders | `GET /api/folders/all` |
| `get_folder` | read | One folder | `GET /api/folders/:id` |
| `get_folder_breadcrumbs` | read | Location/folder path | `GET /api/folders/:id/breadcrumbs` |
| `create_folder` | write | Create folder/subfolder | `POST /api/folders` |
| `update_folder` | write | Rename / icon / color | `PATCH /api/folders/:id` |
| `delete_folder` | write (destructive) | Delete empty folder | `DELETE /api/folders/:id` |
| `reorder_folders` | write | Set folder order | `POST /api/folders/reorder` |
| `list_groups` | read | Groups in a folder | `GET /api/folder-groups` |
| `get_group` | read | One group | `GET /api/folder-groups/:id` |
| `create_group` | write | Create group | `POST /api/folder-groups` |
| `update_group` | write | Rename / reorder group | `PATCH /api/folder-groups/:id` |
| `delete_group` | write (destructive) | Delete group | `DELETE /api/folder-groups/:id` |
| `reorder_groups` | write | Set group order | `POST /api/folder-groups/reorder` |
| `list_sections` | read | Sections in a folder | `GET /api/folder-sections` |
| `get_section` | read | One section | `GET /api/folder-sections/:id` |
| `create_section` | write | Create section | `POST /api/folder-sections` |
| `update_section` | write | Update section | `PATCH /api/folder-sections/:id` |
| `delete_section` | write (destructive) | Delete section | `DELETE /api/folder-sections/:id` |
| `reorder_folder_contents` | write | Order mixed sections/groups/items | `POST /api/folders/:folderId/reorder-contents` |
| `list_items` | read | Items in a folder | `GET /api/items` |
| `search_items` | read | Ranked search incl. reserved items | `GET /api/items/search` |
| `get_item` | read | One item with reservation fields | `GET /api/items/:id` |
| `read_item_image` | read | Item photo as MCP image (≤ 3 MB) | `GET /api/items/:id` + `/uploads/…` |
| `find_item_by_barcode` | read | Item + folder + location by barcode | `GET /api/items/barcode/:barcode` |
| `list_items_by_order` | read | Items in manual order | `GET /api/items/by-sort-order` |
| `filter_items_by_tags` | read | Folder items by tags | `GET /api/items/filter-by-tags` |
| `list_low_stock` | read | Low-stock items | `GET /api/items/low-stock` |
| `create_item` | write | Create item | `POST /api/items` |
| `update_item` | write | Update item (always audited/alerted) | `PATCH /api/items/:id` |
| `duplicate_item` | write | Copy item to a folder without Projects identity | `GET` then `POST /api/items` |
| `delete_item` | write (destructive) | Delete item | `DELETE /api/items/:id` |
| `batch_update_items` | write | Set qty / delta / status / folder for many | `POST /api/items/batch` |
| `batch_delete_items` | write (destructive) | Delete many items | `DELETE /api/items/batch` |
| `move_items` | write | Move items, optional split quantity | `POST /api/items/move` |
| `reorder_items` | write | Set item order | `POST /api/items/reorder` |
| `export_inventory_csv` | read | Inventory CSV text | `GET /api/items/export` |
| `import_inventory_csv` | write | Import CSV into a folder | `POST /api/folders/:folderId/import-csv` |
| `upload_item_image` | write | Attach base64 image | `POST /api/items/:id/image` |
| `delete_item_image` | write (destructive) | Remove image | `DELETE /api/items/:id/image` |
| `get_inventory_stats` | read | Totals, recents, low stock | `GET /api/stats` |
| `get_public_settings` | read | Icon color | `GET /api/settings/public` |
| `get_settings` | read (admin) | Settings, secrets redacted | `GET /api/settings` |
| `update_settings` | write (admin) | Slack/SMS/lock/domain settings (only the icon color is still read, Dec 14 2026) | `PATCH /api/settings` |
| `list_users` | read (admin) | Users and roles | `GET /api/users` |
| `create_user` | write (admin) | Create user | `POST /api/users` |
| `update_user` | write (admin) | Role / disabled | `PATCH /api/users/:id` |
| `delete_user` | write (admin, destructive) | Delete user | `DELETE /api/users/:id` |
| `list_audit_logs` | read | Audit history with filters | `GET /api/audit-logs` |
| `export_audit_logs_csv` | read | Audit CSV | `GET /api/audit-logs/export` |
| `flush_alerts` | write | Send queued alerts (re-validated). **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/alerts/flush` |
| `list_sms_approved_numbers` | read (admin) | SMS allowlist. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `GET /api/sms/approved-numbers` |
| `add_sms_approved_number` | write (admin) | Add allowed sender. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/sms/approved-numbers` |
| `delete_sms_approved_number` | write (admin, destructive) | Remove allowed sender. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `DELETE /api/sms/approved-numbers/:id` |
| `list_sms_logs` | read (admin) | SMS history. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `GET /api/sms/logs` |
| `run_sms_command` | write (admin) | Run text through SMS pipeline (can change stock). **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/sms/test` |
| `list_voice_aliases` | read (admin) | Catalog aliases. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `GET /api/voice-aliases` |
| `create_voice_alias` | write (admin) | Add alias. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice-aliases` |
| `delete_voice_alias` | write (admin, destructive) | Remove alias. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `DELETE /api/voice-aliases/:id` |
| `import_voice_aliases_csv` | write (admin, destructive) | Import/replace aliases. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice-aliases/upload-csv` |
| `transcribe_audio` | read (POST) | Whisper transcription, no changes. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice/transcribe` |
| `normalize_transcript` | read (POST) | Normalize transcript. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice/normalize` |
| `parse_voice_command` | read (POST) | GPT parse + candidates, no changes. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice/parse` |
| `confirm_voice_command` | write | Apply parsed command. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice/confirm` |
| `create_item_from_voice` | write | Create item from voice. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice/create` |
| `delete_item_from_voice` | write (destructive) | Delete item from voice. **Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9)** | `POST /api/voice/delete` |
| `sync_project_item` | write (admin, destructive) | Legacy Projects webhook with server key | `POST /api/integrations/projects/webhook` |
| `list_project_deductions` | read | Deduction ledger + revertMode | `GET /api/integrations/projects/deductions` |
| `link_project_item` | write (destructive) | Link line → item, retry once | `POST /api/integrations/projects/links` |
| `retry_project_deduction` | write (destructive) | Retry latest pending deduction | `POST /api/integrations/projects/deductions/:projectItemId/retry` |
| `list_project_deduction_flags` | read | Revert / conflict flags | `GET /api/integrations/projects/deduction-flags` |
| `resolve_project_deduction_flag` | write | Resolve a flag (no stock change) | `POST /api/integrations/projects/deduction-flags/:flagId/resolve` |
| `send_test_reserved_conflict_alert` | write (open world) | One test alert to Gavin, 60 s cooldown | `server/mcp/test-reserved-conflict-alert.ts` |

## Open questions for Ben

1. **Tool count.** The code has 80 MCP tools (61 for a technician token). Notion (Rowan SOP §7) expects "tools=74" and says "No OAuth", but OAuth sign-in exists and docs/mcp.md documents it. Which bots use which path today, so GrokBot's routine keeps working after the move?
2. **Password reset is not usable.** The reset token is only written to the server log; no email is sent and the client has no reset page. Keep this flow, drop it (ProTech OS login replaces it), or build email reset?
3. **Search and Projects stock.** Notion (S134, Gavin rules) says plain search skips the Projects location. The current code returns reserved Projects items in `search_items` and the search page. Which is intended? Bot instructions may need updating.
4. **Item photos in production.** Photos are saved to the app's local disk (`uploads/`). The Replit workspace has 1 photo. On Autoscale the published app's disk is not permanent, so production photo URLs may point to missing files. How should we export photos (plan §8 open point)?
5. **SMS rules vs docs.** replit.md says SMS only auto-applies at ≥ 0.9 confidence and never creates items. The code applies a single match at ≥ 0.6 and creates new items for "add/set … to <location>" when nothing matches. Which behavior should ProTech OS keep?
6. **D-Tools alias import.** replit.md says Part Number and Short Description also become aliases; the code only maps Model → "Brand Model". Keep code behavior?
7. **Legacy `api_keys` table and `conversations`/`messages` tables.** docs/mcp.md says the legacy `api_keys` table must be preserved; the chat tables are unused. Migrate them or leave them behind?
8. **Low-stock threshold for devices.** The Low Stock page and stats only count device/equipment at quantity 0, but Slack alerts fire at the item's low-stock threshold. Should the page also use the threshold?
9. **Restore mode.** Production runs `flag` mode. Is restore mode (INV-082) wanted in ProTech OS, or can it be built but left off?

## ProTech OS status

**Where it lives.** Server: `server/inventory/` (the app's own route, storage and integration files, run on Express 4 in a sub-app mounted at `/api/inventory` by `server/inventory/index.ts`). Tables: `shared/schema/inventory.ts`, schema `inventory` (migration `0009_inventory`). Screens: `client/src/pages/inventory-app/` at `/inventory`, on the ProTech OS design system since the D-45 redesign (Dec 14 2026; before and after phone screens in `docs/design-system/screens/inventory-{before,after}-*.png`).

**Changed to fit ProTech OS.**

| Replit app | ProTech OS |
| --- | --- |
| Email/password sign-in, sign-up, forgot password, user management (INV-001 to INV-007) | ProTech OS sign-in and Admin → Users. Inventory level: manage = the app's admin, edit = technician, view = viewer (looks only). Open question 2 is answered by this: the unusable reset flow is gone. |
| Own MCP server, tokens and OAuth | The one ProTech OS MCP endpoint; tools are `inventory_<name>`; the four user tools are removed. Tools call the app's routes as the bot token's owner. |
| Slack webhook alerts (low stock, low wire, order placed) | ProTech OS notifications to everyone with Inventory **manage** (D-16). The Slack URL setting is ignored. |
| ClickSend SMS replies | Removed with the SMS bridge (cut list A2, Dec 14 2026). The Projects webhook (`PROJECTS_API_KEY`) sits behind ProTech OS sign-in, so outside services can't reach it yet. |
| Gavin alert webhook and 60-second outbox timer | Alerts wait in `alert_outbox` until `OUTBOUND_ENABLED=true` (only a local test receiver is ever posted to before that). The app had sent whenever the webhook URL was set. |
| Item photos on local disk (`uploads/`) | ProTech OS private storage under `inventory/uploads/`; photo URLs keep the `/uploads/<file>` form. Old photos need exporting (open question 4). |
| ffmpeg audio conversion, OpenAI client | Removed with voice search and the SMS bridge (cut list A1/A2, Dec 14 2026). Inventory no longer calls OpenAI. |
| Edit lock with countdown, deferred audit entries and alerts (INV-008 to INV-011) | Removed (cut list A3, Dec 14 2026): editing follows the ProTech OS Inventory level; each change is audited and alerted at once; select mode (pick rows, organize folders) has its own button. |
| Light/dark toggle | Removed (D-41): the ProTech OS shell's theme applies. |
| Brand and account corner (D-41) | The sidebar and phone header read "Inventory" (renamed from "Inventory Pro", D-41) with no logo tile or "Inventory Manager" subtitle. The profile block (name, role, theme, sign out) and the phone account menu were removed; the shell shows who is signed in and signs out. |

**Open questions, as built.** 1: all 80 tools kept except the four user-admin ones (76 tools); bots need new names and a ProTech OS token. Since Dec 14 2026 (cut list A1/A2/A3) the 16 voice, alias, SMS and flush tools are gone too: 61 `inventory_*` tools with `check_availability`. Open questions 5 and 6 (SMS rules, D-Tools alias import) no longer apply. 3, 5, 6, 8: code behaviour kept. 7: `api_keys` and chat tables not carried over. 9: `flag` mode by default, `restore` available through `PROJECT_DEDUCTION_REVERT_MODE`.

**Projects → Inventory.** The Projects module's outbox delivers stock events to this module's own receiver over a private 127.0.0.1 server with a per-process key (`server/inventory/projects-link.ts`, job `projects-inventory-sync` every minute), and reads reserved-stock notes the same way. Nothing calls the Replit apps. `PROJECTS_API_KEY` still works for the Replit Projects app if it is set. Locking fix: Drizzle writes `FOR UPDATE OF "inventory"."items"`, which Postgres refuses, so `integrations/project-deductions.ts` locks by the bare table name.

**Tests.** Module tests: `tests/server/inventory-module.test.ts` (roles, items, alerts, tools, a Projects item moving to the van taking stock out once, Gavin alerts held while outbound is off). The app's four integration scripts, ported: `tests/server/inventory/` (25 tests: deductions, restores, Projects link, reserved items). Browser: `tests/e2e/inventory.spec.ts`. Screenshot: `docs/parity/inventory-location-desktop.png`.

**Phase 6 (data move).** Copier `server/datamove/copiers/inventory.ts` (`SRC_INVENTORY_DATABASE_URL`; tests `tests/server/datamove/projects-inventory.test.ts`). Copied with their ids and columns: locations, folders, groups, sections, items (photo URLs as stored; the photos come from the export bundle, open question 4), audit log, the Projects deduction ledger, explicit Projects links, review flags, the Gavin alert outbox (unsent alerts stay held until `OUTBOUND_ENABLED=true`), SMS approved numbers and log, voice aliases, and the settings row (production's replaces the one ProTech OS start-up creates; the ClickSend username, API key and number are copied as stored, in plain text as the app kept them). Since Dec 14 2026 (cut list A1/A2) nothing reads the SMS tables, the voice aliases or the ClickSend columns; they are copied so nothing is lost until Ben approves dropping them. **The ClickSend key should still be rotated** in ClickSend (audit A-SMS-03: the same key was exposed in Auto SMS settings responses and logs). Projects item ids are kept on both sides, so reserved copies, the ledger, links and flags still point at the copied Projects items (checked in the test, which then runs `projects-inventory-sync` on the copied data). `audit_logs.user_id` gets the ProTech OS user with the same email, or empty if none (listed). Not copied: users, sessions, MCP tokens and OAuth tables, the chat tables and `api_keys` (open question 7), and the Slack webhook URL (ignored by ProTech OS, D-16). If Inventory started in ProTech OS before the copy, its seeded default locations and folders stay beside production's (shown as extra rows).

### Feature → test map

Server tests: `tests/server/inventory-features.test.ts` ("features", every outside host refused), `tests/server/inventory-module.test.ts` ("module"), the ported app scripts in `tests/server/inventory/` ("deductions", "restores", "link", "reserved"), and the ProTech OS sign-in and MCP tests `tests/server/auth.test.ts` ("auth") and `tests/server/platform.test.ts` ("platform"). Browser tests: `tests/e2e/inventory.spec.ts` ("browser", desktop, plus "phone (D-45)" for the phone layout). The map found three bugs. Two came from the move into ProTech OS and are fixed: INV-033 (the `inventory_read_item_image` tool) and INV-006/088 (Settings offered the removed user and MCP-token controls; it now points to ProTech OS Admin). One was also in the Replit app and is fixed after Ben's go-ahead: INV-067 (SMS sender matching now compares whole numbers; the SMS bridge was later removed). Uncovered: INV-092, INV-093 (reasons in the table). Removed IDs (cut list A1/A2/A3/A9) are proven gone by features: "Removed features" (their routes answer 404) and the browser tests for INV-008 and INV-006/088.

| Feature | Test |
| --- | --- |
| INV-001 Email and password sign-in (changed: ProTech OS sign-in) | auth: signs in with the right password and sets an httpOnly session cookie; blocks inactive users; features: ProTech OS sign-in replaces the app’s (401 signed out, app routes gone, no password hash, deactivated person refused) |
| INV-002 Self sign-up (changed: none in ProTech OS, D-07) | auth: has no public sign-up route; features: ProTech OS sign-in replaces the app’s (`/auth/signup` 404) |
| INV-003 Password rules (changed: ProTech OS rules) | auth: rejects a short password |
| INV-004 Forgot / reset password (changed: admin invite link; open question 2) | auth: an admin invites a user, who sets a password through the link; features: ProTech OS sign-in replaces the app’s (forgot/reset 404) |
| INV-005 Three roles (changed: from the Inventory level) | module: follows the ProTech OS role levels; features: role levels per route (technician and viewer, voice normalize/parse for viewers) |
| INV-006 Admin user management (changed: ProTech OS Admin → Users) — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | module: follows the ProTech OS role levels (read-only user list, create 404); features: the app’s user-admin routes are gone; browser: Settings offers no user controls |
| INV-007 Long-lived session (changed: ProTech OS session) | auth: signs in … httpOnly session cookie; logs out and the old cookie stops working |
| INV-008 Lock / unlock with countdown — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the flush routes are gone (404), each change is audited and alerted at once, old lock flags ignored; browser: INV-008 (changed: no edit lock) |
| INV-009 Lock timeout setting — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the flush routes are gone (404), each change is audited and alerted at once, old lock flags ignored; browser: INV-008 (changed: no edit lock) |
| INV-010 Deferred audit entries — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the flush routes are gone (404), each change is audited and alerted at once, old lock flags ignored; browser: INV-008 (changed: no edit lock) |
| INV-011 Deferred alerts — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the flush routes are gone (404), each change is audited and alerted at once, old lock flags ignored; browser: INV-008 (changed: no edit lock) |
| INV-012 Default locations and folders | features: an empty database gets Van Stock (10), Packout (3), Warehouse (3) |
| INV-013 Location CRUD | features: admins create, rename, recolor, reorder, delete; non-empty refused; audited; module: technicians refused |
| INV-014 Readable slugs | features: slugs unique, follow renames, back-filled at start-up, slug or UUID resolves |
| INV-015 Nested folders | features: nested folders create/rename/recolor/reorder/delete, refusals, audited with path; browser: INV-015/020/030 select mode renames (tap the name), recolours (tap the icon), reorders (up) and deletes (after a confirm) a folder |
| INV-016 Breadcrumbs and path | features: breadcrumbs run Location › Folder › Subfolder; audit path text |
| INV-017 One-call page data | features: page-data returns everything in one call; reserved: search, availability and the reserved sections of location pages |
| INV-018 Item groups | features: groups (same-name create, group from item, missing groups added, rename/reorder/delete); duplicate groups merged at start-up; groups render as their own titled lists on the folder page (D-45 redesign; the select-mode group controls are not browser-tested) |
| INV-019 Sections | features: sections create, read, rename, delete |
| INV-020 Manual ordering | features: manual order saved for items and mixed section/group/item lists; browser: INV-015/020/030 Up in the action bar moves a picked item and saves the order (drag and drop was replaced by Up/Down, D-45 redesign) |
| INV-021 A–Z vs manual sort | browser: INV-021/041 A–Z or manual order, remembered after reload|
| INV-022 Categories and fields | features: each category keeps its own fields |
| INV-023 Sundry tracking modes | features: each category keeps its own fields (status by default, quantity with threshold) |
| INV-024 Add item | features: adding an item uses or creates its group, ignores a client origin, audited; browser: INV-024 add from a folder page; browser: phone (D-45) the + button opens the form |
| INV-025 Edit item | features: editing writes only the changed fields to the audit log |
| INV-026 Quick quantity steppers | browser: INV-010/026 steppers, tap-to-type, never below 0, one save after the pause, each save audited; the steppers moved to the item page (D-45 redesign); browser: phone (D-45) steppers are 44px or larger |
| INV-027 Tap to cycle sundry status | browser: INV-027 status badge cycles; on the item page since the D-45 redesign |
| INV-028 Duplicate item | features: duplicate (inventory_duplicate_item) without Projects identity, origin or group id; browser: INV-028/029/033/051 Duplicate on the item page opens the copy; both show under Stock by location |
| INV-029 Delete item(s) | features: delete one or many, audited with the whole item; browser: INV-028/029/033/051 Delete on the item page after a confirm |
| INV-030 Multi-select | browser: INV-030/031 in select mode rows are picked (not opened), the bottom action bar enables Move/Edit/Delete and shows the count; INV-015/020/030 folder organizing; browser: phone (D-45) Select docks the action bar above the tab bar |
| INV-031 Batch edit | features: batch edit set/delta floored at 0/status/folder; browser: INV-030/031 batch edit sets the quantity |
| INV-032 Move items (with split) | features: moving splits 3 of 10, whole moves, group-only moves; reserved: manual project-to-project moves and splits |
| INV-033 Item photos (changed: ProTech OS storage) | features: item photos upload, private serving, replace, remove, audited, other types refused; features: inventory_read_item_image returns the photo (was a bug, fixed); browser: INV-028/029/033/051 Choose photo uploads and shows it, Remove takes it off |
| INV-034 Tags and tag filter | features: tags filter by one or more tags |
| INV-035 “Ordered” flag (changed: notification) | features: marking ordered sends one “Order placed” notification |
| INV-036 Barcode scanner | features: barcode lookup returns item, folder and location; the scanner screen is not tested: `barcode-scanner.tsx` is not mounted on any page |
| INV-037 Smart search | features: search ranks name over barcode, folder and tags; short queries; ties; top 50 |
| INV-038 Search filters, sort, persisted query | features: search filters by category, location, folder, group and folder names; browser: INV-038 category filter and query kept after reload; a result opens the item page |
| INV-039 Reserved stock in search | reserved: search, availability and the reserved sections; MCP reads, the Sanus null-origin fixture and its rendered row |
| INV-040 Overview and stats | features: stats per location, 10 recent, low-stock list, Projects left out |
| INV-041 Search inside a folder | browser: INV-021/041 the search box filters the folder’s items|
| INV-042 Mobile niceties (changed: theme follows ProTech OS) | features: public settings give only the icon color; slide animation, swipe-back and keyboard-aware bar are not tested (visual); browser: phone (D-45) no module floating bar, the shell’s + button instead |
| INV-043 Low-stock rules | features: low-stock rules (sundries, devices/equipment at 0, wire at or under; Projects and dismissed out) |
| INV-044 Low-stock page | browser: INV-044/045 low items with restock suggestion; rows grouped by location and the per-location page (D-45 redesign) |
| INV-045 Dismiss low-stock item | features: low-stock rules … Dismiss removes an item; browser: INV-044/045; Dismiss is on the item page since the D-45 redesign |
| INV-046 Low-stock alert, status (changed: notification, D-16) | features: a sundry turning low or empty notifies every active Inventory manager once |
| INV-047 Low-stock alert, threshold (changed: notification) | features: a device or equipment quantity crossing its threshold notifies |
| INV-048 Low-wire alert (changed: notification) | features: wire crossing its low length notifies |
| INV-049 “Order placed” alert (changed: notification) | features: marking an item ordered sends one “Order placed” notification |
| INV-050 Slack settings (changed: Slack URL ignored) — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: the old Slack settings are still accepted by the API, alerts go to notifications, nothing is posted to Slack; browser: Settings shows no Slack card |
| INV-051 Audit log of every change | features: every kind of change lands in the audit log; deductions: one audit per applied ledger, flag and resolution; restores: one restore audit per restored cycle; browser: INV-028/029/033/051 and INV-010/026 the item page’s History shows each change |
| INV-052 Move audit source and actor | reserved: manual project-to-project moves and splits record who, when, source (api/mcp/ui); forward moves … the webhook audit names its service actor |
| INV-053 Audit log page | features: lists the newest 500, filters, “Deleted User”; browser: INV-053/054 log shows who changed what |
| INV-054 Audit log CSV export | features: audit CSV header and rows; browser: INV-053/054 CSV download |
| INV-055 Inventory CSV export | features: inventory CSV lists every non-reserved item with folder and location |
| INV-056 Inventory CSV import | features: CSV import into a folder (Name column, fallbacks, row errors, audited) |
| INV-057 Record and transcribe (changed: no ffmpeg on Vercel, key optional) — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-058 Browser speech fallback — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-059 Transcript normalizer — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-060 Edit transcript and debug panel — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-061 GPT intent parsing — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-062 Voice item matching — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-063 Confirm voice change — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-064 Voice create item — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-065 Voice delete item — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-066 Product catalog (voice aliases) — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-067 Inbound SMS commands (changed: behind ProTech OS sign-in) — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-068 SMS safety rules — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-069 SMS auto-create — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-070 SMS dedupe and logging — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-071 SMS reply texts (changed: held until OUTBOUND_ENABLED) — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-072 SMS settings, approved numbers, test — Removed (Ben, Dec 14 2026: cut list A1/A2/A3/A9) | features: removed features — the voice, product-catalog and SMS routes answer 404; the tools are gone from MCP |
| INV-073 Legacy Projects status webhook | features: Locker creates/combines, Inventory moves in, Van removes item and empty folder, audited, wrong key refused; reserved: forward moves … legacy webhook |
| INV-074 Reserved-stock guard on the legacy webhook | reserved: an open reserved_conflict hard-locks … the legacy webhook; mount titles … unknown-origin stock is never consumed |
| INV-075 Exactly-once deductions | deductions: scenarios 1-10; untracked quantities, oversell serialization (11-15); module: takes stock out when a Projects item goes to the van |
| INV-076 Deduction matching order | deductions: scenarios 1-10 (matching and reserved-copy priority); revert flags, packout rules, explicit links (16-20) |
| INV-077 Deduction unit and location safety | deductions: untracked quantities … (non_each_unit, van_stock, van_vs_warehouse, status sundry, insufficient); revert flags, packout rules (16-20) |
| INV-078 Project isolation and conflict flags | reserved: another project’s reservation blocks deduction and opens one conflict flag; hard-locks …; mount titles … |
| INV-079 Gavin alerts outbox (changed: held until OUTBOUND_ENABLED) | link: a foreign reserved pull opens one review flag and one untouched outbox row; outbox sender (local 127.0.0.1 receiver only); module: keeps Gavin alerts queued while outbound is off |
| INV-080 Gavin test alert | link: test-alert endpoint …; inventory_send_test_reserved_conflict_alert … one shared cooldown |
| INV-081 Reverts in flag mode | deductions: revert flags … (16-20); one-open-flag lifecycle |
| INV-082 Restore mode and re-deduct cycles | restores: all five tests |
| INV-083 Deduction review tools | deductions: MCP tools: retries, filtered reads and role restrictions; revert flags … (resolve, viewer refused) |
| INV-084 Reserved notes for Projects | link: reserved notes: key and batch checks, plain-text notes, read-only |
| INV-085 Reserved stock and origin tracking | reserved: search, availability and the reserved sections; forward moves record the origin |
| INV-086 MCP endpoint (changed: one ProTech OS endpoint, inventory_*) | module: offers the app’s tools as inventory_*; features: 61 inventory_* tools on /mcp (76 of the 80 before cut list A1/A2/A3), calls go through the app’s routes |
| INV-087 MCP role filtering and live re-check (changed: ProTech OS levels and scopes) | features: role filtering and live re-check (view-level token, admin tools refused, role change, deactivated); deductions: MCP tools … role restrictions |
| INV-088 Manual MCP tokens (changed: ProTech OS bot tokens) | platform: only the token hash is stored …; tokens cannot reach admin routes, and revoked tokens stop working; browser: Settings offers no MCP-token controls (was a bug, fixed) |
| INV-089 MCP OAuth (changed: removed; bots use ProTech OS bot tokens) | platform: lists and calls tools over MCP |
| INV-090 MCP safety limits (changed: ProTech OS MCP) | features: bots cannot skip the audit log or defer alerts; get_settings redacts secrets; module: cross-origin request refused (the 180/min limit and 3 MB file cap are not tested) |
| INV-091 Health check (changed: behind sign-in) | features: health answers at once |
| INV-092 Safe request logging (changed: ProTech OS logging) | uncovered: no test reads the request log output |
| INV-093 Postgres pool error handling | uncovered: not directly testable (the feature list says so); ProTech OS owns the pool |

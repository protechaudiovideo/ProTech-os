# ProTech Sign — feature list

Repo `protechaudiovideo/protech-sign` @ 9559ff1 · Replit app "ProTech Sign" (replId 01243c9d-ed3d-4ea8-b2cf-073acf174f9b) · Template B (SQL-migration schema)
Status: **built in ProTech OS (Phase 3).** See "ProTech OS status" below.

Source compared: every server file, the OpenAPI spec and the main pages on Replit (last updated 2026-12-08 01:43 UTC) match the GitHub snapshot, so this list applies to both. Only `.replit` differs (Replit also sets `ADMIN_EMAIL` to a company mailbox). The SQL migrations are in neither place (see Data and `phase0/diff-sign.md`).

## Summary

ProTech Sign is ProTech's own e-signature app, built to avoid paid signing services ("No paid document-signing API dependencies", `replit.md`). Today contracts are sent through Dropbox Sign/HelloSign by the Blair bot (Notion "Blair - Drive & Contracts", https://app.notion.com/p/3eaef63881a68144a19ddbbf615cce64); this app is the in-house replacement. Staff with a verified @protechaudiovideo.com account upload a PDF or Word file, place fields for each signer, and send. Signers get a private emailed link, need no account, review the PDF, fill their fields, draw or type a signature, tick a consent box and finish. When everyone has signed, the app stamps a final PDF, makes a completion certificate with the hash-chained audit trail, and emails both to every signer.

`docs/PRODUCTION-CHECKLIST.md` says this is a "first implemented build, not a production-certified signing service": the signed-in screens and the full email-to-signature flow were never browser-verified and there are no automated tests. Whether real contracts were signed with it needs checking (Open question 1).

## Screens

| Route | Page file | What it shows |
| --- | --- | --- |
| `/` (signed out) | `artifacts/protech-sign/src/pages/landing.tsx` | Public landing: "Private contract signing", "Agreements for ProTech Audio & Video, signed properly.", note that signers need no account, **Sign in to the workspace**, **Create a staff account**, decorative sample signature card. Signed-in users are redirected to `/dashboard` (`App.tsx:121-128`). |
| `/sign-in`, `/sign-up` | `src/App.tsx:93-119` | Clerk sign-in / sign-up cards in ProTech styling, with "@protechaudiovideo.com only" notes. |
| `/dashboard` | `src/pages/dashboard.tsx` | "The signing desk": 4 stat tiles (Awaiting signature, Completed, Drafts, All documents), 8 recent documents, last 12 activity events, **Download records** (ZIP export) and **New document**. Refreshes every 15 s. |
| `/documents` | `src/pages/documents.tsx` | All documents: search (title, signer name or email), status filter (8 statuses), sort (recently updated, newest, title A–Z, status); rows show title, pages, field count, signer names, status badge, updated date. Refreshes every 20 s. |
| `/documents/new` | `src/pages/document-new.tsx` | Upload: drag-and-drop or pick a .pdf/.docx (≤20 MB), title (prefilled from file name, ≤200 chars), **Upload and prepare** with "Uploading… / Preparing document…" stages. |
| `/documents/:id` (Draft) | `src/components/field-editor.tsx` | Field editor: sticky bar (title, save state, **Save**, **Send**); PDF pages with colored field boxes; side panel with tabs **Recipients / Fields / Options** and a "Before sending" checklist. |
| `/documents/:id` (any other status) | `src/pages/document-detail.tsx:45-317` | Document view: status badge, expiry date, sent/completed dates, **Remind**, **Download** menu (current/signed PDF, original file, certificate), **More** menu (Duplicate as draft, Save as template, Verify integrity, Void, Delete); recipients list with per-signer status, signed time, **Remind** / **New link**; final SHA-256; PDF with field overlay (hidden once completed); audit history; email attempts. Refreshes every 15–20 s. |
| `/templates` | `src/pages/templates.tsx` | Templates grouped by category, each with signer count, field count, date, **Use**, delete; **Template from document** dialog. |
| `/contacts` | `src/pages/contacts.tsx` | Contacts list with initials avatar, name, company, email, role; search; add/edit dialog; remove. |
| `/settings` | `src/pages/settings.tsx` | Readiness (email, storage, API), business & sender, read-only notification email, defaults (reminder days, expiry days), branding (logo URL, color), **Save settings**, **Download records backup**, full email delivery log. |
| `/sign/:token` (public) | `src/pages/sign.tsx` | Signer page: header with business name and "Private signing link"; title, "For <name>", sender's message, PDF with the signer's fields highlighted; fixed bottom bar with progress, **Go to next field**, code box (if required), consent checkbox, **Finish Signing**, **Decline**. Plus notice screens for done / declined / already signed / closed / bad link. |
| (any unknown path) | `src/pages/not-found.tsx` | 404. |
| (signed in, wrong account) | `src/components/app-shell.tsx:29-41` | "This account can't open the workspace" with sign-out. |

Staff layout (`app-shell.tsx:62-101`): fixed left sidebar on desktop (Overview, Documents, Templates, Contacts, Settings; staff name/email; Sign out); on phones a top bar plus a 5-icon bottom tab bar.

## Data

The schema is managed by hand-written SQL files in `artifacts/api-server/migrations/`, applied in dev by `scripts/migrate-development.mjs` and in production by Replit Publish (`replit.md`: "Do not run Drizzle push"). **Those SQL files are not in GitHub (`*.sql` is gitignored; README: "SQL migrations are intentionally not included") and the Replit `migrations/` folder lists as empty.** The Drizzle schema is an empty template. The tables and columns below are inferred from the SQL in the code; types, defaults, keys, cascades and RLS policies must be read from the live database before Phase 6 (Open question 2).

| Table | What it holds | Notes |
| --- | --- | --- |
| `sign_documents` | One agreement: `id` (uuid), `title`, `status` (Draft, Sent, Viewed, Partially Signed, Completed, Declined, Expired, Voided), `original_path`/`original_hash`, `prepared_path`/`prepared_hash`, `final_path`/`final_hash`, `certificate_path`, `page_count`, `sequential`, `message`, `expiration_days`, `expires_at`, `sent_at`, `completed_at`, `last_reminder_at`, `origin` (site URL used in links), `version` (+1 per draft save), `created_at`, `updated_at` | Files are object-storage paths `/objects/agreements/<uuid>.<ext>`; hashes are SHA-256 hex. |
| `sign_recipients` | Signer per document: `id`, `document_id`, `name`, `email` (lower-case), `role` (Client, Employee, Subcontractor, Other), `signing_order` (1–20), `require_code`, `status` (Viewed/Signed; default probably Pending), `viewed_at`, `signed_at`, `token_hash`, `code_hash`, `code_expires`, `code_attempts` | Only the SHA-256 of the link token and of `<recipientId>:<code>` is stored. Template placeholders use `unassigned-<id>@invalid.local`. |
| `sign_fields` | Field placement: `id`, `document_id`, `recipient_id`, `data` (JSON: type, page, x, y, width, height as 0–1 fractions, required, label), `value` | `value` = typed text, `"true"/"false"`, date, name, or for signatures/initials the storage path of the PNG. |
| `sign_audit` | Audit trail: `id`, `sequence` (ordering), `document_id`, `document_title`, `action`, `actor`, `detail`, `ip`, `user_agent` (≤1000 chars), `version`, `created_at`, `previous_hash`, `event_hash` | Hash chain per document. Legal evidence. |
| `sign_templates` | `id`, `name`, `category`, `data` (JSON: file paths/hashes, page count, sequential, message, expiry, recipient roles/order/code flag, field layout), `created_at` | Shares file objects with the source document. |
| `sign_contacts` | `id`, `name`, `email` (unique), `role`, `company` | Upserted by email; every recipient is added on send. |
| `sign_settings` | Single row `id=1`, `data` JSON (businessName, senderName, senderEmail, reminderDays, expirationDays, logoUrl, brandColor) | Defaults in code (`sign-core.ts:40-43`). |
| `sign_uploads` | One-time upload sessions: `object_path`, `owner_id` (Clerk user), `name`, `size`, `content_type`, `consumed`, `created_at` | Must be used within 1 hour by the same user. |
| `sign_email_jobs` | Durable email queue: `id`, `document_id`, `kind` (invitation, verification, completed, voided, declined), `recipient`, `payload` (AES-256-GCM encrypted JSON, cleared after send/cancel), `status` (Queued, Sent, Delivered, Bounced, Complained, Failed, Cancelled), `attempts`, `next_attempt`, `provider_id`, `last_error`, `created_at`, `updated_at` | Key derived from `SESSION_SECRET`. |
| `sign_email_attempts` | `id`, `job_id`, `attempt`, `http_status`, `outcome` (Accepted/Failed) | One row per provider call. |
| `sign_rate_limits` | `key` (SHA-256 of IP + bucket), `hits`, `resets_at` | Rows older than a day are deleted by the reminder worker. |

Files in Replit private object storage (`PRIVATE_OBJECT_DIR`): `uploads/<uuid>` (raw browser uploads, never deleted), `agreements/<uuid>.pdf|docx|png` (originals, prepared PDFs, final PDFs, certificates, signature images).

## Integrations and Replit-only pieces

| Service | Used for | Env var names | What replaces it in ProTech OS (plan §5) |
| --- | --- | --- | --- |
| Clerk (Replit-managed auth) | Staff sign-up/sign-in, verified-email check, domain allowlist, Frontend API proxy at `/api/__clerk` in production | `CLERK_PUBLISHABLE_KEY`, Clerk secret key read by `@clerk/express` (`CLERK_SECRET_KEY`), `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_CLERK_PROXY_URL` | ProTech OS login + roles (Sign module permission). |
| Resend via Replit Connectors (`connectors.proxy("resend", …)`) | Sending all emails, polling delivery status | Replit connector identity (no key in app); sender address from Settings | Resend with ProTech's own API key (`RESEND_API_KEY`); no real sends until Ben switches on (plan §1). |
| Replit Object Storage (GCS via sidecar `127.0.0.1:1106`) | Private files, presigned upload URLs | `PRIVATE_OBJECT_DIR`, `PUBLIC_OBJECT_SEARCH_PATHS` | Vercel Blob (private). Every existing object must be copied and its SHA-256 re-checked (hashes are evidence). |
| LibreOffice (nix `libreoffice-fresh`) | DOCX → PDF conversion | — | Replaced (Ben, Dec 9): headless Chromium inside the ProTech OS function draws the Word file and prints a PDF; free, no extra server (`server/sign/docx.ts`). |
| pdf-lib + @pdf-lib/fontkit + DejaVu Sans (`artifacts/api-server/assets/DejaVuSans.ttf`) | Prepared PDF, final PDF, certificate | — | Same libraries in the module. |
| pdf.js (`pdfjs-dist`), `signature_pad` | Rendering PDFs in the browser, drawing signatures | — | Same libraries. |
| Google Fonts | UI fonts (Geist, Instrument Serif, Inter) and **Homemade Apple**, the script font baked into typed signatures | — | Keep Homemade Apple (it changes how typed signatures look). |
| Postgres | All tables above | `DATABASE_URL` | Neon, module schema; copied via `SRC_SIGN_DATABASE_URL`. |
| In-process timers | Email queue every 15 s, reminders/expiry every 60 s | — | Vercel Schedules (plan §5). |
| Secrets/config | Payload encryption key; copy-to address | `SESSION_SECRET`, `ADMIN_EMAIL` | Same roles in ProTech OS settings (Phase 6 must keep the old key until queued jobs drain). |

## Features

### Staff access

#### SGN-001 Company-only self sign-up
- **What:** Anyone with an @protechaudiovideo.com email can create a staff account and verify it; no approval step. Other addresses cannot sign up.
- **Why:** Ben asked (Dec 2026) to drop the single-administrator gate and allow company-domain accounts only (`.agents/memory/staff-access.md`; `docs/PRODUCTION-CHECKLIST.md` "Staff access").
- **Where:** `artifacts/api-server/src/middlewares/security.ts:44-61` (`ensureCompanySignupRestriction`, run at startup from `src/index.ts:27`): sets the Clerk allowlist to `*@protechaudiovideo.com`, deletes any other non-company entries, turns allowlist mode on. UI text `App.tsx:101,115`.
- **Proof:** In ProTech OS this becomes role-based login; role test: a user without the Sign permission is refused.

#### SGN-002 Server check on every staff API call
- **What:** Every staff API request needs a signed-in user whose **verified primary** email is exactly on protechaudiovideo.com (look-alike domains and extra `@` rejected). 401 "Please sign in." / 403 "Only verified @protechaudiovideo.com accounts can use this workspace."
- **Why:** "Enforce on both the identity-provider allowlist ... and server middleware" (`.agents/memory/staff-access.md`).
- **Where:** `security.ts:7-24` (`companyMemberOnly`, `isCompanyEmail`), mounted after the signing routes in `routes/index.ts:13`.
- **Proof:** Server test: unauthenticated → 401; non-permitted role → 403 on every staff route.

#### SGN-003 Shared workspace
- **What:** All staff see and manage all documents, templates, contacts and settings. No per-user ownership (except upload sessions, SGN-008).
- **Why:** `replit.md` "staff share one workspace"; "No organizations, subscriptions, or SaaS user management".
- **Where:** No owner filters in `routes/documents.ts`, `routes/resources.ts`.
- **Proof:** Server test: user B sees user A's document.

#### SGN-004 Staff gate in the UI
- **What:** Staff pages wait for `GET /api/me`; 401 sends to `/sign-in`, 403 shows the "This account can't open the workspace" page with sign-out; signed-out users go to `/`. Sidebar shows the staff name (first + last, else email). Signing out returns to `/`. The data cache is cleared when the signed-in user changes.
- **Where:** `app-shell.tsx:43-60,103-110`, `App.tsx:130-147`, `routes/documents.ts:10` (`GET /me`).
- **Proof:** Browser test for each case.

### Uploading and preparing a document

#### SGN-005 Upload a PDF or Word file
- **What:** Pick or drop a `.pdf` or `.docx` (browser rejects other types and >20 MB). The browser asks for a one-time upload URL, PUTs the file straight to private storage, then asks the server to create the document with the title.
- **Where:** `pages/document-new.tsx:31-60`; `POST /api/storage/uploads/request-url` (`routes/documents.ts:16-23`; name must end .pdf/.docx, size 1–20 971 520 bytes per OpenAPI); presigned PUT URL valid 15 min (`objectStorage.ts` `getObjectEntityUploadURL`).
- **Proof:** Browser test: upload PDF and DOCX; server test rejects `.exe`, oversize.

#### SGN-006 Create document from the upload (checks and storage)
- **What:** `POST /api/documents` accepts the upload only if: the upload session exists, belongs to the same staff user, is unused and under 1 hour old; the stored size equals the declared size; file ≤20 MB. It keeps the **original** file untouched, makes a separate **prepared PDF**, stores both as new objects with SHA-256 hashes, records page count and the default expiry days from Settings, marks the upload used, audits "Document uploaded", and opens the field editor.
- **Why:** "Preserve original files, normalize a separate prepared PDF before placing fields, and never overwrite finalized PDFs" (`replit.md`).
- **Where:** `routes/documents.ts:28-45`; `lib/sign-files.ts:13-20` (`storeFile`, write-once via `ifGenerationMatch:0`), `21-27` (`fileBytes`).
- **Proof:** Server test: reused/expired/foreign upload → 400; size mismatch → 400; stored hashes match bytes.

#### SGN-007 DOCX safety checks and conversion
- **What:** Before converting, the DOCX zip is inspected: must contain `word/document.xml`; rejected if total uncompressed size >100 MB, >5000 entries, any macro (`vbaProject`), embedded object (`embeddings/`), external links folder, a `.rels` file >1 MB, or any relationship with `TargetMode="External"`. Then LibreOffice converts it headless in a temp folder (45 s timeout). Errors: "This DOCX links to external content. Export it as PDF before uploading.", "Word conversion failed. Export this document as a PDF and upload it instead." (422).
- **Why:** Checklist: "DOCX with external relationships or embedded executable content is rejected".
- **Where:** `lib/sign-files.ts:28-60` (`checkDocx`), `61-72` (`prepareFile`).
- **Proof:** Server test with crafted DOCX files for each rule.

#### SGN-008 PDF checks and flattening
- **What:** A PDF must have `%PDF-` in its first 1 KB; must load (password-protected/damaged rejected with a clear message); must have 1–100 pages; each page ≤14 400 pt per side. The prepared PDF copies **only the visual page content** (no forms, scripts, attachments, actions) and bakes crop box and rotation in, so the browser and final PDF use the same coordinates.
- **Why:** Code comment `sign-files.ts:77-78`.
- **Where:** `lib/sign-files.ts:72-92`.
- **Proof:** Server test: rotated/cropped sample → prepared page size and orientation; 101-page PDF rejected. Same-data comparison of prepared bytes for a fixed input.

### Preparing fields and recipients (draft editor)

#### SGN-009 Recipients
- **What:** Add up to 20 recipients (blank or picked from Contacts), each with full name (≤150), email, role (Client, Employee, Subcontractor, Other), and a **Require email code** switch. Remove a recipient (also removes their fields). Each recipient gets a color (6-color cycle) used on their fields.
- **Where:** `components/field-editor.tsx:67-76,215-253`; `lib/helpers.ts:38-46`.
- **Proof:** Browser test.

#### SGN-010 Signing order (parallel, sequential, sequential groups)
- **What:** **Sign in order** switch. Off: all recipients get order 1 and are emailed at once. On: each recipient gets an order number 1–20; the lowest order group is emailed first; recipients with the same number sign in parallel; the next group is emailed only after everyone before them has signed.
- **Why:** UI: "Next signer is emailed after the previous finishes." Checklist test 5 names "sequential groups".
- **Where:** `field-editor.tsx:133` (order forced to 1 when off), `216-238`; server `routes/documents.ts:130-133` (first group on send), `lib/sign-core.ts:75-81` (`assertActive` blocks later signers with 409 "Waiting for an earlier recipient to sign."), `routes/signing.ts:88-90` (next group invited).
- **Proof:** Server test: 3 recipients orders 1,1,2 → only first two get links; third gets link after both sign.

#### SGN-011 Six field types and their defaults
- **What:** Signature (26%×5.5% of page), Initials (10%×5%), Date (16%×3.2%), Text (24%×3.2%), Checkbox (3%×2.2%), Full name (22%×3.2%). New fields are required except checkboxes. Optional label (≤120 chars) shown as the placeholder.
- **Where:** `lib/helpers.ts:48-64`; `field-editor.tsx:82-93`.
- **Proof:** Browser test placing each type.

#### SGN-012 Place, move, resize, reassign and delete fields
- **What:** Choose a recipient ("Placing fields for") and a field type, click the page: the field is centered on the click and kept inside the page. Drag to move, drag the corner square to resize (min 2%×1.5%). Selected field panel: assigned recipient, label, required switch, delete. Delete/Backspace removes the selected field; Escape cancels the tool/selection. Positions are stored as fractions of the page.
- **Where:** `field-editor.tsx:78-121,186-205,285-299`.
- **Proof:** Browser test; server test that saved fractions round-trip.

#### SGN-013 Message and per-document expiry
- **What:** "Options" tab: message to signers (≤5000 chars, shown on the signing page and in the invitation email) and "Link expires after (days)" (1–365; blank = keep current, which starts from the Settings default).
- **Where:** `field-editor.tsx:303-308`; `routes/documents.ts:64`.
- **Proof:** Server test.

#### SGN-014 Save draft (server validation)
- **What:** **Save** (enabled only with unsaved changes) replaces all recipients and fields of a **Draft** in one transaction. Server rejects: non-draft (409 "Only drafts can be edited."), duplicate ids, non-UUID ids, two recipients with the same email, a field on a page beyond the page count, outside the page (>1.001), zero size, or assigned to an unknown recipient. Emails are trimmed and lower-cased. Each save bumps `version` and audits "Draft saved". The save state shows "Saving… / Unsaved changes / All changes saved".
- **Where:** `routes/documents.ts:47-69`; `field-editor.tsx:130-147,173-175`.
- **Proof:** Server test for each rejection.

#### SGN-015 Pre-send checklist in the editor
- **What:** **Send** is disabled while any problem is listed under "Before sending": missing title; no recipients; a recipient without a name or valid email; a recipient with no fields (up to 5 shown).
- **Where:** `field-editor.tsx:149-155,310-315`.
- **Proof:** Browser test.

### Sending

#### SGN-016 Send for signature
- **What:** **Send** → confirm dialog ("The first signer in order will be emailed now…" or "All N recipients will be emailed…"; "The document can't be edited after sending."). The draft is saved first, then the server checks: still a Draft; a sender email is set in Settings; every recipient has a name and a real email; **every recipient has at least one required signature or initials field**; the request came from an `https://` (or `http://localhost`) origin; the prepared PDF hash still matches. It sets status Sent, `sent_at`, `expires_at = now + expiration_days`, stores the origin for links, adds every recipient to Contacts (if the email is new), issues links to the first group and queues invitations, and audits "Sent".
- **Where:** `field-editor.tsx:157-164,321-331`; `routes/documents.ts:119-136`.
- **Proof:** Server test for each refusal and for the happy path (links + queued jobs + audit rows).

#### SGN-017 Private signing link (token security)
- **What:** Each link is `<origin>/sign/<token>` with a 256-bit random token (43-char base64url). Only its SHA-256 is stored. Issuing a new link for a recipient replaces the hash (old link stops working), clears any pending code, and cancels queued, unsent invitations that contain the old link. Each issue is audited "Signing link issued" ("Recipient-scoped, expiring bearer link; previous link revoked.").
- **Why:** Checklist: "Recipient authentication records store only SHA-256 token hashes"; "Pending link-bearing queue payloads are encrypted".
- **Where:** `lib/sign-core.ts:12` (`token`), `lib/sign-mail.ts:16-25` (`issueLink`); token format check `routes/signing.ts:10`.
- **Proof:** Server test: DB holds no raw token; old token → 404 after reissue.

#### SGN-018 Link lifetime and when a link stops working
- **What:** A link works while the document is Sent/Viewed/Partially Signed and not past `expires_at`. It returns 410 "This signing link is no longer active." when the document is Voided, Declined, Expired, Draft, or past expiry (unless Completed). After completion, a signer's link still opens (shows "You've already signed this") and still serves the final PDF. Void and Decline delete all token hashes. Unknown/replaced token → 404.
- **Where:** `lib/sign-core.ts:75-81` (`assertActive`), `routes/signing.ts:9-18` (`session`).
- **Proof:** Server test per state.

### Signing (public, no account)

#### SGN-019 Open the signing page
- **What:** The signer sees business name, document title, "For <name>", the sender's message, all PDF pages, and only **their own** fields highlighted. Name and Date fields are pre-filled and read-only (date = today, UTC); checkboxes start unchecked. Text above the PDF: "Nothing is submitted until you choose Finish Signing."
- **Where:** `pages/sign.tsx:39-68,108-132`; `GET /api/signing/:token` (`routes/signing.ts:19-31`) returns only this recipient's fields; PDF via `GET /api/signing/:token/pdf` (`routes/signing.ts:32-37`, hash-checked).
- **Proof:** Browser test with two recipients: each sees only their fields.

#### SGN-020 First view is recorded
- **What:** The first time a signer opens the link, the recipient becomes Viewed (with `viewed_at`), the document goes Sent→Viewed, and the audit records "Viewed" with the signer's email, IP and browser. Later opens are not recorded.
- **Where:** `routes/signing.ts:22-26`.
- **Proof:** Server test: two GETs → one audit row.

#### SGN-021 Fill fields and track progress
- **What:** Bottom bar shows "N of M required fields complete" and **Go to next field** (scrolls to the first missing required field). Text fields are typed in place; checkboxes toggle and show "X"; signature/initials boxes open the signature dialog and then show the image.
- **Where:** `pages/sign.tsx:70-78,117-139`.
- **Proof:** Browser test.

#### SGN-022 Draw or type a signature / initials
- **What:** Dialog with **Draw** (finger or mouse on a canvas, **Clear**) and **Type** tabs. Typed text is prefilled with the signer's name (initials = first letters of each name part), max 80 chars (6 for initials), rendered in the Homemade Apple script font onto a 900×220 (initials 360×220) PNG. Both become a PNG data URL; "Place on document". Nothing is sent until Finish Signing.
- **Where:** `components/signature-dialog.tsx`.
- **Proof:** Browser test both tabs; screenshot comparison of a typed signature.

#### SGN-023 Optional emailed one-time code
- **What:** If the sender switched on **Require email code** for this recipient, the signer must click **Email me a code** and enter the 6-digit code. Codes are random (`crypto.randomInt`), valid 10 minutes, at most one request per minute, at most 5 wrong tries (then "Request a new verification code."). Wrong tries are counted even though the request fails. Only a hash of `recipientId:code` is stored. Audited "Verification code issued".
- **Why:** Code comment: "Verification failures must commit their attempt counter, not roll it back." (`routes/signing.ts:51`). Checklist: "An emailed code proves access to the same mailbox, not an independent second identity factor."
- **Where:** `routes/signing.ts:38-48,56-59`; `pages/sign.tsx:140-148`.
- **Proof:** Server test: expiry, 5-try limit, throttle, counter survives failed request.

#### SGN-024 Consent to sign electronically
- **What:** **Finish Signing** is disabled until the consent box is ticked (and, if required, a 6-digit code is entered and all required fields are done). On-screen text: "I agree to sign this document electronically, and I understand my electronic signature is legally binding, the same as a handwritten one." The server also refuses without consent (400). The audit records an "Electronic signature consent" event with the signer's IP/browser and the text "I agree to use electronic records and signatures, have reviewed this document, and intend to sign it by selecting Finish Signing." (the two texts differ, audit A-SGN-01).
- **Why:** `replit.md` Product: "capture affirmative consent". Checklist: "Review consent wording ... with qualified counsel."
- **Where:** `pages/sign.tsx:149-157`; `routes/signing.ts:55,74`.
- **Proof:** Server test: consent false → 400; audit row text.

#### SGN-025 Finish signing (server rules)
- **What:** Under a row lock, the server: returns "already recorded" if this signer already signed (idempotent); checks consent and code; refuses values for fields that are not this signer's (403); forces Date = signing date (UTC, YYYY-MM-DD) and Name = recipient name whatever the browser sent; requires every required field (checkbox must be "true"); checkbox values only "true"/"false"; text ≤2000 chars; signatures/initials must be PNG data URLs, ≤150 000 bytes, ≤4096×2048 px, and are saved as separate image files. Then audits consent, marks the recipient Signed with `signed_at`, clears the code, and audits "Signed" ("Recipient <id>; attribution: private email link[ and emailed one-time code]."). If others remain: document becomes Partially Signed and (sequential) the next group is emailed. Signer sees "Signed. Thank you."
- **Where:** `routes/signing.ts:49-95`; `lib/sign-files.ts:93-100` (`signatureFile`).
- **Proof:** Server test for each rule; double-submit test (second call is a no-op).

#### SGN-026 Decline
- **What:** **Decline** opens "Decline to sign?" with an optional reason (≤1000 chars). Declining closes the document **for everyone**: status Declined, all links and codes revoked, queued invitations/codes cancelled, audit "Declined" with the reason, and a "declined" email to every recipient and `ADMIN_EMAIL` ("<name> declined the agreement. Reason: …"). A signer who already signed, or a completed document, cannot decline (409).
- **Where:** `pages/sign.tsx:158,165-177`; `routes/signing.ts:96-107`.
- **Proof:** Server test.

#### SGN-027 Signer notice screens
- **What:** Bad/replaced/expired link (404/410): "This link is no longer active." Already signed: "You've already signed this." (+ completed or waiting text). Closed: "Signing is closed." with Voided/Expired/Declined/Completed wording. After decline: "You declined to sign." Unsaved signer input is not kept after a refresh.
- **Where:** `pages/sign.tsx:89-106`.
- **Proof:** Browser test per state.

### Completion, final PDF and certificate

#### SGN-028 Final signed PDF
- **What:** When the last signer finishes, in the same transaction the server re-checks the prepared PDF hash, then draws every filled field onto it: signature/initial images scaled to fit their box and centered vertically; text (and "X" for checked boxes; unchecked boxes skipped) in embedded DejaVu Sans, size up to 12 pt, shrunk to fit the box width (min 4 pt), control characters replaced by spaces. Sets PDF title = document title, producer "ProTech Sign". Saves it as a new write-once object and stores its SHA-256. Audits "Completed" with "Final PDF SHA-256: <hash>".
- **Why:** "never overwrite finalized PDFs" (`replit.md`).
- **Where:** `lib/sign-files.ts:101-131` (`finalizePdf`); `routes/signing.ts:78-80`.
- **Proof:** Same-data comparison: a fixed document + values gives a visually identical final PDF; server test that `final_hash` = SHA-256 of stored bytes.

#### SGN-029 Completion certificate
- **What:** A separate Letter-size PDF: "ProTech Sign — Completion Certificate"; document title, id and version; completion time (UTC); final, original and prepared SHA-256; each recipient "name <email> | signed <time>"; every audit event with time, action, actor, IP, browser, detail and event SHA-256; closing lines "Attribution is based on email-link possession and, where enabled, an emailed code." and "This certificate does not independently verify identity or certify legal compliance." Long lines wrap at 92 chars; new pages as needed. The certificate's own hash is not stored.
- **Why:** Checklist "Important boundaries": application-level tamper evidence, not a certified digital signature.
- **Where:** `lib/sign-files.ts:132-152`; `routes/signing.ts:81-82`.
- **Proof:** Server test: certificate text contains every audit event and the final hash.

#### SGN-030 Completed state and emails
- **What:** Document becomes Completed with final PDF, certificate and `completed_at`. Queued invitations/codes are cancelled. A "completed" email ("All recipients have signed. The completed agreement and audit certificate are attached.") with `signed-agreement.pdf` and `completion-certificate.pdf` attached goes to every recipient and `ADMIN_EMAIL`. Signer sees "Everyone has signed. A completed copy with its certificate will be emailed to you."
- **Where:** `routes/signing.ts:82-85`; attachments added at send time `lib/sign-mail.ts:43-47`.
- **Proof:** Server test with fake email provider: N+1 jobs with 2 attachments each.

### Audit trail and integrity

#### SGN-031 Hash-chained audit events
- **What:** Every audit row stores the previous row's hash and its own SHA-256 over `{id, documentId, action, actor, detail, version, ip, userAgent, createdAt, previous}`. Rows are written while the document row is locked so each document's chain is in order. IP comes from the first proxy hop (`trust proxy 1`); browser string is cut at 1000 chars. Events recorded: Document uploaded, Draft saved, Draft deleted, Draft created from template, Document duplicated, Sent, Signing link issued, Viewed, Verification code issued, Electronic signature consent, Signed, Completed, Declined, Voided, Reminder queued, Automatic reminder queued, Expired. Not recorded: downloads, exports, integrity checks, settings/template/contact changes.
- **Why:** Code comment "Call under document row lock. This serializes each document's hash chain." (`sign-core.ts:35`).
- **Where:** `lib/sign-core.ts:34-39` (`audit`); `app.ts:12`.
- **Proof:** Server test: chain re-computes; altering any stored field breaks verification.

#### SGN-032 Verify integrity
- **What:** On a completed document, **More → Verify integrity** re-hashes the stored final PDF and walks the whole audit chain; success toast "Stored PDF and audit event hash chain both pass integrity verification.", else 409 "Integrity verification failed." / "Audit history integrity verification failed."
- **Where:** `routes/documents.ts:107-118`; UI `document-detail.tsx:172,212`.
- **Proof:** Server test with a tampered row and a tampered file.

#### SGN-033 Hash check on every PDF download
- **What:** Staff PDF download (current/prepared, final, or original) and the signer PDF re-hash the file and return 409 "Document integrity verification failed." on mismatch. Original DOCX files download as an attachment named `agreement.docx`; PDFs open inline as `agreement.pdf`. Certificates download as `completion-certificate.pdf` (no hash check).
- **Where:** `routes/documents.ts:79-96`; `routes/signing.ts:32-37`.
- **Proof:** Server test.

#### SGN-034 Audit history and activity views
- **What:** Document page lists that document's audit events (newest first, up to 500) with actor, action, detail, relative time (exact time on hover). Dashboard shows the latest 12 events across all documents, each linking to its document.
- **Where:** `lib/sign-core.ts:71-74` (`auditList`); `GET /api/documents/:id/audit` (`routes/documents.ts:78`); `document-detail.tsx:269-282`; `dashboard.tsx` Activity.
- **Proof:** Browser test.

### Managing sent documents

#### SGN-035 Manual reminder
- **What:** **Remind** (document) or per-recipient **Remind** issues a **new** link to each eligible unsigned recipient (in sequential mode only the current group; per-recipient narrows to that one), revoking the old link, queues an invitation, sets `last_reminder_at`, audits "Reminder queued". Allowed once a minute per document (429 "Wait a minute before sending another reminder."). Not allowed on expired documents (410).
- **Where:** `routes/documents.ts:137-158`.
- **Proof:** Server test: throttle, link rotation, sequential eligibility.

#### SGN-036 Copy a new link (no email)
- **What:** Per-recipient **New link** creates a fresh link (old one revoked), does **not** email it, and shows it in a dialog with **Copy** ("Any link sent to this person before is now revoked… anyone with it can sign as them."). Same eligibility as reminders.
- **Why:** Inferred: send the link by text or in person.
- **Where:** `routes/documents.ts:151-153`; `document-detail.tsx:288-298`.
- **Proof:** Server test: returned URL works, previous fails, no email job.

#### SGN-037 Void
- **What:** On an active document, **Void document** (confirm: "All signing links stop working immediately and signers will be told it was cancelled. This can't be undone.") sets Voided, deletes all link/code hashes, cancels queued invitations/codes, audits "Voided", and emails every recipient and `ADMIN_EMAIL` "This agreement has been voided. Signing links are no longer active."
- **Where:** `routes/documents.ts:139-146`; `document-detail.tsx:214,300-313`.
- **Proof:** Server test.

#### SGN-038 Automatic reminders
- **What:** Every 60 s the worker looks at active documents. If `reminderDays` (Settings, default 3; 0 = off) have passed since the last reminder (or since sending) and a sender email is set, it issues new links to the eligible unsigned recipients (current group if sequential), queues invitations, sets `last_reminder_at`, audits "Automatic reminder queued" (actor "System").
- **Where:** `lib/sign-mail.ts:77-98` (`runReminders`), started `sign-mail.ts:99-105`.
- **Proof:** Server test with a fake clock.

#### SGN-039 Automatic expiry
- **What:** The same worker marks active documents past `expires_at` as Expired, cancels queued invitations and audits "Expired" (actor "System"). No email is sent. Between expiry and the worker run, the API already shows "Expired" and links already refuse.
- **Where:** `lib/sign-mail.ts:84-88`; computed status `lib/sign-core.ts:57`.
- **Proof:** Server test.

#### SGN-040 Duplicate as draft
- **What:** **Duplicate as draft** (any status) creates a new Draft "<title> (copy)" (≤200 chars) using the same original/prepared files, same recipients (new ids, same names/emails/roles/order/code flag), same fields (no values), message and expiry days; audits "Document duplicated" on the copy and opens it.
- **Where:** `routes/documents.ts:102-106,162-170`.
- **Proof:** Server test.

#### SGN-041 Delete a draft
- **What:** Server allows deleting only Drafts (409 "Only drafts can be deleted."); it audits "Draft deleted" then deletes the document row. The UI shows **Delete** only on non-draft documents (where the server refuses) and the draft editor has no delete button, so drafts cannot be deleted from the UI today (audit A-SGN-07).
- **Where:** `routes/documents.ts:70-77`; `document-detail.tsx:215`.
- **Proof:** Server test of the API rule; decide UI behavior (Open question 5).

#### SGN-042 Status model
- **What:** Draft → Sent → Viewed → Partially Signed → Completed, or → Declined / Voided / Expired. Recipient statuses shown: Pending (default), Viewed, Signed. Badges: Sent/Viewed blue, Partially Signed amber, Completed/Signed green, Declined red, Expired/Voided struck-through grey.
- **Where:** `lib/sign-core.ts:54-69` (computed Expired at line 57); `components/status-badge.tsx`.
- **Proof:** Server test of transitions; screenshot of badges.

### Templates

#### SGN-043 Save a document as a template
- **What:** From a document's **More → Save as template** or **Templates → Template from document** (lists documents that have fields), with name (≤200) and category (≤100). Saves file references and hashes, page count, sequential flag, message, expiry, recipient roles/order/code flags and field layout — **not** names or emails. Refused if the document has no fields.
- **Where:** `routes/resources.ts:23-32`; `pages/templates.tsx:20-74`.
- **Proof:** Server test.

#### SGN-044 Use and delete templates
- **What:** **Use** creates a new Draft titled with the template name, with placeholder recipients (blank name, hidden placeholder email) and the saved fields, audits "Draft created from template", and opens the editor so the sender fills names/emails. Templates are listed newest first, grouped by category ("Uncategorized" if blank). Delete asks "Documents already created from it are not affected."
- **Where:** `routes/resources.ts:22,33-46`; `lib/sign-core.ts:70` (placeholder email hidden); `pages/templates.tsx:76-154`.
- **Proof:** Server test; browser test.

### Contacts

#### SGN-045 Contacts book
- **What:** Add/edit contacts (name ≤150, email, role, company ≤150). Emails are lower-cased and unique: adding an existing email updates that contact. Search by name, email, company or role; sorted by name. Remove ("Existing documents keep their recipient details."). Contacts feed the "From contacts" picker in the editor. Every recipient is added automatically on send if the email is new.
- **Where:** `routes/resources.ts:8-20`; `routes/documents.ts:131`; `pages/contacts.tsx`.
- **Proof:** Server test of upsert and auto-add.

### Settings

#### SGN-046 Sender and defaults
- **What:** Business name and sender name (1–150, required), sender email (must be on a Resend-verified domain; cannot be cleared while any agreement is awaiting signature), reminder interval 0–30 days (0 = off), default link expiry 1–365 days, logo URL (HTTPS only), brand color (#RRGGBB). Defaults: "ProTech Audio & Video", 3 days, 30 days, color #176b5b. New expiry applies to documents uploaded afterwards.
- **Where:** `routes/resources.ts:47-57`; `lib/sign-core.ts:40-47`; `pages/settings.tsx`.
- **Proof:** Server test for each validation.

#### SGN-047 Readiness panel and notification address
- **What:** Shows Email delivery (ready when a sender email is saved), File storage (ready when private storage is configured), API (health check). Notification email is read-only, from the server's `ADMIN_EMAIL`; it receives copies of completed/voided/declined emails.
- **Where:** `routes/resources.ts:47`; `pages/settings.tsx:343-366`.
- **Proof:** Browser test.

### Email

#### SGN-048 Durable email queue
- **What:** Emails are never sent inside the user's request. They are stored as encrypted jobs (status Queued) and a worker sends up to 10 per run every 15 s via Resend, with an idempotency key = job id. Success: status Sent, provider id saved, payload wiped. Failure: retry after min(3600, 30×2^attempt) seconds; after 8 attempts status Failed with "Provider request failed; check sender domain, connection and quota." Every attempt (HTTP status, Accepted/Failed) is logged. Jobs still Queued that carry an obsolete link are Cancelled and wiped.
- **Why:** Checklist "Email activation": "Queued means persisted for sending; Sent means the provider accepted the message". `replit.md`: "The in-process queue worker requires always-running hosting".
- **Where:** `lib/sign-mail.ts:8-15` (`queueEmail`), `31-63` (`processQueue`), `lib/sign-core.ts:13-27` (`encrypt`/`decrypt`).
- **Proof:** Server test with a fake provider: success, retry schedule, failure after 8, idempotency key.

#### SGN-049 Delivery status polling
- **What:** After a minute, up to 5 Sent jobs per run are checked with Resend; last event delivered/bounced/complained/failed becomes Delivered/Bounced/Complained/Failed; otherwise it stays Sent.
- **Where:** `lib/sign-mail.ts:64-74`.
- **Proof:** Server test with fake provider responses.

#### SGN-050 Email content and branding
- **What:** HTML email: optional logo (Settings), business name, subject as heading, message (line breaks kept, HTML-escaped), for links a **Review & Sign** button in the brand color, footer "Sent securely with ProTech Sign." (+ "This private link is intended only for you. Do not forward it."). Plain-text version includes the URL. From: "<sender name> <sender email>". Subjects: "Signature requested: <title>" (invitations and reminders; body "Hello <name>, Please review and sign <title>." + message), "Your ProTech Sign verification code" ("Your verification code is NNNNNN. It expires in 10 minutes. Do not share this code."), "<title> — completed/voided/declined".
- **Where:** `lib/sign-mail.ts:8-30`; `routes/signing.ts:45`.
- **Proof:** Server snapshot test of rendered email for each kind.

#### SGN-051 Email logs in the UI
- **What:** Settings shows the last 200 email jobs; document page shows that document's last 20: kind, recipient, last error, status (red for fail/error/bounce/reject), try count, last update. Refreshes every 20 s.
- **Where:** `GET /api/email-events` (`routes/resources.ts:58`); `components/email-events.tsx`.
- **Proof:** Browser test.

### Backup and lists

#### SGN-052 Records backup (ZIP)
- **What:** **Download records** / **Download records backup** streams `protech-sign-backup.zip`: per document `original.pdf|docx`, `prepared.pdf`, `signed.pdf`, `certificate.pdf`, `metadata.json` (document view) and `audit.json` (raw audit rows incl. hashes, IP, browser); plus `contacts.json`, `templates.json`, `email-events.json`, `email-attempts.json`. Signature images and field values are not included as data (only inside `signed.pdf`).
- **Where:** `GET /api/export` (`routes/resources.ts:59-80`).
- **Proof:** Server test: ZIP lists expected entries for a fixture set.

#### SGN-053 Dashboard counts and document list
- **What:** Dashboard counts: awaiting (Sent/Viewed/Partially Signed, using computed Expired), completed, drafts, total; 8 most recently updated documents. Documents page filters/sorts on the client (SGN screens table).
- **Where:** `GET /api/dashboard`, `GET /api/documents` (`routes/documents.ts:11-15,24-27`).
- **Proof:** Server test with fixtures.

### Platform protections

#### SGN-054 Rate limits
- **What:** Per client IP, per minute: 120 requests to signing routes, 300 to other API routes (health check exempt). Over the limit: 429 "Too many requests. Please wait a minute." with `Retry-After: 60`. Counters live in Postgres.
- **Where:** `security.ts:35-43`; `routes/index.ts:10`.
- **Proof:** Server test.

#### SGN-055 Cross-site and content-type checks
- **What:** Every non-GET API call (including public signing) must carry an `Origin` header whose host equals the request host (or `X-Forwarded-Host`), must not be `Sec-Fetch-Site: cross-site`, and must be JSON (403 "Cross-site request rejected." / 415). JSON bodies up to 4 MB.
- **Where:** `security.ts:25-34`; `app.ts:35`.
- **Proof:** Server test.

#### SGN-056 Response headers, log redaction and error messages
- **What:** All API responses: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Robots-Tag: noindex, nofollow`; no `X-Powered-By`. Request logs replace `/signing/<token>` with `/signing/[redacted]` and drop query strings. Errors map to friendly JSON: validation 400, unique conflict 409, bad id 400, else 500 "The request could not be completed. Please try again."
- **Why:** `replit.md` Gotchas: "Signing tokens must not appear in application logs."
- **Where:** `app.ts:12-56`.
- **Proof:** Server test.

#### SGN-057 Health check
- **What:** `GET /api/healthz` → `{status:"ok"}`; used by Replit deploy and by the Settings readiness panel.
- **Where:** `routes/health.ts`.
- **Proof:** Server test.

## ProTech OS status

Server tests: `tests/server/sign.test.ts`, which follow the app's own 11-point test matrix (A-SGN-23), and `tests/server/sign-more.test.ts` for the rest of the feature list. Browser tests: `tests/e2e/sign.spec.ts`, covering the full prepare → send → sign flow on desktop and signing on a phone.

The screens are the Sign app's own page files, copied unchanged except for three things:
- import paths and `/sign/...` routes;
- the upload step, which now goes direct to private Blob storage;
- the fixes below.

They can be diffed against `artifacts/protech-sign/src`. A live side-by-side screenshot isn't possible, because the Replit staff pages need a Clerk sign-in.

| Area | In ProTech OS |
| --- | --- |
| SGN-001–004 | Replaced by ProTech OS login and the Sign permission, checked on every request (admin: manage; PM and VA: edit; technician: none). |
| SGN-005–008 | Same rules. Files of 20 MB go straight to private Blob storage, and the raw upload is deleted after copying (A-SGN-14). Word files are checked (SGN-007 rules) and converted to PDF inside ProTech OS: headless Chromium (`@sparticuz/chromium` on Vercel) draws the file with docx-preview and prints a PDF with real text; Calibri, Cambria, Arial, Times New Roman and Courier New use free look-alike fonts with the same widths. Layout is close to Word, not identical (LibreOffice wasn't either); unusual layouts (text boxes, columns, tracked changes) may differ, and the person preparing the agreement sees the PDF before sending. Checked on the Vercel preview (Dec 9): a two-page Word agreement became a two-page Letter PDF in about 4 seconds, including starting the browser. |
| SGN-009–015 | Same editor and checks. Drafts can now be deleted from the editor, and sent documents no longer show a Delete that always failed (A-SGN-07). The deletion is kept as a tombstone with its audit event (A-SGN-08). |
| SGN-016–018 | Same. Links are built from APP_URL (A-SGN-17), and the audit names who asked for each link (A-SGN-03). |
| SGN-019–027 | Same signing page. The consent sentence shown is the one recorded (A-SGN-01). Draw or type is recorded (A-SGN-05). The script font is self-hosted with no Google Fonts (A-SGN-22). |
| SGN-028–034 | Same final PDF and certificate. The certificate and signature images are hash-checked (A-SGN-04, A-SGN-05). |
| SGN-035–042 | Same. The next group's invitation resets the reminder clock (A-SGN-19). |
| SGN-043–047 | Same. `SIGN_NOTIFY_EMAIL` replaces ADMIN_EMAIL. |
| SGN-048–051 | Same queue, now leased outside transactions (A-SGN-10), polled with a limit (A-SGN-11) and filtered on the server (A-SGN-13). Nothing is sent until email is switched on (plan §1). |
| SGN-052–057 | Same export (A-SGN-06 not picked), rate limits, same-origin check and headers. |
| Extras (defaults, see attention list) | The sender gets a ProTech OS notification on completion or decline. A "Client" recipient is matched to a customer, and the signature then shows on their timeline and customer link. |

**Phase 6 (data move):** `server/datamove/copiers/sign.ts` copies every agreement, recipient, field and value, the whole audit trail (with its `sequence`, so each hash chain verifies in ProTech OS and new events come after it), templates, contacts, the settings row and the email log with its attempts. Renamed on the way: `sign_<table>` → `sign.<table>`, `*_path` → `*_key` (Replit `/objects/agreements/<file>` becomes the storage key `sign/agreements/<file>`, which the file import writes; signature-image values and template file paths too). A sent agreement is linked to the customer its Client recipient matches, and its maker (the actor of its "uploaded" event) becomes `created_by_id`; misses are listed. Not copied: `origin` (links come from APP_URL), the encrypted email payloads (sealed with the Replit app's `SESSION_SECRET`; a job still queued is kept as Cancelled so nothing is sent from the old queue), `sign_uploads` and `sign_rate_limits`; `certificate_hash`, `value_hash` and `value_method` stay empty (the app never stored them). The schema behind the copy was rebuilt from the app's SQL (`tests/server/datamove/fixtures/sign-schema.sql` lists the assumptions; open question 2): the columns check compares it with production at the rehearsal. Files come from the export bundle (`docs/phase-6-plan.md`). Tests: `tests/server/datamove/sign.test.ts`.

### Feature → test map

Server tests: `tests/server/sign.test.ts` ("server") and `tests/server/sign-more.test.ts` ("server+"), with shared set-up in `tests/server/sign-fixtures.ts`. Browser tests: `tests/e2e/sign.spec.ts` ("browser"; desktop only unless noted). Every feature has a passing test. Eight port bugs these tests found were fixed (listed in `docs/phase-3-exit.md`). Not done: the screenshot and same-data comparisons the Proof lines mention for SGN-008, SGN-022, SGN-028 and SGN-042.

| Feature | Test |
| --- | --- |
| SGN-001 Company-only sign-up (changed: ProTech OS login and roles) | server: needs Sign access; technicians have none; server+: refuses every staff route without a login (401) and without Sign access (403) |
| SGN-002 Check on every staff call (changed: Sign permission) | server+: refuses every staff route… (all 23 routes, signed out and as a technician) |
| SGN-003 Shared workspace | server+: project managers, virtual assistants and admins share one workspace |
| SGN-004 Staff gate in the UI (changed: ProTech OS shell) | browser: Sign pages need Sign access… (desktop + phone) |
| SGN-005 Upload a PDF or Word file | server: refuses reused uploads, size mismatches… (.exe, over 20 MB); browser: prepare, send and sign (PDF); browser: the upload page takes only PDF and Word files… |
| SGN-006 Create from the upload | server: keeps the original, stores a flattened prepared PDF…; refuses reused uploads, size mismatches…; server+: refuses another user's upload and one over an hour old, deletes the raw upload… |
| SGN-007 DOCX checks and conversion (changed: converted by headless Chromium instead of LibreOffice) | Word tests (`tests/server/sign-docx.test.ts`): turns a two-page Word agreement into a Letter-size PDF…; keeps the text selectable; refuses unsafe or broken Word files with the Replit app’s messages; says plainly when the converter can’t run. Browser: the upload page… turns a Word file into a PDF to prepare |
| SGN-008 PDF checks and flattening | server: keeps the original, stores a flattened prepared PDF… (rotation); refuses… over 100 pages; server+: refuses password-protected, truncated and oversized-page PDFs, and flattens forms, scripts and the crop box. Fixed bugs (server+): …a PDF with a header but no body… (500); …a blank page with no content stream (500) |
| SGN-009 Recipients | server+: saves all six field types… (21 recipients refused); browser: the editor: recipients, the six field types… |
| SGN-010 Signing order | server: signs in groups when "sign in order" is on; server+: manual reminders: only the current group…; browser: the editor… (order box) |
| SGN-011 Six field types and defaults | server+: saves all six field types with their exact positions…; browser: the editor… (default sizes, required except checkbox) |
| SGN-012 Place, move, resize, delete | server+: saves all six field types with their exact positions…; browser: the editor… (move, resize, label, Delete, Escape) |
| SGN-013 Message and expiry | server+: keeps the message and the document's own expiry, and uses them when sending; browser: the editor… (Options) |
| SGN-014 Save draft checks | server: validates the draft on the server; server+: saves all six field types…, and refuses bad drafts (ids, zero size, unknown recipient, version and audit) |
| SGN-015 Pre-send checklist | browser: the editor… before-sending checklist |
| SGN-016 Send | server: refuses to send without a sender email, a key, or a signature field per signer; then sends; server+: refuses to send without real recipients, when the prepared PDF has changed, or twice |
| SGN-017 Link security (changed: links from APP_URL, audit names who asked, A-SGN-17/03) | server: refuses to send… then sends (hash only, APP_URL); a new link replaces the old one…; server+: a copied link is a 43-character token stored only as its hash… |
| SGN-018 When a link stops working | server: voids, and refuses actions…; a new link replaces the old one; declining…; server+: a link stops working at expiry; after completion it still opens as "already signed" |
| SGN-019 Open the signing page | server: a signer sees only their fields…; browser: a signer sees only their fields, draws a signature… |
| SGN-020 First view recorded | server: …the view is recorded once…; server+: checks every value, goes Sent → Viewed → Partially Signed → Completed… |
| SGN-021 Fill fields and progress | browser: a signer sees only their fields… (progress, next field, checkbox X) |
| SGN-022 Draw or type (changed: method recorded, font self-hosted, A-SGN-05/22) | server: a signer sees only their fields… (method stored); browser: prepare, send and sign (typed); a signer… draws a signature, types initials… |
| SGN-023 Emailed one-time code | server: checks the emailed code: expiry, five tries, one request a minute; server+: accepts the emailed code, refuses it once expired…; browser: signer notices… emailed code (desktop + phone) |
| SGN-024 Consent (changed: the recorded sentence is the one shown, A-SGN-01) | server: a signer sees only their fields… (no consent → 400; audit text); browser: a signer sees only their fields… (Finish locked until consent) |
| SGN-025 Finish signing rules | server: a signer sees only their fields… (others' fields 403, second submit, date and name forced); server+: checks every value… (required, checkbox, text length, PNG type and size, "Signed" audit) |
| SGN-026 Decline | server: a new link replaces the old one; declining closes it for everyone; server+: a signer who signed cannot decline; declining records the reason and emails everyone…; browser: signer notices… declining |
| SGN-027 Signer notice screens | browser: signer notices: a bad link, declining…; a signer sees only their fields… (already signed) |
| SGN-028 Final signed PDF | server: a signer sees only their fields… (final hash); server+: checks every value… (title, producer, values drawn, "Completed" audit) |
| SGN-029 Completion certificate (changed: its hash is stored, A-SGN-04) | server+: the completion certificate shows the hashes, the signers and every audit event |
| SGN-030 Completed state and emails (changed: SIGN_NOTIFY_EMAIL; sender notified) | server: a signer sees only their fields… (2 attachments, notification); server+: voiding and completing email every recipient and the notification address |
| SGN-031 Hash-chained audit | server: a signer sees only their fields… (a changed row fails); server+: chains every event, records the address and at most 1000 characters of browser… |
| SGN-032 Verify integrity | server: a signer sees only their fields… (passes, then 409); server+: downloads are hash-checked… (changed file); browser: a signer sees only their fields… (Verify integrity) |
| SGN-033 Hash check on download | server+: downloads are hash-checked: a changed signed PDF or certificate is refused |
| SGN-034 Audit history and activity | server+: chains every event… lists them newest first; counts the dashboard… 12 events; browser: a signer sees only their fields… staff see the history |
| SGN-035 Manual reminder | server+: manual reminders: only the current group, with new links, once a minute, never after expiry; browser: dashboard counts… remind and void |
| SGN-036 Copy a new link | server+: a copied link… emails nothing and cancels the old invitation; browser: prepare, send and sign (New link) |
| SGN-037 Void | server: voids, and refuses actions on documents that are no longer active; server+: voiding and completing email every recipient…; browser: dashboard counts… remind and void |
| SGN-038 Automatic reminders (changed: Vercel Schedule; next group resets the clock, A-SGN-19) | server: expires overdue documents and reminds after the set days; server+: automatic reminders are off at 0 days and only remind the current group… |
| SGN-039 Automatic expiry | server: expires overdue documents…; server+: automatic reminders… expiry is audited and emails no one |
| SGN-040 Duplicate as draft | server: saves a template without people, uses it, duplicates a document…; browser: a signer sees only their fields… (Duplicate as draft) |
| SGN-041 Delete a draft (changed: Delete in the editor, kept as a tombstone, A-SGN-07/08) | server: …deletes a draft as a tombstone; browser: the editor… (Delete draft) |
| SGN-042 Status model | server+: checks every value, goes Sent → Viewed → Partially Signed → Completed; server: voids…; declining…; expires overdue…; browser: a signer sees… and dashboard counts… (badges) |
| SGN-043 Save as template | server: saves a template without people…; server+: templates keep no names or emails…; browser: dashboard counts… templates |
| SGN-044 Use and delete templates | server: saves a template…, uses it…; server+: templates… list newest first, start audited drafts, and delete without touching documents; browser: dashboard counts… templates |
| SGN-045 Contacts | server: keeps one contact per email…; server+: contacts: edit, delete, sorted by name; sending never overwrites an existing contact; browser: dashboard counts… contacts |
| SGN-046 Sender and defaults | server: keeps one contact per email, and validates settings; server+: starts with the defaults, validates each setting… fixed bug: server+ "saves settings the way the Settings page sends them when no logo is set"; browser "Settings: Save settings works when no logo is set" |
| SGN-047 Readiness and notification address (changed: SIGN_NOTIFY_EMAIL) | server+: starts with the defaults… (notification address, ready flags); browser: dashboard counts… readiness. fixed bug: browser "Settings: the readiness panel shows the API as ready" |
| SGN-048 Durable email queue (changed: leased outside transactions, held while email is off, A-SGN-10) | server: sends queued email with an idempotency key, retries failures, and gives up after 8 tries; holds email while it is switched off; server+: a copied link… cancels the old invitation |
| SGN-049 Delivery status polling | server: sends queued email with an idempotency key… (Delivered) |
| SGN-050 Email content and branding | server+: builds the invitation with the logo, brand colour and sender, escaping the message; accepts the emailed code… (code email); voiding and completing email…; a signer who signed cannot decline… (declined email) |
| SGN-051 Email logs (changed: filtered on the server, A-SGN-13) | server+: lists email jobs without their contents, filtered by document on the server. fixed bug: browser "the email log lists a sent agreement's queued invitation" |
| SGN-052 Records backup | server+: exports a ZIP with each document's files, metadata and audit… fixed bugs: server+ "the backup's audit.json keeps each event's hashes, IP and browser"; browser "Download records downloads the backup ZIP" |
| SGN-053 Dashboard counts and list | server+: counts the dashboard with the shown status…; browser: dashboard counts, the document list… |
| SGN-054 Rate limits (changed: signing routes only, 120 a minute; staff routes need a login) | server+: limits signing requests to 120 a minute per address |
| SGN-055 Cross-site checks (changed: ProTech OS same-origin check; no 415 or Sec-Fetch-Site check) | server: refuses cross-site posts to the signing endpoints; server+: sends no-store… blocks cross-site staff posts… |
| SGN-056 Headers, logs, errors (changed: no request log, so no token to redact; 500 reads "Something went wrong.") | server+: sends no-store, no-referrer, noindex and nosniff headers… and answers bad JSON plainly. Fixed bugs (server+): "answers a malformed contact or template id with 400" |
| SGN-057 Health check (changed: `/api/health` answers `{ ok: true }`) | server+: answers the health check |

## MCP tools

None.

## Open questions for Ben

1. **Is ProTech Sign used for real contracts yet?** The checklist says it was never fully browser-tested and the publishing checklist is unticked, and contracts still go through Dropbox Sign per the Blair page. If production has completed documents, their files, hashes and audit chains must be migrated byte-for-byte (they are legal evidence). If not, Phase 6 can be lighter.
   - **Ben, 2026-12-09:** No. ProTech Sign has never signed a real contract; it is being built to replace a paid DocuSign-type service (D-05). Production rows are test data only.
2. **Database schema source:** the SQL migrations are not in GitHub and the Replit `migrations/` folder lists as empty. OK to read the schema (types, defaults, foreign keys, cascades, RLS) directly from the production database during Phase 6? Until then the column list above is inferred.
3. **Consent wording:** the signer sees one consent sentence but the audit records a different one (A-SGN-01). Which text is the legal one? The checklist also says counsel should review it.
   - **Ben, 2026-12-09:** No real contracts exist, so the wording can be fixed now with no legacy impact. Recommendation: record exactly the sentence the signer sees (A-SGN-01).
4. **"Branding on signing pages":** the Settings logo and color are used only in emails; the signing page always shows the ProTech mark. Keep as is, or should the signing page use them?
5. **Deleting drafts:** the API supports it but the UI can't reach it (Delete only shows on non-drafts, where it always fails). Should ProTech OS show Delete on drafts (likely the intent) or hide it?
6. **Who gets status emails:** only signers and `ADMIN_EMAIL` get completed/declined/voided emails; the staff member who sent it does not. Keep, or also notify the sender?
7. **Customer links (plan §2/§5):** signatures must appear on each customer's link. Recipients are only name + email today. Match documents to customers by recipient email (and allow manual linking), and which recipients count (Client role only)?
8. **Signer access after completion:** a signer's link keeps working forever after completion and still serves the final PDF via the API. Intended (so they can re-download), or should links end at completion / after N days?
9. **DOCX conversion:** needs LibreOffice, which Vercel cannot run. Use the Railway worker, a conversion service, or drop DOCX (PDF only)?

### Used by Proposals (plan 5.9)

A client accepting a ProTech OS proposal signs on Sign's own page (FLD-118): Proposals makes the Sign document from the shared copy (a PDF with an acceptance page and three fields: signature, name, date), issues the client's link without email, and hears about completion through `onSignDocumentFinished` (`server/sign/hooks.ts`, called after the signing transaction commits, also for declines). When Sign's email is not set up (no sender address or no `DATA_ENCRYPTION_KEY`), completion and decline notices are not queued and the audit says so, instead of failing the signature; Sign's own "Send" still requires email setup.

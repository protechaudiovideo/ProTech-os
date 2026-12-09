# Needs Ben's attention

A running list, newest last. Each item says whether GrokBot can do it. Items that need your own login or a secret are marked **you only**.

## Overnight summary (Dec 9)

All five Phase 3 modules (Intake, Sign, Proposals, Projects, Inventory) are built and running on the preview. Every feature in their lists now has an automated test, except four that can't be automated, and the work found and fixed 24 problems, mostly from the move into ProTech OS (listed in `docs/phase-3-exit.md`). Projects now takes stock out of Inventory inside ProTech OS. The Phase 3 exit (`docs/phase-3-exit.md`) waits on side-by-side screenshots and your answers.

Quickest answers that unblock the most, in order:
1. **Item 12:** how to get side-by-side screenshots of the signed-in Replit apps (A, B or C).
2. **Item 13:** fix the three bugs that also exist in the Replit apps? (I recommend yes.)
3. **Item 10a:** give Technicians edit access in Projects? (I recommend yes.)
4. **Item 7:** Word files in Sign (A, B or C).

Secrets only you can add, whenever you're ready: `DATA_ENCRYPTION_KEY` (item 6), `RESEND_API_KEY` (item 7), `OPENAI_API_KEY` (items 8i, 11e).

## Open

### 1. Four Notion profiles waiting on the review list (Phase 2)
Where: Customers → D-Tools and review → To review. Pick the customer, or choose "Not a customer, skip it". Or tell me the answer here.

| Notion profile | My suggestion |
| --- | --- |
| Spoke Society | Shawn Rice (C-14). Same address, 1325 N Lee St |
| Panorama | Harshul Panwala (C-7). Same address, 14 N Front St |
| Catch | Probably Steve Gargano (C-16) at 2401 Penrose Ave, Catch's billing address. Search "Gargano" in that item |
| Adrian Jones | Not in D-Tools. Add him in D-Tools, or as a new customer in ProTech OS, then pick him. Or skip |

### 2. How should new Notion client profiles keep flowing in? (Phase 2)
New profiles are made for every new client, so the Clients Knowledge Base import needs to repeat. A re-run is safe: it adds only new decisions and a fresh profile entry when a profile changes. Pick one:
- **A. ProTech OS reads Notion itself (my recommendation).** It checks hourly, once live, and needs no bot. Your step (**you only**, it's a secret):
  1. In Notion, go to Settings → Connections → Develop or manage integrations → New integration. Make it an internal integration with **Read content** only.
  2. On the Clients Knowledge Base page, open ••• → Connections and add that integration.
  3. Paste the token into Vercel → protech-os → Settings → Environment Variables as `NOTION_TOKEN`, for Production and Preview, marked Sensitive.
- **B. GrokBot re-runs the import**, for example weekly, using the `crm_import_timeline` tool. It reads Notion with its own access. Needs a ProTech OS bot token with Customers write access.
- **C. I re-run it by hand** whenever you ask.

### 3. Optional D-Tools clean-up (GrokBot can do this)
ProTech OS already handles these, but D-Tools still has the extra records. In D-Tools, archive John Day **C-185** and Jim Raitt **C-179** (duplicates), and archive or delete Kevin Baker **C-215**. Archiving is safer: ProTech OS keeps them hidden either way.

### 4. Google sign-in on the Phase 2 preview (GrokBot can do this, if it has Google Cloud access)
Add this under Authorized redirect URIs on the protech-os Google OAuth client:
`https://protech-os-git-claude-phase-2-pro-tech-audio-video.vercel.app/api/auth/google/callback`

### 5. Phase 2 sign-off
The exit check is met: real D-Tools customers are browsable on the preview, and you've reviewed the matching report (`docs/phase-2-exit.md`). Phase 3 work continues on branch `claude/phase-3`. Say if anything in Phase 2 should change first.

### 6. Intake module: one setting and a few defaults to confirm (Phase 3)
- **`DATA_ENCRYPTION_KEY` (you only, it's a secret).** Codes and passwords on intakes are encrypted with this key. Until it's set, those fields show as switched off, and everything else works. Steps:
  1. On a Mac, open Terminal and run `openssl rand -base64 32`. Copy the line it prints.
  2. In Vercel → protech-os → Settings → Environment Variables, add `DATA_ENCRYPTION_KEY` with that value, for Production and Preview, marked Sensitive.
  3. Keep a copy in your password manager. Without it, saved codes can't be read back.
- **Defaults I chose (say if any should change):**
  - **a. What the client link shows.** Clients see every section except **15 PM recon** (gut read and quote notes). That includes access codes and account credentials, which clients enter themselves. They never see staff notes, and they get their own note box per question.
  - **b. Who sees codes and passwords.** Anyone with Intake **edit** sees them: all four built-in roles. A view-only role sees "hidden".
  - **c. The "elevate." wording** is kept, with ProTech colours and fonts. Rename it to ProTech?
  - **d. Questions asked twice** (Wi-Fi password, lead paint, shoes-off, newborn) are kept, and the later one shows "asked earlier: …".
  - **e. Linking to a customer.** An intake can optionally be linked to a customer, which puts it on their timeline.
  - **f. Client activity.** When a client saves through their link, whoever made the link gets one notification a day.

### 7. Sign module: choices and settings (Phase 3)
- **Word files (A-SGN-09).** Vercel can't run LibreOffice, which the Replit app used to turn .docx into PDF. For now ProTech OS takes PDFs only and asks people to export Word files as PDF. Pick one:
  - **A.** Keep PDF only. Simplest, and free.
  - **B.** A small always-on converter (Railway, about $5 a month). Word files work as before.
  - **C.** A paid conversion service per file.
- **Email.** Sign emails (invitations, codes, completed copies) go through Resend and wait in the queue until you switch email on. Until then staff can use "New link" to copy a signing link and send it themselves. To switch email on (**you only**, a secret):
  1. Add `RESEND_API_KEY` in Vercel → protech-os → Environment Variables, Sensitive.
  2. Set `OUTBOUND_ENABLED` to `true`.
  3. In Sign → Settings, enter a sender address on a domain verified in Resend.
- **`SIGN_NOTIFY_EMAIL` (GrokBot can do this, it's not a secret).** The address that gets copies of completed, voided and declined agreements (the Replit app's ADMIN_EMAIL). Add it in Vercel → Environment Variables.
- **`DATA_ENCRYPTION_KEY`** (item 6) also protects queued Sign emails, which contain signing links. Sending needs it.
- **Defaults I chose (say if any should change):**
  - **a. Sender notifications (open question 6).** The staff member who prepared an agreement gets a ProTech OS notification when everyone has signed or someone declines.
  - **b. Customer link (open question 7).** On send, a "Client" recipient's email is matched to a customer, and the signed agreement then shows on that customer's timeline and customer link.
  - **c. Links after completion (A-SGN-16, not picked).** A signer's link keeps working after completion, so they can re-download, as today.
  - **d. Signing-page branding (open question 4).** The signing page keeps the ProTech mark; the logo and colour settings apply to emails, as today.

### 8. Proposals (Fieldline) is in: defaults to confirm (Phase 3)
Fieldline now runs inside ProTech OS under **Proposals**, with its layout kept and the ProTech colours. Your labor-rate, payment-option and service-plan decisions (D-01, D-02, D-03, D-17) are built: see Proposals → Library → **Rates, payments & plans**. Fieldline's remaining open questions are ported as Fieldline behaves today. Say if any should change:
- **a. Opportunities vs the CRM pipeline.** Proposals keeps Fieldline's own opportunity board (New → Discovery → Estimating → Proposal → Won/Lost), separate from the Customers pipeline. Every Proposals client is linked to its ProTech OS customer, and saved proposal copies and approvals show on that customer's timeline. *My recommendation:* later, link a pipeline lead to its opportunity so both move together. Want that?
- **b. Change orders (question 4).** Kept as Fieldline does it: a separate change order whenever you make one, not one rolling draft per project.
- **c. Fieldline projects vs the Projects module (question 6).** For now an accepted proposal still becomes a Fieldline project (tasks, change orders, milestone payments) inside Proposals. The Projects module is next. *My recommendation:* when it lands, an accepted proposal also creates the ProTech OS project, and Fieldline's project page stays for contract, change orders and payments.
- **d. Catalog (question 8).** Proposals keeps Fieldline's own catalog (with labor hours and price-sheet import). The D-Tools product list stays in Customers → Products. *My recommendation:* let the proposal product picker search D-Tools products too. Want that?
- **e. Approval vs signature (question 9).** Recorded offline approval is kept; Sign is separate. *Possible later:* a "Send for signature" button on a presented proposal.
- **f. Fieldline's live data (question 7).** Fieldline on its own Vercel/Neon isn't touched (read-only rule). Is there real data in it to copy over in the final data move, or only test records? And is any of the older Fieldline code (the `service-plans` branch, the ChatGPT Sites version) still in use (question 5)?
- **g. Who can do what.** Proposals uses ProTech OS roles: view to look, edit to work on proposals, manage for company settings, QuickBooks and labor rates. Built-in roles: Admin manages, Project Manager edits, Virtual Assistant views, Technician has no access.
- **h. Agents.** Fieldline's tools are on the one ProTech OS MCP endpoint as `proposals_*` (e.g. `proposals_draft_proposal`). GrokBot needs a bot token with `proposals:read` / `proposals:write` (Admin → Bot tokens).
- **i. Payments, AI drafting and QuickBooks** stay off until keys are added, as in Fieldline (TEST Stripe only). The variable names are unchanged: `STRIPE_TEST_SECRET_KEY`, `STRIPE_TEST_PUBLISHABLE_KEY`, `AI_PROVIDER` + `OPENAI_API_KEY` or `ANTHROPIC_API_KEY`, `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_REDIRECT_URI` (in ProTech OS this is `https://<your ProTech OS address>/api/proposals/quickbooks/callback`, and the same address goes in the Intuit app), `QBO_TOKEN_ENCRYPTION_KEY` (**you only**, all secrets). No rush.

### 9. Two test fixtures left out because GitHub blocked them (you only, optional)
GitHub's push protection flagged two **fake** Stripe live keys in Fieldline's payment test (they start with `sk_live_FAKE…` and `rk_live_FAKE…`). I left those two test cases out rather than disguise them. The rest of the live-key check still runs. To bring them back, open the two "allow secret" links GitHub showed for the push (repository Security → Secret scanning), mark them as test values, and tell me.

### 10. Projects (materials checklist) is in: defaults to confirm (Phase 3)
Projects now runs inside ProTech OS at **Projects** in the sidebar (address `/jobs`, because `/projects` is the D-Tools list under Customers). Its pages are the app's own; its sidebar became tabs across the top, like Sign. Open questions 2–10 are ported as the app behaves today. Say if any should change:
- **a. Roles (question 7).** Projects **manage** = the app's Admin, **edit** = Manager, **view** = look only. Built-in roles: Project Manager manages, Virtual Assistant views, **Technician has no Projects access**. In the Replit app technicians used it as "User" to update items. *My recommendation:* give Technician Projects **edit**. Want that?
- **b. Three kinds of "project".** D-Tools projects (Customers → Projects), Fieldline projects (Proposals) and these materials-checklist projects are separate records for now. *My recommendation:* make this module's project the one ProTech OS project, linked to the D-Tools project and the accepted proposal. That is a bigger change, best done as its own step.
- **c. Google Calendar lookup ("Get client info from calendar").** It used a Replit-only connector, so it says "not connected" for now. Connecting Google Calendar for ProTech OS is a separate setup step. Want it?
- **d. Package sync (ProTrack).** It talks to the ProTrack Replit app, so it stays off until ProTrack is inside ProTech OS (Phase 4). Stock deductions to Inventory now work inside ProTech OS (item 11h).
- **e. Items asked about before:** comments stay bot-only (question 2); calendar lookup overwrite behaviour unchanged (3); client-supplied staging as today (4); Archived/On Hold under "Active" (5); "Taken" counts as Unstaged (6); statuses Active, Complete, On Hold, Archived (9); both CSV exports kept (10). The unused pieces (question 8) were not carried over.
- **f. Bots.** The app's tools are on the one ProTech OS MCP endpoint as `projects_*` (Gavin's routines need the new names and a bot token with `projects:read` / `projects:write`). The four user-admin tools are gone (users are managed in ProTech OS).

### 11. Inventory is in: defaults to confirm (Phase 3)
Inventory Pro now runs inside ProTech OS at **Inventory** in the sidebar, with its own sidebar and pages kept. Say if any of these should change:
- **a. Roles.** Inventory **manage** = the app's admin, **edit** = technician, **view** = viewer. Built-in roles: Admin manages; Project Manager and Technician edit; Virtual Assistant views. The app's admin-only actions (such as adding locations) need manage, so only Admin can do them.
- **b. Alerts.** Low-stock, low-wire and "order placed" messages now arrive as ProTech OS notifications (the bell) for people with Inventory manage, not in Slack (D-16).
- **c. Text-message commands (ClickSend).** Off. Replies need `OUTBOUND_ENABLED=true`, and ClickSend's incoming-text webhook can't reach ProTech OS yet because it sits behind sign-in. Keep using the Replit app for texts until we switch this over together. Gavin conflict alerts are off too.
- **d. Item photos (open question 4).** New photos go to ProTech OS private storage. The Replit app's existing photos are on its own disk and get copied in the final data move. Do you know if production has photos worth keeping?
- **e. Voice commands.** Need an OpenAI key (`OPENAI_API_KEY`, **you only**, a secret; the same key Proposals AI drafting can use). Vercel has no ffmpeg, so recordings go to Whisper as recorded. I couldn't test this without the key, so check voice once the key is in.
- **f. Open questions, as built:** password reset gone (ProTech OS sign-in replaces it, Q2); search still shows reserved Projects stock (Q3); SMS rules as the code does them, 0.6 confidence and can create items (Q5); D-Tools alias import maps Model only (Q6); old `api_keys` and chat tables not carried over (Q7); Low Stock page counts devices at 0 (Q8); deductions in `flag` mode, `restore` available (Q9).
- **g. Bots.** Tools are `inventory_*` on the one ProTech OS MCP endpoint (76 tools; the four user tools are gone). GrokBot needs a bot token with `inventory:read` / `inventory:write` (Admin → Bot tokens, GrokBot can make it if it's signed in as admin).
- **h. Projects → Inventory deductions are connected.** When a Projects item moves from Inventory to Van or On-site, ProTech OS takes it out of Inventory stock within a minute, exactly once, using both apps' own rules (reserved Projects copies first, van vs warehouse goes to review). It all happens inside ProTech OS; the live Replit apps are never called. The Projects settings "Inventory app" and "Inventory webhook" switch it on and off, as before. While testing this I found and fixed a bug that would have made every deduction fail in ProTech OS.

### 12. Side-by-side screenshots for the Phase 3 exit: pick a way (Phase 3)
The exit check needs each page next to its Replit original. The Sign, Proposals, Projects and Inventory apps need a sign-in, and I don't sign into your live apps. I tried running each app's own code locally instead, but its packages come from Replit's private package mirror. A safety check stopped me from redirecting the install to the public npm registry, so I left it. Pick one:
- **A. Screenshots from the live apps (you, or GrokBot if it can sign in to them).** Only looking, nothing changed. I'll send the list of pages and widths.
- **B. Allow the local run.** Say that installing these apps' packages from the public npm registry is fine, and I'll run each Replit snapshot on a scratch database and take both sides myself.
- **C. Skip side-by-side for these four** and rely on the tests plus your own look at the preview.

### 13. Bugs that are also in the Replit apps: fix them in ProTech OS? (Phase 3)
Testing every feature found these. They behave the same in the live Replit apps today, so I didn't change them without asking. Each has a test ready that will pass once fixed. My recommendation: fix all three.
- **a. Projects: "Regenerate" / "Retry" on the technician checklist does nothing.** It returns the existing checklist instead of making a new one.
- **b. Projects: choosing "Returned" doesn't clear "Tested".** The page sends it, but the server drops it, so returned items still count as tested.
- **c. Inventory: the SMS approved-sender check matches partial numbers.** A text from a number ending in the same last few digits as an approved number (or with no number) is accepted and can change stock. Texts can't reach ProTech OS yet, so there's no risk until SMS is switched over. The fix compares whole 10-digit numbers.

Two smaller things in Projects, also as on Replit, not tested: the "Unstaged" count includes Returned items that the Unstaged filter hides, and the Invoice / PO number can only be filled by an import (the app and bots can't set it). Say if you want either changed.

## Done
- Matching report decisions (D-22): applied on the preview.
- Notion source (D-23) and opportunities (D-24): recorded and built.

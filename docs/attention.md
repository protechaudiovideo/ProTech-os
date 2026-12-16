# Needs Ben's attention

A running list, newest last. Each item says whether GrokBot can do it. Items that need your own login or a secret are marked **you only**.

## Status (Dec 12, afternoon): leaving D-Tools, pin to proposals (D-43)

Both are built, tested and on the preview. Nothing reaches a client, and D-Tools is only read.

1. **D-Tools move-out** (**you only**, Admin): open Admin → Data move → **D-Tools move-out**.
   - Press **Dry run**. It reads D-Tools and writes nothing. Look at its report: totals, field names, and the labor-time unit.
   - Then press **Import now** and work the "Needs you" list.
   - When you are happy, press **Cut over**. It switches off the D-Tools syncing; **Undo** switches it back on.
   - Details: `docs/features/dtools-move.md`.
2. **Plaud pin → draft proposal** (**you only**: your Zapier login and your keys). The three steps are in `docs/features/consultations.md`:
   - make the webhook address on Admin → Integrations → **Plaud recorder**;
   - paste it into your Zap in place of GrokBot's address;
   - paste your Claude API key on the same card (and a Deepgram key if the Zap sends audio without a transcript), then switch the card on.

   No Vercel steps are needed: the encryption key for pasted keys is already set.
3. Drafts default to "medium" effort, for speed. If drafts miss items, ask for it to be raised to "high".

## Status (Dec 13, morning)

**Everything in the platform plan was built overnight** (D-42). The list of what was built, what to check and what to switch on is in `docs/overnight-build-2026-12-12.md`. Its items are the newest on this list.

## Status (Dec 10, morning)

**Phase 4 approved** (D-32). **Phase 5: Account Balances is built** on branch `claude/phase-5` (D-33) and passes its tests against practice copies of the three sites; it now needs the real sites (item 22). Banks (Plaid) and Rocket Money are left out for now. **Phase 6 (data move) tooling is built** (Admin → Data move: all ten apps with data, plus their files; `docs/phase-6-plan.md`, item 23). The first rehearsal ran on real data Dec 11: 9 of 10 apps copied, 0 failed checks (`docs/phase-6-rehearsal.md`, item 23e). The production steps are written up in `docs/go-live.md`.

**To make the balances work I need your logins in Vercel (item 22).** Everything else below is open but not blocking.

Item 18a is done (D-34). For the end: `docs/go-live.md` (every production setting and switch, and what starts running) and `docs/grokbot-switch.md` (how GrokBot and Gavin move to one ProTech OS address and token). Secrets only you can add, whenever you're ready: `DATA_ENCRYPTION_KEY` (items 6 and 22), `RESEND_API_KEY` (item 7), `OPENAI_API_KEY` (items 8i, 11e).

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
- **Word files: done (Ben, Dec 9, free option).** Word files are converted to PDF inside ProTech OS, with no extra server or service. The Replit app's safety checks still apply. The layout is close to Word but not identical: plain agreements (text, headings, tables, images, page breaks) come out right, and unusual layouts (text boxes, columns, tracked changes) may shift. You always see the PDF in the editor before sending.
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
- **a. Roles (question 7). Done (Ben, Dec 9):** Technicians now have Projects **edit** (the app's Manager level), so they can update items as before. The preview's built-in Technician role is switched by migration 0010 unless an admin already changed it.
- **b. Three kinds of "project".** D-Tools projects (Customers → Projects), Fieldline projects (Proposals) and these materials-checklist projects are separate records for now. *My recommendation:* make this module's project the one ProTech OS project, linked to the D-Tools project and the accepted proposal. That is a bigger change, best done as its own step.
- **c. Google Calendar lookup ("Get client info from calendar").** It used a Replit-only connector. *(Dec 14, D-44: it now reads the one Google Calendar you connect in Admin → Integrations → Google Calendar → **Connect Google Calendar**; see integrations.md "What Ben does".)*
- **d. Package sync (ProTrack).** Now reads the ProTrack module inside ProTech OS (never the Replit app). Still off by default: switch it on in Projects → Settings → Features when you want it. Stock deductions to Inventory now work inside ProTech OS (item 11h).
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

### 15. KGEAR Calculator is in: defaults to confirm (Phase 4)
KGEAR now runs inside ProTech OS at **KGEAR Calculator**. Its matching engine is the app's own code, unchanged, and gives the same answers as the Replit app on 1,312 test cases. Say if any of these should change:
- **a. Technicians: done (Ben, Dec 9).** Technicians have KGEAR **edit** and save their own projects (migration 0012 switches the built-in role).
- **b. Open questions kept as today:** no "overpowered" warning (Q1); 70V/100V speakers still not matched (Q2); catalog stays in code, no prices (Q3); amp peak watts compared with speaker power (Q6). The two unused endpoints are now GrokBot tools `kgear_match` and `kgear_recommend` (Q5).
- **c. Bugs also in the Replit app, kept as they are unless you say:** two zones with the same name and type merge into one result card; on a phone, a long speaker name pushes its remove (✕) button off screen.

### 16. Origin Calculator is in: defaults to confirm (Phase 4)
Origin now runs inside ProTech OS at **Origin Calculator**, with its 134 speakers and 20 amps. Its calculator gives the same answers as the Replit app on 138 test projects. Your earlier picks are built: one load scale everywhere, so the screen and PDF agree (D-13); ProTech OS roles instead of the app's permission switches (D-14); and the audit fixes you chose (D-20). Say if any of these should change:
- **a. Who does what.** View: use the calculator, datasheets and PDF, and open your own projects. Edit: also save, duplicate, delete and share. Manage: also the Database page, catalog edits, datasheet uploads and Analytics.
- **b. Unused pieces.** Three are kept for now because they can still be reached, though no screen uses them: "find amplifier", "check matching" and datasheet uploads. Your audit pick A-ORG-17 suggested dropping them. Drop them?
- **c. Bugs also in the Replit app, kept as they are unless you say:** the Dashboard shows speaker counts joined as text ("00204 speakers" instead of 6); Analytics lists speaker codes instead of names; the PDF's ⚠ ✓ ✗ symbols don't print. Fix them?
- **d. Phase 6 note:** the 27 datasheet PDFs need copying from Replit in the final data move.

### 17. Rack Builder is in (Phase 4)
Rack Builder runs inside ProTech OS at **Rack Builder**, ported exactly as it is (your D-08: it gets reworked later, so its 12 questions are deferred). Roles: Admin manages (the app's admin), Project Managers edit (team), Technicians view: they can look, check racks and export PDFs. Things to know:
- **AI features** (PDF extraction, AI arrange, artwork) need `OPENAI_API_KEY` (**you only**, a secret). D-Tools imports use the keys you already set.
- **Uploads over 4.5 MB** (up to the app's 10 MB) will fail on Vercel, which caps request size. Fine for most PDFs. Say if big uploads matter and I'll route them straight to file storage the way Sign does.
- **Bugs also in the Replit app, kept for the rework:** adding a duplicate maker + model gives a confusing error; on the Standards page, the group order says "top to bottom" but the rule reads it bottom to top.
- **Phase 6:** its files copy from Replit storage into ProTech OS file storage in the final data move.

### 18. Timeclock is in (Phase 4)
Timeclock runs inside ProTech OS at **Timeclock**. Your rules are built: Reports use the QuickBooks Sunday–Saturday period, and there is one overtime rule everywhere (over 40 hours in a Sunday–Saturday week, after drive time). Slack alerts are now ProTech OS notifications. All 17 audit fixes you picked are in.
- **a. Done (Dec 10, D-34):** Project Managers have Timeclock edit: Reports and everyone's time, but only Admin sees payroll, paychecks and Wise. Nothing to set on the Users page; it's automatic. **Note:** GrokBot's token must belong to an Admin for its Timeclock tools (payroll, users) to work.
- **b. Defaults:** settings like reminder times and drive allowance are now company-wide, not stored on one admin's account. Only admins can delete time entries. Technicians see approved and rejected requests from the last 30 days, and are told when a request is rejected. Bot edits stay locked once a paycheck covers the period; web edits don't (as today).
- **c. Off until you switch it on:** the automatic Wise send is disabled (it also had a bug that would have paid total minus the fee). Google Calendar's 7 AM digest reads the calendar you connect in Admin → Integrations (D-44); until then it says "not connected". Wise status and quotes need `WISE_API_TOKEN`, and address search needs `GOOGLE_PLACES_API_KEY` (both **you only**).
- **d. Bug also in the Replit app:** "Record a Day" drops the address typed in the form. Fix it?

### 19. Auto SMS is in: texting is off until you switch it on (Phase 4)
Auto SMS runs inside ProTech OS at **Auto SMS**, starting in Dry Run with sending off. The 25 audit fixes you picked are in, and texts sent to or from a matched customer go on their timeline.
- **a. To go live (you only, secrets):** add `CLICKSEND_USERNAME`, `CLICKSEND_API_KEY`, `CLICKSEND_FROM` and `AUTOSMS_WEBHOOK_SECRET` (at least 16 characters) in Vercel. Point ClickSend's inbound rule at `/api/webhooks/autosms/clicksend/<that secret>`, then set `OUTBOUND_ENABLED=true`. Until then, texts that would go out are saved as **Held** and shown on the page.
- **b. Rotate:** treat the current ClickSend key and Slack webhook as exposed, since they sat in the old app's database (audit A-SMS-03). Make new ones when you set this up.
- **c. Google Calendar** uses the one calendar you connect in Admin → Integrations (D-44): press **Connect Google Calendar** there and sign in with your Google account. Until then it shows "not connected".
- **d. Defaults:** one text per appointment, as today (the 2-hour consultation reminder could never fire, so it's no longer added). Send Now approves a queued text in Manual Approval mode. Texts more than an hour late are still dropped, and the help text now says so.
- **e. Bugs also in the Replit app, kept unless you say:** Send Now says "sent" even when ClickSend refuses; deleting a template that's in use fails without a message.

### 20. Mission Control is in: GrokBot needs a new token (Phase 4)
Mission Control runs inside ProTech OS at **Mission Control**, with the sign-in you picked (D-30): your normal ProTech OS login, a revocable device link for the TV, and GrokBot pushing questions and tasks with a ProTech OS bot token. The old `/k/<token>` link is gone. Answers you give while sending is off are saved as **held** and go to Grok once it is on.
- **a. GrokBot token (you only, it is a secret):** in ProTech OS, Admin > Bot tokens, make a token for GrokBot with the `missioncontrol:write` scope, and give it to GrokBot in place of the old `MC_PUSH_KEY`. The push addresses are the same paths under `/api/missioncontrol/`.
- **b. Grok webhook (you only, secrets):** add `GROK_WEBHOOK_URL` and `GROK_WEBHOOK_KEY` in Vercel (the same values as the Replit app), then set `OUTBOUND_ENABLED=true` when answers should reach Grok.
- **c. The TV (you only, needs your login):** on your phone or computer, open Mission Control > Settings > Screens, make a device link, and open that link on the TV. The link works like a password for that screen, so don't paste it anywhere else. You can revoke it there any time, and it can only see Mission Control.

### 21. ProTrack is in: Gmail and carriers need your keys (Phase 4)
ProTrack runs inside ProTech OS at **ProTrack**. Slack alerts are now ProTech OS notifications, photos are private (sign-in needed to see them), and the background email check is a ProTech OS job. Roles: Admin manages, Project Managers and Technicians edit, Virtual Assistants view. The audit fixes you picked are in.
- **a. Gmail (you only, needs your Google login):** in Google Cloud, on ProTech's sign-in client, add the redirect `https://<your ProTech OS address>/api/protrack/gmail/callback`, turn on the Gmail API and add the `gmail.readonly` scope. Then connect the mailbox in ProTrack → Settings. ProTrack only reads mail; it can't change anything in Gmail. Connecting needs `DATA_ENCRYPTION_KEY` (item 6). The old Replit connection is not copied.
- **b. Carrier tracking (you only, secrets):** `UPS_CLIENT_ID` / `UPS_CLIENT_SECRET`, `FEDEX_CLIENT_ID` / `FEDEX_CLIENT_SECRET` / `FEDEX_ACCOUNT_NUMBER`, `USPS_CLIENT_ID` / `USPS_CLIENT_SECRET` in Vercel. Without them nothing calls the carriers.
- **c. Defaults (fine unless you say):** one photo is required everywhere (some texts said two); all email scans use one process; the mailbox is whichever admin connects; Amazon cookie sync and bulk "mark picked up" are gone; technicians can still delete packages, as today.
- **d. Bugs also in the Replit app, kept unless you say:** after connecting Gmail the "connected" message never shows; the Projects "Track" link's search isn't used; renaming from the label picker vs the label manager behaves differently; the bot's package list always offers another page when a page is full.
- **e. Projects package sync** stays off until you switch it on (item 10d).

### 22. Account Balances: your distributor logins (Phase 5, **you only**)
The rebuilt Account Balances logs in to Snap AV, Snap One and Origin the way the Replit app does, reads the numbers and saves the browser session encrypted. To test it against the real sites I need these in Vercel → protech-os → Settings → Environment Variables, for **Preview** (add Production later, at go-live):
- `SNAPAV_USERNAME`, `SNAPAV_PASSWORD`
- `SNAPONE_USERNAME`, `SNAPONE_PASSWORD`
- `ORIGIN_USERNAME`, `ORIGIN_PASSWORD`
- `DATA_ENCRYPTION_KEY`: exactly 32 random bytes written in base64 (44 characters ending in `=`). Make one with `openssl rand -base64 32` in Terminal. Plain random text won't work. Keep a copy somewhere safe; it unlocks the saved sessions.

**Then (you only, needs your login):** tell me they're in. I'll redeploy the preview, because settings only reach new deployments. Open **Account Balances** on the preview and press **Run now** on each of the three cards, one at a time. Vercel doesn't run scheduled jobs on previews, so nothing runs by itself there. I read each run's steps from the preview's logs and fix whatever the real sites do differently. You'll see each card's numbers, or the reason it failed, right away. Compare them with the portals if you like.

Use the same logins the Replit app uses (they're in its Replit Secrets). The Replit app keeps running; both logging in to the same account should be fine, but if a site starts asking for a verification code, ProTech OS will show "verification needed" instead of retrying, so the account is never locked. **Paying invoices stays switched off** until you say so.

### 23. Phase 6 (data move): what I'll need from you (**you only**, no rush)
The copy tooling is built (Dec 10): Admin → Data move copies all ten apps that have data, plus their files, and shows checks and unmatched lists. It's tested on local copies of each app's database. To rehearse it on real data:
- **a.** In Vercel → protech-os → Environment Variables, **Preview only**, add each Replit app's production database address (from each app's Replit Secrets, `DATABASE_URL`): `SRC_PROJECTS_DATABASE_URL`, `SRC_PROTRACK_DATABASE_URL`, `SRC_INVENTORY_DATABASE_URL`, `SRC_TIMECLOCK_DATABASE_URL`, `SRC_AUTOSMS_DATABASE_URL`, `SRC_RACKBUILDER_DATABASE_URL`, `SRC_ORIGIN_DATABASE_URL`, `SRC_KGEAR_DATABASE_URL`, `SRC_SIGN_DATABASE_URL`, `SRC_MISSIONCONTROL_DATABASE_URL`. (Intake and Account Balances have no data to copy.) The copy only ever reads them.
- **b. Files** (photos, signed PDFs, uploads): built (Dec 10). For each of Projects, ProTrack, Rack Builder, Sign and Inventory: make an import code in Admin → Data move → Files, paste the one line it shows into that app's Replit **Shell**, press Enter (steps: `docs/phase-6-plan.md` "Files"). It only reads and sends a copy; nothing on Replit changes. Needs your Replit login (you, or GrokBot if you give it access) and a ProTech OS admin login. Decide: (1) who runs it; (2) if the preview has Vercel Authentication on, switch it off for the rehearsal or make a "Protection Bypass for Automation" secret (**you only**); (3) Inventory photos uploaded through the published app are probably lost (Replit doesn't keep that disk), the check will list them.
- **c. Rehearsal database (decided Dec 11, D-35; settings added and preview rebuilt on it, Dec 11 12:06 AM ET):** the Neon branch `rehearsal-preview` (schema only). Previews use it through a new **Preview-only** setting, so the Neon integration's shared entries stay untouched. **You only:**
  1. In Vercel, add `REHEARSAL_DATABASE_URL` for **Preview** only, set to the `rehearsal-preview` branch's pooled connection string (from Neon → the branch → Connect).
  2. ~~SETUP_TOKEN, /setup, re-inviting~~: not needed. The preview build brought across the 5 existing ProTech OS accounts from the main database (Dec 11), so everyone signs in to the rehearsal preview with their usual login. `SETUP_TOKEN` can stay or be removed.
  Production and the main branch are never touched. Removing `REHEARSAL_DATABASE_URL` puts previews back on main.
- **e. Rehearsal results (Dec 11): `docs/phase-6-rehearsal.md`.** 9 of 10 apps copied, 0 failed checks. The column warnings are fixed. Customers now come from D-Tools on the preview build. Two things for you, no rush: (1) add `SRC_KGEAR_DATABASE_URL` (Preview only), the one address still missing; (2) invite the people listed under Admin → Data move → Unmatched (about 5 staff whose app email has no ProTech OS account). The next preview build copies those apps again by itself.
- **d. Preview protection (you only):** the file export runs from each Replit app's Shell, which can't sign in to Vercel. For the rehearsal, either turn off Vercel Authentication on previews for that time, or create a "Protection Bypass for Automation" secret in Vercel and type it into the Shell.

## Done
- Item 14 (Dec 9): Mission Control sign-in, yes to all (D-30): ProTech OS login, a revocable device link for a TV, GrokBot pushes the same way with a bot token.
- Item 12 (Dec 9): option B. The Replit snapshots run locally on scratch databases for the side-by-side screenshots (`docs/parity/`).
- Sign Word files (Dec 9): free conversion inside ProTech OS (item 7).
- Item 13 (Dec 9): the three bugs that were also in the Replit apps are fixed in ProTech OS, with tests: Projects Regenerate/Retry now regenerates; Returned clears Tested; Inventory text commands only accept whole approved phone numbers (last 10 digits).
- Item 10a (Dec 9): Technicians have Projects edit.
- Matching report decisions (D-22): applied on the preview.
- Notion source (D-23) and opportunities (D-24): recorded and built.

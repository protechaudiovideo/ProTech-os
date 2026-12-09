# Needs Ben's attention

A running list, newest last. Each item says whether GrokBot can do it. Items that need your own login or a secret are marked **you only**.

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

## Done
- Matching report decisions (D-22): applied on the preview.
- Notion source (D-23) and opportunities (D-24): recorded and built.

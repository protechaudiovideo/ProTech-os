# Parking tickets: feature list

Ben, Dec 13: *"A place for technicians to take a photo of a parking ticket, and then the parking ticket information gets pulled from the photo and then automatically goes and gets uploaded to the Philadelphia Parking Authority website and gets paid, using a credit card that I want to store on file."* ID prefix **PKT**.

**How it is split.** ProTech OS captures the ticket, reads it with Claude, tracks it and decides whether it may be paid. **Penny**, the GrokBot specialist bot that already pays Philadelphia parking tickets on the official PPA site with a card kept in her own vault, pays it and reports back. **ProTech OS never stores card numbers and never pays on the PPA site itself** (no PCI scope, no browser automation on Vercel). Penny works through her ProTech OS bot token and the MCP tools below, like the GrokBot buyers do for purchasing.

Status: built. `S` = server test (`tests/server/parking-tickets.test.ts`, a fake Claude returning fixed JSON: no network), `B` = browser test (`tests/e2e/parking-tickets.spec.ts`, desktop and phone; the capture page and the list are also in `tests/e2e/mobile.spec.ts`).

## The flow

```
photo ──▶ New (reading) ──▶ Needs review ──(fixed, or "Looks right")──▶ Waiting for Ben ──Approve──▶ Ready to pay
                       └──(clean read)──────────────────────────────────▶ Waiting for Ben
                       └──(clean read, auto-pay on, within the limit)──────────────────────▶ Ready to pay
Ready to pay ──Penny claims──▶ Sent to Penny ──reports paid──▶ Paid
                                             ├─reports failed──▶ Penny could not pay ──Try again──▶ Ready to pay
                                             └─reports a higher PPA amount──▶ Waiting for Ben (or goes ahead, see PKT-074)
Waiting for Ben ──Dispute──▶ Disputed        ──Don't pay──▶ Not paying (void)
```

## Who can do what (checked on the server)

| Who | Parking tickets level (default) | Can |
| --- | --- | --- |
| Technicians, Project Managers | edit | Take tickets; see, correct and drop **their own** (before Ben approves). They see their own ticket's amount (it is printed on the ticket they hold). |
| People given "manage" (Roles page or a per-user override) | manage | Every ticket with its amount, totals, CSV, the vehicle list, Mark paid, Try again. |
| Admins (Ben), signed in | (all) | Also Approve / Dispute / Don't pay (inbox or ticket page) and the auto-pay limit. Never a bot token. |
| Virtual Assistants | none | Nothing (give them edit or manage on the Roles page if wanted). |
| Penny (bot token) | `parkingtickets:read` / `parkingtickets:write`, on a person with manage (Ben) | The tools below. |

## Screens

| Where | File | What |
| --- | --- | --- |
| Sidebar → Operations → **Parking tickets** (`/parking-tickets`) | `client/src/pages/parking/ParkingApp.tsx` | Tabs: Tickets (My tickets for technicians), New ticket, Settings (manage). The list: thumbnail, ticket number and plate, vehicle, who, date, due date, amount, Due soon / Overdue badge, status. Filters: Not paid yet, Needs review, Waiting for Ben, Ready to pay, Sent to Penny, Paid, All. Managers: search, totals by month, person and vehicle, **CSV**. |
| `/parking-tickets/new` ("Parking ticket") | `client/src/pages/parking/capture.tsx` | Take a photo (camera, `capture="environment"`), add the back, or pick from the library (up to 4); the vehicle (the short list or typed; the last one remembered); the job you were at (optional: your crew jobs around today first, ★); **Save and read the ticket**. |
| `/parking-tickets/:id` | `client/src/pages/parking/ticket.tsx` | "Reading the ticket…", what needs a look, where it stands (approved by, Penny's claim, PPA amount, why Penny could not pay, the payment with confirmation and receipt), the photos (tap for full size), every field with **Check this** / **Could not read** / **Typed in**, Save changes, **Looks right: send to Ben**, Read again, Approve / Dispute / Don't pay (admin), Send to Penny again, Mark paid, Not paying, and the history. |
| Today | `server/parking/today.ts` | Card **Parking tickets** for everyone with edit: a **Parking ticket** button, your open tickets (managers: also those needing review, Ben's yes, a retry, or due within a week). No amounts. |
| My day, a job page | `client/src/pages/my-day.tsx`, `client/src/pages/crm/job.tsx` | A **Parking ticket** button (the job page opens the capture page with that job picked). |
| Inbox | `client/src/pages/inbox.tsx`, `server/parking/inbox.ts` | "Pay ticket #… $… (plate …, due …)?" with **Approve**, **Dispute**, **Don't pay**. |
| `/parking-tickets/settings` | `ParkingApp.tsx` `SettingsPage` | **Pay automatically up to $X** (off by default; admins), the vehicle list (manage), whether Claude can read photos. |
| Admin → Automations | `shared/automations.ts` | Rule **Parking ticket ready: tell Penny** (off by default, "Leaves ProTech OS"). |

## Data (migration `0041_parking_tickets.sql`, `core` schema, `shared/schema/parking-tickets.ts`)

`parking_tickets` (the read fields, money in cents; Claude's confidence and a flag per field; review reasons; the reading state; vehicle, job, who took it; Ben's decision; Penny's claim; her report: confirmation, amount, paid at, receipt text / link / file and its Files copy; the PPA amount when it differed), `parking_ticket_images` (each photo and its thumbnail, `core.files`), `parking_ticket_events` (the history), `parking_settings` (one row: the auto-pay limit, the vehicles, the claim length). The migration gives existing built-in roles their level (Project Manager and Technician edit, Virtual Assistant none). **No column holds card data.**

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| PKT-001 | Capture page, phone first: camera button (`capture="environment"`), "Add the back", From library, up to 4 photos with previews and Remove | "a place for technicians to take a photo" | `capture.tsx` | B |
| PKT-002 | The browser makes the copies like Photos: longest side ≤ 2000 px JPEG (0.85, stepping down if several photos would pass ~3.9 MB) and a 400 px thumbnail; one framed request (Photos' `frameHeader`) | Under the 4 MB request limit; the server never resizes | `client/src/pages/parking/prepare.ts`, `POST /api/parking-tickets/upload` | S, B |
| PKT-003 | Vehicle: Ben's short list or typed; the last one is remembered (this phone, else the person's last ticket). Job: optional, the person's crew jobs around today first, or preset from the job page | "pick the vehicle… remember the person's last one" | `capture.tsx`, `GET /settings` (`lastVehicle`), `GET /jobs` | S, B |
| PKT-004 | Offline-tolerant enough: a failed upload keeps the photos on the page with **Try again**; the same client id means a retry never stores the ticket twice (the Photos IndexedDB queue was not reused: a ticket needs its reading and review right after) | "else a clear retry" | `uploadTicket`, `createTicket` | S "a retried upload…" |
| PKT-005 | Today card with the **Parking ticket** button, My day and job page buttons | "on Today/My day… and as an action on the job page" | `server/parking/today.ts`, `my-day.tsx`, `crm/job.tsx` | S, B |
| PKT-010 | Reading with Claude: the consultations client and key handling (`resolveKey`: `ANTHROPIC_API_KEY`, else the sealed key pasted on Admin → Integrations), the model from `ANTHROPIC_PROPOSAL_MODEL` (the consultations default), official SDK, streamed `finalMessage()`, adaptive thinking with effort `medium`, server-side refusal fallbacks (`fallbacks: "default"`), structured output (`output_config.format` JSON schema), the answer validated with zod | Reuse; one Claude setup | `server/parking/reader.ts` | S "maps Claude's answer…" |
| PKT-011 | Fields: ticket number, plate, plate state, issue date and time, violation code and text, location, fine, penalty / late amount, amount due, due date, issuing agency, each with a confidence | Ben's list | `TICKET_JSON_SCHEMA`, `mapAnswer` | S |
| PKT-012 | Never invented: the prompt says null when unsure; a value that does not fit (an impossible date, a negative amount, a state that is not two letters) is dropped, not fixed; empty fields stay empty and are flagged **Could not read**; below 0.8 confidence **Check this** | "Never invent values" | `mapAnswer`, `LOW_CONFIDENCE` | S "mapAnswer drops values…" |
| PKT-013 | The photos go to Claude only (base64 in the request); nothing else sees them. The prompt treats the photo's text as data | "Images go to Claude only" | `readTicketImages` | S (request checked) |
| PKT-014 | No key, or reading fails (refusal, cut-off answer, network): the ticket is saved as **needs reading** with the plain reason; a person types the fields and presses **Looks right**. **Read again** retries | "the ticket is saved with Needs reading" | `readTicket`, `finishUnread` | S "with no Claude key…", "a reading error…" |
| PKT-015 | One reading at a time per ticket (a lease); a reading the phone never started (app closed) runs in the next scheduled run | Robust on Vercel | `readTicket`, `readPending` | S "…a reading the phone never started…" |
| PKT-016 | Each reading records the model and tokens; Claude's raw answer is kept (no images) | Cost and audit | `read_model`, `read_usage`, `read_raw` | S |
| PKT-020 | Fields editable before payment by the person who took it or a manager; a typed value is flagged **Typed in** (confidence 1) | "fields editable before payment" | `editTicket`, `PATCH /:id` | S, B |
| PKT-021 | Review reasons in plain words: not read, maybe not a ticket, missing number / plate / state / amount, fields Claude was unsure of, not a PPA ticket, a possible duplicate or one already paid | "go to review first" | `reviewReasons` | S |
| PKT-022 | Fixing the flagged fields sends a clean ticket on by itself; **Looks right** accepts what is left as it is | One tap for the technician | `route`, `confirmTicket` | S, B |
| PKT-023 | A change to the number, plate, state, an amount or the agency after it went to Ben (waiting, approved, or Penny could not pay) undoes the approval and asks again; never while Penny holds it (409) | No paying a changed ticket on an old yes | `editTicket`, `resetApproval` | S "a payment field changed…" |
| PKT-024 | Not paying: the person who took it (before Ben's yes) or a manager; a duplicate waiting on it goes on | Wrong photo, a duplicate | `voidTicket` | S |
| PKT-030 | List: your own (edit) or everyone's (manage), newest first, filters and search | "technicians see their own" | `listTickets`, `GET /api/parking-tickets` | S, B |
| PKT-031 | Duplicates by ticket number (letters and digits only, any case) and plate (when both have one); voided tickets do not count; one already paid says so | "duplicate detection by ticket number (+ plate)" | `findDuplicate` | S "…a duplicate waits…", "…already-paid number…" |
| PKT-032 | Due-date badges: **Due soon** (within 7 days) and **Overdue**, for unpaid tickets | Ben's list | `dueStateFor` | B |
| PKT-033 | Totals by month (issue date), person and vehicle; voided tickets left out; paid ones at what was paid | "totals by month and by person/vehicle" | `totalsOf` | S |
| PKT-034 | CSV export (manage) with every field, who, approval and payment; cells starting with = + - @ are quoted | "CSV export" | `GET /export.csv` | S |
| PKT-040 | Approval rule: everything waits for Ben ("Waiting for Ben", an inbox item) unless the auto-pay limit is on **and** the read was clean (sure of every field, PPA, no duplicate, nothing typed or accepted by a person) **and** the amount is within it; then it goes straight to Penny and Ben is told | "default off → every ticket needs Ben's one-tap approval" | `route`, `autoPayEligible` | S "the auto-pay limit…" |
| PKT-041 | Inbox item "Pay ticket #… $… (plate …, due …)?" with the violation, place, who and vehicle; **Approve / Dispute / Don't pay**; only a signed-in admin; deciding on the ticket page settles it; a newer request (a change, a higher PPA amount) replaces the older item | "one-tap approval in the inbox" | `server/parking/inbox.ts`, `shared/inbox.ts` (`parking_ticket`) | S "Ben answers in the inbox…", B |
| PKT-042 | Over the limit, unsure, edited, accepted as is, or not PPA: always Ben | "above the limit always Ben" | same | S |
| PKT-043 | A non-PPA ticket cannot go to Penny (she pays PPA only): it stays in review saying so; a manager can **Mark paid** after paying it another way | "flag others" | `reviewReasons`, `markPaidByHand` | S |
| PKT-044 | Settings: the auto-pay limit (admins), the vehicle list (manage); audited | "Pay automatically up to $X" | `PUT /settings` | S |
| PKT-050 | When a ticket becomes Ready to pay, one push to GrokBot through the automations' webhook (`GROK_WEBHOOK_URL`): type `parking_ticket_ready`, ticket id and number, plate and state, amount, due date, agency, who approved, a link, and `claim_with` the tools | "a push to GrokBot… parking ticket ready" | `server/parking/grokbot.ts` | S |
| PKT-051 | Held (recorded with its exact body) unless the switch **Parking ticket ready: tell Penny** (Admin → Automations, default **off**) is on **and** `OUTBOUND_ENABLED=true` and the webhook is set up | Hard rule | `holdReason` | S "is held while…" |
| PKT-052 | Once per approval (dedupe: ticket + the time it became ready); Try again is a new one | "Once per approval" | `ticketPushKey` | S "…once per approval…" |
| PKT-053 | The outbox (every 15 minutes) sends held and failed pushes once allowed, while the ticket is still ready to pay for that approval; others are "no longer needed". Summaries carry no amounts (project managers read the Automations page) | Same outbox pattern as AUT-023 | `sendQueuedTicketPushes` | S |
| PKT-060 | Paid: status Paid, the PPA confirmation number, amount, paid-at and receipt on the ticket; the technician and Ben are told; no more reminders | "After payment" | `reportPaid`, `tellPaid` | S "…reports paid…" |
| PKT-061 | The receipt is filed in Files in the company folder **Parking tickets** (made once, admins only because receipts show amounts): the attachment, or a .txt with the confirmation, amount, date, link and text. The ticket keeps its own copy | "in Files under a company folder Parking tickets" | `server/parking/receipts.ts` | S |
| PKT-062 | A paid amount different from the approved one is flagged to Ben | Proof, not claims | `reportPaid` | – |
| PKT-063 | Card numbers never get stored: a 13–19 digit run that passes the Luhn check in a receipt is replaced with "[card number removed]" | "no card data anywhere" | `redactCards` | S |
| PKT-070 | MCP `parking_tickets_ready` (read): approved, unclaimed tickets (plus this token's claims and claims that ran out) with everything Penny needs and her rules | Penny's hand-off | `server/parking/tools.ts` | S |
| PKT-071 | MCP `parking_ticket_claim` (write): an atomic lock for about 60 minutes; another bot is refused; only the claimant can report | Never paid twice | `claimTicket` | S |
| PKT-072 | MCP `parking_ticket_report_paid` (write): requires the PPA confirmation number, amount paid, paid-at and a receipt (text, https link, or a base64 PDF/PNG/JPEG/text under 3 MB) | Proof | `reportPaid` | S |
| PKT-073 | MCP `parking_ticket_report_failed` (write): the reason; releases the claim; tells Ben (and managers) | | `reportFailed` | S |
| PKT-074 | MCP `parking_ticket_report_changed` (write): the PPA amount and what it says. Within what Ben approved (or within the auto-pay limit for a ticket that could have been paid automatically) → `payNow: true`; otherwise back to Ben (new inbox item with both amounts), claim released, `payNow: false` | "the PPA amount differs" | `reportChanged` | S |
| PKT-075 | MCP `parking_ticket_get` (read) | | `tools.ts` | – |
| PKT-076 | Tools need the `parkingtickets:read` / `parkingtickets:write` scopes **and** a token person with Parking tickets manage; photo links open with the token | Bot tokens respect scopes | `assertManager`, `registerTool` | S "tool access…" |
| PKT-080 | Daily run `parking-tickets-daily` (12:47 UTC): reminders to Ben (manage) for unpaid tickets due within 3 days, and once more when overdue (once each); disputed, paid and dropped tickets get none | "A daily job: reminders" | `sendDueReminders`, `server/parking/jobs.ts` | S "reminds Ben…" |
| PKT-081 | Stale claims (Penny's hour ran out without a report) go back to Ready to pay | "stale claims released" | `releaseStaleClaims` | S |
| PKT-082 | `parking-tickets-frequent` (every 15 minutes): the push outbox and readings that never ran. Both in `vercel.json` | | `jobs.ts` | S |
| PKT-090 | `parkingtickets` module (Operations, "Parking tickets"); defaults Project Manager edit, Technician edit, Virtual Assistant none; admins all | Per role and per user, like every module | `shared/modules.ts`, migration 0041 | S |
| PKT-091 | Technicians see only their own tickets (404 for others', photos included); amounts only to managers and to the ticket's own technician | "technicians see their own" | `canSeeTicket` | S "technicians see only their own…" |
| PKT-092 | Photos and receipts only through the server (`/api/parking-tickets/:id/images/…`, `/receipt`), never public URLs | No public file URLs | `routes.ts` | S |
| PKT-093 | Every change is audited (`parking.captured`, `edited`, `confirmed`, `approve`, `dispute`, `void`, `retry`, `marked_paid`, `settings_changed`, `exported`; tool calls as `tool.<name>`) and in the ticket's history | Who did what | `routes.ts`, `addEvent` | – |

## For Penny

Paste this into Penny's standing rules. Her ProTech OS bot token needs the scopes **`parkingtickets:read`** and **`parkingtickets:write`** and must belong to a person with Parking tickets "manage" (Ben's account). The endpoint is the usual ProTech OS MCP address (`/mcp`); the REST mirror is `POST /api/agent/tools/<name>` with `Authorization: Bearer <token>`.

> **Paying ProTech parking tickets (ProTech OS connector)**
>
> ProTech OS reads each ticket and Ben decides whether to pay it. You only pay tickets ProTech OS lists as ready, only on the official Philadelphia Parking Authority site, with the card in your own vault. Never send card numbers to ProTech OS.
>
> 1. Call **`parking_tickets_ready`**. Each ticket has `ticketId`, `citationNumber`, `plate`, `plateState`, `amount` (dollars Ben approved), `fine`, `penalty`, `dueDate`, `issueDate`, `violation`, `location` and `photos` (links; open them with your token as a Bearer header if you need to see the ticket).
> 2. Call **`parking_ticket_claim`** with the `ticketId` before you open the PPA site. If the claim is refused, someone else has it: leave it. The claim lasts about an hour.
> 3. On the PPA site, look the ticket up by `citationNumber` (and `plate` / `plateState`). Check the number and plate match.
> 4. If the PPA site shows **a different amount** (a penalty was added), call **`parking_ticket_report_changed`** with `ppaAmount` (dollars) and `detail` (what the site says) **before paying**. Pay only if it answers `payNow: true`. If `payNow: false`, do not pay: it went back to Ben, and it will come back in `parking_tickets_ready` once he approves the new amount.
> 5. After paying, right away, call **`parking_ticket_report_paid`** with:
>    - `confirmationNumber`: the PPA confirmation number;
>    - `amountPaid`: dollars charged;
>    - `paidAt`: when it was paid (ISO date and time, e.g. `2026-12-13T15:04:00-05:00`);
>    - the receipt: `receiptText` (paste the confirmation page text, without the card number), `receiptUrl` (https), or `attachmentBase64` + `attachmentName` + `attachmentType` (PDF, PNG, JPEG or text, under 3 MB).
> 6. If you cannot pay it (PPA site down, ticket not found, already paid, card declined), call **`parking_ticket_report_failed`** with the reason. Ben is told and can send it to you again.
> 7. Never pay a ticket that is not in `parking_tickets_ready`, never pay one twice, never pay more than `payNow` allows, and never put card numbers in anything you send to ProTech OS (a card number in a receipt is removed anyway).
>
> ProTech OS may also push you a note "parking ticket ready" (type `parking_ticket_ready`) when Ben approves one; the tools above are the source of truth.

## Notes and decisions made for Ben

- **"Waiting for Ben" is its own status** between Needs review and Ready to pay (the list in the request had no name for "waiting for your yes"). Needs review means a person must look first; Waiting for Ben means it only needs his tap.
- **Auto-pay is for clean reads only**: Claude sure of every important field, a PPA ticket, no duplicate, nothing typed or accepted as is by a person. Anything a person fixed or accepted always goes to Ben, even under the limit. The limit is off by default.
- **Penny pays PPA tickets only.** A ticket from another agency stays in review saying so; pay it another way and use **Mark paid** (a manager), or **Not paying**.
- **Report changed**: within what Ben approved, Penny pays. More than he approved goes back to him, unless the auto-pay limit is on, the ticket could have been paid automatically and the new amount is within the limit.
- **Who manages tickets**: admins only by default. Give Mike or a bookkeeper "manage" on the Roles page (per user) if they should see everyone's tickets and amounts; Ben's decisions stay with admins.
- **Technicians can drop their own ticket** (Not paying) until Ben has approved it (a wrong photo, a duplicate), and correct it until Penny starts paying.
- **The receipt folder in Files is admins only** (receipts show amounts). The ticket keeps its own copy, so emptying the Files trash never loses a receipt.
- **The photos upload queue** of Photos was not reused: a ticket is read and checked right after it is taken, so the capture page keeps the photos with a Try again button instead (and a retry never makes a second ticket). A reading that never started is done by the next scheduled run.
- **QuickBooks**: not built. The accounting module sends invoices, payments and Stripe fees; there is no seam yet for a company expense (an expense account, a payment account and a new record kind would be needed). Left for later; the CSV export gives the bookkeeper the numbers meanwhile.
- **Claude's effort** for reading is `medium` (a short, visual extraction); the model follows `ANTHROPIC_PROPOSAL_MODEL` like consultations.
- Notifications use the "everything else" category (in the app and on the phone by default).

## Before going live

1. Run migration `0041_parking_tickets.sql` (it may be renumbered at merge). Check Admin → Roles: custom roles start with no Parking tickets access.
2. A Claude key must be set for reading (`ANTHROPIC_API_KEY`, or pasted on Admin → Integrations → Plaud recorder with `DATA_ENCRYPTION_KEY`). Without one, tickets are saved as "needs reading" and typed in.
3. Make Penny's bot token (Admin → Bot tokens) on Ben's account with `parkingtickets:read` and `parkingtickets:write`, and paste "For Penny" above into her rules. Optionally set `APP_URL` so the photo links in her tools are absolute.
4. To push "parking ticket ready" to GrokBot: `GROK_WEBHOOK_URL` / `GROK_WEBHOOK_KEY` (already set for Mission Control), switch **Parking ticket ready: tell Penny** on in Admin → Automations, and `OUTBOUND_ENABLED=true`. Without the push Penny still finds approved tickets with `parking_tickets_ready`.
5. Add the vans on Parking tickets → Settings. Leave **Pay automatically** off until a few tickets have gone through.
6. Crons `/api/jobs/parking-tickets-daily` and `/api/jobs/parking-tickets-frequent` are in `vercel.json`.
7. On an iPhone: take a real ticket photo and check what was read before turning auto-pay on.

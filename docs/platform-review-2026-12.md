# ProTech OS: platform review and plan (December 2026)

Ben asked for an honest, in-depth review of ProTech OS as it stands. He wanted it reviewed both as a software developer and as the head of an AV company, and a plan to make it the platform the business actually runs on. This review draws on:

- about 130 Notion pages: SOPs, standing rules, the GrokBot team directory, the CEO operational review, Weekly Business Logs, Slack digests and meeting notes;
- a hands-on review of every module with sample data, on desktop and phone, with about 100 screenshots;
- a deep dive into Rack Builder;
- research into what ADI/Snap One, D-Tools, Amazon, B&H, Home Depot, QuickBooks, the carriers and JustCall actually offer for connecting systems.

Nothing in Notion, on Replit or at any vendor was changed. Everything here is a proposal. None of it gets built until Ben says so.

---

## Decisions so far (Ben, Dec 12)

- **D-Tools gets replaced completely.** Once the app is fully built, proposals are made and sent from ProTech OS. Until then ProTech OS mirrors D-Tools (decision D-36).
- **Ordering: ProTech OS prepares orders and GrokBot places them** through a connector (ProTech OS tools GrokBot calls). GrokBot reports back the order number, total, ship method and proof, and the app checks them against what was approved (D-37).
- **Bots are GrokBot only;** OpenBot is not used. **Linear stays** for issues and outstanding topics. The ProTech OS inbox covers decisions and purchase approvals inside the app (D-38).
- **Technicians have no purchasing.** Mike can see prices for sundries, but not the business's finances (D-39).
- **Labor:**
  - $250/hr when it's Mike and Jules.
  - $295/hr when Alman is on the project, which will be most projects.
  - The 40% invoice is due on the first install day, which is equipment delivery day (D-40).

- **Mike has no set purchase limit. Change-order labor is $125/hr per technician.** When orders are placed follows the existing Notion buy-out rules (D-41).
- **Quick fixes: go ahead** (D-41).

The rest of the questions in section 8 are still open.

- **Build everything in this plan** (D-42, Dec 12 night). Done overnight on `claude/phase-5`; what was built and what needs Ben is in `docs/overnight-build-2026-12-12.md`.

---

## 1. The short version

**What the business needs.** ProTech's problems are not a missing app. They are things falling between apps. The same pain points come up week after week in the logs, the audits and the meetings:

1. **The right equipment isn't on site.** This came up in about 10 of the last 11 weeks: wrong amp, a gate sensor never ordered, a mount counted twice, parts bought on site. Ben: *"The number one thing I'm worried about is inventory."*
2. **Change orders leak.** Field adds aren't captured, drafts get forgotten, and #change-orders sat empty for weeks while scope changed.
3. **There's no single trusted place for a job.** Mike: *"There's no single trusted place for info."* Only 3 of 22 Projects jobs were linked to D-Tools, and 41 of 44 D-Tools projects were never imported.
4. **Final invoices go out about a month late,** and invoicing is Ben's least favorite task.
5. **Ben is the bottleneck, and the bots add to it.** Questions get re-asked, approvals and pay cards get lost, the same item arrives twice, and bots invent facts and order extra parts. About 32 questions are open for Ben. Ben spends *"much of his day fixing and training bots."*

**What ProTech OS is today.** It is real progress: one login, roles, one database, every Replit app working inside it, tests, and a bot (MCP) connection. But it is still 14 apps sharing a frame:

- A "project" exists in **five** places: CRM, Projects, Proposals, Rack Builder and Timeclock.
- Equipment lives in **five** lists: D-Tools products, Projects items, Inventory, ProTrack packages and Rack Builder devices.
- Each module has its own look, header and greeting.
- Home is a grid of launch buttons that says nothing about today.

**The five moves that matter most:**

1. **Make the job the spine.** Each job hangs off its customer and has one list of equipment lines. Every module reads and writes that same record. Each equipment line can answer: *is it ordered, where is it, is it staged, is it installed?*
2. **One "Today" page and one approvals inbox for Ben.** This brings Grok's decision cards, pay cards and Mission Control questions into the app (Linear stays for issues and topics). Every decision is written in plain language, grouped by client, stays on screen until it's answered, and never comes back once settled.
3. **Purchasing built into the job.** The job's shortages become purchase requests. These go to the right vendor following your existing routing rules, are approved by your existing rules, and are recorded with proof. The order then flows into ProTrack and back into the equipment line's status automatically. ProTech OS prepares each order; GrokBot places it through a connector, and the app checks what was placed against what was approved.
4. **Close the money loops.** Field change-order capture with a rolling draft, milestone invoicing (50/40/10) with reminders, and a service desk ready before ProVision ends on Feb 1, 2027.
5. **One design, and a much simpler Rack Builder.** Remove the per-app chrome, give everything one look, and make the customer page the hub. Rack Builder becomes about 6–10 taps instead of about 40.

**The principle behind all of it: put the rules in the app, not in bot prompts.** Today about 40 bots follow rules copied across dozens of Notion pages, and some of those pages contradict each other. Rules such as "never auto-process a package", "nothing is Installed without a person confirming" and "field users see MSRP, never cost" should be enforced by the app. Then any bot, or any person, physically can't break them. Bots stay useful for the things AI is good at: transcribing calls, summarizing meetings, drafting messages in Ben's voice, answering tech questions.

---

## 2. The business, as the platform should see it

From Notion, in brief:

- **Who:**
  - Ben: sales, design, D-Tools proposals, purchasing approvals, invoicing, and bot-building.
  - Mike: lead tech, moving to project manager.
  - Jules: junior tech; labeling, racks, content.
  - Alman: 1099 contractor, limited availability January–March.
  - Chris: electrician partner.
  - Jean: remote marketing; asked to look after the platform.
  - Hiring: a part-time inventory/warehouse manager and another tech.
- **What:** residential and light-commercial integration around Philadelphia, about 90% retrofit:
  - Control4, UniFi and Araknis networks
  - UniFi Protect/Access, alarms, Lutron, Sonos
  - Origin/Episode/K-Array audio, theaters and golf simulators
  - TVs and racks
- **Job sizes:** typically about $10K–$60K and 2–10 crew-days, about one new project a week, plus a steady stream of service calls. About 10–11 clients are on service plans (Essentials+ to Signature).
- **Rhythm:**
  - 4×10 install days Monday–Thursday; Friday for service and planning.
  - Weekly Accountability Meeting on Friday.
  - Mike's daily report.
  - Biweekly payroll.
  - Vendor payment runs on the 16th.
  - Client app-accounts email 4 days before an install, a confirmation text at 24 hours, and an ETA text the morning of.
- **Rules:**
  - $295/hr project labor; $150/hr change-order labor.
  - Payment terms 50/40/10, or 30/30/30/10 for whole-home jobs; never 100% upfront.
  - A recommended service plan on every proposal; trash removal as its own line.
  - Kickoff on every project.
  - Ship-to is now NextFab.
  - Field users see scope and MSRP only.
- **Goals Ben has stated:**
  - His own proposal software (*"my number one thing"*).
  - One cohesive platform, with each person seeing only the modules they need.
  - Move rules out of bots and into code.
  - Only high-level decisions reach Ben.
  - Mike out of installs.
  - Growth through builders, designers and referrals, not ads.
  - "No rush": a couple of months, then ongoing.

---

## 3. Honest assessment of what we have

### Strengths to keep

- **One login with roles and per-person access.** Each module is permission-checked on the server, not just hidden in the menu.
- **One database,** with every Replit app's data already copied in a rehearsal. 9 of 10 apps copied with no failed checks.
- **The CRM pages** (customers, pipeline, timeline, D-Tools import, customer link) are the cleanest part of the app and should be the design reference.
- **Mission Control's TV view** is the best screen in the app.
- **Timeclock's clock-in** is quick.
- **ProTrack and Inventory** carry a lot of hard-won detail.
- **The bot (MCP) connection with per-bot tokens** is the right way for bots to work with the business.
- **About 1,700 automated tests** run on every change.

### Weaknesses, in order of business impact

1. **Nothing is tied to the job.**
   - Rack Builder, Timeclock, Proposals, Origin and KGEAR each keep their own "project" or "client" as free text.
   - Proposals keeps its own client list: it showed 0 clients while the CRM had 10.
   - A technician asking "is the switch for Smith here?" has to check Projects, ProTrack and Inventory separately.
2. **Ordering isn't built at all.** Ordering today is bots driving vendor websites, which is the source of the worst mistakes. It needs a real module with checks.
3. **Home isn't useful.** It doesn't tell anyone what needs doing.
4. **Module alerts don't reach Notifications.** This covers low stock, ProTrack exceptions, Rack Builder alerts and balance problems.
5. **Search only covers customers and projects.** It doesn't find packages, proposals, inventory items or racks.
6. **Fourteen looks, not one.**
   - The same button, dialog and toast components are copied 5 to 15 times.
   - Modules carry their own brand bars ("TimeTrack Pro", "Inventory Pro", "ProTech Account Dashboard"), "Welcome back" heroes, avatars and theme toggles.
   - Navigation is mixed: top tabs, a second sidebar, floating bottom pills.
   - On a phone, 110–160 pixels of stacked headers sit above the content.
7. **Confusing names.**
   - "Projects" means two different things: the CRM tab (from D-Tools) and the sidebar module.
   - ProTrack's main list is called "Deployed".
   - The PTO button in Timeclock looks like a selected location.
8. **Rack Builder is overbuilt for what ProTech does.** It has 18 database tables and 113 features, including AI PDF imports, AI artwork, AI arranging, mapping presets, standards, templates, evidence records and approval workflows. Building and printing one rack takes about 35–45 clicks across 4 screens and 3–4 dialogs. It also has two separate save systems, one in the browser and one on the server. Bugs found: adding a device that already exists gives an error; devices with unknown height show "Set rack height to enable dragging"; the printed PDF says "UNVERIFIED DRAFT. 0 errors" and prints internal notes. Ben's verdict, "pretty terrible", is fair. The fix is to make it smaller, not to repair it.
9. **The Projects job page buries the equipment table** under contact info, CompanyCam, Wi-Fi, scope and checklist. The equipment table is the thing techs need, and on a phone it's two screens down.
10. **Two calculators** (Origin, KGEAR) with unrelated designs, whose saved designs aren't attached to a customer or job.

---

## 4. Principles for everything that follows

1. **The job is the spine.** Customer → job → equipment lines, documents, racks, time, packages, orders, change orders and invoices. Every module reads and writes that one record.
2. **Rules live in the app.**
   - The business rules move into one admin page: rates, payment terms, ship-to, purchase limits, vendor routing, naming formats and who-sees-what.
   - The app enforces them. Bots and people both work through the app.
   - This replaces rules spread across dozens of Notion pages, several of which contradict each other today. Examples: ship-to Staples vs NextFab; labor rates $295/$150 vs $250/$125; per-cart approval vs the accepted-project rule.
3. **One place for Ben's decisions.** Every decision is in plain language, grouped by client, shown once, kept until it's answered, and never asked again once settled.
4. **Never spend money, send to a client, or mark something done without a human.** Purchases follow your approval rules. Client messages follow your template rules. "Staged" and "Installed" need a person to tap them.
5. **Proof, not claims.**
   - An order is "placed" only with an order number, cost, ship method and evidence.
   - A status changes only when there is evidence for it.
   - Partial quantities stay partial.
6. **Field users see scope, not money.** No costs, margins, payroll or client payment details for tech roles. The server enforces this, not the bot's instructions.
7. **Bots assist; the app runs the business.** Bots call ProTech OS tools: transcribe, summarize, draft, build a cart, answer a question. The app checks and records everything.
8. **One design, phone-first for the field.** Mike and the techs use this on a phone on site, often with poor signal (NextFab has no Wi-Fi yet).

---

## 5. The plan, area by area

### 5.1 The data spine: customer → job → equipment lines

- **One job record** in the CRM. Projects, Rack Builder, Timeclock, Proposals and the calculators all attach to it. Today each stores its own copy of the client name and address.
- **One product catalog.** The D-Tools product list gets rack fields added (rack units, depth, watts, weight, ports). Rack Builder, Inventory and Proposals all use it, so there are no separate device lists.
- **Equipment lines** (from the accepted proposal or D-Tools) carry four separate quantities: required, ordered, staged and installed. Each line has one status from your SOP list:
  - Not Ordered → Client Supplied / Ordered → Couriered / In Transit → NextFab (was Staples) / Inventory / Locker → Van → Onsite → Installed, plus Returned.

  The line shows its package (ProTrack), its order (with proof) and its stock source (Inventory reservation).
- **The D-Tools import keys on the D-Tools project ID and merges.** It never creates a duplicate. It shows a difference report: missing, extra and changed lines, and units vs rows. Purchasing and "Ready" stay blocked until the differences are reconciled. This fixes the "26 of 27 rows imported" problem, the duplicate Emil/Olivia records, and removed items still showing "not ordered".
- **Inventory reservations count everywhere,** including stock already sitting in project folders. Reserved stock can't be promised twice. This fixes the double-counted Sanus mount.

### 5.2 "Today" home and the approvals inbox

- **Home becomes "Today," tailored to the person.**
  - **Ben:** decisions waiting, purchases to approve, change orders not yet sent, invoices due or overdue, jobs at risk this week, and vendor balances.
  - **Mike:** today's job and its readiness, packages arriving, items to stage, open punch items, the daily report, and clock status.
  - **Techs:** today's job and address, the checklist, equipment for the job (no prices), and clock in/out.
- **Approvals inbox.** One list brings together Grok's decision cards, pay cards and Mission Control's question lines. Linear stays for issues and outstanding topics (D-38). The "Open Questions for Ben" Notion database is the register Grok keeps behind Mission Control and the cards, and it would be fed from here.
  - Each item has a status: open, answered, approved, declined, paid or expired.
  - Items are deduplicated, written in plain language and grouped by client, with no internal codes.
  - The evidence sits behind a "why" link.
  - Ben gets one reminder schedule, not repeated bot pings.
  - Bots post questions into the inbox through MCP; the app removes duplicates, which stops the re-asking.
- **Mission Control's TV view shows the same inbox,** so it keeps its one-tap answers.
- **One notification feed** collects alerts from every module (low stock, package exceptions, balances, rack changes), with phone push for urgent ones.
- **Search everything:** customers, jobs, proposals, packages (by tracking number or PO), inventory, racks and documents.

### 5.3 The job lifecycle with stage gates

Every job page shows where it is and what's blocking the next step:

**Lead → Intake → Proposal → Accepted → Deposit cleared → Reconciled → Ordered → Ready (T-2 check) → Scheduled → Installing → Punch list → Complete → Final invoice → Service**

- **Intake starts from the lead or customer,** with a "Start site intake" button. Today intake is a separate, unlinked project.
- **Kickoff checklist on acceptance:**
  - the kickoff meeting (Ben's 12/2 top fix);
  - engineering and plan markups;
  - a rack design;
  - Mike's acknowledgment before the job is marked Ready.
- **Readiness at T-2:**
  - required vs on hand vs in transit for every line;
  - the pull list for NextFab and the locker;
  - the van sundries checklist;
  - any line not ready blocks "Ready" and appears on Today.
- **Client communication on a schedule, using your approved templates:**
  - the app-accounts and Wi-Fi email 4 days before the install;
  - a confirmation text at 24 hours;
  - a morning-of ETA text;
  - a review request 7 days after the final invoice;
  - a check-in after 2 months of no contact.

  These run through Auto SMS and email, and each stays off until you turn it on.
- **A Logins section on the job** for client credentials, encrypted and role-restricted. It replaces credentials in Slack ("Mike posted the UniFi password in plain text").
- **Closeout package:**
  - "Installed" confirmed for each line;
  - an as-built and client guide generated from the job (rack printout, devices, logins summary for the client);
  - service-plan enrollment (six finished clients who chose a plan were never set up);
  - the final invoice trigger.

### 5.4 Purchasing (the big one)

What it should do, step by step:

1. **Shortages become purchase requests automatically.** Shortages are job lines minus stock minus orders already placed. Mike can add requests from the phone or the daily report (no set limit, D-41). Technicians have no purchasing (D-39); they can flag "needed" items, and Mike or Ben turns them into requests.
2. **Vendor routing follows your rules,** set up as a table you can edit:
   - Snap One/ADI items: Partner Store first, then SnapAV.com.
   - UniFi: Tri-State (in-stock only), then B&H, then the UniFi Store.
   - TVs: Partner Store, then Best Buy.
   - Leon speakers through Aurora; Elite Core panels from inventory only.
   - Timing: standard orders at about T-14, courier at T-4 to the site, recheck at T-2.
3. **The app builds the order** for each vendor: lines, quantities, PO name (client, company, or "Business Expenses"), ship-to (NextFab or "{First}'s House"), payment method (terms vs the card split at $5K), and the courier note.
4. **Approval follows your rules:**
   - Automatic for accepted projects with the deposit cleared, lines reconciled, inventory checked and the cart matching exactly.
   - Up to $100 for necessary unquoted parts.
   - Under $500 for named items, with notice to you.
   - Everything else goes to your inbox.
   - Never a substitution, a backordered item or an item showing "Call" without you.
5. **Placing the order: GrokBot does it** (D-37). GrokBot reads the prepared orders through the connector, places them, and reports the order number, total, ship method and proof. The app checks them against the approved order and flags any difference (extra lines, a different ship method, a substitution) on Today. The options for each vendor:
   - **ADI / Snap One:** ADI has an official dealer API (pricing, stock, orders, order status), but access goes through your ADI rep. Until then, there are two options. D-Tools Cloud's built-in ADI integration sends POs electronically. Or ProTech OS emails ADI a clean PDF PO, which ADI's system reads automatically. Note that ADI is merging Snap One onto its own systems through 2027, and the storefronts combine in early 2028, so account numbers and SKUs will change.
   - **Amazon Business:** has a real ordering and tracking API. It needs Amazon's approval, which takes 4–6 weeks. A quicker win is the free Amazon Business → QuickBooks connection.
   - **B&H, Home Depot, Origin, Tri-State, Sonos:** no ordering APIs for a company our size (B&H and Home Depot only offer enterprise punchout). GrokBot places these the way its buyers do today, from the prepared order, and the confirmation email is checked against it.
6. **Confirmation and shipping emails go to one ProTech OS inbox address,** forwarded from contact@. The app reads order numbers, totals and tracking numbers and attaches them to the order. This replaces Remy's daily Gmail-plus-Trash scan.
7. **One tracking service** (EasyPost or Shippo, about a cent or two per package) follows every package from UPS, FedEx, USPS and others. It updates ProTrack and the equipment line, and posts to Slack. USPS retired its old tracking system in January 2026, so this also future-proofs ProTrack.
8. **If an install date moves, every open order for that job is flagged** (this was missed on Emil's job).
9. **Returns and RMAs get their own tracker:** return window, method, label and refund check. This covers cases like Pat Gleeton's router, where an extra replacement unit arrived and nobody decided what to do with it.
10. **Vendor balances and the run on the 16th.** Account Balances already reads Snap AV and Origin. The app proposes the payment run: everything due through the 15th of next month, credits first, a stop above $25K. You approve it in the inbox.
    - Snap One blocks automated browsers, and Notion shows it isn't the only one. Your bots hit bot checks at B&H and Home Depot too.
    - The safer long-term source is vendor statements by email (ADI offers e-invoicing) and the vendors' QuickBooks feeds.

### 5.5 Change orders: stop the leak

- **Capture in the field.** A tech taps "Add-on / scope change" on the job, adds a photo and a note, and it lands on the job's **one rolling change-order draft**. Mike's daily report "scope changes" section feeds the same draft, as do bot call and text summaries.
- **Orders for items not in the accepted scope are added to the draft automatically,** with duplicates removed and no catch-all "extra parts" line.
- **A weekly nudge on Today:** "3 jobs have unsent change orders ($X)". One tap reviews and sends. Sending locks that draft and opens the next one.
- **Credits require a recorded promise.** Labor is billed at the change-order rate, $125/hr per technician (D-41).
- **Decision for you:** how to handle unforeseen labor. Options are a threshold, an allowance in each proposal, or always billing it.

### 5.6 Daily report and field app

- Mike's daily report becomes a form with 8 sections: done, left, went well, didn't go well, notes, **to order**, **change orders** and **scope changes**.
  - "To order" creates purchase requests.
  - "Scope changes" adds to the change-order draft.
  - The rest goes to the job timeline and Ben's Today.
  - This is exactly what Ben asked for ("I could just have my main bot check that report"), without needing the bot.
- **A phone "My day" view for techs:** the job, address, checklist, equipment with location, logins, photos, clock in/out and report.

### 5.7 Money

- **Milestone invoicing tracker for each job** (50/40/10 or 30/30/30/10). The 40% is due on the first install day, which is equipment delivery day (D-40). The 10% is due at substantial completion.
  - Today shows "invoice due," with a pre-send check covering customer, greeting and amount. This would have caught "Hi {Name}," and the duplicate invoice.
  - Reminders at 7, 14 and 30 days past due.
- **QuickBooks connection:** read invoices and payments so the D-Tools Client Ledger no longer needs a bot's 2-hour Notion sweep, and later create invoices and bills. D-Tools stays the invoice author until the proposals decision below.
- **Labor variance and job costing:** time is tagged to jobs (required at on-site clock-in) and compared with the proposal's budgeted hours. Today 71% of hours are untagged, so it can't be measured.
- **Service plans:** enrollment at closeout, renewal reminders, and billing through Stripe when you're ready to turn it on.

### 5.8 Service desk (needed before ProVision ends on Feb 1, 2027)

- **Tickets** from calls (JustCall), texts, email and the AI voice line.
- Each ticket shows the client's plan status and whether the work is covered or billable. Ben's free 10–30 minute remote fixes are logged, so you can see how much free work you're doing.
- **Each client site's equipment** comes from the job's installed lines: serials, MACs, warranty, logins and the rack printout. Device health comes from the UniFi Site Manager API, which is read-only and official. OvrC has no API, so the app links out to it.
- **Service billing:** hours plus rate, approval in the inbox, then the invoice. Friday service slots.

### 5.9 Proposals: replacing D-Tools

**Decided (D-36): ProTech OS replaces D-Tools completely.** Once the app is fully built, proposals are sent from ProTech OS. Ben's stated goal is his own proposal software that replaces D-Tools Cloud. ProTech OS already contains Fieldline's proposal engine: catalog, options, versions, previews, offline approval and payments. To become *the* proposal tool it needs:

- to use the CRM customer, not its own client list;
- your pricing rules built in: labor at $250/hr (Mike and Jules) or $295/hr (with Alman), PM 4%, mobilization 13%, invisible labor, UniFi at MSRP+40%, a discount line only, at least 30 days' validity;
- the service-plan line (one recommended plan) and the trash-removal line;
- a rack step that opens the simple Rack Builder;
- payment schedules (50/40/10, 30/30/30/10);
- a client link to view, sign (with Sign) and pay the deposit (Stripe);
- **on acceptance: create the job and its equipment lines automatically,** which ends the CSV import entirely;
- change orders as small proposals on the same job.

**How to switch over safely:** don't switch off D-Tools until ProTech OS proposals have been used for real on a few jobs.

1. First, mirror D-Tools perfectly with its read API and webhooks, so jobs and lines flow in cleanly.
2. Next, use ProTech OS proposals for change orders, service quotes and small jobs.
3. Then for new full projects.
4. Turn D-Tools off only when nothing is missing.

Note that D-Tools gives you ADI's electronic POs and live pricing. If you leave D-Tools, the replacement is ADI's API (ask your rep) or emailed PDF POs.

### 5.10 Rack Builder: rebuild small

**What it becomes:**

- **A rack always belongs to a job.** Open the job → Racks → **New rack**, and pick a size chip: 6U wall, 12U wall, 18U swing, 24U floor or 42U floor.
- **One screen:**
  - **Left:** your short device list (favorites, about 20–30 devices) and "**From this job**", which lists the job's rack-mountable lines with an **Add all** button.
  - **Center:** the rack, front view. Tap a device, then a slot; drag to move.
  - **Right:** totals (space used, watts, heat in BTU, weight, PoE, outlets) and three checks: it fits, a vent above amps, heavy gear low.
- **Auto-arrange** follows your standard: power at the bottom, heavy gear and amps low with a vent above, network at the top, blanks filling gaps. Then nudge anything you want.
- **Lock for install,** then **Print:**
  - page 1: the elevation with logo, job and date;
  - page 2: the equipment schedule;
  - page 3: Avery labels for devices and cables, with a QR code back to the job.
- **Adding a device takes 8 fields:** brand, model, category, rack units, depth, watts, weight, and optional ports/PoE/outlets. Correct sizes matter: the Triad was listed as 2U but is 1U.
- **About 6–10 taps** from job to printed rack, instead of about 35–45.

**What goes:** AI PDF import, column mapping, D-Tools-in-Rack-Builder import, AI artwork, AI arranging, layout plans, templates, configurable standards, device evidence and requests, the approval states and the browser-only drafts.

**What carries over:** your devices (about 21), the 9 rack projects (matched to jobs by D-Tools number), and the 13 racks, as their current layout. The 19 old versions are kept as read-only history.

### 5.11 Design and navigation cleanup (quick wins)

- **Remove every module brand bar, welcome hero, module avatar and module theme toggle.** The main frame owns identity, theme, user and search; a module owns only its tabs and content.
- **One component kit and one type style** (CRM's). Mono fonts are used only for numbers and IDs. Mission Control's dark TV look stays on the TV link only.
- **Rename:**
  - the CRM "Projects" tab → "D-Tools projects";
  - the sidebar "Projects" → "Jobs";
  - "Deployed" → "Active";
  - "TimeTrack Pro" → "Timeclock";
  - "Inventory Pro" → "Inventory";
  - "ProTech Account Dashboard" → "Account Balances".
- **The customer page becomes the hub,** with these tabs:
  - Overview;
  - Jobs (each with Equipment, Racks, Packages, Time);
  - Proposals;
  - Documents (Sign and intakes);
  - Messages;
  - Timeline.

  Quick actions: "Start intake", "New proposal", "New rack".
- **The job page puts the equipment table first.** Contact, Wi-Fi and scope move to a side panel.
- **ProTrack defaults to the compact list** (16 packages fill 8 phone screens today). Packages link to the job, not just to PO text.
- **Timeclock:**
  - PTO styled as a link, with a real PTO/sick type and balances;
  - the bottom menu docked on desktop;
  - jobs picked from the shared list;
  - alerts for clocks left open (one stayed open for 46 hours).
- **Pipeline:** 5–6 visible stages, with drag or "next stage" instead of a dropdown on every card.
- **One speaker/amp calculator** with a brand switch (Origin or KGEAR) that saves to the job.
- **Account Balances:** show "Not checked yet: Run now" instead of loading bars that never finish.

### 5.12 Communications

- **JustCall** (Team plan or above needed): call and text events and recordings go to the customer timeline. Business texts are sent from the app.
- **Fireflies:** the "transcript ready" webhook files meeting notes on the customer or job, and action items go to the inbox. This fixes the Zapier timing and duplicate problems.
- **Plaud** has no public API for personal accounts. Keep the bot's export route, or upload files.
- **Google Calendar, two-way:** jobs are booked to your rules (Monday–Thursday 10-hour days, Friday service), with a conflict check across every calendar. The title, description and address format are enforced.
- **Slack:** notifications for orders shipped, payments received and change orders waiting. Job channels can be linked from the job.

### 5.13 What happens to the bots

| Move into ProTech OS (deterministic work) | Keep with bots, working through ProTech OS | Retire |
|---|---|---|
| Project setup and the D-Tools import (Gavin) | Call and meeting transcription and summaries (Misty, Flynn), saved as records | Rule-copying and knowledge checks (Parker's nightly rules sync) |
| Purchase gates, routing and preparing the order (Grant) | Drafting in Ben's voice (Reese), approved in the inbox | Lead bots relaying to each other (Nora, Iris, Marcus, Grant) |
| Orders ledger, ProTrack linking, email parsing (Remy) | Text and email triage (Ellis, Sloane), creating tasks and questions | Closeout and labor-variance scans (Lane, Hayes), replaced by live views |
| Change-order drafts (Brandon's rolling draft) | Tech Q&A (Dale), with a field-role token so costs stay hidden | The Gmail-plus-Trash order scan (Remy) |
| Closeout checks, readiness checks, invoice reminders | **Placing orders** on vendor sites from the prepared order (the buyer bots), reporting proof back (D-37) | Buyer bots' own rule copies (the rules live in the app) |
| Calendar rule checks (Skyler's validation) | The morning brief, built from the inbox | The D-Tools Client Ledger sweep in Notion (Brandon) |

The result: fewer bot routines, lower bot cost (the weekly allowance ran out in 2 days), and nothing that can quietly go wrong.

---

## 6. How the systems connect

| System | What flows | How | When |
|---|---|---|---|
| D-Tools Cloud | Customers, projects, quotes, change orders, POs, payments (reads); customers and projects (writes) | Official API, webhooks plus "changed since" checks | Now (already reading); improve in Phase 8 |
| QuickBooks Online | Invoices, payments, bills; later creating invoices and bills | Official API | Phase 9 |
| ADI / Snap One | Pricing, stock, orders, status | ADI API (ask your rep), or D-Tools ADI POs, or emailed PDF POs; e-invoicing emails | Ask now; build Phase 8+ |
| Amazon Business | Orders and tracking; purchases into QuickBooks | QuickBooks app now; ordering API after Amazon's approval | Phase 9+ |
| B&H, Home Depot, Origin, Tri-State, Sonos | Order confirmations, invoices | Forwarded emails, parsed by the app | Phase 8 |
| Carriers | Tracking events | EasyPost or Shippo webhooks | Phase 8 |
| Stripe | Deposits, ACH, service-plan billing | Official API | Phase 9 |
| JustCall | Calls, texts, recordings | Official API and webhooks | Phase 11 |
| Fireflies | Meeting transcripts and summaries | Official API and webhooks | Phase 11 |
| Google Calendar | Jobs, service, consultations | Official API | Phase 11 |
| Slack | Notifications | Official API | Phase 8 |
| UniFi Site Manager | Client site health | Official read-only API | Phase 9 |
| OvrC | | No API: deep links only | n/a |
| GrokBot / OpenBot | Everything above, through tools | ProTech OS MCP with role tokens | Ongoing |

Caveats:

- **No robot logins for buying.** Amazon's terms forbid it, and Snap One and B&H actively block it. It also risks the dealer accounts.
- **Keep dealer cost private.** Snap One's pricing policy and MAP rules require it.
- **Every purchase and payment gets a human approval and an audit log.**

---

## 7. A roadmap (after go-live)

There's no rush. Each step ships something useful on its own, and the Replit apps and bots keep running until each piece is proven.

- **Now: finish the move.** Account Balances on the real sites, the KGEAR copy, invitations, the file copy, your review, then go-live (Phase 6).
- **Phase 7: one platform (about 2–3 weeks).**
  - The design cleanup and renames (5.11).
  - Fix the bugs found in this review.
  - The job spine (5.1).
  - "Today", the inbox, notifications and search (5.2).
  - The business-rules page.
- **Phase 8: job to install (about 3–4 weeks).**
  - Stage gates and readiness (5.3).
  - Purchasing v1: requests, routing, prepared orders, approvals, the orders ledger, email parsing, the tracking service and date-move alerts (5.4).
  - The daily report and field "My day" (5.6).
  - Change-order capture (5.5).
- **Phase 9: money and service (about 3–4 weeks).**
  - Milestone invoicing and the QuickBooks connection (5.7).
  - The service desk, plans and closeout, before Feb 1 (5.8).
  - Labor variance.
- **Phase 10: design and sales (about 3–5 weeks).**
  - The simple Rack Builder (5.10).
  - One calculator.
  - Proposals upgraded toward replacing D-Tools (5.9).
- **Phase 11: connections.**
  - Google Calendar, JustCall, Fireflies.
  - The ADI API if your rep approves.
  - The Amazon Business API if the spend justifies it.

**Quick fixes I can make right away if you say yes:**

1. Rename the confusing labels.
2. Remove the module brand bars and greetings.
3. Fix the Rack Builder device error and its misleading messages.
4. Restyle Timeclock's PTO button and dock its menu on desktop.
5. Fix Account Balances' never-ending loading bars.
6. Put the equipment table first on the job page.
7. Make ProTrack default to its compact list.

---

## 8. Questions only you can answer

**Big decisions** (1–4 answered on Dec 12; see "Decisions so far" at the top)

1. ~~**D-Tools:** replace it with ProTech OS proposals (gradually, as in 5.9), or keep D-Tools for proposals for the foreseeable future and mirror it?~~ Replace it once the app is built.
2. ~~**Ordering autonomy:** should ProTech OS (with bots) place orders automatically when every check passes, under the accepted-project rule? Or should it only prepare orders for a person or bot to place, with you approving each one? Four SOPs still say "Ben's yes for every cart".~~ The app prepares; GrokBot places. Still open: which orders GrokBot may place without your yes (the accepted-project rule, or every cart?).
3. ~~**Bots:** is OpenBot the target? Should ProTech OS's inbox replace Linear?~~ GrokBot only; Linear stays.
4. **Who uses what** (partly answered: technicians have no purchasing, and Mike sees sundry prices only): confirm the per-person module list. Example: Mike gets Jobs, Inventory, Timeclock, ProTrack, Rack Builder and the daily report, but not proposals, costs or payroll. Who places orders day to day after launch: buyer bots through the app, you, or Mike?

**Money and rules**

5. **Rates** (partly answered: $250/hr with Mike and Jules, $295/hr with Alman): is change-order labor still $150/hr? What are the service-call rate and truck-roll fee, or should it always be "the client's previous rate"?
6. **The 40% invoice** (answered: first install day = equipment delivery day): should the app send it automatically when it matches the proposal?
7. **Unforeseen labor on change orders:** a threshold, an allowance in each proposal, or always bill?
8. **Purchase limits** (technicians: none): is Mike still $100 without asking, plus urgent on-site buys? What about the future inventory manager?

**Operations**

9. **Ship-to:** is Staples fully retired? Is it NextFab everywhere, and does "Staples" become "NextFab" as a status? Is CubeSmart still used?
10. **Who receives and stages at NextFab** until the inventory manager is hired? Should staging be scanned (QR or barcode) from day one?
11. **Service desk:** should ProTech OS replace ProVision on Feb 1? What response time does each plan promise (especially Signature)?
12. **Calendar:** should ProTech OS book installs onto your Google Calendar directly (with conflict checks), or keep that with the calendar bot?

**Vendors** (I can draft the emails for you to send)

13. Will you ask your ADI rep for API access (and confirm Snap One/Control4 SKUs and your pricing tier are covered)? Will you turn on ADI e-invoicing to email?
14. Did B&H ever reply about PunchOut? Is Amazon spend big enough to apply for Amazon Business API access?
15. Are you on a JustCall plan that includes the API (Team or above)?

**Rack Builder**

16. Which 20–30 devices make your standard list? A quick export of the last few jobs' rack gear would do. Is one printed elevation plus labels the right output, or do you also want wiring/port schedules?

---

## 9. Risks and things to watch

- **Scope:** everything in sections 5.2–5.13 is new. ProTech OS's ground rule has been "no unrequested features", so none of it gets built until you pick it.
- **Feb 1, 2027:** ProVision ends. The service desk (5.8) is the only date-driven item.
- **ADI's merge (2027–28):** account numbers, SKUs and storefronts will change. Build vendor records so they can be remapped.
- **Money movement:** keep a human approval and an audit trail on every purchase and payment, whatever the bots do.
- **Data quality:** client names and addresses differ across D-Tools, Notion, Time Track and QuickBooks (the Catch profile has conflicting addresses). The job spine needs one clean customer record, so a one-time cleanup pass is worth it.
- **Rule contradictions in Notion** should be settled once (see section 4.2). The business-rules page then becomes the source of truth.

---

## Appendix: key Notion sources

- Master SOP, D-Tools acceptance to PM handoff: https://app.notion.com/p/3f7ef63881a681d98a49e9ba2304c37a
- Buy-out standing rules: https://app.notion.com/p/3eeef63881a681568713f340f9acc587
- Projects equipment status SOP: https://app.notion.com/p/3f2ef63881a681c5869ee38c93b78f78
- CEO operational review: https://app.notion.com/p/3f9ef63881a68152bd9ad55adcbb2a5d
- Shared ops rules: https://app.notion.com/p/3f0ef63881a68122a3a4e54ba577bf82
- Bot team directory: https://app.notion.com/p/419ef63881a681b48b85ce376f4d80d4
- Open questions for Ben: https://app.notion.com/p/41cef63881a6811fa7ddd09d0ef08dcf
- CRM planning, 12/7 and 12/8: https://app.notion.com/p/42fef63881a68126819ad79628012101 , https://app.notion.com/p/430ef63881a681279c56d583f0509858
- Support / ProVision replacement plan: https://app.notion.com/p/40eef63881a6816d8ee4c9fe11906736
- Weekly Slack progress digest: https://app.notion.com/p/3edef63881a68149a4edc5d03af92fad

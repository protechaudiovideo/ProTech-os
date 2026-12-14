# ProTech OS: making it one app (December 14, 2026)

Ben asked, now that everything is copied over and running in one place:

- what to cut: features carried over from the standalone apps that don't fit how the business works now, or that the automations make unnecessary (his example: voice search in Inventory);
- how to make it quick, stable and cohesive;
- whether it should run on a different backend;
- how to lay out the MCP server so every tool shows up neatly;
- (later) whether a design tool such as Mobbin would help it look professionally designed.

This is a proposal. Nothing on the cut list is removed until Ben says so.

It's based on a read of the whole codebase (about 100,000 lines of server code and 100,000 lines of app code), done as three parallel reviews:

1. the ported apps' features;
2. every outside service and shared building block;
3. the MCP server and how the modules talk to each other.

---

## 1. The short version

**The language isn't the problem.** Every app was rewritten into the same language (TypeScript) during the move, and everything runs on the same server and the same database. What's left over is that each app came across with its own way of doing things. ProTech OS today contains:

| Same job, done several ways | How many |
|---|---|
| Web server frameworks (Express 5, Express 4, Hono) | 3 |
| Page routers in the app (wouter, react-router) | 2 |
| Private copies of the button/input/dialog kit | 5 (about 6,200 lines) |
| Stripe connections (invoices; Fieldline's proposal deposits) | 2 |
| QuickBooks connections (one is dead) | 3 |
| Ways the server calls AI (OpenAI ×2, OpenAI or Claude, Claude) | 4 |
| Places a customer is stored | 9 |
| Places a job/project is stored | 7 |
| Places files and photos are stored | about 12 tables |
| User lists | 4 |
| Activity/audit logs | 7 |
| Settings tables | about 18 |
| Background job queues or leases | about 14 |
| Error handlers, and three different error formats | 6 |
| Ways MCP tools reach the code | 3 |
| Google Calendar connections (none connected) | 3 |
| D-Tools connections | 3 |

That's why it feels stitched together: different buttons, spacing and colors on every screen, and tools for the bots that don't line up. It's also why it's slower and less sturdy than it should be: more code loading, more places for things to drift, and no single place to see errors.

**The fix is consolidation, not a rewrite.** Keep TypeScript, Postgres and Vercel. Then:
1. cut the features below;
2. give every module the same shape (one service layer that the screens, the automations and the MCP tools all call);
3. one design system with one component kit;
4. one customer, one job, one file store;
5. one event stream and one job queue;
6. one MCP layout on top of it all.

---

## 2. Should it be on a different backend?

No. Here is what was weighed:

| Option | Verdict |
|---|---|
| **Stay on TypeScript + Postgres + Vercel, consolidate** | **Recommended.** Everything already runs here. The duplication, not the platform, is what slows it down and makes it fragile. |
| Rewrite in another language (Rails, Django, Go, .NET) | No. It would mean rebuilding about 200,000 lines and 1,700 tests to end up where consolidation gets us, with months of risk and nothing working better on day one. |
| Supabase or Firebase as the backend | No. Postgres is already the database; they would replace the server code we've written, not the duplication. |
| Swap Express for a newer framework (Hono, Fastify) | Not on its own. Pick **one** framework (Express 5, which most of the app already uses) and bring the Express 4 and Hono parts onto it. |
| A separate service for heavy work | **Yes, as an add-on.** Chromium (Word → PDF, vendor sites), data moves and AI drafting should run as background jobs with retries, not inside a web request. Vercel Queues or a job service such as Inngest both fit; the code stays the same. |

### What makes it stable and fast

1. **One service layer per module.** Today, the Projects routes file is 2,900 lines and the Inventory routes file is 4,000 lines, with database code written directly into the routes. So the MCP tools have to fake web requests to reach them.
   - Every action (create a job, approve an order, record a payment) becomes one function.
   - The screen, the automations and the bots all call that same function.
   - One set of rules, one audit trail, no drift between the screen and the bot.
2. **One event stream that is kept.** The modules tell each other things through about 12 separate in-memory listener lists. If a listener fails, nothing retries.
   - Replace them with one table of events ("invoice paid", "proposal accepted", "package delivered").
   - Automations, QuickBooks sync and GrokBot pushes read from that table, with retries.
   - It also gives the bots and you one feed of everything that happened.
3. **One job queue.** About 14 separate lease and queue mechanisms become one queue with retries, time limits and a status page.
   - Today 8 jobs run every minute.
   - One of them (timeclock overtime) holds a 10-minute lease inside a 5-minute function.
4. **Error reporting.** Today there is no error reporting service and no catch-all for crashes; errors only reach Vercel's console output.
   - Add an error tracker (Sentry or similar) and structured logs, so problems show up before Ben notices them.
5. **One settings area and one secrets rule.** About 25 settings bypass the checked list of environment variables, and Fieldline has its own settings schema. Bring them into one list.
6. **Smaller and quicker to start.**
   - Drop the unused and duplicate libraries:
     - `express4`, `archiver7`, `react-router`, `csv-parse`, `cheerio`, `yauzl`, `jspdf`;
     - `openai`, once its uses move to Claude or are cut;
     - one of the two spreadsheet libraries.
   - Fewer libraries means a faster cold start. Today's fix took startup from 2.1 s to 1.3 s; consolidation takes it further.

### Small problems found along the way (fix with the next pass)

- Phone notifications ignore the master "outside sends" switch (`OUTBOUND_ENABLED`). They only go to staff, but the switch should cover them.
- Inventory's alert retry timer is never started: a held alert is only retried when a new one comes in.
- The timeclock overtime and paychecks jobs hold their lease longer than Vercel lets a function run.
- Fieldline's Stripe connection only accepts test keys, so it can't take real money. Proposal deposits should go through the main payments engine (invoices) instead, which is already built for that.

---

## 3. The cut list

Ben decides each line. "Lines" is roughly how much code goes away.

### A. Remove: features of the old apps that don't fit any more

| # | Feature | Where | Why | Lines |
|---|---|---|---|---|
| A1 | **Inventory voice search** (record, transcribe with OpenAI Whisper, parse with GPT) | Inventory mic button, `/api/voice/*`, voice aliases | Ben's call. It's also the main reason the server talks to OpenAI. | ~2,900 |
| A2 | **Inventory by text message** (text a command, OpenAI parses it, it replies by SMS) | Inventory SMS logs and settings | A second texting setup and a second AI parser, built around the same matching as voice. Recommend removing with A1. | ~1,000 |
| A3 | Inventory **edit lock with countdown timer** | Inventory lock button, "Lock Timeout" setting | Made sense when one shared phone ran the standalone app. Logins and roles cover it now. | ~400 |
| A4 | **ProTrack delivery map** and Amazon connection card | Package detail, settings | The map's own code notes it "always shows no location data". | ~300 |
| A5 | **Mission Control's own inbox and TV dashboard** (keep only the TV device screen) | `/missioncontrol` | Every GrokBot question already lands in the main Inbox. | ~1,500 |
| A6 | **Fieldline leftovers** in Proposals: example proposal, workspace sign-up, first-run setup | Proposals | SaaS features from when Fieldline was its own product. | ~800 |
| A7 | **Origin analytics page** (user counts, top speakers) | Origin | SaaS-style usage metrics for a one-company tool. | ~300 |
| A8 | **Google Calendar stubs** in Time Clock, Projects and Auto SMS, and the 7 AM "calendar digest" job that reports "not connected" | 3 modules | None is connected. When calendars are wanted, connect one, in one place. | ~600 |
| A9 | Dead screens and cards: Inventory's Slack card and user editor, Time Clock's Slack digest card, the never-used sidebar copy in Projects, Replit shims, theme toggles left in old apps | various | Already unused or replaced. | ~2,000 |
| A10 | **Projects' CSV job import** | Jobs → Import | An accepted proposal now creates the job (the hand-off code says so). | ~400 |
| A11 | **OpenAI in Projects** (AI manual matching, AI technician checklist) | Projects | Move to Claude if Ben uses them, otherwise remove. Either way, one AI provider for the whole app. | ~500 |

### B. Merge: the platform already does it, so the old copy goes

| # | Old copy | Goes into | Why |
|---|---|---|---|
| B1 | Fieldline's **Clients, Opportunities, Catalog** pages | CRM Customers, Pipeline, Products | Two lists of the same customers and deals; one source of truth. |
| B2 | Fieldline's **Payments page, its own Stripe, its own QuickBooks** | Payments and Accounting (built this week) | Two Stripe and two QuickBooks connections for one business. |
| B3 | Fieldline's **Studio** transcript-to-proposal | Consultations (Plaud → Claude draft) | Two AI drafting paths. Keep the one that is wired to Plaud. |
| B4 | Fieldline's **Agent connections** page | Admin → Bot tokens | One place for bot access. |
| B5 | **Change orders** in Proposals and in the job lifecycle | One change-order flow | Stored twice today, joined by a link table. |
| B6 | **Customer details typed onto jobs**, Sign contacts, Intake's free-text client names | The CRM customer | A customer is stored in 9 places today. |
| B7 | Jobs in Projects, Time Clock, Proposals, Rack Builder, KGEAR and Origin | One job | Each module keeps its own "project" today, matched up afterwards. |
| B8 | Job documents, manuals, ProTrack photos, received photos, Sign uploads, Inventory item photos | Files and Photos | About 12 places files live today. |
| B9 | **ProTrack's Gmail scanning** (3,000+ lines) and its own carrier lookups | The forwarded vendor inbox and the package tracking in Purchasing | Purchasing's inbox was built to replace the Gmail scan. Switch over once the forwarding address is set up, then retire the scan. |
| B10 | Time Clock's reminders, Auto SMS's scheduler and Sign's reminders | Automations | Three hard-coded reminder engines next to the Automations page, so you can't see or switch them off in one place. |
| B11 | Per-module notification switches (still named after Slack), per-module audit pages | Notifications and one activity log | Seven activity logs today. |
| B12 | Time Clock's own **worker admin** and Inventory's user list | Admin → Users | Four user lists. |
| B13 | Per-module settings pages | One Settings area | About 18 settings tables. |
| B14 | Projects' own **D-Tools sync page** | CRM → D-Tools | Three D-Tools connections; one goes away when D-Tools is retired anyway. |

### C. A decision for Ben

| # | Question | Recommendation |
|---|---|---|
| C1 | **Account Balances logs into Snap One and Origin with a headless browser** to read balances, and can pay invoices there. That goes against the rule we set ("ProTech OS never logs into a vendor site; GrokBot does"). | Move paying to GrokBot (like orders and parking tickets), and ideally reading too. It also removes the 12 Chromium launches an hour. |
| C2 | **Auto SMS** depends entirely on Google Calendar, which isn't connected. | Either connect one calendar and run Auto SMS through Automations, or pause it until then. |

**Total:** cutting A and merging B removes roughly **25,000–30,000 lines**, about one-seventh of the app. The app gets faster and simpler, and every module ends up looking and working the same way.

---

## 4. The MCP server

### Today

- One `/mcp` endpoint with bot tokens and per-module permissions: a good base.
- But it exposes **about 286 tools** with no naming rule:
  - `inbox_*` sits under Mission Control;
  - `crm_get_customer` vs `service_ticket_get`;
  - three different `*_get_app_overview` tools;
  - two product catalogs.
- No tools at all for money, invoices, Sign, Intake or Accounting.
- Results are plain text with no output format, and deletes aren't marked as destructive.

A bot sees all 286 at once, which costs it attention and invites the wrong pick.

### Proposed layout

1. **Built on the service layer** (section 2). A tool is a thin wrapper around the same function the screen uses, so a bot can do exactly what a person can, with the same rules and audit trail.
2. **One naming rule:** `area_object_action`, for example:
   - `customers_search`, `customers_get`
   - `jobs_get`, `jobs_set_stage`
   - `orders_list_ready`, `orders_report_placed`
   - `invoices_send`
   - `packages_list`, `returns_claim`
3. **About 60–80 tools, not 286.** Read tools return whole pictures. For example, `jobs_get` returns the customer, stage, equipment, open orders, invoices, photos and change orders together, instead of a dozen one-field tools.
4. **Read-only data as resources** (a job's summary, a customer's history), so assistants can pull context without "calling" anything.
5. **Every tool declares** its input and output formats, whether it only reads, and whether it changes money or deletes something. Errors use one format.
6. **Each bot sees only its tools:**
   - Penny gets parking and payments;
   - Remy gets orders and returns;
   - Claude gets everything Ben allows.
   - Tokens are scoped per tool group, not just per module.
7. **The event stream** (section 2) is exposed as a feed, so a bot can ask "what happened since 9 AM" instead of polling each module.
8. **Coverage:** money, invoices, Sign, Intake and Accounting get tools; the old apps' private MCP tables (Inventory's OAuth, Time Clock's service accounts) are retired.

---

## 5. Design: making it look professionally designed

**Why it looks "vibe coded":** five of the old apps brought their own private copy of the buttons, inputs and dialogs, plus their own stylesheets and floating bars. On top of that, the phone pass added blanket rules to make everything tappable. So every module has slightly different buttons, type sizes, spacing and colors.

**Would Mobbin help?** Yes, as a reference, not as the fix.

- Mobbin is a library of real screens from well-designed apps. It's very good for answering questions like "how do the best field-service and inventory apps lay out a job page on a phone?"
- ProTech OS can read Mobbin directly in these sessions, so we can pull reference screens (Jobber, ServiceTitan, Linear, Shopify, Things and others) for each screen we redesign.
- What actually makes it look designed is a **design system** enforced in code:
  - one type scale;
  - one spacing scale;
  - one color set for light and dark, with one meaning per color (blue = action, green = done, amber = waiting, red = problem);
  - one component kit (about 25 components: buttons, inputs, cards, list rows, badges, sheets, tabs, empty states);
  - and the five private copies deleted.
- Figma or a designer for a few days is optional; with Mobbin references and a written design system, it can be done here.

**Proposed order:**

1. **Design system page.** Build the design system as a page Ben can look at on his phone and approve: colors, type, buttons, list rows, cards, the job page and a package card, with Mobbin references next to each.
2. **One kit, everywhere.** Replace the five private kits with the one kit. Every screen picks up the new look at once.
3. **Redesign screen by screen, phone first:**
   - starting with the screens technicians use daily: Today, Job, Packages, Inventory, Time clock;
   - then sales: Customers, Proposals, Payments.
   - Each screen is shown as before/after screenshots for approval.

---

## 6. Suggested order of work

1. **Cut list (section 3 A and C, once Ben picks).** Quick wins; makes everything after it smaller.
2. **Design system and one component kit** (section 5). The biggest visible change.
3. **One customer, one job, one file store** (section 3 B6–B8), with the data moved over and checked.
4. **Service layer, event stream, job queue, error reporting** (section 2), module by module, with the tests kept green.
5. **MCP v2** (section 4) on top of the service layer.
6. **Remaining merges** (section 3 B), module by module.

Each step ships on its own and keeps everything working. "Every feature keeps working" stays the rule for anything not on the cut list.

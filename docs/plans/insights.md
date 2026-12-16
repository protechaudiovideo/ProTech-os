# Insights: the owner's numbers (plan)

Ben (Dec 14): "general things that I should be knowing that I can use to help improve things on the day-to-day ...
annual sales and sales by type, what percentage of our sales is networking, audio ... labor variance, missed labor,
invisible labor ... I don't need every accounting metric, that's what I have QuickBooks for."

One page, **Insights**, for admins only (D-39: no finances for field roles or Mike). A handful of numbers that move
decisions, each with one line on why it matters and a tap-through to the jobs behind it. No ledgers, no P&L, no tax:
QuickBooks keeps those.

## What it shows

Period picker at the top: This month · Quarter · Year to date · Last 12 months · a year; every number compares with
the same period last year.

### 1. Sales
- **Sales** (signed proposals' value), **invoiced**, **collected**, with the year-over-year change.
- **Sales by type**: the share of sold value per category from the accepted proposals' line items: Networking, Audio,
  TVs & video, Control & automation, Lighting & shades, Cameras & security, Power, Labor, Other. Shown as a bar per
  category with $ and %. Categories come from the catalog item on each line (unmapped items classified by the same
  keyword rules the manuals use, editable in the catalog).
- **Sales by job kind**: residential / commercial / service; **average job size**; **number of jobs won**.
- **Sales by month**: 12 bars, this year against last.

### 2. Pipeline (are we selling enough?)
- **Win rate**: proposals accepted ÷ proposals sent (count and $).
- **Days to close**: sent → accepted, median.
- **Open pipeline**: $ waiting on clients, by stage; proposals older than 30 days with no answer.
- **Where work comes from**: lead source split when the lead has one.

### 3. Labor (where the hours go)
- **Labor variance per job**: hours sold (accepted proposal's labor) vs hours clocked (Time Clock on the job).
  List of finished and active jobs sorted by overrun, with %, so the jobs that ate the margin stand out.
- **Missed labor**: hours clocked over the sold hours that no change order covers, and what they would have
  billed at the job's labor rate ($250/hr, $295/hr with Alman; $125/hr change-order rate, D-40/D-41). This is the
  money left on the table.
- **Invisible labor**: paid hours that are not on a billable job: drive time, warehouse/shop, consultations,
  unassigned clock-ins, service calls with no ticket billed. Hours and % of all paid hours, by type and by person.
- **Utilization**: billable hours ÷ paid hours, per person and team.
- **Effective labor rate**: labor revenue on finished jobs ÷ hours actually worked, against the $250/$295 target.

### 4. Margin, light
- **Equipment margin by type**: sell vs cost on accepted proposals' equipment lines, per category (no overhead, no
  accounting allocations).
- **Job margin, simple**: proposal price − equipment cost − clocked hours × an average loaded labor cost (one number
  Ben sets in settings). Marked as an estimate.

### 5. Money in (only what helps day to day)
- **Owed to us** and **overdue** (from ProTech OS invoices), the oldest first.
- **Deposits not collected** on accepted jobs.

### 6. Service
- Tickets opened/closed, median response time, service-plan revenue (monthly recurring).

## How it's built
- Module `insights` (Operations or Finance group), admin manage only; no new data is collected: everything is read
  from Proposals (accepted quotes, lines, catalog), Time Clock (entries, location types, pay), Projects/jobs, Money
  (invoices, payments), Service and CRM (leads).
- Server: one `server/insights` service with SQL views/queries per metric, cached for a few minutes; numbers
  documented in `docs/features/insights.md` with how each is computed.
- History: imported quotes and the copied Time Clock history count, so the first view already has past years.
- Phone first: headline numbers as a slim stats row per section, small bar charts, tap a number to see the jobs behind
  it. Desktop: two columns.
- Optional later: a Monday-morning summary in Today (inside the app; no emails while outbound is off).

## Settings Ben can change
- Average loaded labor cost per hour (for margin estimates).
- Which Time Clock location types count as billable (default: On-site, Service call, Remote on a job).
- Category of any catalog item.

## Order of work
1. Sales + sales by type + sales by month (needs the line categories).
2. Labor: variance, missed labor, invisible labor, utilization.
3. Pipeline.
4. Margin (light), money in, service.

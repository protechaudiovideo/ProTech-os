# GrokBot routines that can move into ProTech OS

Ben asked (Dec 13): "go through and analyze my Notion documentation and find out the routines I have that GrokBot is
currently doing that I can move over to this OS", with heavy automation as the goal.

**Sources (read only):**
- Notion "ProTech Routine Inventory — GrokBot to OpenBot Cutover (Nov 30, 2026)": 38 scheduled routines and 9 event
  workflows, with schedules and owners. On Nov 30, GrokBot had 34 enabled, 3 paused and 1 unverified; every OpenBot copy
  was off.
- Notion "Grok Bot Team Directory": Grok's own routines (7 AM morning brief, 11:30 AM decision rollup, about 7:10 PM
  timecard check) and each bot's job.
- What ProTech OS does today: `vercel.json` jobs and `docs/features/*`.

Nothing in GrokBot, OpenBot or Notion was changed to make this page.

## Summary

| Where it ends up | Routines |
| --- | --- |
| **A. Already done by ProTech OS.** Switch the bot routine off after go-live. | 17 |
| **B. ProTech OS can do it with a small build**, using data it already has. | 13 |
| **C. Stays with a bot.** It needs Gmail, iMessage, Slack reading, outside sites or Notion housekeeping; ProTech OS feeds it. | 17 |
| **D. Retire.** Finished, expired, or replaced by leaving D-Tools. | 3 |

The rule is the same for every row: ProTech OS **prepares and asks**. Anything that sends to a client, pays or orders
still waits for Ben's yes and for sending to be switched on (`OUTBOUND_ENABLED`, plus each connection's own switch).

## A. Already done by ProTech OS (switch the bot routine off after go-live)

| Ref | Bot · routine (ET schedule) | What does it in ProTech OS |
| --- | --- | --- |
| R006 | Blake · first-day and completion invoices (weekdays 8:00) | Money: milestone schedule per job, with the equipment milestone due on the first install day. Pre-send check, Ben approves in the inbox. Job `money-daily`. |
| R008 | Brandon · past-due invoice client share (paused) | Money: overdue reminders at 7, 14 and 30 days. The client email goes out only when "Email the client" and sending are on. |
| R011 | Cameron · biweekly OT before the QuickBooks cutoff (Mon 9:52) | Timeclock: overtime watch (`timeclock-overtime-watch`) and paychecks with drive-time and OT rules. |
| R012 | Cameron · biweekly Jean Wise pay (Mon 8:00) | Timeclock paychecks: create, then "Pay via Wise", by an admin. GrokBot's last run failed. |
| R016 | Finley · Origin monthly invoice payment (16th, 9:30) | Purchasing payment run on the 16th (`purchasing-payment-run`) posts the proposal to Ben's inbox. Account Balances reads the Origin balance every 15 minutes. Paying on the Origin site stays with Finley after Ben approves. |
| R018 | Grant · purchasing daily clear-out and rollup (weekdays 10:00) | Purchasing: shortages become requests by themselves (`purchasing-daily`), with vendor routing, T-14/T-4 timing and approvals. GrokBot buyers claim approved orders through `purchasing_orders_ready`. |
| R033 | Parker · PM daily equipment and schedule check (weekdays 8:04) | Job readiness per line (on hand, in transit, short), "jobs at risk" and "jobs this week" on Today, and purchasing timing chips. |
| R034 | Parker · parts capture (8:34, 12:34, 4:34) | Technicians flag lines "needed" on the job, and the daily report creates purchase requests. The tech Q&A half stays with Dale (C). |
| R036 | Remy · daily order ledger scan (weekdays 8:13) | Purchasing vendor inbox (order emails parsed for 7 vendors), ProTrack email checks every minute, EasyPost tracking, and package problem alerts. |
| R054 | Misty · JustCall call capture (webhook) | Integrations: JustCall webhook, phone matched to the customer, call or text on the timeline, unknown numbers to review. |
| R055 | Flynn · Fireflies webhook | Integrations: meeting note on the customer, and action items in Ben's inbox. |
| R056 | Flynn · Plaud webhook | Consultations: recording → transcript → drafted proposal (wave 4B). |
| Grok | Morning brief (7:00) | Ben's Today page: decisions, jobs at risk, this week, purchasing, packages, low stock, balances. It is a page, not a push (B1 adds the push). |
| Grok | 11:30 decision rollup | One inbox for every decision. Reminders when an item is a day old, three days old, then weekly (`inbox-reminders`). |
| Grok | About 7:10 PM timecard check | Timeclock open-clock check every hour (`timeclock-open-clocks`). |
| R061 | Gavin · inventory reserved-conflict alert | Notion lists its trigger and effect as unverified. In ProTech OS, the shortage engine counts only free stock (PUR-020), so a reserved item is not promised to two jobs, and low-stock alerts go to Inventory editors. |
| R028 | Margot · weekly client knowledge base pass (paused) | The customer hub is the client profile: calls, texts, meetings, proposals, jobs, notes and files on one timeline, kept current by the webhooks above. |

## B. ProTech OS can do it with a small build (recommended next)

Each one uses data ProTech OS already holds, runs as one more scheduled job, and sends nothing outside (in-app and phone
notifications, plus Slack only when Slack is switched on).

| # | Replaces | What ProTech OS would do | When |
| --- | --- | --- | --- |
| B1 | Grok morning brief; R015 (its ProTech OS part) | **Morning brief push** to Ben: decisions waiting, today's jobs and crews, jobs at risk, orders needing approval, packages with problems, overdue invoices and yesterday's calls and meetings. One notification that opens Today. | Daily 7:00 |
| B2 | R025, R027, R029 (department clear-outs) and the lead rollups by 11:15 | **One daily rollup**: what each area still has open (projects blockers, finance items, communications to answer), oldest first, with links. Quiet days are logged and nothing is sent (Ben's 11/15 rule). | Weekdays 11:15 |
| B3 | R026 Lane · weekday closeout check | **Evening closeout check**: jobs that look complete (last install day passed, all lines installed) but have no final invoice, open change orders or a missing daily report. One inbox item per job. | Weekdays 5:03 PM |
| B4 | R037 Skyler · daily schedule health check | **Schedule check** over bookings and job dates: installs on Fri–Sun, double bookings, jobs this week without a booking, consultations before 10 AM, service calls off Friday. These reuse the calendar rules already built. | Weekdays 8:01 |
| B5 | R009 Brandon · quote lifecycle watch | **Proposal follow-up watch**: a proposal sent and not accepted after 3, 7 and 14 days becomes a CRM follow-up, and an expiring proposal is flagged. Now on ProTech OS proposals instead of D-Tools. | Weekdays 8:30 |
| B6 | R020 Harper · Thursday accountability agenda | **Agenda built from ProTech OS**: jobs finished and started this week, change orders unsent, overdue invoices, open decisions, labor hours against estimate and purchasing late items. Saved as a page; posted to Slack only if switched on. | Thu 2:00 PM |
| B7 | R019 Harper · Friday meeting reminder | Reminder notification with the agenda link. | Fri 8:00 |
| B8 | R021 Harper · Friday Fireflies recap | The Fireflies meeting already arrives. Recognise the accountability meeting, file the recap and turn its action items into inbox items, as for client meetings. | When Fireflies sends it |
| B9 | Hayes · labor variance (no routine yet) | **Labor variance**: proposed labor hours against Timeclock hours per job, flagged at 80% and 100%. | Daily |
| B10 | R030 Paige · ProVision client-issue push | **Service desk daily push**: open tickets past their target, tickets waiting on the client, and plans renewing. ProVision itself stays with Paige until tickets live in ProTech OS. | Weekdays 6:00 PM |
| B11 | R057 Owen · tech support webhook | **Support webhook into the service desk**: the AI Technician event opens or updates a service ticket on the customer. Owen still does the device work. | When it fires |
| B12 | R003 Avery · weekly client Slack channel sync | Jobs starting next week, each with its Slack channel name. The channel is created in Slack only when Slack is switched on. | Sun 1:00 PM |
| B13 | R007 Blake · sales tax check | Compare the tax on each accepted proposal with the business rules and flag differences. The QuickBooks side stays with Blake. | Weekdays 9:00 |

## C. Stays with a bot (ProTech OS feeds it through the bot token)

| Ref | Bot · routine | Why it stays |
| --- | --- | --- |
| R001, R002, R060 | Avery · Slack digests and Slack batches | Reads Slack conversations. ProTech OS only posts to Slack. |
| R004 | Avery · Slack photos to CompanyCam | Slack → CompanyCam copy. |
| R013, R014, R015, R058 | Ellis · business texts (iMessage via BlueBubbles) | iMessage on the business line. ProTech OS texts only through Auto SMS (ClickSend). B1 takes over the ProTech OS part of the morning summary. |
| R017 | Flynn · meeting auto-join | Calendar video meetings and the Fireflies bot. |
| R038 | Sloane · email triage | The contact@ Gmail inbox. Vendor order mail can be forwarded to the ProTech OS vendor inbox. |
| R022 | Harper · Wednesday Avery + Ellis digest pull | Pulls the Slack and text digests above. |
| R023 | Harper · Friday ESA scorecard submit | Fills an outside form. B6 can give it the numbers. |
| R024 | Iris · 6 PM Decision Log gap check | Notion Decision Logs. ProTech OS decisions already keep their own record in the inbox. |
| R031, R032, R035 | Parker · bot documentation audits | Bot housekeeping in Notion. |
| R049 | Grok · Dale bot-requests relay | Slack channel relay. |

## D. Retire

| Ref | Routine | Why |
| --- | --- | --- |
| R005 | Blair · Julian contract signature watch | Contract finished (already paused). |
| R039 | Taylor · Gary White courier date watch | Expired job watch. |
| R010 | Brandon · D-Tools Ben-edit compare | Quotes now live in ProTech OS (D-43), and every edit is versioned and in the audit log. |

## How a routine moves over

1. ProTech OS runs its version on the live site, and its first results are checked against the bot's.
2. The bot's routine is paused in GrokBot (and stays off in OpenBot). That is done in GrokBot's own settings; this
   project never changes GrokBot.
3. Where a bot still does the outside step (C, and the paying or ordering half of A), it reads from ProTech OS with
   its token (`docs/grokbot-switch.md`) instead of from Replit apps, Notion or D-Tools.

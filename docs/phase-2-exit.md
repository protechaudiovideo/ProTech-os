# Phase 2 exit check

Run 2026-12-09 on the Vercel preview (`claude/phase-2`). D-Tools was only read, never changed.

**Exit check (plan §6):** real D-Tools customers browsable on the preview, and a matching report reviewed by Ben.
- First part: **passed**.
- Second part: the report has been sent, and Ben's review is pending.

| Step | Result |
| --- | --- |
| Connection test | D-Tools reports 437 customers, 53 projects and 920 products |
| First import | All 437 customers, 424 addresses, 323 contacts, 53 projects (all linked to a customer) and 920 products. One run of about 3 minutes |
| Rate limit | The first try was stopped by D-Tools (429) after 116 customers. Calls are now paced and retried, and a stopped run keeps its progress (commit c9b5639) |
| Hourly import | Vercel Cron at :41, reading only what changed |
| Matching readiness | Email 434, phone 425 and address 417 of 437. One customer has nothing to match on |
| Review list | 3 possible duplicates (shared email), nothing merged. Waiting for Ben |
| Data fixes for D-Tools | One email field holds two addresses, 20 customers have no address, 2 addresses have no city. Names are in the report sent to Ben, not in the repo |
| Bug found on the preview | The customers list showed no city or open-lead count. Fixed in ffc65f6, with a test |

Automated proof on every push: 75 server tests and 24 browser tests on desktop and phone. Features and their tests are listed in `docs/features/crm.md`.

Waiting on Ben:
1. His decisions on the 3 review items.
2. Which Notion pages count as customer history.
3. Whether D-Tools opportunities should come in as leads.

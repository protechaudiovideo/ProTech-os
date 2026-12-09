# Decisions log

Ben's answers to Phase 0 questions. Each decision is also noted under the matching question in `docs/features/<app>.md`. Items marked **new feature** are additions Ben asked for, which the plan's "no unrequested features" rule now allows.

## 2026-12-09

| ID | Area | Decision | Effect on the build |
| --- | --- | --- | --- |
| D-01 | Fieldline (proposals) | Labor rates are editable data, not fixed from the SOPs. Admins can create several named labor rates. | **New feature:** a labor-rate list in proposals settings (create, edit, retire). A proposal or line picks a rate, and existing proposals keep the rate they were priced with. Replaces the hardcoded $125/h default. |
| D-02 | Fieldline | Payment options are created by the team with any percentages. | **New feature:** a list of named payment options (milestones and percentages totalling 100%). A proposal picks one and can still be adjusted. No built-in 30/30/30/10 and no SOP guard. |
| D-03 | Fieldline | Service plans are created and edited in Fieldline. | **New feature:** a service-plan library (name, description, price, terms) that proposals pick from. Nothing is taken from the SOPs. *Still to confirm:* monthly price, annual price, or both. |
| D-04 | Intake Form | Intakes are saved to a secure database, not just the browser. | **New feature:** submissions are stored in ProTech OS. Sensitive answers (alarm and lock codes, Wi-Fi and account passwords) are encrypted at rest and visible only to allowed roles. *Still open:* staff-only or also a client link, and how to recover intakes saved in browsers today. |
| D-05 | Sign | ProTech Sign has never signed a real contract. It is being built to replace a paid DocuSign-type service. | No legal evidence to migrate; production rows are test data. The consent-wording fix (A-SGN-01) can be made freely. |
| D-06 | Timeclock | Reports use the QuickBooks Sunday–Saturday period. | Change: Admin Reports move from Monday-anchored to Sun–Sat periods (A-TCK-16 picked). TCK-053 and the reports features update accordingly. |
| D-07 | All apps | ProTech OS login replaces every public self sign-up. | No sign-up pages in Projects, ProTrack, Timeclock, Origin or KGEAR. Admins add users. Origin and KGEAR "dealer" accounts are not carried over. |
| D-08 | Rack Builder | Rack Builder needs serious rework later. | Ported as it is for now (Phase 4). Its open questions are deferred to that rework, which joins the "Later" list. |
| D-09 | Auto SMS | Text wording and date format can stay as they are. | No change. |
| D-10 | Timeclock | Notifications should be built into ProTech OS instead of Slack. | **New feature:** ProTech OS notifications for Timeclock events (overtime watch, reminders, clock events, approvals). Timeclock's Slack integration is not ported. *Still open:* in-app only or also phone push, and whether other modules (Inventory, ProTrack, Projects) also move off Slack. |

## Still waiting on Ben

- **Timeclock overtime numbers** (timeclock.md Q3): explained 2026-12-09.
- **Origin load-status scale and permission switches** (origin-calculator.md Q1–2): explained 2026-12-09.
- **Intake Form:** staff-only or client link; recovering today's browser-only intakes.
- **Notifications:** in-app only or phone push too; Slack for the other modules.
- **Service plans:** monthly, annual or both prices.
- The remaining open questions in each feature file, and which audit items to pick (`audit.md`).

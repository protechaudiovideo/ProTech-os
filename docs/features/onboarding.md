# Onboarding (Launchpad): feature list

Ben, Dec 14 (D-49): bring Launchpad, his unfinished technician onboarding and training app (repo `onboarding`, branch
`claude/new-session-augb9y` @ `49edc44`), into ProTech OS on the design rules, and finish it. ID prefix **ONB**. The
plan, what was dropped and why: `../plans/onboarding-polish.md`.

Status: built. `S` = server test (`tests/server/onboarding.test.ts`, real Postgres; pure rules in
`tests/server/onboarding-rules.test.ts`), `B` = browser test (`tests/e2e/onboarding.spec.ts`, desktop and phone).
Phone screens: `../design-system/screens/onboarding-*.png`.

## Training review and live procedures

Open **Onboarding → Library → Field Procedures** to check a procedure. Choose **Start a job**, **Prepare equipment** or **Finish the day**. A fresh read checks the exact Notion section against the owner’s approval. A missing connection, incomplete read, changed page or unverified approval withholds the instructions. Ask the owner to resolve it. Training material cannot substitute for a missing procedure.

**Managers** can publish training, review a version in **Content**, and see who reviewed and signed each version. Publishing opens a new review. Earlier completions, reviews and signatures remain tied to their original version. The old approval flag was also set by manager actions. It is retained unchanged and displayed as unverified unless the owner has signed that version.

**The signed-in company owner** can approve reviewed training. That approval applies only to the lesson. For field procedures, use **Content → Field Procedures**, check the exact Notion wording and confirm approval. Staff and authorized assistants can then read those steps. Changing the source or losing its approval blocks further reads. The owner can withdraw approval even if the page is inaccessible. A later restoration needs a fresh read and sign-off. No action here edits Notion, changes app permissions, authorizes a purchase or sends a message.

### Source and access checks

The reader uses the three crew guides under [On the job](https://app.notion.com/p/443ef63881a6812e8748d99f7d777b65). Grant the dedicated handbook connection read access to the individual guides only. Leave PM handoff, purchasing rules, My Day and proposal preferences under their existing permissions. An approval for a previous source cannot carry over to a new page.

| Topic | Notion source | Exact level-two heading |
| --- | --- | --- |
| `kickoff` | [Start a job](https://app.notion.com/p/443ef63881a681e2a6d4c5ff4c9677d1) | ProTech OS · Start a job |
| `equipment` | [Prepare equipment](https://app.notion.com/p/443ef63881a68159b69ad666ab4ce487) | ProTech OS · Prepare equipment |
| `daily_report` | [Finish the day](https://app.notion.com/p/443ef63881a6816dbd88d0f53a1acd7f) | ProTech OS · Finish the day |

- Put every step and exception under the matching heading exactly once. Use plain paragraphs or list items with no links, nested blocks or restricted details. Keep each procedure within 50 items and 6,000 characters. The next level-one or level-two heading ends the section. Put navigation links and related reading after a separate plain **References** heading at level two.
- A dedicated read-only `HANDBOOK_NOTION_TOKEN` takes precedence when present. Otherwise an existing Engineering connection or the Sales rules connection can serve its exact configured page only. A failed connection stops the lookup. No shared credential receives additional page access. The reader makes bounded GET requests, never follows linked pages and discards incomplete reads.
- Approval covers the page ID, topic, page edit time, heading, block identifiers, wording and order. Even a same-minute text edit invalidates this proof. A change outside the procedure can also invalidate it when Notion updates the page edit time. The server checks the owner’s identity on every approved read. Multiple active administrators require a valid `PROTECH_OWNER_USER_ID` for the owner resolver.
- Migration `0098_training_approval` only adds nullable signature columns, an evidence constraint and the current procedure decision table. It does not update pre-existing rows. The immutable audit records the actor, decision and version without copying handbook text. The historical database column `owner_approved` is retained for compatibility. The public `ownerApproved` field comes from the independent signature.
- The read-only MCP tool `onboarding_procedure_get` accepts only `topic` with `kickoff`, `equipment` or `daily_report`. It requires Onboarding view access and a matching read or write scope. The same result is available through its authenticated tool mirror and `GET /api/onboarding/procedures/:topic`. Only `approved` includes instructions. Stop on `missing`, `stale` or `unapproved`. Responses carry the check time, source and topic. Approved responses also carry the revision, source edit time and approval time.
- `onboarding_library_search` and `onboarding_library_get` return training only. `onboarding_content_status` separates review, approval and unverified history. `onboarding_publication_audit` includes `content.owner_approved`. The tools cannot inspect unapproved handbook text, impersonate a reviewer or sign approvals. Review and approval requests require the exact version ID. Revision publication rejects caller-supplied approval flags.

Verification lives in `tests/server/onboarding-governance.test.ts` and `tests/e2e/onboarding-governance.spec.ts`. Tests use synthetic staff, a local database and simulated Notion responses. No test contacts the live handbook.

## Who can do what (checked on the server)

| Onboarding level | Default | Can |
| --- | --- | --- |
| view | Technician | Their own path, lessons, quizzes, practice day, guide check, policies, outside tools, library, help, equipment, team |
| edit | per-user override (mentors) | Also the people they mentor or manage: their record and practical sign-offs |
| manage | Project Manager, Admin | Everyone: assign paths, verify tool access, confirm paperwork and check-ins, approve readiness, help queue, equipment, content, policies, audit trail |
| admin | Ben | Readiness override with a reason |
| none | Virtual Assistant | Nothing |

## Features

| ID | Feature | Test |
| --- | --- | --- |
| ONB-001 | Module `onboarding` (Operations), schema `onboarding`, migration 0045 with role defaults; the starter curriculum seeds itself idempotently (43 content items, ProTech Academy links, 19 outside tools, 6 policies, 5 paths, team with Dale as an AI assistant) and never overwrites edits | S seed |
| ONB-002 | My training: one next step, progress line, readiness badge, phases A–F as rows, what waits on someone else, first-day notes, ProTech Academy | B |
| ONB-003 | Managers and mentors see what waits on them (people without a path, reviews, open help) on My training | S who sees what |
| ONB-010 | Lessons: blocks (text, notes, steps, links, video, image), checklist autosave with a version check across devices; done only when every item is ticked | S, B |
| ONB-011 | Prerequisites and unpublished content block a step on the server, with the reason shown | S |
| ONB-012 | Quizzes and scenario sets graded on the server; answer keys never sent before submitting; explanations after | S |
| ONB-013 | Safety-critical questions must be right whatever the score | S |
| ONB-014 | Retried submissions are idempotent; answers for other questions are ignored | S |
| ONB-015 | Practice day ("Training Residence") on fictional data, decisions graded, written steps need enough words; writes only to onboarding records | S |
| ONB-016 | ProTech Academy check: needs the reading confirmed; a missing guide link is an honest blocked state | S |
| ONB-017 | Policies: acknowledged in-app once the owner's text is published; placeholders can't be acknowledged | S |
| ONB-018 | Outside paperwork (QuickBooks Workforce): the trainee reports it done, a manager confirms | S (via review queue) |
| ONB-020 | Practicals: the trainee sends a reflection or evidence link (never completes it) | S, B |
| ONB-021 | Mentor sign-off with a rubric; only an observed pass with every critical item met completes it; self-attestation kept as evidence | S, B |
| ONB-022 | Nobody signs off their own practical (code and a database check); mentors only for their mentees | S |
| ONB-030 | Outside tools: request access, "I can log in" (waits for verification), setup instructions, links; apps that became modules (Projects, Time Clock, Inventory, ProTrack) have no step | S, B |
| ONB-031 | Managers record invitation sent, verify (how checked + permission level given), block, not needed, remove; stale edits refused | S |
| ONB-040 | Library: published lessons, scenarios and quizzes, searchable; retired content leaves it | S |
| ONB-041 | Team directory; Dale labelled as an AI assistant, not a person | S seed |
| ONB-050 | Need a hand?: saved first, double taps deduped, manager told in ProTech OS (no Slack, email or text) | S |
| ONB-051 | Private requests only to the person's manager (and admins); passwords and codes refused | S |
| ONB-052 | Replies, "I'm on it", resolve with a note; the requester is told | S (routes) |
| ONB-060 | Equipment receipts: managers issue, the technician confirms; returned, lost, damaged; access codes refused | S |
| ONB-070 | People: everyone in training with progress and readiness; people with Onboarding access and no path, with Assign path | S, B |
| ONB-071 | Assign path: path, employee or contractor, start date (due dates), manager, mentor; contractors get the Contractor path and no employee paperwork; once per path | S, B |
| ONB-072 | A person's record: readiness, steps by phase, tools, equipment, history | B |
| ONB-073 | Managers confirm check-ins and paperwork, mark a step not needed (with a reason), reopen a done step | S |
| ONB-075 | Technicians see only their own training; mentors their mentees; managers everyone; every route checks the level | S, B |
| ONB-080 | Readiness: supervised field work (phases A–D, tool access verified) and independent work (everything plus supervised approval); learning complete is not readiness; waiting for verification doesn't count | S |
| ONB-081 | Approval records scope and restrictions; reopening a step lapses it and keeps the record | S |
| ONB-082 | Admin override with a specific reason, audited; nobody approves themself (code and a database check) | S |
| ONB-085 | Reviews: practicals to sign off, tool access, paperwork, check-ins due within a week | S, B |
| ONB-090 | Training content, manager review of a specific version and separate owner sign-off | S, B |
| ONB-091 | Edit text: publishes a new version; existing steps keep theirs unless reassigned (old evidence kept); financial and HR terms need confirmation | S |
| ONB-092 | Retire an item | S (library) |
| ONB-093 | Policies: publish the approved text; earlier acknowledgments stay on their version | S, B |
| ONB-095 | Audit trail: every approval, sign-off and change; append-only in the database (UPDATE, DELETE, TRUNCATE refused) | S |

**Total: 37.** Notifications go through ProTech OS's own notifications (in-app, and phone push only where the person
already has it); nothing is sent by email, text or Slack.

## Later (not built)

The block-by-block content editor and the path editor (paths change through the seed until then), a settings screen
(guide link, first-day text), team directory editing, CSV export, Notion import, an offboarding checklist, and a
role-default path on invite.

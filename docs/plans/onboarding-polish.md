# Onboarding (Launchpad) polish plan

Ben, Dec 14 (D-49): bring Launchpad, his unfinished technician onboarding and training app, into ProTech OS as the
**Onboarding** module, on the design rules (D-45 to D-48), and finish it. Source: repo `onboarding`, branch
`claude/new-session-augb9y` @ `49edc44` (Next.js 16 + Clerk + Neon). It stays live at protech-launchpad.vercel.app
until this module replaces it. Ben is its only real account, so no data moves.

## What exists in Launchpad (kept)

| Area | What it does | In ProTech OS |
| --- | --- | --- |
| Paths | 5 versioned templates (Junior, Experienced, Lead technician, Contractor, Annual refresher), six phases A–F (Get Connected → Keep Growing), prerequisites, due dates from the start date, contractor rules (no employee paperwork) | Kept, seeded |
| Content | 43 versioned items (lessons, quizzes, scenarios, the "Training Residence" practice day, guide check, 5 practicals), "Proposed, pending owner review" labels, answer keys never sent to the phone | Kept, seeded |
| Learning | Lesson checklist autosave, server-graded quizzes with critical questions, scenario feedback, 10-step practice-day simulation on fictional data, guide check (ProTech Academy links, `#module~<id>` deep links) | Kept |
| Practicals | Trainee submits a reflection or evidence; a mentor records an observed rubric; only an observed pass with every critical item met completes it; nobody assesses themself (DB check) | Kept |
| Readiness | Learning complete ≠ ready. Supervised field work (phases A–D done) then independent tasks (everything + supervised approval); scope and restrictions; reopening a requirement lapses the approval but keeps the record; override only with a reason, audited | Kept |
| Outside tools | A checklist step per outside app (Google, Slack, CompanyCam, OvrC, UniFi, D-Tools, Notion, Dale…) with an honest state machine: request → invitation sent → "I can log in" → manager verifies | Kept for outside tools only |
| Policies | Acknowledgments of published policy text; placeholders can't be acknowledged until the owner supplies text; external paperwork (QuickBooks Workforce) is "trainee reports, manager confirms" | Kept |
| Help | "Need a hand?" requests with category and urgency, private requests only to the manager, refuses passwords and codes, replies, resolve | Kept, in-app only |
| Equipment | Receipts the technician confirms; returned, lost, damaged | Kept |
| Team | Directory with Dale shown as an AI assistant, not a person | Kept |
| Audit | Append-only trail enforced by a database trigger | Kept (`onboarding.audit_events`) |

## What is dropped

- **Clerk, invitations, owner bootstrap, dev sign-in, Google Workspace owner MFA.** ProTech OS login and Admin → Users replace them. Organizations and memberships become `core.users`; Launchpad roles become the module's access levels.
- **App-access steps for apps that are now ProTech OS modules:** ProTech Projects, Time Track (Time Clock), Inventory, ProTrack (and Sign). A person's access to those is their ProTech OS role. Lessons that named the old Replit apps now say "ProTech OS".
- **Provisioning adapters and jobs.** No vendor API was ever verified; every outside tool is a manual step, as it already was in practice.
- **Outbound sends.** No Slack notice, no Resend email, no outbox, no cron. Everything that notified goes through ProTech OS notifications (in-app, plus phone push only where the person already has it).
- **Guide HMAC callback, Notion import, rate-limit table, integrations page, CSV export, offboarding tasks.** The guide is a claude.ai artifact that cannot call back; completion stays "read the sections + pass the check". Deactivation is Admin → Users. Later if wanted (below).

## Roles

| ProTech OS level | Who (default) | Can |
| --- | --- | --- |
| view | Technician (and contractors, who get the Technician role or a custom one) | Their own path, lessons, quizzes, practice day, guide check, policies, outside-tool checklist, library, help requests, equipment receipts, team |
| edit | A mentor (per-user override, or a custom role) | Also: people they mentor or manage, and record practical sign-offs for them |
| manage | Project Manager, Admin | Everyone: assign paths, verify outside-tool access, confirm paperwork and check-ins, approve readiness, help queue, equipment, policies, content review, audit trail |
| admin | Ben | Readiness override (with a reason) |

Virtual Assistant: none. Nobody signs off their own practical or readiness.

**Assigning a path.** Admin → Users has no clean hook to run module code after an invite (the route is inline in `server/admin/routes.ts`), so managers assign the path in Onboarding → People: it lists everyone with Onboarding access who has no path yet, with **Assign path** (path, start date, manager, mentor, employee or contractor). A role default can be added later.

## What is missing to be finished and polished

1. Launchpad's UI is its own (Poppins-free but custom cards, big "Next up" hero, charcoal blocks, tile grids). It moves onto the kit: system font, Apple buttons, `PageHeader`, `ListGroup`/`ListRow` rows, `StatusBadge` tones, `ModuleTabs` for sections (feeding the floating bar), small icons, names that wrap instead of truncating.
2. Phase progress tiles → one compact progress line plus phase rows. "Next up" → one plain card with the primary button.
3. Manager screens were desktop tables → phone-first rows with detail screens.
4. Policies were placeholders with no way to supply text from the app → a Policies screen for managers.
5. Content was "pending owner review" with no simple way to approve it → Content screen: preview as a technician sees it, mark reviewed, retire.
6. Assignment depended on invitations → People → Assign path.

## Build list (in order)

1. Module key `onboarding` (Operations), icon, `MODULE_HOME`, default levels (Technician view, PM manage, VA none).
2. Schema `onboarding` + migration `0045_onboarding.sql` (role_permissions rows, append-only audit trigger, no-self-assessment checks), `drizzle.config.ts` schemaFilter.
3. Idempotent seed of the curriculum (43 items, guide links, 18 outside tools, 6 policies, 5 paths, team with Dale) on server start and in migrate; never overwrites edits.
4. Server `server/onboarding`: task views and eligibility, enrollment snapshots and reassignment, lessons, quizzes, simulation, guide check, policies, external paperwork, outside-tool state machine, practicals, readiness, help, equipment, people and assign path, reviews queue, content review, audit list. Every route behind `requireModule('onboarding', …)` plus scope checks.
5. Client `client/src/pages/onboarding`: My training, task screens (each kind), Library, Tools, Help, Equipment, Team; People, person detail (readiness, tasks, practical sign-off, tools, equipment), Reviews, Help queue, Content, Policies, Audit. ModuleTabs.
6. Tests: business rules ported to `tests/server/onboarding*.test.ts`; `tests/e2e/onboarding.spec.ts` on phone and desktop; `docs/features/onboarding.md` (ONB IDs).
7. Phone screenshots `docs/design-system/screens/onboarding-*.png`.

**Later (not in this pass):** the block-by-block content editor and path (template) editor (paths and content are edited through the seed until then), settings screen (guide URL, first-day text), team directory editing, CSV export, Notion import, offboarding checklist, a role-default path on invite.

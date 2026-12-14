# One look across ProTech OS (design system): feature list

Plan §5.11 ("Design and navigation cleanup"), D-42. Ben (Dec 12): *"UI-wise, I also think that there needs to be some cohesiveness between things. Like the project intake form has some weird font going on in there."*
The shell owns identity, theme, user and search. A module owns only its section tabs and its content. `B` = browser test (desktop and phone), `S` = server test.

## The page contract

Every module page is built the same way, top to bottom:

1. **Module tabs** (`ModuleTabs`, `client/src/components/page-chrome.tsx`): one row of underline tabs right under the shell header. On phones the row scrolls sideways inside its own strip, never the page. When a module has several admin pages (settings, audit logs, sync screens), they go together in a **Settings ▾** menu at the end of the row. A module with a single settings page keeps it as the last tab. Proposals has a **More ▾** menu grouped by Library, Money and Connect.
2. **Page title** (`PageHeader`, same file): one `h1` (Poppins, 24 px, semibold) with a one-line description and the page's actions on the right. Brand bars, welcome heroes, eyebrows and module avatars are gone.
3. **Content**: shared components from `client/src/components/ui`.

Type: Poppins for headings and text (`--app-font-heading`, `--app-font-sans` in `client/src/index.css`). Mono is used only for numbers, IDs and codes. Labels are in sentence case, never in shouting uppercase. Colours: the ProTech blue primary and the shell's tokens, in both light and dark.

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| UI-001 | Shared `PageHeader` (title, description, actions) and `ModuleTabs` (underline tabs, Settings/More menu, phone scrolling, custom router links) | One page chrome for every module | `client/src/components/page-chrome.tsx` | B every module spec |
| UI-002 | Customers (CRM) tabs sit above the page title, like every other module | Same order everywhere | `client/src/pages/crm/common.tsx` `CrmNav top` | B `crm.spec.ts` |
| UI-003 | Intake restyled: no "elevate." brand, serif headings or lowercase copy. The intake's name is the page title, sections are a progress list, and inputs, buttons, chips and dialogs use the shared look. No internal question codes are shown | Ben's "weird font" | `client/src/pages/intake/intake.css`, `Questionnaire.tsx`, `IntakePage.tsx` | B `intake.spec.ts` |
| UI-004 | Sign: plain page titles (Overview, Documents, Templates, Contacts, Settings, New document), no mono eyebrows or 5xl headlines. The signer page uses the ProTech mark | One type style | `client/src/pages/sign/*` | B `sign.spec.ts` |
| UI-005 | Proposals: Fieldline's second sidebar and top bar became module tabs (Overview, Studio, Opportunities, Proposals, Projects, Clients, Catalog, More ▾) with search and New at the end of the row. No Fieldline fonts or uppercase labels. "Fieldline" no longer appears to users ("Proposals" / "ProTech OS"). The shell sidebar no longer folds there | Plan 5.11, review notes | `client/src/pages/proposals/components/AppShell.tsx`, `styles/protech-last.css`, `styles/tokens.css` | B `proposals.spec.ts` |
| UI-006 | Projects (/jobs): Projects, Reports and Product manuals tabs. Settings, D-Tools sync and Audit log sit in the Settings ▾ menu | Admin pages are not top-level tabs | `client/src/pages/projects-app/ProjectsApp.tsx` | B `projects.spec.ts` |
| UI-007 | Inventory: the second sidebar and phone header became tabs (Inventory, Search, Low stock, Logs, Settings). Locations are on the Inventory tab. Content keeps room below for the floating buttons | Plan 5.11 | `client/src/pages/inventory-app/components/layout/main-layout.tsx` | B `inventory.spec.ts` |
| UI-008 | ProTrack: tabs (Packages, Received photos, Settings ▾ with Settings and Activity log) replace the "ProTrack" bar on every page. "Add package" moves to the page title | One title per page | `client/src/pages/protrack-app/ProtrackApp.tsx`, `pages/home.tsx` | B `protrack.spec.ts` |
| UI-009 | ProTrack on phones: the compact list is the default there too, the list/card toggle is shown on phones, and the chosen view is remembered. Long-press selection works in card view | 16 packages filled 8 phone screens | `pages/home.tsx` | B `protrack.spec.ts` "dashboard…" |
| UI-010 | Timeclock: tabs (Clock in, Timesheets, Reports or Calendar, Settings ▾ with the admin pages, My requests and Settings) replace the title bar, the floating bottom pill and the ⋯ menu. Nothing floats over the timesheet | Plan 5.11 | `client/src/pages/timeclock-app/TimeclockApp.tsx`, `components/floating-nav.tsx` | B `timeclock.spec.ts`, `timeclock-app/*` |
| UI-011 | Auto SMS, Origin and Admin use the shared tabs (Mission Control had Inbox / Settings tabs until its in-shell inbox was removed, cut list A5). Admin gets Users, Roles, Bot tokens and Data move tabs | Same navigation everywhere | `autosms/AutoSmsApp.tsx`, `origin/layout.tsx`, `admin/nav.tsx` | B module specs |
| UI-012 | Removed (Ben, Dec 14 2026: cut list A5). The Mission Control inbox in the shell used the shell's light/dark tokens and type, without the ProTech wordmark; that inbox is gone. The TV / device-link screen keeps the dark TV design | "Jarring in shell" | – | B `missioncontrol.spec.ts` (the screen keeps the wordmark) |
| UI-013 | Account Balances: shared page title and "Refresh all". Labels are no longer in all-caps mono (mono stays only on amounts and invoice numbers) | One type style | `client/src/pages/balances/*` | B `balances.spec.ts` |
| UI-014 | Origin and KGEAR: sentence-case labels and the shared page title (KGEAR's centred all-caps title is gone) | Two calculators, one look | `origin/*`, `kgear/calculator.tsx` | B `origin.spec.ts`, `kgear.spec.ts` |
| UI-015 | Page `h1`s across modules use the same size and weight | One type style | module pages | B module specs |
| UI-016 | CRM pipeline: six main columns (Lead, Discovery call, On-site consultation, Proposal, Signature, Project). The rest fold into "Other stages" unless "All stages" is on (remembered per browser). Each card has "Move to <next stage>" and a menu for any stage instead of a dropdown | Plan 5.11 "5–6 visible stages" | `client/src/pages/crm/pipeline.tsx` | B `crm.spec.ts` "a lead moves…" |
| UI-017 | Customer list "Last activity" column (newest timeline event, read only) | Review: list lacked activity | `server/crm/routes.ts`, `customers.tsx` | S `crm.test.ts` "lists and searches…" |
| UI-018 | Shell: the phone search placeholder is "Search…", the theme button shows a sun or a moon (never a monitor), and the logo has a light-on-dark version instead of a white box | Review notes | `client/src/shell/AppShell.tsx`, `components/brand-logo.tsx`, `public/brand/protech-logo-trim-dark.png` | B `shell.spec.ts` |
| UI-019 | One component kit: the Projects, Inventory, ProTrack and Timeclock copies of the simple components (button, badge, card, input, label, textarea, separator, skeleton, switch, checkbox, avatar, tabs, table, alert) re-export `@/components/ui/*` | 5 copies of each | `client/src/pages/*/components/ui/*.tsx` | B module specs |
| UI-021 | ProTrack list rows on phones keep the tracking number on one line: it ends in "…" (full number as the tooltip and in the package), the copy button is a real tap target (24 px), and the status column is narrower on phones so the name and number get the room | Tracking numbers wrapped mid-number across 2–3 lines | `client/src/pages/protrack-app/components/package-list-row.tsx` | B `protrack.spec.ts` |
| UI-022 | Timeclock's clock-in page has the shared page title ("Clock in", or "On the clock" during a shift) above the card | Every page has one title | `client/src/pages/timeclock-app/pages/dashboard.tsx` | B `timeclock.spec.ts` |
| UI-023 | One "Speaker & amp calculator" entry under Design tools (Origin and KGEAR merged behind a switch), and Origin's dense inputs replaced by the shared field look (DES-001..006 in [origin-calculator.md](origin-calculator.md#one-speaker--amp-calculator-plan-511)) | Two calculators, two looks | `client/src/lib/module-nav.ts`, `client/src/pages/calculator/*`, `origin/*` | B `calculator.spec.ts` |
| UI-024 | The sidebar label of the Projects module stays **Projects** (Ben, Dec 12: no rename to "Jobs"; the job hub is reached from Customers) | Decision | `shared/modules.ts` | B `calculator.spec.ts` "one calculator entry…" |
| UI-020 | One toast system: the module toast hooks re-export the shell's store, and the shell renders the only `<Toaster />` | 15 toast files | `client/src/pages/*/hooks/use-toast.ts`, `client/src/App.tsx` | B module specs |

## Phones (Ben, Dec 13: "this is just not optimized for mobile whatsoever")

Ben uses ProTech OS from his iPhone, also installed to the Home Screen. Every rule below only applies on touch screens (`@media (pointer: coarse)`) or below `md` (768 px), so desktop with a mouse keeps its layout (plan §1); the shell rules are at the end of `client/src/index.css`, Fieldline's in `client/src/pages/proposals/styles/protech-last.css`.

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| UI-030 | Tap targets: on touch screens every button, link-like control, tab, menu item and select is at least 40 px tall; icon buttons are at least 40 px wide. Plain links inside a row (a customer's name in the list, a job's customer) become 40 px tall too (`touch:inline-flex`). Checkboxes, switches and radios keep their size: their row label is the target. `data-tap="inline"` opts a control out | 20–90 % of buttons and links were under 32 px | `index.css` (phone pass), `protech-last.css`, the `touch:` variant | B `mobile.spec.ts` |
| UI-031 | Text: nothing under 12 px on phones (`text-[9px]`…`text-[11px]`, Fieldline's labels, mono codes and the proposal document's labels are raised to 12 px) | Up to 827 tiny text nodes on a page | `index.css`, `protech-last.css`, `intake.css` | B `mobile.spec.ts` |
| UI-032 | Sideways tab strips (module tabs, a job's and a customer's sections, the proposal editor's tabs, stage pickers) keep scrolling but show it: the edge with more tabs behind it fades out, and the current tab is scrolled into view (`useTabStrip`, `TabStripNav`) | Tabs were cut off at the edge ("D-Tools pr…", "Ven…", "Set…") with no hint | `client/src/components/page-chrome.tsx`, `crm/job.tsx`, `crm/customer-hub.tsx`, Fieldline `components/ui/index.tsx` | B `mobile.spec.ts` |
| UI-033 | Wide tables become stacked rows on phones: `<table data-phone-cards>` keeps its markup and test ids; below `md` each row is a two-column card with the title on the left, the amount (`data-phone="end"`) and status (`end2`) on the right, one muted line (`meta`), and desktop-only columns hidden (`hide`). Used by Proposals (overview, proposals, clients, projects, a project's equipment) and D-Tools projects, whose stage now shows on phones too | 645–700 px tables had to be swiped inside | `index.css`, the pages' tables | B `mobile.spec.ts`, `proposals.spec.ts` |
| UI-034 | Home Screen app: the shell header, content, sticky sub-headers, the phone sidebar, sheets and every bottom-fixed bar or button (Inventory's search pill, ProTrack's bar, Projects' search, the signer's bar) keep clear of the notch and the home bar with `env(safe-area-inset-*)`. Full-height things use `dvh`, not `vh` | `viewport-fit=cover` put content under the notch and the home bar | `index.css`, `components/ui/sheet.tsx`, module pages | B `mobile.spec.ts` |
| UI-035 | Boards on phones: the Customers pipeline and the Proposals opportunities board show a stage picker (each stage with its count) and one stage's cards at full width, never partly visible columns. The picked stage follows a card you move, so you see where it went | Columns were cut off at the right edge, or every stage stacked into one long page | `crm/pipeline.tsx`, `proposals/pages/opportunities/*` | B `mobile.spec.ts` "boards…", `crm.spec.ts`, `proposals.spec.ts` FLD-018 |
| UI-036 | Dialogs on phones are full width, scroll inside, and sit in the part of the screen the keyboard leaves visible (`--vv-height`/`--vv-top` from `visualViewport`), so their buttons stay reachable while typing | Buttons ended up under the keyboard | `client/src/main.tsx`, `index.css` | B module specs |
| UI-037 | Grids that only set columns from a breakpoint up (`md:grid-cols-2`) start from `grid-cols-1` on phones, so a long name truncates instead of pushing the page past the edge | Today's cards and Sign's overview ran 360 and 91 elements off the right edge | pages with responsive grids | B `mobile.spec.ts` |
| UI-038 | A phone check of the screens Ben uses on the go (Today, Inbox, Notifications, Customers and a customer, a job, Pipeline, D-Tools projects, Proposals overview, opportunities, proposals, a proposal, clients and projects, Purchasing, ProTrack, Inventory, Projects, Timeclock, Sign, Service, search) at 375 px with long D-Tools-style names: no sideways page scroll, nothing past the right edge outside a scrolling strip, inputs at 16 px or more (no zoom on focus), no button or link under 32 px | Keeps phones from regressing | `tests/e2e/mobile.spec.ts` | B `mobile.spec.ts` (phone project) |

## Kept on purpose (module behaviour differs)

These module copies are kept because they add props or behaviour the shared component does not have:

- `dialog` (ProTrack `overlayClassName`, Timeclock layout changes);
- `sheet` (ProTrack `modal` and `onOverlayClick`);
- `select` (stacking above the module sheets);
- `dropdown-menu`, `alert-dialog`, `tooltip`, `popover`, `calendar`, `form`, `command`, `drawer`, `sidebar`.

Proposals keeps its own Fieldline component set (`components/ui/index.tsx`, its own Toast provider), restyled through `styles/protech-last.css`. Rack Builder is being rebuilt separately and was not touched.

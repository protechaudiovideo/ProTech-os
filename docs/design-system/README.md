# ProTech OS design system

**Current standard · December 23, 2026.** The live reference is [/design](https://os.protechaudiovideo.com/design). Start every page with the shared components shown there. This guide supersedes previous glass control examples, including archived screenshots and D-46. Use the [review checklist](#daily-and-on-demand-ui-review) when adding a route or reviewing a release.

ProTech OS is the one app ProTech Audio & Video runs on: jobs, packages, inventory, time, proposals and money, used mostly on an iPhone in a truck or on a job site, and on a laptop in the office. This system is what makes every screen look and work the same. It replaces the five separate button-and-dialog kits that came over with the old apps, which is why screens look different from module to module today.

**Approved by Ben on December 14, 2026** (system font, Apple-style buttons). Every shared control now has one look in every app (see "Controls" below). It is becoming the one component kit in the app (`client/src/components/ui`): Inventory, Time Clock, Jobs and ProTrack now use it instead of their own copies, and Proposals' buttons match it (before and after: `screens/kit-before-*.png`, `screens/kit-after-*.png`). Screens are redone on it one by one: technicians' screens first (Today, Job, Packages, Inventory, Clock), then sales and money. Each screen is shown before and after.

## Principles

1. **Compact, phone first.** Keep common controls and related information together. Keep text readable and controls easy to reach. Use the shared sizes below. A short control alone is not a defect.
2. **One action per screen.** Each screen has exactly one primary (blue) button, for the thing it exists to do. Everything else is secondary or behind "…".
3. **Colour means something.** Blue is "you can press this". Green is done, amber is waiting, red is a problem. Colour is never decoration, and never means two things.
4. **Rows, not tiles.** Lists are plain rows (name, one meta line, one status). Details open on their own screen; editing happens there, not inside the list.
5. **Say it plainly.** Sentence case, real words, no jargon or codes where a name exists ("Smith residence", not "PRJ-2418"). Buttons are verbs: "Add package", "Send invoice".
6. **Calm surfaces.** White cards on a light grey page (near-black in dark mode), hairlines instead of heavy borders, one subtle shadow. The brand shows in the blue and the logo, not in gradients.

## Colour

- **Grounds:** `canvas` (page), `surface` (cards, lists, bars), `surface-sunk` (bands between sections). Text is `ink`; secondary text is `ink-muted` (5.5:1 or better on every ground, both themes).
- **Action:** `brand`. It is the logo's sky blue taken darker (#0A6FBE) so white text on it passes 4.5:1; dark mode uses a lighter blue (#4DB2F7) with dark text. `brand-soft` with `brand-ink` marks selection.
- **Identity:** `sky` (#2BA5F7) and `indigo` (#4362AC) come straight from the logo. They are used for the logo, charts and the cover, never for small text on white.
- **Status:** `ok`, `warn`, `danger`, each with a `-soft` ground for badges (see the Badge component for exactly what each means).
- **Edges:** `line` is the hairline between rows (decoration only); `control-border` is the edge of inputs (3:1). Buttons have no outlines.
- **Dark mode** is the same system with its own values, chosen so every pair passes contrast. Cards lose their shadow and keep the hairline.

## Type

One family: **the device's own system font**, which is San Francisco on iPhone, iPad and Mac (Segoe UI on Windows). It is what Apple's own apps use, so ProTech OS reads like a native app, and it loads instantly because nothing is downloaded. The website's Poppins stays on the website. A monospace face is used only for money, quantities and tracking numbers (`figure`). Seven sizes only:

| Style | Use |
|---|---|
| `display` 28/34 semibold | the page title, once per screen |
| `title` 20/26 semibold | section and sheet titles |
| `heading` 16/22 semibold | row and card titles |
| `body` 15/22 | running text (inputs 16px on phones) |
| `body-strong` 15/22 semibold | emphasis, button labels |
| `small` 13/18 | meta lines and help text; nothing smaller in running text |
| `label` 12/16 medium | badges and tab labels |

Use sentence case and normal tracking. The compact drawer subtitles and bottom tab labels below are the only smaller type exceptions. Keep paragraphs at body size with comfortable leading. Wrap long names and error messages. Use truncation only when the full text is available in the detail view.

## Space, shape, size

- Spacing steps of 4: `space-1` 4px up to `space-6` 32px. The phone side gutter is always `space-4` (16px).
- Corners: `radius-sm` 6px (badges), `radius-md` 12px (buttons, inputs, lists, cards), `radius-lg` 16px (sheets, bars). Pills only for segmented controls.
- Use 32px for compact buttons and inline actions, 36px for standard buttons and fields, and 40px for prominent actions. Preserve the 56px header and tab bar plus safe areas. Use extra invisible hit space only when it cannot overlap neighboring actions. Reserve larger visible controls for a demonstrated need.

## Controls: one look in every app

**December 14, 2026.** Ben: "button layouts and drop down menus and things should look the same throughout the app. Icons and things should look the same when you're going in between apps." The shared kit in `client/src/components/ui` is the one place these looks live; the classes several components share are in `components/ui/kit-styles.ts`, and `client/src/styles/kit-base.css` gives native fields and every icon the same look without touching pages. The /design page shows them all under "Menus, fields and dialogs". What pages still do on their own is listed in `consistency-audit.md`.

| Control | The look |
|---|---|
| Edit and rename | Use the shared `EditIcon` with a filled pencil and an open rounded square. The artwork is **12px** in every control and follows the text colour. Keep the full tap target. |
| Other icons | lucide, **16px** in buttons, menu rows, fields and list rows; 18–20px only for toolbar icons and a row's lead icon. One stroke everywhere: **1.75** (set in kit-base.css; an icon given its own `strokeWidth` keeps it). Icons take the text colour. |
| Buttons | Flat fills, no raised rim, lens, gradient or inner glow. 14px semibold, 12px corners; `sm` 32px (13px), default 36px, `lg` 40px, `icon` 36px square. Standard icons inside are 16px. |
| Menus, select lists, popovers | One floating surface: 14px corners, a hairline edge, one soft shadow, 4px inside. Rows 14px text, 10px corners, standard 16px icon then the label, soft blue highlight; ticks on the left in menus, on the right in select lists. Group labels 12px grey; separators are hairlines. Shortcuts 12px grey on the right. |
| Fields | `Input`, `Textarea` and the `Select` trigger are one field: 36px, 12px corners, the 3:1 `control-border` edge, see-through ground, 16px text on phones (no zoom) and 14px on desktop, a blue edge with a soft 3px halo on focus. Native `<select>`s get the same chevron and corners. |
| Choices | Checkbox 16px with 5px corners, grey edge until ticked, then blue. Switch: a solid track with a contrasting thumb. Radios: grey ring, blue when chosen. Native ones are tinted blue. |
| Dialogs, alerts, sheets, drawers | One pane: the surface colour, 16px corners, a hairline, 20px padding. Title **17px semibold**, left aligned; one 14px grey line under it. Close is a small round grey button (×) at the top right. |
| Dialog buttons | Always through `DialogFooter` / `AlertDialogFooter` / `SheetFooter` / `DrawerFooter`, written Cancel first, then the action. **Phones:** stacked, full width, 40px, the confirming button last (nearest the thumb), as in the bottom sheet. **Desktop:** one row at the right, the confirming button on the right. |
| Badges | `Badge`: 12px medium on a soft ground, 6px corners (default soft blue, secondary grey, destructive soft red, outline a hairline). Status uses `StatusBadge` and its five tones. |
| Cards and tables | `Card`: white, hairline, the one card shadow, no lift on hover, 20px inside, 16px titles. Tables: 13px grey column titles, hairline rows. |
| Tooltips and toasts | Tooltip: a small dark label (12px). Toast: the pane look, 14px title, 13px text. |

Screens (phone, 393×852 at 2x), before and after: `screens/kit-menu-theme-*.png` (header menu), `kit-select-customers-*.png` (a select list), `kit-dialog-customers-*.png` (a long form dialog), `kit-sheet-design-*.png` and `kit-confirm-design-*.png` (bottom sheets), `kit-buttons-design-*.png` and `kit-badges-design-*.png`. After only: `kit-controls-design-after.png` (the whole set on /design), `kit-menu-design-after.png`, `kit-select-design-after.png`, `kit-dialog-design-after.png`, `kit-alert-design-after.png` and `kit-menu-timeclock-after.png` (Time Clock's menu: the page's own icon spacing is evened out by the kit).

Proposals uses the same controls: its own kit (`pages/proposals/components/ui`) renders these components, and its fields, cards and button-links take the same look from `pages/proposals/styles/kit.css`. The client-facing proposal document keeps its own look. Screens: `screens/final-proposals-*-{before,after}.png` (list, quote editor, locked editor, catalog, menu, dialog, and the proposal document, unchanged).

## Navigation on phones

**C3 pilot only** — Staging (task list), Opportunities and Invoices use `shell/PilotHeader`. Keep the page title and the single Back chevron at the left. On wide screens put section links beside the app name in the top row. Group search, filter, optional action and overflow against the right edge of the title row without reserving unused slots. At narrower widths use the title as the section picker. Below 768px float search and the optional action above the safe area or keyboard. Hide the old tab bar and local navigation on these lists. Keep details and all other apps unchanged until the pilot is reviewed.


One floating glass bar at the bottom of the screen, the same in every app; what is in it changes with where you are (D-50, `client/src/shell/PhoneNav.tsx`, `shell/app-bar.tsx`). The left drawer opens from any module. The bookmarked Apps page remains available at /more.

- **On OS pages** (Today, Inbox, Apps, notifications, account) the bar holds the OS tabs: Today, Projects, Track and Clock. Track opens Package Track. People without Package Track access can see Inbox there if they have permission.
- **Apps** (`/more`): every app the person can open, grouped as the sidebar groups them, each with its icon, name and one line on what it is for, the open inbox count, then Notifications, Account, Design system and Sign out. Ben: "it's nice, it's fresh, it explains every single app."
- **Back navigation** uses a small blue chevron beside the page title, below the sidebar trigger. Custom toolbars keep it in the existing header height. Hide it at each app home. On inner pages, a deliberate right swipe from the left edge follows the same in-app history as the chevron. Direct links return to their parent screen. Keep invoice previews inside the app and preserve the original PDF download.
- **The side panel** shows the same list (one component, `shell/AppDirectory.tsx`), as a quick switcher from anywhere. On an app landing page swipe in from the **left** edge (a finger that starts within 24px of the left edge and moves right; the panel follows it, and opens past a third of its width or with a flick), or tap the header's menu button, top left on the same side. It covers the whole screen height, above the bar, with the safe areas padded; Today is at the top, the list scrolls, and the footer stays pinned. Left-align the logo with the list, 14px farther down on phones with a top inset. Keep icons bare, rows flat, app names 13px medium and compact subtitles 9px. Category headings toggle independently and remember each user’s choices locally. Show initials and name, a CRM search icon for authorized users, Settings and Sign out. The copyright goes 9px into existing bottom space only when it fits. Search opens a dialog that stays clear of the keyboard. Desktop keeps its global search. A swipe to the left, a tap on the dimmed page, Escape or opening a page closes it. No slide with reduced motion. Only a mostly sideways move from the edge strip counts, so sideways scrollers keep working (`shell/AppsPanel.tsx`). It was on the right until Ben asked for it on the left (D-51); the Home Screen app has no system back swipe on that edge, and Inventory's own swipe back stands aside on phones. In a Safari tab Safari's back swipe may take the edge first; the menu button always works.
- **Inside an app** the same sections stay in place as you navigate. A page opened through **More** keeps More selected. The side panel switches apps. Projects pins Projects, Reports and Manuals when those features are available. Proposals pins Overview, Opps and Projects. Inventory pins Inventory, Search and Low stock. Customers pins Customers, Pipeline and Follow-ups. Each ends with More. Other apps fit up to six places including More, adjusting to the screen and font.
- **Overlays cover the bar:** dialogs, sheets, drawers, the photo viewer and markup editor, and the side panel are marked `data-covers-bar`; while one is open the bar, an app's accessory and the + button step aside (`index.css`), and full-screen ones keep their whole height.
- Every app draws its sections with the one shared `ModuleTabs` (`components/page-chrome.tsx`); on a phone it hands them to the bar, so apps need no code of their own. A second row of tabs on a page (Admin → Data move's kinds) and an OS page's own tabs (Inbox's Waiting | Answered) stay in the page.
- **Top header:** the same 56px header everywhere: menu (the side panel on phones), the app's name (phones, inside an app), light/dark and notifications. A page's own actions that sat at the end of its tab row (Proposals' search and New, Auto SMS's send state) stay at the top of the page. Back chevrons stay on detail pages.
- **Accessories:** a module's own floating bar (ProTrack's Active/Archived/camera pill, Inventory's add/search/select bar, Projects' search and pencil on a job) is the bar's accessory, as in iOS 26: it sits 8px above the bar (`--shell-accessory-bottom`), marked `data-floating-bar`; the + button goes above both, and the page's end scrolls clear of both.
- **One place on every page** (Ben, Dec 14: "make it stay in the exact same vertical space"): the bar is one fixed strip drawn straight into `<body>` (no page's transform, filter or scroller can become its containing block), exactly `--shell-bottom-bar` tall (the 56px pill and the gap under it) on the bottom edge, in its own layer (`.shell-bar` in `index.css`). The OS tabs and every app's sections sit in the same pill: 56px tall, 48px items, 20px icons, 11px labels (500 under an icon, 600 alone), one line each. Before, each app drew its own pill into the bar and the bar was a flex child of the shell; on Ben's iPhone it sat at different heights from app to app. `design-system.spec.ts` checks the bar's and the pill's top, height and bottom on sixteen OS and app pages at 393×852 (±0.5px).
- **Motion.** The highlight follows the selected section, with a 360 ms CSS slide when the glass lens is unavailable. Switching apps crossfades the sections over 220 ms while the bar stays anchored. A new tap interrupts the previous transition. Reduced motion keeps selection changes immediate. See `shell/PhoneNav.tsx`.
- Bar sizes: 56px pill floating 8px above the bottom edge (above the iPhone home bar), 20px icons over 11px labels. Content, the + button and accessories clear it through `--shell-bottom-bar`, `--shell-bottom-safe` and `--shell-bottom-inset`.
- Screens: `screens/nav4-today.png`, `nav4-projects.png`, `nav4-purchasing.png` (the bar in one place, its width fitting each), `screens/nav3-*.png` (Projects' and Purchasing's bars at full width, the side panel pulled in from the left and open), `screens/nav2-photo-viewer-*.png` (the photo viewer over the bar); `screens/nav2-projects-*.png` and `nav2-panel-*.png` show the earlier grid button and right-hand panel.
- **Desktop** keeps the left sidebar and a compact underline row of section tabs (13px labels, 14px icons) at the top of each app, with the app's rarely used pages in its menu at the end of the row.

## Shared motion

Use the shared tabs, menus, dialogs and sheets for new screens. They inherit the OS motion settings automatically. At startup, `installMotionTokens` in `client/src/components/ds/motion.ts` publishes the `iosMotion` timings and curves on the document root so overlays rendered in portals inherit them too.

| Interaction | Enter | Exit |
| --- | ---: | ---: |
| Side panel or sheet | 420 ms | 320 ms |
| Centered dialog | 360 ms | 240 ms |
| Menu or popover | 180 ms | 120 ms |
| New results | 220 ms | Immediate |

For a custom surface, use `motionStyle` to choose the matching timings. Keep the backdrop and content on the same mount and dismissal lifecycle. Let gestures follow the finger and make tapping, typing and scrolling work immediately. Avoid timeouts that delay actions. Use `pt-results-enter` once when results appear and avoid replaying it for every keystroke. Keep transforms off ancestors of fixed controls. Check rapid reversals and test with Reduce Motion enabled.

## Glass

Use Liquid Glass only for navigation and search bars. The shared policy is in `client/src/components/ui/glass.tsx`. A qualifying host is the bottom navigation pill, a tab list that navigates between views, or the bar around a search input. Keep the selection and search text legible without WebGL. Honor reduced transparency, reduced motion and the device capability check.

| Surface | Treatment |
|---|---|
| Navigation and search | Glass is optional. Keep a solid fallback and clear selection or keyboard focus. Icons that perform actions next to a search field remain flat. |
| Buttons, button links and floating add actions | Solid primary, tinted secondary or plain ghost. Use the same label and icon positions in normal, hover, pressed, busy, disabled and focus states. |
| Filter segments, switches and checkboxes | Flat selection, visible state and accessible names. Keep filter changes distinct from section navigation. |
| Menus, dropdowns, search results, popovers, sheets, dialogs and toasts | Opaque themed surface, hairline edge, restrained shadow where elevated. The backdrop can dim the underlying page. |
| Cards, tables, lists, forms and documents | Solid. No per-row canvases. Do not use glass to signal priority. |

## Building new pages

- Begin with the shell and `ModuleTabs`, then `PageHeader`, then content. Use the existing route permissions and heading order. Keep the main task visible at phone width and avoid competing primary actions.
- Import controls from `client/src/components/ui` and patterns from `components/ds`. Use `kit-styles.ts` for field, menu and dialog classes, `styles/kit-base.css` for native controls, and `index.css` for tokens. Proposal adapters should consume these primitives and theme variables. Update /design, these notes and a test together when a shared rule changes.
- Keep local CSS for layout and real domain needs such as floor plans, rack editors, proposal documents and print surfaces. Do not copy a button kit, add page-specific body fonts, or override shared colors for a standard form. Preserve specialist canvas interactions and document branding.
- Group filters by purpose. Wrap the toolbar before labels collide. Use min-width zero in flexible columns. Present stacked, labeled facts on phones and aligned columns on desktop. Keep amounts and states next to the record they describe. Confine necessary horizontal scrolling to a named region.
- Every field needs a persistent label. Preserve input on recoverable failures. Cover loading, empty, error, permission-limited, long-content and success states. Keep destructive confirmation distinct from routine navigation. Never rely on color alone.

## Daily and on-demand UI review

Run daily in the dedicated Codex conversation or whenever Ben asks for a UI review. A named screen takes priority. Use the last successfully reviewed production SHA from the thread as the cursor. Retain unresolved routes on the next pass. If the cursor is absent, inspect the last 24 hours and any backlog. Never discard changes because a scheduled run was missed.

1. Fetch main and the demo branch. Run `node scripts/ui-review.mjs <reviewed-production-sha> origin/main` in the repository. Inspect added and modified routes, page imports, lazy modules, shared controls, styles and navigation. Follow shared changes to representative consumers. Include permission-specific, detail and nested routes. Record uncovered pages and reasons. On demand, check requested screens even if the diff is empty.
2. Use a clean snapshot, local fixture accounts and disposable databases. Review live MCP discovery and applicable permissions. Never use real client actions as probes. Capture the unchanged version before editing. Record route, role, state, viewport, theme and fixture. Use synthetic data in screenshots.
3. Check 320 and 393px phones, 820px tablet and 1440px desktop. Include WebKit touch and Chromium desktop, light and dark, reduced motion, long names and large amounts. Try opening, searching, filtering, clearing, tabbing, Escape, back, opening a detail and returning. Check the last row, keyboard, safe areas and sticky controls. Test dialogs and menus near screen edges. Use the same data for comparisons.
4. Compare the number of visible records, the position of the first result and any extra scrolling before and after. Keep filters on one line when the labels fit. Avoid blanket minimum heights and unnecessary stacking. Measure document width against the viewport (allow 1px rounding), inspect clipped text and overlapping controls, verify tap sizes, 16px phone inputs, readable contrast, focus order, accessible names and zoom. Check console errors and failed requests. Inspect screenshots as well as measurements. Repeat failed checks against the baseline to isolate regressions.
5. Fix common problems in the kit and document exceptions. Run `npm run check`, relevant Vitest access and behavior tests, and Playwright on desktop and phone including `tests/e2e/ui-policy.spec.ts`. Run Playwright only against an isolated E2E database. Follow AGENTS.md for scoped release and verification. Do not change billing, permissions, contracts, proposal calculations or outbound delivery during a visual cleanup.
6. Return matched before and after screenshots, a short finding and outcome for each changed area, tested widths and roles, outstanding issues and checks that could not run. Record the verified production SHA and any still-pending routes in this conversation. Distinguish emulator results from physical-device verification.

## Patterns, with references

These were taken from real, well-designed apps on Mobbin:

- **Job screen.** Modelled on Jobber's job detail: stage, title, customer, address with Directions, one full-width primary action with a square "…" beside it, then sections separated by grey bands. References: [Jobber job detail](https://mobbin.com/screens/1717a0a9-386f-4bfc-a4f6-3d9550db0778?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp), [Jobber task with Complete](https://mobbin.com/screens/96d24bf8-5eaa-44cb-b687-f7c353419b42?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp), [Jobber sections](https://mobbin.com/screens/9b0b8867-bb54-490a-a96c-bbaa1bbdb70a?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp).
- **Package list and detail.** Plain rows with the item name, carrier and number on one meta line, and one status; the detail shows a step timeline. References: [Wonder order tracking](https://mobbin.com/screens/0e81305d-1efc-4553-9609-d5b6a8d1ac96?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp), [CVS shipment steps](https://mobbin.com/screens/6ade5a53-e2a8-423e-b5d9-c135e5bf010c?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp), [Ro shipped order](https://mobbin.com/screens/dedeb3ac-4cf4-41a3-a896-c085d139d1f7?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp), [PayPal package tracking empty state](https://mobbin.com/screens/eeaf1fc8-b4d9-4b8d-9d3b-0f225808eb47?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp).
- **Details and choices.** Labelled facts with icons, and a bottom sheet for actions. Reference: [Airtasker task details](https://mobbin.com/screens/60e2128d-31c6-4a01-9579-63d397dea33a?utm_source=claude&utm_medium=ai-assistant&utm_source_platform=mcp).

## Logo

The ProTech logo files are under Logos: the regular version on light grounds, the light-on-dark version in dark mode. They are used as given, never redrawn or recoloured. The logo shows in the sidebar and on sign-in, client-facing pages (portal, pay, proposals) and PDFs. It does not repeat inside every module header.

## Writing

- Sentence case everywhere: titles, buttons, tabs, badges.
- Names before codes ("Sonos Amp (2)", with PO-3101 in the meta line).
- Times relative when recent ("Today 8:12", "2 min ago"), dates short otherwise ("Dec 10").
- Errors say what happened and what to do: "That P.O. number doesn't look right. P.O. numbers are PO- and four digits."
- Empty lists say how things arrive here and offer the one action.

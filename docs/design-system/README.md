# ProTech OS design system

ProTech OS is the one app ProTech Audio & Video runs on: jobs, packages, inventory, time, proposals and money, used mostly on an iPhone in a truck or on a job site, and on a laptop in the office. This system is what makes every screen look and work the same. It replaces the five separate button-and-dialog kits that came over with the old apps, which is why screens look different from module to module today.

**Approved by Ben on December 14, 2026** (system font, Apple-style buttons). Every shared control now has one look in every app (see "Controls" below). It is becoming the one component kit in the app (`client/src/components/ui`): Inventory, Time Clock, Jobs and ProTrack now use it instead of their own copies, and Proposals' buttons match it (before and after: `screens/kit-before-*.png`, `screens/kit-after-*.png`). Screens are redone on it one by one: technicians' screens first (Today, Job, Packages, Inventory, Clock), then sales and money. Each screen is shown before and after.

## Principles

1. **Phone first, thumb first.** Every screen is designed at iPhone width first. The main action sits where a thumb reaches; everything a finger presses is at least 44px tall (`tap`), because people tap with gloves on site.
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

Never all caps, never letter-spaced labels, never text under 12px.

## Space, shape, size

- Spacing steps of 4: `space-1` 4px up to `space-6` 32px. The phone side gutter is always `space-4` (16px).
- Corners: `radius-sm` 6px (badges), `radius-md` 12px (buttons, inputs, lists, cards), `radius-lg` 16px (sheets, bars). Pills only for segmented controls.
- Sizes: `tap` 44px for anything pressed, `tap-inline` 32px for icon buttons inside rows, `bar` 56px for the header and tab bar (plus the iPhone safe areas).

## Controls: one look in every app

**December 14, 2026.** Ben: "button layouts and drop down menus and things should look the same throughout the app. Icons and things should look the same when you're going in between apps." The shared kit in `client/src/components/ui` is the one place these looks live; the classes several components share are in `components/ui/kit-styles.ts`, and `client/src/styles/kit-base.css` gives native fields and every icon the same look without touching pages. The /design page shows them all under "Menus, fields and dialogs". What pages still do on their own is listed in `consistency-audit.md`.

| Control | The look |
|---|---|
| Edit and rename | Use the shared `EditIcon` with a filled pencil and an open rounded square. The artwork is **12px** in every control and follows the text colour. Keep the full tap target. |
| Other icons | lucide, **16px** in buttons, menu rows, fields and list rows; 18–20px only for toolbar icons and a row's lead icon. One stroke everywhere: **1.75** (set in kit-base.css; an icon given its own `strokeWidth` keeps it). Icons take the text colour. |
| Buttons | Unchanged from D-47: 14px semibold, 12px corners; `sm` 32px (13px), default 36px, `lg` 40px, `icon` 36px square. Standard icons inside are 16px. |
| Menus, select lists, popovers | One floating surface: 14px corners, a hairline edge, one soft shadow (frosted glass where the device draws it), 4px inside. Rows 14px text, 10px corners, standard 16px icon then the label, soft blue highlight; ticks on the left in menus, on the right in select lists. Group labels 12px grey; separators are hairlines. Shortcuts 12px grey on the right. |
| Fields | `Input`, `Textarea` and the `Select` trigger are one field: 36px, 12px corners, the 3:1 `control-border` edge, see-through ground, 16px text on phones (no zoom) and 14px on desktop, a blue edge with a soft 3px halo on focus. Native `<select>`s get the same chevron and corners. |
| Choices | Checkbox 16px with 5px corners, grey edge until ticked, then blue. Switch: the iOS switch (glass knob where drawn). Radios: grey ring, blue when chosen. Native ones are tinted blue. |
| Dialogs, alerts, sheets, drawers | One pane: the surface colour, 16px corners, a hairline, 20px padding. Title **17px semibold**, left aligned; one 14px grey line under it. Close is a small round grey button (×) at the top right. |
| Dialog buttons | Always through `DialogFooter` / `AlertDialogFooter` / `SheetFooter` / `DrawerFooter`, written Cancel first, then the action. **Phones:** stacked, full width, 40px, the confirming button last (nearest the thumb), as in the bottom sheet. **Desktop:** one row at the right, the confirming button on the right. |
| Badges | `Badge`: 12px medium on a soft ground, 6px corners (default soft blue, secondary grey, destructive soft red, outline a hairline). Status uses `StatusBadge` and its five tones. |
| Cards and tables | `Card`: white, hairline, the one card shadow, no lift on hover, 20px inside, 16px titles. Tables: 13px grey column titles, hairline rows. |
| Tooltips and toasts | Tooltip: a small dark label (12px). Toast: the pane look, 14px title, 13px text. |

Screens (phone, 393×852 at 2x), before and after: `screens/kit-menu-theme-*.png` (header menu), `kit-select-customers-*.png` (a select list), `kit-dialog-customers-*.png` (a long form dialog), `kit-sheet-design-*.png` and `kit-confirm-design-*.png` (bottom sheets), `kit-buttons-design-*.png` and `kit-badges-design-*.png`. After only: `kit-controls-design-after.png` (the whole set on /design), `kit-menu-design-after.png`, `kit-select-design-after.png`, `kit-dialog-design-after.png`, `kit-alert-design-after.png` and `kit-menu-timeclock-after.png` (Time Clock's menu: the page's own icon spacing is evened out by the kit).

Proposals uses the same controls: its own kit (`pages/proposals/components/ui`) renders these components, and its fields, cards and button-links take the same look from `pages/proposals/styles/kit.css`. The client-facing proposal document keeps its own look. Screens: `screens/final-proposals-*-{before,after}.png` (list, quote editor, locked editor, catalog, menu, dialog, and the proposal document, unchanged).

## Navigation on phones

One floating glass bar at the bottom of the screen, the same in every app; what is in it changes with where you are (D-50, `client/src/shell/PhoneNav.tsx`, `shell/app-bar.tsx`). Every app is one tap away in two places that show the same list (D-51): the Apps tab on OS pages, and the side panel from anywhere, which is also the way from inside an app to the others.

- **On OS pages** (Today, Inbox, Apps, notifications, account) the bar holds the OS tabs: Today, Projects, Track and Clock. Track opens Package Track. People without Package Track access can see Inbox there if they have permission.
- **Apps** (`/more`, the grid icon): every app the person can open, grouped as the sidebar groups them, each with its icon, name and one line on what it is for, the open inbox count, then Notifications, Account, Design system and Sign out. Ben: "it's nice, it's fresh, it explains every single app."
- **The side panel** shows the same list (one component, `shell/AppDirectory.tsx`), as a quick switcher from anywhere: swipe in from the **left** edge (a finger that starts within 24px of the left edge and moves right; the panel follows it, and opens past a third of its width or with a flick), or tap the header's menu button, top left on the same side. It covers the whole screen height, above the bar, with the safe areas padded; Today is at the top, the list scrolls, and the account row (name, role, Sign out) sits at the bottom within thumb reach. A swipe to the left, a tap on the dimmed page, Escape or opening a page closes it. No slide with reduced motion. Only a mostly sideways move from the edge strip counts, so sideways scrollers keep working (`shell/AppsPanel.tsx`). It was on the right until Ben asked for it on the left (D-51); the Home Screen app has no system back swipe on that edge, and Inventory's own swipe back stands aside on phones. In a Safari tab Safari's back swipe may take the edge first; the menu button always works.
- **Inside an app** the same sections stay in place as you navigate. A page opened through **More** keeps More selected. The side panel switches apps. Projects pins Projects, Reports and Manuals when those features are available. Proposals pins Overview, Opps and Projects. Inventory pins Inventory, Search and Low stock. Customers pins Customers, Pipeline and Follow-ups. Each ends with More. Other apps fit up to six places including More, adjusting to the screen and font.
- **Overlays cover the bar:** dialogs, sheets, drawers, the photo viewer and markup editor, and the side panel are marked `data-covers-bar`; while one is open the bar, an app's accessory and the + button step aside (`index.css`), and full-screen ones keep their whole height.
- Every app draws its sections with the one shared `ModuleTabs` (`components/page-chrome.tsx`); on a phone it hands them to the bar, so apps need no code of their own. A second row of tabs on a page (Admin → Data move's kinds) and an OS page's own tabs (Inbox's Waiting | Answered) stay in the page.
- **Top header:** the same 56px header everywhere: menu (the side panel on phones), the app's name (phones, inside an app), search, light/dark and notifications. A page's own actions that sat at the end of its tab row (Proposals' search and New, Auto SMS's send state) stay at the top of the page. Back chevrons stay on detail pages.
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

**Approved by Ben on December 14, 2026 (D-46).** The controls and the navigation that float over the content are made of Liquid Glass, as in iOS 26, drawn by [Liquid Glass UI](https://github.com/bilalgursen/liquid-glass) (MIT, vendored unchanged in `client/src/components/liquid-glass/` at commit `ce60ac1`). The content itself stays solid. This is Apple's own rule: glass is a layer for controls, and text that people read for a long time, often outdoors in the sun, reads best on a plain surface. It also keeps long lists fast, because a row never carries a glass layer.

| Glass | Solid |
|---|---|
| Buttons: primary, secondary, neutral (outline) and destructive, default and large sizes | Ghost and link buttons, small and icon buttons |
| Tabs and the Segmented control: the selection travels as a lens | List rows (`ListGroup`/`ListRow`) and everything inside them |
| Switches and checkboxes | Table rows and everything inside them |
| Menus, popovers and select lists | Cards that hold data, job and customer pages, section bands |
| Dialogs, alerts and bottom sheets whose content fits | Dialogs and sheets whose content scrolls (long forms) |
| Toasts | Inputs and text areas, also on a glass surface |
| The phone tab bar (a floating pill), the + button, the header search field | Page backgrounds, the desktop sidebar, the client-facing proposal document |

How it is decided, in one place (`client/src/components/ui/glass.tsx`):

- **Which buttons.** Each glass button is tinted glass in its own design-system fill (brand blue, soft brand, soft grey, soft red), so its text keeps the colour pairs above. Buttons of size `sm` and `icon`, ghost and link buttons, and any button inside a table row, a `ListRow` or an element marked `data-glass-off` (or wrapped in `<NoGlass>`) stay plain. `glass={false}` opts one button out. Nothing changes at the call sites.
- **Surfaces.** Menus, popovers, dialogs, sheets and toasts are frosted glass tinted in the `surface` colour: 86% over a light page and 85% over a dark one, with a 10px frost. That is heavier than the kit's own 60%, on purpose: text on it, `ink-muted` included, keeps 4.5:1 over anything that may lie behind, a brand-blue button or a photo. A dialog or sheet whose content no longer fits (a long form) turns solid and scrolls as before.
- **Tab bar.** A pill of clear glass, tinted 72% in the `surface` colour with an 8px frost. Its labels are `ink` (not `ink-muted`), and the current tab is `brand-ink` on a `brand-soft` capsule that the lens settles into, so every label keeps 4.5:1 over whatever scrolls behind the bar.
- **Under a dialog.** While a dialog or sheet is open, the glass under it stops drawing and keeps its CSS look: it is dimmed and inert, and it saves the phone the work.
- **Taps.** Every glass canvas is `pointer-events: none` and hidden from screen readers; a glass button is at least 44px tall on touch screens; the strip around the tab bar's pill lets taps through to the page.
- **Fallbacks.** Before the first frame, without WebGL2, on a device that only has a software renderer (no GPU: the first glass frame would stall the page for seconds), and with "reduce transparency" on, every control keeps its plain CSS look (the look described in the rest of this page). With "reduce motion" the glass holds still. Nothing else is needed at a call site.
- **Speed.** Measured at phone size (393×852) with the CPU slowed four times, scrolling ProTrack (60 packages) and Inventory search results (60 items) by touch: 60 fps on ProTrack and 59.5–59.8 fps on Inventory with glass on, against 60 and 59.7 before glass, with the same single long task (about 100 ms) on Inventory. On a phone the first glass frame of a page load costs a one-off moment while the GPU prepares the glass.

Screens: `screens/glass-*.png` (phone, light and dark: Today, Packages, /design, an open menu and a sheet).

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

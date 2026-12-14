# ProTech OS design system

ProTech OS is the one app ProTech Audio & Video runs on: jobs, packages, inventory, time, proposals and money, used mostly on an iPhone in a truck or on a job site, and on a laptop in the office. This system is what makes every screen look and work the same. It replaces the five separate button-and-dialog kits that came over with the old apps, which is why screens look different from module to module today.

**Approved by Ben on December 14, 2026** (system font, Apple-style buttons). It is becoming the one component kit in the app (`client/src/components/ui`): Inventory, Time Clock, Jobs and ProTrack now use it instead of their own copies, and Proposals' buttons match it (before and after: `screens/kit-before-*.png`, `screens/kit-after-*.png`). Screens are redone on it one by one: technicians' screens first (Today, Job, Packages, Inventory, Clock), then sales and money. Each screen is shown before and after.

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

## Navigation on phones

- A **bottom tab bar** with five places (Today, Jobs, Packages, Clock, More) replaces the slide-out menu as the main way around. The tabs can differ by role.
- A **floating + button** does the page's "new" action.
- Each module's own floating bars (ProTrack's pill, Inventory's floating nav) are retired.
- On desktop the left sidebar stays.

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

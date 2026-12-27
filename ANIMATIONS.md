# ProTech OS motion plan

Read this with [DESIGN.md](DESIGN.md) and the [component guide](docs/design-system/README.md#shared-motion). It applies to the employee apps, shared controls, account and administration screens, customer portals and custom tools. Preserve compact layouts, clear labels, existing interaction semantics and brand colors.

**Status · December 27, 2026.** The shared search and drawer correction in phase 1 is implemented. Phases 2–6 are a proposed rollout. Treat the numbers in those phases as preview targets. Change a runtime token only after exercising every role that consumes it. The current values live in [motion.ts](client/src/components/ds/motion.ts).

## What the audit found

| Surface | Current implementation | Consequence |
| --- | --- | --- |
| Sidebar and floating actions | AppsPanel computes the visible fraction from the gesture and settles with a velocity-aware curve. BarMotion updates accessory bars. The two directory headers previously bypassed that path and pilot.css hid search on any covering overlay. | The drawer could be 42% open while the search row was already fully invisible. The old test measured the shade and header alone. Both headers now share SearchDock and respond to the drawer progress. |
| Creation actions | Pages supplied an arbitrary action, its own icon and sometimes a second mobile label. | SearchAddButton owns the plus, spoken name, title and square shape for migrated pages. Searchless actions retain a visible name. |
| Press and focus | [motion.css](client/src/components/ds/motion.css) scales direct Lucide children to .89 over 70 ms and releases over 260 ms. Plain text has no such child. [clear-control.css](client/src/components/ui/clear-control.css) changes focus outlines, while other properties transition. | A text button, an icon and a field can respond differently even within one form. Preserve a clear focus indicator from the first frame. |
| Choices | [SlidingHighlight](client/src/components/ui/sliding-highlight.tsx) animates a measured selection using the 360 ms dialog entrance. The shared switch also borrows dialog timing. | Frequent changes inherit the speed of an uncommon, larger movement. Give them their own timing. |
| Pages | [AppShell](client/src/shell/AppShell.tsx) compares app sections and reveals content from .84 to 1 after the opening placeholder clears. | A transition between two records in one app usually has no feedback. Query and form changes must stay still. |
| Overlays | Portals inherit root timing variables. Radix uses a short retention animation so a closing element can finish its transition before unmounting. | A locally unmounted component cannot play an exit. Preserve the trigger, focus target and overlay lifecycle. |
| Liquid Glass | [Vendored source](client/src/components/liquid-glass/README.md) is pinned to 38ed8b9. [SearchSurface](client/src/components/ui/design-surface.tsx) uses the material with swell and pull disabled. The [upstream demos](https://liquidglass.onemorethink.dev/docs) apply behaviors per component. | Borrow quick response, continuity and a soft landing. Keep glass on navigation and search. Keep flat controls, clear typography and solid fallbacks. Do not mount a renderer per button or row. |

## Motion principles

1. The first frame should acknowledge the user. Start work, focus fields and navigate immediately. Never wait for an entrance or timeout before starting a request.
2. Animate the smallest object that explains the change. A choice moves its highlight. A drawer moves the panel. A new record reveals content inside the existing shell. Only one layer owns a transition.
3. Favor a fast start and a short, quiet finish. No spring overshoot on text. No card lifts, repeated bouncing, per-row stagger, typewriter text, parallax or looping decoration.
4. Maintain the same dimensions, line count, scroll anchor and hit box before, during and after. Keep labels crisp. Move a glyph or paint layer when moving a whole control would shift the target.
5. Direct manipulation follows the finger exactly. A second action interrupts the first at its current position. On cancellation, restore the prior state, focus, scroll and selection.
6. Motion can reinforce meaning. The resting label, checked state, progress, error or confirmation must stand on its own.

## Timing and ownership

All numbers are milliseconds. Enter means first visible response through rest. Exit includes the full disappearance. The two timings run in parallel with associated surfaces. They never accumulate across nested controls. The existing panel 420/320, centered dialog 360/240, menu 180/120 and results 220/0 remain active until their preview passes.

| Proposed role | Enter / release or exit | Visual rule |
| --- | --- | --- |
| press | 65 / 120 | Ease out on contact. Soft return. Icon .94 scale, or a single muted surface change on text. |
| hover | 90 / 80 | Fine pointer only. Change a tint. No lift. |
| focus | 110 / 90 | Show the outline immediately, then transition the surrounding fill or border. |
| selection | 165 / interrupted | Travel to the measured active bounds. Decelerate without overshoot. |
| check | 120 / 90 | Crossfade the mark or color inside a fixed box. |
| disclosure | 160 / 130 | Rotate the chevron and reveal a short region together. |
| menu | 145 / 100 | Origin at trigger, .98 to 1 and opacity. Existing WebKit exception below. |
| centered | 200 / 145 | .975 to 1 and opacity, with a synchronized backdrop. |
| panel | 245 / 195 | Move from the physical edge. Slide and shade settle together. Preview the drawer separately from large sheets before changing their shared token. |
| route | 150 / 115 | Reveal the incoming content. A small 4px directional offset is optional for a nested detail only. No outgoing delay. |
| results | 120 / 0 | One group reveal on replacement. Do not fade an existing list on every search update. |
| feedback | 150 / 110 | Status, banner and toast updates. Display duration is a separate accessibility decision. |

**Implementation.** Extend iosMotion and installMotionTokens in one change. Generate the token key list from the preset object so adding a role cannot omit portal variables. Reuse the existing soft spring for translation and highlight travel, its cubic fallback where linear() is unavailable, and the current exit curve for dismissal. Use ordinary ease-out for color and opacity. Give independently timed controls named roles before shortening the panel and dialog presets. Use CSS transitions for reversible states, measured Web Animations for moving highlights and route reveals, and the existing drag controller for gestures. No additional motion framework is required.

## Phase 1 · Search and sidebar

- Both PageTools and PilotHeader route through [SearchDock](client/src/components/ds/search-dock.tsx). Next to search, use SearchAddButton with a specific label like “New rack”. No visible creation text. Preserve link routing, disabled and permission states and trigger refs. The gallery demonstrates the same button. A camera, scanner, file upload, calendar, refresh or save is a distinct command. Do not turn it into an ambiguous plus.
- [BarMotion](client/src/shell/BarMotion.tsx) drives the phone dock, floating accessories, phone toolbars and floating add outlet together. For drawer progress p, opacity = 1 − p. Keep that relationship when pulling back. Use the same duration and curve for a tap or release. Recheck targets on settle when a page changed underneath. Keep per-move writes local.
- The shade takes over hit testing on the first covered frame. Fully covered controls disappear from interaction. Restore focus to the opener on close. Preserve modal focus restoration, clear the keyboard offset on blur and keep the CRM search background opaque.
- At 768px and up the directory toolbar is inline. Leave it in the header when the sidebar resizes. Keep search focused through resizing. No second mobile action.
- Test rack search and job picker, Opportunities, Package Track camera and selection, Photos, CRM, clients and proposals. Check a near-edge pull, half-open reversal, cancelled swipe, tap open, Escape, backdrop close, destination change, rapid re-open and reduced motion. Assert opacity on the actual dock and shade, pointer exclusion during coverage and restored interaction afterward.
- Timeclock remains owned by its separate workstream. Once released there, migrate its user and project admin create controls, retaining permissions and dialog focus. Avoid editing those pages concurrently.

## Phases 2–6 · Proposed interaction catalogue

| Phase and control | Exact response | Guardrail and first preview |
| --- | --- | --- |
| 2 · Primary, secondary, text and destructive buttons | One press response. Change fill on labeled buttons. Scale the glyph on icon-only buttons. Cancel on drag out, blur or pointer cancellation. | Use Button, action-surface and kit styles. Keep white text flat and target geometry fixed. Preview Rack Builder, Save and an Inbox answer. |
| 2 · Row links and contextual actions | Highlight just the pressed row. Aim for immediate touch feedback and 90 ms release. | Scrolling must cancel the response. Keep revealed actions available without hover. Test directory links and a destructive overflow item. |
| 2 · Text boxes, notes, reply and search | Show caret immediately. Settle fill and border in 110 ms. Fade a clear icon into an already reserved slot. | No size or baseline animation. Preserve WebKit editing size, zoom, IME and input value. Preview Inbox reply, customer edit and rack search. |
| 2 · Validation and save | Reveal inline error once. Focus the first invalid control when appropriate. Replace the internal icon with progress in the same space. | Never shake fields. Preserve drafts on failure. Announce state changes once. Confirm success only after server acknowledgement. |
| 3 · Joined controls and tabs | Move and resize a single indicator under labels in 165 ms. Interrupt from its current rectangle. | Keep variable-width labels and equal internal padding. Test Active/Processed, a three-way filter and fast keyboard changes. |
| 3 · Separate stages, reset and counts | Crossfade selected paint in 100 ms. Reveal only a clipped selection. Let horizontal scrolling determine edge fades. | No moving highlight across gaps. Four visible choices maximum on phones. Do not trigger navigation when browsing choices. |
| 3 · Switches, checks and radios | Thumb translation about 150 ms, track fill in parallel. Check or radio mark appears in 120 ms. | White thumb, visible focus and immediate logical state. Respect disabled and mixed values. Preview Automations and role editor. |
| 3 · Select, suggestions, popovers and menus | Anchor to the trigger. Fade and scale once. Keep the selected mark aligned. Change active row tint within 90 ms. | Support arrows, Escape and return focus. Keep section-menu dismissal immediate where menu-surface.css protects WebKit from catching the next tap. Never animate an OS-native picker. |
| 3 · Accordion and sidebar categories | Rotate only the disclosure icon. Reveal short, known sections in 160 ms. Place focus on the header before hiding focused descendants. | For long dynamic regions change layout once and fade content. No large max-height tween. Preview sidebar, tracking review and proposal scope. |
| 4 · App switch and nested detail | Cross-app changes reveal only the incoming main content. A forward detail may enter from 4px toward the trailing edge. Reverse on back. | Use an explicit route identity and navigation direction. Ignore query-only changes, pagination, saves and hash jumps. Keep header, search and fixed controls outside transformed ancestors. |
| 4 · History and gestures | While dragging, use the existing gesture owner. On release, preserve velocity and distance. Return to the prior anchor on cancellation. | No second animation after a native back swipe. Respect unsaved edits, sheets, carousels, browser history and drawer-at-root behavior. Preview Projects → job → Back. |
| 4 · Sheets, dialogs and stacked pickers | Use panel or centered timing. Dim the backdrop with its parent. Keep the outgoing content until its exit completes. | No flicker of blank fields or double backdrop. Transfer focus once, release scroll lock once. Verify New rack → job picker, Add event and confirmation. |
| 5 · Loading, filtering, refresh and pagination | Reserve final geometry. Reveal new results together once. Keep current rows readable on background refresh. | Skip shimmer loops. Search text, clear and scroll take effect immediately. Test offline retry, empty and stale results. |
| 5 · Inserts, removals, status and badges | A single new row can fade in. An acknowledged removal reconciles once. Crossfade status or count in place using stable numerals. | No optimistic success for payments, signatures, uploads or destructive operations. Preserve focused neighbors and reading position. |
| 5 · Toasts, banners and progress | Fade with up to 4px movement. Transition determinate progress only between real updates. Keep one steady indeterminate indicator. | Maintain live region announcements, pause on focus or hover and keep actions reachable. Avoid fake progress. |
| 6 · Photos, diagrams and design tools | Fade the decoded image into its reserved frame. Connect toolbar selection to the common press and check roles. | Preserve crop, pan, zoom, drawing, drag, hit testing, inking latency and camera capture. Do not tween under a stylus. |
| 6 · Portal, signing, invoice and proposal | Animate navigation and intentional disclosures. Keep final price, approval and signing text stable. | Never animate print/PDF output, captured snapshots, sensitive payment data or business calculations. Verify sticky controls, zoom and document anchors separately. |

## Acceptance checks and rollout

- **Preview gate.** Use the design gallery and two real consumers per behavior. Compare fast and standard timings with identical synthetic data. Show the actual press, middle and rest frames or a short recording. Show matching phone and desktop before/after screenshots. Record the preferred timing before moving to the next group.
- **Coverage.** Start with the route and component inventories. Record route, state, role, theme, width, input, motion setting and result. A static import count proves wiring only. Track inaccessible, empty-only and customized routes separately. Test employee, read-only and denied roles without customer records.
- **Matrix.** Use 320 and 393 phones, 767/768 boundary, 820 tablet and 1440 desktop. Check WebKit touch, Chromium keyboard and mouse, short heights, safe areas, software keyboard, increased text, contrast and reduced transparency. Confirm physical iPhone performance separately.
- **Reduce Motion.** Skip automatic travel, spring, scaling and stagger. Keep immediate focus, color, selected state and direct finger tracking. Settle without delay. Cancel an in-progress animation on a changed preference. Retain functional progress and accessible messaging.
- **Interruptions.** Reverse halfway, press twice, navigate while loading, close on the first frame, change orientation while focused and return from background. Require one active target, no hidden focus, duplicate submit, stuck inert state or blocked next tap. Never animate a result merely because a query refetched.
- **Performance.** Inspect frames at 60 and 120 Hz on supported hardware, with budgets of about 16.7 and 8.3 ms respectively. Avoid synchronous layout during pointer moves, animated blur, full-page filters, transition-all, global permanent will-change and one animation per list row. Use transform or opacity where possible. Verify no extra row loss, horizontal overflow, stuck layer or residual transform after cleanup.
- **Regression checks.** Extend motion.spec.ts, icon-geometry.spec.ts, pilot-navigation.spec.ts, shared-fields.spec.ts, sidebar-tools.spec.ts and ui-policy.spec.ts. Test endpoint and intermediate states, including real computed opacity, click-through, keyboard restoration and an interrupted transition. Prefer events and progress checks to fixed timing sleeps. Check design lint, controls, token inventory and permissions before demo.
- **Release and recovery.** Ship one behavior family per reviewed change. Verify the same tested revision on demo and production. Keep the previous token values and control implementation recoverable in version control. If a timing causes missed taps, clipping, scroll drift or unexpected navigation, revert that family and repeat the same fixture. Preserve independent changes. No new business action or API is required for motion alone.

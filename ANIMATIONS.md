# ProTech OS motion standard

Read this with [DESIGN.md](DESIGN.md) and the [component guide](docs/design-system/README.md#shared-motion). It applies to the employee apps, shared controls, account and administration screens, customer portals and custom tools. Preserve compact layouts, clear labels, existing interaction semantics and brand colors.

**Decision · December 27, 2026.** Ben chose Half speed in the [interactive Safari preview](https://protech-motion-preview.vercel.app/). The [shared timing source](client/src/components/ds/motion.ts) contains the final durations. Do not apply another multiplier. All routes using the shared controls inherit these settings. Never delay a command, network request, navigation or keyboard to match a transition.

## Handoff and verification checklist

- [x] Compare the Safari preview and production. Identify the paths for press, focus, selection, menus, sheets, sidebar and navigation.
- [x] Apply the values at the shared source, including nested navigation and overlays. Remove Inventory’s second animation owner.
- [x] Add regression checks for effective CSS, pointer and keyboard input, rapid retargeting, reduced motion and history navigation. The page lint rule flags new hard-coded timing overrides on standard controls.
- [ ] At each release verify the specific candidate, compare matched phone and desktop frames, and confirm the served assets. The release workflow and deployment record identify the actual release status.
- [ ] Confirm hardware iPhone keyboard and gesture performance. Keep a separate list of custom surfaces that cannot yet animate an exit because their parent removes them immediately. Keep Time Clock page edits in their separate workstream.

## Shared behavior

| Surface | Implementation | Boundary |
| --- | --- | --- |
| Search and creation | PageTools and PilotHeader share SearchDock. The plus keeps an accessible name. | A stationary search action retains its full hit area. |
| Drawer | BarMotion samples the drawer position. All covered bars fade as one. | A drag follows the finger. Only the remaining distance settles on release. |
| Press and focus | Button and field feedback comes from clear-control.css and motion.css. Scale only the icon to .94, tint the surface, and keep the caret and focus outline immediate. | Drag handles, drawing and media actions keep their gesture owners. |
| Selection | SlidingHighlight remeasures the moving marker on a second tap. Switches, checks, radios and labels have named visual roles. | Stop travel when Reduce Motion changes. Keep four-plus separate mobile choices distinct. |
| Routes | AppShell owns pathname changes, detail query parameters and local page sections. Wait for the destination router, lazy imports and initial data. | Leave search, sort, filters and native browser transitions alone. Never translate the container of fixed controls. |
| Overlays | Shared menus and sheet content inherit motion variables through portals. Keep both overlay and content mounted for dismissal. | A native picker, session transition or conditional unmount can close immediately. Preserve focus and business behavior. |
| Materials | Navigation and search can use Liquid Glass. Keep actions and menus flat. | Do not add a renderer to individual rows or buttons. |

## Motion principles

1. The first frame should acknowledge the user. Start work, focus fields and navigate immediately. Never wait for an entrance or timeout before starting a request.
2. Animate the smallest object that explains the change. A choice moves its highlight. A drawer moves the panel. A new record reveals content inside the existing shell. Only one layer owns a transition.
3. Favor a fast start and a short, quiet finish. No spring overshoot on text. No card lifts, repeated bouncing, per-row stagger, typewriter text, parallax or looping decoration.
4. Maintain the same dimensions, line count, scroll anchor and hit box before, during and after. Keep labels crisp. Move a glyph or paint layer when moving a whole control would shift the target.
5. Direct manipulation follows the finger exactly. A second action interrupts the first at its current position. On cancellation, restore the prior state, focus, scroll and selection.
6. Motion can reinforce meaning. The resting label, checked state, progress, error or confirmation must stand on its own.

## Adding a destination

- The signed-in shell watches the pathname. If a query parameter opens a page, include its identity in pageKey alongside the matching back route. If a page section changes in local state, call useRouteSection with its stable key in the persistent section component. Do not attach it to filters, dialogs or the child that remounts.
- Use RouteData once inside a nested query provider. Only initial active loads defer the body reveal. A nested router that updates separately declares data-route-path on its content. AppOpening continues to mark lazy imports. Keep all controls interactive throughout. Stop waiting after four seconds so a stalled request cannot flash the page later.
- Verify actual taps on both layouts. In Purchasing open a client and return. In Rack Builder hold the Devices response beyond the entrance duration. Check the rows mid-animation, then check their settled positions. In Proposals open Projects from Opportunities and verify that Projects is on screen when the reveal starts. In Catalog open Manufacturer library. Confirm exactly one reveal per destination, immediate interruption and no replay on search or reduced motion.

## Timing and ownership

All times below are final milliseconds. The shared curve is cubic-bezier(.18, .76, .26, 1). The page reveal uses the slower start of iosMotion.routeEase so users can see the arriving screen. The sidebar uses the equivalent of the preview’s cubic-out progress with velocity-aware release. Native gestures keep their own timing. Centered confirmations keep their existing 360/240 clock since the sample demonstrated a sliding sheet. Use the component that matches the interaction.

| Role | Enter / exit | Use |
| --- | --- | --- |
| press | 130 / 240 | Press and release, fixed hit area |
| focus | 220 / 180 | Field or search tint and border |
| selection | 330 / 330 | Sliding choice and switch thumb |
| choice | 200 / 200 | Label and independent choice paint |
| menu | 290 / 200 | Dropdown, popover, tooltip and select, scale from .98 |
| panel | 490 / 390 | Sheet and full drawer, scrim and dock in sync |
| route | 300 / 230 | Forward or back content reveal |
| results | 240 / 0 | Reveal a group once, preserve it during filtering |
| centered | 360 / 240 | Centered dialog, including a job picker |
| check | 240 / 180 | Checkbox and radio indicator |
| disclosure | 320 / 260 | Disclosure chevron |
| hover | 180 / 160 | Pointer feedback |

Extend the timing object for a genuinely new role. installMotionTokens automatically exports each pair on the document root. Use motionStyle for paired overlays. Use CSS variables for paint and iosMotion for measured animations. No page-level timing overrides. See tests/e2e/half-speed.spec.ts, motion.spec.ts and route-reveal.spec.ts.

## Phase 1 · Search and sidebar

- Both PageTools and PilotHeader route through [SearchDock](client/src/components/ds/search-dock.tsx). Next to search, use SearchAddButton with a specific label like “New rack”. No visible creation text. Preserve link routing, disabled and permission states and trigger refs. The gallery demonstrates the same button. A camera, scanner, file upload, calendar, refresh or save is a distinct command. Do not turn it into an ambiguous plus.
- [BarMotion](client/src/shell/BarMotion.tsx) drives the phone dock, floating accessories, phone toolbars and floating add outlet together. For drawer progress p, opacity = 1 − p. Keep that relationship when pulling back. Use the same duration and curve for a tap or release. Recheck targets on settle when a page changed underneath. Keep per-move writes local.
- The shade takes over hit testing on the first covered frame. Fully covered controls disappear from interaction. Restore focus to the opener on close. Preserve modal focus restoration, clear the keyboard offset on blur and keep the CRM search background opaque.
- At 768px and up the directory toolbar is inline. Leave it in the header when the sidebar resizes. Keep search focused through resizing. No second mobile action.
- Test rack search and job picker, Opportunities, Package Track camera and selection, Photos, CRM, clients and proposals. Check a near-edge pull, half-open reversal, cancelled swipe, tap open, Escape, backdrop close, destination change, rapid re-open and reduced motion. Assert opacity on the actual dock and shade, pointer exclusion during coverage and restored interaction afterward.
- Timeclock remains owned by its separate workstream. Once released there, migrate its user and project admin create controls, retaining permissions and dialog focus. Avoid editing those pages concurrently.

## Phases 2–6 · Interaction catalogue and review targets

| Phase and control | Exact response | Guardrail and first preview |
| --- | --- | --- |
| 2 · Primary, secondary, text and destructive buttons | One press response. Change fill on labeled buttons. Scale the glyph on icon-only buttons. Cancel on drag out, blur or pointer cancellation. | Use Button, action-surface and kit styles. Keep white text flat and target geometry fixed. Preview Rack Builder, Save and an Inbox answer. |
| 2 · Row links and contextual actions | Highlight just the pressed row. Aim for immediate touch feedback and 240 ms release. | Scrolling must cancel the response. Keep revealed actions available without hover. Test directory links and a destructive overflow item. |
| 2 · Text boxes, notes, reply and search | Show caret immediately. Settle fill and border in 220 ms. Fade a clear icon into an already reserved slot. | No size or baseline animation. Preserve WebKit editing size, zoom, IME and input value. Preview Inbox reply, customer edit and rack search. |
| 2 · Validation and save | Reveal inline error once. Focus the first invalid control when appropriate. Replace the internal icon with progress in the same space. | Never shake fields. Preserve drafts on failure. Announce state changes once. Confirm success only after server acknowledgement. |
| 3 · Joined controls and tabs | Move and resize a single indicator under labels in 330 ms. Interrupt from its current rectangle. | Keep variable-width labels and equal internal padding. Test Active/Processed, a three-way filter and fast keyboard changes. |
| 3 · Separate stages, reset and counts | Crossfade selected paint in 200 ms. Reveal only a clipped selection. Let horizontal scrolling determine edge fades. | No moving highlight across gaps. Four visible choices maximum on phones. Do not trigger navigation when browsing choices. |
| 3 · Switches, checks and radios | Thumb translation in 330 ms, track fill in parallel. Check or radio mark appears in 240 ms. | White thumb, visible focus and immediate logical state. Respect disabled and mixed values. Preview Automations and role editor. |
| 3 · Select, suggestions, popovers and menus | Anchor to the trigger. Fade and scale once. Keep the selected mark aligned. Change active row tint within 180 ms. | Support arrows, Escape and return focus. Keep section-menu dismissal immediate where menu-surface.css protects WebKit from catching the next tap. Never animate an OS-native picker. |
| 3 · Accordion and sidebar categories | Rotate only the disclosure icon. Reveal short, known sections in 320 ms. Place focus on the header before hiding focused descendants. | For long dynamic regions change layout once and fade content. No large max-height tween. Preview sidebar, tracking review and proposal scope. |
| 4 · App switch and nested detail | Reveal the new heading with a short directional movement and fade the destination content from .12 to full opacity. Keep actions and fixed controls in place. | Include detail changes on the same pathname. Ignore search, sort, pagination, saves and hash jumps. Keep header, search and fixed controls outside transformed ancestors. |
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

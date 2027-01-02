# ProTech OS design system

Read [DESIGN.md](../../DESIGN.md) and run the [frontend skill](../../.agents/skills/protech-frontend/SKILL.md) for every frontend change.

**Current standard · December 26, 2026.** The live reference is [/design](https://os.protechaudiovideo.com/design). Start every page with the shared components shown there. This guide supersedes previous glass control examples, including archived screenshots and D-46. Use the [review checklist](#daily-and-on-demand-ui-review) when adding a route or reviewing a release.

ProTech OS is the one app ProTech Audio & Video runs on: jobs, packages, inventory, time, proposals and money, used mostly on an iPhone in a truck or on a job site, and on a laptop in the office. This system is what makes every screen look and work the same. It replaces the five separate button-and-dialog kits that came over with the old apps, which is why screens look different from module to module today.

Start with the [universal UI plan](universal-ui-plan.md), [route register](surface-coverage.md) and [component inventory](component-inventory.md). The kit lives in `client/src/components/ui` and `client/src/components/ds`. Use its real examples in /design to compare global changes and individual variants. Some modules still have local controls. Check the register before assuming a screen uses a shared primitive.

## Principles

1. **Compact, phone first.** Keep common controls and related information together. Keep text readable and controls easy to reach. Use the shared sizes below. A short control alone is not a defect.
2. **One action per screen.** Each screen has exactly one primary (blue) button, for the thing it exists to do. Everything else is secondary or behind "…".
3. **Colour means something.** Blue is "you can press this". Green is done, amber is waiting, red is a problem. Colour is never decoration, and never means two things.
4. **Rows, not tiles.** Lists are plain rows (name, one meta line, one status). Details open on their own screen; editing happens there, not inside the list.
5. **Say it plainly.** Sentence case, real words, no jargon or codes where a name exists ("Smith residence", not "PRJ-2418"). Buttons are verbs: "Add package", "Send invoice".
6. **Calm surfaces.** White cards on a light grey page (near-black in dark mode), hairlines instead of heavy borders, one subtle shadow. The brand shows in the blue and the logo, not in gradients.

## Colour

- **Grounds:** `canvas` (page), `surface` (cards, lists, bars), `surface-sunk` (bands between sections). Text is `ink`; secondary text is `ink-muted` (5.5:1 or better on every ground, both themes).
- **Action.** Primary buttons, button links and floating actions share `--action-blue` (ProTech sky #2BA5F7) and `--action-label` (flat white, no text shadow) in both themes. The base pair measures 2.68:1, below the 4.5:1 normal text target. Increased contrast uses `--action-contrast` (#096BB4, 5.56:1). Check both and respect forced colors.
- **Identity:** `sky` (#2BA5F7) and `indigo` (#4362AC) come straight from the logo. Sky also fills primary controls. Use the themed ink for small links on white.
- **Status:** `ok`, `warn`, `danger`, each with a `-soft` ground for badges (see the Badge component for exactly what each means).
- **Edges.** Separate rows with the decorative `line` hairline. Standard fields have a neutral fill, a visible focus cue on interaction and a stronger edge in increased contrast mode. Retain native forced-color and validation signals.
- **Dark mode** uses its own surfaces and ink. The primary fill and white label stay consistent across themes. Cards lose their shadow and keep the hairline.

## Type

Use the device system font from `--app-font-sans`. Use tabular figures for amounts, quantities and identifiers. The shared code input may use a monospace face.

| Style | Use |
|---|---|
| `display` 28/34 semibold | the page title, once per screen |
| `title` 20/26 semibold | section and sheet titles |
| `heading` 16/22 semibold | row and card titles |
| `row` 14/18 semibold | compact list titles |
| `body` 15/22 | running text |
| `body-strong` 15/22 semibold | emphasis in content |
| `--control-text` 14/20 | buttons, field text, hints, menu choices and selectors. Focused phone fields use at least 16px to avoid zoom |
| `small` 13/18 | meta lines and help text; nothing smaller in running text |
| `label` 12/16 medium | badges and tab labels |

Use sentence case and normal tracking. Reserve compact 9px supporting lines for the drawer and 11px text for small navigation counts. Keep paragraphs at body size with comfortable leading. Wrap long names and error messages. Use truncation only when the full text is available in the detail view.

## Space, shape, size

- Use the 4px Tailwind unit. Steps 1, 2, 3, 4, 5, 6 and 8 give 4, 8, 12, 16, 20, 24 and 32px. The phone side gutter is always `space-4` (16px).
- Standard cards and groups use the shared surface radius. Single-line fields, buttons, select triggers and search share the same capsule shape. Multiline text areas use 16px corners. Use 14px for menu corners, 10px for menu rows inset by 4px, 8px for standalone choices and 16px for sheets.
- Use 32px for compact buttons and inline actions, 36px for standard buttons and fields, and 40px for prominent actions. Preserve the 56px header plus safe areas. Use extra invisible hit space only when it cannot overlap neighboring actions. Reserve larger visible controls for a demonstrated need.

## Controls: one look in every app

**December 14, 2026.** Ben: "button layouts and drop down menus and things should look the same throughout the app. Icons and things should look the same when you're going in between apps." The shared kit in `client/src/components/ui` is the one place these looks live; the classes several components share are in `components/ui/kit-styles.ts`, and `client/src/styles/kit-base.css` gives native fields and every icon the same look without touching pages. The /design page shows them all under "Menus, fields and dialogs". What pages still do on their own is listed in `consistency-audit.md`.

| Control | The look |
|---|---|
| Edit and rename | Use the shared `EditIcon` with a filled pencil and an open rounded square. The artwork is **12px** in every control and follows the text colour. Keep the full tap target. |
| Other icons | lucide, **16px** in buttons, menu rows, fields and list rows; 18–20px only for toolbar icons and a row's lead icon. Use **1.8** in the shared button and menu kit, otherwise **1.75** (set in kit-base.css; an icon given its own `strokeWidth` keeps it). Icons take the text colour. |
| Buttons | Flat capsules, no lens. 14px medium or semibold. Compact 32px, standard 36px, prominent 40px. Icons 16px. The floating mobile action has an opaque fill and the wrapper stays clear. |
| Photo controls | Use `Button variant="media"` for actions over images. Use `kit-photo-target` on a positioned thumbnail button to keep its two-tone keyboard outline inside the crop. |
| Short text actions | Use `Button variant="link" size="inline"` for More, Clear, Retry and related text actions. Use `asChild` with an anchor for navigation. Use a single interactive element with a visible focus outline. |
| Menus, select lists, popovers | Use the shared flat surface with a hairline, soft shadow, 14px corners and 4px inset. Rows have 14px labels, 10px corners and a trailing selection mark. Keep counts aligned and use meaningful leading icons for destinations. Use DropdownMenuItem tone="destructive" for destructive actions. Preserve keyboard and focus behavior. |
| Fields | Use Input and Textarea for text, ChoiceField for option-based forms, Select for value-based choices and FieldStack for spacing. Leave 6px from label to field and 4px to supporting copy. Keep a single focusable trigger and form value. |
| Choices | Use Checkbox for independent options, Switch for immediate settings and RadioGroup for mutually exclusive options. Maintain visible focus, the white switch thumb, high contrast, mixed values, form reset and keyboard behavior. |
| Dialogs, alerts, sheets, drawers | One pane: the surface colour, 16px corners, a hairline, 20px padding. Title **17px semibold**, left aligned; one 14px grey line under it. Close is a small round grey button (×) at the top right. |
| Dialog buttons | Always through `DialogFooter` / `AlertDialogFooter` / `SheetFooter` / `DrawerFooter`, written Cancel first, then the action. **Phones:** stacked, full width, 40px, the confirming button last (nearest the thumb), as in the bottom sheet. **Desktop:** one row at the right, the confirming button on the right. |
| Badges | `Badge`: 12px medium on a soft ground, 6px corners (default soft blue, secondary grey, destructive soft red, outline a hairline). Status uses `StatusBadge` and its five tones. |
| Cards and tables | `Card`: white, hairline, the one card shadow, no lift on hover, 20px inside, 16px titles. Tables: 13px grey column titles, hairline rows. |
| Tooltips and toasts | Tooltip: a small dark label (12px). Toast: the pane look, 14px title, 13px text. Keep Dismiss notification visible and keyboard accessible. The shared 24px close button extends its hit area by 4px without making the message taller. |

Screens (phone, 393×852 at 2x), before and after: `screens/kit-menu-theme-*.png` (header menu), `kit-select-customers-*.png` (a select list), `kit-dialog-customers-*.png` (a long form dialog), `kit-sheet-design-*.png` and `kit-confirm-design-*.png` (bottom sheets), `kit-buttons-design-*.png` and `kit-badges-design-*.png`. After only: `kit-controls-design-after.png` (the whole set on /design), `kit-menu-design-after.png`, `kit-select-design-after.png`, `kit-dialog-design-after.png`, `kit-alert-design-after.png` and `kit-menu-timeclock-after.png` (Time Clock's menu: the page's own icon spacing is evened out by the kit).

Proposals uses the same controls: its own kit (`pages/proposals/components/ui`) renders these components, and its fields, cards and button-links take the same look from `pages/proposals/styles/kit.css`. The client-facing proposal document keeps its own look. Screens: `screens/final-proposals-*-{before,after}.png` (list, quote editor, locked editor, catalog, menu, dialog, and the proposal document, unchanged).

## Shared control enforcement

The examples on `/design` use the same components as the apps. Change a shared role in `client/src/components/ui` for a system-wide adjustment. Pick another supported variant to change just one placement. Confirm the result on a real consumer as well as the gallery.

| Need | Shared choice |
| --- | --- |
| Standalone command | Use Button size and variant. Use `iconOnly="always"` or `"below-sm"` to preserve a square. Use `inset="compact"` for a close group and a named tone for muted, brand or destructive text. Use `size="row"` only for an existing 44px peer. |
| Clickable row, statistic, thumbnail, toolbar or authored document | Use a named Button surface from `action-surface.ts`. The host owns its geometry and the button owns keyboard focus and activation. Avoid nested interactive elements. |
| Form and search inputs | Use Input with `density="compact"` in compact rows and `leadingIconInset` for an overlaid leading icon. File triggers and picker overlays preserve native file and date behavior. Use Textarea for multiline editing. |
| Form select or value picker | ChoiceField accepts option and optgroup children. Select accepts SelectItem children. Both use SelectContent, SelectItem and MenuSelectionMark. Test a real click or touch on an open option. A programmatic value change alone skips the menu. |
| Actions and navigation | Use DropdownMenu and the shared trailing mark. Preserve the distinction between commands, navigation, and setting a form value. |
| Expandable content | Use DisclosureSummary in native details. Supply the label, count and optional leading icon. Keep a single expansion indicator and test Enter and Space. |
| Switching views | Use Segmented for a filter value with optional counts and Tabs for related panels. Use compact triggers for narrow strips. Confirm that the selected option, count and focus ring remain visible in both themes. |
| Commands within content | Use a Button surface such as directory-row, dialog-row or drag-handle for an action inside its host. Use the caption surface for a tool name below an icon. Use tile size for a row of equal photo options. Reserve iconOnly for actions without a visible label at that width. |
| Dialogs and sheets | Keep one built-in close action. Use closeFirst on DialogContent if the other buttons open another tool. Use the shared viewport and inset options for long forms and media. Restore focus on dismissal. |
| Repeated content | Use Card with compact density for CRM summaries. Use GroupSection for a section of related rows. Use Table with directory layout for lists and embedded layout inside a host scroller. Set phoneCards where rows need to reflow. Do not double-wrap a table in a scroll area. |

`npm run check` runs `controls:check` across client source and stylesheets, including modules outside the main route graph. It flags direct native controls, local copies, unapproved primitive imports and appearance overrides. The kit, design-system sources and vendored glass library are implementation boundaries. Existing page-level findings in `scripts/control-debt.json` are recorded by source, scope and allowed styles. These entries are remaining review work. A removed use cannot be exchanged for a new one elsewhere. Run `npm run controls:prune` to retire obsolete entries and inspect the diff. This command cannot approve new findings. Test enforcement with `npm run controls:test`.

For a genuine constraint, first try a named shared variant. Document an unavoidable exception with a narrowly scoped key and reason in `reviewed` in `scripts/check-controls.mjs`. Keep coordinate-bound drawing, fixed document geometry and custom interaction behavior intact. Regenerating the component inventory never grants an exception. Runtime class composition, CSS inheritance and dynamic states still require rendered checks. Include screenshots and the production revision with the comparison.

## Field selection and reuse

The reference examples in [/design](https://os.protechaudiovideo.com/design#ds-kit) render the production components. Compare the package name, Where, leave type, Notes and reply in the same theme. The sample send button has no connection to Inbox or a customer.

| Intent | Shared control | Contract |
| --- | --- | --- |
| A single value | `Input` | Neutral 36px capsule. Use normal input attributes for type, autocomplete, input mode and validation. |
| Decimal values in narrow grids | `Input variant="decimal" type="number" inputMode="decimal"` | Mark the field group with `@container`. Below the small container breakpoint, center digits and hide stepper arrows while preserving keyboard entry, validation and control height. Reflow the grid if labels or values still clip. |
| A typed answer with one submit action | `ReplyField` | One standard input with a trailing submit button. Empty, whitespace-only and in-progress sends are disabled. The caller owns retry, pending and draft state. |
| A searchable list of options | `Command` with a label and `CommandInput` | Delegate typeahead to `Input variant="embedded"` in one shared filter shell. Keep the list scrollable, the query visible and the active option announced. |
| A short answer inside a dialog | `TextActionDialog` | Use a visible label and an explicit submit action. A blank optional note can be confirmed. Dismissal must discard the draft without invoking the action. Use read-only mode for a copy fallback. |
| Several lines | `Textarea` | Position the first and last lines clear of corners. Allow content to grow or scroll. Keep the shared focus treatment. |
| Expanding notes in a composer or editable draft | `Textarea variant="embedded"` | The host owns the fill and spacing. Keep a label and visible focus, allow wrapping and size to the content. |
| A pick list | `Select` or `ChoiceField` | One trigger, one chevron and the kit list. Test empty and disabled choices, required fields and native form reset. |
| A read-only status | `Input variant="readout"` | Present selectable text without suggesting that someone can edit it. Do not convert an editable value to this variant. |
| A verification code | `Input variant="code"` | Preserve the surrounding field and use a distinct character face. |
| A filter, decorated value or search | `Input variant="embedded"` in a shared host | The host paints the outer border, fill and focus. Use `SearchSurface` for search. On a toolbar choose `PageTools searchWidth="wide"` if a longer hint or an inline action clips at tablet width. Reserve space for a clear button only while it is present. Avoid a second border inside the host. |
| A label and instructions | `FieldStack` or `fieldLabelClass` | A 6px label gap and a 4px hint gap. Associate each control with its own name. Link errors using `aria-describedby` and `aria-invalid`. |

Change the definition in `components/ui/kit-styles.ts` and `components/ui/clear-control.css` for a global treatment. For one placement use a named variant. Page code may set width, layout and space for a leading icon. Keep the face, border, radius, font and focus in the kit. Adapt imported modules through the existing exports in the [component inventory](component-inventory.md).

The Projects materials row uses Input and Textarea with `variant="inline-editor"` inside a fixed 35px slot. These two placements and the ChoiceField pickup overlay have source-specific checks. Keep the embedded control at its intended scale and test that previously saved choices remain visible. Text positioned over a signing document retains native geometry. File, range, time, date and color pickers retain their browser behavior. The wall display uses its existing viewing-distance scale. Test these at the point of interaction.

## Lists and selection

- For a field that searches as you type, pair the combobox with `SuggestionMenu` and `SuggestionOption`. Keep focus in the field, connect the active option by ID and use `navigateSuggestions` for arrow keys and Enter. Check that the last result stays fully visible when the menu opens above the field on a short phone. Keep pricing, permissions and result ordering in the caller.
- For project selection in the drawing and rack editors use `JobPicker` in `components/ds`. Pass the authorized query and the original job to the existing action. Preserve empty, loading, retry and busy states.
- Use `Button` with the `back` surface through `AppBackButton`. In inventory rows, `item` with `sm` or `lg` and `cell` with `step` preserve the existing layout. Leave ordinary inline cells at their natural size.
- Preview the searchable room filter and short note at [/design#ds-kit](/design#ds-kit). Try each with Escape, Enter, Tab and a pointer. Menu callers control the dialog from the surrounding page so closing the menu does not unmount the form.
- Use `DisclosureButton` when a heading expands a section. Keep a separate enable switch outside the heading button. The chevron follows the expanded state and stays beside wrapped text. Give each repeated switch a name containing the item and the channel.
- On a missing module route use `ModuleNotFound`. Supply the app name and test its return link in the actual shell, where legacy navigation rules can hide duplicate links.
- Use `RadioGroup` for a single choice. For cards or printed options that need to keep their existing layout, use `moveRadioChoice` on the group. Keep one enabled Tab stop. Check arrows, Home, End, Space, wrapping, and the first and last enabled items. Repeating the current choice must leave dependent selections such as billing frequency intact.
- In dialogs and sheets, the kit supplies a WebKit Tab stop for buttons, checkboxes, switches, select triggers and client results. Keep an explicit roving tab index for a composite widget. Custom action rows can call `useDialogTabIndex`. Hide inactive viewer toolbars from the focus order with `inert`. When keyboard use resumes, reveal them before routing focus. Keep Retry reachable during a notification.
- Distinguish no matches from search failure and offer a retry. Preserve the query on failure. When a control contains a field and actions such as Clear and Save, track focus across the whole editor. Moving between its children must never submit a draft.
- Name every icon-only action in the shared control or at its call site. Use an action and enough visible context to distinguish rows. Carry the accessible name through pending and retry states. Never expose a private ID as the visible name of a filter. Resolve it from the existing authorized lookup and keep the ID for API requests.
- Put the action on a keyboard-accessible control. In photo grids use one preview button per image. While selecting, replace it with a single selection target. Confirm that a second Tab never reaches a hidden duplicate and Escape restores focus to the right thumbnail. Toolbars for save conflicts must leave enough reading width for the message. Move the two actions together to the next line when necessary.

- Use `ClientResult` and `ClientResults` from `components/ds/client-result.tsx` for matching client rows. A tap target contains the name and optional secondary detail. The caller chooses which detail the current role may see. Keep ordinary action lists distinct from combobox options. Connect the active option to the combobox and scroll it into view.
- Reopen a picker and press Enter with no change. The selected record must stay selected. Escape closes the list first and leaves the surrounding draft open. Check Tab or Option+Tab in WebKit. Clear an obsolete highlight when the filter changes. Check that a response for an older query cannot replace the current results.
- Leave the available actions discoverable on touch, at rest and on keyboard focus. A hover transition may emphasize an already visible action. Never place an invisible action on top of another target. Open a photo by touching any part of its thumbnail. Keep removal separate and require an explicit confirmation. Cancel and Escape return to the preview. Check a rejected request before showing any success state.

- Use the styles in `components/ui/collection-styles.ts` for `ListGroup`, `Group`, `Section` and custom staff directories. Keep related records on one solid surface with 12px corners, a hairline edge and one separator per row. Use 12px horizontal and 8px vertical padding. Keep tables for comparative data and preserve tile views for visual browsing.
- Start with a 14px semibold name and 12px muted supporting text. Align amounts on the right using tabular figures. Keep statuses readable without relying on color. Allow important names to wrap when space permits. Keep the existing compact sidebar typography.
- Joined text segments size to their own label, icons and count. Use the shared choice track with four spacing units (16 px) on each side of every label and a common height. Use three units (12 px) in narrow containers below 20 rem or phone viewports below 350 px. Below 17 and 16 rem of container width, step down to two and one units respectively to accommodate enlarged text. Keep these insets in the shared track so individual apps inherit changes. The highlight travels and resizes without moving the labels. Keep icon-only switches square and separate filter buttons equal in width. Check both ends of the slide and the reduced-motion state.
- Give separate peer buttons equal width and height. Use `peerRow` from `components/ui/peer-row` for separate peers. Use `fit` for a compact group sized by its longest label, `fill` to divide bounded space, `wrap` for repeated options, `commands` for wider actions with icons, `directory` for a wrapping set of filters, `rail` for many sections in a scrollable parent or `columns` with a responsive column count. Center the label and icon together. Keep the last row aligned. Leave unrelated actions, icon-only tools and fields sized by their roles.
- Compare the inner button boxes at 402, 412, 820 and 1440 px. Allow one CSS pixel for rounding. Check label clipping, long counts, active indicators, keyboard focus, 125% text, reduced motion and the number of complete records. Keep all options reachable by wrapping, a compact accessible label or a navigable strip.
- Below 768px, count choices **before** moving a reset. Keep two or three joined. Use the shared `Segmented` for filters, `Tabs` for panels and `BoardStageTabs` for boards. For four or more choices, use separate equal buttons with a transparent space between them and a soft blue selected state. No highlight travels between separate buttons.
- **C · All and stages.** Use the value `all` for the reset. For a directory scope like Photos, set `allPlacement="inline"` so All remains a peer and counts toward the four visible choices. Keep the folder count with the list description. Put the original All control and its count in a compact summary above the peers. A Total that clears the status filter follows the same rule. Reuse the summary line for existing context through `mobileSummary`. Three remaining peers stay separate. For custom counts or navigation links, use `ChoiceItems` inside `pt-choices` with the reset index. Never infer a reset from displayed text or duplicate a control.
- **B · Stages only.** Keep four stages in one equal row with 8px outer gutters on standard phone pages and the shared choice radius.
- **A · Overflow.** After moving All, show up to four equal buttons in full. With five or more peers, fade only the edge of the next or previous button where more choices remain. Leave All and its summary stationary. Swiping browses and snaps to a button without selecting or triggering app navigation. Tapping selects. Reveal a clipped selection without shifting an already visible button. Use short phone labels with full accessible names when needed. Keep the desktop layout from 768px up. Check both ends, keyboard focus, label clearance, the first visible records and the 767/768px transition, plus 402 and 412px widths.
- Use `statisticRow` for four interactive totals. Use `SectionTabs` or `SectionPicker` if a horizontal list crowds content.
- Use `BoardStageTabs` for Pipeline and Opportunities when the board shows one column. Keep one keyboard stop, associate each tab with its panel and reveal the focused stage on arrow, Home or End. Use drag-to-select only on non-scrolling compact boards. Swipe to browse both the five-stage and expanded Opportunities lists. Wide boards retain separate named regions. Try the example in [/design](https://os.protechaudiovideo.com/design#ds-segmented).
- Changing a selection must preserve relevant drafts, sorting, focus and scroll position.

## App navigation (C3)

- AppShell owns the header. Use ModuleTabs for destinations, PageHeader for the title and PageTools for the list search, action, filters and overflow. The original Staging, Opportunities and Invoices lists use PilotHeader with the same layout. Never add another toolbar, tab strip, floating app menu, back link or duplicate action.
- Reserve the top bar for app identity and global actions. On desktop, show section links beside the page title in the row below, with less frequent destinations under More. Group search, filters, action and overflow at the right edge of that row. Keep the links with the title and let them wrap underneath when space runs short. Use the single title menu below 790px of toolbar width or when search and actions leave less than 30rem for the title and links. Align the open section menu with the left padding of the toolbar, independent of title length and the back button. Hide inaccessible destinations and omit a picker for a single section.
- Below 768px float list search with one useful flat action above the keyboard or home indicator. Keep the full-width wrapper transparent, with no gradient or blur under the controls. Apply glass only to the search pill. Allow the last row to scroll fully above it. Pages without search need no bottom bar. Preserve scoped editor tools and filters only where they perform distinct tasks.
- One small back chevron on nested routes. Swiping right from the left edge performs the same action and opens the app drawer at a root. Respect unsaved work, modal ownership and horizontal gestures. Keep the left-aligned logo clear of the safe area and the compact user, search, settings and sign-out footer anchored.
- Test at 402, 412, 820 and 1440px. Check for duplicate controls, clipped titles, stale actions after navigation, permission leaks, and lost rows. Compare before and after in the same state.

### App directory and account controls

`shell/AppDirectory.tsx` owns both the drawer and desktop rows, their section disclosures, current-page cues and counts. `buildNav` supplies the allowed destinations. Reuse the same navigation data for the Apps page. A role with no access must see neither a shortcut nor its badge. Keep the icon rail scrollable through the last allowed app even if categories are folded in the expanded view.

- Leave the original logo left aligned above the list and below the phone safe area. Keep the account area outside the scrolling list. The active app and the account controls carry the navigation surface. Keep ordinary icons bare and unselected links unboxed.
- Keep category choices per account and presentation. In icon mode keep all links reachable, including the last item. Restore the saved disclosures when labels return. The current link needs an accessible name, `aria-current` and a visible indication beyond text color.
- Keep the avatar, name, permitted CRM search, settings and logout on one phone row, with the copyright below. CRM search opens a dialog and restores focus when dismissed. Test opening the keyboard, panning, dismissal and reopening the drawer. The underlying page must stay hidden under the drawer.
- Keep the floating page search separate from the directory. For an open keyboard use the visual viewport and an 8px gap. Clear this offset on blur so WebKit cannot leave a gap after closing the keyboard. Verify the final item can scroll above search.
- For a new app, edit the module and permissions model, add the label and hint, and exercise both directory presentations. Changes to size, highlight, motion, section spacing and the account row belong in `shell/navigation.css`.

## Search actions and motion

Read the [motion plan](../../ANIMATIONS.md) before changing interaction feedback or transitions. Check at least one intermediate frame, cancellation, recovery and reduced motion. Keep the visible controls compact.

Use `SearchAddButton` from `@/components/ds/search-dock` for creating a record beside directory search. Pass an action-specific `label` for assistive technology and hover. Show only the centered plus on both phone and desktop. Keep unrelated camera, scan, save and upload actions distinct. The shared `SearchDock` in `PageTools` and `PilotHeader` restores the label when the search slot is absent. On phones the whole search row follows the sidebar continuously, including reversed swipes. Avoid independent hide rules for the drawer.

## Shared motion

Use the shared tabs, menus, dialogs and sheets for new screens. They inherit the OS motion settings automatically. At startup, `installMotionTokens` in `client/src/components/ds/motion.ts` publishes the `iosMotion` timings and curves on the document root so overlays rendered in portals inherit them too.

Use the approved Half speed profile. The [motion standard](../../ANIMATIONS.md#timing-and-ownership) explains each role, timing and exception. The values in iosMotion already include the speed choice. Keep press, focus, choice travel, route and overlay durations independent. New pages inherit them through the shared controls and shell. Follow [Adding a destination](../../ANIMATIONS.md#adding-a-destination) for local sections, query-driven details and nested query providers. Verify the actual content during the transition on phone and desktop.

For a custom surface, use `motionStyle` to choose the matching timings. Keep the backdrop and content on the same mount and dismissal lifecycle. Let gestures follow the finger and make tapping, typing and scrolling work immediately. Avoid timeouts that delay actions. Use `pt-results-enter` once when results appear and avoid replaying it for every keystroke. Keep transforms off ancestors of fixed controls. Check rapid reversals and test with Reduce Motion enabled.

## Glass

Use Liquid Glass only on navigation and search. The floating project total is document navigation to the signing step. It uses the clear material with a solid fallback and a flat primary action. [DesignSurfaceProvider](../../client/src/components/ui/design-surface.tsx) sets the hybrid material from the [vendored kit](../../client/src/components/liquid-glass/README.md) once for the entire client. New routes and portals inherit it. Keep page code independent of the renderer.

- Use the shared shell or portal header, section switcher and document toolbar for navigation. The backdrop uses the kit’s frost and saturation values. Leave the foreground icons, title and individual commands crisp.
- Pass the field to `PageTools` or `PilotHeader` through `search`. Those slots and the sidebar use `SearchSurface`. Keep adjacent actions and search results outside it. The CRM dialog uses the same CSS material on the field alone. Embedded forms and table filters remain solid.
- [The host policy](../../client/src/components/ui/glass.tsx) restricts rendering to eligible navigation and search. Keep the fallback readable during startup and without WebGL. Reduced transparency, high contrast, forced colors, printing and the device opt-out use opaque surfaces. Respect reduced motion. Check focus while typing and switching between tabs.

| Surface | Treatment |
|---|---|
| Navigation and search | Use the shared treatment. Keep a solid fallback and clear selection or keyboard focus. Icons that perform actions next to a search field remain flat. |
| Buttons, button links and floating add actions | Solid primary, tinted secondary or plain ghost. Use the same label and icon positions in normal, hover, pressed, busy, disabled and focus states. |
| Filter segments, switches and checkboxes | Flat selection, visible state and accessible names. Keep filter changes distinct from section navigation. |
| Menus, dropdowns, search results, popovers, sheets, dialogs and toasts | Opaque themed surface, hairline edge, restrained shadow where elevated. The backdrop can dim the underlying page. |
| Cards, tables, lists, forms and documents | Solid. No per-row canvases. Do not use glass to signal priority. |

## Focus and readability in dialogs

- Keep the surface opaque. The proposal Contents dialog uses the same dark menu token as other menus. The document keeps its own type, section numbering and cover photography.
- Use a registered dialog trigger when possible. A controlled dialog or sheet opened from an independent button restores the focused opener on dismissal. An explicit close handler, an already focused control or a replacement dialog takes priority. Leave removed, hidden, inert or disabled openers alone.
- On phones, opening a short sheet focuses the heading so it can be announced without starting text entry. Use the common title underline for keyboard focus. Tab to a field, then press Escape and Tab again. Check that navigation continues from the opening row.
- Test the first and last few pixels of a focused field near a footer. The caret alone can be visible while the field and its focus indicator are clipped. Shared text controls use a small scroll margin that has no effect on row height. Search hosts, native PDF fields and dedicated editors retain their own focus behavior.
- Run `tests/e2e/overlay-keyboard.spec.ts` with the dialog, search and proposal regressions. Include keyboard and touch checks. A tap on WebKit can leave the opening button unfocused. Verify keyboard restoration from an actually focused trigger.

## Building new pages

- Begin with the shell and `ModuleTabs`, then `PageHeader`, then content. Use the existing route permissions and heading order. Keep the main task visible at phone width and avoid competing primary actions.
- Import controls from `client/src/components/ui` and patterns from `components/ds`. Use `kit-styles.ts` for field, menu and dialog classes, `styles/kit-base.css` for native controls, and `index.css` for tokens. Proposal adapters should consume these primitives and theme variables. Update /design, these notes and a test together when a shared rule changes.
- Keep local CSS for layout and real domain needs such as floor plans, rack editors, proposal documents and print surfaces. Do not copy a button kit, add page-specific body fonts, or override shared colors for a standard form. Preserve specialist canvas interactions and document branding.
- Group filters by purpose. Wrap the toolbar before labels collide. Use min-width zero in flexible columns. Present stacked, labeled facts on phones and aligned columns on desktop. Keep amounts and states next to the record they describe. Confine necessary horizontal scrolling to a named region.
- Every field needs a persistent label. Preserve input on recoverable failures. Cover loading, empty, error, permission-limited, long-content and success states. Keep destructive confirmation distinct from routine navigation. Never rely on color alone.

## Evidence required for a completed screen

A route opening proves it can load. Check the controls that appear after selecting a record, expanding a section or entering an edit flow. Keep untouched states pending. A role denial, invalid link, fallback or empty list can verify that state only. Use a separately seeded valid example for the workflow.

1. Compare the shared primitive in the catalog, a populated page and the same control in a dialog or drawer. Include blank, focused, filled, busy and rejected submissions where applicable. A failed submit must preserve a draft.
2. Record a route, fixture, authorized role, theme, viewport and state for every pair. Inspect the first complete row, final reachable item, visible row count, labels and overflow. Account for sticky overlays and distinguish a clipped row from a fully visible one.
3. Try the center of a control and the gap to its neighbor with touch. Check if an invisible tap target, lingering notification or closed overlay catches taps. Use real Tab, arrows, Enter and Escape. Verify menu dismissal, focus return and animation reversal.
4. Compare `node scripts/ui-surface-coverage.mjs --list-controls` to the reviewed snapshot. `npm run check` rejects private text, select, search or textarea markup and local appearance overrides it recognizes, including when regenerating the inventory. Inspect generated CSS, dynamic class values and wrappers separately.
5. Run `node --test scripts/ui-controls.test.mjs` and the affected browser tests. Include `shared-fields.spec.ts` and `sidebar-tools.spec.ts` when the shared kit, app directory or field defaults change. A source check alone cannot verify appearance.
6. Preserve matched screenshots. Embed labeled phone and desktop evidence directly in chat. Track missing credentials, unsupported devices and unexercised variants individually. Never infer success for them from another page.

### Icon button sizing

Use the shared Button. Use `size="icon"` alongside an input. For an icon in a compact action group, use `size="sm" iconOnly="always"`. Use `iconOnly="below-sm"` when the text label hides below 40rem. Keep a visible count or label outside icon-only mode. The floating toolbar derives the diameter from its action height. Never set width and height independently in page CSS.

In the rendered page, measure the **inner button** at 402, 412, 820 and 1440 px. Check each width where the label disappears. Require equal width and height within one CSS pixel for circular buttons and verify the icon is centered. Inspect disabled, loading and selected states. Include forms and opened menus. Track embedded clear actions, split buttons, grip handles and canvas tools separately. Record exceptions with evidence. Check for clipped labels and row loss before accepting fixes. A page-level overflow check alone misses these failures.

### Evidence by page and interaction

Use the [layout guide](../../DESIGN.md#composing-compact-screens) and the working search and results example in `/design#ds-kit`. `npm run check` compares new JSX layout conflicts against the base revision. It covers common copied rows and stacks, local search inputs, redundant search hosts, hard-coded shared gaps and conflicting dialog action directions. This is a partial static check. Dynamic styles and visual hierarchy need a rendered review.

Keep a row for each combination of route pattern, fixture, role, state, viewport and theme. Start from the route inventory and follow redirects to the destination. Record unreachable branches with their reason. Save matched screenshots and separate automated measurements from visual inspection. Never count an error boundary, a permission denial or an empty collection as coverage of a populated page. Include the original problem as a failing baseline whenever possible.

| Screen | Required scenarios when supported |
| --- | --- |
| Directory | First load, genuinely empty, populated with long labels, filter on, no matches, clear, search failure, retry, first and last visible rows |
| Editable list | Add first item, autocomplete open, keyboard selection, edit, selection on and off, filter, clear, remove last item, read-only |
| Form and overlay | Pristine, focused, invalid, submitting, failure with draft retained, success on a disposable fixture, Escape and focus return, short keyboard viewport |
| Navigation | First and nested screen, section menu open, drawer, back action, wide and collapsed sidebar, long title, safe-area and motion settings |
| Private document or portal | Loading, inactive link, valid link, long content, zoom, jump to a field, sticky footer and final reachable action |

Use `npm run design:inspect` with a separate output folder per state and theme. Run `node --test .agents/skills/protech-frontend/scripts/check-layout.test.mjs` for the WebKit and Chromium checks. `LAYOUT_SCREENSHOTS=1` retains transition screenshots in the Playwright output for `tests/e2e/layout-interactions.spec.ts`. Re-run affected states after a correction and carry any unreviewed states forward.

## Daily and on-demand UI review

Run daily in the dedicated Codex conversation or whenever Ben asks for a UI review. A named screen takes priority. Use the last successfully reviewed production SHA from the thread as the cursor. Retain unresolved routes on the next pass. If the cursor is absent, inspect the last 24 hours and any backlog. Never discard changes because a scheduled run was missed.

1. Fetch main and the demo branch. Run `node scripts/ui-review.mjs <reviewed-production-sha> origin/main` in the repository. Inspect added and modified routes, page imports, lazy modules, shared controls, styles and navigation. Follow shared changes to representative consumers. Include permission-specific, detail and nested routes. Run `node scripts/ui-surface-coverage.mjs` on the clean review tree. Check the [route inventory](surface-coverage.md), including URL guards, before regenerating with `--write`. The inventory verifies routing and shared wiring. Check actual browser behavior separately. Record uncovered pages and reasons. On demand, check requested screens even if the diff is empty.
2. Use a clean snapshot, local fixture accounts and disposable databases. Review live MCP discovery and applicable permissions. Never use real client actions as probes. Capture the unchanged version before editing. Record route, role, state, viewport, theme and fixture. Use synthetic data in screenshots.
3. Use a regular iPhone-sized WebKit viewport (402 × 874 CSS pixels) for primary phone screenshots. Cross-check a similar Android phone in Chromium (412 × 915). Show the Android pair when behavior differs. Skip mini and very small phones in routine visual reviews. Keep targeted regression tests, but do not redesign a screen solely for tiny widths. Check 820px tablet and 1440px desktop. Include touch, light and dark, reduced motion, long names and large amounts. Try opening, searching, filtering, clearing, tabbing, Escape, back, opening a detail and returning. Check the last row, keyboard, safe areas and sticky controls. Test dialogs and menus near screen edges. Use the same data for comparisons.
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

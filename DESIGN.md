# ProTech OS frontend design

Read this before adding or modifying a screen, component, stylesheet or responsive behavior. Use the [ProTech frontend skill](.agents/skills/protech-frontend/SKILL.md) for the render, inspect, repair and verify cycle. The [component guide](docs/design-system/README.md) covers variants and the daily review. Open the running app at `/design` for the actual controls.

## Decision and audience

Use one compact, Apple-informed web system. A technician checking a delivery on an iPhone needs an immediately visible status and next action. A coordinator comparing proposals on a laptop needs stable columns and many visible records. Both should recognize the same navigation, labels and actions. Keep React, TypeScript, Tailwind v4 and the existing accessible primitives in `client/src/components/ui` and `client/src/components/ds`. Use their keyboard behavior, variants and mobile presentation together. Avoid parallel kits, independent resets and per-page themes.

[Apple’s Layout guidance](https://developer.apple.com/design/human-interface-guidelines/layout) informs the reading order, alignment, grouping, disclosure, adaptive sizing and safe areas. Its numeric collection grids are for tvOS. The measurements below belong to ProTech. No universal web grid, CSS breakpoint or four-pixel scale is prescribed by Apple.

## Structure and visual hierarchy

1. Start with the shared shell. Reserve the top bar for app identity and global actions. On desktop, place every app’s section links beside the page title in the row below. Use `ModuleTabs` with `PageHeader` and `PageTools`. Keep the title and links at the leading edge, with search and actions at the trailing edge. If space runs short, let the links wrap below the title. Use the title menu on compact screens. Align the menu to a stable leading anchor even when a record title is long. Use a single back affordance on nested pages. Preserve back and drawer gestures.
2. Keep the current task visible. In a directory, place filters near the records, with a single row when labels fit. Give names a flexible track, let supporting details wrap, align amounts on the trailing edge with tabular figures and reserve space for status and actions. Do not let a shrinking search field squeeze the camera button. Move secondary operations into the existing overflow menu.
3. Align sibling text baselines, icon centers and row boundaries. Line up headings, controls and lists to the same inset. Indent only a child of the preceding item. Mirror logical edges for right-to-left text. Match keyboard order to visual order.
4. Group by proximity. Keep a label nearer its value than the next field. Use one hairline or a change in spacing to separate groups. Avoid nested cards, decorative gaps and a separate background for each row. Use a bounded reading column for prose. Let a table or drawing use available width.
5. Use the same shell and control roles on imported tools. Preserve dimensions that encode actual data, canvas coordinates, PDF/print fidelity, drawing tools and the authored appearance of customer documents. Keep exceptions local and explain what would break if removed.

## Adaptive grid

Choose layout from available **content** width and height. Deduct the sidebar, inspector, insets and gutters before deciding what fits. Tailwind viewport variants are starting points for the shell. Inside a sheet, card or split pane, use wrapping, intrinsic sizing or a container query so the same content works in a narrower space.

| Available viewport at default scale | ProTech rule |
| --- | --- |
| Below 640px | One reading column. Phone gutter `px-4`. Use list rows, stacked form groups and the shared floating search when relevant. Leave the last record reachable above it. |
| 640–767px, sm | Pair short related fields only when both labels, values and errors fit. Retain the compact shell. |
| 768–1023px, md | Existing shell transition at 768. Use two flexible tracks for suitable forms. Check tablet split views and keep touch actions reachable. Collapse to one track inside narrow panels. |
| 1024–1279px, lg | Use list and detail or a table with secondary columns when useful. Keep critical controls near the top of a resizable window. |
| 1280px and above, xl | Bound prose and center the content region where appropriate. Align its title to its own leading edge. Use extra width for comparisons or a relevant inspector. |

For a two-field group use `grid grid-cols-1 gap-3 md:grid-cols-2` only where the container fits. Prefer `min-w-0 flex-1` for variable text and `shrink-0` for fixed icon controls. Give repeatable grid cells equal tracks and gaps. Keep consistent function and selection through reflow. Short windows need reachable actions and scrollable content even when wide. Never depend on device name or orientation alone.

Use the shell safe-area and bar variables once. Extend decorative backgrounds to the edges while keeping controls clear of the camera housing, home indicator, keyboard and sticky bars. Preserve artwork proportions. Test keyboard opening and dismissal, drawer height and focused-field visibility. Avoid fixed full-screen heights that leave stale space after resizing.

## Tokens and components

Use semantic variants first. The runtime theme is in `client/src/index.css`, with control adapters in `client/src/components/ui`. The [token reference](docs/design-system/tokens.json) must agree with runtime. Update a shared role once and exercise its consumers. To vary one screen choose a supported variant. If a distinct role is justified, add it with a name, reference value, example and test before using it. Do not copy numerical declarations into pages.

| Role | Existing values at default scale | Use |
| --- | --- | --- |
| Rhythm | 4, 8, 12, 16, 20, 24, 32px | Tailwind steps 1, 2, 3, 4, 5, 6, 8. Use 1 for tightly linked lines, 2 for related controls, 3 for form groups, 4 for phone gutters, 5 inside standard panes, 6 or 8 between major sections only where needed. Avoid adding both parent gap and child margin. |
| Type | display 28/34 (compact 24/30 below 380px), title 20/26, pane title 17/22, heading 16/22, body 15/22, control 14/20, row 14/18, small 13/18, label 12/16 | Use the system face, semantic text classes and shared emphasis. Keep button, selector and search typography coordinated. Preserve phone editing at 16px or more and toolbar caption styles. Scale and wrap instead of clipping large text. |
| Shape | choice 8, inset menu row 10, surface 12, menu 14, multiline and pane 16, pill for single-line controls | The component owns its corners. Keep buttons, menus, fields and dialogs flat. Reserve optional glass for navigation and search, with solid fallbacks. |
| Controls | compact 32, standard 36, prominent 40, aligned row 44, special action 48, shell bar 56 plus safe area | Choose the kit size by role. Separate peer buttons share width, height, icon box, stroke and text metrics. Center their contents. Keep an icon-only action square. Extra hit area must not intercept a neighbor. |
| Color | canvas, surface, surface-sunk, ink, ink-muted, line, action-blue, action-label, ok, warn, danger | Use semantic pairs in both themes. White text and icons on ProTech sky #2BA5F7 in both themes. Include text or shape for status. Keep native validation, visible focus, forced colors and reduced motion. |

Use `text-control`, `text-pane-title`, `rounded-surface`, `rounded-menu`, `rounded-pane`, `size-icon` and `min-h-control-standard` in reusable primitives. Prefer the corresponding component on a page. The measurement check compares new literals to a Git base, including untracked frontend files. For unavoidable geometry only, explain the constraint in a same-line comment containing `design-exception: ` and a specific reason. The check catches common CSS, JSX and utility literals, so also inspect computed styles and inherited rules.

## Search actions and motion

Read the [motion plan](ANIMATIONS.md) before changing interaction feedback or transitions. The approved Safari Half speed profile is built into the shared controls. Do not multiply it again, add a local duration or animate a second page wrapper. Check at least one intermediate frame, cancellation, recovery and reduced motion. Keep the visible controls compact.

Use `SearchAddButton` from `@/components/ds/search-dock` for creating a record beside directory search. Pass an action-specific `label` for assistive technology and hover. Show only the centered plus on both phone and desktop. Keep unrelated camera, scan, save and upload actions distinct. The shared `SearchDock` in `PageTools` and `PilotHeader` restores the label when the search slot is absent. On phones the whole search row follows the sidebar continuously, including reversed swipes. Avoid independent hide rules for the drawer.

## Shared control rules

- Start with [the control guide](docs/design-system/README.md#shared-control-enforcement) and the working examples on `/design#ds-kit`. Use `Button` for commands, `Input`, `Textarea` and `ReplyField` for editing, `Checkbox`, `Switch` and `RadioGroup` for choices. Use `Card`, `GroupSection` and `Table` for repeated content. A domain wrapper can connect data and events to these controls.
- Use `ChoiceField` when a form needs a select element. It owns the browser field and opens the same flat list as `Select`. Commands use `DropdownMenu`. One trailing check identifies the chosen row in either menu. Keep meaningful leading icons for navigation.
- Choose a variant by purpose. Use `Button surface` for actions inside content, `DisclosureSummary` for native expandable sections, `Segmented` for a single filter value and `Tabs` for a set of panels. Use shared compact density when space is limited. Keep selection and focus cues visible on a single row without clipping its text. Keep icon-only sizing off controls with visible labels.
- On document and diagram screens, use shared controls for navigation, menus, editing and overlays. Keep printed geometry, positioned annotations, canvas coordinates and scroll anchoring independent of the control layout. Exercise the tool on a populated document before and after migrating it.
- Run `npm run controls:check` while editing and `npm run check` before release. Use `npm run controls:prune` when removing an old exception. Review the reduction and commit it with the migration. Do not add allowances to make new page styles pass.
- Check a real open menu, a form submission against local fixtures, the closed state after Escape and focus return. Verify that compact controls retain their row count and every icon action remains square. Test keyboard-only navigation, including disabled choices.

## Joined controls, separate choices and primary actions

- Joined text segments size to their own label, icons and count. Use the shared choice track with four spacing units (16 px) on each side of every label and a common height. Use three units (12 px) in narrow containers below 20 rem or phone viewports below 350 px. Below 17 and 16 rem of container width, step down to two and one units respectively to accommodate enlarged text. Keep these insets in the shared track so individual apps inherit changes. The highlight travels and resizes without moving the labels. Keep icon-only switches square and separate filter buttons equal in width. Check both ends of the slide and the reduced-motion state.
- Use the shared `Segmented` or `Tabs` for switches and panels. For separate choices, use `peerRow` from `client/src/components/ui/peer-row.ts`. Size separate buttons to the longest label or divide the available space evenly. Keep every choice the same size through selection, including the last line of a grid. Center each icon and label as one unit. Avoid stretching a pair of short commands across an entire dialog.
- Below 768px, count choices **before** moving a reset. Keep two or three joined. Use the shared `Segmented` for filters, `Tabs` for panels and `BoardStageTabs` for boards. For four or more choices, use separate equal buttons with a transparent space between them and a soft blue selected state. No highlight travels between separate buttons.
- **C · All and stages.** Use the value `all` for the reset. For a directory scope like Photos, set `allPlacement="inline"` so All remains a peer and counts toward the four visible choices. Keep the folder count with the list description. Put the original All control and its count in a compact summary above the peers. A Total that clears the status filter follows the same rule. Reuse the summary line for existing context through `mobileSummary`. Three remaining peers stay separate. For custom counts or navigation links, use `ChoiceItems` inside `pt-choices` with the reset index. Never infer a reset from displayed text or duplicate a control.
- **B · Stages only.** Keep four stages in one equal row with 8px outer gutters on standard phone pages and the shared choice radius.
- **A · Overflow.** After moving All, show up to four equal buttons in full. With five or more peers, fade only the edge of the next or previous button where more choices remain. Leave All and its summary stationary. Swiping browses and snaps to a button without selecting or triggering app navigation. Tapping selects. Reveal a clipped selection without shifting an already visible button. Use short phone labels with full accessible names when needed. Keep the desktop layout from 768px up. Check both ends, keyboard focus, label clearance, the first visible records and the 767/768px transition, plus 402 and 412px widths.
- Full labels come first. Allow compact wrapping, responsive labels with complete accessible names, or a scrollable selection strip for genuinely long lists. Preserve the first visible records. Keep icon-only controls square. Different roles such as search, a main action and a more menu retain their own sizes.
- Primary buttons, floating actions and links presented as buttons use `--action-blue` from `--brand-sky` and flat white `--action-label`. Never add text shadows to button labels, including on hover, focus or press. Keep secondary, text and destructive actions distinct. White on sky measures 2.68:1, below the normal text target of 4.5:1. Honor increased contrast with `--action-contrast` (#096BB4, 5.56:1) and respect forced colors.
- The proposal total is a floating navigation control to the signing step. Align the dark glass pill at the lower right with Project Total above the amount and a cream `proposal-review` button. Use an opaque fallback for reduced transparency. Keep the final signing action blue. Keep text legible while scrolling, reserve clearance for keyboard focus and hide the control during signing.
- Test equal padding and height for joined segments and equal width and height for separate buttons within one CSS pixel on the actual clickable elements at 402, 412, 820 and 1440 px. Check text zoom, clipping, spacing, active indicators and record count. Include the short, long, empty, disabled and selected cases.

## Composing compact screens

Start with the working examples in `/design#ds-kit`. Use the same patterns for an empty collection, a single item and a long list. Allow controls to disappear without collapsing the space between the remaining groups.

| Intent | Shared pattern | Rule |
| --- | --- | --- |
| Related lines or controls | `LayoutStack` or `LayoutRow` from `@/components/ui/layout-stack` | `tight` uses 4px, `related` 8px, `group` 12px and `section` 16px. The parent owns the gap. Keep sibling margins off. |
| Commands and selectors | `LayoutRow` | Defaults to `related` and wraps. Reserve `wrap={false}` for a measured row with a flexible track. Keep actions reachable when labels grow. |
| Sections and form groups | `LayoutStack`, `FieldStack` | Stacks default to `group`. Each field owns its label, description and validation. A direct page header defers its bottom margin to the stack. |
| Directory search | `PageTools` or `PilotHeader` + `SearchField inToolbar` | One host owns the surface. Keep sibling actions outside it. Give the field a specific accessible name. |
| Lookup while editing | `SearchField` + `SuggestionMenu` | The standalone field owns its surface. Preserve combobox roles, arrow keys, text composition, pending and error feedback. Use one visible search at a time for competing lookups in a small group. |
| Editable list | `LayoutStack space="related"` | Order tools, optional selection, then content. When no records exist, prioritize adding. A filter can stay visible if it reaches other records, dates or folders. Never hide the action needed to leave a filtered view. |
| Empty collection | `EmptyState` | Use a brief next step. Inside a pane choose `density="compact"`. When a query or filter caused the empty result supply `onClearFilter`. Keep loading, access denial, and failure distinguishable. |
| Summary and totals | `StatLine` and the shared peer rows | Four metrics can use `wrap="narrow"` for two equal pairs in a narrow pane. Check long values before choosing a one-line layout. |
| Dialog commands | `DialogFooter` | Use `layout="compact"` for short actions that can share a wrapping row. The default stacks longer actions on phones. Do not force full-width buttons into one row. |
| Floating controls | `PageTools`, shared FAB or document navigation | Keep the final row and focused field reachable above the actual footer and keyboard. Check the focus destination at short heights and after zoom. |

Existing canvas, document and media tools can own their geometry. Use shared layout around their controls. Keep dark media surfaces, drag targets, keyboard navigation and screen-reader labels intact.

## Required evidence

Before editing, identify actual routes, roles and states, including menu portals and shared consumers. Capture the baseline with synthetic data. For a new page record that it has no previous render. After editing capture the running page, open the images, compare first visible results, row count, alignment, whitespace, hierarchy and mobile reflow. Inspect errors, large text, long values, dark and light themes, keyboard and touch. Exercise controls and inspect intermediate motion. Repair verified defects at their source and repeat until resolved. Report inaccessible states as pending. A build, inventory, lint result or image of the component gallery alone cannot establish page coverage. Include matched labeled screenshots inline in chat.

## Settings navigation

Keep Settings categories and search visible beside the selected panel on desktop, including nested editors. Highlight the current category and its active destination. On phones show the category list first, then use the title menu and one back action. Group personal choices separately from work and administration. Distinguish settings saved on the device from changes affecting the whole team. Use the role-filtered directory for search and navigation. Open existing editors only after selection, with their original permission and save checks.

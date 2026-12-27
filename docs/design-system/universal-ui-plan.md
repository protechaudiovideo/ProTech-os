# ProTech OS universal UI plan and maintenance guide

December 25, 2026 · Field and navigation baseline 607a821b953fcd8feefe5b1c5f8bf79426a04aef

## What Ben can change

Open [/design](https://os.protechaudiovideo.com/design) with the existing staff permission. The catalog shows production components. In its style preview, change the contrast switch and watch both the invoice and proposal examples. Then choose Neutral for Proposal alone. Reset and compare again. In Cards, choose Standard, Inset or Quiet. These controls change the examples only. They never submit a payment, persist a company setting or change another person's screen.

| Requested change | Place to edit | What changes with it | Verification |
| --- | --- | --- | --- |
| Change every standard primary button | --action-blue and --action-label in components/ui/clear-control.css | Default Button and bridged primary actions | Sample invoice and proposal, real authenticated action, customer action, high contrast |
| Change just a single action | The Button variant at the call site | Only that action, including its interaction states | Check nearby primary, cancel, disabled and destructive actions |
| Change every ordinary card | cardSurfaces.standard in components/ui/surfaces.ts | Card, listSurface, groupedRows and consumers | Density of a long list, a form and a table, with and without separators |
| Reduce emphasis on a local group | Card variant="quiet" or "inset" | Only that group | Keep the label, divider and interaction semantics |
| Change the active sliding pill | choiceTrack, choiceMarker and choiceLabel in components/ui/collection-styles.ts | Segmented filters and TabsList panels | Midflight reversal in Contracts and Accounting, tap sort twice in Snap AV |
| Change one-line text fields everywhere | `fieldClass` in components/ui/kit-styles.ts plus `--control-face`, `--control-pill` and `--control-text` in components/ui/clear-control.css | Input, kit dropdowns, native select adapters and standard replies | Compare /design, an unsent Inbox answer, a staff setting and a customer form |
| Change how a user sends a reply | components/ui/reply-field.tsx | Standard one-line replies, including the Inbox and interactive catalog | Verify empty, draft, Enter, pending, rejection and retry with fake requests |
| Change a label or hint gap | components/ui/kit-styles.ts and field-stack.tsx | FieldStack, kit form items and labeled native adapters | Check text, a native picker and a validation message |
| Change the drawer and desktop sidebar | shell/AppDirectory.tsx and shell/navigation.css | Directory rows, selected state, category headings, icon rail and profile row | See the [app directory checklist](README.md#app-directory-and-account-controls). Include keyboard dismissal and low access |
| Change status treatment | components/ds/status-badge.tsx and components/ui/badge.tsx | Shared customer and staff status presentations | Short, long and localized labels, color independence and total row height |

Paths in this guide start at client/src unless marked otherwise. The versioned code is the source of truth. The catalog imports that code. No second database holds rendered HTML or arbitrary CSS. Shipping a global change follows the existing release and rollback process. A live theme editor would require separate decisions about permissions, validation, persistence, undo and accessibility.

## Working rules

1. Decide what the control does before choosing its appearance. A filter changes a collection. A tab selects a panel. A menu contains commands. A select changes a value. A disclosure expands content in place. Use the correct underlying keyboard and screen reader behavior even when controls look similar.
2. Start in the catalog. If an example fits, import the component directly. If the layout needs a second treatment, use a named variant. A new shared variant needs a repeatable use, a catalog example, narrow and wide tests and a description of what stays invariant.
3. Keep data queries, business permissions, saving, navigation destinations and analytics in the calling page. Give shared controls the current value, allowed choices and callbacks. Preserve stable keys, accessible labels and link semantics. Avoid a second button inside a link.
4. A page owns arrangement, maximum width and content. It must not silently redefine all descendant buttons or hardcode a private copy of the standard font, motion, menu shadow or radius.
5. When a workflow requires a specialist interaction, share surrounding chrome and standard actions first. Record why the specialized part exists, where its boundary ends, the input devices it supports and the regression test. Reconsider the exception when its behavior changes.

## Visual contract

- Use the device system font. Standard controls, search hints, trigger labels and options use 14px with a 20px line box. Preserve text input focus at a readable phone editing size. Reserve larger weights and sizes for titles and financial totals. Keep identifiers and intentionally aligned figures distinct.
- Preserve compact dimensions. Use existing 32, 36 and 40px button sizes. Increase unobstructed hit area separately if required. Review visible row counts, first result position and bottom clearance together.
- Use one primary action per decision. Keep a white label on blue. The action fill follows ProTech sky #2BA5F7. White on this fill measures 2.68:1. Increased contrast switches to #096BB4 for 5.56:1. Respect stronger contrast preferences, forced colors, visible keyboard focus and reduced motion.
- Flat buttons, fields, menu sheets and dialogs keep underlying content from competing with labels. Reserve the glass renderer for navigation and search. The bottom search floats over content without a painted strip or shadow across the screen. An adjacent action must obscure records behind its own shape.
- Put the app name and page title on the left. Keep desktop actions and search together on the right. On mobile make the page picker open from a consistent anchor, keep the back arrow with its heading and expose one route back. Use the existing edge gesture and preserve browser history, sheet dismissal and horizontal canvas interactions.
- A stack has a persistent label, 6px to the control and 4px to supporting text. Associate errors and help by id. Align row actions to the whole row. A secondary line must not collide with the next divider. Avoid two full rows of section buttons on a phone.
- Equal choices share width, height, icon size and centered labels. Use peerRow for separate controls. A compact group can fit its largest label, or divide the available width evenly.
- For a short choice use Segmented. Choose compact or icon variants only where the interaction warrants them. Tabs has matching travel but distinct tab semantics. SectionTabs adapts a multi-panel form to SectionPicker in a narrow container. Keep a single source for the selected value and unsaved draft. On WebKit release a closed section menu immediately so the next tap can open a fresh one.
- Keep visible status labels whole. Give them a dedicated space beside a title or their own line. Let secondary metadata wrap first. Never truncate a payable total, due date, required instruction or approval state to make a page pass a width check.

## Implementation checklist

| Workstream | Code or workflow | Acceptance condition |
| --- | --- | --- |
| Foundation | UI Button, Select, Switch, dropdown-menu, field-stack, form, card, table and shared CSS | One font scale and interaction treatment, white switch thumb, destructive intent preserved, no backdrop through floating action |
| Signed-in shell | AppDirectory, AppsPanel, SidebarTools and AppShell | Drawer and desktop share destinations and section markup. Test folded groups, last link, keyboard return, CRM visibility and fallback navigation |
| Standard fields | Input, Textarea, ReplyField, FieldStack, nativeSelectClass and wrappers | Enter a long reply, recover a rejected request, hear a field name, change an option and verify at phone and desktop widths |
| Catalog | pages/design.tsx and pages/design/catalog.tsx | Use the same production components for global preview, single replacement, reset, disclosure, selector and card demonstrations |
| Service and money | Contracts, invoice detail, QuickBooks connection, sync log, balances | Date labels read naturally. Setup guidance stays readable. Filter and sort direction work. Each amount appears once per row. No change to invoice calculation or payment authorization |
| Admin | Automations, Roles, Users, Integration Health, disclosure summaries and form groups | Role counts clear dividers, role selects clear indicators, switch states work by keyboard, disabled permissions remain disabled |
| Auto SMS | Settings, Dashboard and Templates | All six sections reachable, draft survives panel changes, configured mode and hint have distinct space, saved notification leaves navigation usable |
| Sales | Opportunities, historical details, quote editor, quoting fields and section selection | Section switch opens and closes, grouping, editing and keyboard reorder work, filtering preserves totals and drafts |
| Client surfaces | Pay invoice, portal home, change order and proposal page | Partly paid fits on one line. Company, project and amounts retain their hierarchy. No modification to printed or signed documents |
| Imported modules | Staging, reservations, Package Track, time clock and jobs | Use common controls where semantics match. Preserve scanning, pull confirmation, package lists, photo review, calendar and job navigation |
| Specialist tools | Calculator, rack builder and layout inspector | Surrounding controls fit. Leave drag handles, rendering, canvas geometry and calculation engines intact |
| Route failures | Inventory, time clock, jobs, Auto SMS and Package Track fallback pages | Theme-aware shared empty state with a return path. No internal router instructions |
| Enforcement | scripts/ui-surface-coverage.mjs, scripts/ui-controls.mjs, npm run check | Fail if the route inventory drifts or a file grows a tracked local control family without review |

## Coverage register and limits

The [route inventory](surface-coverage.md) records 175 staff entries, one editor, two portal entries, 20 standalone entries, 18 nested mounts and 40 redirects. A mount groups child pages. A redirect is tested through its destination. Query strings, role-specific data, runtime errors and arbitrary IDs can produce extra states. The inventory also lists nine unlinked modules. Determine whether each is intentionally retained before removing any code.

The [component inventory](component-inventory.md) is generated from the live entry graph. The scanner now inspects raw text fields inside shared wrappers too. It rejects ordinary private input markup, search, selects, textareas, missing shared styles and detected local font, fill or corner overrides. Rewriting the counts cannot approve a bypass. See the [field contracts](README.md#field-selection-and-reuse) for standard controls and the four approved native editor sites.

The remaining native buttons include row links, custom icon grids, canvas controls, table headings and editing gestures. An individual native button is not a page. A source count does not prove visual consistency or whether an overlay can receive a tap. Test layer order and motion with the rendered app, then identify any confirmed mismatch by route and state.

### Acceptance checks for actions, fields and pickers

| Family | Exercise | Expected result |
| --- | --- | --- |
| `Input`, `ReplyField`, `Textarea` | Enter a draft, expand a long item, collapse it, simulate a rejected answer and retry. | Standard single-line capsule stays aligned to Send. Whitespace alone cannot send. A failed send keeps the draft. Long notes and code fields retain their named variants. |
| Inline actions | Compare the link on `/design#ds-buttons` with the actions in Inbox, Photos, Timeclock and CRM. Use Enter and test a long label. | One target, 14px shared type and visible focus. Text can wrap without clipping. A secondary action must never cover its neighbor. |
| Client suggestions | Search by a partial name. Select the second record, reopen, press Enter, then reopen and use Escape twice. | The selection sticks, the first Escape closes results, and the second closes the dialog. Role-specific detail stays local to the caller. |
| Native choices | Test unchecked, checked and indeterminate states in a room selection and in bulk editing. Test a disabled row and Space. | The active choice uses the kit accent. A mixed state cannot be mistaken for a completed selection. Leave the browser in control of forced colors. |
| Saved designs | Open, cancel deletion, retry after an isolated 409, confirm and reopen. Test read-only permissions and double taps. | The record survives the error. Cancel sits under the initial trash icon during confirmation. Only the successful request removes the row. |
| Location filter | Select a location, narrow to 320px, reload with a long or unavailable name, and remove the filter. | Show the readable name or a neutral label. The query retains its location ID. Clearing restores the list. |
| Save conflicts | Use two local editors. Load the other version, then repeat with Keep mine at 320px, 393px, landscape, tablet and desktop. | Neither action overlaps the warning. The message uses the available reading width, the controls remain together and the plan stays visible. |
| Package photos | Try the top corner on touch, Cancel, immediate Escape and explicit confirmation on sample photos. | The thumbnail always previews. Escape dismisses just the confirmation. Detaching a photo keeps the underlying file. |
| Alerts and recovery | Deny camera permission in a fixture and try Retry. Dismiss a sample toast without hovering. | The relevant action remains visible, has an accessible name and works by touch or keyboard. |

Run the source check before refreshing any counts. It rejects known private field overrides, checkbox or radio accent overrides, detected hover-only actions and unnamed icon buttons, including those in shared wrappers. A class built at runtime, parent CSS, spread props, contracted labels on wrappers and alternate render branches can still escape the scan. Use live examples, populated records, empty or restricted states and the checks above. Record the observed behavior separately from counts.

### Verify a shared action in context

1. **Trace the rendered control.** Start from the role, accessible name, active state and enclosing panel. Record the page, data needed to reveal it and component path. Inspect the shared definition and computed styles. The shared component can itself be out of date. A shared import alone earns no visual pass.
2. **Choose the common control.** Use an inline Button for ordinary text actions, a standard Button for form commands, ClientResult for client suggestions, or a one-stop RadioGroup for a single choice. Domain rows keep their data. A visible name and its status belong in the same hit area when they trigger the same action. Keep independent commands separate.
3. **Prove what remained unchanged.** Fill the editor, Tab to Clear, press Escape and leave the whole editor. Count attempted writes in each case. Repeat with a pointer and a keyboard. Check disabled, pending and locked states. A canceled action produces zero writes. An accepted action runs once. A revision conflict shows one recovery action and never replays a command automatically.
4. **Test transient controls.** Exercise a delayed job search, a query with no matches and a failed request. A stale result cannot replace a newer query. Dismiss the innermost overlay first. Hide the photo toolbar, resume with Tab and confirm that keyboard focus stays visible. With an upload failure and notification open together, verify the center of every retry and remove button is reachable.
5. **Preserve custom geometry.** Test a placed signing field against the page coordinates at every offered zoom. Verify the next required field scrolls into view and no surrounding page begins scrolling sideways. Keep camera hit targets, floor plan gestures, camera permission states, wall display density and inventory scanning separately testable.
6. **Keep proof attached to the decision.** Save matched images and measured row counts for the same route, state, theme and width. Re-run the field and control inventory. Plain Retry, Try again, More and Less commands must use the shared component. Custom radio groups need keyboard handling. The static check cannot prove runtime behavior or find every composed control. Test the actual interactions and review the exceptions by source location.

### How to clear the remaining queue

1. Run `node scripts/ui-surface-coverage.mjs --list-controls`. Group by file, then by control family. For each candidate record the route, role, state, keyboard expectation, duplicate style or special behavior and nearest existing component.
2. Prioritize shared headers, overlays, finance and public actions, then high-use forms, pickers and ordinary row actions. Inspect specialist controls last. Replace the smallest complete family at once, remove obsolete styles and rerun its behavior checks before moving on.
3. For a deliberate exception, name the interaction and test it in place. For example, a drag handle needs pointer capture, a heading button may sort a table, and the scanner must retain keyboard focus. A different color alone does not justify a new component.
4. After review, regenerate the control baseline with `node scripts/ui-surface-coverage.mjs --write-components`. Inspect every changed count. Route changes separately use `--write`. Never regenerate either simply to clear a failing check.
5. Record outstanding items with the route and state, observed symptom, expected result and evidence still needed. Carry them into the next review even when that page was untouched.

### Find fields that arrive indirectly

1. Start with the source graph. Check raw HTML, library-rendered fields, editable areas, scripts that create controls, and browser prompts. Check imports and aliases too. A count of `Input` imports cannot identify each of these. Keep the guard tests for browser prompts and the actual shared child of `CommandPrimitive.Input` in `scripts/ui-controls.test.mjs`.
2. Open the control in context. In Projects, test room, pickup and delivery choices after reopening an item. In Photos, try a name, a numeric ID and an empty result. Confirm the active option, clear it and verify the original results return. Keep the popover anchored to the filter row when Clear appears. Check the closing animation on WebKit.
3. For short answers, try the local example in the design library, then the real action with intercepted writes. A note can be optional, but confirming it is always intentional. In the change order, milestone and service plan dialogs, exercise Cancel, Escape, close and outside dismissal with a draft. Expect zero submissions. Confirm a blank and a filled note separately, expecting exactly one request per confirmation. Never run this test against customer data.
4. In Package Track, save a custom storage location, choose Custom again, change the text, cancel, and reopen. The last saved value should remain. Reopen KGEAR Save As from the menu. Test an invoice void with two and three trimmed characters and a clipboard failure on both pay-link buttons. A selected, read-only URL is the copy fallback.
5. Include invalid and role-limited routes in the real signed-in shell. Follow the recovery link, then verify that a normal invoice page has no duplicate back links. In Job settings open a wrapped heading, close it and operate its separate switch. Check announcement names and disabled dependencies on Notifications.
6. Keep a matched view of the old trigger when the operating system owns the previous prompt. Label the state change. A native browser dialog is outside a page screenshot. Compare row density in equivalent states and test focus in the open overlay.

The focused browser regressions live in `shared-fields`, `project-materials`, `decline-dialog`, `service-guide`, `protrack-layout`, `kgear`, `module-recovery` and `today` under `tests/e2e`. Preserve existing permissions, approval rules, server-side validation and MCP operations when changing presentation.

### Regression cases for compact layouts

| Screen | Reproduce the state | Pass condition |
| --- | --- | --- |
| Speaker and amp calculator | Open specifications, change the selected model, then finish the first request after the second. Try 320px, full phone, tablet and desktop widths. | The current model supplies the values, the popover fits, and its body scrolls to the datasheet. Escape closes it and returns focus. |
| Floor Plans | Place two points. Focus Undo and press Enter. Repeat with Stop and with a canvas shortcut. Open both tablet panels and compare with view-only access. | Undo removes a point and Stop cancels. Neither saves a cable. The canvas shortcut can still finish a draft. There is no one-item switcher for viewers. |
| Photos in a client record | Choose All jobs, a very long job name, and No job. Test both kinds of motion and read-only permissions. | On phones, four or more options have individual fills and no traveling marker. Joined groups slide only when motion is enabled. Counts, job filtering and the first photo position remain stable. Long strips scroll inside their container. |
| Customer link | Open a list with an unbroken proposal title next to a multiword status. Use Tab, select the document and go back. | The title, version, amount and status wrap inside their own columns. The public page retains its branding. |
| Settings | Type a search with no matches. Activate Clear with touch or keyboard and type a second query. | The controlled input empties and keeps focus without a second tap. |
| Rack Builder | Check a warning with a valid device, a stale device reference and a wiring issue. | Only actionable items take focus. Selecting an item reveals the correct placement or wiring view. Advisory text stays readable. |

## Verification and release

- Begin with `node scripts/ui-review.mjs <previous-reviewed-production-sha> origin/main` from the repository, a clean baseline and a separate candidate. Save each comparison under the same route key, role, record, theme, viewport and scroll position. Use disposable local records and disable outbound services.
- The broad visual pass has 246 named states at 393×852 in iPhone WebKit emulation and 1440×900 in desktop Chromium. Each has baseline and candidate frames. These are samples, including dialogs, restricted routes and fallbacks. They do not prove every data branch or physical device was exercised.
- Compare overflow, clipped text, accidental stacking, hit targets, visible records and the space before the first row. Open flagged images at full size. An intentionally collapsed sidebar, offscreen scroll container or skeleton may produce a misleading metric. Look separately for duplicated labels, awkward wrapping, missing glyphs and obscured content.
- For interactive changes, test 320 and 820px where controls change layout. Check both themes on representative screens. Exercise keyboard Tab, Enter and Escape, rapid reversal, reduced motion, long strings and disabled access. Static captures cannot establish whether motion or focus works.
- Run `npm run check`, `node --test scripts/ui-controls.test.mjs`, permission tests and the affected browser specs. Include design-catalog, shared-fields, sidebar-tools, opportunity-picker, origin-saved-designs, protrack-photo-gallery, imported-staff-controls, intake-dialog-focus, universal-controls, shared-selection, ui-policy, Auto SMS, quote-grid and the impacted imported workflows. Keep separate databases or distinct records for repeated role fixtures.
- Recheck the affected pages after a correction. Avoid repeated full cloud builds while choosing visuals. Provide inline, labeled comparisons, the matched gallery, failed checks and unresolved states. Do not record unverified states as passed.
- Compare the scoped patch against current demo and production. Exclude all unrelated payment, provider, migration and fixture changes. Inspect any overlapping file separately and verify both branch-specific versions. Require the existing demo, release and live revision checks. A local build or successful push alone is insufficient.
- For rollback, isolate the introduced delta, review intervening changes, revert the affected family and its tests together and run the same scoped pipeline. A local swap should be reverted at its call site. Never replace a whole branch to undo a control.
- On each daily or requested review, use the last verified production revision as the cursor. Save the new revision only after verifying it and recording unresolved routes. No extra recurring task is required for this migration.

# BottomTabBar

The main phone bar shows up to four tabs, depending on access.

### Motion

The Apps drawer fades floating controls in proportion to the swipe. Reversing or canceling the gesture restores them. On a direct app change, the current bar slides down before the next bar rises. Choosing an app from the open drawer skips the exit because the old bar has already faded out. Changing sections within an app keeps the bar stationary. Reduce Motion skips the slides.

Use `BarFrame` for navigation and put `data-floating-bar` on the visible container of a standalone search or action bar. Use `data-phone-tools` for a mobile editor toolbar that already reserves its own space. Mark one element per bar so nested controls move together. The shared shell handles the transitions.

### Layout

- Today, Projects, Track and Clock. The package icon labeled Track opens Package Track. Inbox stays in the side panel and appears in the bar only for people with Inbox access who cannot open Package Track.
- Swipe in from the left edge or use the header menu to open the full app directory. Existing links to `/more` still work. Pages without a matching tab leave the bar unselected.
- Icon 20px over an 11px label (D-50; it was 22px over 12px). The current tab is `brand-ink` on a `brand-soft` capsule, the others `ink` (on glass, `ink-muted` would fall under 4.5:1 over some content). A red count dot only for things that need action.
- The floating + button (56px, `brand`, tinted glass that holds still, so buttons passing under it never melt into it) sits above the bar on list pages and does the page's main "new" action (Add package, New job, Take photo).
- **Glass (D-46).** A 56px pill of clear Liquid Glass (60px before D-50) floating 8px above the bottom edge (above the iPhone home bar), 16px in from the sides, as in iOS 26; the page scrolls on behind it. The capsule of the current tab travels to a newly chosen tab as a lens. The pill is tinted 72% in the surface colour so the labels keep 4.5:1; only the pill takes taps. The bar never scrolls away.
- **Inside an app (D-50)** the bar morphs into that app's sections (from its shared `ModuleTabs`) across the bar's full width, with the app's overflow and rarely used pages behind the last item, always labelled "More" with the ellipsis. Six places at most, More included, fewer when a label would be cut short (never an ellipsis in the bar). There is no button in front any more (D-51: Ben asked for the grid button to go and the room to become one more section); from inside an app, the side panel (left-edge swipe or the header's menu button) is the way to another app. OS pages (Today, Inbox, Apps, notifications, account, /design) keep the OS tabs. Dialogs, sheets, viewers and the side panel cover the bar (it steps aside while one is open).
- Module-specific floating bars (ProTrack's Active/Processed pill, Inventory's add/search/select bar) are the bar's accessory: 8px above it (`--shell-accessory-bottom`), as iOS 26's bottom accessory.

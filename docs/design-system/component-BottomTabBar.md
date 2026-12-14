# BottomTabBar

Phone navigation: five tabs at the bottom, replacing the slide-out menu as the way people move around.

- Default tabs: Today, Jobs, Packages, Clock, More. "More" opens the full module list (Customers, Proposals, Inventory, Payments, Admin…). Tabs can differ by role: Ben's third tab is Inbox, a technician's is Packages.
- Icon 22px over an 11px label; the current tab is `brand`, others `ink-muted`. A red count dot only for things that need action.
- The floating + button (56px, `brand`) sits above the bar on list pages and does the page's main "new" action (Add package, New job, Take photo).
- Height `bar` plus the iPhone safe area; the bar never scrolls away.
- Module-specific floating bars (ProTrack's Active/Processed pill, Inventory's floating nav) are retired in favour of this bar and a Segmented control.

# BottomTabBar

Phone navigation: five tabs at the bottom, replacing the slide-out menu as the way people move around.

- Default tabs: Today, Jobs, Packages, Clock, More. "More" opens the full module list (Customers, Proposals, Inventory, Payments, Admin…). Tabs can differ by role: Ben's third tab is Inbox, a technician's is Packages.
- Icon 22px over a 12px label. The current tab is `brand-ink` on a `brand-soft` capsule, the others `ink` (on glass, `ink-muted` would fall under 4.5:1 over some content). A red count dot only for things that need action.
- The floating + button (56px, `brand`, tinted glass that holds still, so buttons passing under it never melt into it) sits above the bar on list pages and does the page's main "new" action (Add package, New job, Take photo).
- **Glass (D-46).** A 60px pill of clear Liquid Glass floating 8px above the bottom edge (above the iPhone home bar), 16px in from the sides, as in iOS 26; the page scrolls on behind it. The capsule of the current tab travels to a newly chosen tab as a lens. The pill is tinted 72% in the surface colour so the labels keep 4.5:1; only the pill takes taps. The bar never scrolls away.
- Module-specific floating bars (ProTrack's Active/Processed pill, Inventory's floating nav) are retired in favour of this bar and a Segmented control.

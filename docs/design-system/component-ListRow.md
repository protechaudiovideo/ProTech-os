# ListRow

The one row used for every list on a phone: packages, jobs, customers, items, invoices, time entries.

- Layout: lead icon (36px, tinted by status) · title (one line, ellipsis) over a meta line (13px, `ink-muted`) · one badge or an amount · chevron.
- The whole row is the tap target and opens the detail screen; edits happen there, not inline (no pencils, copy buttons or selects inside the row on phones).
- Title is the thing's own name ("Sonos Amp (2)", "Smith residence"), never an ID. IDs, carriers and dates go in the meta line, separated by " · ".
- Money and tracking numbers use the `figure` style (tabular, mono).
- Rows sit in a `pt-list` group (surface, `line` hairlines, `radius-md`); groups get a small title above them ("Arriving today", "Delivered").
- Swipe actions are not used: they are invisible. Bulk actions come from a "Select" button in the page header.
- **No glass (D-46).** Rows are content: they stay solid, and nothing inside a `ListGroup` (or a table row) is drawn as glass, so a long list scrolls as fast as before.

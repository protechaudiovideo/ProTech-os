# IconButton

A small icon-only action inside a row or a header: copy, rename, more.

- Use the 12px `EditIcon` for edit and rename. Other inline icons use the shared 16px glyph. IconButton delegates to `Button variant="ghost" size="sm" iconOnly="always"`, with a muted color and a compact 32px square. The danger tone uses the destructive color.
- Always has an `aria-label` saying the action ("Copy tracking number").
- Never the only way to do something important: the row's detail screen also offers it.
- Not for primary actions: those are Buttons.

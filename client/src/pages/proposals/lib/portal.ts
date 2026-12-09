/**
 * Dialogs, menus and the search palette render outside the page tree (portals). In ProTech OS they go into
 * one .fl-root element on <body>, so Fieldline's scoped styles and tokens still apply to them.
 */
export function portalContainer(): HTMLElement {
  let el = document.getElementById('fl-portal');
  if (!el) {
    el = document.createElement('div');
    el.id = 'fl-portal';
    el.className = 'fl-root fl-portal';
    document.body.appendChild(el);
  }
  return el;
}

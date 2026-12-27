// Inventory's marker is inside its fixed frame. Manuals uses display:contents
// outside edit mode, so animate the button only when its wrapper has no box.
const bars = '.pilot-dock, [data-shell-bar], [data-floating-bar]:not(.contents), [data-phone-tools], [data-floating-bar].contents [data-floating-action]';

/** The panel already tracks the finger and calculates its own settling curve.
 * Keep style writes local to a few controls, with no layout reads on touchmove. */
export function drawerFade() {
  const targets = () => document.querySelectorAll<HTMLElement>(bars + ', [data-testid="fab-outlet"]');
  let nodes = targets();
  return {
    draw(amount: number) {
      for (const node of nodes) {
        node.style.setProperty('--drawer-bar-opacity', String(1 - amount));
        node.toggleAttribute('data-bar-hidden', amount === 1);
      }
    },
    settle(duration: number, easing: string) {
      // A route or role change can replace a toolbar while the panel is up.
      // Refresh on release only. Never query the document in a drag frame.
      nodes = targets();
      for (const node of nodes) {
        node.style.setProperty('--drawer-bar-timing', duration ? `${duration}ms ${easing}` : '0s');
      }
    },
    clear() {
      for (const node of nodes) {
        node.style.removeProperty('--drawer-bar-opacity');
        node.style.removeProperty('--drawer-bar-timing');
        node.removeAttribute('data-bar-hidden');
      }
    },
  };
}

import { useRef } from 'react';

/**
 * A controlled dialog often lives outside the row or button that opened it.
 * Radix can restore its own Trigger. When there isn't one, keep the keyboard
 * user's place without reopening an input keyboard or stealing a new focus.
 */
export function useDialogReturnFocus() {
  const opener = useRef<HTMLElement | null>(null);

  function remember() {
    const active = document.activeElement;
    opener.current = active instanceof HTMLElement && active.matches('button, a[href], summary, [role="button"]')
      ? active
      : null;
  }

  function restore() {
    const target = opener.current;
    opener.current = null;
    if (!target) return;
    // Give a registered trigger or a transition into another dialog priority.
    queueMicrotask(() => {
      if (document.activeElement !== document.body || !target.isConnected) return;
      if (target.closest('[inert], [hidden], [aria-hidden="true"], [aria-disabled="true"]') ||
          target.matches(':disabled') || !target.getClientRects().length) return;
      target.focus({ preventScroll: true });
    });
  }

  return { remember, restore };
}

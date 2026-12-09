import { useEffect, useRef } from 'react';

/**
 * Warns before losing pending edits: browser unload/reload and in-app link clicks.
 * wouter has no navigation blocker, so anchor clicks are intercepted in the capture phase.
 * Browser Back/Forward (popstate) cannot be blocked; callers must keep a recovery copy so edits survive it.
 */
export function useUnsavedGuard(dirty: boolean, message = 'You have unsaved rack edits. A recovery copy is kept in this browser, but they are not saved to the project. Leave anyway?') {
  const ref = useRef({ dirty, message });
  ref.current = { dirty, message };
  useEffect(() => {
    const onBefore = (e: BeforeUnloadEvent) => {
      if (!ref.current.dirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    const onClick = (e: MouseEvent) => {
      if (!ref.current.dirty || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank') return;
      if (!window.confirm(ref.current.message)) { e.preventDefault(); e.stopPropagation(); }
    };
    window.addEventListener('beforeunload', onBefore);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBefore);
      document.removeEventListener('click', onClick, true);
    };
  }, []);
}

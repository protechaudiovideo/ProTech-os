import { createContext, useCallback, useEffect, useState } from 'react';

export type Chapter = { id: string; step: number; photo: string };
export const CurrentChapter = createContext<Chapter | null>(null);

export interface Presenter {
  step: number;
  go: (step: number) => void;
  exit: () => void;
}

/** On a phone, the photo and copy scroll together. On a larger display only the copy scrolls. */
function scrollChapter(direction: number) {
  const section = document.querySelector<HTMLElement>('.proposal-deck .pdoc-section');
  const body = section?.querySelector<HTMLElement>('.pdoc-section-body');
  if (!body || !section) return false;
  const target = body.scrollHeight > body.clientHeight + 1 ? body : section;
  const remaining = direction > 0 ? target.scrollHeight - target.clientHeight - target.scrollTop : target.scrollTop;
  if (remaining < 2) return false;
  // Only advance by the readable area. A raw viewport step would skip lines
  // behind the logo and control fades, particularly on short laptop screens.
  const top = target === body ? body : section.querySelector('header') ?? section;
  const inset = parseFloat(getComputedStyle(top).paddingTop) + parseFloat(getComputedStyle(body).paddingBottom);
  const distance = Math.max(1, target.clientHeight - inset);
  target.scrollBy({ top: direction * distance,
    behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  return true;
}

export const showMore = () => scrollChapter(1);

/** Step zero is the cover. The following steps follow the document's contents menu. */
export function usePresenter(enabled: boolean, total: number, onExit?: () => void): Presenter | null {
  const [position, setPosition] = useState(0);
  const step = Math.min(position, total);
  const go = useCallback((n: number) => setPosition(Math.min(total, Math.max(n, 0))), [total]);
  const exit = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    if (onExit) onExit();
    else go(0);
  }, [onExit, go]);

  useEffect(() => {
    if (!enabled) return;
    const handleKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.altKey || event.ctrlKey ||
          document.querySelector('dialog[open],[data-proposal-contents]') ||
          (event.target instanceof Element && event.target.closest('input,select,textarea,[contenteditable=true]'))) return;
      switch (event.key) {
        case 'ArrowLeft': go(step - 1); break;
        case 'ArrowRight': go(step + 1); break;
        case 'PageUp': if (!scrollChapter(-1)) go(step - 1); break;
        case 'PageDown': if (!scrollChapter(1)) go(step + 1); break;
        case 'Home': go(0); break;
        case 'End': go(total); break;
        case 'Escape': if (!document.fullscreenElement) exit(); break;
        default: return;
      }
      event.preventDefault();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [enabled, step, total, go, exit]);
  return enabled ? {step, go, exit} : null;
}

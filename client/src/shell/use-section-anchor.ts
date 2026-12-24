import { useLayoutEffect, useRef, useState } from 'react';

// The chevron moves with the title. Anchor the popup to the toolbar gutter
// even when a back button, a second action row or the tablet sidebar is present.
export function useSectionAnchor() {
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, onOpenChange] = useState(false);
  const [offset, setOffset] = useState({ alignOffset: 0, sideOffset: 8 });
  useLayoutEffect(() => {
    const button = trigger.current;
    const row = button?.closest<HTMLElement>('.pilot-row');
    const heading = button?.closest<HTMLElement>('.universal-heading, h1');
    if (!open || !button || !row || !heading) return;
    const measure = () => {
      const anchor = button.getBoundingClientRect();
      const bounds = row.getBoundingClientRect();
      const style = getComputedStyle(row);
      const left = bounds.left + parseFloat(style.paddingLeft);
      const top = Math.max(bounds.top + parseFloat(style.minHeight), heading.getBoundingClientRect().bottom + 6);
      setOffset({ alignOffset: left - anchor.left, sideOffset: top - anchor.bottom });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    observer.observe(heading);
    return () => observer.disconnect();
  }, [open]);
  return { trigger, onOpenChange, placement: { align: 'start' as const, sticky: 'always' as const, collisionPadding: 12, ...offset } };
}

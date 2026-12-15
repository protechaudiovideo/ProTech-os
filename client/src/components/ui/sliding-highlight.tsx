import { useLayoutEffect, useRef } from 'react';
import { iosMotion } from '@/components/ds/motion';

/** The CSS alternative to GlassLens for equally sized options on devices without WebGL. */
export function SlidingHighlight({ index, count }: { index: number; count: number }) {
  if (index < 0 || !count) return null;
  return (
    <span
      aria-hidden
      className="sliding-highlight pointer-events-none absolute inset-y-0 left-0 rounded-full bg-brand-soft"
      style={{ width: `${100 / count}%`, transform: `translateX(${100 * index}%)` }}
    />
  );
}

/**
 * Variable-width or wrapped tab strips can't use a percentage offset. Keep their
 * background markers mounted so a second tap can start at the on-screen position
 * of the moving marker. Measure only at a selection change. Labels and hit boxes
 * remain stationary. GlassLens owns the entire effect on WebGL devices.
 */
export function useSelectionTravel(node: HTMLElement | null, value: string | undefined) {
  const previous = useRef<HTMLElement | null>(null);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const from = previous.current;
    const to = node?.querySelector<HTMLElement>('[data-glass-highlight]') ?? null;
    previous.current = to;
    if (!node || !to || !from || from === to || !node.contains(from) ||
        !to.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const a = from.getBoundingClientRect();
    running.current?.cancel();
    const b = to.getBoundingClientRect();
    if (!a.width || !a.height || !b.width || !b.height) return;
    const x = a.left - b.left + (a.width - b.width) / 2;
    const y = a.top - b.top + (a.height - b.height) / 2;
    running.current = to.animate([
      { transform: `translate(${x}px, ${y}px) scale(${a.width / b.width}, ${a.height / b.height})` },
      { transform: 'none' },
    ], { duration: iosMotion.centered.enter, easing: iosMotion.easeOut });
  }, [node, value]);
  useLayoutEffect(() => () => running.current?.cancel(), [node]);
}

import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { letterOffsets } from '@shared/alphabet-index';
export { compareNames } from '@shared/alphabet-index';

type Props = {
  children: ReactNode;
  /** Display names in row order. Give each row its zero-based data-alpha-index. */
  names: readonly string[];
  /** Paged directories supply offsets into the full filtered result. */
  offsets?: Record<string, number>;
  start?: number;
  total?: number;
  onJump?: (index: number) => void;
};

export function AlphabetIndex({ names, offsets, start = 0, total = names.length, onJump, children }: Props) {
  const starts = useMemo(() => offsets ?? letterOffsets(names), [names, offsets]);
  const letters = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ');
  if ('#' in starts) letters.push('#');
  const available = letters.filter(l => l in starts);
  const enabled = total >= 12 && available.length > 1;
  const list = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const realign = useRef<() => void>(() => {});
  const pointer = useRef<number | null>(null);
  const pending = useRef<number | null>(null);
  const [selected, setSelected] = useState('');
  const [preview, setPreview] = useState(false);
  const pageTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // A stationary hit area is important when the list below the finger jumps.
  useLayoutEffect(() => {
    const box = list.current;
    const track = rail.current;
    if (!box || !track) return;
    const align = () => {
      if (pointer.current !== null) return;
      const { top, right } = box.getBoundingClientRect();
      // Keep the rail beside rows, clear of header actions and full-width filters.
      track.style.setProperty('--list-top', Math.max(0, Math.round(top)) + 'px');
      track.style.right = Math.max(0, document.documentElement.clientWidth - right - 14) + 'px';
    };
    realign.current = align;
    align();
    document.addEventListener('scroll', align, { capture: true, passive: true });
    const resize = new ResizeObserver(align);
    resize.observe(box);
    window.addEventListener('resize', align);
    return () => {
      resize.disconnect();
      document.removeEventListener('scroll', align, true);
      window.removeEventListener('resize', align);
      clearTimeout(timer.current);
      clearTimeout(pageTimer.current);
      pending.current = pointer.current = null;
    };
  }, [enabled]);

  const reveal = (index: number) => {
    const rows = list.current?.querySelectorAll<HTMLElement>(`[data-alpha-index="${index - start}"]`);
    const row = Array.from(rows ?? []).find(r => r.getClientRects().length);
    if (!row) return;
    pending.current = null;
    row.scrollIntoView({ block: 'start', inline: 'nearest', behavior: 'instant' });
    // A letter near the end may land partway down the viewport.
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      row.animate([{ backgroundColor: 'var(--color-brand-soft)' }, { backgroundColor: 'transparent' }], 650);
    }
  };

  useLayoutEffect(() => {
    if (pending.current === null) return;
    if (starts[selected] !== pending.current) {
      clearTimeout(pageTimer.current);
      pending.current = null;
    }
    else reveal(pending.current);
  }, [start, starts, selected]);

  if (!enabled) return <div className="min-w-0">{children}</div>;
  const current = Math.max(0, letters.indexOf(selected));
  const finish = () => {
    pointer.current = null;
    realign.current();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPreview(false), 400);
  };
  // Empty initials land on the next populated section, or the last one at the end.
  const resolve = (letter: string) => letters.slice(letters.indexOf(letter)).find(l => l in starts) ?? available[available.length - 1];
  const jump = (letter: string) => {
    clearTimeout(timer.current);
    setPreview(true);
    const target = resolve(letter);
    setSelected(target);
    const index = starts[target];
    pending.current = index;
    if (index >= start && index < start + names.length) reveal(index);
    // Coalesce intermediate page requests during a fast sweep. Local rows jump immediately.
    clearTimeout(pageTimer.current);
    if (onJump) pageTimer.current = setTimeout(() => onJump(index), 70);
  };
  const locate = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.height) return;
    const i = Math.floor((event.clientY - rect.top) * letters.length / rect.height);
    const letter = letters[Math.max(0, Math.min(letters.length - 1, i))];
    if (event.type === 'pointerdown' || resolve(letter) !== selected) jump(letter);
  };

  return (
    <div className="min-w-0 pr-6" ref={list} data-indexed-list="">
      {children}
      <span className="sr-only" role="status" aria-atomic="true">{selected && "Jumped to " + selected}</span>
      <div ref={rail} role="slider" tabIndex={0} aria-label="Jump to letter" aria-orientation="vertical"
        aria-valuemin={1} aria-valuemax={letters.length} aria-valuenow={current + 1} aria-valuetext={letters[current]}
        data-no-edge-swipe="" data-alphabet-index=""
        className="fixed z-[15] my-auto flex w-9 pr-0 pl-1 touch-none select-none flex-col rounded-full text-ink/60 dark:text-white/60 outline-none focus-visible:ring-2 focus-visible:ring-brand"
        style={{ height: letters.length * 16, WebkitTouchCallout: 'none' }}
        onPointerDown={event => {
          if (!event.isPrimary || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          pointer.current = event.pointerId;
          locate(event);
        }}
        onPointerMove={event => { if (event.pointerId === pointer.current) locate(event); }}
        onPointerUp={event => { if (event.pointerId === pointer.current) finish(); }}
        onPointerCancel={finish}
        onLostPointerCapture={event => { if (event.pointerId === pointer.current) finish(); }}
        onKeyDown={event => {
          const prev = letters.slice(0, current).reverse().find(l => l in starts);
          const next = letters.findIndex((l, i) => i > current && l in starts);
          const keys: Record<string, number> = { ArrowUp: prev ? letters.indexOf(prev) : -1, ArrowDown: next, Home: 0, End: letters.length - 1 };
          const index = keys[event.key] ?? letters.indexOf(event.key.toUpperCase());
          if (index < 0 || index >= letters.length) return;
          event.preventDefault();
          jump(letters[index]);
          finish();
        }}>
        {letters.map((letter, index) => (
          <span key={letter} aria-hidden="true" className="relative flex min-h-0 flex-1 items-center justify-center text-[10px] font-medium leading-none">
            {preview && letter === selected &&
              <span className="pointer-events-none absolute right-9 flex size-12 items-center justify-center rounded-2xl bg-primary text-2xl text-primary-foreground shadow-lg">{letter}</span>}
            <span className="alpha-label">{index % 2 && letter !== 'Z' ? '•' : letter}</span>
          </span>
        ))}
      </div>
    </div>
  );
}

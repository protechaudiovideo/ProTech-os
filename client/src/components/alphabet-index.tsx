import { useLayoutEffect, useMemo, useRef, useState, type ReactNode, type PointerEvent } from 'react';
import { letterOffsets, nameLetter } from '@shared/alphabet-index';
export { compareNames } from '@shared/alphabet-index';

const letters = Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ#');
// Separators are visual space. They share the nearest letter's hit area.
const slots = [...letters.slice(0, 25), '', 'Z', '', '#'];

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
  const available = letters.filter(l => l in starts);
  const enabled = total >= 12 && available.length > 1;
  const list = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const realign = useRef<() => void>(() => {});
  const pointer = useRef<number | null>(null);
  const pending = useRef<number | null>(null);
  const [selected, setSelected] = useState('');
  const [visible, setVisible] = useState('');
  const [preview, setPreview] = useState(false);
  const pageTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Use the first visible row under the sticky header. A grid can have
  // several rows with the same top, and Photos mounts both responsive lists.
  useLayoutEffect(() => {
    const box = list.current;
    if (!box || !enabled) return;
    const header = document.querySelector('[data-shell-header]');
    let rows: HTMLElement[] = [];
    let margin = 0;
    const read = () => {
      const top = Math.max(0, header?.getBoundingClientRect().bottom ?? 0);
      let low = 0, high = rows.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (rows[mid].getBoundingClientRect().bottom <= top + margin) low = mid + 1;
        else high = mid;
      }
      // The last section may be too short to reach the top of the viewport.
      if (low > 0 && start + names.length === total && box.getBoundingClientRect().bottom <= window.innerHeight) {
        low = rows.length - 1;
      }
      const name = names[Number(rows[low]?.dataset.alphaIndex)];
      if (name != null) setVisible(nameLetter(name));
    };
    const refresh = () => {
      rows = Array.from(box.querySelectorAll<HTMLElement>('[data-alpha-index]')).filter(row => row.getClientRects().length);
      margin = rows.length ? parseFloat(getComputedStyle(rows[0]).scrollMarginTop) || 0 : 0;
      read();
    };
    const resize = new ResizeObserver(refresh);
    resize.observe(box);
    document.addEventListener('scroll', read, { capture: true, passive: true });
    return () => {
      resize.disconnect();
      document.removeEventListener('scroll', read, true);
    };
  }, [enabled, names, start, total]);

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

  // With no numeric or symbol names, # still provides a shortcut to the end.
  const targetIndex = (letter: string) => letter === '#' ? starts['#'] ?? total - 1 : starts[letter];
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
    if (targetIndex(selected) !== pending.current) {
      clearTimeout(pageTimer.current);
      pending.current = null;
    }
    else reveal(pending.current);
  }, [start, starts, selected, total]);

  if (!enabled) return <div className="min-w-0">{children}</div>;
  const active = preview || pending.current !== null ? selected : visible;
  const current = Math.max(0, letters.indexOf(active));
  const finish = () => {
    pointer.current = null;
    realign.current();
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setPreview(false), 400);
  };
  // An empty initial lands on the next populated section or the last available letter.
  const resolve = (letter: string) => letter === '#' ? '#' : letters.slice(letters.indexOf(letter)).find(l => l in starts) ?? available[available.length - 1];
  const jump = (letter: string) => {
    clearTimeout(timer.current);
    setPreview(true);
    const target = resolve(letter);
    setSelected(target);
    const index = targetIndex(target);
    pending.current = index;
    if (index >= start && index < start + names.length) reveal(index);
    // Coalesce intermediate page requests during a fast sweep. Local rows jump immediately.
    clearTimeout(pageTimer.current);
    if (onJump) pageTimer.current = setTimeout(() => onJump(index), 70);
  };
  const locate = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.height) return;
    const pos = (event.clientY - rect.top) * slots.length / rect.height;
    const i = Math.max(0, Math.min(slots.length - 1, Math.floor(pos)));
    const letter = slots[i] || slots[pos < i + 0.5 ? i - 1 : i + 1];
    if (event.type === 'pointerdown' || resolve(letter) !== selected) jump(letter);
  };

  const announce = (l: string) => l === '#' && !('#' in starts) ? 'End of list' : l;
  return (
    <div className="min-w-0 pr-6" ref={list} data-indexed-list="">
      {children}
      <span className="sr-only" role="status" aria-atomic="true">{selected && "Jumped to " + announce(selected)}</span>
      <div ref={rail} role="slider" tabIndex={0} aria-label="Jump to letter" aria-orientation="vertical"
        aria-valuemin={1} aria-valuemax={letters.length} aria-valuenow={current + 1} aria-valuetext={announce(letters[current])}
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
          const next = letters.findIndex((l, i) => i > current && (l in starts || l === '#'));
          const keys: Record<string, number> = { ArrowUp: prev ? letters.indexOf(prev) : -1, ArrowDown: next, Home: 0, End: letters.length - 1 };
          const index = keys[event.key] ?? letters.indexOf(event.key.toUpperCase());
          if (index < 0 || index >= letters.length) return;
          event.preventDefault();
          jump(letters[index]);
          finish();
        }}>
        {slots.map((letter, index) => (
          <span key={letter || index} data-initial={letter || undefined} aria-hidden="true" className="relative flex min-h-0 flex-1 items-center justify-center text-[10px] font-medium leading-none">
            {preview && letter === selected &&
              <span className="pointer-events-none absolute right-9 flex size-12 items-center justify-center rounded-2xl bg-primary text-2xl text-primary-foreground shadow-lg">{letter}</span>}
            <span className="alpha-label" data-current={!!letter && active === letter ? '' : undefined}>
              {!letter || (index % 2 && letter !== active) ? '•' : letter}
            </span>
          </span>
        ))}
      </div>
    </div>
  );
}

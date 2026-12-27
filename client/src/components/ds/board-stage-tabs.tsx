import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTabStrip } from '@/components/ui/use-tab-strip';
import { MAX_VISIBLE_CHOICES } from '@/components/ui/choice-items';
import { choiceLabel, choiceMarker, choiceTrack } from '@/components/ui/collection-styles';
import { peerRow } from '@/components/ui/peer-row';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { cn } from '@/lib/utils';
import { useIsPhone } from './use-phone';

interface Stage<T extends string> {
  value: T;
  label: string;
  accessibleLabel?: string;
  shortLabel?: string;
  count: number;
  columnId: string;
  testId?: string;
}

interface Props<T extends string> {
  stages: Stage<T>[];
  value: T;
  onSelect: (value: T) => void;
  /** Layout outside the scrolling phone strip. */
  layout: 'inline' | 'stacked' | 'stacked-scroll';
  /** Let each column expose tabpanel semantics only when its tab is visible. */
  onVisibilityChange?: (shown: boolean) => void;
  className?: string;
  testId?: string;
}

/** Navigation between columns of a board that only has room for one column.
 * The board still owns filtering, moving records and the wide multi-column view. */
export function BoardStageTabs<T extends string>({ stages, value, onSelect, layout, className, testId, onVisibilityChange }: Props<T>) {
  const strip = useTabStrip(value);
  const [track, setTrack] = useState<HTMLDivElement | null>(null);
  const phone = useIsPhone();
  useSelectionTravel(track, value);
  const scroll = phone && stages.length > MAX_VISIBLE_CHOICES;
  const stacked = scroll || layout !== 'inline';
  const draggable = phone && !scroll && layout === 'stacked';
  const dragged = useRef(false);

  // Preserve drag-to-select on the compact board without drawing a sliding
  // lens across the gaps. Leave panning to the browser on scrolling boards.
  function startDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return;
    dragged.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const end = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLButtonElement>('[role="tab"]');
    if (!track || !end || end === event.currentTarget || end.parentElement !== track) return;
    const index = Array.from(track.querySelectorAll('[role="tab"]')).indexOf(end);
    if (!stages[index]) return;
    // The ensuing native click goes to the button that captured the pointer.
    dragged.current = true;
    end.focus({ preventScroll: true });
    onSelect(stages[index].value);
  }

  // Opportunities uses a container query, so a desktop sidebar can also
  // switch the board between columns and tabs without resizing the window.
  useLayoutEffect(() => {
    if (!track || !onVisibilityChange) return;
    const update = () => onVisibilityChange(track.offsetWidth > 0);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(track);
    return () => observer.disconnect();
  }, [track, onVisibilityChange]);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const last = stages.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowRight': next = index === last ? 0 : index + 1; break;
      case 'ArrowLeft': next = index === 0 ? last : index - 1; break;
      case 'Home': next = 0; break;
      case 'End': next = last; break;
      default: return;
    }
    event.preventDefault();
    const button = track?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next];
    if (!button) return;
    onSelect(stages[next].value);
    button.focus({ preventScroll: true });
    button.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  return (
    <div
      ref={strip.ref} {...strip.attrs}
      data-choice-scroll={scroll || undefined}
      data-no-edge-swipe={scroll || undefined}
      className={cn('tab-strip no-scrollbar overflow-x-auto md:rounded-full', className)}
    >
      <div
        ref={setTrack}
        role="tablist"
        aria-label="Stage"
        data-testid={testId}
        className={cn(
          'relative isolate', choiceTrack, draggable && 'touch-pan-y',
          // Reuse the inline track's vertical padding for the second line.
          scroll && layout === 'inline' && 'py-0',
          stacked ? peerRow('fill') : [peerRow('fit'), 'min-w-full'],
        )}
        style={!scroll && layout === 'stacked-scroll' ? { minWidth: stages.length * 76 } : undefined}
      >
        {stages.map((stage, index) => {
          const selected = stage.value === value;
          const label = scroll ? stage.shortLabel ?? stage.label : stage.label;
          const description = stage.accessibleLabel ?? (label !== stage.label ? stage.label : undefined);
          return (
            <button
              key={stage.value}
              type="button"
              role="tab"
              data-testid={stage.testId}
              aria-label={description ? description + ' ' + stage.count : undefined}
              data-tap="inline"
              aria-controls={stage.columnId}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onKeyDown={event => navigate(event, index)}
              onPointerDown={draggable ? startDrag : undefined}
              onPointerUp={draggable ? finishDrag : undefined}
              onClick={event => {
                if (!dragged.current || event.detail === 0) onSelect(stage.value);
                dragged.current = false;
              }}
              className={cn(
                choiceLabel, 'relative flex items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
                stacked ? 'board-pick-chip h-9 min-w-0 flex-col text-label leading-4' : 'h-8 gap-1.5 px-3 max-sm:px-1.5',
                selected ? 'text-ink' : 'text-ink-muted',
              )}
            >
              <span
                aria-hidden
                data-glass-highlight={selected ? '' : undefined}
                className={cn('pointer-events-none absolute inset-0 rounded-full', choiceMarker, !selected && 'invisible')}
              />
              <span className="relative z-20">{label}</span>
              <span className="relative z-20 tabular-nums">{stage.count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

import { useLayoutEffect, useState, type KeyboardEvent } from 'react';
import { useTabStrip } from '@/components/page-chrome';
import { choiceLabel, choiceMarker, choiceTrack } from '@/components/ui/collection-styles';
import { useSelectionTravel } from '@/components/ui/sliding-highlight';
import { GlassLens } from '@/components/liquid-glass/glass-lens';
import { useGlassHost } from '@/components/ui/glass';
import { cn } from '@/lib/utils';
import { useIsPhone } from './use-phone';

interface Stage<T extends string> {
  value: T;
  label: string;
  accessibleLabel?: string;
  count: number;
  columnId: string;
  testId?: string;
}

interface Props<T extends string> {
  stages: Stage<T>[];
  value: T;
  onSelect: (value: T) => void;
  /** The compact five-stage board supports dragging between columns. Longer lists scroll. */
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
  const lens = useGlassHost<HTMLDivElement>(phone && layout === 'stacked', setTrack);
  useSelectionTravel(lens.on ? null : track, value);
  const stacked = layout !== 'inline';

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
    <div ref={strip.ref} {...strip.attrs} className={cn('tab-strip no-scrollbar overflow-x-auto rounded-full', className)}>
      <div
        ref={lens.ref}
        role="tablist"
        aria-label="Stage"
        data-testid={testId}
        data-glass-host={lens.on ? '' : undefined}
        className={cn('relative isolate', choiceTrack, stacked ? 'grid grid-flow-col auto-cols-fr max-[350px]:gap-0' : 'flex w-max min-w-full')}
        style={layout === 'stacked-scroll' ? { minWidth: stages.length * 76 } : undefined}
      >
        {lens.on && <GlassLens value={value} orientation="horizontal" disabled={lens.covered} />}
        {stages.map((stage, index) => {
          const selected = stage.value === value;
          return (
            <button
              key={stage.value}
              type="button"
              role="tab"
              data-testid={stage.testId}
              aria-label={stage.accessibleLabel ? stage.accessibleLabel + ' ' + stage.count : undefined}
              data-tap="inline"
              aria-controls={stage.columnId}
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              onKeyDown={event => navigate(event, index)}
              onClick={() => onSelect(stage.value)}
              className={cn(
                choiceLabel, 'relative flex items-center justify-center focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
                stacked ? 'board-pick-chip h-9 min-w-0 flex-col text-xs leading-4' : 'h-8 flex-auto shrink-0 gap-1.5 px-3',
                selected ? 'text-ink' : 'text-ink-muted',
              )}
            >
              <span
                aria-hidden
                data-glass-highlight={selected ? '' : undefined}
                className={cn('pointer-events-none absolute inset-0 rounded-full', choiceMarker, !selected && 'invisible')}
              />
              <span className="relative z-20">{stage.label}</span>
              <span className="relative z-20 tabular-nums">{stage.count}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

// Timeline (docs/design-system/component-Timeline.md): the steps something goes through, oldest at the top (a
// package's journey, an order's approvals, a job's history). Done steps are filled brand nodes, the current one is
// ringed, upcoming ones are hollow with muted text. Times sit on the right, short ("Today 8:12", "Dec 10"). Long
// histories show the last five with "Show all".
import { Button } from '@/components/ui/button';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

export type TimelineState = 'done' | 'now' | 'todo';

export interface TimelineStep {
  id?: string;
  label: ReactNode;
  /** Short time on the right ("Today 8:12", "Dec 10"). */
  when?: ReactNode;
  /** A line under the label (who, where). */
  detail?: ReactNode;
  state: TimelineState;
}

export interface TimelineProps {
  steps: ReadonlyArray<TimelineStep>;
  /** How many of the latest steps show before "Show all" (default 5). */
  limit?: number;
  className?: string;
  testId?: string;
}

export function Timeline({ steps, limit = 5, className, testId }: TimelineProps) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, steps.length - limit);
  const shown = steps.slice(hidden);
  return (
    <div className={className} data-testid={testId}>
      {hidden > 0 && (
        <Button variant="link" size="inline" type="button" onClick={() => setAll(true)} className="mb-2 min-h-control-compact" data-testid={testId ? `${testId}-show-all` : undefined}>
          Show all ({steps.length})
        </Button>
      )}
      <ol className="m-0 list-none p-0">
        {shown.map((s, i) => (
          <li
            key={s.id ?? i}
            data-state={s.state}
            aria-current={s.state === 'now' ? 'step' : undefined}
            className="relative grid grid-cols-[20px_minmax(0,1fr)_auto] gap-3 pb-4 last:pb-0"
          >
            {i < shown.length - 1 && <span aria-hidden className="absolute bottom-0 left-[9px] top-5 w-0.5 bg-line" />}
            <span
              aria-hidden
              className={cn(
                'relative size-5 rounded-full border-2',
                s.state === 'todo' ? 'border-control-border bg-surface' : 'border-brand bg-brand',
                s.state === 'now' && 'shadow-[inset_0_0_0_4px_hsl(var(--surface))]',
              )}
            />
            <span className="min-w-0">
              <span className={cn('block text-[15px] leading-5', s.state === 'todo' ? 'text-ink-muted' : 'font-medium text-ink')}>{s.label}</span>
              {s.detail && <span className="block text-small text-ink-muted">{s.detail}</span>}
            </span>
            <span className="whitespace-nowrap text-small leading-5 text-ink-muted">{s.when}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

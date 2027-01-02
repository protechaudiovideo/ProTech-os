import type { ReactNode } from 'react';
import type { TodayCard } from '@shared/today';
import { listSurface } from '@/components/ui/collection-styles';
import { cn } from '@/lib/utils';

// A wide queue uses two regular columns and their gap. Flex wrapping adapts
// to the space left by the sidebar and lets a lone panel fill the line.
export function TodayPanel({ card, full, children }: {
  card: TodayCard;
  full?: boolean;
  children: ReactNode;
}) {
  return (
    <section data-testid={'card-today-' + card.id} data-glass-off=""
      className={cn(listSurface, '@container min-w-0 grow rounded-surface [overflow-wrap:anywhere]',
        full ? 'basis-full' : card.wide ? 'grow-2 basis-[calc(2*var(--container-xs)+3*var(--spacing))]' : 'basis-xs')}>
      {children}
    </section>
  );
}

export function TodayHeading({ card, count = card.count, action, context, summary, tools }: {
  card: TodayCard;
  count?: number | null;
  action?: ReactNode;
  context?: ReactNode;
  tools?: ReactNode;
  summary?: ReactNode;
}) {
  return (
    <header className={cn('flex min-h-control-prominent flex-wrap items-center gap-x-3 border-b border-line px-3', !tools && 'py-1')}>
      <h2 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-heading text-ink">
        <span>{card.title}</span>
        {count != null && (
          <span data-testid={'text-today-count-' + card.id}
            className={cn('tabular-nums text-ink-muted', count && card.tone === 'attention' && 'text-warn', count && card.tone === 'good' && 'text-ok')}>
            {count}
          </span>
        )}
        {context}
      </h2>
      {summary && <p className={cn('order-last min-w-0 basis-full pb-1 text-small tabular-nums text-ink-muted @2xl:order-none @2xl:basis-auto @2xl:pb-0',
        count == null && card.tone === 'attention' && 'text-warn', count == null && card.tone === 'good' && 'text-ok')}>
        {summary}
      </p>}
      {action && <div className="ml-auto min-w-0 max-w-full">{action}</div>}
      {tools && <div className="min-w-0 basis-full empty:hidden @3xl:basis-auto">{tools}</div>}
    </header>
  );
}

// EmptyState (docs/design-system/component-EmptyState.md): what a list shows when there is nothing in it. What will
// appear here, how it gets here (one sentence, not marketing), and the one action to add something. Filtered to
// nothing is different: "No delivered packages match "Sonos"" with a Clear filter button (pass `onClearFilter`).
import type { ComponentType, ReactNode } from 'react';
import { Inbox, SearchX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface EmptyStateProps {
  title: ReactNode;
  /** Use inside an editor or pane with its own heading and controls. */
  density?: 'standard' | 'compact';
  /** Full-page recovery screens need a page heading, even when the body is empty. */
  titleAs?: 'h1' | 'h2' | 'h3';
  /** One sentence: what appears here and how it arrives. */
  description?: ReactNode;
  /** Omit the illustration for a compact one-line result and reset action. */
  icon?: ComponentType<{ className?: string }> | null;
  /** The one action (a primary Button). */
  action?: ReactNode;
  /** Filtered to nothing: shows a "Clear filter" button instead of the action. */
  onClearFilter?: () => void;
  className?: string;
  testId?: string;
}

export function EmptyState({ density, title, titleAs: Heading = 'h3', description, icon, action, onClearFilter, className, testId }: EmptyStateProps) {
  const compact = density === 'compact';
  const inlineReset = compact && icon === null && !description && !!onClearFilter;
  const Icon = icon ?? (onClearFilter ? SearchX : Inbox);
  return (
    <div data-empty-state={onClearFilter ? 'filtered' : 'empty'} data-testid={testId}
      className={cn('text-center', inlineReset ? 'flex flex-wrap items-center justify-center gap-2 px-3 py-1'
        : compact ? 'flex flex-col items-center p-3' : 'px-6 py-8', className)}>
      {icon !== null && <div aria-hidden className={cn('mx-auto flex items-center justify-center', compact
          ? 'mb-2 text-ink-muted' : 'mb-3 size-12 rounded-full bg-brand-soft text-brand-ink')}>
        <Icon className="size-[22px]" />
      </div>}
      <Heading className={compact ? 'text-control font-semibold text-ink' : 'text-heading text-ink'}>{title}</Heading>
      {description && <p className="mx-auto mt-1 max-w-[280px] text-small text-ink-muted">{description}</p>}
      {onClearFilter ? (
        <div className={inlineReset ? undefined : compact ? 'mt-2' : 'mt-4'}>
          <Button variant="secondary" onClick={onClearFilter} data-testid={testId ? `${testId}-clear` : undefined}>Clear filter</Button>
        </div>
      ) : action ? (
        <div className={cn('flex justify-center', compact ? 'mt-2' : 'mt-4')}>{action}</div>
      ) : null}
    </div>
  );
}

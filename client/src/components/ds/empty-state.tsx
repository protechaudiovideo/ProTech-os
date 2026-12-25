// EmptyState (docs/design-system/component-EmptyState.md): what a list shows when there is nothing in it. What will
// appear here, how it gets here (one sentence, not marketing), and the one action to add something. Filtered to
// nothing is different: "No delivered packages match "Sonos"" with a Clear filter button (pass `onClearFilter`).
import type { ComponentType, ReactNode } from 'react';
import { Inbox, SearchX } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export interface EmptyStateProps {
  title: ReactNode;
  /** Full-page recovery screens need a page heading, even when the body is empty. */
  titleAs?: 'h1' | 'h2' | 'h3';
  /** One sentence: what appears here and how it arrives. */
  description?: ReactNode;
  icon?: ComponentType<{ className?: string }>;
  /** The one action (a primary Button). */
  action?: ReactNode;
  /** Filtered to nothing: shows a "Clear filter" button instead of the action. */
  onClearFilter?: () => void;
  className?: string;
  testId?: string;
}

export function EmptyState({ title, titleAs: Heading = 'h3', description, icon, action, onClearFilter, className, testId }: EmptyStateProps) {
  const Icon = icon ?? (onClearFilter ? SearchX : Inbox);
  return (
    <div className={cn('px-6 py-8 text-center', className)} data-testid={testId}>
      <div aria-hidden className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-brand-soft text-brand-ink">
        <Icon className="size-[22px]" />
      </div>
      <Heading className="text-heading text-ink">{title}</Heading>
      {description && <p className="mx-auto mt-1 max-w-[280px] text-small text-ink-muted">{description}</p>}
      {onClearFilter ? (
        <div className="mt-4"><Button variant="secondary" onClick={onClearFilter} data-testid={testId ? `${testId}-clear` : undefined}>Clear filter</Button></div>
      ) : action ? (
        <div className="mt-4 flex justify-center">{action}</div>
      ) : null}
    </div>
  );
}

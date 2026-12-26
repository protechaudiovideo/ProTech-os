import { listSurface, rowDividers, rowMeta, rowPad, rowTitle } from '@/components/ui/collection-styles';
// ListGroup and ListRow (docs/design-system/component-ListRow.md): the one row used for every list on a phone
// (packages, jobs, customers, items, invoices, time entries). Lead icon tinted by status, title over one meta line,
// one badge or amount at the end, and a chevron. The whole row is the tap target (44px minimum) and opens the detail
// screen; edits happen there, not inline. Rows sit in a ListGroup (surface, hairlines, 12px corners) with an optional
// small title above it ("Arriving today", "Delivered"). A ListRow renders an <li>, so it always goes in a ListGroup.
import type { ComponentType, ReactNode } from 'react';
import { Link } from 'wouter';
import { ChevronRight } from 'lucide-react';
import { cn } from '@/lib/utils';
import { type StatusTone, toneClasses } from './status-badge';

export interface ListGroupProps {
  /** Small title above the group ("Arriving today"). */
  title?: ReactNode;
  /** Something at the right of the title, e.g. a ghost "View all" link. */
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  testId?: string;
}

export interface GroupSectionProps extends ListGroupProps {
  as?: 'section' | 'div';
  /** Use a list only when children render list items. */
  bodyAs?: 'div' | 'ul';
  bodyClassName?: string;
  bodyTestId?: string;
  divided?: boolean;
  /** Tables and other content that already supply a surface. */
  plain?: boolean;
}

/** Shared heading, solid surface and dividers for sections and lists. */
export function GroupSection({
  as: Tag = 'section', bodyAs: Body = 'div', title, action, children, className,
  bodyClassName, testId, bodyTestId, plain = false, divided = false,
}: GroupSectionProps) {
  return (
    <Tag className={cn('min-w-0', className)} data-testid={testId}>
      {(title || action) && (
        <div className={cn('flex flex-wrap items-end justify-between gap-x-3 gap-y-1 px-1',
          Body === 'ul' ? 'pb-2 pt-4 md:px-0' : 'min-h-7 pb-1.5')}>
          {title && <h2 className="min-w-0 text-small font-semibold text-ink-muted">{title}</h2>}
          {action && <div className="flex min-w-0 flex-wrap items-center gap-1.5">{action}</div>}
        </div>
      )}
      <Body data-glass-off="" className={cn(!plain && listSurface, divided && rowDividers, bodyClassName)} data-testid={bodyTestId}>
        {children}
      </Body>
    </Tag>
  );
}

export function ListGroup(props: ListGroupProps) {
  return <GroupSection {...props} bodyAs="ul" divided />;
}

export interface ListRowProps {
  /** The thing's own name ("Sonos Amp (2)"), never an ID. One line, ends in "…". */
  title: ReactNode;
  /** One muted line: IDs, carriers, dates, separated by " · ". */
  meta?: ReactNode;
  /** Tighter title and subtitle for compact navigation. Keeps the 44px minimum target. */
  compact?: boolean;
  /** Lead icon, tinted by `tone`. */
  icon?: ComponentType<{ className?: string }>;
  tone?: StatusTone;
  /** A custom lead (an avatar, a photo) instead of the icon. */
  lead?: ReactNode;
  /** One badge (StatusBadge) or an amount (Figure). */
  end?: ReactNode;
  /** Opens this address (in the app, or an outside https link in a new tab). */
  href?: string;
  onClick?: () => void;
  /** Shown when the row opens something; on by default for links and buttons. */
  chevron?: boolean;
  /** The row is the current one (selection): brand-soft ground. */
  selected?: boolean;
  disabled?: boolean;
  className?: string;
  testId?: string;
}

export function ListRow({ title, meta, compact, icon: Icon, tone = 'neutral', lead, end, href, onClick, chevron, selected, disabled, className, testId }: ListRowProps) {
  const interactive = !!(href || onClick) && !disabled;
  const showChevron = chevron ?? interactive;
  const body = (
    <>
      {lead ?? (Icon && (
        <span aria-hidden className={cn('flex size-8 shrink-0 items-center justify-center rounded-sm', toneClasses[tone])} data-tone={tone}>
          <Icon className="size-[18px]" />
        </span>
      ))}
      <span className="block min-w-0 flex-1">
        <span className={cn('block truncate text-ink', compact ? 'text-small font-medium leading-4' : rowTitle)}>{title}</span>
        {/* Only the drawer's secondary line opts out of the phone's 12px minimum. */}
        {meta && <span className={cn('block truncate text-ink-muted', compact ? 'text-[9px]! font-medium leading-3' : rowMeta)}>{meta}</span>}
      </span>
      {(end || showChevron) && (
        <span className="flex shrink-0 items-center gap-1 text-ink-muted">
          {end}
          {showChevron && <ChevronRight aria-hidden className="size-4 opacity-70" />}
        </span>
      )}
    </>
  );
  const cls = cn(
    'flex min-h-11 w-full min-w-0 items-center gap-3 text-left text-inherit no-underline',
    compact ? 'min-h-11! px-4 py-1.5' : rowPad,
    interactive && 'cursor-pointer hover:bg-surface-sunk/60 active:bg-surface-sunk focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand',
    selected && 'bg-brand-soft',
    disabled && 'opacity-50',
    className,
  );
  let row: ReactNode;
  if (href && !disabled) {
    row = /^https?:\/\//i.test(href)
      ? <a href={href} target="_blank" rel="noreferrer" className={cls} data-testid={testId} onClick={onClick}>{body}</a>
      : <Link href={href} className={cls} data-testid={testId} onClick={onClick} aria-current={selected ? 'page' : undefined}>{body}</Link>;
  } else if (onClick) {
    row = <button type="button" className={cls} data-testid={testId} onClick={onClick} disabled={disabled} aria-pressed={selected || undefined}>{body}</button>;
  } else {
    row = <div className={cls} data-testid={testId}>{body}</div>;
  }
  return <li className="block">{row}</li>;
}

/** Money, quantities and tracking numbers: the `figure` style (mono, tabular). */
export function Figure({ children, className, muted }: { children: ReactNode; className?: string; muted?: boolean }) {
  return <span className={cn('font-mono text-body font-medium tabular-nums', muted ? 'text-ink-muted' : 'text-ink', className)}>{children}</span>;
}

import { useContext, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { peerRow } from '@/components/ui/peer-row';
import { PageSlots } from '@/shell/PageTools';
import { AppBackButton } from "@/shell/AppBack";
// PageHeader (docs/design-system/component-PageHeader.md): the top of every page and the app's only page title
// (components/page-chrome.tsx re-exports this one). One large title in the display style, one line of context (where
// the data comes from, how fresh it is), at most three headline numbers (plain number over label, not tiles, each
// can be a filter), and the page's actions. The primary action shows as a blue Button at the right of the title on
// desktop; on phones the page shows the same action as the floating + button (useFab), so it is hidden there.
import type { ComponentType, ReactNode } from 'react';
import { Link } from 'wouter';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { type StatusTone, toneText } from './status-badge';

export interface HeadlineNumber {
  value: ReactNode;
  label: string;
  /** Makes the number a filter (a toggle); `active` shows it is on. */
  onClick?: () => void;
  active?: boolean;
  /** Colour of the number when it means something (warn for "3 late"). */
  tone?: StatusTone;
  testId?: string;
}

export interface PageAction {
  label: string;
  icon?: ComponentType<{ className?: string }>;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  testId?: string;
}

export interface PageHeaderProps {
  title: ReactNode;
  /** The context line under the title. */
  description?: ReactNode;
  /** Other actions at the right of the title (secondary buttons, menus). Shown on every screen size. */
  actions?: ReactNode;
  /** The page's one primary action: a blue button on desktop, hidden on phones (use useFab there). */
  primaryAction?: PageAction;
  /** Up to three headline numbers under the title. */
  stats?: ReadonlyArray<HeadlineNumber>;
  className?: string;
  /** data-testid of the title; pages that had their own title test id keep it. */
  testId?: string;
}

export function PageHeader({ title, description, actions, primaryAction, stats, className, testId = 'text-page-title' }: PageHeaderProps) {
  if (import.meta.env.DEV && stats && stats.length > 3) console.warn('PageHeader: three headline numbers at most.');
  const P = primaryAction;
  const slots = useContext(PageSlots);
  const setHasTitle = slots?.setHasTitle;
  useLayoutEffect(() => {
    setHasTitle?.(true);
    return () => setHasTitle?.(false);
  }, [setHasTitle]);
  const buttons = (actions || P) && (
    <div className="page-actions flex flex-wrap items-center gap-2">
      {actions}
      {P && (
        <Button asChild={!!P.href} onClick={P.href ? undefined : P.onClick} disabled={P.disabled} className={slots ? undefined : 'max-md:hidden'} data-testid={P.testId}>
          {P.href ? <Link href={P.href}>{P.icon && <P.icon />}{P.label}</Link> : <>{P.icon && <P.icon />}{P.label}</>}
        </Button>
      )}
    </div>
  );
  return (
    <>
      {slots?.title && createPortal(<span className="page-name" data-testid={testId}>{title}</span>, slots.title)}
      {slots?.tools && buttons && createPortal(buttons, slots.tools)}
      {(!slots || description || !!stats?.length) && <div className={cn('mb-6', className)} data-page-header>
        {!slots && <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="flex min-w-0 items-start">
              <AppBackButton />
              <h1 className="text-display text-ink max-[379px]:text-display-compact" data-testid={testId}>{title}</h1>
            </div>
            {description && <p className="mt-1 text-small text-ink-muted">{description}</p>}
          </div>
          {buttons}
        </div>}
        {slots && description && <p className="text-small text-ink-muted">{description}</p>}
      {stats && stats.length > 0 && (
        <div className="no-scrollbar -mx-1 mt-3 overflow-x-auto" role="group" aria-label="Summary">
          <div className={cn(peerRow('fit'), 'gap-2')}>
            {stats.slice(0, 3).map((s) => {
              const body = (
                <>
                  <span className={cn('block text-title tabular-nums', s.active ? 'text-brand' : s.tone ? toneText[s.tone] : 'text-ink')}>{s.value}</span>
                  <span className={cn('block text-small', s.active ? 'text-brand' : 'text-ink-muted')}>{s.label}</span>
                </>
              );
              const cls = 'flex min-h-11 flex-col items-center justify-center rounded-xl px-2 py-1 text-center';
              return s.onClick ? (
                <button
                  key={s.label}
                  type="button"
                  onClick={s.onClick}
                  aria-pressed={!!s.active}
                  className={cn(cls, 'hover:bg-surface-sunk focus-visible:outline-2 focus-visible:outline-brand', s.active && 'bg-brand-soft hover:bg-brand-soft')}
                  data-testid={s.testId}
                >
                  {body}
                </button>
              ) : (
                <div key={s.label} className={cls} data-testid={s.testId}>{body}</div>
              );
            })}
          </div>
        </div>
      )}
    </div>}
    </>
  );
}

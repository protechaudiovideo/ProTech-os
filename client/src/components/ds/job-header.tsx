// JobHeader (docs/design-system/component-JobHeader.md), modelled on Jobber's job screen: what stage, what job, whose,
// where, and the one thing to do now. Stage badge and job number; the job's name; the customer and contract total;
// the address with Directions (Apple Maps on Apple devices, Google Maps elsewhere); one full-width primary action
// with a square "…" menu beside it for everything else; and a strip showing progress through the seven D-Tools
// stages (shared/project-stages.ts). Everything else lives in SectionBands below.
import type { ComponentType, ReactNode } from 'react';
import { Link } from 'wouter';
import { MoreHorizontal, Navigation } from 'lucide-react';
import { PROJECT_STAGES, projectStageOrder } from '@shared/project-stages';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { StatusBadge, type StatusTone } from './status-badge';

export interface JobMenuItem {
  label: string;
  icon?: ComponentType<{ className?: string }>;
  onSelect: () => void;
  destructive?: boolean;
  testId?: string;
}

export interface JobHeaderProps {
  /** The D-Tools stage (Deposit Paid … Completed). Unknown or empty shows "No stage". */
  stage?: string | null;
  /** The job number, shown muted next to the stage ("J-2418"). */
  jobNumber?: string | null;
  /** The job's name ("Smith residence theater"). */
  title: ReactNode;
  customer?: ReactNode;
  /** The contract total, already formatted ("$48,500.00"). */
  total?: ReactNode;
  address?: string | null;
  /** The one thing to do now (Clock in, Send invoice, Complete visit). */
  primaryAction?: { label: string; icon?: ComponentType<{ className?: string }>; onClick?: () => void; href?: string; disabled?: boolean; testId?: string };
  /** Everything else, behind the square "…" button. */
  menu?: ReadonlyArray<JobMenuItem>;
  className?: string;
  testId?: string;
}

/** A directions link for an address: Apple Maps on iPhone, iPad and Mac, Google Maps elsewhere. */
export function directionsUrl(address: string, userAgent = typeof navigator === 'undefined' ? '' : navigator.userAgent) {
  const q = encodeURIComponent(address);
  return /iPhone|iPad|iPod|Macintosh/.test(userAgent) ? `https://maps.apple.com/?daddr=${q}` : `https://www.google.com/maps/dir/?api=1&destination=${q}`;
}

/** Badge tone of a stage: Completed is done (ok), a known stage is in progress (info), none is neutral. */
export function stageTone(stage: string | null | undefined): StatusTone {
  const i = projectStageOrder(stage);
  if (i >= PROJECT_STAGES.length) return 'neutral';
  return PROJECT_STAGES[i] === 'Completed' ? 'ok' : 'info';
}

/** The seven-stage progress strip on its own (also used in job lists on desktop). */
export function StageStrip({ stage, className }: { stage?: string | null; className?: string }) {
  const i = projectStageOrder(stage);
  const known = i < PROJECT_STAGES.length;
  return (
    <div className={className} data-testid="stage-strip">
      <div className="flex gap-1" role="img" aria-label={known ? `Stage ${i + 1} of ${PROJECT_STAGES.length}: ${PROJECT_STAGES[i]}` : 'No stage yet'}>
        {PROJECT_STAGES.map((s, k) => (
          <i key={s} className={cn('block h-1 flex-1 rounded-full', known && k <= i ? 'bg-brand' : 'bg-line')} data-done={known && k <= i ? '' : undefined} />
        ))}
      </div>
      <p className="mt-1 text-small text-ink-muted">
        {known ? `Stage ${i + 1} of ${PROJECT_STAGES.length}` : 'No stage yet'}
        {known && i < PROJECT_STAGES.length - 1 && ` · next: ${PROJECT_STAGES[i + 1]}`}
      </p>
    </div>
  );
}

export function JobHeader({ stage, jobNumber, title, customer, total, address, primaryAction: P, menu, className, testId = 'job-header' }: JobHeaderProps) {
  const i = projectStageOrder(stage);
  const stageLabel = i < PROJECT_STAGES.length ? PROJECT_STAGES[i] : 'No stage';
  return (
    <header className={cn('bg-surface p-4 max-md:-mx-4 md:rounded-xl md:border md:border-line md:p-5 md:shadow-card', className)} data-testid={testId}>
      <div className="mb-2 flex items-center gap-2">
        <StatusBadge tone={stageTone(stage)} testId="badge-job-stage">{stageLabel}</StatusBadge>
        {jobNumber && <span className="font-mono text-small tabular-nums text-ink-muted" data-testid="text-job-number">{jobNumber}</span>}
      </div>
      <h1 className="text-[24px] font-semibold leading-[30px] tracking-[-0.02em] text-ink" data-testid="text-job-title">{title}</h1>
      {(customer || total) && (
        <p className="mt-0.5 text-[15px] font-medium leading-[22px] text-ink-muted">
          {customer}
          {customer && total && ' · '}
          {total && <span className="font-mono tabular-nums">{total}</span>}
        </p>
      )}
      {address && (
        <div className="mt-3 flex items-start justify-between gap-3">
          <p className="min-w-0 text-[15px] leading-[22px] text-ink" data-testid="text-job-address">{address}</p>
          <Button variant="secondary" size="sm" asChild className="shrink-0">
            <a href={directionsUrl(address)} target="_blank" rel="noreferrer" data-testid="link-directions"><Navigation />Directions</a>
          </Button>
        </div>
      )}
      {(P || (menu && menu.length > 0)) && (
        <div className="mt-4 grid grid-cols-[minmax(0,1fr)_44px] gap-2">
          {P ? (
            <Button asChild={!!P.href} onClick={P.href ? undefined : P.onClick} disabled={P.disabled} className="min-h-11 w-full" data-testid={P.testId ?? 'button-job-primary'}>
              {P.href ? <Link href={P.href}>{P.icon && <P.icon />}{P.label}</Link> : <>{P.icon && <P.icon />}{P.label}</>}
            </Button>
          ) : <span />}
          {menu && menu.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="secondary" className="size-11 min-h-11 p-0" aria-label="More actions" data-testid="button-job-more"><MoreHorizontal className="!size-5" /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="min-w-52">
                {menu.map((m) => (
                  <DropdownMenuItem key={m.label} onSelect={m.onSelect} className={cn(m.destructive && 'text-danger focus:text-danger')} data-testid={m.testId}>
                    {m.icon && <m.icon />}{m.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      <StageStrip stage={stage} className="mt-4" />
    </header>
  );
}


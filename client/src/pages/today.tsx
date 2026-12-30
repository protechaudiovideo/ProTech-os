// The Today page (plan 5.2, TOD-001..TOD-009): the cards the server's providers built for this person, then a compact
// "All apps" grid. Each card links to the screen it is about; empty cards say so in plain words.
import { useState, type ReactNode } from 'react';
import { useAuth } from '@/hooks/use-auth';
import { CrewStops } from './timeclock-app/components/today-stops';
import { useCrewPlan } from './timeclock-app/hooks/use-crew-plan';
import { ReviewOperations } from './owner-review';
import { UpcomingProjects } from '@/components/upcoming-projects';
import { TodayDecisions } from './today-decisions';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, ExternalLink } from 'lucide-react';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/page-chrome';
import { cn } from '@/lib/utils';
import { directionsUrl } from '@/lib/directions';
import { CallsToMake } from './crm/calls-to-make';
import type { TodayCard, TodayCardItem, TodayTone, TodayView } from '@shared/today';

const longDate = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const external = (href: string) => /^https?:\/\//i.test(href);

const toneText: Record<TodayTone, string> = {
  default: 'text-ink-muted',
  attention: 'text-warn',
  good: 'text-ok',
};

/** A ProTech OS link, or an outside one (maps) in a new tab. */
function SmartLink({ href, children, ...rest }: { href: string; className?: string; children: ReactNode } & Record<string, unknown>) {
  if (external(href)) return <a href={href} target="_blank" rel="noreferrer" {...rest}>{children}</a>;
  return <Link href={href} {...rest}>{children}</Link>;
}

function ItemRow({ item, cardId }: { item: TodayCardItem; cardId: string }) {
  // Only the verified map row carries the installation address on its own.
  const directions = cardId === 'jobs-today' && item.id.startsWith('map-') && item.href && item.subtitle
    ? directionsUrl(item.subtitle) : null;
  const body = (
    <>
      <span aria-hidden className={cn('mt-[7px] size-2 shrink-0 rounded-full', item.tone === 'attention' ? 'bg-warn' : item.tone === 'good' ? 'bg-ok' : 'bg-ink-muted/40')} />
      <span className="min-w-0 flex-1">
        <span className={cn('block break-words text-[15px] font-medium leading-[22px]', directions ? 'text-brand' : 'text-ink')}>{item.title}</span>
        {item.subtitle && <span className={cn('block break-words text-small', directions ? 'text-brand' : 'text-ink-muted')}>{item.subtitle}</span>}
      </span>
      {item.badge && <StatusBadge tone={item.tone === 'attention' ? 'warn' : item.tone === 'good' ? 'ok' : 'neutral'} dot={false} className="mt-0.5">{item.badge}</StatusBadge>}
      {item.href && (external(item.href) ? <ExternalLink className="mt-1 size-3.5 shrink-0 text-ink-muted" /> : <ChevronRight className="mt-1 size-4 shrink-0 text-ink-muted/70" />)}
    </>
  );
  const cls = 'flex min-h-11 items-start gap-3 px-4 py-2.5';
  return (
    <li data-testid={`today-item-${cardId}-${item.id}`}>
      {item.href ? <SmartLink href={directions ?? item.href} title={directions ? 'Directions in Google Maps' : undefined} className={cn(cls, 'hover:bg-surface-sunk/60 active:bg-surface-sunk')}>{body}</SmartLink> : <div className={cls}>{body}</div>}
    </li>
  );
}

/** One card from the server, drawn as a grouped section: a small header (title, count, link), then plain rows. */
function TodayCardView({ card, crew }: { card: TodayCard; crew?: ReactNode }) {
  const tone = card.tone ?? 'default';
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? card.items : card.items.slice(0, 6);
  // A card that is only a status and one action (the clock card: "Not clocked in" · Clock in) is one clean row: the
  // title and its line on the left, a small button on the right, with no box inside the section (D-51).
  if (!card.items.length && !card.empty && card.action && !card.href && card.count == null) {
    return (
      <section className={cn('flex min-w-0 flex-col', card.wide && 'md:col-span-2')} data-testid={`card-today-${card.id}`}>
        <div data-glass-off="" className={cn('flex min-h-14 items-center gap-3 rounded-xl border border-line bg-surface px-4 py-2.5', crew && 'max-md:gap-2 max-md:px-3')}>
          <div className="min-w-0 flex-1">
            <h2 className={cn('break-words text-[15px] font-semibold leading-[22px]', tone === 'default' ? 'text-ink' : toneText[tone])}>{card.title}</h2>
            {crew}
            {card.summary && !(crew && tone === 'default') && <p className="break-words text-small text-ink-muted" data-testid={`text-today-summary-${card.id}`}>{card.summary}</p>}
          </div>
          <Button asChild size="sm" className="shrink-0" data-testid={`button-today-action-${card.id}`}>
            <SmartLink href={card.action.href}>{card.action.label}</SmartLink>
          </Button>
        </div>
      </section>
    );
  }
  if (!card.items.length && card.empty && !card.summary && !card.action && !card.count) {
    return (
      <section data-testid={`card-today-${card.id}`} className={cn('flex min-w-0 items-start gap-1 border-b border-line', card.wide && 'md:col-span-2')}>
        <details className="min-w-0 flex-1">
          <summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
            {card.title} <span className="ml-1 tabular-nums text-ink-muted" data-testid={`text-today-count-${card.id}`}>{card.count ?? 0}</span>
          </summary>
          <p className="pb-3 text-sm text-ink-muted" data-testid={`text-today-empty-${card.id}`}>{card.empty}</p>
        </details>
        {card.href && <Button asChild variant="ghost" tone="brand" className="max-w-[52%] whitespace-normal" data-testid={`link-today-${card.id}`}>
          <SmartLink href={card.href}>{card.linkLabel ?? 'Open'} <ChevronRight /></SmartLink>
        </Button>}
      </section>
    );
  }
  return (
    <section className={cn('flex min-w-0 flex-col', card.wide && 'md:col-span-2')} data-testid={`card-today-${card.id}`}>
      <div className="flex min-h-8 items-center justify-between gap-3 px-1 pb-1">
        <h2 className={cn('flex min-w-0 items-baseline gap-2 text-[15px] font-semibold leading-[22px]', tone === 'default' ? 'text-ink' : toneText[tone])}>
          <span className="min-w-0">{card.title}</span>
          {card.count != null && (
            <span className={cn('text-small font-semibold tabular-nums', card.count ? toneText[tone] : 'text-ink-muted')} data-testid={`text-today-count-${card.id}`}>
              {card.count}
            </span>
          )}
        </h2>
        {card.href && (
          <Button asChild size="sm" variant="ghost" tone="brand" className="-mr-2 shrink-0" data-testid={`link-today-${card.id}`}>
            <SmartLink href={card.href}>{card.linkLabel ?? 'Open'} <ChevronRight /></SmartLink>
          </Button>
        )}
      </div>
      {card.summary && <p className="-mt-1 px-1 pb-1.5 text-small text-ink-muted" data-testid={`text-today-summary-${card.id}`}>{card.summary}</p>}
      <div data-glass-off="" className="flex-1 overflow-hidden rounded-xl border border-line bg-surface">
        {card.items.length ? (
          <>
            <ul className="divide-y divide-line">{shown.map((i) => <ItemRow key={i.id} item={i} cardId={card.id} />)}</ul>
            {card.items.length > 6 && (
              <Button type="button" variant="ghost" aria-expanded={expanded}
                tone="brand" className="w-full rounded-none border-t border-line"
                onClick={() => setExpanded(value => !value)}>
                {expanded ? 'Show fewer' : 'Show ' + (card.items.length - 6) + ' more'}
              </Button>
            )}
          </>
        ) : card.empty ? (
          <p className="px-4 py-3 text-small text-ink-muted" data-testid={`text-today-empty-${card.id}`}>{card.empty}</p>
        ) : null}
        {card.action && (
          <div className={cn('px-4 py-2', (card.items.length > 0 || !!card.empty) && 'border-t border-line')}>
            <Button asChild size="sm" data-testid={`button-today-action-${card.id}`}>
              <SmartLink href={card.action.href}>{card.action.label}</SmartLink>
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

export function TodaySection() {
  const { user } = useAuth();
  const plan = useCrewPlan(user && user.access.timeclock && user.access.timeclock !== 'none' ? user.id : undefined);
  const hasPlan = !!plan.data?.stops.length;
  // The plan can arrive before the Today cards. Preserve the worker’s choice
  // when it moves from the loading view into the grid or the clock card.
  const [expandedCrewDay, setExpandedCrewDay] = useState<string | null>(null);
  const crewDay = user && plan.data ? `${user.id}:${plan.data.today}` : null;
  const crew = (hasPlan || plan.isError) && <CrewStops plan={plan} compact more={{
    open: !!crewDay && expandedCrewDay === crewDay,
    onChange: open => setExpandedCrewDay(open ? crewDay : null),
  }} />;
  const { data, isLoading, error } = useQuery<TodayView>({ queryKey: ['/api/today'], refetchInterval: 120_000 });
  return (
    <>
      <PageHeader
        className="mb-4"
        title="Today"
        actions={data?.canReviewOperations ? <ReviewOperations /> : undefined}
        description={data ? `${data.greeting} · ${longDate(data.date)}` : ' '}
      />
      {(error || !data) && crew}
      {isLoading ? (
        <div className="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-28 rounded-xl" />)}
        </div>
      ) : error || !data ? (
        <p className="rounded-xl border border-line bg-surface px-4 py-3 text-small text-ink-muted">Today’s cards could not load. Try again in a minute.</p>
      ) : data.cards.length === 0 ? crew || (
        <p className="rounded-xl border border-line bg-surface px-4 py-3 text-small text-ink-muted" data-testid="text-today-nothing">Nothing needs you today. Your apps are below.</p>
      ) : (
        <div className={cn("grid grid-cols-1 gap-x-5 gap-y-5 md:grid-cols-2 xl:grid-cols-3", hasPlan && "max-md:gap-y-4")} data-testid="grid-today" data-role={data.role}>
          {!data.cards.some(c => c.id === 'clock' && !c.error) && crew}
          {data.cards.map((c) => !c.error && c.id === 'upcoming-projects' && c.items.length > 0
            ? <UpcomingProjects key={c.id} card={c} />
            : !c.error && c.id === 'calls-to-make'
            ? <CallsToMake key={c.id} card={c} date={data.date} />
            : !c.error && (c.id === 'proposal-calls' || c.id === 'quality-examples')
              ? <TodayDecisions key={c.id} card={c} today={data.date} />
            : <TodayCardView key={c.id} crew={c.id === 'clock' && !c.error ? crew : undefined}
                card={hasPlan && c.id === 'jobs-today' && !c.error
                  ? { ...c, title: 'Project schedule', empty: 'No project visits on the calendar.' }
                  : c} />)}
        </div>
      )}
    </>
  );
}

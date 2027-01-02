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
import { ChevronRight, CircleCheck, ExternalLink, TriangleAlert } from 'lucide-react';
import { TodayHeading, TodayPanel } from '@/components/today-panel';
import { groupedRows, listSurface, rowDividers, rowPad, rowTitle } from '@/components/ui/collection-styles';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { StatusBadge } from '@/components/ds';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/page-chrome';
import { cn } from '@/lib/utils';
import { directionsUrl } from '@/lib/directions';
import { CallsToMake } from './crm/calls-to-make';
import type { TodayCard, TodayCardItem, TodayView } from '@shared/today';

const longDate = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const external = (href: string) => /^https?:\/\//i.test(href);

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
      <span className="min-w-0 flex-1">
        <span className={cn('block', rowTitle, directions && 'text-brand')}>{item.title}</span>
        {item.subtitle && <span className={cn('block text-small tabular-nums', directions ? 'text-brand' : 'text-ink-muted')}>{item.subtitle}</span>}
      </span>
      {item.badge ? (
        <StatusBadge tone={item.tone === 'attention' ? 'warn' : item.tone === 'good' ? 'ok' : 'neutral'}
          dot={false} wrap className="max-w-[40%] text-right tabular-nums">{item.badge}</StatusBadge>
      ) : item.tone === 'attention' ? <TriangleAlert aria-label="Needs attention" className="size-icon shrink-0 text-warn" />
        : item.tone === 'good' ? <CircleCheck aria-label="Complete" className="size-icon shrink-0 text-ok" /> : null}
      {item.href && (external(item.href) ? <ExternalLink aria-hidden className="size-icon shrink-0 text-ink-muted" /> : <ChevronRight aria-hidden className="size-icon shrink-0 text-ink-muted" />)}
    </>
  );
  const cls = cn(rowPad, 'flex min-h-control-row items-center gap-2');
  return (
    <li data-testid={`today-item-${cardId}-${item.id}`}>
      {item.href ? <SmartLink href={directions ?? item.href} title={directions ? 'Directions in Google Maps' : undefined}
        className={cn(cls, 'hover:bg-surface-sunk/60 active:bg-surface-sunk focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand')}>{body}</SmartLink>
        : <div className={cls}>{body}</div>}
    </li>
  );
}

function CardLink({ card }: { card: TodayCard }) {
  if (!card.href) return null;
  return (
    <Button asChild size="sm" variant="ghost" tone="brand" inset="flush" className="max-w-full whitespace-normal"
      data-testid={`link-today-${card.id}`}>
      <SmartLink href={card.href}>{card.linkLabel ?? 'Open'} <ChevronRight aria-hidden /></SmartLink>
    </Button>
  );
}

// Only generic empty cards can share a list. Interactive providers have
// controls of their own even when they return no items.
function groupCards(cards: TodayCard[]) {
  const groups: (TodayCard | TodayCard[])[] = [];
  const empty: TodayCard[] = [];
  function flush() {
    // Balance the final four checks as two pairs to avoid an isolated row.
    while (empty.length) groups.push(empty.splice(0, empty.length === 4 ? 2 : 3));
  }
  for (const card of cards) {
    const interactive = ['calls-to-make', 'proposal-calls', 'quality-examples'].includes(card.id);
    if (!interactive && !card.error && !card.items.length && card.empty && !card.summary && !card.action && !card.count) {
      empty.push(card);
    } else {
      flush();
      groups.push(card);
    }
  }
  flush();
  return groups;
}

function QuietChecks({ cards }: { cards: TodayCard[] }) {
  return (
    <div data-glass-off="" className={cn(groupedRows, 'min-w-0 grow basis-xs rounded-surface')}>
      {cards.map(card => (
        <section key={card.id} data-testid={`card-today-${card.id}`}
          className="flex min-w-0 items-start gap-2 px-3 [overflow-wrap:anywhere]">
          <details className="min-w-0 flex-1">
            <DisclosureSummary density="row" className="focus-visible:-outline-offset-2" contentClassName="flex-initial">
              {card.title}
              {card.count != null && <span className="ml-2 tabular-nums text-ink-muted" data-testid={`text-today-count-${card.id}`}>{card.count}</span>}
            </DisclosureSummary>
            <p className="pb-2 text-small text-ink-muted" data-testid={`text-today-empty-${card.id}`}>{card.empty}</p>
          </details>
          {card.href && <div className="flex min-h-control-row max-w-1/2 items-center"><CardLink card={card} /></div>}
        </section>
      ))}
    </div>
  );
}

function TodayCardView({ card, crew }: { card: TodayCard; crew?: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? card.items : card.items.slice(0, 6);
  if (card.error) {
    return (
      <TodayPanel card={card}>
        <div role="alert" className="flex items-start gap-2 px-3 py-2">
          <TriangleAlert aria-hidden className="mt-1 size-icon shrink-0 text-danger" />
          <div>
            <h2 className="text-body-strong">{card.title}</h2>
            <p data-testid={`text-today-empty-${card.id}`} className="text-small text-ink-muted">{card.empty}</p>
          </div>
        </div>
      </TodayPanel>
    );
  }
  const action = card.action && (
    <Button asChild variant={card.id === 'clock' ? 'default' : 'secondary'} size="sm" className="max-w-full whitespace-normal"
      data-testid={`button-today-action-${card.id}`}>
      <SmartLink href={card.action.href}>{card.action.label}</SmartLink>
    </Button>
  );
  if (!card.items.length && !card.empty && card.action && !card.href && card.count == null) {
    return (
      <TodayPanel card={card}>
        <div className="flex min-h-14 items-center gap-2 px-3 py-2">
          <div className="min-w-0 flex-1">
            <h2 className={cn('text-heading', card.tone === 'good' && 'text-ok', card.tone === 'attention' && 'text-warn')}>{card.title}</h2>
            {crew}
            {card.summary && !(crew && (!card.tone || card.tone === 'default')) &&
              <p className="text-small text-ink-muted" data-testid={`text-today-summary-${card.id}`}>{card.summary}</p>}
          </div>
          {action}
        </div>
      </TodayPanel>
    );
  }
  return (
    <TodayPanel card={card}>
      <TodayHeading card={card} action={card.href && <CardLink card={card} />}
        summary={card.summary && <span data-testid={`text-today-summary-${card.id}`}>{card.summary}</span>} />
      {card.items.length > 0 && (
        <>
          <ul className={rowDividers}>{shown.map(i => <ItemRow key={i.id} item={i} cardId={card.id} />)}</ul>
          {card.items.length > 6 && (
            <div className="border-t border-line">
              <Button type="button" variant="ghost" aria-expanded={expanded}
                tone="brand" className="w-full" onClick={() => setExpanded(value => !value)}>
                {expanded ? 'Show fewer' : 'Show ' + (card.items.length - 6) + ' more'}
              </Button>
            </div>
          )}
        </>
      )}
      {(!card.items.length || action) && (
        <div className={cn('flex flex-wrap items-center gap-2 px-3 py-2', card.items.length > 0 && 'border-t border-line')}>
          {!card.items.length && card.empty && (
            <p className="min-w-0 grow basis-40 text-small text-ink-muted" data-testid={`text-today-empty-${card.id}`}>{card.empty}</p>
          )}
          {action}
        </div>
      )}
    </TodayPanel>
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
  const cards = data?.cards.map(card => hasPlan && card.id === 'jobs-today' && !card.error
    ? { ...card, title: 'Project schedule', empty: 'No project visits on the calendar.' }
    : card) ?? [];
  return (
    <>
      <PageHeader
        className="mb-3 [overflow-wrap:anywhere]"
        title="Today"
        actions={data?.canReviewOperations ? <ReviewOperations /> : undefined}
        description={data ? <><span className="text-body-strong text-ink">{data.greeting}</span> · <time dateTime={data.date}>{longDate(data.date)}</time></> : ' '}
      />
      {(error || !data) && crew}
      {isLoading ? (
        <div role="status" aria-label="Loading Today" className="grid gap-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-24 rounded-surface" />)}
        </div>
      ) : error || !data ? (
        <p role="alert" className={cn(listSurface, 'px-3 py-3 text-small text-ink-muted')}>Today’s cards could not load. Try again in a minute.</p>
      ) : data.cards.length === 0 ? crew || (
        <p className={cn(listSurface, 'px-3 py-3 text-small text-ink-muted')} data-testid="text-today-nothing">Nothing needs you today. Your apps are below.</p>
      ) : (
        <div className="flex flex-wrap items-start gap-3" data-testid="grid-today" data-role={data.role}>
          {!cards.some(c => c.id === 'clock' && !c.error) && crew &&
            <div className="min-w-0 basis-full empty:hidden">{crew}</div>}
          {groupCards(cards).map(card => {
            if (Array.isArray(card)) return <QuietChecks key={'quiet-' + card[0].id} cards={card} />;
            if (!card.error) {
              if (card.id === 'upcoming-projects' && card.items.length) return <UpcomingProjects key={card.id} card={card} />;
              if (card.id === 'calls-to-make') return <CallsToMake key={card.id} card={card} date={data.date} />;
              if (card.id === 'proposal-calls' || card.id === 'quality-examples') {
                return <TodayDecisions key={card.id} card={card} today={data.date} />;
              }
            }
            return <TodayCardView key={card.id} card={card} crew={card.id === 'clock' && !card.error ? crew : undefined} />;
          })}
        </div>
      )}
    </>
  );
}

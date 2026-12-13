// The Today page (plan 5.2, TOD-001..TOD-009): the cards the server's providers built for this person, then a compact
// "All apps" grid. Each card links to the screen it is about; empty cards say so in plain words.
import type { ReactNode } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronRight, ExternalLink } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PageHeader } from '@/components/page-chrome';
import { cn } from '@/lib/utils';
import type { TodayCard, TodayCardItem, TodayTone, TodayView } from '@shared/today';

const longDate = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
const external = (href: string) => /^https?:\/\//i.test(href);

const toneText: Record<TodayTone, string> = {
  default: 'text-foreground',
  attention: 'text-amber-600 dark:text-amber-400',
  good: 'text-emerald-600 dark:text-emerald-400',
};

/** A ProTech OS link, or an outside one (maps) in a new tab. */
function SmartLink({ href, children, ...rest }: { href: string; className?: string; children: ReactNode } & Record<string, unknown>) {
  if (external(href)) return <a href={href} target="_blank" rel="noreferrer" {...rest}>{children}</a>;
  return <Link href={href} {...rest}>{children}</Link>;
}

function ItemRow({ item, cardId }: { item: TodayCardItem; cardId: string }) {
  const body = (
    <>
      <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', item.tone === 'attention' ? 'bg-amber-500' : item.tone === 'good' ? 'bg-emerald-500' : 'bg-muted-foreground/40')} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{item.title}</span>
        {item.subtitle && <span className="block truncate text-xs text-muted-foreground">{item.subtitle}</span>}
      </span>
      {item.badge && <Badge variant={item.tone === 'attention' ? 'default' : 'secondary'} className="shrink-0">{item.badge}</Badge>}
      {item.href && (external(item.href) ? <ExternalLink className="size-4 shrink-0 text-muted-foreground" /> : <ChevronRight className="size-4 shrink-0 text-muted-foreground" />)}
    </>
  );
  const cls = 'flex items-start gap-3 px-4 py-2.5';
  return (
    <li data-testid={`today-item-${cardId}-${item.id}`}>
      {item.href ? <SmartLink href={item.href} className={cn(cls, 'hover-elevate')}>{body}</SmartLink> : <div className={cls}>{body}</div>}
    </li>
  );
}

function TodayCardView({ card }: { card: TodayCard }) {
  return (
    <Card className={cn('flex flex-col', card.wide && 'md:col-span-2')} data-testid={`card-today-${card.id}`}>
      <CardHeader className="flex flex-row items-start gap-3 space-y-0 pb-3">
        <div className="min-w-0 flex-1">
          <CardTitle className={cn('font-heading text-base', toneText[card.tone ?? 'default'])}>{card.title}</CardTitle>
          {card.summary && <p className="mt-1 text-sm text-muted-foreground" data-testid={`text-today-summary-${card.id}`}>{card.summary}</p>}
        </div>
        {card.count != null && (
          <span className={cn('font-heading text-2xl font-semibold tabular-nums', card.count ? toneText[card.tone ?? 'default'] : 'text-muted-foreground')} data-testid={`text-today-count-${card.id}`}>
            {card.count}
          </span>
        )}
      </CardHeader>
      <CardContent className="flex flex-1 flex-col p-0">
        {card.items.length ? (
          <ul className="divide-y border-t">{card.items.map((i) => <ItemRow key={i.id} item={i} cardId={card.id} />)}</ul>
        ) : card.empty ? (
          <p className="border-t px-4 py-4 text-sm text-muted-foreground" data-testid={`text-today-empty-${card.id}`}>{card.empty}</p>
        ) : null}
        {(card.action || card.href) && (
          <div className="mt-auto flex flex-wrap items-center gap-2 border-t px-4 py-2.5">
            {card.action && (
              <Button asChild size="sm" data-testid={`button-today-action-${card.id}`}>
                <SmartLink href={card.action.href}>{card.action.label}</SmartLink>
              </Button>
            )}
            {card.href && (
              <Button asChild size="sm" variant="ghost" className="ml-auto" data-testid={`link-today-${card.id}`}>
                <SmartLink href={card.href}>{card.linkLabel ?? 'Open'} <ArrowRight /></SmartLink>
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function TodaySection() {
  const { data, isLoading, error } = useQuery<TodayView>({ queryKey: ['/api/today'], refetchInterval: 120_000 });
  return (
    <>
      <PageHeader
        title="Today"
        description={data ? `${data.greeting} · ${longDate(data.date)}` : ' '}
      />
      {isLoading ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {[0, 1, 2].map((i) => <Skeleton key={i} className="h-40" />)}
        </div>
      ) : error || !data ? (
        <Card><CardContent className="py-6 text-sm text-muted-foreground">Today’s cards could not load. Try again in a minute.</CardContent></Card>
      ) : data.cards.length === 0 ? (
        <Card><CardContent className="py-6 text-sm text-muted-foreground" data-testid="text-today-nothing">Nothing needs you today. Your apps are below.</CardContent></Card>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3" data-testid="grid-today" data-role={data.role}>
          {data.cards.map((c) => <TodayCardView key={c.id} card={c} />)}
        </div>
      )}
    </>
  );
}

import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleMinus, Clock3 } from 'lucide-react';
import { Link } from 'wouter';
import { equipmentSteps, stepLabels, type EquipmentDates, type EquipmentProgress, type EquipmentState } from '@shared/equipment-progress';
import type { TodayCard, TodayCardItem } from '@shared/today';
import { TodayHeading, TodayPanel } from '@/components/today-panel';
import { rowPad, rowTitle } from '@/components/ui/collection-styles';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { ApiError, post } from '@/lib/api';
import { cn } from '@/lib/utils';

function day(date: string, weekday = false) {
  return new Date(date + 'T12:00:00Z').toLocaleDateString('en-US', {
    timeZone: 'UTC', month: 'short', day: 'numeric', weekday: weekday ? 'short' : undefined,
  });
}

const labels = {
  complete: 'Complete', waiting: 'Pending', due: 'Due today', overdue: 'Overdue', unknown: 'Unverified', exempt: 'Not needed',
};
const tone = (state: EquipmentState) => state === 'complete' ? 'text-ok'
  : state === 'overdue' || state === 'due' ? 'text-danger' : state === 'waiting' ? 'text-warn' : 'text-ink-muted';

function Marker({ step }: { step: EquipmentProgress['steps'][number] }) {
  const label = stepLabels[step.key] + ' · ' + labels[step.state];
  const done = step.state === 'complete';
  const late = step.state === 'overdue' || step.state === 'due';
  const Icon = done ? CircleCheck : late ? CircleAlert : step.state === 'waiting' ? Clock3 : CircleMinus;
  return <span role="img" aria-label={label} title={label} className={cn('shrink-0', tone(step.state))}>
    <Icon aria-hidden className="size-3.5" />
  </span>;
}

const explanations = {
  accounted: 'Includes stock, orders, requests and client supplies.',
  ordered: 'Counts placed orders and allocated stock.',
  processed: 'Counted and cleared for use after required tests.',
  staged: 'In a bin, loaded or installed.',
};

function Details({ item, close }: { item: TodayCardItem; close: () => void }) {
  const data = item.equipment!;
  const [editing, setEditing] = useState(false);
  const [dates, setDates] = useState<EquipmentDates>(data.overrides);
  const cache = useQueryClient();
  const refresh = () => cache.invalidateQueries({ queryKey: ['/api/today'], exact: true });
  const save = useMutation({
    mutationFn: () => post('/api/today/equipment-deadlines', {
      jobId: data.jobId, projectId: data.projectId, revision: data.revision, ...dates,
    }),
    onSuccess: async () => { await refresh(); close(); },
    onError: err => { if (err instanceof ApiError && err.status === 409) void refresh(); },
  });
  const changed = equipmentSteps.some(key => dates[key] !== data.overrides[key]);
  return <>
    <DialogHeader>
      <DialogTitle>{editing ? 'Equipment deadlines' : item.title}</DialogTitle>
      <DialogDescription>{editing ? item.title + ' · ' : ''}{day(data.date, true)} · {editing ? 'Eastern time' : 'Project equipment'}</DialogDescription>
    </DialogHeader>
    {editing ? <form onSubmit={event => { event.preventDefault(); if (changed && !save.isPending) save.mutate(); }}>
      <LayoutStack>
        <p className="text-small text-ink-muted">An unfinished step turns the project red on its deadline. Automatic dates follow the schedule. Custom dates stay fixed if the visit moves.</p>
        {data.steps.map(({ key, automatic }) => <LayoutStack key={key} space="tight">
          <LayoutRow className="justify-between">
            <Label htmlFor={'due-' + key}>{stepLabels[key]}</Label>
            <span className="text-small text-ink-muted">
              {dates[key] ? <Button variant="ghost" size="inline" tone="brand" type="button" disabled={save.isPending}
                aria-label={'Reset ' + stepLabels[key] + ' to automatic'}
                onClick={() => setDates({ ...dates, [key]: null })}>Reset to {day(automatic)}</Button> : 'Automatic'}
            </span>
          </LayoutRow>
          <Input id={'due-' + key} type="date" disabled={save.isPending}
            value={dates[key] ?? automatic}
            onChange={e => setDates({ ...dates, [key]: e.currentTarget.value || null })} />
        </LayoutStack>)}
        {save.error && <p role="alert" className="text-small text-danger">{save.error.message}</p>}
        <DialogFooter layout="compact">
          <Button variant="ghost" type="button" disabled={save.isPending} onClick={() => {
            setDates(data.overrides); setEditing(false); save.reset();
          }}>Cancel</Button>
          <Button type="submit" disabled={!changed || save.isPending}>{save.isPending ? 'Saving…' : 'Save deadlines'}</Button>
        </DialogFooter>
      </LayoutStack>
    </form> : <>
      {data.note && <p className="text-small text-warn">{data.note}</p>}
      <ul className="divide-y divide-line">
        {data.steps.map(step => <li key={step.key} className="py-2 first:pt-0 last:pb-0">
          <LayoutRow>
            <Marker step={step} />
            <span className="text-control font-semibold">{stepLabels[step.key]}</span>
            {!!step.total && <span className="text-small tabular-nums text-ink-muted">{step.complete} of {step.total}</span>}
            <span className={cn('ml-auto text-small font-medium', tone(step.state))}>
              {step.state === 'waiting' ? 'By ' + day(step.deadline) : step.state === 'overdue' ? 'Overdue · ' + day(step.deadline) : labels[step.state]}
            </span>
          </LayoutRow>
          <p className="text-small text-ink-muted">{explanations[step.key]}</p>
          {!!step.remaining.length && <p className="text-small">Open · {step.remaining.join(', ')}
            {step.total - step.complete > step.remaining.length && ' and ' + (step.total - step.complete - step.remaining.length) + ' more'}</p>}
        </li>)}
      </ul>
      <LayoutStack space="tight">
        {data.lists.map(list => <LayoutRow key={list.id} wrap={false} className="justify-between">
          <div className="flex min-w-0">
            <Button asChild size="sm" variant="ghost" tone="brand" inset="flush" className="max-w-full whitespace-normal">
              <Link href={'/jobs/projects/' + encodeURIComponent(list.id)}>{data.lists.length > 1 ? list.name : 'Materials list'} <ChevronRight /></Link>
            </Button>
          </div>
          {data.canStage && <Button asChild size="sm" variant="ghost" tone="brand" inset="flush" className="shrink-0">
            <Link href={'/inventory/staging?projectId=' + encodeURIComponent(list.id)}
              aria-label={data.lists.length > 1 ? 'Staging for ' + list.name : undefined}>Staging <ChevronRight /></Link>
          </Button>}
        </LayoutRow>)}
        <DialogFooter layout="compact">
          {data.jobId && <Button variant="outline" asChild><Link href={item.href!}>Open project</Link></Button>}
          {data.canEdit && <Button onClick={() => setEditing(true)}>Edit deadlines</Button>}
        </DialogFooter>
      </LayoutStack>
    </>}
  </>;
}

export function UpcomingProjects({ card }: { card: TodayCard }) {
  const [expanded, setExpanded] = useState(false);
  const [selected, select] = useState<TodayCardItem>();
  const overdue = card.items.filter(i => i.equipment?.status === 'overdue').length;
  const due = card.items.filter(i => i.equipment?.status === 'due').length;
  const attention = overdue && due ? (due + overdue) + ' urgent' : overdue ? overdue + ' overdue' : due ? due + ' due' : null;
  const shown = expanded ? card.items : card.items.slice(0, 3);
  // Keep a single reading column on tablets. Pair four expanded projects
  // instead of leaving the final project alone on a second desktop row.
  const columns = shown.length === 2 || shown.length === 4 ? 2 : 3;
  return <TodayPanel card={card} full>
    <TodayHeading card={card} count={null}
      context={attention && <span className="text-small font-medium tabular-nums text-danger">{attention}</span>}
      summary={card.summary}
      action={card.items.length > 3 && (
        <Button variant="ghost" size="sm" inset="flush" tone="brand"
          aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? 'Fewer' : 'All ' + card.items.length}
          <ChevronDown aria-hidden className={expanded ? 'rotate-180' : undefined} />
        </Button>
      )} />
    <ul className={cn('grid grid-cols-1 divide-y divide-line @5xl:divide-y-0',
      shown.length > 1 && (columns === 2 ? '@5xl:grid-cols-2' : '@5xl:grid-cols-3'))}>
      {shown.map((item, index) => {
        const data = item.equipment!;
        return <li key={item.id} className={cn('@container/project grid min-w-0 border-line',
          index % columns !== 0 && '@5xl:border-l', index >= columns && '@5xl:border-t')}>
          <Button surface="row" aria-haspopup="dialog" data-testid={'equipment-' + item.id} onClick={() => select(item)}>
            <span className={cn(rowPad, 'flex min-h-control-row min-w-0 flex-1 items-center gap-2')}>
              <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
                <span className={cn(rowTitle, 'min-w-0 basis-full @xl/project:flex-1')}>{item.title}</span>
                <time dateTime={data.date} className="text-small tabular-nums text-ink-muted">{day(data.date, true)}</time>
                <span className="ml-auto flex flex-wrap items-center justify-end gap-x-2 gap-y-1 @xl/project:w-52">
                  <span className="inline-flex gap-1">{data.steps.map(step => <Marker key={step.key} step={step} />)}</span>
                  <span className={cn('text-right text-label font-semibold tabular-nums @xs/project:min-w-28', tone(data.status))}>{item.badge}</span>
                </span>
              </span>
              <ChevronRight aria-hidden className="size-icon shrink-0 text-ink-muted" />
            </span>
          </Button>
        </li>;
      })}
    </ul>
    <Dialog open={!!selected} onOpenChange={open => { if (!open) select(undefined); }}>
      <DialogContent viewport="compact" inset="compact">
        {selected && <Details item={selected} close={() => select(undefined)} />}
      </DialogContent>
    </Dialog>
  </TodayPanel>;
}

import { useEffect, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useRoute } from 'wouter';
import { ChevronRight } from 'lucide-react';
import { ACTIVITY_APPS, activityAction, activityName, type ActivityPageData, type AppChange } from '@shared/activity';
import { useAuth } from '@/hooks/use-auth';
import { get } from '@/lib/api';
import { PageHeader } from '@/components/page-chrome';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { SearchField } from '@/components/ui/search-field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LoadError } from '@/components/load-error';
import { PageTools } from '@/shell/PageTools';
import { Group, GroupNote } from './grouped';

function Filter({ name, choices, value, change }: {
  name: string; choices: Record<string, string>; value: string; change: (v: string) => void;
}) {
  return <Select value={value} onValueChange={change}>
    <SelectTrigger aria-label={name} density="compact" className="min-w-0"><SelectValue /></SelectTrigger>
    <SelectContent>{Object.entries(choices).map(([key,label]) => <SelectItem key={key} value={key}>{label}</SelectItem>)}</SelectContent>
  </Select>;
}
const readable = (name: string) => name.replaceAll('_',' ').replace(/^qty /,'quantity ').replace(/^is /,'');
function changeTitle(item: AppChange) {
  const entity = readable(item.entity);
  const key = item.label.replace(/^(event:|app:|company:)/, '').replaceAll(/[_:-]/g, ' ');
  const label = ['notification_preference','company_setting','feature'].includes(item.entity) ? key : item.label;
  return activityAction[item.action] + ' ' + entity + (label.toLowerCase() === entity.toLowerCase() ? '' : ' · ' + label);
}
const timestamp = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const sources = { all: 'All sources', user: 'People', bot: 'Bots', system: 'System', device: 'Devices' };
const appChoices = Object.fromEntries([['all','All apps'], ...ACTIVITY_APPS.map(a => [a.key, a.name]).sort((a,b) => a[1].localeCompare(b[1]))]);

function Entry({ item, all }: { item: AppChange; all: boolean }) {
  const delta = item.changes ?? [];
  const first = delta[0];
  return <Collapsible className="group" data-testid="activity-row">
    <CollapsibleTrigger className="flex w-full cursor-pointer items-center gap-2 px-4 py-2.5 text-left hover:bg-accent">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="min-w-0 break-words text-sm font-medium">{changeTitle(item)}</span>
          <time className="shrink-0 text-xs tabular-nums text-ink-muted" dateTime={item.at}>{timestamp.format(new Date(item.at))}</time>
        </div>
        <p className="break-words text-small text-ink-muted">{item.actor}{item.actorKind === 'bot' && ' (bot)'}{all && ' · ' + activityName(item.module)}
          {first && <> · {readable(first.field)}{'before' in first && <> {first.before ?? '—'} → {first.after ?? '—'}</>}{delta.length > 1 && ' +' + (delta.length - 1)}</>}
        </p>
      </div>
      <ChevronRight className="size-4 shrink-0 text-ink-muted group-data-[state=open]:rotate-90" aria-hidden />
    </CollapsibleTrigger>
    <CollapsibleContent className="[overflow-wrap:anywhere] bg-surface-sunk px-4 py-3 text-small">
      <p className="mb-1 font-medium">{activityName(item.module)} · {sources[item.actorKind]} · {new Date(item.at).toLocaleString()}</p>
      <dl>{delta.map(d => <div key={d.field} className="flex flex-wrap justify-between gap-x-3 py-1">
        <dt className="capitalize text-ink-muted">{readable(d.field)}</dt>
        <dd>{'before' in d || 'after' in d ? <>{d.before ?? '—'} → {d.after ?? '—'}</> : 'Changed'}</dd>
      </div>)}</dl>
      <p className="break-all text-xs text-ink-muted">Record {item.entityId}</p>
    </CollapsibleContent>
  </Collapsible>;
}

export function ActivityPage() {
  const [, params] = useRoute('/activity/:app');
  const app = params?.app ?? 'all';
  return <History key={app} app={app} />;
}

function History({ app }: { app: string }) {
  const { user } = useAuth();
  const [input,setInput] = useState('');
  const [q,setQuery] = useState('');
  const [source,setSource] = useState('all');
  const [action,setAction] = useState('all');
  const [days,setDays] = useState('21');
  const [module,setModule] = useState(app);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(input.trim()), 200);
    return () => clearTimeout(timer);
  }, [input]);
  const filters = new URLSearchParams({ module, days });
  if (q) filters.set('q', q);
  if (action !== 'all') filters.set('action', action);
  if (source !== 'all') filters.set('source', source);
  const history = useInfiniteQuery({
    queryKey: ['/api/activity',user?.id,filters.toString()],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const query = new URLSearchParams(filters);
      if (pageParam) query.set('cursor', pageParam);
      return get<ActivityPageData>('/api/activity?' + query);
    },
    getNextPageParam: last => last.next ?? undefined,
    staleTime: 0, gcTime: 0, retry: false, refetchInterval: 60_000,
  });
  const items = history.data?.pages.flatMap(p => p.items);
  const filtered = q || source !== 'all' || action !== 'all' || days !== '21' || module !== app;
  return <LayoutStack className="mx-auto max-w-4xl">
    <PageHeader title={app === 'all' ? 'All activity' : activityName(app) + ' activity'} />
    <PageTools searchWidth="wide" search={
      <SearchField inToolbar variant="embedded" label="Search activity" placeholder="Search activity" maxLength={120}
        value={input} onChange={e => setInput(e.target.value)} data-testid="activity-search" />
    } />
    <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
      {app === 'all' && user?.isAdmin && <Filter name="App" choices={appChoices} value={module} change={setModule} />}
      <Filter name="Source" choices={sources} value={source} change={setSource} />
      <Filter name="Action" choices={{ all: 'All actions', ...activityAction }} value={action} change={setAction} />
      <Filter name="Period" choices={{ '21': 'Last 21 days', '7': 'Last 7 days', '1': 'Last 24 hours' }} value={days} change={setDays} />
    </div>
    {(filtered || history.data?.pages[0].visibility === 'own') && <LayoutRow>
      {history.data?.pages[0].visibility === 'own' && <span className="text-small text-ink-muted">Your changes only</span>}
      {filtered && <Button size="sm" variant="ghost" tone="brand" onClick={() => {
        setInput(''); setQuery(''); setSource('all'); setAction('all'); setDays('21'); setModule(app);
      }}>Clear filters</Button>}
    </LayoutRow>}
    {history.error ? <LoadError label="activity" error={history.error} retry={() => void history.refetch()} /> :
      <Group>
        {!items ? <GroupNote>Loading activity…</GroupNote> : !items.length ?
          <GroupNote>{filtered ? 'No matching changes' : 'No changes in the last 21 days. Saved changes will appear here.'}</GroupNote>
          : items.map(item => <Entry key={item.id} item={item} all={app === 'all'} />)}
      </Group>}
    {history.hasNextPage && <Button variant="outline" onClick={() => void history.fetchNextPage()} disabled={history.isFetching}>
      {history.isFetchingNextPage ? 'Loading…' : 'Show earlier changes'}
    </Button>}
  </LayoutStack>;
}

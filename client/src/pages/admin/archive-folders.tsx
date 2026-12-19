import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fieldClass } from '@/components/ui/kit-styles';
import { get, post } from '@/lib/api';
import { errText, invalidatePhotos } from '../photos/data';

const endpoint = '/api/admin/datamove/companycam/folders';
type Destination = { customerId: string; jobId: string | null; label: string; address: string; reason: string };
type Group = { id: number; name: string; address: string; count: number; revision: string; suggestions: Destination[] };
type HistoryItem = Omit<Group, 'suggestions'> & { label: string };
type Overview = { groups: Group[]; history?: HistoryItem[]; total: number; assigned: number };
type Choice = { manual?: Destination & { lookup: string }; revision: string; key: string; checked: boolean };
type Move = Pick<Group, 'id' | 'revision'> & Pick<Destination, 'customerId' | 'jobId'> & { lookup?: string };
const keyOf = (d: Destination) => d.customerId + ':' + (d.jobId ?? '');
const describe = (d: Destination) => [d.label, d.address || 'No address', d.reason].join(' · ');

export function ArchiveFolders() {
  const qc = useQueryClient();
  const folders = useQuery<Overview>({ queryKey: [endpoint], staleTime: 0 });
  const [query, setQuery] = useState('');
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [searchId, setSearchId] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<HistoryItem | null>(null);
  const refresh = () => Promise.all([
    invalidatePhotos(qc), qc.invalidateQueries({ queryKey: [endpoint] }),
    qc.invalidateQueries({ queryKey: ['/api/admin/datamove/companycam/projects'] }),
  ]);
  const undo = useMutation({
    mutationFn: ({ id, revision }: HistoryItem) => post(endpoint + '/undo', { id, revision }),
    onSettled: async () => {
      setConfirm(null);
      await refresh();
    },
  });
  const save = useMutation({
    mutationFn: (moves: Move[]) => post<{ moved: number; projects: number }>(endpoint, { moves }),
    onSuccess: async () => {
      setChoices({});
      setQuery('');
      setSearchId(null);
      await refresh();
    },
    onError: () => { void folders.refetch(); },
  });

  const pending = save.isPending || undo.isPending;
  const history = folders.data?.history ?? [];
  const term = query.trim().toLowerCase();
  const rows = (folders.data?.groups ?? []).map(group => {
    const choice = choices[group.id];
    const { suggestions } = group;
    // Never carry a checked destination over to a changed group or a different suggestion.
    const fresh = choice?.revision === group.revision;
    const manual = fresh ? choice.manual : undefined;
    const options = manual ? [manual, ...suggestions.filter(d => keyOf(d) !== keyOf(manual))] : suggestions;
    const destination = fresh ? options.find(d => keyOf(d) === choice.key)
      : suggestions.length === 1 ? suggestions[0] : undefined;
    const checked = !!(fresh && destination && choice.checked);
    const exact = suggestions.filter(d => d.reason === 'Name and address');
    return { group, destination, checked, options, manual, exact: exact.length === 1 ? exact[0] : undefined };
  });
  const visible = rows.filter(({ group }) => !term || '#' + group.id === term || String(group.id) === term ||
    group.name.toLowerCase().includes(term) || (group.address || '').toLowerCase().includes(term));
  const matches = visible.filter(r => r.exact && !r.checked && choices[r.group.id]?.revision !== r.group.revision);
  function selectMatches() {
    const next = { ...choices };
    for (const { group, exact } of matches) {
      if (exact) next[group.id] = { revision: group.revision, key: keyOf(exact), checked: true };
    }
    setChoices(next);
  }
  const moves: Move[] = [];
  let count = 0;
  for (const { group, destination, checked, manual } of rows) {
    if (checked && destination) {
      moves.push({ id: group.id, revision: group.revision, customerId: destination.customerId, jobId: destination.jobId,
        ...(manual && destination === manual ? { lookup: manual.lookup } : {}) });
      count += group.count;
    }
  }
  const hidden = moves.length - visible.filter(r => r.checked).length;
  return (
    <section className="mt-4 min-w-0 rounded-xl bg-surface text-sm ring-1 ring-line/70" data-testid="archive-folders">
      <div className="space-y-2 p-4">
        <h2 className="text-base font-semibold">Organize by project</h2>
        {folders.data && <p className="text-muted-foreground" data-testid="archive-folder-totals">
          {folders.data.assigned.toLocaleString()} photo{folders.data.assigned === 1 ? '' : 's'} linked · {folders.data.total.toLocaleString()} unassigned
        </p>}
        {folders.isPending && <p role="status">Checking folders…</p>}
        {folders.error && <p role="alert">{errText(folders.error)} <Button size="sm" variant="outline" onClick={() => void folders.refetch()}>Retry</Button></p>}
        {undo.error && <p role="alert" className="text-destructive">{errText(undo.error)}</p>}
        {undo.isSuccess && <p role="status">Group returned to unassigned photos.</p>}
        {!!history.length && <details>
          <summary className="cursor-pointer py-2 font-medium text-primary" data-testid="archive-folder-history">Organized groups ({history.length})</summary>
          {history.map(item => (
            <div className="flex flex-wrap items-center gap-2 border-t border-line py-2" key={item.id}>
              <div className="min-w-0 flex-1 basis-44 [overflow-wrap:anywhere]">
                <p className="font-medium">{item.name} #{item.id} · {item.count} photo{item.count === 1 ? '' : 's'}</p>
                <p className="text-xs text-muted-foreground">{item.address}</p>
                <p className="text-xs">Linked to {item.label}</p>
              </div>
              {confirm?.id === item.id && confirm.revision === item.revision ? (
                <div className="flex w-full flex-wrap items-center gap-2">
                  <p className="text-xs">Return this group to unassigned photos?</p>
                  <Button size="sm" variant="outline" disabled={pending} data-testid={'archive-folder-cancel-' + item.id}
                    onClick={() => setConfirm(null)}>Cancel</Button>
                  <Button size="sm" disabled={pending || folders.isFetching || folders.isError} data-testid={'archive-folder-confirm-' + item.id}
                    onClick={() => { save.reset(); undo.mutate(item); }}>Confirm undo</Button>
                </div>
              ) : <Button size="sm" variant="secondary" disabled={pending} data-testid={'archive-folder-undo-' + item.id}
                onClick={() => setConfirm(item)}>Undo</Button>}
            </div>
          ))}
        </details>}
        {save.error && <p role="alert" className="text-destructive">{errText(save.error)} Review the refreshed list before trying again.</p>}
        {save.data && <p role="status" className="font-medium" data-testid="archive-folder-result">
          Photos moved · {save.data.moved.toLocaleString()} across {save.data.projects} project{save.data.projects === 1 ? '' : 's'}
        </p>}
        {rows.length > 0 && <>
          <p className="text-muted-foreground">Check each destination before moving the entire group. Only checked projects will move.</p>
          <Input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Project name, address or #ID"
            aria-label="Search original projects" data-testid="archive-folder-search" />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" className="max-w-full whitespace-normal py-1" data-testid="archive-folder-exact" disabled={!matches.length || pending}
              onClick={selectMatches}>Select name and address matches ({matches.length})</Button>
            <Button size="sm" variant="ghost" data-testid="archive-folder-clear" disabled={pending} onClick={() => setChoices({})}>Clear all</Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span data-testid="archive-folder-selection">{moves.length} selected{hidden > 0 && ' (' + hidden + ' hidden by search)'}</span>
            <Button size="sm" disabled={!moves.length || pending || folders.isFetching || folders.isError} data-testid="archive-folder-apply"
              onClick={() => { setConfirm(null); undo.reset(); save.mutate(moves); }}>{save.isPending ? 'Moving…' : 'Move ' + count.toLocaleString() + (count === 1 ? ' photo' : ' photos')}</Button>
          </div>
          {!visible.length && <p>No matching projects</p>}
        </>}
      </div>
      {visible.map(({ group: g, destination, checked, options, manual }) => {
        const choose = (key: string, active: boolean) =>
          setChoices(prev => ({ ...prev, [g.id]: { revision: g.revision, key, checked: active, manual } }));
        return (
          <div key={g.id} className="grid min-w-0 grid-cols-1 gap-2 border-t border-line px-4 py-3 [overflow-wrap:anywhere] md:grid-cols-2 md:items-center"
            data-testid={'archive-folder-row-' + g.id}>
            <label className="flex min-h-11 min-w-0 items-center gap-3">
              <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={checked} disabled={!destination || pending}
                onChange={e => destination && choose(keyOf(destination), e.target.checked)} data-testid={'archive-folder-check-' + g.id} />
              <span className="min-w-0">
                <span className="font-semibold">{g.name}</span>
                <span className="ml-2 text-xs text-muted-foreground">#{g.id} · {g.count} photo{g.count === 1 ? '' : 's'}</span>
                <span className="block text-xs text-muted-foreground">{g.address || 'No source address'}</span>
              </span>
            </label>
            <div className="min-w-0 space-y-1">
              {options.length ? <select className={fieldClass + ' h-10 w-full min-w-0 truncate px-2'}
                aria-label={'Destination for ' + g.name + ' #' + g.id} data-testid={'archive-folder-select-' + g.id}
                value={destination ? keyOf(destination) : ''} disabled={pending} onChange={e => choose(e.target.value, false)}>
                <option value="">Choose a folder</option>
                {options.map(d => <option key={keyOf(d)} value={keyOf(d)}>{describe(d)}</option>)}
              </select> : <p className="text-muted-foreground">No suggested folder</p>}
              {destination && <p className="text-xs text-muted-foreground">{describe(destination)}</p>}
              <button className="min-h-8 text-xs font-medium text-primary" type="button" disabled={pending}
                aria-expanded={searchId === g.id} data-testid={'archive-folder-find-' + g.id}
                onClick={() => setSearchId(searchId === g.id ? null : g.id)}>
                {searchId === g.id ? 'Close search' : 'Find a client or job'}
              </button>
              {searchId === g.id && <ClientSearch key={g.revision} group={g} disabled={pending} onPick={d => {
                setChoices(prev => ({ ...prev, [g.id]: { revision: g.revision, key: keyOf(d), checked: false, manual: d } }));
                setSearchId(null);
              }} />}
            </div>
          </div>
        );
      })}
    </section>
  );
}

type Client = { id: string; name: string; address: string | null; jobs: { id: string; name: string; status: string }[] };
function ClientSearch({ group, disabled, onPick }: {
  group: Group; disabled: boolean; onPick: (choice: Destination & { lookup: string }) => void;
}) {
  const [text, setText] = useState('');
  const lookup = text.trim();
  const base = '/api/admin/datamove/companycam/customers';
  const results = useQuery({
    queryKey: [base, lookup],
    queryFn: () => get<{ items: Client[] }>(base + '?q=' + encodeURIComponent(lookup)),
    enabled: lookup.length >= 3,
  });
  const options: Destination[] = (results.data?.items ?? []).flatMap(client => {
    const common = { customerId: client.id, address: client.address ? 'Client address · ' + client.address : '', reason: 'Manual' };
    return [
      { ...common, jobId: null, label: client.name + ' · Client folder' },
      ...client.jobs.map(job => ({ ...common, jobId: job.id, label: [client.name, job.name, job.status].filter(Boolean).join(' · ') })),
    ];
  });
  return (
    <div className="space-y-2">
      <Input type="search" disabled={disabled} value={text} maxLength={100} placeholder="Client name or street (3+ characters)"
        aria-label={'Find client for ' + group.name} data-testid={'archive-folder-lookup-' + group.id}
        onChange={e => setText(e.target.value)} />
      {lookup.length >= 3 && (results.isFetching ? <p role="status">Searching…</p>
        : results.error ? <p role="alert">{errText(results.error)}</p>
        : !options.length ? <p>No matching clients</p>
        : <select aria-label={'Search results for ' + group.name} className={fieldClass + ' h-10 w-full min-w-0 truncate px-2'}
          value="" data-testid={'archive-folder-options-' + group.id} disabled={disabled} onChange={event => {
            const selected = options.find(d => keyOf(d) === event.target.value);
            if (selected) onPick({ ...selected, lookup });
          }}>
          <option value="">Choose a client or job</option>
          {options.map(d => <option key={keyOf(d)} value={keyOf(d)}>{describe(d)}</option>)}
        </select>)}
    </div>
  );
}

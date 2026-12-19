import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { fieldClass } from '@/components/ui/kit-styles';
import { post } from '@/lib/api';
import { errText, invalidatePhotos } from '../photos/data';

const endpoint = '/api/admin/datamove/companycam/folders';
type Destination = { customerId: string; jobId: string | null; label: string; address: string; reason: string };
type Group = { id: number; name: string; address: string; count: number; revision: string; suggestions: Destination[] };
type Overview = { groups: Group[]; total: number; assigned: number };
type Choice = { revision: string; key: string; checked: boolean };
type Move = Pick<Group, 'id' | 'revision'> & Pick<Destination, 'customerId' | 'jobId'>;
const keyOf = (d: Destination) => d.customerId + ':' + (d.jobId ?? '');
const describe = (d: Destination) => [d.label, d.address || 'No address', d.reason].join(' · ');

export function ArchiveFolders() {
  const qc = useQueryClient();
  const folders = useQuery<Overview>({ queryKey: [endpoint], staleTime: 0 });
  const [query, setQuery] = useState('');
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const save = useMutation({
    mutationFn: (moves: Move[]) => post<{ moved: number; projects: number }>(endpoint, { moves }),
    onSuccess: async () => {
      setChoices({});
      setQuery('');
      await Promise.all([
        invalidatePhotos(qc), qc.invalidateQueries({ queryKey: [endpoint] }),
        qc.invalidateQueries({ queryKey: ['/api/admin/datamove/companycam/projects'] }),
      ]);
    },
    onError: () => { void folders.refetch(); },
  });

  const term = query.trim().toLowerCase();
  const rows = (folders.data?.groups ?? []).map(group => {
    const choice = choices[group.id];
    const { suggestions } = group;
    // Never carry a checked destination over to a changed group or a different suggestion.
    const fresh = choice?.revision === group.revision;
    const destination = fresh ? suggestions.find(d => keyOf(d) === choice.key)
      : suggestions.length === 1 ? suggestions[0] : undefined;
    const checked = !!(fresh && destination && choice.checked);
    const exact = suggestions.filter(d => d.reason === 'Name and address');
    return { group, destination, checked, exact: exact.length === 1 ? exact[0] : undefined };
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
  for (const { group, destination, checked } of rows) {
    if (checked && destination) {
      moves.push({ id: group.id, revision: group.revision, customerId: destination.customerId, jobId: destination.jobId });
      count += group.count;
    }
  }
  const hidden = moves.length - visible.filter(r => r.checked).length;
  return (
    <section className="mt-4 min-w-0 rounded-xl bg-surface text-sm ring-1 ring-line/70" data-testid="archive-folders">
      <div className="space-y-2 p-4">
        <h2 className="text-base font-semibold">Organize by project</h2>
        {folders.data && <p className="text-muted-foreground" data-testid="archive-folder-totals">
          {folders.data.assigned.toLocaleString()} photos linked · {folders.data.total.toLocaleString()} unassigned
        </p>}
        {folders.isPending && <p role="status">Checking folders…</p>}
        {folders.error && <p role="alert">{errText(folders.error)} <Button size="sm" variant="outline" onClick={() => void folders.refetch()}>Retry</Button></p>}
        {save.error && <p role="alert" className="text-destructive">{errText(save.error)} Review the refreshed list before trying again.</p>}
        {save.data && <p role="status" className="font-medium" data-testid="archive-folder-result">
          Photos moved · {save.data.moved.toLocaleString()} across {save.data.projects} project{save.data.projects === 1 ? '' : 's'}
        </p>}
        {rows.length > 0 && <>
          <p className="text-muted-foreground">Check each destination before moving the entire group. Only checked projects will move.</p>
          <Input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Project name, address or #ID"
            aria-label="Search original projects" data-testid="archive-folder-search" />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" className="max-w-full whitespace-normal py-1" data-testid="archive-folder-exact" disabled={!matches.length || save.isPending}
              onClick={selectMatches}>Select name and address matches ({matches.length})</Button>
            <Button size="sm" variant="ghost" data-testid="archive-folder-clear" disabled={save.isPending} onClick={() => setChoices({})}>Clear all</Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span data-testid="archive-folder-selection">{moves.length} selected{hidden > 0 && ' (' + hidden + ' hidden by search)'}</span>
            <Button size="sm" disabled={!moves.length || save.isPending || folders.isFetching || folders.isError} data-testid="archive-folder-apply"
              onClick={() => save.mutate(moves)}>{save.isPending ? 'Moving…' : 'Move ' + count.toLocaleString() + (count === 1 ? ' photo' : ' photos')}</Button>
          </div>
          {!visible.length && <p>No matching projects</p>}
        </>}
      </div>
      {visible.map(({ group: g, destination, checked }) => {
        const choose = (key: string, active: boolean) =>
          setChoices(prev => ({ ...prev, [g.id]: { revision: g.revision, key, checked: active } }));
        return (
          <div key={g.id} className="grid min-w-0 grid-cols-1 gap-2 border-t border-line px-4 py-3 [overflow-wrap:anywhere] md:grid-cols-2 md:items-center"
            data-testid={'archive-folder-row-' + g.id}>
            <label className="flex min-h-11 min-w-0 items-center gap-3">
              <input type="checkbox" className="size-5 shrink-0 accent-primary" checked={checked} disabled={!destination || save.isPending}
                onChange={e => destination && choose(keyOf(destination), e.target.checked)} data-testid={'archive-folder-check-' + g.id} />
              <span className="min-w-0">
                <span className="font-semibold">{g.name}</span>
                <span className="ml-2 text-xs text-muted-foreground">#{g.id} · {g.count} photo{g.count === 1 ? '' : 's'}</span>
                <span className="block text-xs text-muted-foreground">{g.address || 'No source address'}</span>
              </span>
            </label>
            <div className="min-w-0 space-y-1">
              {g.suggestions.length ? <select className={fieldClass + ' h-10 w-full min-w-0 truncate px-2'}
                aria-label={'Destination for ' + g.name + ' #' + g.id} data-testid={'archive-folder-select-' + g.id}
                value={destination ? keyOf(destination) : ''} disabled={save.isPending} onChange={e => choose(e.target.value, false)}>
                <option value="">Choose a folder</option>
                {g.suggestions.map(d => <option key={keyOf(d)} value={keyOf(d)}>{describe(d)}</option>)}
              </select> : <p className="text-muted-foreground">No suggested folder</p>}
              {destination && <p className="text-xs text-muted-foreground">{describe(destination)}</p>}
            </div>
          </div>
        );
      })}
    </section>
  );
}

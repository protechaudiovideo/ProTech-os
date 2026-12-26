import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, CheckCircle2, ChevronRight, FileUp, Link2 } from 'lucide-react';
import { Button, useDialogTabIndex } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { rowLink } from '../clean-kit';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, get, post } from '@/lib/api';
import { FilterSwitch } from '../grouped';

const base = '/api/crm/client-archive';
type Counts = { profiles: number; invoices: number; unmatchedProfiles: number; unmatchedInvoices: number; clients: number };
type Row = { name: string; hint: string };
type Waiting = Row & { key: string; count: number; kind: 'invoice' | 'profile' };
type Client = Row & { id: string };
type Review = { groups: Waiting[]; clients: Client[] };

export function ClientArchive() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!user?.isAdmin) return null;
  return (
    <Dialog open={open} onOpenChange={value => { if (!busy) setOpen(value); }}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button variant="outline" size="icon" aria-label="Import client records" data-testid="button-client-archive" onClick={() => setOpen(true)}>
            <FileUp />
          </Button>
        </TooltipTrigger>
        <TooltipContent>Import client records</TooltipContent>
      </Tooltip>
      <DialogContent className="grid-cols-1 gap-3" data-testid="dialog-client-archive">
        <DialogHeader>
          <DialogTitle>Client records</DialogTitle>
          <DialogDescription>Import profiles and invoices or match records to existing clients.</DialogDescription>
        </DialogHeader>
        <ArchivePanel busy={busy} setBusy={setBusy} />
      </DialogContent>
    </Dialog>
  );
}

function ArchivePanel({ busy, setBusy }: { busy: boolean; setBusy: (value: boolean) => void }) {
  const qc = useQueryClient();
  const picker = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'import' | 'review'>('import');
  const [preview, setPreview] = useState<{ archive: unknown; name: string; counts: Counts }>();
  const [applied, setApplied] = useState(false);
  const [group, setGroup] = useState<Waiting>();
  const [client, setClient] = useState<Client>();
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const review = useQuery({
    queryKey: [base + '/review'], queryFn: () => get<Review>(base + '/review'),
    enabled: tab === 'review', staleTime: 0, gcTime: 0, retry: false,
  });

  function changeTab(value: typeof tab) {
    if (busy) return;
    setTab(value);
    setGroup(undefined);
    setClient(undefined);
    setNotice('');
    setError('');
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch (e) { setError(e instanceof ApiError ? e.message : 'Could not complete this request. Try again.'); }
    finally { setBusy(false); }
  }
  async function refresh() {
    await qc.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('/api/crm/') });
  }
  function choose(file: File) {
    setPreview(undefined);
    setApplied(false);
    void run(async () => {
      if (file.size > 3_500_000) return setError('Choose an archive up to 3.5 MB.');
      let archive: unknown;
      try { archive = JSON.parse(await file.text()); }
      catch { return setError('Choose a valid JSON archive.'); }
      const counts = await post<Counts>(base, { archive, apply: false });
      setPreview({ archive, name: file.name, counts });
    });
  }
  const counts = preview?.counts;
  const waiting = counts ? counts.unmatchedProfiles + counts.unmatchedInvoices : 0;
  return (
    <>
      <FilterSwitch label="Client records" value={tab} onChange={changeTab} options={[
        { value: 'import', label: 'Import', testId: 'tab-archive-import' },
        { value: 'review', label: 'Review', testId: 'tab-archive-review' },
      ]} />
      {error && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{error}</p>}
      {notice && <p role="status" className="flex items-center gap-2 text-sm text-ok"><CheckCircle2 className="size-4" />{notice}</p>}
      {tab === 'import' ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" disabled={busy} onClick={() => picker.current?.click()}
              data-testid="button-archive-choose"><FileUp />{preview ? 'Choose another file' : 'Choose file'}</Button>
            <span className="text-xs text-ink-muted">JSON · up to 3.5 MB</span>
            <Input ref={picker} type="file" accept=".json,application/json" disabled={busy} hidden
              data-testid="input-client-archive"
              onChange={e => { const file = e.target.files?.[0]; e.target.value = ''; if (file) choose(file); }} />
          </div>
          {preview && counts ? (
            <>
              <div className="divide-y divide-line rounded-xl border border-line text-sm" data-testid="archive-preview">
                <p className="px-3 py-2 font-medium [overflow-wrap:anywhere]">{preview.name}</p>
                {[
                  ['Clients matched', counts.clients], ['Profiles matched', counts.profiles], ['Invoices matched', counts.invoices],
                  ['Profiles for review', counts.unmatchedProfiles], ['Invoices for review', counts.unmatchedInvoices],
                ].map(([name, value]) => (
                  <div key={name} className="flex justify-between gap-3 px-3 py-2">
                    <span className="text-ink-muted">{name}</span><span className="tabular-nums">{value}</span>
                  </div>
                ))}
              </div>
              {applied ? (
                <Button variant="secondary" onClick={() => changeTab('review')}>Review unmatched records</Button>
              ) : (
                <Button data-testid="button-archive-apply" disabled={busy || !counts.profiles && !counts.invoices && !waiting}
                  onClick={() => void run(async () => {
                    const result = await post<Counts>(base, { archive: preview.archive, apply: true });
                    setPreview({ archive: null, name: preview.name, counts: result });
                    setApplied(true);
                    setNotice('Archive imported.');
                    await refresh();
                  })}>{busy ? 'Importing…' : 'Import records'}</Button>
              )}
            </>
          ) : <p role="status" className="text-sm text-ink-muted">{busy ? 'Checking matches…' : 'You can review the match counts before saving.'}</p>}
        </>
      ) : review.isError ? (
        <Button variant="outline" onClick={() => void review.refetch()}>Couldn’t load records. Retry</Button>
      ) : !review.data || review.isFetching ? <p role="status" className="text-sm">Loading records…</p>
        : !group ? (
          review.data.groups.length ? <Choices key="records" label="Search unmatched records" items={review.data.groups} select={row => { setGroup(row); setNotice(''); setError(''); }} />
            : <p className="py-2 text-sm text-ink-muted">All records matched.</p>
        ) : (
          <>
            <Button size="sm" variant="ghost" className="justify-self-start" disabled={busy}
              onClick={() => { setError(''); if (client) setClient(undefined); else setGroup(undefined); }}>
              <ArrowLeft />{client ? 'Choose another client' : 'Unmatched records'}
            </Button>
            <Summary row={group} />
            {!client ? (
              <Choices key="clients" label="Search clients" items={review.data.clients} select={setClient} />
            ) : (
              <>
                <div className="text-xs font-medium text-ink-muted">Link these records to</div>
                <Summary row={client} />
                <Button data-testid="button-archive-confirm" disabled={busy} onClick={() => void run(async () => {
                  const { linked } = await post<{ linked: number }>(base + '/link', { key: group.key, customerId: client.id });
                  setGroup(undefined);
                  setClient(undefined);
                  setNotice(linked === 1 ? '1 record linked.' : linked + ' records linked.');
                  await refresh();
                })}><Link2 />{busy ? 'Linking…' : 'Confirm link'}</Button>
              </>
            )}
          </>
        )}
    </>
  );
}

function Summary({ row }: { row: Waiting | Client }) {
  return (
    <div className="min-w-0 flex-1 text-left [overflow-wrap:anywhere]">
      <div className="text-sm font-medium">{row.name}</div>
      <div className="text-xs text-ink-muted">
        {'kind' in row && <span className="text-brand-ink">{row.count} {row.kind}{row.count !== 1 && 's'}{row.hint && ' · '}</span>}
        {row.hint}
      </div>
    </div>
  );
}

function Choices<T extends Waiting | Client>({ label, items, select }: { label: string; items: T[]; select: (item: T) => void }) {
  const [search, setSearch] = useState('');
  const tabIndex = useDialogTabIndex();
  const filtered = items.filter(row => (row.name + ' ' + row.hint + ('kind' in row ? ' ' + row.kind : ''))
    .toLowerCase().includes(search.trim().toLowerCase()));
  return (
    <>
      <Input type="search" aria-label={label} placeholder={label} value={search} onChange={e => setSearch(e.target.value)}
        data-testid="input-archive-search" />
      <div className="max-h-[36dvh] overflow-y-auto overscroll-contain rounded-xl border border-line divide-y divide-line" data-testid="archive-results">
        {filtered.map(row => (
          <Button surface="row" key={'key' in row ? row.key : row.id} type="button" tabIndex={tabIndex} onClick={() => select(row)}
            className={cn(rowLink, 'gap-2 focus-visible:bg-surface-sunk focus-visible:-outline-offset-3!')}>
            <Summary row={row} /><ChevronRight className="size-4 shrink-0 text-ink-muted" />
          </Button>
        ))}
        {!filtered.length && <p className="p-3 text-sm text-ink-muted">No matches found.</p>}
      </div>
    </>
  );
}

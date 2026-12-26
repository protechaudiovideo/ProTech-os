import { Table } from '@/components/ui/table';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Ellipsis, RefreshCw } from 'lucide-react';
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { post } from '@/lib/api';
import { PilotUser } from '@/shell/PilotHeader';
import type { DToolsSyncStatus } from '@shared/dtools-sync';
import { dtoolsRecordKinds, type DToolsRecordKind } from '@shared/dtools-records';
import { formatCents } from '@shared/proposals/money';
import { DToolsRecordsView, names } from './DToolsRecordsView';

type Run = NonNullable<DToolsSyncStatus['run']>;
type Action = 'start' | 'continue' | 'pause' | 'resume';
const states = { running: 'Syncing', complete: 'Sync complete', partial: 'Partially synced', failed: 'Sync failed' };
const archiveNames: Record<string, string> = {
  invoice: 'Invoices', transaction: 'Transactions', deposit: 'Deposits', settlement: 'Settlements',
  account: 'Accounts', call: 'Service calls', order: 'Purchase orders',
};
const stamp = (s: string) => new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** Keep the dialog mounted outside the menu so closing the menu never
 * interrupts a running sync or resets its status. */
export function ProposalListOptions({ label, children, fallback }: {
  label: string; children: ReactNode; fallback?: ReactNode;
}) {
  const user = useContext(PilotUser);
  const canSync = user?.isAdmin && user.kind !== 'device';
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (!canSync && fallback) return fallback;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button ref={trigger} variant="ghost" size="sm" iconOnly="always" aria-label={label}><Ellipsis aria-hidden /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={event => { if (open) event.preventDefault(); }}>
          {children}
          {canSync && <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setOpen(true)}><RefreshCw aria-hidden /> Sync with D-Tools</DropdownMenuItem>
          </>}
        </DropdownMenuContent>
      </DropdownMenu>
      {canSync && <SyncDialog userId={user.id} open={open} setOpen={setOpen} trigger={trigger} />}
    </>
  );
}

function SyncDialog({ userId, open, setOpen, trigger }: {
  userId: string; open: boolean; setOpen: (open: boolean) => void; trigger: RefObject<HTMLButtonElement | null>;
}) {
  const [browse, setBrowse] = useState<DToolsRecordKind | null>(null);
  const previous = useRef<number | null>(null);
  const client = useQueryClient();
  const queryKey = ['dtools-sync', userId];
  const status = useQuery({
    queryKey, enabled: open, retry: false, gcTime: 0,
    queryFn: async () => (await post<{ result: DToolsSyncStatus }>('/api/agent/tools/dtools_sync_status')).result,
  });
  const { mutate, isPending, error, variables, reset } = useMutation({
    mutationFn: async (action: Action) => (await post<{ result: DToolsSyncStatus }>('/api/agent/tools/dtools_sync', { action })).result,
    onSuccess: next => client.setQueryData(queryKey, next),
  });
  const data = status.data;
  const run = data?.run;
  const running = run?.status === 'running';
  const busy = isPending || status.isFetching;
  const failure = status.error || error;
  useEffect(() => {
    if (running) previous.current = run.id;
    else if (run && previous.current !== null) {
      previous.current = null;
      for (const key of ['workspace', 'os-dtools-projects', 'dtools-history', 'catalog', 'catalog-picker', 'co-catalog', 'dtools-records']) {
        void client.invalidateQueries({ queryKey: [key] });
      }
    }
  }, [client, run, running]);

  // Never queue more than one continuation. Cron can still finish an active run when this page closes.
  const { refetch } = status;
  useEffect(() => {
    if (!running || busy || failure) return;
    const timer = window.setTimeout(() => {
      if (open) mutate('continue');
      else void refetch();
    }, open ? 4000 : 30000);
    return () => window.clearTimeout(timer);
  }, [running, busy, failure, open, mutate, refetch]);

  return (
    <Dialog open={open} onOpenChange={value => { setOpen(value); setBrowse(null); if (!isPending) reset(); }}>
      <DialogContent onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus(); }} className="flex max-h-[min(90dvh,840px)] max-w-lg flex-col gap-3 overflow-hidden">
        <DialogHeader>
          <DialogTitle>{browse ? names[browse] : 'Sync with D-Tools'}</DialogTitle>
          <DialogDescription>{browse ? 'From the last finished sync · Read only' : 'One-way sync into ProTech OS'}</DialogDescription>
        </DialogHeader>
        <div key={browse ?? 'summary'} className="min-h-0 space-y-3 overflow-y-auto overscroll-contain px-1 text-[13px] [overflow-wrap:anywhere]">
          {failure && <p role="alert" className="text-destructive">{failure.message}</p>}
          {browse ? <DToolsRecordsView kind={browse} /> : data ? (
            <>
              {!data.configured && <p role="alert">Connect D-Tools before starting a sync.</p>}
              {run ? <Report run={run} browse={setBrowse} /> :
                <p>Bring over clients, opportunities, proposals, projects, change orders, service contracts, products, purchases and time entries. No client messages or charges.</p>}
              <div className="flex items-center justify-between gap-3 border-t pt-2">
                <div>
                  <div className="font-medium">Daily sync</div>
                  <p className="text-ink-muted">{!data.scheduler ? 'Scheduling unavailable. Keep this window open during sync.' :
                    !run && !data.automatic ? 'Starts with the first sync.' :
                    running ? 'The current sync continues if you close this window.' :
                    data.automatic ? 'Checks D-Tools once a day.' : 'Paused until you turn it back on.'}</p>
                </div>
                {(run || data.automatic) && <Switch aria-label="Daily sync" checked={data.automatic}
                  disabled={busy || !!failure || (!data.automatic && (!data.scheduler || !data.configured))}
                  onCheckedChange={v => mutate(v ? 'resume' : 'pause')} />}
              </div>
              <div className="border-t pt-2">
                <p className="text-ink-muted">Standalone invoices, processor transactions and bank deposits stay in the previous archive. This sync cannot refresh them.</p>
                <details className="mt-1">
                  <summary className="cursor-pointer font-medium">Previous archive</summary>
                  <p className="my-1 tabular-nums">{Object.entries(data.archive).map(([key, n]) => (archiveNames[key] ?? key) + ' ' + n).join(' · ') || 'No archived records.'}</p>
                  <a className="text-primary underline" href="/invoices#invoice-archive" target="_blank" rel="noopener noreferrer">Open Invoices</a> → More → D-Tools history
                </details>
              </div>
            </>
          ) : !failure && <p role="status">Reading sync status…</p>}
        </div>
        <DialogFooter>
          {browse ? <Button variant="outline" onClick={() => setBrowse(null)}>Back to summary</Button> : <>
            <Button variant="outline" onClick={() => setOpen(false)}>Done</Button>
            {failure ? <Button disabled={busy} onClick={() => { reset(); void refetch(); }}>Check status</Button> :
              !running && data?.configured && <Button disabled={busy} onClick={() => mutate('start')}>
                {isPending && variables === 'start' ? 'Starting…' : 'Sync now'}
              </Button>}
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Report({ run, browse }: { run: Run; browse: (kind: DToolsRecordKind) => void }) {
  const rows = Object.entries(run.counts);
  const amounts = rows.filter(([, c]) => c.amountCents != null);
  return (
    <>
      <div role="status">
        <p className="font-semibold">{states[run.status]} · {run.finishedAt ? stamp(run.finishedAt) : 'Started ' + stamp(run.startedAt)}</p>
        <p className="text-ink-muted">{run.status === 'running' && names[run.phase] ? names[run.phase] + ' · ' : ''}{run.message}</p>
      </div>
      {!!rows.length && (
        <Table layout="embedded" density="inherit" className="text-right tabular-nums [&_th]:whitespace-nowrap [&_td:not(:first-child)]:whitespace-nowrap [&_td:not(:first-child)]:pl-1">
          <thead className="text-ink-muted">
            <tr>
              <th className="text-left font-medium">Records</th>
              <th className="font-medium">Read</th>
              <th className="pl-1 font-medium" title="Created and updated">Saved</th>
              <th className="pl-1 font-medium" title="Requires review or failed">Flags</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map(([kind, c]) => <tr key={kind}>
              <td className="py-0.5 text-left [overflow-wrap:normal]">{dtoolsRecordKinds.some(source => source === kind) && c.processed > 0 ?
                <Button variant="link" size="inline" className="text-left text-[13px] [overflow-wrap:normal]" onClick={() => browse(kind as DToolsRecordKind)}>{names[kind]}</Button> :
                names[kind] || kind}</td>
              <td>{c.processed}/{c.total}</td>
              <td>{c.created + c.updated}</td>
              <td className={c.review + c.failed ? 'font-semibold' : ''}>{c.review + c.failed}</td>
            </tr>)}
          </tbody>
        </Table>
      )}
      {!!run.issues.length && <details>
        <summary className="cursor-pointer font-medium">Review flagged records</summary>
        <ul className="divide-y">{run.issues.map((issue, index) => <li key={index} className="py-1">
          <strong>{names[issue.kind] ?? issue.kind}</strong> · {issue.message}
          {issue.id && <div className="text-ink-muted">{issue.id}</div>}
        </li>)}</ul>
      </details>}
      {!!amounts.length && <details>
        <summary className="cursor-pointer font-medium">Source amounts</summary>
        <p className="my-1 text-ink-muted">Includes all stages and proposal versions checked. Amounts overlap and cannot be added together.</p>
        {amounts.map(([k,c]) => <div key={k} className="flex justify-between gap-2 tabular-nums"><span>{names[k] ?? k}</span>{formatCents(c.amountCents!)}</div>)}
      </details>}
      <Button variant="link" size="inline" onClick={() => browse('payment')}>View payment requests</Button>
    </>
  );
}

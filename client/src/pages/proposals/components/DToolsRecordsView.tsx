import { SearchField } from '@/components/ui/search-field';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { post } from '@/lib/api';
import { formatCents } from '@shared/proposals/money';
import { formatDateOnly } from '@shared/proposals/dates';
import type { DToolsRecord, DToolsRecordKind, DToolsRecords } from '@shared/dtools-records';

export const names: Record<string, string> = {
  project: 'Projects', client: 'Clients', opportunity: 'Opportunities', quote: 'Proposals',
  changeOrder: 'Change orders', service: 'Service contracts', order: 'Purchase orders', time: 'Time entries',
  payment: 'Payment requests', product: 'Products', file: 'Files',
};
const date = (s?: string | null) => s && formatDateOnly(s.split('T')[0]);
const money = (cents?: number | null) => cents == null ? '' : formatCents(cents);
const join = (...values: (string | null | undefined)[]) => [...new Set(values.filter(Boolean))].join(' · ');

function RecordRow({ row }: { row: DToolsRecord }) {
  const title = join(row.clientName, row.title) || row.number || names[row.kind];
  const state = join(row.stage, row.status, row.systemState, row.isArchived ? 'Archived' : '');
  const facts = [
    ['Linked to', join(row.parentNumber, row.parentTitle)], ['Reference', row.integrationNumber],
    [row.kind === 'payment' ? 'Billed' : 'Date', date(row.date)], ['Due', date(row.dueDate)], ['Paid on', date(row.paidDate)],
    ['Accepted', date(row.acceptedDate)], ['Completed', date(row.completedDate)],
    ['Stage group', row.stageGroup], ['Subtotal', money(row.subtotalCents)], ['Tax', money(row.taxCents)],
    ['Fee', money(row.feeCents)], ['Monthly', money(row.pricePerMonthCents)], ['Created', date(row.createdDate)],
    ['Updated', date(row.modifiedDate)], ['Sync', row.outcome],
  ].filter(([,value]) => value);
  return (
    <li className="py-1.5">
      <details>
        <summary className="cursor-pointer">
          <span className="font-medium">{title}</span>
          <span className="block text-ink-muted">{join(row.number !== title ? row.number : '', row.version && 'v' + row.version, state)}</span>
          {row.issue === 'unidentified' && <span className="block">Missing ID · excluded from totals</span>}
          <span className="block tabular-nums">{join(money(row.amountCents), row.minutes != null ? row.minutes + ' min' : '',
            row.kind === 'payment' ? row.paidCents == null ? 'Paid amount unknown' : money(row.paidCents) + ' paid' : '')}</span>
        </summary>
        <dl className="mt-1 space-y-0.5">
          {facts.map(([name, value]) => <div className="flex justify-between gap-2" key={name}><dt className="text-ink-muted">{name}</dt><dd className="text-right">{value}</dd></div>)}
        </dl>
      </details>
    </li>
  );
}

export function DToolsRecordsView({ kind }: { kind: DToolsRecordKind }) {
  const [term, setTerm] = useState('');
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const limit = 20;
  const { data, isFetching, error, refetch } = useQuery({
    queryKey: ['dtools-records', kind, search, offset], gcTime: 0, retry: false,
    queryFn: async () => (await post<{ result: DToolsRecords }>('/api/agent/tools/dtools_sync_records', { kind, search, offset, limit })).result,
  });
  const payments = data?.payments;
  return (
    <>
      <form className="flex items-center gap-2" onSubmit={e => { e.preventDefault(); setSearch(term.trim()); setOffset(0); }}>
        <SearchField className="flex-1" placeholder="Name or number" label="Search records" maxLength={80} value={term}
          onChange={e => { setTerm(e.target.value); if (!e.target.value) { setSearch(''); setOffset(0); } }} />
        <Button type="submit" variant="outline" size="sm">Search</Button>
      </form>
      {error && <p role="alert">{error.message} <Button variant="link" size="inline" onClick={() => void refetch()}>Retry</Button></p>}
      {isFetching && <p role="status">Loading records…</p>}
      {data && <>
        {data.runStatus === 'partial' && <p role="status">Last sync was partial. Some records may be missing.</p>}
        {!data.runId && <p role="status">Records will appear once the first sync finishes.</p>}
        {!!data.runId && payments && (
          <div className="space-y-1">
            <p className="font-medium tabular-nums">{money(payments.totalCents)} requested · {money(payments.paidCents)} recorded paid</p>
            <p className="text-ink-muted">D-Tools payment requests on projects, change orders and service contracts. Bank deposits are unverified.</p>
            {!!payments.unknownTotal && <p>Requested amount unknown for {payments.unknownTotal} requests.</p>}
            {!!payments.unknownPaid && <p>Paid amount unknown for {payments.unknownPaid} requests.</p>}
            {!!(payments.conflicts + payments.unidentified) && <p>Excluded from totals · {payments.conflicts} conflicts · {payments.unidentified} without IDs</p>}
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="tabular-nums" role="status">{data.total ? (offset + 1) + '–' + (offset + data.rows.length) + ' of ' + data.total : 'No records found'}</span>
          {(!!offset || data.nextOffset != null) && <div className="flex gap-1">
            <Button variant="outline" size="sm" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - limit))}>Previous</Button>
            <Button variant="outline" size="sm" disabled={data.nextOffset == null} onClick={() => setOffset(data.nextOffset!)}>Next</Button>
          </div>}
        </div>
        <ul className="divide-y">{data.rows.map(row => <RecordRow key={row.key} row={row} />)}</ul>
      </>}
    </>
  );
}

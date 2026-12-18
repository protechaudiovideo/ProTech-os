import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, FileText, Search } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Group, GroupNote } from '../grouped';

type Invoice = {
  id: string; number: string; date: string | null; totalCents: number; balanceCents: number;
  currency: string; pdfUrl: string; asOf?: string; originalUrl?: string | null;
};
type Live = { state: 'connected' | 'not_connected' | 'ambiguous' | 'unmatched' | 'unavailable'; invoices: Invoice[] };

const dateFormat = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const date = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? dateFormat.format(Date.parse(value)) : 'Date unknown';
const firstPage = 5;

function describe(invoice: Invoice) {
  const { totalCents, balanceCents, currency } = invoice;
  const total = /^[A-Z]{3}$/.test(currency)
    ? (totalCents / 100).toLocaleString('en-US', { style: 'currency', currency })
    : (totalCents / 100).toFixed(2);
  const status = balanceCents < 0 ? 'Credit' : balanceCents > 0 ? (balanceCents < totalCents ? 'Partial' : 'Open')
    : totalCents > 0 ? 'Paid' : 'No balance';
  return { ...invoice, total, status, issued: date(invoice.date) };
}

function InvoiceRow({ invoice }: { invoice: ReturnType<typeof describe> }) {
  const { number, originalUrl, pdfUrl, total, status, issued } = invoice;
  return (
    <div className="flex items-center pr-1">
      <a href={pdfUrl} target="_blank" rel="noopener noreferrer" data-testid={`invoice-pdf-${invoice.id}`}
        className="flex min-h-11! min-w-0 flex-1 items-center gap-2 py-2.5 pl-3 pr-2 hover:bg-surface-sunk/60 active:bg-surface-sunk">
        <FileText aria-hidden className="size-4 shrink-0 text-brand" />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="block text-sm font-medium text-brand">#{number} <span className="text-xs">PDF</span></span>
          <span className="block text-small text-ink-muted">{issued}</span>
        </span>
        <span className="min-w-0 max-w-[50%] text-right [overflow-wrap:anywhere]">
          <span className="block text-sm font-medium tabular-nums">{total}</span>
          <span className={status === 'Paid' ? 'block text-small text-ok' : 'block text-small text-ink-muted'}>{status}</span>
        </span>
      </a>
      {originalUrl && /^https:\/\/qbo\.intuit\.com\//i.test(originalUrl) && (
        <a href={originalUrl} target="_blank" rel="noopener noreferrer" className="grid size-11 shrink-0 place-items-center rounded-lg text-brand hover:bg-surface-sunk"
          aria-label={`Open invoice ${number} in QuickBooks`} title="Open in QuickBooks">
          <ArrowUpRight aria-hidden className="size-4" />
        </a>
      )}
    </div>
  );
}

function InvoiceList({ invoices, copies }: { invoices: ReturnType<typeof describe>[]; copies: boolean }) {
  const [query, setQuery] = useState('');
  const [expanded, setExpanded] = useState(false);
  const term = query.trim().toLowerCase();
  const matches = invoices.filter(i =>
    [`#${i.number}`, i.date, i.issued, i.total, (i.totalCents / 100).toFixed(2), i.status]
      .some(value => value?.toLowerCase().includes(term)));
  const dates = new Set(invoices.map(i => i.asOf));
  const heading = dates.size === 1 && invoices[0].asOf ? `PDF copies as of ${date(invoices[0].asOf)}` : 'Saved PDF copies';
  return (
    <>
      <div className="space-y-2 px-3 py-2.5">
        <p className="text-xs text-ink-muted">
          {copies ? heading : 'Original PDFs from QuickBooks'}
        </p>
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
          <Input type="search" value={query} onChange={e => { setQuery(e.target.value); setExpanded(false); }}
            className="pl-8" placeholder="Number, date, amount or status" aria-label="Search QuickBooks invoices" />
        </div>
      </div>
      {matches.length === 0 && <GroupNote>No matching invoices.</GroupNote>}
      {matches.slice(0, expanded ? undefined : firstPage).map(invoice => (
        <div key={invoice.id}>
          <InvoiceRow invoice={invoice} />
          {copies && dates.size > 1 && invoice.asOf && <p className="-mt-1 pb-2 pl-9 text-xs text-ink-muted">Copy as of {date(invoice.asOf)}</p>}
        </div>
      ))}
      {matches.length > firstPage && (
        <button type="button" className="min-h-11! w-full text-sm font-medium text-brand hover:bg-surface-sunk" aria-expanded={expanded}
          onClick={() => setExpanded(value => !value)}>
          {expanded ? 'Show fewer invoices' : `Show all ${matches.length} invoices`}
        </button>
      )}
    </>
  );
}

export function ClientInvoices({ customerId }: { customerId: string }) {
  const base = `/api/crm/customers/${customerId}`;
  const live = useQuery<Live>({ queryKey: [`${base}/quickbooks-invoices`] });
  const saved = useQuery<{ invoices: Invoice[] }>({ queryKey: [`${base}/invoice-copies`] });
  // Invoice IDs are scoped to a QuickBooks company. Never mix records across sessions.
  const connected = live.data?.state === 'connected';
  const source = connected ? live.data : saved.data;
  const invoices = useMemo(() => [...new Map(source?.invoices.map(i => [i.id, i])).values()]
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.number.localeCompare(a.number, 'en', { numeric: true }))
    .map(describe), [source]);
  const pending = live.isPending || (!connected && saved.isPending);
  const failed = live.isError || live.data?.state === 'unavailable' || (!connected && saved.isError);
  const empty = failed ? 'Couldn’t load QuickBooks invoices.'
    : live.data?.state === 'ambiguous' ? 'Confirm the QuickBooks client match before opening invoices.'
    : live.data?.state === 'unmatched' ? 'No verified QuickBooks match for this client.'
    : connected ? 'QuickBooks has no invoices for this client.' : 'Connect QuickBooks to see live invoices.';
  return (
    <Group title="QuickBooks invoices" testId="client-quickbooks-invoices"
      aside={invoices.length ? <span className="text-small tabular-nums text-ink-muted">{invoices.length}</span> : null}>
      {pending && !invoices.length ? <GroupNote>Loading invoices…</GroupNote> :
        invoices.length ? <InvoiceList key={customerId} invoices={invoices} copies={!connected} /> : <GroupNote>{empty}</GroupNote>}
      {failed && (
        <button type="button" className="min-h-11! w-full text-sm font-medium text-brand" onClick={() => { void live.refetch(); void saved.refetch(); }}>
          Retry invoice sync
        </button>
      )}
    </Group>
  );
}

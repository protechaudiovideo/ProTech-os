import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, FileUp, Mail, Search } from 'lucide-react';
import { LoadError } from '@/components/load-error';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useToast } from '@/hooks/use-toast';
import { get, post } from '@/lib/api';
import { Pad, Section, rows } from '../clean-kit';
import { Chip, day, errorText, nativeSelect, PurchasingTabs, useMeta } from './common';
import { NewDraft } from './native-returns';

const base = '/api/purchasing/ledger';
const kinds: Record<string, string> = {
  purchase: 'Purchase', pickup: 'Pickup', shipment: 'Shipment', postage: 'Postage',
  refund: 'Refund', return: 'Return', cancelled: 'Cancelled', review: 'Needs review',
};
const sources = { ledger: 'CSV', gmail: 'Package Track', purchasing: 'Purchasing' };

interface Line {
  id: string; date: string | null; vendor: string; orderNumber: string | null; item: string; sku: string | null;
  qty: number | null; tracking: string | null; returnBy: string | null; status: string; kind: string;
  source: keyof typeof sources; total: number | null; currency: string | null; needsReview: boolean;
  missingItemName?: boolean; sourceLine?: string;
}
interface Results {
  items: Line[]; total: number; canImport: boolean; gmailAvailable: boolean; gmailEnabled: boolean;
}
interface Preview {
  names?: boolean;
  count: number; insert: number; duplicates: number; review: number; invalid: number; digest: string;
  issues: { line: number; reason: string }[]; items: Line[];
}

function LedgerImport({ done }: { done: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [source, setSource] = useState<{ csv: string; preview: Preview }>();
  const { toast } = useToast();
  const preview = source?.preview;
  async function review(file?: File) {
    setError('');
    setSource(undefined);
    if (!file) return;
    if (!file.size || file.size > 1_500_000) return setError('Choose a nonempty CSV file up to 1.5 MB.');
    setBusy(true);
    try {
      const csv = await file.text();
      setSource({ csv, preview: await post<Preview>(base + '/preview', { csv }) });
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  async function apply() {
    if (!source || busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await post<{ imported: number }>(base + '/import', { csv: source.csv, digest: source.preview.digest });
      toast({ title: 'Ledger updated', description: result.imported + (source.preview.names ? ' item names restored.' : ' historical records added.') });
      done();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) done(); }}>
    <DialogContent data-glass-off className="grid-cols-[minmax(0,1fr)]">
      <DialogHeader>
        <DialogTitle>Import order history</DialogTitle>
        <DialogDescription>Choose the Orders Ledger CSV to preview the rows. Importing records never places an order.</DialogDescription>
      </DialogHeader>
      <Input type="file" aria-label="Orders Ledger CSV" accept=".csv,text/csv" disabled={busy}
        data-testid="ledger-file" onChange={e => void review(e.target.files?.[0])} />
      {preview && <div className="space-y-3 text-sm" data-testid="ledger-preview">
        <div className="flex flex-wrap gap-2">
          <Chip tone="good">{preview.insert} {preview.names ? 'matching names' : 'new'}</Chip><Chip>{preview.duplicates} {preview.names ? 'skipped' : 'duplicates'}</Chip>
          <Chip tone={preview.review ? 'warn' : 'muted'}>{preview.review} to review</Chip>
          {!!preview.invalid && <Chip tone="bad">{preview.invalid} invalid</Chip>}
        </div>
        {preview.names && <p>Only missing names on exact matches will change. Original records and review flags stay intact.</p>}
        {!!preview.invalid && <p>Correct invalid rows in the CSV before importing.</p>}
        <ul className="max-h-24 overflow-auto text-xs text-destructive">
          {preview.issues.map((issue, i) => <li key={i}>Row {issue.line} · {issue.reason}</li>)}
        </ul>
        <p className="text-xs text-ink-muted">Showing {preview.items.length} of {preview.count} rows</p>
        <ul className="max-h-[30dvh] divide-y divide-line overflow-y-auto rounded-xl bg-surface-sunk px-3 text-[13px]">
          {preview.items.map((line, i) => <li key={i} className="py-2 [overflow-wrap:anywhere]">{line.item}
            <span className="block text-xs text-ink-muted">{line.missingItemName ? 'Missing item name in CSV' : line.vendor + ' · ' + (kinds[line.kind] ?? line.kind)}</span>
          </li>)}
        </ul>
      </div>}
      {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
      <Button disabled={!preview || !!preview.invalid || !preview.insert || busy} onClick={() => void apply()} data-testid="ledger-apply">
        {busy ? 'Working…' : preview?.names ? 'Restore ' + preview.insert + ' names' : preview ? 'Import ' + preview.insert + ' new rows' : 'Import history'}
      </Button>
    </DialogContent>
  </Dialog>;
}

function reviewReason(line: Line) {
  if (line.missingItemName) return 'The CSV has no product name. Check the original order or receipt.';
  if (line.source === 'gmail') return 'Check this email suggestion against the vendor confirmation.';
  if (!line.date) return 'Check the order date.';
  if (line.vendor === 'Other vendor') return 'Check the vendor name.';
  if (!line.orderNumber && line.source === 'ledger') return 'Check the order number.';
  if (line.kind === 'purchase' || line.kind === 'pickup') {
    if (!line.qty || line.qty < 1 || !Number.isInteger(line.qty)) return 'Check the item quantity.';
    if (!line.sku && line.source === 'ledger') return 'Check the missing SKU against the original order.';
  }
  return 'Compare these details with the original order before using this record.';
}

function AddItemName({ line }: { line: Line }) {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const client = useQueryClient();
  const { toast } = useToast();
  async function save() {
    if (busy || name.trim().length < 2) return;
    setBusy(true);
    setError('');
    try {
      await post(base + '/item-name', { id: line.id, name });
      await client.invalidateQueries({ queryKey: [base] });
      toast({ title: 'Item name saved' });
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <form onSubmit={e => { e.preventDefault(); void save(); }} className="space-y-1">
    <div className="flex items-center gap-2">
      <Input aria-label="Verified item name" className="min-w-0" placeholder="Verified item name" value={name} maxLength={180}
        onChange={e => setName(e.target.value)} disabled={busy} />
      <Button type="submit" variant="secondary" size="sm" disabled={busy || name.trim().length < 2}>Save name</Button>
    </div>
    {error && <p className="text-destructive" role="alert">{error}</p>}
  </form>;
}

function MailSettings({ data }: { data: Results }) {
  const client = useQueryClient();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  async function toggle() {
    setBusy(true);
    try {
      const { gmailEnabled } = await post<{ gmailEnabled: boolean }>(base + '/gmail', { enabled: !data.gmailEnabled });
      await client.invalidateQueries({ queryKey: [base] });
      toast({ title: gmailEnabled ? 'Email suggestions on' : 'Email suggestions off' });
    } catch (err) { toast({ title: errorText(err), variant: 'destructive' }); } finally { setBusy(false); }
  }
  return <details className="mb-3 rounded-xl bg-surface px-3 text-[13px] ring-1 ring-line/70">
    <summary className="cursor-pointer py-3 font-medium">
      <Mail className="mr-1.5 inline size-4 text-primary" />Package Track email
      <span className="ml-2 text-xs text-ink-muted">{data.gmailEnabled ? 'On' : data.gmailAvailable ? 'Off' : 'Unavailable'}</span>
    </summary>
    <div className="space-y-2 pb-3">
      <p className="text-ink-muted">Future Package Track scans can suggest order records for review. This uses the company mailbox already connected there.</p>
      {!data.gmailAvailable && <p>Connect the company mailbox in Package Track to receive suggestions.</p>}
      {(data.gmailAvailable || data.gmailEnabled) && <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggle()}>
        {data.gmailEnabled ? 'Turn off suggestions' : 'Turn on suggestions'}
      </Button>}
    </div>
  </details>;
}

export function LedgerPage() {
  const { data: meta } = useMeta();
  const client = useQueryClient();
  const [query, setQuery] = useState('');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState('');
  const [offset, setOffset] = useState(0);
  const [importing, setImporting] = useState(false);
  const [selected, setSelected] = useState<Line>();
  useEffect(() => {
    const timer = setTimeout(() => { setQ(query.trim()); setOffset(0); }, 250);
    return () => clearTimeout(timer);
  }, [query]);
  const size = 40;
  const params = new URLSearchParams({ q, offset: String(offset), limit: String(size) });
  if (kind) params.set('kind', kind);
  const { data, error, refetch } = useQuery<Results>({
    queryKey: [base, q, kind, offset], queryFn: () => get<Results>(base + '?' + params),
  });
  const pages = data && (offset > 0 || data.total > size) ? <div className="flex items-center gap-1">
    <Button size="icon" variant="outline" aria-label="Previous ledger page" disabled={!offset} onClick={() => setOffset(offset - size)}><ChevronLeft /></Button>
    <Button size="icon" variant="outline" aria-label="Next ledger page" disabled={offset + size >= data.total} onClick={() => setOffset(offset + size)}><ChevronRight /></Button>
  </div> : null;
  return <div className="mx-auto max-w-5xl" data-testid="order-ledger">
    <PurchasingTabs />
    <PageHeader title="Order ledger" description="Purchase history, shipments and credits." className="mb-4"
      actions={data?.canImport && <Button variant="secondary" size="sm" onClick={() => setImporting(true)} data-testid="ledger-import"><FileUp />Import CSV</Button>} />
    {data?.canImport && <MailSettings data={data} />}
    <div className="mb-3 flex items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
        <Input type="search" aria-label="Search ledger" placeholder="Item, SKU or order" className="h-10 pl-9" value={query} onChange={e => setQuery(e.target.value)} />
      </div>
      <select aria-label="Record type" className={nativeSelect + ' h-10 max-w-[40%]'} value={kind} onChange={e => { setKind(e.target.value); setOffset(0); }}>
        <option value="">All types</option>
        {Object.entries(kinds).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {error ? <LoadError label="order history" error={error} retry={() => void refetch()} /> : !data ? <p role="status">Loading ledger…</p> :
      <Section title={data.total > size ? (offset + 1) + '–' + (offset + data.items.length) + ' of ' + data.total : data.total + (data.total === 1 ? ' record' : ' records')} action={pages}>
        {!data.items.length ? <Pad>{kind || q ? 'No records match these filters.' : 'No history yet. Placed orders and imported records will appear here.'}</Pad> :
          <ul className={rows}>{data.items.map(line => <li key={line.id}>
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-3 hover:bg-surface-sunk/60">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm font-medium [overflow-wrap:anywhere] group-open:line-clamp-none">{line.item}</p>
                  <p className="truncate text-xs text-ink-muted">{[line.missingItemName ? 'Missing item name' : line.vendor, line.qty != null && '×' + line.qty, line.orderNumber && '#' + line.orderNumber].filter(Boolean).join(' · ')}</p>
                </div>
                <div className="shrink-0 text-right text-xs text-ink-muted">
                  <Chip tone={line.needsReview ? 'warn' : line.kind === 'refund' ? 'good' : 'muted'}>{line.needsReview ? 'Review' : kinds[line.kind] ?? line.kind}</Chip>
                  {line.date && <p className="mt-1">{day(line.date)}</p>}
                </div>
                <ChevronRight className="size-4 shrink-0 text-ink-muted group-open:rotate-90" />
              </summary>
              <div className="space-y-2 px-3 pb-3 text-[13px]">
                {line.needsReview && <p className="text-ink-muted">{reviewReason(line)}</p>}
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                  {Object.entries({ Source: sources[line.source], 'CSV row': line.sourceLine, Date: line.date, Vendor: line.vendor, Order: line.orderNumber, SKU: line.sku, Status: line.status, Tracking: line.tracking,
                    'Return by': line.returnBy, Total: line.total == null ? null : (line.currency ?? 'USD') + ' ' + Number(line.total).toFixed(2),
                  }).map(([k,v]) => v && <div key={k} className="contents"><dt className="text-ink-muted">{k}</dt><dd className="text-right [overflow-wrap:anywhere]">{v}</dd></div>)}
                </dl>
                {data.canImport && line.missingItemName && <AddItemName line={line} />}
                {meta?.canEdit && !line.needsReview && (line.qty ?? 0) >= 1 && ['purchase', 'pickup'].includes(line.kind) && line.source !== 'gmail' &&
                  <Button size="sm" variant="secondary" onClick={() => setSelected(line)}>Start return</Button>}
              </div>
            </details>
          </li>)}</ul>}
      </Section>}
    {importing && <LedgerImport done={() => { setImporting(false); void client.invalidateQueries({ queryKey: [base] }); }} />}
    {selected && <NewDraft initial={selected} onClose={() => setSelected(undefined)} />}
  </div>;
}

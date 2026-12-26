// Shared by Purchasing and Package Track. Explicit fetchers avoid Package Track's module URL prefix.
import { ChoiceField } from '@/components/ui/choice-field';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'wouter';
import { ChevronRight, ExternalLink, FileUp, Plus, Printer, Search } from 'lucide-react';
import { LoadError } from '@/components/load-error';
import { Button, useDialogTabIndex } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { cn } from '@/lib/utils';
import { Textarea } from '@/components/ui/textarea';
import { useToast } from '@/hooks/use-toast';
import { ApiError, get, patch, post } from '@/lib/api';
import { Pad, Section, rowLink, rows } from '../clean-kit';
import { Chip, day, errorText, money, when } from './common';

const base = '/api/purchasing/native-returns';
const purposeNames = { refund: 'Refund', replacement: 'Replacement', repair: 'Repair', service: 'Vendor service' };
const states = { draft: 'Draft', approved: 'Rate approved', label_ready: 'Label ready', shipped: 'Shipped', closed: 'Closed', cancelled: 'Cancelled' };
type Match = { id: string; item: string; vendor: string; orderNumber: string | null; sku: string | null; date: string | null; qty: number | null };
type Rate = { carrier: string; service: string; amountCents: number };
type Draft = {
  id: string; item: string; vendor?: string; qty: number; note?: string; orderNumber?: string; ledgerId?: string | null;
  purpose: keyof typeof purposeNames; source: 'app' | 'slack'; createdAt: string; updatedAt: string; status: keyof typeof states;
  tracking?: string; carrier?: string; reference?: string; hasLabel: boolean; slackUrl?: string; slackContext?: string; packageStatus?: string;
  to?: { name: string; street1: string; street2?: string; city: string; state: string; zip: string };
  weightOz?: number; lengthIn?: number; widthIn?: number; heightIn?: number; rates?: Rate[]; quotedAt?: string;
  pirateCents?: number | null; approvedRate?: Rate;
};
type Access = { canManage: boolean; canApprove: boolean; ratesConfigured: boolean; slackConfigured: boolean };
type Result = { draft: Draft };

function Popup({ title, description, busy, close, children }: {
  title: string; description: string; busy: boolean; close: () => void; children: ReactNode;
}) {
  return <Dialog open onOpenChange={open => { if (!busy && !open) close(); }}>
    <DialogContent data-glass-off className="grid-cols-[minmax(0,1fr)] overflow-hidden p-0">
      <div className="max-h-[calc(100dvh-2.25rem)] min-w-0 overflow-y-auto overscroll-contain px-4 pb-4 text-sm [overflow-wrap:anywhere]">
        <DialogHeader className="sticky top-0 z-[1] mb-3 bg-surface pb-2 pt-4">
          <DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </div>
    </DialogContent>
  </Dialog>;
}

function Field({ title, children }: { title: string; children: ReactNode }) {
  return <label className={cn(fieldLabelClass, 'gap-y-1')}><span className="text-xs font-medium text-ink-muted">{title}</span>{children}</label>;
}

function FindPurchase({ onPick }: { onPick: (line: Match) => void }) {
  const [value, setValue] = useState('');
  const tabIndex = useDialogTabIndex();
  const [q, setQ] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setQ(value.trim()), 225);
    return () => clearTimeout(timer);
  }, [value]);
  const { data, isFetching, error } = useQuery({
    queryKey: [base, 'ledger', q], queryFn: () => get<{ items: Match[] }>(base + '/ledger?q=' + encodeURIComponent(q)),
    enabled: q.length >= 2, staleTime: 0,
  });
  return <div>
    <div className="relative">
      <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
      <Input type="search" value={value} onChange={e => setValue(e.target.value)} placeholder="Item, SKU or order number"
        leadingIconInset aria-label="Find a purchase" data-testid="draft-search" maxLength={120} />
    </div>
    {value.trim().length >= 2 && <div className="mt-2 max-h-48 divide-y divide-line overflow-y-auto rounded-lg bg-surface-sunk/70 text-xs">
      {isFetching || q !== value.trim() ? <p className="p-3">Searching…</p> :
        error ? <p className="p-3 text-destructive">{errorText(error)}</p> :
        !data?.items.length ? <p className="p-3">No matching purchases. You can enter the item below.</p> :
        data.items.map(line => <Button surface="line" key={line.id} type="button" tabIndex={tabIndex}
          className={cn(rowLink, 'block py-2.5 text-xs [overflow-wrap:anywhere] focus-visible:-outline-offset-3!')} onClick={() => onPick(line)}>
          <strong className="block text-[13px]">{line.item}</strong>
          <span className="text-ink-muted">{[line.vendor, line.orderNumber, line.sku, line.date && day(line.date), line.qty && '×' + line.qty].filter(Boolean).join(' · ')}</span>
        </Button>)}
    </div>}
  </div>;
}

function ItemFields({ initial, draft }: { initial?: Match; draft?: Draft }) {
  const [line, setLine] = useState<{ id: string; qty?: number | null } | undefined>(initial ?? (draft?.ledgerId ? { id: draft.ledgerId } : undefined));
  const [item, setItem] = useState(draft?.item ?? initial?.item ?? '');
  const [vendor, setVendor] = useState(draft?.vendor ?? initial?.vendor ?? '');
  const [order, setOrder] = useState(draft?.orderNumber ?? initial?.orderNumber ?? '');
  return <>
    <Input type="hidden" name="ledgerId" value={line?.id ?? ''} />
    {line ? <div className="flex items-center justify-between gap-2 rounded-lg bg-brand-soft px-3 py-2 text-[13px] text-brand-ink">
      <span>Linked purchase{line.qty ? ' · ' + line.qty + ' ordered' : ''}</span>
      <Button type="button" variant="ghost" size="sm" onClick={() => setLine(undefined)}>Unlink</Button>
    </div> : <FindPurchase onPick={v => { setLine(v); setItem(v.item); setVendor(v.vendor); setOrder(v.orderNumber ?? ''); }} />}
    <Field title="Item or box contents"><Input name="item" value={item} required maxLength={500} onChange={e => setItem(e.target.value)} data-testid="draft-item" /></Field>
    <div className="grid grid-cols-[5rem_minmax(0,1fr)] gap-2">
      <Field title="Quantity"><Input name="qty" defaultValue={draft?.qty ?? 1} type="number" inputMode="numeric" min={1} max={line?.qty ?? 10000} required /></Field>
      <Field title="Purpose">
        <ChoiceField className="w-full" name="purpose" defaultValue={draft?.purpose ?? ''} required>
          <option value="" disabled>Choose purpose</option>
          {Object.entries(purposeNames).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </ChoiceField>
      </Field>
    </div>
    <div className="grid grid-cols-2 gap-2">
      <Field title="Vendor"><Input name="vendor" value={vendor} onChange={e => setVendor(e.target.value)} maxLength={200} readOnly={!!line} /></Field>
      <Field title="Order number"><Input name="orderNumber" value={order} onChange={e => setOrder(e.target.value)} maxLength={140} readOnly={!!line} /></Field>
    </div>
  </>;
}

function itemFields(form: FormData) {
  return {
    ledgerId: form.get('ledgerId') || null, item: form.get('item'), qty: Number(form.get('qty')), purpose: form.get('purpose'),
    vendor: form.get('vendor'), orderNumber: form.get('orderNumber'), note: form.get('note'),
  };
}

export function NewDraft({ initial, onClose }: { initial?: Match; onClose: () => void }) {
  const [requestId] = useState(() => globalThis.crypto?.randomUUID?.());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { toast } = useToast();
  const qc = useQueryClient();
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const values = itemFields(new FormData(e.currentTarget));
    setBusy(true);
    try {
      await post<Result>(base, { ...values, requestId });
      await qc.invalidateQueries({ queryKey: [base] });
      toast({ title: 'Draft saved', description: 'Follow the request in Returns.' });
      onClose();
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  }
  return <Popup title="Start return" description="Prepare a request for review. No postage will be purchased." close={onClose} busy={busy}>
    <form onSubmit={save}>
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <ItemFields initial={initial} />
        <Field title="Notes"><Textarea name="note" rows={2} placeholder="Reason, damaged item or service instructions" maxLength={2000} /></Field>
        {error && <p className="text-destructive" role="alert">{error}</p>}
        <Button type="submit" disabled={busy} className="w-full" data-testid="draft-submit">{busy ? 'Saving…' : 'Save draft'}</Button>
      </fieldset>
    </form>
  </Popup>;
}

export function NativeReturns({ showFinished }: { showFinished?: boolean }) {
  const [newDraft, setNewDraft] = useState(false);
  const [selected, setSelected] = useState<Draft>();
  const [expand, setExpand] = useState(false);
  const [finished, setFinished] = useState(false);
  const { data, error, refetch } = useQuery({
    queryKey: [base], queryFn: () => get<Access & { items: Draft[] }>(base), retry: false, refetchOnMount: 'always', staleTime: 0,
  });
  if (error instanceof ApiError && error.status === 403) return null;
  if (error) return <LoadError label="return requests" error={error} retry={() => void refetch()} />;
  if (!data) return <p className="mb-3 text-sm text-ink-muted" role="status">Loading requests…</p>;
  const items = data.items.filter(d => (showFinished ?? finished) || !['closed', 'cancelled'].includes(d.status));
  return <Section className="mb-5" testId="native-returns" title={data.canManage ? 'Shipping requests' : 'My requests'}
    action={<>
      {showFinished === undefined && data.items.some(d => ['closed','cancelled'].includes(d.status)) &&
        <Button size="sm" variant="ghost" onClick={() => setFinished(!finished)}>{finished ? 'Hide finished' : 'Show finished'}</Button>}
      <Button size="sm" onClick={() => setNewDraft(true)} data-testid="start-return"><Plus />Start return</Button>
    </>}>
    {!items.length ? <Pad className="text-ink-muted">No open requests. Start one to get a shipping label.</Pad> :
      <ul className={rows}>{items.slice(0, expand ? undefined : 5).map(d => <li key={d.id}>
        <Button surface="row" type="button" className={rowLink + ' px-3'} onClick={() => setSelected(d)} data-testid={'draft-' + d.id}>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 font-medium [overflow-wrap:anywhere]">{d.qty > 1 ? d.qty + ' × ' : ''}{d.item}</span>
            <span className="block truncate text-xs text-ink-muted">{[d.source === 'slack' && 'Slack', purposeNames[d.purpose], d.vendor, d.packageStatus?.replaceAll('_',' '), day(d.createdAt)].filter(Boolean).join(' · ')}</span>
          </span>
          <Chip tone={d.hasLabel ? 'good' : 'muted'}>{states[d.status]}</Chip><ChevronRight className="size-4 shrink-0 text-ink-muted" />
        </Button>
      </li>)}</ul>}
    <div className="flex flex-wrap items-center justify-between gap-x-3 border-t border-line px-3 text-[13px]">
      {data.canManage && <Link href="~/purchasing/ledger" className="py-2.5 font-medium text-primary">Order ledger</Link>}
      {data.canApprove && <span className="py-2 text-xs text-ink-muted">{data.slackConfigured ? 'Slack configured' : 'Slack intake off'}</span>}
      {items.length > 5 && <Button variant="ghost" size="sm" onClick={() => setExpand(!expand)}>{expand ? 'Show fewer' : 'View all ' + items.length}</Button>}
    </div>
    {newDraft && <NewDraft onClose={() => setNewDraft(false)} />}
    {selected && <DraftReview key={selected.updatedAt} draft={selected} access={data} close={() => setSelected(undefined)} onUpdate={setSelected} />}
  </Section>;
}

const measures = ['lengthIn', 'widthIn', 'heightIn', 'weightOz'] as const;
const address = ['name', 'street1', 'street2', 'city', 'state', 'zip'] as const;

function editPayload(d: Draft, form: FormData) {
  const text = (name: string) => String(form.get(name) ?? '').trim();
  const result: Record<string, unknown> = { updatedAt: d.updatedAt };
  function include(key: keyof Draft, value: unknown) {
    if (value === '' && d[key] == null) return;
    if (JSON.stringify(value ?? null) !== JSON.stringify(d[key] ?? null)) result[key] = value;
  }
  for (const k of ['carrier', 'tracking', 'note'] as const) include(k, text(k));
  if (d.hasLabel) return result;
  for (const [key,val] of Object.entries(itemFields(form))) include(key as keyof Draft, typeof val === 'string' ? val.trim() : val);
  include('reference', text('reference'));
  for (const k of measures) if (text(k)) include(k, Number(text(k)));
  if (address.some(k => text(k))) {
    if (address.some(k => k !== 'street2' && !text(k))) throw new ApiError(400, 'Complete the destination, including recipient, city, state and ZIP.');
    if (address.some(k => text(k) !== (d.to?.[k] ?? ''))) result.to = Object.fromEntries(address.map(k => [k, text(k)]));
  }
  include('pirateCents', text('pirate') ? Math.round(Number(text('pirate')) * 100) : null);
  return result;
}

function EditShipment({ d, onSave, back, busy }: { d: Draft; onSave: (form: FormData) => void; back: () => void; busy: boolean }) {
  return <form onSubmit={e => { e.preventDefault(); onSave(new FormData(e.currentTarget)); }}>
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      {!d.hasLabel && <>
        <ItemFields draft={d} />
        <Field title="Return or service reference"><Input name="reference" maxLength={160} placeholder="RMA or service order" defaultValue={d.reference} /></Field>
      </>}
      <Field title="Notes"><Textarea name="note" defaultValue={d.note} maxLength={2000} rows={2} /></Field>
      {!d.hasLabel && <>
        <h3 className="border-t border-line pt-3 font-semibold">Ship to</h3>
        <p className="text-xs text-ink-muted">Use the vendor’s confirmed return address. For a prepaid label, you can skip the address and package details.</p>
        <Field title="Recipient"><Input name="name" required={!!d.to} maxLength={120} defaultValue={d.to?.name} /></Field>
        <Field title="Street"><Input name="street1" maxLength={150} defaultValue={d.to?.street1} /></Field>
        <Field title="Unit or suite"><Input name="street2" maxLength={150} defaultValue={d.to?.street2} /></Field>
        <Field title="City"><Input name="city" maxLength={100} defaultValue={d.to?.city} /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field title="State"><Input name="state" pattern="[A-Za-z]{2}" maxLength={2} placeholder="PA" defaultValue={d.to?.state} /></Field>
          <Field title="ZIP code"><Input name="zip" pattern="[0-9]{5}(-[0-9]{4})?" maxLength={10} defaultValue={d.to?.zip} /></Field>
        </div>
        <h3 className="border-t border-line pt-3 font-semibold">Packed box</h3>
        <div className="grid grid-cols-2 gap-2">
          {measures.map((k,i) => <Field key={k} title={['Length (in)', 'Width (in)', 'Height (in)', 'Weight (oz)'][i]}>
            <Input name={k} type="number" inputMode="decimal" min={0.01} step="any" max={k === 'weightOz' ? 2400 : 300} required={!!d[k]} defaultValue={d[k]} />
          </Field>)}
        </div>
        <Field title="Pirate Ship quote (USD)">
          <Input name="pirate" type="number" inputMode="decimal" min={0.01} step="0.01" max={5000} placeholder="Optional" defaultValue={d.pirateCents ? (d.pirateCents / 100).toFixed(2) : ''} />
        </Field>
        {d.pirateCents && <p className="text-xs text-ink-muted">Re-enter the Pirate Ship price after changing the package or destination.</p>}
      </>}
      <Field title="Carrier and service"><Input name="carrier" maxLength={50} placeholder="UPS Ground Saver" defaultValue={d.carrier} /></Field>
      <Field title="Tracking number"><Input name="tracking" maxLength={80} defaultValue={d.tracking} /></Field>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={back}>Back</Button>
        <Button type="submit" data-testid="save-shipment">{busy ? 'Saving…' : 'Save changes'}</Button>
      </div>
    </fieldset>
  </form>;
}

function Rates({ d, access, quote, approve }: { d: Draft; access: Access; quote: () => void; approve: (idx: number, price: Rate) => void }) {
  const ready = d.vendor && d.reference && d.to && measures.every(k => d[k]);
  const expired = !d.quotedAt || Date.now() - Date.parse(d.quotedAt) > 86_400_000;
  const choices = (d.rates ?? []).map((r, idx) => ({ ...r, idx }));
  if (d.pirateCents) choices.unshift({ carrier: 'Pirate Ship', service: d.carrier ?? '', amountCents: d.pirateCents, idx: -1 });
  choices.sort((a,b) => a.amountCents - b.amountCents);
  return <div className="space-y-2 border-t border-line pt-3">
    <h3 className="font-semibold">Compare postage</h3>
    {!ready && <p className="text-xs text-ink-muted">For quotes, add the vendor, reference, destination, packed weight and dimensions in Edit details.</p>}
    {!access.ratesConfigured ? <p className="text-xs text-ink-muted">EasyPost is off. Add a Pirate Ship quote and service manually in Edit details.</p> :
      access.canApprove && ready && <>
        <p className="text-xs text-ink-muted">Sends addresses and package measurements to EasyPost. No postage will be purchased.</p>
        <Button type="button" size="sm" variant="secondary" onClick={quote} data-testid="get-rates">{d.quotedAt ? 'Refresh rates' : 'Get EasyPost rates'}</Button>
      </>}
    {d.quotedAt && <p className="text-xs text-ink-muted">EasyPost · {when(d.quotedAt)}{expired && ' · Expired'}</p>}
    {!!choices.length && <ul className="divide-y divide-line">
      {choices.map(r => {
        const delta = r.idx !== -1 && d.pirateCents ? r.amountCents - d.pirateCents : null;
        return <li key={r.idx} className="flex items-center justify-between gap-2 py-2">
          <div className="min-w-0 flex-1 text-[13px]">
            <p>{r.carrier} · {r.service || 'Add service'}</p>
            {delta != null && <span className={delta > 0 ? 'text-ink-muted' : 'text-emerald-600 dark:text-emerald-400'}>
              {delta === 0 ? 'Same as Pirate Ship' : money(Math.abs(delta)) + (delta > 0 ? ' above' : ' below') + ' Pirate Ship'}
            </span>}
          </div>
          <span className="font-medium tabular-nums">{money(r.amountCents)}</span>
          {access.canApprove && !!ready && <Button size="sm" variant="secondary" disabled={r.idx === -1 ? !r.service : expired} onClick={() => approve(r.idx, r)}>Review</Button>}
        </li>;
      })}
    </ul>}
    {!access.canApprove && <p className="text-xs text-ink-muted">An admin can request and approve rates.</p>}
  </div>;
}

async function uploadLabel(url: string, file: File, updatedAt: string): Promise<Result> {
  if (file.size > 3_000_000) throw new ApiError(400, 'Choose a label under 3 MB.');
  const body = new FormData();
  body.set('updatedAt', updatedAt);
  body.set('label', file);
  const response = await fetch(url, { method: 'POST', credentials: 'same-origin', body });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new ApiError(response.status, data?.error || 'The label could not be attached.');
  }
  return response.json();
}


type ConfirmAction = { title: string; detail: string; path: string; body: object };

function DraftReview({ draft: d, access, close, onUpdate }: { draft: Draft; access: Access; close: () => void; onUpdate: (d: Draft) => void }) {
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState<ConfirmAction>();
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const qc = useQueryClient();
  const url = base + '/' + d.id;
  const open = access.canManage && d.status !== 'closed' && d.status !== 'cancelled';
  const editable = open && d.status !== 'shipped';
  const description = [purposeNames[d.purpose], states[d.status], day(d.createdAt)].join(' · ');
  async function run(action: () => Promise<Result>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const result = await action();
      onUpdate(result.draft);
      void qc.invalidateQueries({queryKey:[base]});
      if (result.draft.status === 'shipped') void qc.invalidateQueries({queryKey:['/api/packages/returns']});
    } catch (err) {
      setError(errorText(err));
      if (err instanceof ApiError && err.status === 409) void qc.invalidateQueries({queryKey:[base]});
    } finally { setBusy(false); }
  }
  const save = (form: FormData) => void run(() => patch<Result>(url, editPayload(d, form)));
  function confirm(action: ConfirmAction) {
    setFile(undefined);
    setError('');
    setPending(action);
  }
  function back() { setError(''); setPending(undefined); setEditing(false); }
  return <Popup title={editing ? 'Edit details' : pending ? pending.title : 'Shipping request'} description={description} close={close} busy={busy}>
    {editing ? <EditShipment d={d} onSave={save} busy={busy} back={back} /> :
      <fieldset disabled={busy} className="min-w-0 space-y-3">
        <div className="space-y-1 rounded-xl bg-surface-sunk p-3 text-[13px]">
          <p className="text-base font-semibold">{d.qty} × {d.item}</p>
          <p>{[d.vendor, d.orderNumber && 'Order ' + d.orderNumber, d.reference].filter(Boolean).join(' · ')}</p>
          {d.note && <p className="whitespace-pre-line text-ink-muted">{d.note}</p>}
          {d.slackUrl && <details>
            <summary className="cursor-pointer py-1 text-primary">Slack context</summary>
            <p className="whitespace-pre-line">{d.slackContext}</p>
            <a className="inline-flex items-center gap-1 py-1 text-primary" href={d.slackUrl} target="_blank" rel="noopener noreferrer">Open in Slack <ExternalLink className="size-3" /></a>
          </details>}
        </div>
        {d.to && <p>{[d.to.name,d.to.street1,d.to.street2,d.to.city,d.to.state,d.to.zip].filter(Boolean).join(', ')}</p>}
        {measures.some(k => d[k]) && <p>{measures.slice(0,3).map(k => d[k] ?? '—').join(' × ')} in · {d.weightOz ?? '—'} oz</p>}
        {d.approvedRate && <p className="font-semibold">Approved · {d.approvedRate.carrier} {d.approvedRate.service} · {money(d.approvedRate.amountCents)}</p>}
        {(d.tracking || d.carrier) && <p>{[d.carrier,d.tracking,d.packageStatus?.replaceAll('_', ' ')].filter(Boolean).join(' · ')}</p>}
        {pending ? <div className="space-y-3">
          <p>{pending.detail}</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={back}>Back</Button>
            <Button onClick={() => void run(() => post<Result>(url + pending.path, { ...pending.body, updatedAt: d.updatedAt }))}>
              {pending.title}
            </Button>
          </div>
        </div> : <>
          {editable && <Button variant="secondary" onClick={() => { setFile(undefined); setError(''); setEditing(true); }} data-testid="edit-shipment">Edit details</Button>}
          {editable && d.status === 'draft' && <Rates d={d} access={access}
            quote={() => void run(() => post<Result>(url + '/quote', {updatedAt:d.updatedAt}))}
            approve={(idx, r) => confirm({
              title: 'Approve rate', path: '/approve', body: {rateIndex:idx},
              detail: 'Approve ' + money(r.amountCents) + ' for ' + r.carrier + ' ' + r.service + '? You’ll still need to buy the label separately.',
            })} />}
          {d.hasLabel && <div className="space-y-2">
            <Button asChild className="w-full"><a href={url + '/label'} target="_blank" rel="noopener noreferrer"><Printer />Open label to print</a></Button>
            <p className="text-xs text-ink-muted">Use Print in your browser or Share → Print on iPhone.</p>
          </div>}
          {editable && !d.hasLabel && <div className="space-y-2 border-t border-line pt-3">
            <h3 className="font-semibold">Attach shipping label</h3>
            <p className="text-xs text-ink-muted">
              {d.approvedRate ? 'Buy the approved postage separately and upload the label here.' : 'Already have a prepaid label? Attach it without requesting a quote.'}
              {' '}PDF, PNG or JPEG up to 3 MB. Check the file before attaching. It locks the shipping details.
            </p>
            <Input type="file" accept="application/pdf,image/png,image/jpeg" aria-label="Shipping label" onChange={e => { setError(''); setFile(e.target.files?.[0]); }} />
            {file && <Button className="w-full" onClick={() => void run(() => uploadLabel(url + '/label', file, d.updatedAt))}><FileUp />Attach label</Button>}
          </div>}
          {editable && d.hasLabel && (d.tracking ? <Button className="w-full" variant="secondary" onClick={() => confirm({
            path:'/status', title:'Mark shipped', body:{status:'shipped'}, detail:'Confirm the carrier has the package. Package Track will follow tracking number ' + d.tracking + '.',
          })}>Mark shipped</Button> : <p className="text-xs text-ink-muted">Add tracking in Edit details before marking this shipped.</p>)}
          {editable && <Button variant="ghost" size="sm" tone="destructive" onClick={() => confirm({
            title:'Cancel request', path:'/status', body:{status:'cancelled'}, detail:'This closes the request and blocks label printing. Any postage must be voided with the carrier separately.',
          })}>Cancel request</Button>}
          {open && d.status === 'shipped' && <Button variant="secondary" onClick={() => confirm({
            title:'Close request', path:'/status', body:{status:'closed'}, detail:'Confirm the vendor has completed this return. Closing the request does not issue a refund.',
          })}>Close request</Button>}
        </>}
      </fieldset>}
    {(busy || error) && <p role="status" className={'sticky bottom-0 mt-2 bg-surface py-2 ' + (error ? 'text-destructive' : 'text-ink-muted')}>{error || 'Working…'}</p>}
  </Popup>;
}

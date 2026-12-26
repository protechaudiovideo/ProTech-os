import { DisclosureSummary } from '@/components/ui/disclosure';
import { useQuery } from '@tanstack/react-query';
import { ArrowUpRight, FileText, LockKeyhole, Paperclip, Search } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { formatDToolsScope } from '@shared/projects/dtools-scope-format';
import { formatDateOnly } from '@shared/proposals/dates';
import { formatCents } from '@shared/proposals/money';
import { SearchSurface } from '@/components/ui/design-surface';
import { Button as KitButton } from '@/components/ui/button';
import { rowTitle } from '@/components/ui/collection-styles';
import { Badge, Button, ErrorState, Input, Loading, PageHeader } from '../components/ui';
import './dtools-history.css';

type Row = Record<string, unknown>;
interface HistoryRecord {
  kind: string;
  id: string;
  title: string;
  number: string;
  data: Row;
  related: Array<{ kind: string; id: string; title: string; number: string; href: string }>;
  files: Array<{ name: string; href: string | null }>;
  localHref: string | null;
}

const kinds: Record<string, string> = {
  project: 'Project', opportunity: 'Opportunity', client: 'Client', quote: 'Proposal', change: 'Change order', service: 'Service contract',
};
const isRow = (x: unknown): x is Row => !!x && typeof x === 'object' && !Array.isArray(x);
const rows = (x: unknown): Row[] => Array.isArray(x) ? x.filter(isRow) : [];
const text = (x: unknown) => typeof x === 'string' || typeof x === 'number' ? String(x).trim() : '';
const join = (...parts: unknown[]) => parts.map(text).filter(Boolean).join(' · ');
const date = (x: unknown) => formatDateOnly(text(x).split('T')[0]);
const dollars = (x: unknown) => text(x) && Number.isFinite(Number(x)) ? formatCents(Math.round(Number(x) * 100)) : '';
const percent = (x: unknown, fractional: boolean) => text(x) && Number.isFinite(Number(x))
  ? (Number(x) * (fractional ? 100 : 1)).toLocaleString('en-US', { maximumFractionDigits: 4 }) + '%' : '';
const plain = (x: unknown) => formatDToolsScope(text(x));
const internal = (href: string | null) => href && /^\/(?![\\/])/.test(href) && !/[\s\\]/.test(href) ? href : undefined;

function address(value: unknown) {
  if (!isRow(value)) return '';
  return [value.addressLine1, value.addressLine2, value.city, [value.state, value.postalCode].filter(Boolean).join(' '), value.country]
    .map(text).filter(Boolean).join(', ');
}

function Facts({ fields }: { fields: Record<string, string> }) {
  const visible = Object.entries(fields).filter(([, value]) => value);
  if (!visible.length) return null;
  return <dl className="history-facts">
    {visible.map(([key, value]) => <div key={key}>
      <dt className="small muted">{key}</dt>
      <dd>{value}</dd>
    </div>)}
  </dl>;
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <section className="history-section" aria-label={title}>
    <div className="history-heading"><h2>{title}</h2>{action}</div>
    <div className="card history-content stack">{children}</div>
  </section>;
}

function Group({ title, entries, render }: { title: string; entries: Row[]; render: (entry: Row) => ReactNode }) {
  if (!entries.length) return null;
  return <Section title={title}>{entries.map((row, i) => <div key={i} className="stack"
    style={i ? { borderTop: '1px solid var(--fl-line)', paddingTop: 12 } : undefined}>{render(row)}</div>)}</Section>;
}

function index(entries: unknown) {
  return new Map(rows(entries).map(r => [text(r.id), text(r.fullName) || text(r.name)]));
}

function Items({ data }: { data: Row }) {
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(40);
  const items = rows(data.items);
  if (!items.length) return null;
  const locations = index(data.locations), systems = index(data.systems), phases = index(data.phases);
  const labor = index(data.laborTypes), discounts = index(data.discounts);
  const place = (i: Row) => join(text(i.location) || locations.get(text(i.locationId)),
    text(i.system) || systems.get(text(i.systemId)), text(i.phase) || phases.get(text(i.phaseId)));
  const query = search.trim().toLowerCase();
  const matches = query ? items.filter(i => join(i.name, i.shortName, i.brand, i.model, i.partNumber, i.category, place(i)).toLowerCase().includes(query)) : items;
  return <Section title={`Line items (${items.length})`} action={
    <SearchSurface>
      <Search size={16} className="pointer-events-none absolute left-3" aria-hidden />
      <Input type="search" leadingIconInset aria-label="Search line items" placeholder="Item, model or room" value={search}
        onChange={e => { setSearch(e.target.value); setLimit(40); }} />
    </SearchSurface>}>
    {query && <span className="muted small" role="status">{matches.length} matching items</span>}
    {matches.slice(0, limit).map((i, n) => <details key={text(i.id) || n} className="history-item">
      <DisclosureSummary density="row">
        <span className="block min-w-0">
          <strong className={rowTitle}>{text(i.quantity) && `${text(i.quantity)} × `}{text(i.name) || text(i.shortName) || join(i.brand, i.model) || text(i.type)}</strong>
          {text(i.changeType) && <Badge plain>{text(i.changeType)}</Badge>}
          <span className="muted small block">
            {join(place(i), i.isOptional && 'Optional', i.isClientSupplied && 'Client supplied', i.isBillable === false ? 'Nonbillable' : dollars(i.unitPrice) && `${dollars(i.unitPrice)} each`)}
          </span>
        </span>
      </DisclosureSummary>
      <div className="stack pb-3">
        <Facts fields={{
          Brand: text(i.brand), Model: text(i.model), 'Part number': text(i.partNumber), Category: text(i.category),
          Supplier: text(i.supplier), 'Order status': text(i.orderStatus), Installation: text(i.installStatus),
          'Unit price': dollars(i.unitPrice), 'Unit labor': dollars(i.unitLaborPrice), 'Unit cost': dollars(i.unitCost),
          Discount: discounts.get(text(i.discountId)) || '', 'Labor type': labor.get(text(i.laborTypeId)) || '',
        }} />
        <div className="prewrap">{plain(i.description) || plain(i.shortDescription)}</div>
        {rows(i.laborItems).map((line, k) => <div className="muted" key={k}>
          {join(labor.get(text(line.laborTypeId)) || 'Labor', phases.get(text(line.phaseId)), dollars(line.price))}
        </div>)}
      </div>
    </details>)}
    {matches.length > limit && <Button onClick={() => setLimit(limit + 40)}>Show more items</Button>}
  </Section>;
}

function RecordDetail({ record, embedded }: { record: HistoryRecord; embedded: boolean }) {
  const { data, related, files, localHref, kind } = record;
  const status = text(data.stage) || text(data.state) || text(data.systemState) || text(data.status);
  const local = internal(localHref);
  const sites = [address(data.siteAddress), ...rows(data.siteAddresses).map(address)].filter(Boolean);
  const scope = plain(data.scopeOfWork);
  const adjustments = rows(data.adjustments);
  const terms = [...rows(data.paymentTerms), ...rows(data.paymentSchedules)];
  // D-Tools stores some schedules in fractions and others in whole percentages.
  const fractionalTerms = terms.filter(t => t.isPercent).reduce((sum, t) => sum + (Number(t.percent) || 0), 0) <= 1.01;
  const contacts = [...rows(data.contacts), ...rows(data.resources)];
  const total = dollars(data.total);
  const reference = join(kinds[kind], record.number, text(data.version) && `v${text(data.version)}`, data.isArchived && 'Archived');
  return <div className="stack-l history-detail" data-testid="dtools-history">
    {!embedded && <PageHeader title={record.title || record.number || kinds[kind]}
      sub={<span className="inline-flex items-center gap-1.5"><LockKeyhole size={13} aria-hidden />D-Tools history · Read only</span>}
      actions={local && <KitButton variant="outline" asChild><a href={local}>Open in ProTech OS <ArrowUpRight size={15} aria-hidden /></a></KitButton>} />}
    <section className="card history-content history-overview" aria-label="Overview">
      <div className="history-reference">
        <div className="row">
          <h2>{reference || 'Overview'}</h2>
          {status && <Badge tone={/^(accepted|won|completed|paid)$/i.test(status) ? 'success' : 'neutral'}>{status}</Badge>}
        </div>
        {embedded && <span className="small muted">Read only</span>}
        {total && <div className="history-total num"><span className="sr-only">Total </span>{total}</div>}
      </div>
      <Facts fields={{
        Client: join(data.clientName, data.clientNumber), Type: text(data.projectType) || text(data.type),
        Project: join(data.projectName, data.projectNumber), 'Lead source': text(data.leadSource), Priority: text(data.priority),
        Price: dollars(data.price), Budget: dollars(data.budget),
        Service: dollars(data.servicePrice), Subscription: dollars(data.subscriptionPrice),
        'Project manager': text(data.projectManager), Salesperson: text(data.salesperson), Owner: text(data.owner),
        'Billing address': address(data.billingAddress), 'Site address': sites.join(' · '),
        Email: join(data.email, data.secondaryEmail), Phone: join(data.phone, data.mobile),
        Created: date(data.createdDate), Updated: date(data.modifiedDate), Accepted: date(data.acceptedDate),
        'Valid until': date(data.validUntilDate), 'Won on': date(data.opportunityWonDate),
        Start: date(data.startDate || data.estimatedProjectStartDate), End: date(data.endDate || data.estimatedProjectEndDate),
        Completed: date(data.completedDate), 'Closing date': date(data.actualCloseDate || data.estimatedCloseDate),
        Canceled: date(data.canceledDate), 'Payment due': date(data.paymentDueDate),
        'Lost reason': join(data.lostReason, data.lostDescription),
      }} />
    </section>
    {related.length > 0 && <Section title="Related records">
      {related.map(r => <a className="row" key={r.kind + r.id} href={internal(r.href)}>
        <FileText size={16} aria-hidden /><span className="grow">{join(kinds[r.kind], r.number, r.title)}</span><ArrowUpRight size={15} aria-hidden />
      </a>)}
    </Section>}
    {files.length > 0 && <Section title="Files">
      {files.map((f, i) => internal(f.href)
        ? <a key={i} href={internal(f.href)} target="_blank" rel="noreferrer" className="row"><Paperclip size={15} aria-hidden />{f.name}</a>
        : <div key={i} className="muted">{f.name} · File unavailable</div>)}
    </Section>}
    {scope && <Section title="Scope of work"><div className="prewrap">{scope}</div></Section>}
    <Items data={data} />
    <Group title="Labor" entries={rows(data.laborTypes)} render={l => <Facts fields={{
      Type: text(l.name), Hours: typeof l.totalTimeInSeconds === 'number' ? (l.totalTimeInSeconds / 3600).toLocaleString('en-US', { maximumFractionDigits: 2 }) : '',
      'Hourly price': dollars(l.hourlyPrice), 'Hourly cost': dollars(l.hourlyCost),
    }} />} />
    <Group title="Time entries" entries={rows(data.timeEntries)} render={t => <Facts fields={{
      Date: date(t.date), Team: text(t.resource), Task: text(t.projectTask), Work: join(t.laborType, t.type),
      Duration: join(text(t.hoursWorkedInMinutes) && `${text(t.hoursWorkedInMinutes)} min`, t.isOvertime && 'Overtime'),
      Billable: typeof t.isBillable === 'boolean' ? t.isBillable ? 'Yes' : 'No' : '',
    }} />} />
    <Group title="Purchase orders" entries={rows(data.purchaseOrders)} render={o => <>
      <Facts fields={{ Order: text(o.number), Supplier: text(o.supplier), Status: text(o.status),
        Ordered: date(o.orderedDate), Received: date(o.receivedDate) }} />
      {rows(o.products).map((p, i) => <div key={i}>
        {join(text(p.name) || join(p.brand, p.model), p.partNumber, text(p.quantity) && `${text(p.quantity)} ordered`,
          text(p.receivedQuantity) && `${text(p.receivedQuantity)} received`)}
      </div>)}
    </>} />
    <Group title="Adjustments and discounts" entries={[...adjustments, ...rows(data.discounts)]} render={a => <Facts fields={{
      Name: text(a.name), 'Applies to': text(a.applyTo),
      Value: a.isPercent ? percent(a.percent, adjustments.includes(a) && Math.abs(Number(a.percent)) <= 1) : dollars(a.amount),
    }} />} />
    <Group title="Taxes" entries={rows(data.taxes)} render={tax => <Facts fields={{
      Name: text(tax.name), Rate: percent(tax.rate, Number(tax.rate) <= 1), 'Applies to': text(tax.applyOn),
    }} />} />
    <Group title="Payment schedule" entries={terms} render={t => <Facts fields={{
      Milestone: text(t.paymentTerm) || text(t.payment), Share: t.isPercent ? percent(t.percent, fractionalTerms) : '',
      Amount: dollars(t.amount), 'Bill on': date(t.billingDate), Due: date(t.dueDate), Status: text(t.status),
    }} />} />
    <Group title="Payments" entries={rows(data.payments)} render={p => <>
      <Facts fields={{
        Payment: join(p.number, p.name), Status: text(p.status), Total: dollars(p.totalAmount ?? p.amount),
        Tax: dollars(p.taxAmount), Paid: dollars(p.paidAmount), 'Paid on': date(p.paidDate),
        Billed: date(p.billingDate), Due: date(p.dueDate), Terms: text(p.terms),
      }} />
      {text(p.notes) && <p className="prewrap">{plain(p.notes)}</p>}
    </>} />
    {text(data.serviceContractDescription) && <Section title="Service agreement"><div className="prewrap">{plain(data.serviceContractDescription)}</div></Section>}
    <Group title="Service plans" entries={kind === 'service' ? [data] : rows(data.servicePlans)} render={s => <>
      <strong>{join(s.name, s.isClientSelected ? 'Selected' : s.isDeclined ? 'Declined' : s.isOptional ? 'Optional' : '')}</strong>
      <Facts fields={{ Price: dollars(s.fixedPrice), Monthly: dollars(s.pricePerMonth), Billing: text(s.billingFrequency), Start: date(s.estimatedStartDate) }} />
      <p className="prewrap">{plain(s.description)}</p>
      {rows(s.features).map((f, i) => <div key={i}>{plain(f.displayText) || text(f.type)}</div>)}
      {text(s.termsAndConditionsText) && <details><DisclosureSummary density="inline">Terms and conditions</DisclosureSummary><p className="prewrap">{plain(s.termsAndConditionsText)}</p></details>}
    </>} />
    <Group title="Contacts and team" entries={contacts} render={c => <Facts fields={{
      Name: text(c.name) || [c.firstName, c.lastName].filter(Boolean).join(' '), Role: text(c.title), Company: text(c.company),
      Email: join(c.email, c.secondaryEmail), Phone: join(c.phone, c.mobile), Address: address(c),
    }} />} />
  </div>;
}

export default function DToolsHistory({ quoteSourceId }: { quoteSourceId?: string }) {
  const params = useParams();
  const kind = quoteSourceId ? 'quote' : params.kind ?? '';
  const id = quoteSourceId ?? params.id ?? '';
  const state = useQuery({
    queryKey: ['dtools-history', kind, id], gcTime: 0, retry: false,
    queryFn: async ({ signal }): Promise<HistoryRecord> => {
      const res = await fetch(`/api/proposals/os/history/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, {
        credentials: 'same-origin', cache: 'no-store', signal,
      });
      if (!res.ok) throw new Error(res.status === 403 ? 'You do not have access to this record.' : 'Check the link or try again.');
      return res.json();
    },
  });
  return <div className="stack">
    {state.isPending ? <Loading label="Loading D-Tools history" />
      : state.isError ? <ErrorState title="D-Tools record unavailable" error={state.error} onRetry={() => void state.refetch()} />
      : <RecordDetail key={kind + id} record={state.data} embedded={!!quoteSourceId} />}
  </div>;
}

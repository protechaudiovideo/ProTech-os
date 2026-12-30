import { directionsUrl } from '@/lib/directions';
import { SearchAddButton } from '@/components/ds/search-dock';
import { PageTools } from '@/shell/PageTools';
// Customers list, new-customer form and the customer page. The customer page is the hub (plan 5.11, CRM-HUB-xxx):
// Overview, Jobs, Proposals, Documents, Messages, Calls, Service and Timeline tabs, with quick actions (customer-hub.tsx).
import { justCallHref } from '@/lib/justcall';
import { CallMedia, type CallAvailability } from './call-media';
import { ExtraActions } from './common';
import { LoadError } from '@/components/load-error';
import { formatPhone, formatPhoneInput } from '@shared/phone';
import { lazy, Suspense, useState } from 'react';
import { Link, useLocation, useSearch } from 'wouter';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ChevronRight, ClipboardList, Copy, Home, Link2, Mail, MapPin, Phone, Plus, Trash2, UserRound } from 'lucide-react';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { EditIcon } from '@/components/ds/edit-icon';
import { FieldStack } from '@/components/ui/field-stack';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { StatusBadge } from '@/components/ds';
import { AlphabetIndex, compareNames } from '@/components/alphabet-index';
import { actionRow, FilterSwitch, directoryFilters, DirectorySearch, Group, GroupNote } from '../grouped';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, del, get, patch, post } from '@/lib/api';
import { NotFoundPage, PageHeader } from '../main';
import {
  ago, canEdit, canManage, CrmNav, dateTime, day, fullAddress, money, Pager, useCrmLevel, useDebounced,
  type Contact, type Customer, type CustomerRow, type Lead, type Paged, type Project, type Property, type Stage, type TimelineItem,
} from './common';
import { LeadDialog, NewLeadDialog } from './pipeline';
import { ReportHistoryLink } from './report-history-link';
import { ClientProfile } from './client-profile';
import { ClientInvoices, InvoicePreview } from './client-invoices';
import { ClientArchive } from './client-archive';
import { BillingCard } from '../money/billing';
import { CustomerPhotosTab } from '../photos/tabs';
import { useSeesFinances } from '../money/common';
import {
  DocumentsTab, HUB_TABS, HubNav, hubTabs, JobsTab, MessagesTab, ProposalsTab, QuickActions, ServiceTab, type HubCounts, type HubTab,
} from './customer-hub';

// Files (docs/features/files.md): loaded when the tab is opened.
const FilesTab = lazy(() => import('@/pages/drive/FilesTab'));

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Something went wrong.');

export function CustomersPage() {
  const level = useCrmLevel();
  const [, navigate] = useLocation();
  const [q, setQ] = useState('');
  const [directory, setDirectory] = useState<'clients' | 'all'>('clients');
  const [active, setActive] = useState<'active' | 'inactive' | 'all'>('active');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const query = useDebounced(q.trim());
  const params = new URLSearchParams({ active, directory, page: String(page), alphabet: '1' });
  if (query) params.set('q', query);
  const filterKey = `${directory}:${active}:${query}`;
  const { data, isLoading, isPlaceholderData, error, refetch } = useQuery<Paged<CustomerRow & { isClient: boolean }> & { offsets?: Record<string, number> }>({
    queryKey: [`/api/crm/customers?${params}`],
    meta: { filterKey },
    // Keep the index mounted during a jump, but never carry rows over to different filters.
    placeholderData: (previous, previousQuery) => previousQuery?.meta?.filterKey === filterKey ? previous : undefined,
  });
  // Respect the indexed server order so the row numbers match offsets, including ties across pages.
  const items = data?.offsets ? data.items : [...(data?.items ?? [])].sort((a, b) => compareNames(a.displayName, b.displayName));

  if (error) return <><CrmNav top /><LoadError label="clients" error={error} retry={() => void refetch()} /></>;
  return (
    <>
    <CrmNav top />
    <div className="min-w-0">
      <PageHeader
        title="Clients"
        description="Inquiries stay in Pipeline until a proposal is accepted. Returning clients stay here."
        actions={canEdit(level) && <ClientArchive />}
      />
      <PageTools
        search={<DirectorySearch value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} hint="Name, email, phone, address or number" label="Search clients" testId="input-customer-search" />}
        action={canEdit(level) && <SearchAddButton label="New client" onClick={() => setAdding(true)} data-testid="button-new-customer" />}
      />
      <div className="mb-4 space-y-2">
        <div className={directoryFilters}>
          <FilterSwitch label="Directory" value={directory} onChange={(v) => { setDirectory(v); setPage(1); }} options={[{ value: 'clients', label: 'Clients' }, { value: 'all', label: 'All contacts' }]} />
          <FilterSwitch label="Status" value={active} onChange={(v) => { setActive(v); setPage(1); }} options={[{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }, { value: 'all', label: 'All' }]} />
        </div>
      </div>
      <AlphabetIndex
        names={items.map(c => c.displayName)}
        offsets={data?.offsets}
        total={data?.offsets ? data.total : items.length}
        start={data?.offsets ? (data.page - 1) * data.pageSize : 0}
        onJump={data?.offsets ? (index) => setPage(Math.floor(index / data.pageSize) + 1) : undefined}
      >
      <Card density="compact" aria-busy={isPlaceholderData || isLoading}>
        <CardContent className="p-0">
          <Table>
            <TableHeader className="max-sm:hidden">
              <TableRow>
                <TableHead>Client</TableHead>
                <TableHead className="hidden md:table-cell">Contact</TableHead>
                <TableHead className="hidden sm:table-cell">City</TableHead>
                <TableHead className="hidden lg:table-cell">Open leads</TableHead>
                <TableHead className="hidden md:table-cell">Last activity</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((c, i) => (
                <TableRow key={c.id} data-alpha-index={i} className="cursor-pointer" onClick={() => navigate(`/customers/${c.id}`)} data-testid={`row-customer-${c.id}`}>
                  <TableCell>
                    <Link href={`/customers/${c.id}`} className="font-medium hover:underline touch:inline-flex touch:items-center" onClick={(e) => e.stopPropagation()}>{c.displayName}</Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      {c.kind === 'commercial' ? <Building2 className="size-3" /> : <Home className="size-3" />}
                      <span>{c.kind === 'commercial' ? 'Commercial' : 'Residential'}</span>
                      {c.number && <span>· {c.number}</span>}
                      {c.isClient === false && <StatusBadge dot={false}>Inquiry</StatusBadge>}
                      {!c.isActive && <StatusBadge dot={false}>Inactive</StatusBadge>}
                    </div>
                  </TableCell>
                  <TableCell className="hidden text-sm md:table-cell">
                    <div>{c.email ?? '—'}</div>
                    <div className="text-muted-foreground">{formatPhone(c.phone ?? c.mobile)}</div>
                  </TableCell>
                  <TableCell className="hidden text-sm sm:table-cell">{c.city ?? '—'}</TableCell>
                  <TableCell className="hidden text-sm lg:table-cell">{c.openLeads || '—'}</TableCell>
                  <TableCell className="hidden whitespace-nowrap text-sm text-muted-foreground md:table-cell" title={c.lastActivityAt ? dateTime(c.lastActivityAt) : undefined} data-testid={`text-last-activity-${c.id}`}>{ago(c.lastActivityAt)}</TableCell>
                </TableRow>
              ))}
              {!isLoading && items.length === 0 && (
                <TableRow><TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">{directory === 'clients' ? (
                    <>{query ? 'No clients match.' : 'No clients yet.'} <Button variant="ghost" tone="brand" onClick={() => { setDirectory('all'); setPage(1); }}>Include inquiries</Button></>
                  ) : query ? 'No contacts match.' : 'No contacts yet.'}</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
          {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </CardContent>
      </Card>
      </AlphabetIndex>
      <CustomerDialog open={adding} onOpenChange={setAdding} onSaved={(id) => navigate(`/customers/${id}`)} />
    </div>
    </>
  );
}

type CustomerForm = {
  kind: 'residential' | 'commercial'; displayName: string; companyName: string; email: string; phone: string; mobile: string; notes: string;
  address1: string; city: string; state: string; postalCode: string;
};
const emptyCustomer: CustomerForm = { kind: 'residential', displayName: '', companyName: '', email: '', phone: '', mobile: '', notes: '', address1: '', city: '', state: '', postalCode: '' };

/** New customer, or edit of a manual one. */
function CustomerDialog({ open, onOpenChange, onSaved, existing }: { open: boolean; onOpenChange: (v: boolean) => void; onSaved: (id: string) => void; existing?: Customer }) {
  const qc = useQueryClient();
  const [form, setForm] = useState<CustomerForm>(emptyCustomer);
  const [error, setError] = useState<string | null>(null);
  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      setError(null);
      setForm(existing ? { ...emptyCustomer, kind: existing.kind, displayName: existing.displayName, companyName: existing.companyName ?? '', email: existing.email ?? '', phone: existing.phone ?? '', mobile: existing.mobile ?? '', notes: existing.notes ?? '' } : emptyCustomer);
    }
  }
  const set = (k: keyof CustomerForm) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  const setPhone = (k: 'phone' | 'mobile') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: formatPhoneInput(e.target.value) });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const base = { kind: form.kind, displayName: form.displayName, companyName: form.companyName || null, email: form.email, phone: form.phone || null, mobile: form.mobile || null, notes: form.notes || null };
    try {
      if (existing) {
        await patch(`/api/crm/customers/${existing.id}`, base);
        onSaved(existing.id);
      } else {
        const property = form.address1.trim() ? { address1: form.address1, city: form.city || null, state: form.state || null, postalCode: form.postalCode || null } : undefined;
        const row = await post<{ id: string }>('/api/crm/customers', { ...base, property });
        onSaved(row.id);
      }
      qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/crm') });
      onOpenChange(false);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent viewport="dynamic" className="overflow-y-auto sm:max-w-lg" onOpenAutoFocus={event => {
        if (!window.matchMedia('(max-width: 767px)').matches) return;
        const title = (event.target as HTMLElement).querySelector<HTMLElement>('[data-client-heading]');
        if (title) { event.preventDefault(); title.focus(); }
      }}>
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle data-client-heading="" tabIndex={-1}>{existing ? 'Edit client' : 'New client'}</DialogTitle>
            <DialogDescription>{existing ? 'Changes are saved to ProTech OS only.' : 'A new client in ProTech OS.'}</DialogDescription>
          </DialogHeader>
          <div className="my-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
            <FieldStack className="sm:col-span-2"><Label htmlFor="c-name">Name</Label><Input id="c-name" required value={form.displayName} onChange={set('displayName')} placeholder="e.g. Smith Residence" data-testid="input-customer-name" /></FieldStack>
            <FieldStack>
              <Label htmlFor="c-kind">Type</Label>
              <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as CustomerForm['kind'] })}>
                <SelectTrigger id="c-kind"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="residential">Residential</SelectItem><SelectItem value="commercial">Commercial</SelectItem></SelectContent>
              </Select>
            </FieldStack>
            <FieldStack><Label htmlFor="c-company">Company</Label><Input id="c-company" value={form.companyName} onChange={set('companyName')} /></FieldStack>
            <FieldStack className="sm:col-span-2"><Label htmlFor="c-email">Email</Label><Input id="c-email" type="email" value={form.email} onChange={set('email')} data-testid="input-customer-email" /></FieldStack>
            <FieldStack><Label htmlFor="c-phone">Phone</Label><Input id="c-phone" type="tel" value={form.phone} onChange={setPhone('phone')} /></FieldStack>
            <FieldStack><Label htmlFor="c-mobile">Mobile</Label><Input id="c-mobile" type="tel" value={form.mobile} onChange={setPhone('mobile')} /></FieldStack>
            {!existing && (
              <details className="sm:col-span-2">
                <DisclosureSummary>Add address{form.address1 && ' · ' + form.address1}</DisclosureSummary>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldStack className="sm:col-span-2"><Label htmlFor="c-addr">Address</Label><Input id="c-addr" value={form.address1} onChange={set('address1')} data-testid="input-customer-address" /></FieldStack>
                <FieldStack><Label htmlFor="c-city">City</Label><Input id="c-city" value={form.city} onChange={set('city')} /></FieldStack>
                <div className="grid grid-cols-2 gap-2">
                  <FieldStack><Label htmlFor="c-state">State</Label><Input id="c-state" value={form.state} onChange={set('state')} /></FieldStack>
                  <FieldStack><Label htmlFor="c-zip">ZIP</Label><Input id="c-zip" value={form.postalCode} onChange={set('postalCode')} /></FieldStack>
                </div>
                </div>
              </details>
            )}
            <FieldStack className="sm:col-span-2"><Label htmlFor="c-notes">Notes</Label><Textarea id="c-notes" value={form.notes} onChange={set('notes')} rows={3} /></FieldStack>
          </div>
          <DialogFooter className="max-md:sticky max-md:bottom-0 max-md:bg-surface max-md:py-2 max-md:pb-[max(env(safe-area-inset-bottom),0.5rem)]"><Button type="submit" data-testid="button-save-customer">{existing ? 'Save' : 'Add client'}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface CustomerDetail { customer: Customer; properties: Property[]; contacts: Contact[]; projects: Project[]; leads: Lead[] }

export function CustomerDetailPage({ id }: { id: string }) {
  const level = useCrmLevel();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data, isLoading, error, refetch } = useQuery<CustomerDetail>({ queryKey: [`/api/crm/customers/${id}`] });
  const { data: stages = [] } = useQuery<Stage[]>({ queryKey: ['/api/crm/stages'] });
  const [editing, setEditing] = useState(false);
  const [newLead, setNewLead] = useState(false);
  const [lead, setLead] = useState<Lead | null>(null);
  const [addingProperty, setAddingProperty] = useState(false);
  const [addingContact, setAddingContact] = useState(false);
  const refresh = () => qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith(`/api/crm/customers/${id}`) || String(q.queryKey[0]).startsWith('/api/crm/leads') });
  const fail = (err: unknown) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' });
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const intakeEdit = ['edit', 'manage'].includes((user?.access as Record<string, string> | undefined)?.intake ?? 'none');
  const { data: hub } = useQuery<HubCounts>({ queryKey: [`/api/crm/customers/${id}/hub`] });
  const seesPhotos = ((user?.access as Record<string, string> | undefined)?.photos ?? 'none') !== 'none';
  const { data: photoCount } = useQuery<{ count: number }>({ queryKey: [`/api/photos/count?customerId=${id}`], enabled: seesPhotos });
  // Invoices, payments and balance (docs/features/payments.md PAY-061): admins and Account Balances users only.
  const finances = useSeesFinances();
  const invoicePreview = new URLSearchParams(useSearch()).get('invoicePreview');
  const preview = finances && invoicePreview;
  // ?tab=jobs etc. opens a tab directly.
  const [tab, setTabState] = useState<HubTab>(() => {
    const t = new URLSearchParams(window.location.search).get('tab') as HubTab | null;
    return t && HUB_TABS.includes(t) ? t : 'overview';
  });
  const setTab = (t: HubTab) => {
    setTabState(t);
    const url = new URL(window.location.href);
    if (t === 'overview') url.searchParams.delete('tab'); else url.searchParams.set('tab', t);
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}`);
  };
  // "Start site intake" from the customer (plan 5.3, LIF-010): the intake is linked to this customer.
  const startIntake = async () => {
    try { navigate((await post<{ url: string }>(`/api/lifecycle/customers/${id}/intake`)).url); } catch (err) { fail(err); }
  };

  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <><CrmNav top /><LoadError label="this client" error={error} retry={() => void refetch()} /></>;
  if (isLoading || !data) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const { customer: c } = data;
  const stageLabel = (k: string) => stages.find((s) => s.key === k)?.label ?? k;

  return (
    <>
    <CrmNav top />
    {preview && <InvoicePreview customerId={id} selected={preview} />}
    {/* Keep filters and expanded invoice rows mounted while viewing a PDF. */}
    <div className="mx-auto max-w-6xl" hidden={!!preview}>
      {!preview && <PageHeader
        className="mb-3"
        title={c.displayName}
        description={[c.kind === 'commercial' ? 'Commercial' : 'Residential', c.number, c.isActive ? null : 'Inactive'].filter(Boolean).join(' · ')}
      />}
      {tab !== 'overview' && (c.phone || c.mobile || c.email) && <div className="mb-2 flex flex-wrap items-center gap-x-4 text-sm text-brand md:hidden">
        {(c.phone || c.mobile) && <a className="flex min-h-10 items-center gap-2" href={justCallHref(c.phone || c.mobile)}><Phone className="size-4" />{formatPhone(c.phone || c.mobile)}</a>}
        {c.email && <a className="flex min-h-10 items-center gap-2 break-all" href={`mailto:${c.email}`}><Mail className="size-4 shrink-0" />{c.email}</a>}
      </div>}
      <div className={`${actionRow} max-md:grid max-md:grid-cols-2 max-md:[&>*]:px-1 max-md:[&>*]:whitespace-normal`} data-glass-off="" data-testid="customer-quick-actions">
        {intakeEdit && <Button variant="outline" onClick={startIntake} data-testid="button-customer-start-intake"><ClipboardList /> Start intake</Button>}
        {canEdit(level) && <Button variant="outline" onClick={() => setEditing(true)} data-testid="button-edit-customer"><EditIcon /> Edit</Button>}
        <ExtraActions>
        <QuickActions customerId={id} customerName={c.displayName} />
        {canEdit(level) && <Button variant="outline" onClick={() => setNewLead(true)} data-testid="button-customer-new-lead"><Plus /> Lead</Button>}
        </ExtraActions>
      </div>
      <HiddenNotice customer={c} onRestored={refresh} />
      <HubNav tabs={hubTabs(user?.access as Record<string, string> | undefined, hub?.tabs && { ...hub.tabs, photos: photoCount?.count ?? null })} tab={tab} onTab={setTab} />
      {tab === 'overview' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <div className="min-w-0 space-y-5 lg:col-span-2">
              {finances && <ClientInvoices key={id} customerId={id} />}
              <Group title="Leads">
                {data.leads.length === 0 && <GroupNote>No leads.</GroupNote>}
                {data.leads.map((l) => {
                  const next = l.followUps?.find((f) => !f.doneAt);
                  return (
                    <Button surface="directory-row" type="button" key={l.id} onClick={() => setLead(l)} className="justify-between" data-testid={`lead-${l.id}`}>
                      <span className="min-w-0">
                        <span className="block break-words text-[15px] font-medium leading-[22px]">{l.title}</span>
                        <span className="block text-small text-ink-muted">{stageLabel(l.stage)}{l.ownerName ? ` · ${l.ownerName}` : ''}{next ? ` · follow up ${day(next.dueOn)}` : ''}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-small tabular-nums">
                        {l.estimatedValueCents != null && money(l.estimatedValueCents)}
                        {l.status !== 'open' && <StatusBadge tone={l.status === 'won' ? 'ok' : 'neutral'} dot={false}>{l.status === 'won' ? 'Won' : 'Lost'}</StatusBadge>}
                        <ChevronRight className="size-4 text-ink-muted/70" />
                      </span>
                    </Button>
                  );
                })}
              </Group>
              <Group
                title="Jobs"
                aside={<div className="flex flex-wrap items-center justify-end"><ReportHistoryLink customerId={id} />{data.projects.length > 0 && <Button variant="ghost" size="sm" tone="brand" className="-mr-2" onClick={() => setTab('jobs')} data-testid="button-see-jobs">Stages and counts</Button>}</div>}
              >
                {data.projects.length === 0 && <GroupNote>No jobs.</GroupNote>}
                {data.projects.map((p) => (
                  <Link key={p.id} href={`/projects/${p.id}`} className="flex min-h-11 items-center justify-between gap-3 px-4 py-2.5 hover:bg-surface-sunk/60 active:bg-surface-sunk" data-testid={`project-${p.id}`}>
                    <span className="min-w-0">
                      <span className="block break-words text-[15px] font-medium leading-[22px]">{p.number ? `${p.number} · ` : ''}{p.name}</span>
                      <span className="block text-small text-ink-muted">{[p.dtoolsStage, p.projectManager].filter(Boolean).join(' · ') || '—'}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2 text-small tabular-nums">{p.priceCents != null && money(p.priceCents)} <ProjectStatus status={p.status} /><ChevronRight className="size-4 text-ink-muted/70" /></span>
                  </Link>
                ))}
              </Group>
              {finances && <BillingCard customerId={id} title="ProTech OS invoices and payments" />}
            </div>
            <div className="contents lg:block lg:min-w-0 lg:space-y-5">
              <div className="order-first min-w-0">
              <Group
                title="Details"
                aside={canEdit(level) && <Button variant="ghost" size="sm" tone="brand" className="-mr-2" onClick={() => setAddingProperty(true)} data-testid="button-add-property"><Plus /> Add address</Button>}
              >
                {c.companyName && c.companyName !== c.displayName && <p className="flex min-h-11 items-center gap-3 px-4 py-2 text-[15px]"><Building2 className="size-4 shrink-0 text-ink-muted" />{c.companyName}</p>}
                {[c.email, c.secondaryEmail].filter(Boolean).map((e) => <a key={e} className="flex min-h-11 items-center gap-3 break-all px-4 py-2 text-[15px] text-brand hover:bg-surface-sunk/60" href={`mailto:${e}`}><Mail className="size-4 shrink-0 text-ink-muted" />{e}</a>)}
                {[c.phone, c.mobile].filter(Boolean).map((p) => <a key={p} className="flex min-h-11 items-center gap-3 px-4 py-2 text-[15px] text-brand hover:bg-surface-sunk/60" href={justCallHref(p)}><Phone className="size-4 shrink-0 text-ink-muted" />{formatPhone(p)}</a>)}
                {data.properties.length === 0 && <GroupNote>No addresses.</GroupNote>}
                {data.properties.map((p) => (
                  <div key={p.id} className="flex items-start gap-3 px-4 py-2.5">
                    <MapPin className="mt-1 size-4 shrink-0 text-ink-muted" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-[15px] font-medium leading-[22px]">{p.label ?? 'Address'} {p.isBilling && <StatusBadge dot={false}>Billing</StatusBadge>}</div>
                      <a className="inline-flex min-h-8 max-w-full items-center text-small text-brand [overflow-wrap:anywhere] hover:underline" target="_blank" rel="noreferrer" title="Directions in Google Maps" href={directionsUrl(fullAddress(p))}>{fullAddress(p)}</a>
                    </div>
                    {canEdit(level) && (
                      <Button variant="ghost" size="sm" iconOnly="always" tone="muted" className="-mr-2" aria-label="Remove address" onClick={() => del(`/api/crm/properties/${p.id}`).then(refresh, fail)}><Trash2 /></Button>
                    )}
                  </div>
                ))}
                <ClientProfile key={id} customerId={id} notes={c.notes} showEmpty={!c.companyName && !c.email && !c.secondaryEmail && !c.phone && !c.mobile && !data.properties.length} />
              </Group>
              </div>
              <Group
                title="Contacts"
                aside={canEdit(level) && <Button variant="ghost" size="sm" tone="brand" className="-mr-2" onClick={() => setAddingContact(true)} data-testid="button-add-contact"><Plus /> Add</Button>}
              >
                {data.contacts.length === 0 && <GroupNote>No other contacts.</GroupNote>}
                {data.contacts.map((p) => (
                  <div key={p.id} className="flex items-start gap-3 px-4 py-2.5">
                    <UserRound className="mt-1 size-4 shrink-0 text-ink-muted" />
                    <div className="min-w-0 flex-1 text-small">
                      <div className="flex flex-wrap items-center gap-1.5 text-[15px] font-medium leading-[22px]">{p.name} {p.isPrimary && <StatusBadge dot={false}>Primary</StatusBadge>}</div>
                      {p.role && <div className="text-ink-muted">{p.role}</div>}
                      {p.email && <a className="flex min-h-8 items-center break-all text-brand hover:underline" href={`mailto:${p.email}`}>{p.email}</a>}
                      {[p.phone, p.mobile].filter(Boolean).map((n) => <a key={n} className="flex min-h-8 items-center text-brand hover:underline" href={justCallHref(n)}>{formatPhone(n)}</a>)}
                    </div>
                    {canEdit(level) && (
                      <Button variant="ghost" size="sm" iconOnly="always" tone="muted" className="-mr-2" aria-label="Remove contact" onClick={() => del(`/api/crm/contacts/${p.id}`).then(refresh, fail)}><Trash2 /></Button>
                    )}
                  </div>
                ))}
              </Group>
              <CustomerLinkCard customerId={id} />
            </div>
          </div>
      )}
      {tab === 'jobs' && <JobsTab customerId={id} />}
      {tab === 'photos' && <CustomerPhotosTab customerId={id} customerName={c.displayName} />}
      {tab === 'proposals' && <ProposalsTab customerId={id} />}
      {tab === 'documents' && <DocumentsTab customerId={id} />}
      {tab === 'files' && <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}><FilesTab at={`customer:${id}`} /></Suspense>}
      {tab === 'messages' && <MessagesTab customerId={id} />}
      {tab === 'service' && <ServiceTab customerId={id} customerName={c.displayName} />}
      {tab === 'calls' && <Timeline customerId={id} callsOnly />}
      {tab === 'timeline' && <Timeline customerId={id} />}

      <CustomerDialog open={editing} onOpenChange={setEditing} existing={c} onSaved={refresh} />
      <PropertyDialog open={addingProperty} onOpenChange={setAddingProperty} customerId={id} onSaved={refresh} />
      <ContactDialog open={addingContact} onOpenChange={setAddingContact} customerId={id} onSaved={refresh} />
      <NewLeadDialog open={newLead} onOpenChange={setNewLead} customer={{ id: c.id, displayName: c.displayName }} onSaved={refresh} />
      {lead && <LeadDialog lead={lead} onClose={() => { setLead(null); refresh(); }} />}
    </div>
    </>
  );
}

export function ProjectStatus({ status }: { status: string }) {
  if (status === 'active') return <StatusBadge tone="info" dot={false}>Active</StatusBadge>;
  if (status === 'completed') return <StatusBadge tone="ok" dot={false}>Completed</StatusBadge>;
  if (status === 'archived') return <StatusBadge dot={false}>Archived</StatusBadge>;
  return <StatusBadge dot={false}>{status}</StatusBadge>;
}


function PropertyDialog({ open, onOpenChange, customerId, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; customerId: string; onSaved: () => void }) {
  const empty = { label: '', address1: '', address2: '', city: '', state: '', postalCode: '' };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const setPhone = (k: 'phone' | 'mobile') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: formatPhoneInput(e.target.value) });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await post(`/api/crm/customers/${customerId}/properties`, Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v.trim() || (k === 'address1' ? v : null)])));
      onSaved();
      onOpenChange(false);
      setForm(empty);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader><DialogTitle>Add an address</DialogTitle><DialogDescription>A home, office or job site for this client.</DialogDescription></DialogHeader>
          <div className="my-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
            <FieldStack className="sm:col-span-2"><Label htmlFor="p-label">Label</Label><Input id="p-label" value={form.label} onChange={set('label')} placeholder="e.g. Shore house" /></FieldStack>
            <FieldStack className="sm:col-span-2"><Label htmlFor="p-a1">Street</Label><Input id="p-a1" required value={form.address1} onChange={set('address1')} data-testid="input-property-address" /></FieldStack>
            <FieldStack className="sm:col-span-2"><Label htmlFor="p-a2">Unit or suite</Label><Input id="p-a2" value={form.address2} onChange={set('address2')} /></FieldStack>
            <FieldStack><Label htmlFor="p-city">City</Label><Input id="p-city" value={form.city} onChange={set('city')} /></FieldStack>
            <div className="grid grid-cols-2 gap-2">
              <FieldStack><Label htmlFor="p-state">State</Label><Input id="p-state" value={form.state} onChange={set('state')} /></FieldStack>
              <FieldStack><Label htmlFor="p-zip">ZIP</Label><Input id="p-zip" value={form.postalCode} onChange={set('postalCode')} /></FieldStack>
            </div>
          </div>
          <DialogFooter><Button type="submit" data-testid="button-save-property">Add address</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ContactDialog({ open, onOpenChange, customerId, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; customerId: string; onSaved: () => void }) {
  const empty = { name: '', role: '', email: '', phone: '', mobile: '' };
  const [form, setForm] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  const setPhone = (k: 'phone' | 'mobile') => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: formatPhoneInput(e.target.value) });
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    try {
      await post(`/api/crm/customers/${customerId}/contacts`, { name: form.name, role: form.role || null, email: form.email, phone: form.phone || null, mobile: form.mobile || null });
      onSaved();
      onOpenChange(false);
      setForm(empty);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <form onSubmit={submit}>
          <DialogHeader><DialogTitle>Add a contact</DialogTitle><DialogDescription>Add a spouse, office manager or builder for this client.</DialogDescription></DialogHeader>
          <div className="my-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
            <FieldStack><Label htmlFor="ct-name">Name</Label><Input id="ct-name" required value={form.name} onChange={set('name')} data-testid="input-contact-name" /></FieldStack>
            <FieldStack><Label htmlFor="ct-role">Role</Label><Input id="ct-role" value={form.role} onChange={set('role')} /></FieldStack>
            <FieldStack className="sm:col-span-2"><Label htmlFor="ct-email">Email</Label><Input id="ct-email" type="email" value={form.email} onChange={set('email')} /></FieldStack>
            <FieldStack><Label htmlFor="ct-phone">Phone</Label><Input id="ct-phone" type="tel" value={form.phone} onChange={setPhone('phone')} /></FieldStack>
            <FieldStack><Label htmlFor="ct-mobile">Mobile</Label><Input id="ct-mobile" type="tel" value={form.mobile} onChange={setPhone('mobile')} /></FieldStack>
          </div>
          <DialogFooter><Button type="submit" data-testid="button-save-contact">Add contact</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Readable names for timeline import sources. */
const IMPORT_SOURCES: Record<string, string> = { 'notion-kb': 'the Notion Clients Knowledge Base', notion: 'Notion', justcall: 'JustCall' };

const KIND_LABELS: Record<string, string> = {
  note: 'Note', text: 'Text', email: 'Email', call: 'Call', document: 'Document', proposal: 'Proposal', project: 'Project', lead: 'Pipeline', signature: 'Signature', link: 'Client link',
};

function Timeline({ customerId, callsOnly = false }: { customerId: string; callsOnly?: boolean }) {
  const level = useCrmLevel();
  const qc = useQueryClient();
  const [kind, setKind] = useState(callsOnly ? 'call' : 'all');
  const base = `/api/crm/customers/${customerId}/timeline`;
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading, error, refetch } = useInfiniteQuery({
    queryKey: [base, kind],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams();
      if (kind !== 'all') p.set('kind', kind);
      if (pageParam) p.set('before', pageParam);
      return get<{ items: (TimelineItem & { call?: CallAvailability })[]; hasMore: boolean }>(`${base}?${p}`);
    },
    getNextPageParam: (last) => (last.hasMore ? last.items.at(-1)?.occurredAt : undefined),
  });
  const items = data?.pages.flatMap((p) => p.items) ?? [];
  const [addingNote, setAddingNote] = useState(false);
  const [note, setNote] = useState({ kind: 'note', title: '', body: '' });
  const add = useMutation({
    mutationFn: () => post(`/api/crm/customers/${customerId}/notes`, { kind: note.kind, title: note.title, body: note.body || null }),
    onSuccess: () => { setAddingNote(false); setNote({ kind: note.kind, title: '', body: '' }); qc.invalidateQueries({ queryKey: [base] }); },
  });

  return (
    <div className="mx-auto max-w-4xl">
      <div>
        {!callsOnly && <div className="mb-3 flex items-center justify-between gap-2">
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger className="w-44" aria-label="Show"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everything</SelectItem>
              {Object.entries(KIND_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
            </SelectContent>
          </Select>
          {canEdit(level) && <Button size="sm" variant="outline" aria-expanded={addingNote} data-testid="button-compose-note" onClick={() => setAddingNote(v => !v)}>{addingNote ? 'Close' : 'Add note'}</Button>}
        </div>}
      {canEdit(level) && addingNote && (
        <Card density="compact" className="mb-3 self-start">
          <CardHeader className="pb-3"><CardTitle>Add to the timeline</CardTitle></CardHeader>
          <CardContent>
            <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); add.mutate(); }}>
              <Select value={note.kind} onValueChange={(v) => setNote({ ...note, kind: v })}>
                <SelectTrigger aria-label="Kind"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="note">Note</SelectItem>
                  <SelectItem value="call">Call</SelectItem>
                  <SelectItem value="email">Email</SelectItem>
                  <SelectItem value="text">Text</SelectItem>
                </SelectContent>
              </Select>
              <Input required value={note.title} onChange={(e) => setNote({ ...note, title: e.target.value })} placeholder="What happened" aria-label="Title" data-testid="input-note-title" />
              <Textarea value={note.body} onChange={(e) => setNote({ ...note, body: e.target.value })} placeholder="Details (optional)" rows={4} aria-label="Details" />
              {add.error && <p className="text-sm text-destructive">{errorText(add.error)}</p>}
              <Button type="submit" className="w-full" disabled={add.isPending} data-testid="button-add-note">Add</Button>
              <p className="text-xs text-muted-foreground">This only records it here. Nothing is sent to the client.</p>
            </form>
          </CardContent>
        </Card>
      )}
        <Card density="compact">
          <CardContent className="p-0">
            <ol className="divide-y" data-testid="list-timeline">
              {isLoading && <li className="px-4 py-3 text-small text-ink-muted">Loading…</li>}
              {items.map((e) => (
                <li key={e.id} className="px-4 py-3 [overflow-wrap:anywhere]">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="font-medium">{e.title}</span>
                    <time className="text-xs text-muted-foreground" dateTime={e.occurredAt}>{dateTime(e.occurredAt)}</time>
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {[KIND_LABELS[e.kind] ?? e.kind, e.projectName, e.actorName, e.module?.startsWith('import:') ? `from ${IMPORT_SOURCES[e.module.slice(7)] ?? e.module.slice(7)}` : null].filter(Boolean).join(' · ')}
                  </div>
                  {e.body && <p className="mt-1.5 whitespace-pre-wrap text-sm">{e.body}</p>}
                  {e.call && <CallMedia customerId={customerId} eventId={e.id} call={e.call} />}
                </li>
              ))}
              {error && <li><LoadError label={callsOnly ? "calls" : "the client timeline"} error={error} retry={() => void refetch()} /></li>}
              {!error && !isLoading && items.length === 0 && <li className="px-4 py-10 text-center text-sm text-muted-foreground">{callsOnly ? 'No calls yet.' : 'Nothing here yet.'}</li>}
            </ol>
            {hasNextPage && (
              <div className="border-t p-3 text-center">
                <Button variant="outline" size="sm" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>Show older</Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

    </div>
  );
}

function CustomerLinkCard({ customerId }: { customerId: string }) {
  const level = useCrmLevel();
  const { toast } = useToast();
  const qc = useQueryClient();
  const key = `/api/crm/customers/${customerId}/link`;
  const { data } = useQuery<{ active: boolean; createdAt: string | null }>({ queryKey: [key] });
  const [url, setUrl] = useState<string | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: [key] }); qc.invalidateQueries({ queryKey: [`/api/crm/customers/${customerId}/timeline`] }); };
  const fail = (err: unknown) => toast({ title: 'Not saved', description: errorText(err), variant: 'destructive' });
  return (
    <Card density="compact">
      <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2"><Link2 className="size-4" /> Client link</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">One private link where the client sees their proposals and signed documents.</p>
        <p data-testid="text-link-status">{data?.active ? `Active since ${day(data.createdAt)}.` : 'No active link.'}</p>
        {url && (
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <Input readOnly aria-label="Private client link" value={url} onFocus={(e) => e.target.select()} data-testid="input-customer-link" />
              <Button variant="outline" size="icon" className="shrink-0" aria-label="Copy" onClick={() => navigator.clipboard.writeText(url).then(() => toast({ title: 'Copied' }))}><Copy /></Button>
            </div>
            <p className="text-xs text-muted-foreground">Copy it now. It is shown only once. Nothing is sent to the client.</p>
          </div>
        )}
        {canManage(level) && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" data-testid="button-create-link" onClick={() => post<{ url: string }>(key).then((r) => { setUrl(r.url); refresh(); }, fail)}>
              {data?.active ? 'Replace link' : 'Create link'}
            </Button>
            {data?.active && <Button variant="ghost" size="sm" data-testid="button-revoke-link" onClick={() => del(key).then(() => { setUrl(null); refresh(); }, fail)}>Turn off</Button>}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Shown on a record folded into another customer, or removed on the review list. */
function HiddenNotice({ customer: c, onRestored }: { customer: Customer; onRestored: () => void }) {
  const level = useCrmLevel();
  const { toast } = useToast();
  const { data: kept } = useQuery<CustomerDetail>({ queryKey: [`/api/crm/customers/${c.mergedIntoId}`], enabled: !!c.mergedIntoId });
  if (!c.mergedIntoId && !c.removedAt) return null;
  const restore = () => post(`/api/crm/customers/${c.id}/restore`).then(onRestored, (err) => toast({ title: 'Not restored', description: errorText(err), variant: 'destructive' }));
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-md border border-dashed px-4 py-3 text-sm" data-testid="notice-hidden-customer">
      <span>
        {c.mergedIntoId ? (
          <>This is a duplicate record, folded into <Link href={`/customers/${c.mergedIntoId}`} className="font-medium underline">{kept?.customer.displayName ?? 'the retained client'}</Link>. It is hidden from lists and search.</>
        ) : (
          <>Removed from ProTech OS on {day(c.removedAt)}. It is hidden from lists and search.</>
        )}
      </span>
      {canManage(level) && <Button variant="outline" size="sm" onClick={restore} data-testid="button-restore-customer">Restore</Button>}
    </div>
  );
}

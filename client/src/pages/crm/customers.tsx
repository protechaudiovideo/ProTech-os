// Customers list, new-customer form and the customer page. The customer page is the hub (plan 5.11, CRM-HUB-xxx):
// Overview, Jobs, Proposals, Documents, Messages, Service and Timeline tabs, with quick actions (customer-hub.tsx).
import { formatPhone, formatPhoneInput } from '@shared/phone';
import { lazy, Suspense, useState } from 'react';
import { Link, useLocation } from 'wouter';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Building2, ClipboardList, Copy, Home, Link2, Mail, MapPin, Phone, Plus, Search, Trash2, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/hooks/use-auth';
import { ApiError, del, get, patch, post } from '@/lib/api';
import { NotFoundPage, PageHeader } from '../main';
import {
  ago, canEdit, canManage, CrmNav, dateTime, day, DToolsTag, fullAddress, money, Pager, useCrmLevel, useDebounced,
  type Contact, type Customer, type CustomerRow, type Lead, type Paged, type Project, type Property, type Stage, type TimelineItem,
} from './common';
import { LeadDialog, NewLeadDialog } from './pipeline';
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
  const [kind, setKind] = useState<'all' | 'residential' | 'commercial'>('all');
  const [active, setActive] = useState<'active' | 'inactive' | 'all'>('active');
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const query = useDebounced(q.trim());
  const params = new URLSearchParams({ active, page: String(page) });
  if (query) params.set('q', query);
  if (kind !== 'all') params.set('kind', kind);
  const { data, isLoading } = useQuery<Paged<CustomerRow>>({ queryKey: [`/api/crm/customers?${params}`] });
  const items = data?.items ?? [];

  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Customers"
        description="Everyone ProTech works for, with their addresses, contacts, projects and history."
        actions={canEdit(level) ? <Button onClick={() => setAdding(true)} data-testid="button-new-customer"><Plus /> New customer</Button> : null}
      />
      <div className="mb-4 flex flex-wrap gap-2">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} placeholder="Name, email, phone, address or number" className="pl-8" aria-label="Search customers" data-testid="input-customer-search" />
        </div>
        <Select value={kind} onValueChange={(v) => { setKind(v as typeof kind); setPage(1); }}>
          <SelectTrigger className="w-40" aria-label="Type"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All types</SelectItem>
            <SelectItem value="residential">Residential</SelectItem>
            <SelectItem value="commercial">Commercial</SelectItem>
          </SelectContent>
        </Select>
        <Select value={active} onValueChange={(v) => { setActive(v as typeof active); setPage(1); }}>
          <SelectTrigger className="w-36" aria-label="Status"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="all">All</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Customer</TableHead>
                <TableHead className="hidden md:table-cell">Contact</TableHead>
                <TableHead className="hidden sm:table-cell">City</TableHead>
                <TableHead className="hidden lg:table-cell">Open leads</TableHead>
                <TableHead className="hidden md:table-cell">Last activity</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((c) => (
                <TableRow key={c.id} className="cursor-pointer" onClick={() => navigate(`/customers/${c.id}`)} data-testid={`row-customer-${c.id}`}>
                  <TableCell>
                    <Link href={`/customers/${c.id}`} className="font-medium hover:underline touch:inline-flex touch:items-center" onClick={(e) => e.stopPropagation()}>{c.displayName}</Link>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                      {c.kind === 'commercial' ? <Building2 className="size-3" /> : <Home className="size-3" />}
                      <span>{c.kind === 'commercial' ? 'Commercial' : 'Residential'}</span>
                      {c.number && <span>· {c.number}</span>}
                      {!c.isActive && <Badge variant="secondary">Inactive</Badge>}
                      <DToolsTag show={c.source === 'dtools'} />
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
                <TableRow><TableCell colSpan={5} className="py-10 text-center text-sm text-muted-foreground">{query ? 'No customers match.' : 'No customers yet. They appear here after the first D-Tools import.'}</TableCell></TableRow>
              )}
            </TableBody>
          </Table>
          {data && <Pager page={data.page} pageSize={data.pageSize} total={data.total} onPage={setPage} />}
        </CardContent>
      </Card>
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
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>{existing ? 'Edit customer' : 'New customer'}</DialogTitle>
            <DialogDescription>{existing ? 'Changes are saved to ProTech OS only.' : 'For someone not in D-Tools yet. Customers from D-Tools arrive on their own.'}</DialogDescription>
          </DialogHeader>
          <div className="my-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="c-name">Name</Label><Input id="c-name" required value={form.displayName} onChange={set('displayName')} placeholder="e.g. Smith Residence" data-testid="input-customer-name" /></div>
            <div className="space-y-1.5">
              <Label>Type</Label>
              <Select value={form.kind} onValueChange={(v) => setForm({ ...form, kind: v as CustomerForm['kind'] })}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="residential">Residential</SelectItem><SelectItem value="commercial">Commercial</SelectItem></SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5"><Label htmlFor="c-company">Company</Label><Input id="c-company" value={form.companyName} onChange={set('companyName')} /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="c-email">Email</Label><Input id="c-email" type="email" value={form.email} onChange={set('email')} data-testid="input-customer-email" /></div>
            <div className="space-y-1.5"><Label htmlFor="c-phone">Phone</Label><Input id="c-phone" type="tel" value={form.phone} onChange={setPhone('phone')} /></div>
            <div className="space-y-1.5"><Label htmlFor="c-mobile">Mobile</Label><Input id="c-mobile" type="tel" value={form.mobile} onChange={setPhone('mobile')} /></div>
            {!existing && (
              <>
                <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="c-addr">Address</Label><Input id="c-addr" value={form.address1} onChange={set('address1')} data-testid="input-customer-address" /></div>
                <div className="space-y-1.5"><Label htmlFor="c-city">City</Label><Input id="c-city" value={form.city} onChange={set('city')} /></div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1.5"><Label htmlFor="c-state">State</Label><Input id="c-state" value={form.state} onChange={set('state')} /></div>
                  <div className="space-y-1.5"><Label htmlFor="c-zip">ZIP</Label><Input id="c-zip" value={form.postalCode} onChange={set('postalCode')} /></div>
                </div>
              </>
            )}
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="c-notes">Notes</Label><Textarea id="c-notes" value={form.notes} onChange={set('notes')} rows={3} /></div>
          </div>
          <DialogFooter><Button type="submit" data-testid="button-save-customer">{existing ? 'Save' : 'Add customer'}</Button></DialogFooter>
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
  const { data, isLoading, error } = useQuery<CustomerDetail>({ queryKey: [`/api/crm/customers/${id}`] });
  const { data: stages = [] } = useQuery<Stage[]>({ queryKey: ['/api/crm/stages'] });
  const [editing, setEditing] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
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
  if (isLoading || !data) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const { customer: c } = data;
  const fromDtools = Boolean(c.dtoolsId);
  const stageLabel = (k: string) => stages.find((s) => s.key === k)?.label ?? k;

  return (
    <>
    <CrmNav top />
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title={c.displayName}
        description={[c.kind === 'commercial' ? 'Commercial' : 'Residential', c.number, c.isActive ? null : 'Inactive in D-Tools'].filter(Boolean).join(' · ')}
        actions={
          <div className="flex flex-wrap gap-2" data-testid="customer-quick-actions">
            {intakeEdit && <Button variant="outline" onClick={startIntake} data-testid="button-customer-start-intake"><ClipboardList /> Start intake</Button>}
            <QuickActions customerId={id} customerName={c.displayName} />
            {canEdit(level) && <Button variant="outline" onClick={() => setNewLead(true)} data-testid="button-customer-new-lead"><Plus /> Lead</Button>}
            {canEdit(level) && <Button variant="outline" onClick={() => (fromDtools ? setNotesOpen(true) : setEditing(true))} data-testid="button-edit-customer">{fromDtools ? 'Edit notes' : 'Edit'}</Button>}
          </div>
        }
      />
      <HiddenNotice customer={c} onRestored={refresh} />
      {fromDtools && (
        <p className="mb-4 flex items-center gap-2 text-xs text-muted-foreground"><DToolsTag show /> Name, contact details, addresses and projects come from D-Tools{c.dtoolsSyncedAt ? ` (last checked ${dateTime(c.dtoolsSyncedAt)})` : ''}. Change them in D-Tools; notes can be added here.</p>
      )}
      <HubNav tabs={hubTabs(user?.access as Record<string, string> | undefined, hub?.tabs && { ...hub.tabs, photos: photoCount?.count ?? null })} tab={tab} onTab={setTab} />
      {tab === 'overview' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <div className="space-y-4 lg:col-span-2">
              <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                  <CardTitle className="text-base">Leads</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {data.leads.length === 0 && <p className="text-sm text-muted-foreground">No leads.</p>}
                  {data.leads.map((l) => {
                    const next = l.followUps?.find((f) => !f.doneAt);
                    return (
                      <button key={l.id} onClick={() => setLead(l)} className="hover-elevate flex w-full flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-left" data-testid={`lead-${l.id}`}>
                        <span>
                          <span className="font-medium">{l.title}</span>
                          <span className="block text-xs text-muted-foreground">{stageLabel(l.stage)}{l.ownerName ? ` · ${l.ownerName}` : ''}{next ? ` · follow up ${day(next.dueOn)}` : ''}</span>
                        </span>
                        <span className="flex items-center gap-2 text-sm">
                          {l.estimatedValueCents != null && money(l.estimatedValueCents)}
                          {l.status !== 'open' && <Badge variant={l.status === 'won' ? 'default' : 'secondary'}>{l.status === 'won' ? 'Won' : 'Lost'}</Badge>}
                        </span>
                      </button>
                    );
                  })}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                  <CardTitle className="text-base">Jobs</CardTitle>
                  {data.projects.length > 0 && <Button variant="ghost" size="sm" onClick={() => setTab('jobs')} data-testid="button-see-jobs">Stages and counts</Button>}
                </CardHeader>
                <CardContent className="space-y-2">
                  {data.projects.length === 0 && <p className="text-sm text-muted-foreground">No jobs.</p>}
                  {data.projects.map((p) => (
                    <Link key={p.id} href={`/projects/${p.id}`} className="hover-elevate flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2" data-testid={`project-${p.id}`}>
                      <span>
                        <span className="font-medium">{p.number ? `${p.number} · ` : ''}{p.name}</span>
                        <span className="block text-xs text-muted-foreground">{[p.dtoolsStage, p.projectManager].filter(Boolean).join(' · ') || '—'}</span>
                      </span>
                      <span className="flex items-center gap-2 text-sm">{p.priceCents != null && money(p.priceCents)} <ProjectStatus status={p.status} /></span>
                    </Link>
                  ))}
                </CardContent>
              </Card>
              {finances && <BillingCard customerId={id} />}
            </div>
            <div className="space-y-4">
              <Card>
                <CardHeader className="pb-3"><CardTitle className="text-base">Details</CardTitle></CardHeader>
                <CardContent className="space-y-2 text-sm">
                  {c.companyName && c.companyName !== c.displayName && <p className="flex gap-2"><Building2 className="size-4 shrink-0 text-muted-foreground" />{c.companyName}</p>}
                  {[c.email, c.secondaryEmail].filter(Boolean).map((e) => <p key={e} className="flex gap-2"><Mail className="size-4 shrink-0 text-muted-foreground" /><a className="break-all hover:underline" href={`mailto:${e}`}>{e}</a></p>)}
                  {[c.phone, c.mobile].filter(Boolean).map((p) => <p key={p} className="flex gap-2"><Phone className="size-4 shrink-0 text-muted-foreground" /><a className="hover:underline" href={`tel:${p}`}>{formatPhone(p)}</a></p>)}
                  {c.notes && <p className="whitespace-pre-wrap border-t pt-2 text-muted-foreground" data-testid="text-customer-notes">{c.notes}</p>}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                  <CardTitle className="text-base">Addresses</CardTitle>
                  {canEdit(level) && <Button variant="ghost" size="sm" onClick={() => setAddingProperty(true)} data-testid="button-add-property"><Plus /> Add</Button>}
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {data.properties.length === 0 && <p className="text-muted-foreground">No addresses.</p>}
                  {data.properties.map((p) => (
                    <div key={p.id} className="flex gap-2">
                      <MapPin className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium">{p.label ?? 'Address'} {p.isBilling && <Badge variant="outline">Billing</Badge>}</div>
                        <a className="text-muted-foreground hover:underline touch:inline-flex touch:items-center" target="_blank" rel="noreferrer" href={`https://maps.google.com/?q=${encodeURIComponent(fullAddress(p))}`}>{fullAddress(p)}</a>
                      </div>
                      {canEdit(level) && !p.dtoolsKey && (
                        <Button variant="ghost" size="icon" aria-label="Remove address" onClick={() => del(`/api/crm/properties/${p.id}`).then(refresh, fail)}><Trash2 /></Button>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>
              <Card>
                <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-3">
                  <CardTitle className="text-base">Contacts</CardTitle>
                  {canEdit(level) && <Button variant="ghost" size="sm" onClick={() => setAddingContact(true)} data-testid="button-add-contact"><Plus /> Add</Button>}
                </CardHeader>
                <CardContent className="space-y-3 text-sm">
                  {data.contacts.length === 0 && <p className="text-muted-foreground">No other contacts.</p>}
                  {data.contacts.map((p) => (
                    <div key={p.id} className="flex gap-2">
                      <UserRound className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 font-medium">{p.name} {p.isPrimary && <Badge variant="outline">Primary</Badge>}</div>
                        {p.role && <div className="text-muted-foreground">{p.role}</div>}
                        {p.email && <a className="block break-all text-muted-foreground hover:underline" href={`mailto:${p.email}`}>{p.email}</a>}
                        {[p.phone, p.mobile].filter(Boolean).map((n) => <a key={n} className="block text-muted-foreground hover:underline" href={`tel:${n}`}>{formatPhone(n)}</a>)}
                      </div>
                      {canEdit(level) && !p.dtoolsId && (
                        <Button variant="ghost" size="icon" aria-label="Remove contact" onClick={() => del(`/api/crm/contacts/${p.id}`).then(refresh, fail)}><Trash2 /></Button>
                      )}
                    </div>
                  ))}
                </CardContent>
              </Card>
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
      {tab === 'timeline' && <Timeline customerId={id} />}

      <CustomerDialog open={editing} onOpenChange={setEditing} existing={c} onSaved={refresh} />
      <NotesDialog open={notesOpen} onOpenChange={setNotesOpen} customer={c} onSaved={refresh} />
      <PropertyDialog open={addingProperty} onOpenChange={setAddingProperty} customerId={id} onSaved={refresh} />
      <ContactDialog open={addingContact} onOpenChange={setAddingContact} customerId={id} onSaved={refresh} />
      <NewLeadDialog open={newLead} onOpenChange={setNewLead} customer={{ id: c.id, displayName: c.displayName }} onSaved={refresh} />
      {lead && <LeadDialog lead={lead} onClose={() => { setLead(null); refresh(); }} />}
    </div>
    </>
  );
}

export function ProjectStatus({ status }: { status: string }) {
  if (status === 'active') return <Badge>Active</Badge>;
  if (status === 'completed') return <Badge variant="secondary">Completed</Badge>;
  if (status === 'archived') return <Badge variant="outline">Archived</Badge>;
  return <Badge variant="outline">{status}</Badge>;
}

function NotesDialog({ open, onOpenChange, customer, onSaved }: { open: boolean; onOpenChange: (v: boolean) => void; customer: Customer; onSaved: () => void }) {
  const [notes, setNotes] = useState(customer.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  async function save() {
    try {
      await patch(`/api/crm/customers/${customer.id}`, { notes: notes || null });
      onSaved();
      onOpenChange(false);
    } catch (err) {
      setError(errorText(err));
    }
  }
  return (
    <Dialog open={open} onOpenChange={(v) => { if (v) setNotes(customer.notes ?? ''); onOpenChange(v); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Notes for {customer.displayName}</DialogTitle>
          <DialogDescription>Kept in ProTech OS. Gate codes, preferences, anything the team should know.</DialogDescription>
        </DialogHeader>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={6} data-testid="input-customer-notes" />
        <DialogFooter><Button onClick={save} data-testid="button-save-notes">Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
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
          <DialogHeader><DialogTitle>Add an address</DialogTitle><DialogDescription>A home, office or job site for this customer.</DialogDescription></DialogHeader>
          <div className="my-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="p-label">Label</Label><Input id="p-label" value={form.label} onChange={set('label')} placeholder="e.g. Shore house" /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="p-a1">Street</Label><Input id="p-a1" required value={form.address1} onChange={set('address1')} data-testid="input-property-address" /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="p-a2">Unit or suite</Label><Input id="p-a2" value={form.address2} onChange={set('address2')} /></div>
            <div className="space-y-1.5"><Label htmlFor="p-city">City</Label><Input id="p-city" value={form.city} onChange={set('city')} /></div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1.5"><Label htmlFor="p-state">State</Label><Input id="p-state" value={form.state} onChange={set('state')} /></div>
              <div className="space-y-1.5"><Label htmlFor="p-zip">ZIP</Label><Input id="p-zip" value={form.postalCode} onChange={set('postalCode')} /></div>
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
          <DialogHeader><DialogTitle>Add a contact</DialogTitle><DialogDescription>Someone else at this customer: a spouse, office manager or builder.</DialogDescription></DialogHeader>
          <div className="my-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
            {error && <p className="text-sm text-destructive sm:col-span-2">{error}</p>}
            <div className="space-y-1.5"><Label htmlFor="ct-name">Name</Label><Input id="ct-name" required value={form.name} onChange={set('name')} data-testid="input-contact-name" /></div>
            <div className="space-y-1.5"><Label htmlFor="ct-role">Role</Label><Input id="ct-role" value={form.role} onChange={set('role')} /></div>
            <div className="space-y-1.5 sm:col-span-2"><Label htmlFor="ct-email">Email</Label><Input id="ct-email" type="email" value={form.email} onChange={set('email')} /></div>
            <div className="space-y-1.5"><Label htmlFor="ct-phone">Phone</Label><Input id="ct-phone" type="tel" value={form.phone} onChange={setPhone('phone')} /></div>
            <div className="space-y-1.5"><Label htmlFor="ct-mobile">Mobile</Label><Input id="ct-mobile" type="tel" value={form.mobile} onChange={setPhone('mobile')} /></div>
          </div>
          <DialogFooter><Button type="submit" data-testid="button-save-contact">Add contact</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Readable names for timeline import sources. */
const IMPORT_SOURCES: Record<string, string> = { 'notion-kb': 'the Notion Clients Knowledge Base', notion: 'Notion' };

const KIND_LABELS: Record<string, string> = {
  note: 'Note', text: 'Text', email: 'Email', call: 'Call', document: 'Document', proposal: 'Proposal', project: 'Project', lead: 'Pipeline', signature: 'Signature', link: 'Customer link',
};

function Timeline({ customerId }: { customerId: string }) {
  const level = useCrmLevel();
  const qc = useQueryClient();
  const [kind, setKind] = useState('all');
  const base = `/api/crm/customers/${customerId}/timeline`;
  const { data, fetchNextPage, hasNextPage, isFetchingNextPage, isLoading } = useInfiniteQuery({
    queryKey: [base, kind],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const p = new URLSearchParams();
      if (kind !== 'all') p.set('kind', kind);
      if (pageParam) p.set('before', pageParam);
      return get<{ items: TimelineItem[]; hasMore: boolean }>(`${base}?${p}`);
    },
    getNextPageParam: (last) => (last.hasMore ? last.items.at(-1)?.occurredAt : undefined),
  });
  const items = data?.pages.flatMap((p) => p.items) ?? [];
  const [note, setNote] = useState({ kind: 'note', title: '', body: '' });
  const add = useMutation({
    mutationFn: () => post(`/api/crm/customers/${customerId}/notes`, { kind: note.kind, title: note.title, body: note.body || null }),
    onSuccess: () => { setNote({ kind: note.kind, title: '', body: '' }); qc.invalidateQueries({ queryKey: [base] }); },
  });

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      <div className="lg:col-span-2">
        <div className="mb-3 flex items-center justify-between gap-2">
          <Select value={kind} onValueChange={setKind}>
            <SelectTrigger className="w-44" aria-label="Show"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Everything</SelectItem>
              {Object.entries(KIND_LABELS).map(([k, v]) => <SelectItem key={k} value={k}>{v}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <Card>
          <CardContent className="p-0">
            <ol className="divide-y" data-testid="list-timeline">
              {items.map((e) => (
                <li key={e.id} className="px-4 py-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="font-medium">{e.title}</span>
                    <time className="text-xs text-muted-foreground" dateTime={e.occurredAt}>{dateTime(e.occurredAt)}</time>
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {[KIND_LABELS[e.kind] ?? e.kind, e.projectName, e.actorName, e.module?.startsWith('import:') ? `from ${IMPORT_SOURCES[e.module.slice(7)] ?? e.module.slice(7)}` : null].filter(Boolean).join(' · ')}
                  </div>
                  {e.body && <p className="mt-1.5 whitespace-pre-wrap text-sm">{e.body}</p>}
                </li>
              ))}
              {!isLoading && items.length === 0 && <li className="px-4 py-10 text-center text-sm text-muted-foreground">Nothing here yet.</li>}
            </ol>
            {hasNextPage && (
              <div className="border-t p-3 text-center">
                <Button variant="outline" size="sm" onClick={() => fetchNextPage()} disabled={isFetchingNextPage}>Show older</Button>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
      {canEdit(level) && (
        <Card className="h-fit">
          <CardHeader className="pb-3"><CardTitle className="text-base">Add to the timeline</CardTitle></CardHeader>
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
              <p className="text-xs text-muted-foreground">This only records it here. Nothing is sent to the customer.</p>
            </form>
          </CardContent>
        </Card>
      )}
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
    <Card>
      <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><Link2 className="size-4" /> Customer link</CardTitle></CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">One private link where the customer sees their proposals and signed documents.</p>
        <p data-testid="text-link-status">{data?.active ? `Active since ${day(data.createdAt)}.` : 'No active link.'}</p>
        {url && (
          <div className="space-y-1.5">
            <div className="flex gap-2">
              <Input readOnly value={url} onFocus={(e) => e.target.select()} data-testid="input-customer-link" />
              <Button variant="outline" size="icon" aria-label="Copy" onClick={() => navigator.clipboard.writeText(url).then(() => toast({ title: 'Copied' }))}><Copy /></Button>
            </div>
            <p className="text-xs text-muted-foreground">Copy it now. It is shown only once. Nothing is sent to the customer.</p>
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
          <>This is a duplicate D-Tools record, folded into <Link href={`/customers/${c.mergedIntoId}`} className="font-medium underline">{kept?.customer.displayName ?? 'the kept customer'}</Link>. It is hidden from lists and search.</>
        ) : (
          <>Removed from ProTech OS on {day(c.removedAt)}. It is hidden from lists and search; D-Tools still has it.</>
        )}
      </span>
      {canManage(level) && <Button variant="outline" size="sm" onClick={restore} data-testid="button-restore-customer">Restore</Button>}
    </div>
  );
}

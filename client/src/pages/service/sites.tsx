// Client sites and their equipment register (SVC-020..026): installed lines copied from the job at closeout
// (serials, MACs, IPs), manual additions, warranty dates, OvrC link, UniFi device health (read only), the jobs'
// logins and rack printouts, and the site's tickets.
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, KeyRound, Plus, Server, Wifi } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { patch, post } from '@/lib/api';
import { planTier, TICKET_STATUS_LABELS, type TicketStatus } from '@shared/service';
import { NotFoundPage } from '../main';
import { Chip, longDay, useAct } from '../money/common';
import { CustomerPicker, ServiceTabs, type ServicePermissions } from './common';

interface SiteRow { id: string; name: string; address: string | null; customerId: string; customerName: string; equipment: number; openTickets: number; planTier: string | null; ovrcUrl: string | null }

export function SitesPage() {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const { data, isLoading } = useQuery<{ sites: SiteRow[]; permissions: ServicePermissions }>({ queryKey: [`/api/service/sites${q ? `?q=${encodeURIComponent(q)}` : ''}`] });
  return (
    <div className="mx-auto max-w-6xl">
      <ServiceTabs />
      <PageHeader title="Sites and equipment" description="Each client site’s installed equipment, from the job’s installed lines at closeout."
        actions={data?.permissions.runs && <Button onClick={() => setAdding(true)} data-testid="button-new-site"><Plus /> New site</Button>} />
      <Input className="mb-3 h-9 max-w-xs" placeholder="Search client or address" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-site-search" />
      {isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.sites.length === 0 ? (
        <Card><CardContent className="py-10 text-center text-sm text-muted-foreground" data-testid="text-no-sites">No sites yet. They are added at a job’s closeout (Closeout → Add to the service register).</CardContent></Card>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {data.sites.map((s) => (
            <Link key={s.id} href={`/service/sites/${s.id}`} data-testid={`card-site-${s.id}`}>
              <Card className="hover-elevate h-full"><CardContent className="space-y-1 py-4 text-sm">
                <div className="font-medium">{s.customerName}</div>
                <div className="text-xs text-muted-foreground">{s.name}{s.address ? ` · ${s.address}` : ''}</div>
                <div className="flex flex-wrap gap-1 pt-1">
                  <Chip>{s.equipment} item{s.equipment === 1 ? '' : 's'}</Chip>
                  {s.openTickets > 0 && <Chip tone="warn">{s.openTickets} open ticket{s.openTickets === 1 ? '' : 's'}</Chip>}
                  {s.planTier ? <Chip tone="good">{planTier(s.planTier)?.name ?? s.planTier}</Chip> : <Chip>No plan</Chip>}
                </div>
              </CardContent></Card>
            </Link>
          ))}
        </div>
      )}
      {adding && <NewSiteDialog onClose={() => setAdding(false)} />}
    </div>
  );
}

function NewSiteDialog({ onClose }: { onClose: () => void }) {
  const act = useAct();
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [form, setForm] = useState({ name: '', address: '', ovrcUrl: '' });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>New site</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5"><Label>Client</Label><CustomerPicker value={customer} onChange={(c) => { setCustomer(c); if (c && !form.name) setForm({ ...form, name: c.name }); }} testId="input-site-customer" /></div>
          <div className="grid gap-1.5"><Label htmlFor="s-name">Site name</Label><Input id="s-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="s-addr">Address</Label><Input id="s-addr" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></div>
          <div className="grid gap-1.5"><Label htmlFor="s-ovrc">OvrC link</Label><Input id="s-ovrc" placeholder="https://www.ovrc.com/…" value={form.ovrcUrl} onChange={(e) => setForm({ ...form, ovrcUrl: e.target.value })} /></div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!customer || !form.name.trim()} onClick={async () => {
            if (await act(() => post('/api/service/sites', { customerId: customer!.id, name: form.name.trim(), address: form.address || null, ovrcUrl: form.ovrcUrl || null }), 'Site added')) onClose();
          }} data-testid="button-save-site">Add site</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface Equipment { id: string; name: string; brand: string | null; model: string | null; location: string | null; quantity: number; serial: string | null; mac: string | null; ip: string | null; installedOn: string | null; warrantyUntil: string | null; jobId: string | null }
type Unifi = { state: 'needs_keys' | 'no_host' | 'error'; label: string } | { state: 'ok'; label: string; devices: Array<{ name: string; model: string | null; mac: string | null; ip: string | null; online: boolean }>; online: number; offline: number };
interface SiteView {
  site: { id: string; name: string; address: string | null; ovrcUrl: string | null; unifiHostId: string | null; notes: string | null; customerId: string };
  customerName: string; equipment: Equipment[]; jobs: Array<{ id: string; name: string; logins: number; racks: number }>;
  tickets: Array<{ id: string; number: number; title: string; status: TicketStatus; createdAt: string }>; unifi: Unifi;
  plan: { tier: string; billingPeriod: string; renewalDate: string } | null; permissions: ServicePermissions;
}

export function SiteDetailPage({ id }: { id: string }) {
  const act = useAct();
  const { data, isLoading, error } = useQuery<SiteView>({ queryKey: [`/api/service/sites/${id}`] });
  const [adding, setAdding] = useState(false);
  if (error) return <NotFoundPage />;
  if (isLoading || !data) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const { site, permissions: perm } = data;
  const saveSite = (body: Record<string, unknown>) => act(() => patch(`/api/service/sites/${site.id}`, body), 'Saved');
  return (
    <div className="mx-auto max-w-6xl">
      <ServiceTabs />
      <PageHeader title={data.customerName} description={[site.name, site.address].filter(Boolean).join(' · ')}
        actions={<div className="flex flex-wrap gap-2">
          {site.ovrcUrl && <Button variant="outline" asChild><a href={site.ovrcUrl} target="_blank" rel="noreferrer" data-testid="link-ovrc">Open in OvrC <ExternalLink /></a></Button>}
          {perm.works && <Button onClick={() => setAdding(true)} data-testid="button-add-equipment"><Plus /> Add equipment</Button>}
        </div>} />
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Equipment</CardTitle></CardHeader>
            <CardContent className="p-0">
              {data.equipment.length === 0 ? <p className="px-6 pb-4 text-sm text-muted-foreground">Nothing in the register yet.</p> : (
                <div className="overflow-x-auto">
                  <Table data-testid="table-site-equipment">
                    <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Serial / MAC / IP</TableHead><TableHead>Warranty until</TableHead>{perm.works && <TableHead />}</TableRow></TableHeader>
                    <TableBody>
                      {data.equipment.map((e) => (
                        <TableRow key={e.id} data-testid={`row-equipment-${e.id}`}>
                          <TableCell><div className="font-medium">{e.quantity > 1 ? `${e.quantity} × ` : ''}{e.name}</div><div className="text-xs text-muted-foreground">{[e.brand, e.model, e.location].filter(Boolean).join(' · ')}</div></TableCell>
                          <TableCell className="font-mono text-xs">{[e.serial, e.mac, e.ip].filter(Boolean).join(' · ') || '—'}</TableCell>
                          <TableCell>
                            {perm.works ? <Input type="date" className="h-8 w-36" defaultValue={e.warrantyUntil ?? ''} aria-label={`Warranty for ${e.name}`} onBlur={(ev) => ev.target.value !== (e.warrantyUntil ?? '') && act(() => patch(`/api/service/sites/${site.id}/equipment/${e.id}`, { warrantyUntil: ev.target.value || null }), 'Saved')} />
                              : longDay(e.warrantyUntil)}
                          </TableCell>
                          {perm.works && <TableCell><Button size="sm" variant="ghost" onClick={() => act(() => patch(`/api/service/sites/${site.id}/equipment/${e.id}`, { removed: true }), 'Removed from the register')}>Remove</Button></TableCell>}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="flex items-center gap-2 text-base"><Wifi className="size-4" /> UniFi device health</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm" data-testid="card-unifi">
              <div className="text-muted-foreground" data-testid="text-unifi-state">{data.unifi.label}</div>
              {data.unifi.state === 'ok' && data.unifi.devices.map((d) => (
                <div key={`${d.name}-${d.mac}`} className="flex items-center justify-between gap-2"><span>{d.name}<span className="text-xs text-muted-foreground"> {[d.model, d.ip].filter(Boolean).join(' · ')}</span></span><Chip tone={d.online ? 'good' : 'bad'}>{d.online ? 'Online' : 'Offline'}</Chip></div>
              ))}
              {perm.runs && (
                <div className="flex flex-wrap items-end gap-2 pt-1">
                  <div className="grid gap-1"><Label className="text-xs" htmlFor="unifi-host">UniFi host id</Label><Input id="unifi-host" className="h-8 w-56" defaultValue={site.unifiHostId ?? ''} onBlur={(e) => e.target.value !== (site.unifiHostId ?? '') && saveSite({ unifiHostId: e.target.value || null })} /></div>
                  <div className="grid gap-1"><Label className="text-xs" htmlFor="ovrc-url">OvrC link</Label><Input id="ovrc-url" className="h-8 w-64" placeholder="https://" defaultValue={site.ovrcUrl ?? ''} onBlur={(e) => e.target.value !== (site.ovrcUrl ?? '') && saveSite({ ovrcUrl: e.target.value })} data-testid="input-site-ovrc" /></div>
                </div>
              )}
            </CardContent>
          </Card>
        </div>
        <div className="space-y-4">
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Plan</CardTitle></CardHeader>
            <CardContent className="text-sm" data-testid="text-site-plan">{data.plan ? <><Chip tone="good">{planTier(data.plan.tier)?.name}</Chip> <span className="text-muted-foreground">renews {longDay(data.plan.renewalDate)}</span></> : <span className="text-muted-foreground">No service plan.</span>}</CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Jobs, logins and racks</CardTitle></CardHeader>
            <CardContent className="space-y-2 text-sm">
              {data.jobs.length === 0 && <p className="text-muted-foreground">No jobs.</p>}
              {data.jobs.map((j) => (
                <div key={j.id}>
                  <Link href={`/projects/${j.id}`} className="font-medium hover:underline touch:inline-flex touch:items-center">{j.name}</Link>
                  <div className="flex gap-3 text-xs">
                    <a href={`/projects/${j.id}?tab=logins`} className="flex items-center gap-1 text-primary hover:underline"><KeyRound className="size-3" /> {j.logins} login{j.logins === 1 ? '' : 's'}</a>
                    <Link href={`/rack-builder/jobs/${j.id}`} className="flex items-center gap-1 text-primary hover:underline"><Server className="size-3" /> {j.racks} rack{j.racks === 1 ? '' : 's'}</Link>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base">Tickets</CardTitle></CardHeader>
            <CardContent className="space-y-1 text-sm">
              {data.tickets.length === 0 && <p className="text-muted-foreground">None.</p>}
              {data.tickets.map((t) => <Link key={t.id} href={`/service/tickets/${t.id}`} className="flex justify-between gap-2 hover:underline"><span className="truncate">{t.title}</span><span className="shrink-0 text-xs text-muted-foreground">{TICKET_STATUS_LABELS[t.status]}</span></Link>)}
            </CardContent>
          </Card>
        </div>
      </div>
      {adding && <AddEquipmentDialog siteId={site.id} onClose={() => setAdding(false)} />}
    </div>
  );
}

function AddEquipmentDialog({ siteId, onClose }: { siteId: string; onClose: () => void }) {
  const act = useAct();
  const [f, setF] = useState({ name: '', brand: '', model: '', location: '', serial: '', mac: '', ip: '', warrantyUntil: '' });
  const field = (k: keyof typeof f, label: string, extra: Record<string, unknown> = {}) => (
    <div className="grid gap-1.5"><Label htmlFor={`eq-${k}`}>{label}</Label><Input id={`eq-${k}`} value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...extra} /></div>
  );
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader><DialogTitle>Add equipment</DialogTitle></DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {field('name', 'Item', { 'data-testid': 'input-equipment-name' })}{field('location', 'Where')}{field('brand', 'Brand')}{field('model', 'Model')}
          {field('serial', 'Serial', { 'data-testid': 'input-equipment-serial' })}{field('mac', 'MAC')}{field('ip', 'IP')}{field('warrantyUntil', 'Warranty until', { type: 'date' })}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!f.name.trim()} data-testid="button-save-equipment" onClick={async () => {
            const body = Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v.trim() || null]));
            if (await act(() => post(`/api/service/sites/${siteId}/equipment`, body), 'Added')) onClose();
          }}>Add</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

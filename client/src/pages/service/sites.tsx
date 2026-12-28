import { formatPhone } from '@shared/phone';
import { SearchAddButton } from '@/components/ds/search-dock';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { EmptyState } from '@/components/ds/empty-state';
import { LayoutRow } from '@/components/ui/layout-stack';
import { ChoiceField } from '@/components/ui/choice-field';
import { PageTools } from '@/shell/PageTools';
import { PageSearch } from '../money/common';
import { justCallHref } from '@/lib/justcall';
// Client sites and their equipment register (SVC-020..026): installed lines copied from the job at closeout
// (serials, MACs, IPs), manual additions, warranty dates, OvrC link, UniFi device health (read only), the jobs'
// logins and rack printouts, and the site's tickets.
import { LoadError } from '@/components/load-error';
import { useState } from 'react';
import { Link } from 'wouter';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, ExternalLink, KeyRound, Plus, Server, Wifi } from 'lucide-react';
import { PageHeader } from '@/components/page-chrome';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import { Label } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { ApiError, patch, post } from '@/lib/api';
import { guideTopicKeys,guideTopics } from '@shared/service-guide';
import { planTier, TICKET_STATUS_LABELS, type TicketStatus } from '@shared/service';
import { NotFoundPage } from '../main';
import { Chip, longDay, todayYmd, useAct } from '../money/common';
import { CustomerPicker, serviceForm, ServiceTabs, type ServicePermissions } from './common';
import { Pad, rowLink, rows, Section } from '../clean-kit';

interface SiteRow { id: string; name: string; address: string | null; customerId: string; customerName: string; equipment: number; openTickets: number; planTier: string | null; ovrcUrl: string | null }

export function SitesPage() {
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);
  const { data, isLoading, error, refetch } = useQuery<{ sites: SiteRow[]; permissions: ServicePermissions }>({ queryKey: [`/api/service/sites${q ? `?q=${encodeURIComponent(q)}` : ''}`] });
  return (
    <div className="w-full min-w-0">
      <ServiceTabs />
      <PageHeader title="Sites and equipment" description="Each client site’s installed equipment, from the job’s installed lines at closeout." className="mb-4" />
      <PageTools
        search={<PageSearch aria-label="Search client or address" placeholder="Search sites" value={q} onChange={(e) => setQ(e.target.value)} data-testid="input-site-search" />}
        action={data?.permissions.runs && <SearchAddButton label="New site" onClick={() => setAdding(true)} data-testid="button-new-site" />}
      />
      {error ? <LoadError label="service sites" error={error} retry={() => void refetch()} /> : isLoading || !data ? <p className="text-sm text-muted-foreground">Loading…</p> : data.sites.length === 0 ? (
        <Section>
          <EmptyState density="compact" testId="text-no-sites" title={q ? 'No matching sites.' : 'No sites yet'}
            description={q ? undefined : 'Add sites at job closeout using Add to the service register.'}
            onClearFilter={q ? () => setQ('') : undefined} />
        </Section>
      ) : (
        <Section bodyClassName={rows}>
          {data.sites.map((s) => (
            <Link key={s.id} href={`/service/sites/${s.id}`} className={`${rowLink} py-2.5`} data-testid={`card-site-${s.id}`}>
              <span className="min-w-0 space-y-0.5">
                <span className="block font-medium">{s.customerName}</span>
                <span className="block text-xs text-muted-foreground">{s.name}{s.address ? ` · ${s.address}` : ''}</span>
                <span className="flex flex-wrap gap-1 pt-0.5">
                  <Chip>{s.equipment} item{s.equipment === 1 ? '' : 's'}</Chip>
                  {s.openTickets > 0 && <Chip tone="warn">{s.openTickets} open ticket{s.openTickets === 1 ? '' : 's'}</Chip>}
                  {s.planTier ? <Chip tone="good">{planTier(s.planTier)?.name ?? s.planTier}</Chip> : <Chip>No plan</Chip>}
                </span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-ink-muted opacity-70" />
            </Link>
          ))}
        </Section>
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
      <DialogContent className={`max-w-lg ${serviceForm}`}>
        <DialogHeader><DialogTitle>New site</DialogTitle></DialogHeader>
        <div className="grid gap-3">
          <FieldStack><Label htmlFor="input-site-customer">Client (required)</Label><CustomerPicker value={customer} onChange={(c) => { setCustomer(c); if (c && !form.name) setForm({ ...form, name: c.name }); }} testId="input-site-customer" /></FieldStack>
          <FieldStack><Label htmlFor="s-name">Site name (required)</Label><Input id="s-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></FieldStack>
          <FieldStack><Label htmlFor="s-addr">Address</Label><Input id="s-addr" value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></FieldStack>
          <details>
            <DisclosureSummary className="text-brand">Additional details</DisclosureSummary>
            <FieldStack><Label htmlFor="s-ovrc">OvrC link</Label><Input id="s-ovrc" placeholder="https://www.ovrc.com/…" value={form.ovrcUrl} onChange={(e) => setForm({ ...form, ovrcUrl: e.target.value })} /></FieldStack>
          </details>
          {(!customer || !form.name.trim()) && <p role="status" className="text-sm text-muted-foreground">Select a client and enter a site name to add this site.</p>}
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

interface Equipment { updatedAt:string; sourceUnit:number; replacesId:string|null; manualUrl:string|null; configurationRef:string|null; guideTopic:string|null; id: string; name: string; brand: string | null; model: string | null; location: string | null; quantity: number; serial: string | null; mac: string | null; ip: string | null; installedOn: string | null; warrantyUntil: string | null; jobId: string | null }
type Unifi = { state: 'needs_keys' | 'no_host' | 'error'; label: string } | { state: 'ok'; label: string; devices: Array<{ name: string; model: string | null; mac: string | null; ip: string | null; online: boolean }>; online: number; offline: number };
interface SiteView {
  handovers?:Array<{jobId:string;name:string;handoverOn:string|null;trainedOn:string|null;supportOwner:string|null;supportOn:string|null;demonstratedOn:string|null;lastReceiptOn:string|null;decision:string|null}>;
  contact:{phone:string;requestUrl:string|null;validThrough:string}|null;
  site: { id: string; name: string; address: string | null; ovrcUrl: string | null; unifiHostId: string | null; notes: string | null; customerId: string };
  customerName: string; equipment: Equipment[]; jobs: Array<{ id: string; name: string; logins: number; racks: number }>;
  tickets: Array<{ id: string; number: number; title: string; status: TicketStatus; createdAt: string }>; unifi: Unifi;
  plan: { tier: string; billingPeriod: string; renewalDate: string } | null; permissions: ServicePermissions;
}

export function SiteDetailPage({ id }: { id: string }) {
  const act = useAct();
  const { data, isLoading, error, refetch } = useQuery<SiteView>({ queryKey: [`/api/service/sites/${id}`] });
  const [adding, setAdding] = useState(false);
  const [editing,setEditing]=useState<Equipment|null>(null);
  if (error instanceof ApiError && error.status === 404) return <NotFoundPage />;
  if (error) return <LoadError label="this site" error={error} retry={() => void refetch()} />;
  if (isLoading || !data) return <div className="mx-auto max-w-6xl text-sm text-muted-foreground">Loading…</div>;
  const { site, permissions: perm } = data;
  // Older register responses predate the handover section. Keep equipment
  // and warranty edits available while those clients refresh.
  const handovers = data.handovers ?? [];
  const saveSite = (body: Record<string, unknown>) => act(() => patch(`/api/service/sites/${site.id}`, body), 'Saved');
  return (
    <div className="mx-auto max-w-6xl">
      <ServiceTabs />
      <PageHeader title={data.customerName} description={[site.name, site.address].filter(Boolean).join(' · ')}
        actions={<LayoutRow>
          {site.ovrcUrl && <Button size="sm" variant="outline" asChild><a href={site.ovrcUrl} target="_blank" rel="noreferrer" data-testid="link-ovrc">Open in OvrC <ExternalLink /></a></Button>}
          {perm.works && <Button size="sm" onClick={() => setAdding(true)} data-testid="button-add-equipment"><Plus /> Add equipment</Button>}
        </LayoutRow>} />
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
        <div className="space-y-5 lg:col-span-2">
          <Section title="Equipment">
              {data.equipment.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">Nothing in the register yet.</p> : (
                <div className="overflow-x-auto">
                  <Table data-testid="table-site-equipment" className="max-sm:block max-sm:[&_tbody]:block max-sm:[&_thead]:sr-only">
                    <TableHeader><TableRow><TableHead>Item</TableHead><TableHead>Serial / MAC / IP</TableHead><TableHead>Warranty until</TableHead>{perm.works && <TableHead />}</TableRow></TableHeader>
                    <TableBody>
                      {data.equipment.map((e) => (
                        <TableRow className="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] sm:[&_td]:whitespace-normal sm:[&_td]:[overflow-wrap:anywhere] max-sm:items-center max-sm:gap-y-2 max-sm:p-3 max-sm:[&_td]:p-0 max-sm:[&_td]:whitespace-normal max-sm:[&_td]:[overflow-wrap:anywhere]" key={e.id} data-testid={`row-equipment-${e.id}`}>
                          <TableCell className="max-sm:col-span-2"><div className="font-medium">{e.quantity > 1 ? `${e.quantity} × ` : ''}{e.name}</div><div className="text-xs text-muted-foreground">{[e.brand, e.model, e.location].filter(Boolean).join(' · ')}</div>
                          {e.replacesId&&<Chip>Replacement</Chip>}
                          {e.configurationRef&&<p className="text-xs text-ink-muted">Configuration · {e.configurationRef}</p>}
                          {e.installedOn&&<p className="text-xs text-ink-muted">Installed {longDay(e.installedOn)}</p>}</TableCell>
                          <TableCell className="max-sm:col-span-2">
                            <span className="hidden font-mono text-xs sm:inline [overflow-wrap:anywhere]">{[e.serial, e.mac, e.ip].filter(Boolean).join(' · ') || '—'}</span>
                            {(e.serial || e.mac || e.ip) && <details className="text-sm sm:hidden">
                              <DisclosureSummary className="text-brand">Device identifiers</DisclosureSummary>
                              {([['Serial', e.serial], ['MAC', e.mac], ['IP', e.ip]] as const).map(([label, value]) =>
                                value && <div key={label}>{label} <span className="font-mono text-xs">{value}</span></div>)}
                            </details>}
                          </TableCell>
                          <TableCell>
                            <span className="mb-1 block text-xs text-muted-foreground sm:hidden">Warranty until</span>
                            {perm.works ? (
                              <Input
                                key={e.updatedAt ?? e.warrantyUntil ?? e.id}
                                type="date"
                                className="h-11 w-40 min-w-0 max-w-full sm:h-9 sm:w-36"
                                defaultValue={e.warrantyUntil ?? ''}
                                min={e.installedOn ?? undefined}
                                aria-label={`Warranty for ${e.name}${e.location ? ' in ' + e.location : ''}`}
                                onBlur={async (event) => {
                                  const field = event.currentTarget;
                                  // A partially entered date can look empty to the browser.
                                  // Only a valid, deliberate clear may remove an existing date.
                                  if (!field.reportValidity()) {
                                    field.value = e.warrantyUntil ?? '';
                                    return;
                                  }
                                  const warrantyUntil = field.value || null;
                                  if (warrantyUntil === (e.warrantyUntil ?? null)) return;
                                  const saved = await act(
                                    () => patch(`/api/service/sites/${site.id}/equipment/${e.id}`, {
                                      warrantyUntil, expectedUpdatedAt: e.updatedAt,
                                    }),
                                    'Warranty saved',
                                  );
                                  if (!saved) {
                                    field.value = e.warrantyUntil ?? '';
                                    await refetch();
                                  }
                                }}
                              />
                            ) : longDay(e.warrantyUntil)}
                          </TableCell>
                          {perm.works && <TableCell><Button size="sm" className="max-sm:min-h-11!" variant="outline" onClick={()=>setEditing(e)} aria-label={`Edit ${e.name}${e.serial?' ending '+e.serial.slice(-4):''}`}>Edit unit</Button></TableCell>}
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
          </Section>
          <Section title={<span className="flex items-center gap-1.5"><Wifi className="size-3.5" /> UniFi device health</span>}>
            <Pad className="space-y-2" testId="card-unifi">
              <div className="text-muted-foreground" data-testid="text-unifi-state">{data.unifi.label}</div>
              {data.unifi.state === 'ok' && data.unifi.devices.map((d) => (
                <LayoutRow wrap={false} key={`${d.name}-${d.mac}`} className="justify-between"><span className="min-w-0 [overflow-wrap:anywhere]">{d.name}<span className="text-xs text-muted-foreground"> {[d.model, d.ip].filter(Boolean).join(' · ')}</span></span><Chip tone={d.online ? 'good' : 'bad'}>{d.online ? 'Online' : 'Offline'}</Chip></LayoutRow>
              ))}
              {perm.runs && (
                <div className="grid grid-cols-1 items-end gap-2 pt-1 sm:grid-cols-2">
                  <FieldStack><Label className="text-xs text-ink-muted" htmlFor="unifi-host">UniFi host id</Label><Input id="unifi-host" density="compact" defaultValue={site.unifiHostId ?? ''} onBlur={(e) => e.target.value !== (site.unifiHostId ?? '') && saveSite({ unifiHostId: e.target.value || null })} /></FieldStack>
                  <FieldStack><Label className="text-xs text-ink-muted" htmlFor="ovrc-url">OvrC link</Label><Input id="ovrc-url" density="compact" placeholder="https://" defaultValue={site.ovrcUrl ?? ''} onBlur={(e) => e.target.value !== (site.ovrcUrl ?? '') && saveSite({ ovrcUrl: e.target.value })} data-testid="input-site-ovrc" /></FieldStack>
                </div>
              )}
            </Pad>
          </Section>
        </div>
        <div className="space-y-5">
          <Section title="Service handoff">
            <Pad className="space-y-3 [overflow-wrap:anywhere]">
              <p>{data.contact?<><span className="font-medium">ProVision · 24/7</span><br/>
                <a className="inline-flex min-h-11 items-center text-brand" href={justCallHref(data.contact.phone)}>{formatPhone(data.contact.phone)}</a></>
                :<Chip tone="warn">ProVision number unverified</Chip>}</p>
              {!handovers.length && <p className="text-ink-muted">{data.handovers ? 'No project registered here yet.' : 'Handoff details unavailable.'}</p>}
              {handovers.map(job=><div className="space-y-1 border-t border-line pt-2" key={job.jobId}>
                <Link href={`/projects/${job.jobId}?tab=closeout`} className="inline-flex min-h-11 items-center font-medium text-brand">{job.name}</Link>
                <p>{job.supportOwner?`${job.supportOwner} · accepted ${longDay(job.supportOn)}`:'Support owner pending'}</p>
                <p className="text-ink-muted">Training · {longDay(job.trainedOn)}<br/>Handover · {longDay(job.handoverOn)}<br/>Client demonstration · {longDay(job.demonstratedOn)}<br/>Last guide receipt · {longDay(job.lastReceiptOn)}</p>
                {job.decision==='declined'&&<Chip>Plan declined</Chip>}
              </div>)}
            </Pad>
          </Section>
          <Section title="Plan">
            <Pad><Link className="text-brand" href={`/service/contracts?siteId=${id}`}>Property contracts</Link></Pad><Pad testId="text-site-plan">{data.plan ? <><Chip tone="good">{planTier(data.plan.tier)?.name}</Chip> <span className="text-muted-foreground">renews {longDay(data.plan.renewalDate)}</span></> : <span className="text-muted-foreground">No legacy plan.</span>}</Pad>
          </Section>
          <Section title="Jobs, logins and racks">
            <Pad className="space-y-2">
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
            </Pad>
          </Section>
          <Section title="Tickets" bodyClassName={rows}>
            {data.tickets.length === 0 && <p className="px-4 py-2.5 text-sm text-muted-foreground">None.</p>}
            {data.tickets.map((t) => <Link key={t.id} href={`/service/tickets/${t.id}`} className={rowLink}><span className="min-w-0">{t.title}</span><span className="shrink-0 text-xs text-muted-foreground">{TICKET_STATUS_LABELS[t.status]}</span></Link>)}
          </Section>
        </div>
      </div>
      {(adding||editing) && <EquipmentDialog siteId={site.id} item={editing} jobs={handovers} onClose={()=>{setAdding(false);setEditing(null);}}/>}
    </div>
  );
}

function EquipmentDialog({siteId,item,jobs,onClose}:{siteId:string;item:Equipment|null;jobs:NonNullable<SiteView['handovers']>;onClose:()=>void}){
  const act=useAct();
  const [removing,setRemoving]=useState(false);
  const [busy,setBusy]=useState(false);
  const [f,setF]=useState({
    name:item?.name??'',brand:item?.brand??'',model:item?.model??'',location:item?.location??'',
    serial:item?.serial??'',mac:item?.mac??'',ip:item?.ip??'',warrantyUntil:item?.warrantyUntil??'',
    installedOn:item?.installedOn??'',manualUrl:item?.manualUrl??'',configurationRef:item?.configurationRef??'',
    guideTopic:item?.guideTopic??'',jobId:item?.jobId??'',
  });
  const field=(key:keyof typeof f,label:string,extra:Record<string,unknown>={})=><FieldStack>
    <Label htmlFor={`eq-${key}`}>{label}</Label>
    <Input id={`eq-${key}`} value={f[key]} onChange={e=>setF({...f,[key]:e.target.value})} {...extra}/>
  </FieldStack>;
  const base=`/api/service/sites/${siteId}/equipment`;
  const save=async()=>{
    setBusy(true);
    const {jobId,...rest}=f;
    const body=Object.fromEntries(Object.entries(rest).map(([key,value])=>[key,value.trim()||null]));
    const result=await act(()=>item?patch(`${base}/${item.id}`,{...(removing?{removed:true}:body),expectedUpdatedAt:item.updatedAt})
      :post(base,{...body,...(jobId?{jobId}:{})}),removing?'Equipment removed':item?'Equipment saved':'Equipment added');
    setBusy(false);
    if(result)onClose();
  };
  return <Dialog open onOpenChange={open=>!open&&!busy&&onClose()}>
    <DialogContent className={`max-w-lg grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden ${serviceForm}`}>
      <DialogHeader>
        <DialogTitle>{removing?'Remove this unit?':item?'Edit installed unit':'Add equipment'}</DialogTitle>
        <DialogDescription>{removing?'This hides the unit from the active register and guide. For a replacement, use its service ticket instead.':'Keep one record per physical unit. Leave passwords and sign-in links out.'}</DialogDescription>
      </DialogHeader>
      {removing?<p className="break-words">{[f.name,f.serial,f.location].filter(Boolean).join(' · ')}</p>:
      <div className="grid min-h-0 grid-cols-1 gap-3 overflow-y-auto overscroll-contain p-1 sm:grid-cols-2">
        {field('name','Item (required)',{'data-testid':'input-equipment-name'})}{field('location','Where')}
        {field('brand','Brand')}{field('model','Model')}
        {!item && !!jobs.length && <FieldStack className="sm:col-span-2"><Label htmlFor="eq-project">Installed for project</Label>
          <ChoiceField className="w-full" id="eq-project" value={f.jobId} onChange={e=>setF({...f,jobId:e.target.value})}>
            <option value="">Site only</option>{jobs.map(job=><option key={job.jobId} value={job.jobId}>{job.name}</option>)}
          </ChoiceField></FieldStack>}
        {field('installedOn','Installed on',{type:'date',max:todayYmd()})}{field('warrantyUntil','Warranty through',{type:'date'})}
        {field('serial','Serial',{'data-testid':'input-equipment-serial'})}{field('configurationRef','Private configuration reference')}
        <FieldStack className="sm:col-span-2"><Label htmlFor="eq-topic">Owner’s guide instructions</Label>
          <ChoiceField className="w-full" id="eq-topic" value={f.guideTopic} onChange={e=>setF({...f,guideTopic:e.target.value})}>
            <option value="">General instructions</option>{guideTopicKeys.filter(t=>t!=='general').map(t=><option key={t} value={t}>{guideTopics[t].title}</option>)}
          </ChoiceField>
        </FieldStack>
        <div className="sm:col-span-2">{field('manualUrl','Public manufacturer guide for this model',{type:'url'})}</div>
        <details className="sm:col-span-2">
          <DisclosureSummary density="row" className="text-brand">Network details · staff only</DisclosureSummary>
          <div className="grid gap-3 sm:grid-cols-2">{field('mac','MAC')}{field('ip','IP')}</div>
        </details>
        {item&&<Button variant="ghost" tone="destructive" className="justify-self-start" onClick={()=>setRemoving(true)}>Remove unit</Button>}
      </div>}
      <DialogFooter>
        <Button variant="ghost" disabled={busy} onClick={()=>removing?setRemoving(false):onClose()}>Cancel</Button>
        <Button disabled={busy||(!removing&&(!f.name.trim()||(!item&&!!f.jobId&&!f.installedOn)))} variant={removing?'destructive':'default'}
          data-testid="button-save-equipment" onClick={save}>{busy?'Saving…':removing?'Remove unit':item?'Save changes':'Add'}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

import { InventoryReview, SourceReview } from './source-review';
import { ParcelComparison } from './parcel-comparison';
import { ReleaseHandoff } from "./release-handoff";
import { useEffect, useState, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronLeft, CircleAlert, LockKeyhole, RefreshCw, Search } from 'lucide-react';
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { ApiError, get, post } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { ConnectionHealth } from '@server/integrations/health';
import type { FoundationCheck } from '@server/platform/foundation-health';
import type { getJobHealth } from '@server/platform/jobs';
import type { deliveryHealth } from '@server/platform/delivery-controls';
import { AdminNav } from './nav';

const base = '/api/admin/health';
type Health = {
  environment: 'Live' | 'Demo' | 'Local';
  checkedAt: string;
  outbound: boolean;
  connections: ConnectionHealth[] | null;
  jobs: Awaited<ReturnType<typeof getJobHealth>> | null;
  foundation: FoundationCheck[] | null;
  delivery: Awaited<ReturnType<typeof deliveryHealth>> | null;
};
const tabs = {connections:'Services', jobs:'Schedules', delivery:'Delivery', foundation:'Review'};
type Tab = keyof typeof tabs;
type Change = {group:'jobs'|'delivery', id:string, title:string, enabled:boolean};
const titles: Record<string,string> = {
  'protrack-email-checks':'Package Track · Scan inboxes', 'projects-package-sync':'Projects · Match packages',
  'core-cleanup':'Platform · Clean up expired data', 'crm-follow-ups':'Clients · Follow-ups', 'sign-worker':'Sign · Process documents and email',
  'client-portal-reminders':'Client portal · Reminders', 'projects-inventory-sync':'Inventory · Post project stock changes',
  'timeclock-minute':'Time Clock · Minute checks', 'timeclock-overtime-watch':'Time Clock · Overtime watch',
  'timeclock-paychecks':'Time Clock · Paychecks', 'timeclock-calendar-digest':'Time Clock · Calendar digest',
  'autosms-scheduler':'Auto SMS · Schedule texts', 'missioncontrol-outbox':'Inbox · Deliver held replies',
  'datamove-worker':'Migration · Import data', 'balances-snapav':'Balances · Snap AV', 'balances-snapone':'Balances · Snap One',
  'balances-origin':'Balances · Origin', 'balances-summary':'Balances · Summary','spine-auto-link':'Projects · Match related records',
  'lifecycle-comms':'Projects · Client messages','lifecycle-weekly':'Projects · Weekly review',
  'purchasing-daily':'Purchasing · Daily review','purchasing-payment-run':'Purchasing · Payment run',
  'inbox-reminders':'Inbox · Reminders','module-alerts':'Notifications · App alerts','money-daily':'Invoices · Daily billing',
  'money-qbo-sync':'Invoices · QuickBooks sync','timeclock-open-clocks':'Time Clock · Open shifts',
  'consultations-worker':'Proposals · Process consultations','companycam-move':'Photos · CompanyCam transfer',
  'automations-daily':'Automations · Daily rules','automations-frequent':'Automations · Recurring rules',
  'accounting-qbo-sync':'Accounting · QuickBooks sync','drive-trash':'Files · Empty trash',
  'parking-tickets-daily':'Parking Tickets · Daily checks','parking-tickets-frequent':'Parking Tickets · Recurring checks',
};
// Capability candidates are not a checklist of vendors to buy or reconnect.
// Existing errors stay visible even for a service that was originally optional.
const foundation = new Set(['database','storage','encryption','google','google_calendar','invites']);
function serviceLabel(c:ConnectionHealth) {
  if (c.status!=='missing'||foundation.has(c.id)) return states[c.status];
  if (c.id==='stripe') return 'Deferred';
  return 'Optional';
}
const states = {connected:'Activity recorded', configured:'Configured', missing:'Setup needed', paused:'Paused', error:'Check failed'};
const action = 'inline-flex min-h-10 items-center justify-center rounded-xl bg-brand-soft px-3 text-[13px] font-medium text-brand-ink disabled:opacity-50';
const stamp = (s: string | null) => s ? new Date(s).toLocaleString(undefined,{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : 'None recorded';

function Row({name, subtitle, tag, tone, children}: {
  name:string, subtitle:string, tag:string, tone?:'ok'|'warn'|'bad', children:ReactNode
}) {
  return <details className="group">
    <summary className="flex min-h-16 cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 hover:bg-accent [&::-webkit-details-marker]:hidden">
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium leading-5">{name}</span>
        <span className="mt-0.5 block text-xs leading-4 text-ink-muted">{subtitle}</span>
      </span>
      <span className={cn('shrink-0 rounded-full px-2 py-1 text-[11px] font-medium tabular-nums',
        tone === 'ok' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' :
        tone === 'bad' ? 'bg-destructive/10 text-destructive' :
        tone === 'warn' ? 'bg-amber-500/10 text-amber-800 dark:text-amber-300' : 'bg-muted text-ink-muted')}>{tag}</span>
      <ChevronDown className="size-4 shrink-0 text-ink-muted group-open:rotate-180" aria-hidden />
    </summary>
    <div className="space-y-2 px-3.5 pb-4 text-[13px] leading-5 text-ink-muted">{children}</div>
  </details>;
}
function PackageCheck({carrier}:{carrier:string}) {
  const check = useMutation({mutationFn:async()=>{
    if (carrier !== 'gmail') {
      return (await post<{detail:string}>(base+'/parcel-check/'+carrier,{})).detail;
    }
    const result = await post<{status:string;source:number;matched:number;missing:number;deliveryGaps:number;osOnly:number}>(base+'/package-parity',{});
    return result.status==='checked'
      ? `Last 14 days · ${result.matched} of ${result.source} old tracker references matched · ${result.missing} missing · ${result.deliveryGaps} delivery gaps · ${result.osOnly} OS only. Excludes Amazon order-only entries. Compare split boxes separately.`
      : 'Comparison unavailable. Check the old tracker connection.';
  }});
  return <>
    <button type="button" className={action} disabled={check.isPending} onClick={()=>check.mutate()}>
      {check.isPending?'Checking…':carrier==='gmail'?'Compare demo with ProTrack':'Verify recent parcel'}
    </button>
    {check.data && <p role="status" className="basis-full">{check.data}</p>}
    {check.isError && <p role="alert" className="basis-full">Check unavailable. Try again.</p>}
  </>;
}

const amazonMessages = {
  connected: 'Amazon Business authorization saved. Both shipment reports verified.',
  denied: 'Amazon Business authorization was declined. You can try again.',
  expired: 'The Amazon Business authorization request expired. Start a new connection.',
  failed: 'Amazon Business authorization failed. Check the app settings and try again.',
};
function AmazonReports({connection, onStart, onCheck}:{connection:ConnectionHealth; onStart:()=>void; onCheck:()=>void}) {
  const connect = useMutation({mutationFn:async()=>{
    const {url} = await post<{url:string}>(base+'/amazon/start',{});
    const consent = new URL(url);
    if (consent.origin !== 'https://www.amazon.com' || consent.pathname !== '/b2b/abws/oauth' ||
        consent.username || consent.password || consent.hash) throw new Error('Unexpected consent URL');
    window.location.assign(consent.href);
  }});
  const verify = useMutation({mutationFn:()=>post<{ok:boolean;detail:string}>(base+'/parcel-check/amazon-business',{}), onSuccess:onCheck});
  const busy = connect.isPending || verify.isPending;
  return <>
    <p className="basis-full">Amazon reports are read-only. Email tracking and GrokBot continue independently.</p>
    {connection.canAuthorize === true && <button type="button" className={action} disabled={busy}
      onClick={()=>{onStart(); verify.reset(); connect.mutate();}}>
      {connect.isPending?'Opening Amazon…':'Connect Amazon Business'}
    </button>}
    {connection.status!=='missing' && connection.status!=='paused' && <button type="button" className={action} disabled={busy}
      onClick={()=>{onStart(); connect.reset(); verify.mutate();}}>
      {verify.isPending?'Checking reports…':'Verify reports'}
    </button>}
    {connect.isError && <p className="basis-full text-destructive" role="alert">
      {connect.error instanceof ApiError ? connect.error.message : 'Could not open Amazon Business authorization. Try again.'}
    </p>}
    {verify.isError && <p className="basis-full text-destructive" role="alert">Could not verify report access. Try again.</p>}
    {verify.data && <p className={cn('basis-full',!verify.data.ok && 'text-destructive')} role={verify.data.ok?'status':'alert'}>
      {verify.data.detail}
    </p>}
  </>;
}

function Check({url,label}:{url:string,label:string}) {
  const check = useMutation({mutationFn:()=>get<{ok?:boolean,detail?:string,reason?:string}>(url)});
  return <>
    <button type="button" className={action} disabled={check.isPending} onClick={()=>check.mutate()}>{check.isPending?'Checking…':label}</button>
    {check.data && <p className="basis-full" role="status">{check.data.detail ?? check.data.reason}</p>}
    {check.isError && <p className="basis-full text-destructive" role="alert">Check unavailable. Refresh and try again.</p>}
  </>;
}

function useStorageReview() {
  return useMutation({mutationFn:()=>post<{total:number,missing:number,groups:{name:string,count:number}[]}>(base+'/storage/review')});
}
function StorageReview({scan}:{scan:ReturnType<typeof useStorageReview>}) {
  return <div className="space-y-2">
    <p>Compare database references across apps with the private store’s file list. No file contents are downloaded or changed.</p>
    <button className={action} disabled={scan.isPending} onClick={()=>scan.mutate()}>{scan.isPending?'Comparing files…':'Compare file list'}</button>
    {scan.isError && <p role="alert">Could not verify the full storage list. Try again later.</p>}
    {scan.data && <div role="status">
      <p className="font-medium text-foreground">{scan.data.total.toLocaleString()} references · {scan.data.missing.toLocaleString()} unmatched</p>
      {scan.data.groups.map(g=><p key={g.name}>{g.name} · {g.count}</p>)}
    </div>}
  </div>;
}

export function IntegrationHealthPage() {
  const [tab,setTab] = useState<Tab>('connections');
  const [amazon,setAmazon] = useState(() => {
    const value = new URLSearchParams(window.location.search).get('amazon');
    return value && Object.hasOwn(amazonMessages,value) ? value as keyof typeof amazonMessages : null;
  });
  const [search,setSearch] = useState(amazon?'Amazon Business':'');
  useEffect(()=>{
    const url = new URL(window.location.href);
    if (!url.searchParams.has('amazon')) return;
    url.searchParams.delete('amazon');
    window.history.replaceState(window.history.state,'',url);
  },[]);
  const [change,setChange] = useState<Change|null>(null);
  const [attention,setAttention] = useState(false);
  const query = useQuery<Health>({queryKey:[base], staleTime:0, gcTime:0, refetchInterval:60_000, retry:1});
  const save = useMutation({
    mutationFn:(next:Change)=>post(base+'/'+next.group+'/'+next.id,{enabled:next.enabled}),
    onSuccess:async()=>{await query.refetch();},
  });
  const data=query.data;
  const report = data?.connections?.find(c=>c.id==='amazon-business');
  const authorized = report?.status==='connected';
  const scan=useStorageReview();
  const fileAlert=!!scan.data?.missing || scan.isError;
  const results:ReactNode[]=[];
  const match=(...fields:string[])=>fields.join(' ').toLowerCase().includes(search.trim().toLowerCase());
  const control = (next:Change, reason:string|null) => <>
    {reason && <p className="flex basis-full items-start gap-1.5"><LockKeyhole className="mt-0.5 size-4 shrink-0" />{reason}</p>}
    {(!reason || !next.enabled) && <button className={action} disabled={save.isPending || query.isError} onClick={()=>setChange(next)}>
      {next.enabled?'Enable':'Pause'} {next.group==='jobs'?'schedule':'delivery'}
    </button>}
  </>;
  if (tab==='connections') for(const c of data?.connections ?? []) {
    const label=serviceLabel(c);
    const needsReview = c.status==='error' || (c.status==='missing' && foundation.has(c.id));
    if (!match(c.name,c.app,c.id,label) || (attention && !needsReview)) continue;
    results.push(<Row key={'c'+c.id} name={c.name} subtitle={c.app} tag={label}
      tone={c.issue?'bad':c.status==='connected'?'ok':needsReview?'warn':undefined}>
      <p>{c.detail}</p>
      {c.issue && <p className="text-destructive">{c.issue}</p>}
      <p>Last success · {stamp(c.lastSuccess)}</p>
      <div className="flex flex-wrap items-center gap-2">
        {c.href && <Link href={c.href} className="inline-flex min-h-10 items-center px-2 text-brand-ink">Open settings</Link>}
        {c.id==='amazon-business'
          ? <AmazonReports connection={c} onStart={()=>setAmazon(null)} onCheck={()=>void query.refetch()}/>
          : <Check key={data?.checkedAt} url={base+'/connections/'+c.id+'/check'} label="Check setup"/>}
        {(['ups','usps','fedex'].includes(c.id) && c.status!=='missing' || (c.id==='gmail' && data?.environment==='Demo')) && <PackageCheck carrier={c.id}/>}
      </div>
      {c.id==='gmail' && <ParcelComparison demo={data?.environment==='Demo'}/>}
    </Row>);
  }
  if (tab==='jobs') for(const j of data?.jobs ?? []) {
    const title=titles[j.name]??j.name;
    const pending=data?.foundation?.find(x=>x.job===j.name);
    if (!match(title,j.name) || (attention && !pending?.attention && !j.lastError)) continue;
    results.push(<Row key={'j'+j.name} name={title} tag={j.running?'Running':j.active?'Enabled':'Paused'} tone={j.lastError?'bad':j.active?'ok':pending?.attention?'warn':undefined}
      subtitle={j.lastError?'Last run failed':pending?.attention?(pending.value===null?'Queue unavailable':pending.value+' pending review'):j.active?'Next slot · '+stamp(j.nextRunAt):'Last completed · '+stamp(j.lastSuccessAt)}>
      {j.lastError && <p className="text-destructive">{j.lastError}</p>}
      <p>Last completed · {stamp(j.lastSuccessAt)}<br/>Next run · {j.active?stamp(j.nextRunAt):'Paused'}<br/>Runs · {j.runCount}</p>
      {pending && <p>{pending.name} · {pending.value??'Unavailable'}<br/>{pending.detail}</p>}
      <p className="break-words text-xs">{j.name} · {j.schedule} UTC</p>
      <div className="flex flex-wrap items-center gap-2">
        {control({group:'jobs',title,id:j.name,enabled:!j.enabled}, j.blockedReason)}
        <Check key={data?.checkedAt} url={base+'/jobs/'+j.name+'/preflight'} label="Check schedule"/>
      </div>
    </Row>);
  }
  if (tab==='delivery') for(const d of data?.delivery ?? []) {
    if (!match(d.name,d.detail,d.id)) continue;
    results.push(<Row key={'d'+d.id} name={d.name} subtitle={d.detail} tag={d.active?'Pilot':'Paused'} tone={d.active?'ok':undefined}>
      {control({group:'delivery',id:d.id,title:d.name,enabled:!d.enabled},d.blockedReason)}
    </Row>);
  }
  if (tab==='foundation' && data && !attention && match('Inventory comparison Replit stock levels reservations')) {
    results.push(<Row key="inventory-parity" name="Inventory comparison" subtitle="Stock and reservations · Read only" tag="Compare">
      <InventoryReview demo={data.environment==='Demo'} />
    </Row>);
  }
  if (tab==='foundation' && data?.environment==='Demo' && !attention && match('Replit source comparison copy history Projects Inventory Package Track Time Track')) {
    results.push(<Row key="source-review" name="Replit source comparison" subtitle="Demo copy history · Read only" tag="Compare">
      <SourceReview />
    </Row>);
  }
  if (tab==='foundation' && match('Private file comparison storage files launch') && (!attention||fileAlert)) {
    results.push(<Row key="file-comparison" name="Private file comparison"
      tag={scan.isPending?'Checking…':scan.isError?'Retry':scan.data?scan.data.missing.toLocaleString()+' unmatched':'Compare'}
      tone={fileAlert?'warn':scan.data?'ok':undefined} subtitle="Across all apps · On demand">
      <StorageReview scan={scan}/>
    </Row>);
  }
  if (tab==='foundation') for(const f of data?.foundation ?? []) {
    if (!match(f.name,f.detail) || (attention&&!f.attention)) continue;
    results.push(<Row key={'f'+f.id} name={f.name} subtitle={f.attention?'Review needed':f.job?'Queue':'Access & data'}
      tag={f.value?.toLocaleString()??'Unavailable'} tone={f.attention?'warn':undefined}>
      <p>{f.detail}</p>
      {f.href && <Link className={action} href={f.href}>Open {f.href.startsWith('/admin/')?'settings':'app'}</Link>}
    </Row>);
  }
  const info = {
    connections:'Checks use saved settings and activity. Optional services can stay off. No sync starts here.',
    jobs:data?.environment==='Demo'?'Demo only. Times show planned slots. Checking a schedule never runs the job.':'Times are local estimates. A completed run can still have held items. Checking a schedule never runs it.',
    delivery:(data?.outbound?'External sending permitted for approved pilots. ':'General sending is locked. ')+'Push, staff invitations and in-app updates are separate.',
    foundation:'Review access and pending work before enabling schedules. Counts include earlier records.',
  };
  return <>
    <AdminNav/>
    <div className="mx-auto max-w-3xl space-y-3 pb-6" data-testid="integration-health">
      <Link href="/settings/integrations" className="inline-flex min-h-9 items-center text-sm text-brand-ink"><ChevronLeft className="size-4"/>Integrations</Link>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h1 className="font-heading text-[23px] font-semibold leading-7 tracking-tight">Integration Health</h1>
          <p className="mt-1 text-xs text-ink-muted" role="status">{data ? data.environment+' · '+(query.isError?'Last known status ':'Checked ')+stamp(data.checkedAt) : query.isLoading?'Checking services…':'Status unavailable'}</p>
        </div>
        <button aria-label="Refresh health" className="grid size-11 place-items-center rounded-full bg-muted" disabled={query.isFetching} onClick={()=>query.refetch()}>
          <RefreshCw className={cn('size-4',query.isFetching&&'motion-safe:animate-spin')}/>
        </button>
      </div>
      {query.isError && <p role="alert" className="text-sm text-destructive">Refresh failed. Check your access and try again.</p>}
      {amazon && !query.isLoading && <p role={amazon==='connected' && authorized?'status':'alert'}
        className={cn('text-sm',amazon==='connected' && authorized?'text-brand-ink':'text-destructive')}>
        {amazon==='connected' && !authorized ? 'Could not confirm Amazon Business access. Check the report settings.' : amazonMessages[amazon]}
      </p>}
      {data && <>
        <div className="grid grid-cols-3 divide-x divide-line rounded-2xl border border-line bg-surface py-3 text-center text-xs text-ink-muted">
          {[['Services',data.connections?.length],['Schedules on',data.jobs?.filter(j=>j.active).length],['To review',data.foundation?data.foundation.filter(f=>f.attention).length+Number(fileAlert):undefined]].map(([name,value])=>
            <div key={name}><span className="mb-1 block text-xl font-semibold tabular-nums text-foreground">{value??'—'}</span>{name}</div>)}
        </div>
        <ReleaseHandoff/>
        <div className="flex gap-1 rounded-xl bg-muted p-1" role="group" aria-label="Health views">
          {(Object.keys(tabs) as Tab[]).map(t=><button key={t} className="min-h-10 min-w-0 flex-1 rounded-lg text-[12px] font-medium text-ink-muted aria-pressed:bg-surface aria-pressed:text-foreground aria-pressed:shadow-sm sm:text-sm" aria-pressed={tab===t}
            onClick={()=>{setTab(t);setSearch('');setAttention(false);save.reset();}} disabled={save.isPending}>{tabs[t]}</button>)}
        </div>
        <p className="text-[13px] leading-5 text-ink-muted">{info[tab]}</p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-line bg-surface px-3 focus-within:ring-2 focus-within:ring-primary/40">
            <Search className="size-4 shrink-0 text-ink-muted"/>
            <input type="search" aria-label="Search health" placeholder={'Search '+tabs[tab].toLowerCase()} className="min-w-0 flex-1 bg-transparent text-base outline-none! sm:text-sm" value={search} onChange={e=>setSearch(e.target.value)}/>
          </label>
          {tab!=='delivery' && <button className="inline-flex min-h-10 items-center gap-1 rounded-xl bg-muted px-3 text-xs font-medium aria-pressed:bg-brand-soft aria-pressed:text-brand-ink" aria-pressed={attention} onClick={()=>setAttention(!attention)}>
            <CircleAlert className="size-4"/>Needs review
          </button>}
        </div>
        {save.isError && <p role="alert" className="text-sm text-destructive">Could not change this control. Refresh to check its current status.</p>}
        {save.isSuccess && !query.isError && <p className="text-sm text-brand-ink" role="status">{save.variables.title} {save.variables.enabled?'enabled':'paused'}.</p>}
        <div className="divide-y divide-line rounded-2xl border border-line bg-surface">
          {data[tab]===null ? <p className="p-4 text-sm text-destructive" role="alert">Status unavailable. Refresh to try again.</p> :
            results.length ? results : <p className="p-4 text-sm text-ink-muted">No matches for these filters.</p>}
        </div>
      </>}
    </div>
    <AlertDialog open={!!change} onOpenChange={open=>{if(!open)setChange(null);}}>
      <AlertDialogContent>
        <AlertDialogHeader><AlertDialogTitle>{change?.enabled?'Enable':'Pause'} {change?.title}?</AlertDialogTitle>
          <AlertDialogDescription>{data?.environment} · {change?.enabled ? change.group==='jobs'?
            'This allows future runs to process existing records. Confirm you reviewed the backlog first.':
            'Future deliveries can reach approved pilot recipients, including previously queued messages.':
            'This stops future attempts. Work already in progress can finish.'}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction disabled={query.isError||save.isPending} onClick={()=>{if(change)save.mutate(change);}}>{change?.enabled?'Enable':'Pause'}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>;
}

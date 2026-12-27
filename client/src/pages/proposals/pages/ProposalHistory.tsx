import { EmptyState } from '@/components/ds/empty-state';
import { useIsPhone } from '@/components/ds/use-phone';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { DirectoryTools } from '../components/DirectoryTools';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { ChevronRight, History } from 'lucide-react';
import { ButtonLink, Button, ErrorState, Loading, PageHeader, Segmented } from '../components/ui';

type Entry = {kind:string; id:string; title:string; number:string; localId:string|null; href:string};
type Result = {
  state:'new'|'reading'|'review'|'published';
  groups?: {kind:string;total:number;ready:number}[];
  revision?:string;
  failed?:{note:string;n:number}[];
  summary?:{newClients:number;newOpportunities:number;newQuotes:string[];linkedQuotes:number;reviews:string[];empty:string[];differences:string[]};
};
const labels:Record<string,string>={quote:'Proposals',opportunity:'Opportunities',client:'Clients',project:'Projects',change:'Change orders',service:'Service contracts',attachments:'Attachments'};
const phoneLabels: Record<string, string> = {
  opportunity: 'Opps.', change: 'Changes', service: 'Contracts', attachments: 'Files',
};
const base='/api/proposals/os/history';
async function read<T>(path:string, body?:unknown):Promise<T> {
  const res=await fetch(base+path, body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{});
  if (!res.ok) throw new Error((await res.json().catch(()=>null))?.error || 'Could not load D-Tools history.');
  return res.json();
}
function useRecords() {
  return useQuery({queryKey:[base],queryFn:()=>read<Entry[]>(''),retry:false});
}
export function HistoryLink({quoteId}:{quoteId?:string}) {
  const {data}=useRecords();
  if (!data?.length) return null;
  if (!quoteId) return <ButtonLink><Link to="/history"><History size={16}/> D-Tools history</Link></ButtonLink>;
  const entry=data.find(r=>r.kind==='quote' && r.localId===quoteId);
  return entry?<Link to={'/history/quote/'+entry.id}> View original details and related records</Link>:null;
}

export function ProposalHistory() {
  const phone = useIsPhone();
  const records=useRecords();
  const [kind,setKind]=useState('quote');
  const [q,search]=useState('');
  const kinds = Object.entries(labels).flatMap(([id, label]) => {
    const count = records.data?.filter(r => r.kind === id).length;
    if (!count) return [];
    const compact = phone && phoneLabels[id];
    return [{ id, label: compact || label, count, ariaLabel: compact ? `${label} ${count}` : undefined }];
  });
  const selected = kinds.find(option => option.id === kind)?.id ?? kinds[0]?.id;
  const rows=(records.data??[]).filter(r=>r.kind===selected && (r.title+' '+r.number).toLowerCase().includes(q.trim().toLowerCase()));
  return <div className="stack-l">
    <PageHeader title="D-Tools history" sub="Original records, revisions and attachments" />
    {kinds.length > 0 && (
      <Segmented label="Record type" options={kinds} value={selected ?? kind} wrap
        onChange={id => { setKind(id); search(''); }} />
    )}
    {kinds.length > 0 && <DirectoryTools label="Search history" value={q} setValue={search} />}
    {records.isLoading?<Loading/>:records.error?<ErrorState title="History unavailable" error={records.error} onRetry={()=>void records.refetch()}/>:
      <section className="card">
        {rows.length === 0 ? (
          <EmptyState density="compact" icon={History} title={q.trim() ? 'No matching records' : 'No history yet'}
            onClearFilter={q.trim() ? () => search('') : undefined} />
        ) : rows.map(r=>
          <Link key={r.id} className="row-between" style={{padding:'14px 16px',borderBottom:'1px solid var(--line)',gap:12}} to={'/history/'+r.kind+'/'+r.id}>
            <span style={{overflowWrap:'anywhere'}}>{r.title}</span>
            <span className="row muted" style={{flexShrink:0}}>{r.number}<ChevronRight size={15}/></span>
          </Link>)}
      </section>}
  </div>;
}

export function ReconcileHistory() {
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [result,setResult]=useState<Result>();
  const initial=useQuery({queryKey:[base,'review'],queryFn:()=>read<Result>('/review'),retry:false});
  const data=result??initial.data;
  const plan=data?.summary;
  const done=data?.state==='published';
  async function run(action:string) {
    setBusy(true);setError('');
    try {
      let next=await read<Result>('/review',{action,revision:data?.revision});
      setResult(next);
      while (next.state==='reading') {
        next=await read<Result>('/review',{action:'continue'});
        setResult(next);
      }
    } catch(e) {setError(e instanceof Error?e.message:'Transfer interrupted.');}
    finally {setBusy(false);}
  }
  return <div className="stack-l">
    <PageHeader title="D-Tools reconciliation" sub={done?'History is available in Proposals.':'Review the source records before adding them to Proposals.'}/>
    {initial.error && <ErrorState title="Review unavailable" error={initial.error} onRetry={()=>void initial.refetch()}/>}
    {data && <section className="card"><div className="card-body stack">
      <h2>{done?'Transfer complete':data.state==='review'?'Ready for review':busy?'Checking records…':'One-time transfer'}</h2>
      {data.groups?.map(g=><div key={g.kind} className="row-between"><span>{labels[g.kind]}</span><strong>{g.ready} / {g.total}</strong></div>)}
      {data.failed?.map(f=><p key={f.note}>{f.n} files skipped · {f.note}</p>)}
      {plan && <>
        <p>{plan.linkedQuotes} linked proposals · {plan.newClients} new clients · {plan.newOpportunities} new opportunities</p>
        <p>New proposals · {plan.newQuotes.join(', ') || 'None'}</p>
        {!!plan.empty.length && <p>Originals without item lines · {plan.empty.join(', ')}</p>}
        {!!plan.differences.length && <details><DisclosureSummary density="inline">{plan.differences.length} item counts or calculations to compare</DisclosureSummary>{plan.differences.join(', ')}</details>}
        {!!plan.reviews.length && <details><DisclosureSummary density="inline">{plan.reviews.length} records kept separately for review</DisclosureSummary>{plan.reviews.join(' · ')}</details>}
      </>}
      {!done && <p>Existing work stays intact. No messages, orders, invoices or operational jobs will be created.</p>}
      {error && <p role="alert">{error}</p>}
      {done?<ButtonLink><a href="/proposals/history">View history</a></ButtonLink>:<div className="row" style={{flexWrap:'wrap'}}>
        {data.state==='review' && !!data.failed?.length && <Button disabled={busy} onClick={()=>void run('retry')}>Retry missing files</Button>}
        <Button disabled={busy} variant="primary" onClick={()=>void run(data.state==='new'?'prepare':data.state==='review'?'publish':'continue')}>
          {busy?'Working…':data.state==='new'?'Check D-Tools records':data.state==='review'?'Add verified history to Proposals':'Resume check'}
        </Button>
      </div>}
    </div></section>}
  </div>;
}

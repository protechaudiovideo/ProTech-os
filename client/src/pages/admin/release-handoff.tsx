import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '@/lib/api';
import { Button } from '@/components/ui/button';
import type { releaseOverview } from '@server/platform/releases';

type Release = Awaited<ReturnType<typeof releaseOverview>>;
const url='/api/admin/releases';
const stages = [
  ['verified','Verify live build','What passed on the live site?'],
  ['documented','Record Notion update','Direct Notion page URL without query parameters'],
  ['delivered','Record manual delivery','Where was the note delivered to GrokBot?'],
  ['acknowledged','Record acknowledgement','Reference for GrokBot’s reply'],
] as const;

export function ReleaseHandoff(){
  const [proof,setProof]=useState('');
  const cache=useQueryClient();
  const {data:d,isError}=useQuery({queryKey:[url],queryFn:()=>get<Release>(url)});
  const save=useMutation({
    mutationFn:(step:string)=>post<Release>(url,{key:d?.key,sha:d?.sha,action:{step,evidence:proof.trim()}}),
    onSuccess:next=>{cache.setQueryData([url],next);setProof('');},
    onError:()=>{void cache.invalidateQueries({queryKey:[url]});},
  });
  if(isError) return <p role="alert">Release history unavailable. Refresh before continuing.</p>;
  if(!d) return null;
  const done=(s:string)=>d.records.some(r=>r.step===s);
  const next=stages.find(([s])=>!done(s));
  const pending=next?.[0]==='documented' ? 'publishing' : next?.[0]==='delivered' ? 'dispatching' : null;
  const remote=pending==='publishing'?d.canPublish:pending==='dispatching'&&d.ready;
  return <details className="rounded-2xl border border-line bg-surface px-4 text-sm">
    <summary className="cursor-pointer py-3 font-medium">GrokBot handoff · {!d.live?'Preview':next?next[1]:'Acknowledged'}</summary>
    <div className="space-y-3 pb-4">
      <p>{d.title} · {d.sha?.slice(0,8)??'Local build'}</p>
      <p className="text-xs text-ink-muted">Company mailbox feed {d.setup.ledgerFeed?'enabled':'off'} · Slack intake {d.setup.slack?'configured':'off'} · EasyPost quotes {d.setup.rates?'configured':'off'}</p>
      <div className="whitespace-pre-line break-words rounded-lg bg-muted p-3 text-[13px]">{d.message??[...d.changes,d.handoff].join('\n')}</div>
      {!d.live ? <p>Only the live site can publish or send this notice.</p> : <>
        {d.records.map(r=><p key={r.step} className="break-words text-xs">{new Date(r.recorded_at).toLocaleString()} · {r.step} · {r.evidence??'Attempt recorded'}</p>)}
        {pending && done(pending) && <p role="alert">Delivery unconfirmed. Check the destination and record evidence here before continuing. No automatic retry.</p>}
        {pending && !done(pending) && remote && <Button disabled={save.isPending} onClick={()=>save.mutate(pending)}>{pending==='publishing'?'Post to Notion':'Send to GrokBot'}</Button>}
        {next && <form className="space-y-2" onSubmit={e=>{e.preventDefault();save.mutate(next[0]);}}>
          <label className="block">{next[2]}
            <input key={next[0]} type={next[0]==='documented'?'url':'text'} required minLength={8} maxLength={500} className="mt-1 block w-full rounded-lg border border-line bg-transparent p-2 text-base" value={proof} onChange={e=>setProof(e.target.value)}/>
          </label>
          <Button variant="secondary" disabled={proof.trim().length<8||save.isPending}>{next[1]}</Button>
        </form>}
        {save.error&&<p role="alert">{save.error.message}</p>}
      </>}
    </div>
  </details>;
}

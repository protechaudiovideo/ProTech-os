import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { get, post } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FieldStack } from '@/components/ui/field-stack';
import type { releaseOverview } from '@server/platform/releases';

type Release = Awaited<ReturnType<typeof releaseOverview>>;
const url='/api/admin/releases';
const stages = [
  ['verified','Verify live build','What passed on the live site?'],
  ['documented','Record Notion update','Direct Notion page URL without query parameters'],
  ['delivered','Record manual delivery','Where was the note delivered to GrokBot?'],
  ['acknowledged','Record acknowledgement','Reference for GrokBot’s reply'],
] as const;

type Receipt = {
  configured:boolean; tokenReady:boolean; sentAt:string|null; acceptedAt:string|null;
  failedAt:string|null; confirmedAt:string|null; expiresAt:string|null; retryAt:string|null;
};
const checkPath='/api/admin/grok-probe';

function ConnectionCheck(){
  const cache=useQueryClient();
  const status=useQuery({
    queryKey:[checkPath],queryFn:()=>get<Receipt>(checkPath),
    refetchInterval:q=>q.state.data?.retryAt && !q.state.data.confirmedAt ? 5000 : false,
  });
  const check=useMutation({
    mutationFn:()=>post<Receipt>(checkPath,{}),
    onSuccess:next=>{cache.setQueryData([checkPath],next);void cache.invalidateQueries({queryKey:[url]});},
    onError:()=>{void status.refetch();},
  });
  const d=status.data;
  if(!d) return <p role="status">{status.isError?'Unable to check GrokBot.':'Checking GrokBot…'}</p>;
  const ready=d.configured && d.tokenReady;
  const ok=d.confirmedAt && d.acceptedAt;
  const line=!d.configured?'Webhook setup required':!d.tokenReady?'One active GrokBot bridge token required':
    ok?'Verified in both directions':d.failedAt?'Webhook delivery unconfirmed':
    d.retryAt?'Waiting for GrokBot to call MCP':d.sentAt?'Check expired without confirmation':'Ready to test';
  return <LayoutStack space="related" className="border-b border-line pb-3">
    <p className="font-medium" role="status">GrokBot connection · {line}</p>
    <p className="text-xs text-ink-muted">{d.acceptedAt && 'Webhook accepted '+new Date(d.acceptedAt).toLocaleString()+' '}{d.confirmedAt && 'MCP confirmed '+new Date(d.confirmedAt).toLocaleString()}</p>
    <p className="text-xs text-ink-muted">Sends a one-time check. Orders, payroll and scheduled jobs stay unchanged.</p>
    <LayoutRow>
      {ready && <Button size="sm" disabled={!!d.retryAt||check.isPending||status.isError} onClick={()=>check.mutate()}>Test connection</Button>}
      <Button size="sm" variant="secondary" onClick={()=>{void status.refetch();void cache.invalidateQueries({queryKey:[url]});}}>Refresh connection</Button>
    </LayoutRow>
    {check.error&&<p role="alert">{check.error.message}</p>}
  </LayoutStack>;
}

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
    <DisclosureSummary className="py-2">GrokBot handoff · {!d.live?'Preview':next?next[1]:'Acknowledged'}</DisclosureSummary>
    <LayoutStack className="pb-4">
      {d.live && <ConnectionCheck/>}
      <p>{d.title} · {d.sha?.slice(0,8)??'Local build'}</p>
      <p className="text-xs text-ink-muted">Company mailbox feed {d.setup.ledgerFeed?'enabled':'off'} · Slack intake {d.setup.slack?'configured':'off'} · EasyPost quotes {d.setup.rates?'configured':'off'}</p>
      <div className="whitespace-pre-line break-words rounded-lg bg-muted p-3 text-[13px]">{d.message??[...d.changes,d.handoff].join('\n')}</div>
      {!d.live ? <p>Only the live site can publish or send this notice.</p> : <>
        {d.records.map(r=><p key={r.step} className="break-words text-xs">{new Date(r.recorded_at).toLocaleString()} · {r.step} · {r.evidence??'Attempt recorded'}</p>)}
        {pending && done(pending) && <p role="alert">Delivery unconfirmed. Check the destination and record evidence here before continuing. No automatic retry.</p>}
        {pending && !done(pending) && remote && <Button disabled={save.isPending} onClick={()=>save.mutate(pending)}>{pending==='publishing'?'Post to Notion':'Send to GrokBot'}</Button>}
        {next && <form className="space-y-2" onSubmit={e=>{e.preventDefault();save.mutate(next[0]);}}>
          <FieldStack>
            <label htmlFor="release-evidence">{next[2]}</label>
            <Input id="release-evidence" key={next[0]} type={next[0]==='documented'?'url':'text'} required minLength={8} maxLength={500} value={proof} onChange={e=>setProof(e.target.value)}/>
          </FieldStack>
          <Button variant="secondary" disabled={proof.trim().length<8||save.isPending}>{next[1]}</Button>
        </form>}
        {save.error&&<p role="alert">{save.error.message}</p>}
      </>}
    </LayoutStack>
  </details>;
}

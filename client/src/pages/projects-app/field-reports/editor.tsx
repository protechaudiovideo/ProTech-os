import { LayoutRow } from '@/components/ui/layout-stack';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { FieldReport, FieldReportDestination as Destination, FieldReportPage, FieldReportSections } from '@shared/projects/field-reports';
import { easternDate } from '@shared/today';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { SearchField } from '@/components/ui/search-field';
import { get,post,put } from '@/lib/api';
import { destinationName,endpoint,keys,labels,message,params } from './common';
import { ReportVoice } from './voice';

function ChooseDestination({onChoose}:{onChoose:(v:Destination)=>void}) {
  const [search,setSearch]=useState('');
  const [offset,setOffset]=useState(0);
  const url=endpoint+'/destinations?'+params({q:search.trim(),limit:8,offset});
  const {data,error}=useQuery({queryKey:[url],queryFn:()=>get<FieldReportPage<Destination>>(url)});
  return <div className="space-y-2">
    <SearchField label="Find a client or project" maxLength={200} value={search} onChange={e=>{setOffset(0);setSearch(e.target.value);}} />
    {error?<p role="alert">{message(error)}</p>:!data?<p>Looking up projects…</p>:
      <div className="divide-y divide-line">
        {data.data.map(v=><Button type="button" surface="directory-row" key={v.projectId||v.jobId||v.customerId} onClick={()=>onChoose(v)}>
          <span className="min-w-0 whitespace-normal break-words text-left">{destinationName(v)}{!v.jobId&&!v.projectId&&<span className="text-small text-ink-muted"> · Client only</span>}</span>
        </Button>)}
        {!data.total&&<p className="text-small text-ink-muted">No clients or jobs match.</p>}
        <div className="flex justify-between">
          {offset>0&&<Button type="button" variant="ghost" onClick={()=>setOffset(offset-8)}>Previous</Button>}
          {data.nextOffset!==null&&<Button type="button" variant="ghost" onClick={()=>setOffset(data.nextOffset!)}>Next</Button>}
        </div>
      </div>}
  </div>;
}

export function Editor({existing,initial,close,saved}:{existing?:FieldReport;initial?:Destination;close:()=>void;saved:(r:FieldReport)=>void}) {
  const [requestId]=useState(()=>crypto.randomUUID());
  const [target,setTarget]=useState<Destination|undefined>(()=>existing?.needsReview?undefined:existing||initial);
  const [initialDate]=useState(()=>existing?.date||easternDate());
  const [date,setDate]=useState(initialDate);
  const [title,setTitle]=useState(existing?.title||'');
  const [fields,setFields]=useState<Record<string,string>>(()=>Object.fromEntries(keys.map(key=>[key,existing?.sections[key]?.join('\n')||''])));
  const [voice,setVoice]=useState(false),[busy,setBusy]=useState(false),[review,setReview]=useState(!!existing);
  const [hasText,setText]=useState(false);
  const [error,setError]=useState('');
  const [exit,setExit]=useState<'close'|'back'|null>(null);
  const leaving=useRef(false);
  const [initialTarget]=useState(target);
  const dirty=voice||hasText||title!==(existing?.title||'')||date!==initialDate||
    target!==initialTarget||keys.some(key=>fields[key] !== (existing?.sections[key]?.join('\n')||''));
  useEffect(()=>{
    if(!dirty&&!busy) return;
    const url=window.location.href;
    const state=window.history.state;
    const guard=(event:BeforeUnloadEvent)=>{ event.preventDefault(); event.returnValue=''; };
    const parent=(event:Event)=>{
      event.preventDefault();
      if(!busy) setExit('close');
    };
    // React may notify Wouter before a late popstate listener. Restore the
    // editor before the router observes the traversal, including on older WebKit.
    const navigation=(window as Window & {navigation?:EventTarget}).navigation;
    const back=(event:Event)=>{
      if(leaving.current||window.location.href===url) return;
      if(event.type==='currententrychange'&&(event as Event & {navigationType:string}).navigationType!=='traverse') return;
      event.stopImmediatePropagation();
      window.history.pushState(state,'',url);
      if(!busy) setExit('back');
    };
    navigation?.addEventListener('currententrychange',back);
    window.addEventListener('beforeunload',guard);
    window.addEventListener('protech:before-app-back',parent);
    window.addEventListener('popstate',back,true);
    return ()=>{
      navigation?.removeEventListener('currententrychange',back);
      window.removeEventListener('beforeunload',guard);
      window.removeEventListener('protech:before-app-back',parent);
      window.removeEventListener('popstate',back,true);
    };
  },[dirty,busy]);
  function addDraft(sections:FieldReportSections){
    setFields(prev=>Object.fromEntries(keys.map(key=>[key,[...new Set([...(prev[key]||'').split('\n'),...(sections[key]||[])].filter(Boolean))].join('\n')])));
    setReview(true);
  }
  async function save(){
    if (!target||busy||voice) return;
    const sections:FieldReportSections={};
    for(const key of keys){
      const lines=(fields[key]||'').split('\n').map(x=>x.replace(/^\s*[•*-]\s+/,'').trim()).filter(Boolean);
      if(lines.length) sections[key]=lines;
    }
    if(!Object.keys(sections).length){setError('Add at least one bullet before saving.');return;}
    const {customerId,jobId,projectId}=target;
    const input={customerId,jobId,projectId,date,sections,title:title.trim()||target.projectName||target.jobName||'Site visit'};
    setBusy(true);setError('');
    try{
      const report=existing?await put<FieldReport>(endpoint+'/'+existing.id,{...input,expectedRevision:existing.revision}):
        await post<FieldReport>(endpoint,{...input,requestId});
      saved(report);
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  return <div className="mx-auto max-w-3xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-body-strong">{existing?'Edit report':'New report'}</h2>
      <Button type="button" variant="ghost" disabled={busy} onClick={()=>dirty?setExit('close'):close()}>Cancel</Button>
    </div>
    <AlertDialog open={exit!==null} onOpenChange={open=>{ if(!open) setExit(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
          <AlertDialogDescription>Your unsaved report changes will be lost.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <Button variant="destructive" onClick={()=>{
            if(exit==='close') return close();
            leaving.current=true;
            window.history.back();
          }}>Discard</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {target?<div className="flex flex-wrap items-center justify-between gap-1">
      <p className="min-w-0 break-words text-body">{destinationName(target)}{!target.jobId&&!target.projectId?' · Client only':''}</p>
      <Button variant="ghost" tone="brand" disabled={busy||voice} onClick={()=>setTarget(undefined)}>Change</Button>
    </div>:<ChooseDestination onChoose={setTarget} />}
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
      <label className={fieldLabelClass}>Visit title<Input placeholder={target?.projectName||target?.jobName||'Site visit'} value={title} maxLength={200} onChange={e=>setTitle(e.target.value)} /></label>
      <label className={fieldLabelClass}>Work date<Input type="date" max={easternDate()} value={date} onChange={e=>setDate(e.target.value)} /></label>
    </div>
    {!existing&&<ReportVoice date={date} onDraft={addDraft} onBusy={setVoice} onText={setText} />}
    {!review?<Button variant="outline" onClick={()=>setReview(true)}>Enter bullets manually</Button>:<>
      <p className="text-small text-ink-muted">Check room names, quantities and next steps. Use one line per bullet. Empty sections stay hidden.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {keys.map(key=><label className={fieldLabelClass} key={key}>{labels[key]}
          <Textarea rows={Math.min(8,Math.max(2,fields[key].split('\n').length+1))} value={fields[key]} onChange={e=>setFields({...fields,[key]:e.target.value})} />
        </label>)}
      </div>
      {error&&<p role="alert" className="text-danger text-small">{error}</p>}
      <LayoutRow>
        <Button onClick={()=>void save()} disabled={voice||busy||!date||!target} data-testid="save-field-report">{busy?'Saving…':'Save report'}</Button>
        <span className="text-small text-ink-muted">{target?'Daily report signoff remains separate.':'Choose a client or project first.'}</span>
      </LayoutRow>
    </>}
  </div>;
}

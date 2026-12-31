import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { CalendarDays, Plus } from 'lucide-react';
import { DisclosureSummary } from '@/components/ui/disclosure';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useEffect, useRef, useState, type ReactNode } from 'react';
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

type Draft = {title?:string; sections:FieldReportSections; filtered?:boolean; restored?:boolean};
const day = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
const fieldsFor = (sections?:FieldReportSections) =>
  Object.fromEntries(keys.filter(k=>sections?.[k]?.length).map(k=>[k,sections![k]!.join('\n')]));

export function Editor({existing,initial,close,saved,children}:{
  existing?:FieldReport;initial?:Destination;close:()=>void;saved:(r:FieldReport)=>void;children?:ReactNode;
}) {
  const [requestId]=useState(()=>crypto.randomUUID());
  const [target,setTarget]=useState<Destination|undefined>(()=>existing?.needsReview?undefined:existing||initial);
  const [initialDate]=useState(()=>existing?.date||easternDate());
  const [date,setDate]=useState(initialDate);
  const [title,setTitle]=useState(existing?.title||'');
  const [fields,setFields]=useState(()=>fieldsFor(existing?.sections));
  const [voice,setVoice]=useState(false), [busy,setBusy]=useState(false), [review,setReview]=useState(!!existing);
  const [notes,setNotes]=useState(''), [filtered,setFiltered]=useState(false);
  const [draft,setDraft]=useState<{notes:string;ai:boolean;result:Draft}|null>(null);
  const [error,setError]=useState('');
  const [exit,setExit]=useState<'close'|'back'|HTMLAnchorElement|null>(null);
  const [replace,setReplace]=useState<boolean|null>(null);
  const leaving=useRef(false);
  const [initialTarget]=useState(target);
  const dirty=voice||!!notes||title!==(existing?.title||'')||date!==initialDate||
    target!==initialTarget||keys.some(key=>(fields[key]??'') !== (existing?.sections[key]?.join('\n')||''));
  const resume=!!draft&&draft.notes===notes.trim();
  const changed=!!draft&&keys.some(k=>(fields[k]??'')!==(draft.result.sections[k]?.join('\n')||''));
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
    // History remains visible under the composer. Treat following a report,
    // switching sections and using Back consistently while a draft is active.
    const follow=(event:MouseEvent)=>{
      if(leaving.current||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey||event.button!==0) return;
      const link=event.target instanceof Element?event.target.closest<HTMLAnchorElement>('a[href]'):null;
      if(!link||link.target==='_blank'||link.hasAttribute('download')) return;
      event.preventDefault();event.stopPropagation();
      if(!busy) setExit(link);
    };
    document.addEventListener('click',follow,true);
    navigation?.addEventListener('currententrychange',back);
    window.addEventListener('beforeunload',guard);
    window.addEventListener('protech:before-app-back',parent);
    window.addEventListener('popstate',back,true);
    return ()=>{
      document.removeEventListener('click',follow,true);
      navigation?.removeEventListener('currententrychange',back);
      window.removeEventListener('beforeunload',guard);
      window.removeEventListener('protech:before-app-back',parent);
      window.removeEventListener('popstate',back,true);
    };
  },[dirty,busy]);
  async function prepare(ai:boolean,confirmed=false) {
    if(busy||voice||!notes.trim()) return;
    setError('');
    if(resume&&draft.ai===ai){setReview(true);return;}
    if(changed&&!confirmed){setReplace(ai);return;}
    setBusy(true);
    const transcript=notes.trim();
    try {
      const result=await post<Draft>(endpoint+'/voice/'+(ai?'organize':'extract'),
        ai?{date,transcript,consent:true}:{transcript});
      if(!Object.values(result.sections).some(lines=>lines.length)) throw Error('No shareable details. Check for private information and edit your notes.');
      setDraft({notes:transcript,ai,result});
      setFields(fieldsFor(result.sections));
      if(!title||title===draft?.result.title) setTitle(result.title||'');
      setReview(true);
    } catch(e) {setError(message(e));}
    finally {setBusy(false);}
  }
  async function save(){
    if (!target||busy||voice) return;
    if (!date||date>easternDate()){setError('Choose today or a previous work date.');return;}
    const sections:FieldReportSections={};
    for(const key of keys){
      const lines=(fields[key]||'').split('\n').map(x=>x.replace(/^\s*[•*-]\s+/,'').trim()).filter(Boolean);
      if(lines.length) sections[key]=lines;
    }
    if(!Object.keys(sections).length){setError('Add a report detail before saving.');return;}
    const {customerId,jobId,projectId}=target;
    const input={customerId,jobId,projectId,date,sections,title:title.trim()||'Site visit'};
    setBusy(true);setError('');
    try{
      const report=existing?await put<FieldReport>(endpoint+'/'+existing.id,{...input,expectedRevision:existing.revision}):
        await post<FieldReport>(endpoint,{...input,requestId});
      saved(report);
    }catch(e){setError(message(e));}finally{setBusy(false);}
  }
  const today=easternDate();
  const available=keys.filter(k=>fields[k]===undefined);
  return <LayoutStack className="mx-auto w-full max-w-3xl">
    <AlertDialog open={replace!==null} onOpenChange={open=>{if(!open)setReplace(null);}}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Replace your draft?</AlertDialogTitle>
          <AlertDialogDescription>Your edits to the draft will be replaced by {replace?'a new OpenAI draft':'your original notes'}.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <Button onClick={()=>{setReplace(null);void prepare(!!replace,true);}}>Replace draft</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <AlertDialog open={exit!==null} onOpenChange={open=>{ if(!open) setExit(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
          <AlertDialogDescription>Your unsaved report changes will be lost.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Keep editing</AlertDialogCancel>
          <Button variant="destructive" onClick={()=>{
            leaving.current=true;
            if(exit==='close')close();
            else if(exit==='back')window.history.back();
            else exit?.click();
          }}>Discard</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    {!children&&<LayoutRow className="justify-between">
      <h2 className="text-body-strong">{existing?'Edit report':'New report'}</h2>
      <Button variant="ghost" disabled={busy} onClick={()=>dirty?setExit('close'):close()}>Cancel</Button>
    </LayoutRow>}
    {target?<LayoutStack space="related">
      <LayoutRow className="justify-between">
        <h2 className="min-w-0 break-words text-pane-title">{destinationName(target)}{!target.jobId&&!target.projectId?' · Client only':''}</h2>
        {!children&&<Button size="sm" variant="ghost" tone="brand" disabled={busy||voice} onClick={()=>setTarget(undefined)}>Change</Button>}
        <label className="relative inline-flex min-h-control-compact shrink-0 items-center gap-1.5 text-small text-ink-muted focus-within:underline">
          <CalendarDays aria-hidden className="size-icon" />
          {date===today?'Today, '+day.format(new Date(today+'T12:00Z')).split(',')[0]:date?day.format(new Date(date+'T12:00Z')):'Choose date'}
          <Input aria-label="Work date" type="date" variant="picker-overlay" disabled={busy||voice} max={today} value={date} onChange={e=>setDate(e.target.value)} />
        </label>
      </LayoutRow>
      {!review&&<ReportVoice notes={notes} onNotes={setNotes} onBusy={setVoice} writing={busy}
        onReview={ai=>void prepare(resume?draft.ai:ai)} resume={resume}
        filtered={filtered} onFilter={()=>setFiltered(true)} />}
    </LayoutStack>:<ChooseDestination onChoose={setTarget} />}
    {review&&target&&<>
      {!existing&&<LayoutRow className="justify-between">
        <h3 className="text-body-strong">Review draft</h3>
        <Button variant="ghost" size="sm" tone="brand" disabled={busy} onClick={()=>{setReview(false);setError('');}}>Back to notes</Button>
      </LayoutRow>}
      {(filtered||draft?.result.filtered)&&<p role="status" className="text-small text-ink-muted">Private details were omitted. Check equipment and quantities.</p>}
      {draft?.result.restored&&<p role="status" className="text-small text-ink-muted">Some original wording was kept to avoid losing details. Check before saving.</p>}
      <label className={fieldLabelClass}>Visit title<Input placeholder="Site visit" disabled={busy} value={title} maxLength={200} onChange={e=>setTitle(e.target.value)} /></label>
      {keys.map(k=>fields[k]===undefined?null:<label className="grid min-w-0 grid-cols-1 gap-1 text-body" key={k}>
        <span className="text-small font-semibold text-brand">{labels[k]}</span>
        <Textarea disabled={busy} rows={Math.min(8,Math.max(1,fields[k].split('\n').length))} variant="embedded" className="field-sizing-content" placeholder="Add a detail"
          value={fields[k]} onChange={e=>setFields({...fields,[k]:e.target.value})} />
      </label>)}
      {available.length>0&&<DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" variant="ghost" tone="brand" className="self-start" disabled={busy}><Plus />Add section</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {available.map(k=><DropdownMenuItem key={k} onSelect={()=>setFields({...fields,[k]:''})}>{labels[k]}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>}
      {draft&&<details className="text-small text-ink-muted">
        <DisclosureSummary>Original notes</DisclosureSummary>
        <p className="whitespace-pre-wrap break-words">{draft.notes}</p>
      </details>}
      <LayoutRow className="justify-end">
        {draft?.ai&&<Button variant="ghost" tone="brand" size="sm" disabled={busy} onClick={()=>void prepare(false)}>Use original text</Button>}
        <Button onClick={()=>void save()} disabled={voice||busy||!date||date>today} data-testid="save-field-report">{busy?'Saving…':'Save report'}</Button>
      </LayoutRow>
      <p className="text-small text-ink-muted">Daily report signoff remains separate.</p>
    </>}
    {error&&<p role="alert" className="text-danger text-small">{error}</p>}
    {children&&!review&&children}
  </LayoutStack>;
}

import { LayoutRow } from '@/components/ui/layout-stack';
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BarChart3, ChevronRight, Search, SlidersHorizontal } from 'lucide-react';
import { Link, useLocation, useSearch } from 'wouter';
import type { FieldReport, FieldReportDestination, FieldReportPage } from '@shared/projects/field-reports';
import { PageHeader } from '@/components/page-chrome';
import { PageTools } from '@/shell/PageTools';
import { SearchAddButton } from '@/components/ds/search-dock';
import { SearchField } from '@/components/ui/search-field';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ChoiceField } from '@/components/ui/choice-field';
import { fieldLabelClass } from '@/components/ui/kit-styles';
import { LoadError } from '@/components/load-error';
import { get } from '@/lib/api';
import { queryClient as osClient } from '@/lib/queryClient';
import type { AuthState } from '@/lib/types';
import { destinationName,endpoint,keys,labels,params } from './common';
import { Detail } from './detail';
import { Editor } from './editor';

const source={field:'Field report',slack:'Slack',daily:'Filed'};
const formatDate=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'});
export default function FieldReports(){
  const [,navigate]=useLocation();
  const search=new URLSearchParams(useSearch());
  const projectId=search.get('projectId')||undefined, customerId=search.get('customerId')||undefined, jobId=search.get('jobId')||undefined;
  const id=search.get('report')||'', writing=search.has('edit'), listing=!id&&!writing;
  const scope=params({projectId,customerId,jobId});
  const [q,setQ]=useState(''),[author,setAuthor]=useState(''),[section,setSection]=useState('');
  const [from,setFrom]=useState(''),[to,setTo]=useState(''),[needsReview,setNeedsReview]=useState(false);
  const searchToggle=useRef<HTMLButtonElement>(null);
  const [searching,setSearching]=useState(false),[generation,setGeneration]=useState(0);
  const [open,setOpen]=useState(false),[offset,setOffset]=useState(0);
  const filtered=!!(from||to||section||author||needsReview);
  const qc=useQueryClient();
  const {data:auth}=useQuery<AuthState>({queryKey:['/api/auth/state']},osClient);
  const admin=auth?.user?.isAdmin===true;
  const canWrite=['edit','manage'].includes(auth?.user?.access.projects||'none');
  const contextPath=endpoint+'/destinations?'+scope;
  const context=useQuery({queryKey:[contextPath],queryFn:()=>get<FieldReportPage<FieldReportDestination>>(contextPath),enabled:!!scope,staleTime:0});
  const parent=context.data?.data.find(d=>projectId?d.projectId===projectId:jobId?d.jobId===jobId:d.customerId===customerId&&!d.jobId&&!d.projectId);
  const url=endpoint+'?'+params({projectId,jobId,customerId,q:q.trim(),author:author.trim(),from,to,section,needsReview:needsReview?'true':'',offset,limit:20});
  const list=useQuery({queryKey:[endpoint,'list',url],queryFn:()=>get<FieldReportPage>(url),enabled:listing,staleTime:0,gcTime:0});
  const selected=useQuery({queryKey:[endpoint,id],queryFn:()=>get<FieldReport>(endpoint+'/'+id),enabled:!!id,staleTime:0,gcTime:0});
  const data=list.data;
  const inline=listing&&canWrite&&!!parent;
  function go(report='',edit=false,replace=false){
    const query=new URLSearchParams(scope);
    if(report)query.set('report',report);
    if(edit)query.set('edit','1');
    navigate('/field-reports'+(query.size?'?'+query:''),{replace});
    window.scrollTo(0,0);
  }
  function saved(item:FieldReport){
    qc.setQueryData([endpoint,item.id],item);
    void qc.invalidateQueries({queryKey:[endpoint,'list']});
    go(item.id,false,!inline);
  }
  const history=<div className="min-w-0 space-y-3">
      {!inline&&<PageTools search={<SearchField inToolbar label="Search reports" placeholder="Search reports" maxLength={200}
        value={q} onChange={e=>{setQ(e.target.value);setOffset(0);}} />}
        action={canWrite?<SearchAddButton label="New report" data-testid="new-field-report" onClick={()=>go('',true)} />:undefined} />}
      {scope&&!inline&&<div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 break-words text-body-strong">{parent?destinationName(parent):context.isPending?'Loading…':'Check this project or client'}</h2>
        <Button asChild variant="ghost" tone="brand" size="sm"><Link href="/field-reports" onClick={()=>setOffset(0)}>All reports</Link></Button>
      </div>}
      <LayoutRow className="justify-between">
        {inline?<h3 className="text-body-strong">Previous reports</h3>:
          <span className="text-small text-ink-muted" role="status">{!data?'Field history':data.total+' '+(data.total===1?'report':'reports')}</span>}
        <LayoutRow space="tight">
          {inline&&<Button ref={searchToggle} variant="ghost" size="icon" aria-expanded={searching} aria-label="Search previous reports"
            onClick={()=>{if(searching){setQ('');setOffset(0);}setSearching(!searching);}}><Search /></Button>}
          <Button size="sm" variant="ghost" aria-expanded={open} aria-label={filtered?'Filtered':'Filters'} title="Filters"
            iconOnly={inline?'always':undefined} onClick={()=>setOpen(!open)}><SlidersHorizontal />{!inline&&(filtered?'Filtered':'Filters')}</Button>
          {!inline&&<Button asChild size="sm" variant="outline"><Link href="/reports"><BarChart3 />Equipment</Link></Button>}
        </LayoutRow>
      </LayoutRow>
      {inline&&searching&&<SearchField autoFocus label="Search reports" maxLength={200} value={q}
        onKeyDown={e=>{
          if(e.key!=='Escape'||e.nativeEvent.isComposing)return;
          e.preventDefault();
          setQ('');setOffset(0);setSearching(false);
          searchToggle.current?.focus();
        }}
        onChange={e=>{setQ(e.target.value);setOffset(0);}} />}
      {inline&&open&&<LayoutRow>
        <Button asChild variant="ghost" tone="brand" size="sm"><Link href="/field-reports" onClick={()=>setOffset(0)}>All reports</Link></Button>
        <Button asChild size="sm" variant="outline"><Link href="/reports"><BarChart3 />Equipment</Link></Button>
      </LayoutRow>}
      {open&&<div className="grid grid-cols-2 items-end gap-2 md:grid-cols-[1fr_1fr_auto_auto] lg:grid-cols-4" onChange={()=>setOffset(0)}>
        <label className={fieldLabelClass}>Section<ChoiceField value={section} onChange={e=>setSection(e.target.value)}>
          <option value="">All</option>{keys.map(key=><option key={key} value={key}>{labels[key]}</option>)}
        </ChoiceField></label>
        <label className={fieldLabelClass}>Technician<Input type="text" maxLength={200} value={author} placeholder="Any" onChange={e=>setAuthor(e.target.value)} /></label>
        <label className={fieldLabelClass}>From<Input type="date" value={from} max={to} onChange={e=>setFrom(e.target.value)} /></label>
        <label className={fieldLabelClass}>Through<Input type="date" value={to} min={from} onChange={e=>setTo(e.target.value)} /></label>
        {admin&&<Button size="sm" variant={needsReview?'secondary':'outline'} aria-pressed={needsReview} onClick={()=>{setNeedsReview(!needsReview);setOffset(0);}}>Needs review</Button>}
        {filtered&&<Button variant="ghost" size="sm" onClick={()=>{setAuthor('');setSection('');setFrom('');setTo('');setNeedsReview(false);setOffset(0);}}>Clear filters</Button>}
      </div>}
      {list.error?<LoadError label="reports" error={list.error} retry={()=>void list.refetch()} />:!data?<p className="text-small text-ink-muted">Loading reports…</p>:
        <div data-testid="field-report-results" className={inline?"divide-y divide-line border-y border-line":"divide-y divide-line overflow-hidden rounded-xl bg-surface"}>
          {!data.data.length&&<p className="p-4 text-body text-ink-muted">{q||filtered?'No reports match this search.':'No reports here yet.'}</p>}
          {data.data.map(item=>{
            const preview=section?item.sections[section as keyof typeof labels]?.[0]:item.sections.done?.[0]||item.sections.left?.[0]||Object.values(item.sections).flat()[0];
            const name=destinationName(item);
            return <Button asChild surface={inline?'row':'directory-row'} key={item.id} data-testid="field-report-row" className="justify-between gap-2">
              <Link href={'/field-reports?'+params({projectId,customerId,jobId,report:item.id})} onClick={()=>window.scrollTo(0,0)}>
              <span className={inline?"min-w-0 flex-1 space-y-1 py-2 text-left":"min-w-0 flex-1 space-y-1 text-left"}>
                <span className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="min-w-0 whitespace-normal break-words text-body-strong">{item.title}</span>
                  <span className="text-small text-ink-muted">{formatDate.format(new Date(item.date+'T12:00Z'))}</span>
                </span>
                <span className="block whitespace-normal break-words text-small text-ink-muted">{[(!inline||name!==destinationName(parent!))&&name!==item.title&&name,item.author,item.needsReview?'Needs review':item.source!=='field'&&source[item.source]].filter(Boolean).join(' · ')}</span>
                {preview&&<span className="line-clamp-2 whitespace-normal break-words text-body font-normal">{preview}</span>}
              </span>
              <ChevronRight aria-hidden className="size-icon shrink-0 text-ink-muted" />
              </Link>
            </Button>;
          })}
        </div>}
      {data&&(offset>0||data.nextOffset!==null)&&<div className="flex items-center justify-between">
        <Button variant="outline" size="sm" disabled={!offset} onClick={()=>{setOffset(Math.max(0,offset-20));window.scrollTo(0,0);}}>Previous</Button>
        <span className="text-small text-ink-muted">{offset+1}–{offset+data.data.length} of {data.total}</span>
        <Button variant="outline" size="sm" disabled={data.nextOffset===null} onClick={()=>{setOffset(data.nextOffset!);window.scrollTo(0,0);}}>Next</Button>
      </div>}
  </div>;
  return <div className="mx-auto min-w-0 max-w-5xl space-y-3 p-4 pb-24 md:p-6">
    <PageHeader title="Reports" />
    {!listing?<>
      {id&&selected.error?<LoadError label="this report" error={selected.error} retry={()=>void selected.refetch()} />:
        id&&!selected.data||writing&&scope&&context.isPending?<p>Opening report…</p>:
          writing&&(!id?canWrite:selected.data?.canEdit)?
            <Editor key={id||scope} initial={parent} existing={selected.data} close={()=>go(id,false,true)} saved={saved} />:
          selected.data?<Detail item={selected.data} admin={admin} edit={()=>go(id,true)} />:<p>Report unavailable.</p>}
    </>:inline?
      <Editor key={scope+generation} initial={parent} close={()=>setGeneration(i=>i+1)} saved={saved}>
        {history}
      </Editor>:history}
  </div>;
}

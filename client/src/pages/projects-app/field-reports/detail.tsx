import { Copy } from 'lucide-react';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'wouter';
import type { FieldReport, FieldReportSource } from '@shared/projects/field-reports';
import { get } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { destinationName, endpoint, keys, labels, message } from './common';

export function Source({id}:{id:string}){
  const [open,setOpen]=useState(false);
  const path=endpoint+'/'+id+'/source';
  const {data,error}=useQuery({queryKey:[path],queryFn:()=>get<FieldReportSource>(path),enabled:open,gcTime:0});
  return <div>
    <Button size="sm" variant="outline" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?'Hide original':'View original Slack post'}</Button>
    {open&&(error?<p role="alert">{message(error)}</p>:data?<div className="space-y-2 pt-2">
      <a className="text-brand underline" target="_blank" rel="noreferrer" href={data.link}>Open in Slack</a>
      <p className="whitespace-pre-wrap break-words text-small">{data.original}</p>
    </div>:<p>Loading original…</p>)}
  </div>;
}

export function Detail({item,admin,edit}:{item:FieldReport;admin:boolean;edit:()=>void}) {
  const [copyStatus,setCopyStatus]=useState('');
  async function copy(){
    const text=[item.title,destinationName(item),item.date+' · '+item.author,
      ...keys.map(k=>item.sections[k]?.length?[labels[k],...item.sections[k]!].join('\n'):'')].filter(Boolean).join('\n\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopyStatus('Copied');
    } catch {
      setCopyStatus('Select the report text and copy it manually.');
    }
  }
  return <article className="mx-auto max-w-3xl space-y-4 break-words" data-testid="field-report-detail">
    <header className="space-y-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 text-lg font-semibold">{item.title}</h2>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="ghost" tone="brand" onClick={()=>void copy()}><Copy />Copy text</Button>
          {item.canEdit&&<Button variant="outline" onClick={edit}>{item.needsReview?'Link report':'Edit report'}</Button>}
        </div>
      </div>
      {copyStatus&&<p role="status" className="text-small text-ink-muted">{copyStatus}</p>}
      <p className="text-body">{destinationName(item)||'Needs review'}</p>
      <p className="text-small text-ink-muted">{item.date} · {item.author} · {item.source==='daily'?'Filed daily report':item.source==='slack'?'Slack':'Field report'}</p>
    </header>
    {keys.map(k=>item.sections[k]?.length?<section key={k} className="space-y-1">
      <h3 className="text-body-strong">{labels[k]}</h3>
      <ul className="list-disc space-y-1 pl-5 text-body">{item.sections[k]!.map((line,i)=><li key={i}>{line}</li>)}</ul>
    </section>:null)}
    <div className="flex flex-wrap gap-2 border-t border-line pt-3">
      {item.projectId&&<Button asChild size="sm" variant="outline"><Link href={'/projects/'+encodeURIComponent(item.projectId)}>Project</Link></Button>}
      {item.customerId&&<Button asChild size="sm" variant="outline"><Link href={'~/customers/'+item.customerId}>Client profile</Link></Button>}
      {item.jobId&&<Button asChild size="sm" variant="outline"><Link href={'~/projects/'+item.jobId+'?tab=reports&reportDate='+item.date}>Daily report</Link></Button>}
    </div>
    {item.source==='slack'&&admin&&<Source id={item.id} />}
  </article>;
}

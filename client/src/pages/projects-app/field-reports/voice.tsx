import { LayoutRow } from '@/components/ui/layout-stack';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mic, Square } from 'lucide-react';
import type { FieldReportSections } from '@shared/projects/field-reports';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { get, post } from '@/lib/api';
import { startVoice } from './record';
import { endpoint, message } from './common';

const base=endpoint+'/voice/';
type Clip = {audio:Blob; text?:string};
export function ReportVoice({date,onDraft,onBusy,onText}:{onText:(changed:boolean)=>void;date:string;onDraft:(draft:FieldReportSections)=>void;onBusy:(busy:boolean)=>void}) {
  const status=useQuery({queryKey:[base+'status'],queryFn:()=>get<{transcription:boolean;formatting:boolean}>(base+'status'),staleTime:0});
  const [step,setStep]=useState(''), [elapsed,setElapsed]=useState(0);
  const [transcript,setTranscript]=useState(''), [error,setError]=useState('');
  const [review,setReview]=useState(false);
  const cancel=useRef<AbortController|null>(null), stop=useRef<()=>void>(()=>{});
  const clips=useRef<Clip[]>([]);
  const active=step==='Recording'||step==='Starting';
  const paid=!!status.data?.formatting;
  const deepgram=!!status.data?.transcription;
  useEffect(()=>onText(Boolean(transcript)),[transcript,onText]);
  useEffect(()=>()=>{cancel.current?.abort();},[]);
  useEffect(()=>{
    if (!step) return;
    const guard=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue='';};
    window.addEventListener('beforeunload',guard);
    return ()=>window.removeEventListener('beforeunload',guard);
  },[step]);
  useEffect(()=>{
    if (step!=='Recording') return;
    const start=Date.now();
    const timer=window.setInterval(()=>{
      const n=Math.floor((Date.now()-start)/1000);
      setElapsed(n);
      if(n>=600) {clearInterval(timer);stop.current();}
    },500);
    return ()=>clearInterval(timer);
  },[step]);
  function busy(text:string) {setStep(text);onBusy(!!text);}
  async function transcribe(signal:AbortSignal) {
    setError('');
    try {
      for(const [i,clip] of clips.current.entries()){
        if(clip.text!==undefined) continue;
        busy('Transcribing '+(i+1)+' of '+clips.current.length);
        const response=await fetch(base+'transcribe',{method:'POST',body:clip.audio,signal,headers:{'X-Report-Consent':'transcribe'}});
        const result=await response.json();
        if(!response.ok) throw new Error(result.error||'Could not transcribe this part.');
        clip.text=result.transcript;
      }
      const result=clips.current.map(c=>c.text).join('\n').trim();
      clips.current=[];
      if (!result) throw new Error('No report details heard. Check your microphone and try again.');
      setTranscript(t=>[t,result].filter(Boolean).join('\n'));
      await organize(false,result);
    } catch(e) {
      if(!signal.aborted) setError(message(e));
    } finally {if(!signal.aborted) busy('');}
  }
  function record(){
    cancel.current?.abort();
    const ctl=cancel.current=new AbortController();
    setError('');setElapsed(0);busy('Starting');
    try {
      stop.current=startVoice(deepgram,{
        signal:ctl.signal, started:()=>busy('Recording'),
        finish(audio,text,warning){
          if(ctl.signal.aborted) return;
          if(audio.length) {
            clips.current=audio.map(a=>({audio:a}));
            void transcribe(ctl.signal);
          } else {
            if(text){setTranscript(t=>[t,text].filter(Boolean).join('\n'));void organize(false,text);}
            else setError('No speech captured. Check your microphone or type your notes.');
            if (!text) busy('');
          }
          if(warning) setError(warning);
        },
      });
    } catch(e){setError(message(e));busy('');}
  }
  async function organize(openai:boolean,notes=transcript){
    busy('Organizing');setError('');
    try{
      const out=await post<{sections:FieldReportSections}>(base+(openai?'organize':'extract'),
        openai?{date,transcript:notes,consent:true}:{transcript:notes});
      if(!Object.values(out.sections).some(items=>items.length)) throw Error('No work details recognized. Edit the transcript or enter a bullet below.');
      onDraft(out.sections);setReview(false);
    }catch(e){setReview(true);setError(message(e));}finally{busy('');}
  }
  return <div className="space-y-2">
    <LayoutRow>
      {active?<Button type="button" onClick={()=>stop.current()} data-testid="stop-field-recording">
        <Square /> Stop · {Math.floor(elapsed/60)}:{String(elapsed%60).padStart(2,'0')}
      </Button>:clips.current.length?<><Button type="button" disabled={!!step} onClick={()=>void transcribe(cancel.current!.signal)}>Retry transcription</Button>
        <Button type="button" disabled={!!step} variant="ghost" onClick={()=>{clips.current=[];setError('');setReview(true);}}>Discard audio</Button></>:
        <Button type="button" variant={transcript?'outline':'default'} data-testid="record-field-report" disabled={!!step||!status.data} onClick={record}><Mic /> Record</Button>}
      {step?<span role="status" className="text-small text-ink-muted">{step}…</span>:
        <Button type="button" variant="ghost" tone="brand" onClick={()=>setReview(!review)}>
          {review?'Hide transcript':transcript?'Review transcript':'Type notes'}
        </Button>}
    </LayoutRow>
    <p className="text-small text-ink-muted">{status.isError?'Recording unavailable. Type notes below.':
      (deepgram?'Deepgram transcribes your audio.':'Uses your browser’s speech service.')} Up to 10 minutes. Leave out prices, personal details and access codes.</p>
    {error&&<p role="alert" className="text-small text-danger">{error}</p>}
    {review&&<div className="space-y-2">
      <Textarea aria-label="Transcript" value={transcript} rows={6} maxLength={32000} disabled={!!step}
        placeholder="What did you finish? What needs another visit?" onChange={e=>setTranscript(e.target.value)} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={!!step||!transcript.trim()} onClick={()=>void organize(false)}>Organize notes</Button>
        {paid&&<Button type="button" variant="outline" disabled={!!step||!transcript.trim()} onClick={()=>void organize(true)}>Send text to OpenAI to organize</Button>}
      </div>
      <p className="text-small text-ink-muted">Review the bullets before saving. Only the report is saved.</p>
    </div>}
  </div>;
}

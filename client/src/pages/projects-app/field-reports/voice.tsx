import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowUp, Mic, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { Textarea } from '@/components/ui/textarea';
import { get } from '@/lib/api';
import { startVoice } from './record';
import { endpoint, message } from './common';

const base = endpoint + '/voice/';
type Clip = { audio: Blob; text?: string };
type Props = {
  notes: string;
  onNotes: (text: string) => void;
  onBusy: (busy: boolean) => void;
  onReview: (useAI: boolean) => void;
  writing: boolean;
  resume: boolean;
  filtered: boolean;
  onFilter: () => void;
};
const append = (text: string, addition: string) => [text, addition].filter(Boolean).join('\n');

export function ReportVoice({notes,onNotes,onReview,onBusy,writing,resume,filtered,onFilter}:Props) {
  const status = useQuery({
    queryKey:[base+'status'],
    queryFn:()=>get<{transcription:boolean;formatting:boolean}>(base+'status'),
    staleTime:0,
  });
  const [step,setStep]=useState(''), [elapsed,setElapsed]=useState(0);
  const [interim,setInterim]=useState(''), [error,setError]=useState('');
  const [offline,setOffline]=useState(false);
  const cancel=useRef<AbortController|null>(null), stop=useRef<()=>void>(()=>{});
  const clips=useRef<Clip[]>([]);
  const area=useRef<HTMLTextAreaElement>(null);
  const active=step==='Recording'||step==='Starting';
  const text=append(notes,interim);
  const ready=!!notes.trim()&&!step&&!clips.current.length;
  const desktop=window.matchMedia('(pointer: fine)').matches;
  const useAI=!!status.data?.formatting&&!resume;
  const deepgram=!!status.data?.transcription;
  const engine=deepgram?'Deepgram':'your browser’s speech service';
  const micLabel='Dictate with '+engine;
  const submit=resume?'Return to draft':useAI?'Write draft with OpenAI':'Review original text';

  // Keep the caret and final dictated line visible when the microphone and arrow
  // change the available line width. Older WebKit lacks field-sizing: content.
  useLayoutEffect(()=>{
    const field=area.current!;
    let lastWidth=0;
    const fit=()=>{
      lastWidth=field.clientWidth;
      field.style.height='auto';
      const tenLines=parseFloat(getComputedStyle(field).lineHeight)*10;
      field.style.height=Math.min(tenLines||Infinity,field.scrollHeight)+'px';
      if (step) field.scrollTop=field.scrollHeight;
    };
    fit();
    const observer=new ResizeObserver(()=>{if(lastWidth!==field.clientWidth)fit();});
    observer.observe(field);
    return ()=>observer.disconnect();
  },[text,step,ready]);

  useEffect(()=>()=>{cancel.current?.abort();},[]);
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
  function busy(value:string) {setStep(value);onBusy(!!value||!!clips.current.length);}
  async function transcribe(signal:AbortSignal, prefix:string) {
    setError('');
    try {
      for(const [i,clip] of clips.current.entries()){
        if(clip.text!==undefined) continue;
        busy('Transcribing '+(i+1)+' of '+clips.current.length);
        const response=await fetch(base+'transcribe',{method:'POST',body:clip.audio,signal,headers:{'X-Report-Consent':'transcribe'}});
        const result=await response.json();
        if(!response.ok) throw new Error(result.error||'Could not transcribe this part.');
        if(signal.aborted) return;
        clip.text=result.transcript;
        if(result.filtered) onFilter();
      }
      const result=clips.current.map(c=>c.text).join(' ').trim();
      clips.current=[];
      if(!result) throw new Error('No additional report details heard. Try again or type your notes.');
      onNotes(append(prefix,result));
    } catch(e) {
      if(!signal.aborted) setError(message(e));
    } finally {if(!signal.aborted) busy('');}
  }
  function record(){
    cancel.current?.abort();
    const ctl=cancel.current=new AbortController();
    setOffline(false);setError('');setElapsed(0);busy('Starting');
    try {
      stop.current=startVoice(deepgram,{
        signal:ctl.signal, started:()=>busy('Recording'),
        interim:setInterim, fallback:()=>setOffline(true),
        finish(audio,confirmed,warning){
          if(ctl.signal.aborted) return;
          setInterim('');
          const prefix=append(notes,confirmed);
          onNotes(prefix);
          if(audio.length) {
            clips.current=audio.map(a=>({audio:a}));
            void transcribe(ctl.signal,prefix);
          } else {
            if(!confirmed) setError('No speech captured. Check your microphone or type your notes.');
            busy('');
          }
          if(warning) setError(warning);
        },
      });
    } catch(e){setError(message(e));busy('');}
  }
  const limit=notes.length>32000;
  return <LayoutStack space="related">
    <div className={'flex min-w-0 items-end gap-1 bg-secondary p-1.5 '+(text?'rounded-pane':'rounded-pill')}>
      <Textarea variant="embedded" rows={1} aria-label="Report notes" maxLength={32000}
        className="ml-2 flex-1 self-center"
        placeholder="What happened on site?" value={text} readOnly={!!step||writing||!!clips.current.length} ref={area}
        onChange={e=>{onNotes(e.target.value);setError('');}}
        onKeyDown={e=>{
          if(e.key==='Enter'&&!e.shiftKey&&!e.nativeEvent.isComposing&&ready&&!limit&&!writing&&status.isFetched&&desktop){
            e.preventDefault();onReview(useAI);
          }
        }} />
      {active?<Button size="icon" variant="destructive" aria-label="Stop dictation" title="Stop dictation" data-testid="stop-field-recording"
        onClick={()=>{busy('Finishing dictation');stop.current();}}><Square /></Button>:
        <Button size="icon" variant={ready?'ghost':'default'} aria-label={micLabel} title={micLabel}
          data-testid="record-field-report" disabled={!!step||writing||!status.data||!!clips.current.length} onClick={record}><Mic /></Button>}
      {ready&&<Button size="icon" aria-label={submit} title={submit} data-testid="review-field-report"
        disabled={limit||writing||status.isPending} onClick={()=>onReview(useAI)}><ArrowUp /></Button>}
    </div>
    {step?<p role="status" className="text-small text-ink-muted">{step==='Recording'?
      (offline?'Live text unavailable. Stop to transcribe.':'Listening via '+engine)+' · '+Math.floor(elapsed/60)+':'+String(elapsed%60).padStart(2,'0'):step+'…'}</p>:
      writing?<p role="status" className="text-small text-ink-muted">Preparing draft…</p>:
      ready&&<LayoutRow className="justify-between">
        <p className="text-small text-ink-muted">{resume?'Continue reviewing your draft.':useAI?(desktop?'The arrow or Enter sends notes to OpenAI for a draft.':'The arrow sends notes to OpenAI for a draft.'):'Original text only. AI drafting is unavailable.'}</p>
        {useAI&&<Button size="inline" variant="ghost" tone="brand" onClick={()=>onReview(false)}>Use original text</Button>}
      </LayoutRow>}
    {!!clips.current.length&&!step&&<LayoutRow>
      <Button size="sm" onClick={()=>void transcribe(cancel.current!.signal,notes)}>Retry transcription</Button>
      <Button size="sm" variant="ghost" onClick={()=>{clips.current=[];setError('');busy('');}}>Discard audio</Button>
    </LayoutRow>}
    {status.isError&&<p className="text-small text-ink-muted">Microphone unavailable. Type your notes.</p>}
    {filtered&&<p role="status" className="text-small text-ink-muted">Some private details were left out. Check the transcript.</p>}
    {limit&&<p role="alert" className="text-small text-danger">Shorten your notes to 32,000 characters before continuing.</p>}
    {error&&<p role="alert" className="text-small text-danger">{error}</p>}
  </LayoutStack>;
}

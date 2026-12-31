import { streamReport } from './stream';
import { wav } from '@/pages/photos/liveDictation';

// Keep each upload below 3.2 MB. Prefer a short quiet break to cutting a word.
// Audio stays in this tab. A failed segment can be retried independently.
export function splitRecording(frames: Int16Array[]) {
  const clips: Blob[] = [];
  let start = 0;
  while (start < frames.length) {
    let stop = Math.min(start + 2400, frames.length);
    if (stop < frames.length) {
      let quiet = 0;
      for (let i=stop-1; i>=start+2000; i--) {
        quiet = frames[i].some(v => Math.abs(v)>260) ? 0 : quiet+1;
        if (quiet >= 6) { stop=i+3; break; }
      }
    }
    clips.push(wav(frames.slice(start,stop),0));
    start=stop;
  }
  return clips;
}

type Callbacks = {
  signal:AbortSignal;
  started:()=>void;
  interim?:(text:string)=>void;
  fallback?:()=>void;
  finish:(clips:Blob[],text:string,error?:string)=>void;
};
type Speech = {
  continuous:boolean; interimResults:boolean; lang:string;
  start:()=>void; stop:()=>void; abort:()=>void;
  onresult:(e:{results:SpeechRecognitionResultList})=>void;
  onerror:(e:{error:string})=>void; onend:()=>void; onstart:()=>void;
};
const denied='Allow microphone access in your browser or type your notes.';
function dictate({ signal,started,finish,interim }:Callbacks) {
  type Engine = new () => Speech;
  const browser = window as Window & { SpeechRecognition?: Engine; webkitSpeechRecognition?: Engine };
  const Engine=browser.SpeechRecognition || browser.webkitSpeechRecognition;
  if (!Engine) throw new Error('Speech recognition is unavailable. Use keyboard dictation or type your notes.');
  const speech = new Engine();
  speech.lang='en-US';
  speech.continuous=speech.interimResults=true;
  let stopped=false, final=false, current='', prior='', began=false;
  const end=(error?:string)=>{
    if (final || signal.aborted) return;
    final=true;
    finish([], (prior+' '+current).trim(),error);
  };
  speech.onstart=()=>{ if(!began){ began=true; started(); } };
  speech.onresult=e=>{
    if (signal.aborted || final) return;
    current=Array.from(e.results,r=>r[0]?.transcript??'').join(' ');
    interim?.((prior+' '+current).trim());
  };
  speech.onerror=e=>end(e.error==='not-allowed'?denied:'Dictation was interrupted. Check your notes.');
  speech.onend=()=>{
    if (signal.aborted || final) return;
    if (!stopped && current.trim()) {
      // Mobile recognizers often close a session after a pause.
      prior += current+'\n';
      current='';
      try { speech.start(); return; } catch { /* retain everything heard so far */ }
    }
    end();
  };
  signal.addEventListener('abort',()=>speech.abort(),{once:true});
  speech.start();
  return ()=>{ stopped=true; speech.stop(); window.setTimeout(()=>end(),2000); };
}

export function startVoice(deepgram:boolean, callbacks:Callbacks) {
  if (!deepgram) return dictate(callbacks);
  const {signal,started,finish}=callbacks;
  const context=new AudioContext();
  void context.resume().catch(()=>{});
  let stream:MediaStream|undefined, stopped=false, node:AudioWorkletNode|undefined;
  const frames:Int16Array[]=[];
  let live:ReturnType<typeof streamReport>|undefined;
  let frameCount=0;
  let warning:string|undefined;
  const release=()=>{
    stopped=true;
    node?.port.close();
    node?.disconnect();
    stream?.getTracks().forEach(t=>t.stop());
    if (context.state!=='closed') void context.close().catch(()=>{});
  };
  const stop=(error?:string)=>{
    if (stopped || signal.aborted) return;
    release();
    warning=error;
    if (live) live.stop();
    else finish(splitRecording(frames.splice(0)), '', error);
  };
  signal.addEventListener('abort',()=>{ frames.length=0; release(); },{once:true});
  void (async()=>{
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    if(stopped) {release();return;}
    await context.audioWorklet.addModule('/dictation-processor.js');
    if(stopped) return;
    node=new AudioWorkletNode(context,'photo-dictation',{channelCount:1,channelCountMode:'explicit'});
    // Project Notes uses this same recorder to attach a WAV. Only Reports
    // requests live text and therefore a session-scoped streaming token.
    if (callbacks.interim) live=streamReport({
      signal, interim:callbacks.interim, fallback:callbacks.fallback,
      finish:(tail,text)=>finish(splitRecording(tail),text,warning),
    });
    node.port.onmessage=({data}:{data:Int16Array})=>{
      if (stopped) return;
      if (live) live.push(data);
      else frames.push(data);
      if (++frameCount===15000) stop();
    };
    node.onprocessorerror=()=>stop('Audio was interrupted. Check the recording.');
    stream.getAudioTracks()[0]?.addEventListener('ended',()=>stop('The microphone disconnected. Check the recording.'));
    context.onstatechange=()=>{if(!stopped && context.state!=='running') stop('Recording paused by the device. Check the captured audio.');};
    context.createMediaStreamSource(stream).connect(node);
    const silent=context.createGain();
    silent.gain.value=0;
    node.connect(silent).connect(context.destination);
    started();
  })().catch(()=>stop(denied));
  return ()=>stop();
}

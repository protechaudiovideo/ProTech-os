import { formatPhotoSpeech } from '@shared/photoSpeech';
import { acquireMicrophone } from './cameraDevices';
import { liveDictation } from './liveDictation';

export interface DictationSession {
  signal: AbortSignal;
  status: (message: string) => void;
  append: (phrase: string) => void;
  finish: (message?: string) => void;
}

type Provider = { mode: 'live'; token: string } | { mode: 'recorded' } | { mode: 'browser' };
const fallback = 'Type or use your keyboard’s microphone.';
const silence = 'No speech detected. Tap the microphone to try again.';
const denied = 'Allow microphone access in your browser’s site settings, or use keyboard dictation.';

// Preflight only the provider name. In browser mode Safari can start speech
// recognition directly from a tap, before any asynchronous request.
let mode: 'browser' | 'deepgram' | undefined;
let expires = 0;
export function preflightDictation() {
  if (Date.now() < expires) return;
  expires = Date.now() + 30000;
  void fetch('/api/photos/dictation/provider', { cache: 'no-store' })
    .then(r => r.ok ? r.json() : null)
    .then(data => { mode = data?.mode === 'deepgram' ? 'deepgram' : 'browser'; })
    .catch(() => { mode = 'browser'; });
}

export function startDictation(session: DictationSession) {
  const { signal, finish, status } = session;
  if (mode === 'browser' || !window.AudioContext) return browserDictation(session);

  // Unlock Web Audio directly on the tap for iOS. No microphone access
  // until the provider has been selected, so there is only one permission.
  let context: AudioContext;
  try { context = new AudioContext(); }
  catch { return browserDictation(session); }
  void context.resume().catch(() => {});
  let stop = () => finish();
  let mic: MediaStream | undefined;
  const release = () => {
    mic?.getTracks().forEach(track => track.stop());
    if (context.state !== 'closed') void context.close().catch(() => {});
  };
  const request = new AbortController();
  let timer = window.setTimeout(() => request.abort(), 8000);
  signal.addEventListener('abort', () => { clearTimeout(timer); request.abort(); release(); }, { once: true });

  const begin = async () => {
    let provider: Provider = { mode: 'browser' };
    try {
      const response = await fetch('/api/photos/dictation/session', { method: 'POST', signal: request.signal });
      if (response.ok) provider = await response.json();
    } catch { /* Fall back to browser speech before requesting microphone access. */ }
    if (signal.aborted) return;
    clearTimeout(timer);
    if (provider.mode === 'browser' || !context.audioWorklet) {
      release();
      stop = browserDictation(session);
      return;
    }
    status('Starting microphone for Deepgram…');
    timer = window.setTimeout(() => finish('Microphone did not start. Check access and try again.'), 15000);
    mic = await acquireMicrophone();
    if (signal.aborted) { release(); return; }
    await context.audioWorklet.addModule('/dictation-processor.js');
    if (signal.aborted) return;
    clearTimeout(timer);
    stop = liveDictation(session, context, mic, release, provider.mode === 'live' ? provider.token : undefined);
  };
  void begin().catch(error => {
    if (signal.aborted) return;
    if (error?.name === 'NotAllowedError') finish(denied);
    else finish('Could not start dictation. Check your connection and microphone. ' + fallback);
  });
  return () => stop();
}

// Safari exposes the prefixed constructor. TypeScript includes only the result types.
interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onresult: ((event: { results: SpeechRecognitionResultList }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type Constructor = new () => Recognition;

function browserDictation({ signal, append, status, finish }: DictationSession) {
  const browser = window as Window & { SpeechRecognition?: Constructor; webkitSpeechRecognition?: Constructor };
  const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  if (!Speech) { finish('Dictation unavailable. ' + fallback); return () => {}; }
  let recognition: Recognition;
  try { recognition = new Speech(); }
  catch { finish('Dictation unavailable. ' + fallback); return () => {}; }
  recognition.lang = navigator.language || 'en-US';
  recognition.continuous = recognition.interimResults = true;
  const started = Date.now();
  let count = 0;
  let interim = '';
  let stopping = false;
  let heard = false;
  const complete = (message?: string) => {
    if (signal.aborted) return;
    if (interim) append(formatPhotoSpeech(interim));
    finish(message || (heard ? '' : silence));
  };
  const stop = () => {
    if (stopping || signal.aborted) return;
    stopping = true;
    status('Finishing dictation…');
    // Some engines end with only provisional words, even on stop().
    clearTimeout(timer);
    timer = window.setTimeout(complete, 4000);
    try { recognition.stop(); } catch { complete(); }
  };
  let timer = window.setTimeout(complete, 9000);
  signal.addEventListener('abort', () => {
    clearTimeout(timer);
    recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
    try { recognition.abort(); } catch { /* Already stopped. */ }
  }, { once: true });
  recognition.onstart = () => { if (!stopping) status('Listening with browser dictation… Tap to stop.'); };
  recognition.onresult = ({ results }) => {
    // Each event includes all prior results. Commit each final phrase once.
    let committed = false;
    while (count < results.length && results[count].isFinal) {
      const phrase = results[count++][0]?.transcript.trim();
      if (phrase) { append(formatPhotoSpeech(phrase)); committed = true; }
      if (signal.aborted) return;
    }
    const pending = Array.from(results).slice(count).map(r => r[0]?.transcript.trim()).join(' ').trim();
    if (pending || committed) {
      interim = pending;
      heard = true;
      if (!stopping) {
        clearTimeout(timer);
        timer = window.setTimeout(stop, Math.min(9000, 60000 - (Date.now() - started)));
      }
    }
    if (!stopping) status(interim ? 'Listening… ' + interim.slice(-60) : 'Listening… Tap to stop.');
  };
  recognition.onerror = ({ error }) => {
    if (error === 'not-allowed' || error === 'service-not-allowed') complete(denied);
    else if (error === 'no-speech' || stopping) complete();
    else complete('Dictation stopped. Check your connection and microphone. ' + fallback);
  };
  recognition.onend = () => complete();
  try { recognition.start(); }
  catch (e) { finish(e instanceof DOMException && e.name === 'NotAllowedError' ? denied : 'Dictation unavailable. ' + fallback); }
  return stop;
}

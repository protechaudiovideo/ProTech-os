import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { cn } from '@/lib/utils';

// Safari exposes the prefixed constructor. TypeScript includes the result types only.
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

interface DictationProps {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  onListeningChange?: (active: boolean) => void;
  onStatus?: (message: string) => void;
  disabled?: boolean;
}

const fallback = 'Type or use your keyboard’s microphone.';
function errorMessage(code: string) {
  if (code === 'not-allowed' || code === 'service-not-allowed') return 'Allow microphone and speech access, or use keyboard dictation.';
  if (code === 'no-speech') return 'No speech detected. Tap the microphone to try again.';
  if (code === 'audio-capture') return 'Microphone unavailable. ' + fallback;
  if (code === 'network') return 'Check your connection and try again. ' + fallback;
  return 'Dictation unavailable. ' + fallback;
}

export function Dictation({ value, onChange, maxLength, onListeningChange, onStatus, disabled }: DictationProps) {
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState('');
  const status = onStatus ?? setMessage;
  const session = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const text = useRef(value);
  useLayoutEffect(() => { text.current = value; }, [value]);

  useEffect(() => {
    const cancel = () => session.current?.cancel();
    const visibility = () => { if (document.hidden) cancel(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', cancel);
    return () => {
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', cancel);
      cancel();
    };
  }, []);

  const toggle = () => {
    if (session.current) { session.current.stop(); return; }
    const browser = window as Window & { SpeechRecognition?: Constructor; webkitSpeechRecognition?: Constructor };
    const Speech = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Speech) { status(errorMessage('unsupported')); return; }
    if (value.length >= maxLength) { status('Text limit reached. Shorten the text to dictate more.'); return; }

    let recognition: Recognition;
    try { recognition = new Speech(); }
    catch { status(errorMessage('unsupported')); return; }
    recognition.lang = navigator.language || 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    let count = 0;
    let stopping = false;
    let timer: number;
    const finish = (message = '', abort = false) => {
      if (session.current !== active) return;
      session.current = null;
      window.clearTimeout(timer);
      recognition.onstart = recognition.onresult = recognition.onerror = recognition.onend = null;
      if (abort) { try { recognition.abort(); } catch { /* Already stopped. */ } }
      setListening(false);
      onListeningChange?.(false);
      status(message);
    };
    const stop = () => {
      if (stopping) return;
      stopping = true;
      status('Finishing dictation…');
      // stop() can deliver one last final result before the end event.
      window.clearTimeout(timer);
      timer = window.setTimeout(() => finish(errorMessage('timeout'), true), 5000);
      try { recognition.stop(); } catch { finish('', true); }
    };
    const active = { stop, cancel: () => finish('', true) };
    session.current = active;
    recognition.onstart = () => { if (!stopping) status('Listening… Tap to stop.'); };
    recognition.onresult = ({ results }) => {
      if (session.current !== active) return;
      // The list includes previously committed results. Only append new final phrases.
      while (count < results.length && results[count].isFinal) {
        const phrase = results[count++][0]?.transcript.trim();
        if (!phrase) continue;
        const separator = text.current && !/\s$/.test(text.current) && !/^[.,!?]/.test(phrase) ? ' ' : '';
        const next = text.current + separator + phrase;
        text.current = next.slice(0, maxLength);
        onChange(text.current);
        if (next.length >= maxLength) { finish('Text limit reached. Review the last words.', true); return; }
      }
      if (!stopping) {
        const preview = results[count]?.[0]?.transcript.trim();
        status(preview ? 'Listening… ' + preview.slice(-60) : 'Listening… Tap to stop.');
      }
    };
    recognition.onerror = ({ error }) => finish(errorMessage(error), true);
    recognition.onend = () => finish(count || stopping ? '' : errorMessage('no-speech'));
    setListening(true);
    onListeningChange?.(true);
    status('Starting microphone…');
    timer = window.setTimeout(stop, 60_000);
    try { recognition.start(); }
    catch (e) { finish(errorMessage(e instanceof DOMException && e.name === 'NotAllowedError' ? 'not-allowed' : 'start'), true); }
  };

  const label = listening ? 'Stop dictation' : 'Start dictation';
  return (
    <>
      <button type="button" aria-label={label} aria-pressed={listening} title={label} disabled={disabled && !listening}
        data-testid="camera-microphone" onClick={toggle}
        className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40',
          listening ? 'bg-red-600' : 'bg-white/10 hover:bg-white/20')}>
        {listening ? <Square className="size-4 fill-current" /> : <Mic className="size-5" />}
      </button>
      {!onStatus && message && <span role="status" className="text-xs text-white/90">{message}</span>}
    </>
  );
}

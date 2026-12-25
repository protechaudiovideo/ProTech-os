import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { cn } from '@/lib/utils';
import { preflightDictation, startDictation } from './dictationSession';

interface DictationProps {
  value: string;
  onChange: (value: string) => void;
  maxLength: number;
  onListeningChange?: (active: boolean) => void;
  onStatus?: (message: string) => void;
  disabled?: boolean;
}

export function Dictation({ value, onChange, maxLength, onListeningChange, onStatus, disabled }: DictationProps) {
  const [listening, setListening] = useState(false);
  const [message, setMessage] = useState('');
  const status = onStatus ?? setMessage;
  const session = useRef<{ stop: () => void; cancel: () => void } | null>(null);
  const text = useRef(value);
  useLayoutEffect(() => { text.current = value; }, [value]);

  useEffect(() => {
    preflightDictation();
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
    if (value.length >= maxLength) { status('Text limit reached. Shorten the text to dictate more.'); return; }

    const controller = new AbortController();
    const finish = (message = '') => {
      if (controller.signal.aborted) return;
      controller.abort();
      session.current = null;
      setListening(false);
      onListeningChange?.(false);
      status(message);
    };
    const append = (phrase: string) => {
      if (controller.signal.aborted || !phrase) return;
      const separator = text.current && !/\s$/.test(text.current) && !/^[.,!?]/.test(phrase) ? ' ' : '';
      const next = text.current + separator + phrase;
      text.current = next.slice(0, maxLength);
      onChange(text.current);
      if (next.length >= maxLength) finish('Text limit reached. Review the last words.');
    };
    setListening(true);
    onListeningChange?.(true);
    status('Starting microphone…');
    const stop = startDictation({ signal: controller.signal, status, append, finish });
    if (!controller.signal.aborted) session.current = { stop, cancel: finish };
  };

  const label = listening ? 'Stop dictation' : 'Start dictation';
  return (
    <>
      <button type="button" tabIndex={0} aria-label={label} aria-pressed={listening} title={label} disabled={disabled && !listening}
        data-testid="camera-microphone" onClick={toggle}
        className={cn('inline-flex size-10 shrink-0 items-center justify-center rounded-full text-white disabled:opacity-40',
          listening ? 'bg-red-600' : 'bg-white/10 hover:bg-white/20')}>
        {listening ? <Square className="size-4 fill-current" /> : <Mic className="size-5" />}
      </button>
      {!onStatus && message && <span role="status" className="text-xs text-white/90">{message}</span>}
    </>
  );
}

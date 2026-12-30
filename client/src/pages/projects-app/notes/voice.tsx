import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Mic, Square, X } from 'lucide-react';
import { NOTE_VOICE_SECONDS, type NoteVoiceStatus } from '@shared/projects/note-voice';
import { Button } from '@/components/ui/button';
import { LayoutRow, LayoutStack } from '@/components/ui/layout-stack';
import { get } from '@/lib/api';
import { startVoice } from '../field-reports/record';

const base = '/api/project-notes/voice';
export const voiceUrl = (id: string) => base + '/' + encodeURIComponent(id);
type Props = {
  projectId: string;
  voiceId: string | null;
  onVoice: (id: string | null, transcript?: string) => void;
  onBusy: (busy: boolean) => void;
  disabled: boolean;
};
type Stage = 'idle' | 'consent' | 'starting' | 'recording' | 'uploading' | 'transcribing' | 'retry' | 'discard';
const clock = (s: number) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
const statusLabel = { starting: 'Waiting for microphone…', uploading: 'Saving recording…', transcribing: 'Transcribing…' };

async function submit<T>(url: string, signal: AbortSignal, body?: Blob): Promise<T> {
  const response = await fetch(url, {
    method: 'POST', signal, body, headers: { 'X-Voice-Consent': body ? 'record' : 'transcribe' },
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Please try again.');
  return result;
}

function discardDraft(id: string) {
  void fetch(voiceUrl(id), { method: 'DELETE', keepalive: true }).catch(() => {});
}

export function NoteVoice({ projectId, voiceId, onVoice, onBusy, disabled }: Props) {
  const [stage, setStage] = useState<Stage>('idle');
  const [seconds, setSeconds] = useState(0);
  const [issue, setIssue] = useState('');
  const status = useQuery({
    queryKey: [base + '/status'], queryFn: () => get<NoteVoiceStatus>(base + '/status'),
    enabled: stage === 'consent', retry: false, staleTime: 60_000,
  });
  const ctl = useRef<AbortController | null>(null);
  const stop = useRef<() => void>(() => {});
  const clip = useRef<Blob | null>(null);
  const draftId = useRef<string | null>(null);
  const discarding = useRef(false);
  const speech = useRef(false);

  useEffect(() => () => {
    ctl.current?.abort();
    if (draftId.current) discardDraft(draftId.current);
  }, []);
  useEffect(() => {
    if (stage !== 'recording') return;
    const began = Date.now();
    const timer = window.setInterval(() => {
      const elapsed = Math.floor((Date.now() - began) / 1000);
      setSeconds(elapsed);
      if (elapsed >= NOTE_VOICE_SECONDS) stop.current();
    }, 250);
    return () => window.clearInterval(timer);
  }, [stage]);

  function reset() {
    ctl.current?.abort();
    clip.current = null;
    draftId.current = null;
    discarding.current = false;
    setSeconds(0);
    setIssue('');
    setStage('idle');
    onBusy(false);
  }

  function attach(text?: string) {
    const id = draftId.current;
    if (!id) return;
    reset();
    onVoice(id, text);
  }

  async function processClip() {
    ctl.current?.abort();
    const { signal } = ctl.current = new AbortController();
    setIssue('');
    try {
      if (!draftId.current && clip.current) {
        setStage('uploading');
        const response = await submit<{ voiceId: string }>(base + '?projectId=' + encodeURIComponent(projectId), signal, clip.current);
        if (signal.aborted) return;
        draftId.current = response.voiceId;
        clip.current = null;
      }
      const id = draftId.current;
      if (!id) throw new Error('Record another voice note.');
      if (!speech.current) return attach();
      setStage('transcribing');
      const { transcript } = await submit<{ transcript: string }>(voiceUrl(id) + '/transcribe', signal);
      if (signal.aborted) return;
      if (!transcript.trim()) throw new Error('No usable speech detected. Listen to the recording or try again.');
      attach(transcript.trim());
    } catch (e) {
      if (signal.aborted) return;
      setIssue(e instanceof Error && !(e instanceof TypeError || e instanceof SyntaxError)
        ? e.message : 'Connection interrupted. Your recording is ready to retry.');
      setStage('retry');
    }
  }

  function record() {
    speech.current = !!status.data?.transcription;
    const { signal } = ctl.current = new AbortController();
    setStage('starting');
    try {
      // Capture the actual WAV even when automatic transcription is unavailable.
      stop.current = startVoice(true, {
        signal, started: () => setStage('recording'),
        finish(clips, _text, warning) {
          if (signal.aborted) return;
          const audio = clips[0];
          if (!audio) {
            reset();
            setIssue(warning || 'No audio captured. Check the microphone and try again.');
            return;
          }
          clip.current = audio;
          if (discarding.current) return setStage('discard');
          if (warning || clips.length > 1) {
            setIssue(warning || 'The timer was interrupted. Only the first part was captured.');
            return setStage('retry');
          }
          void processClip();
        },
      });
    } catch {
      reset();
      setIssue('This browser cannot record. Use keyboard dictation or type a note.');
    }
  }

  function confirmDiscard() {
    onBusy(true);
    discarding.current = true;
    if (stage === 'recording') return stop.current();
    ctl.current?.abort();
    setStage('discard');
  }

  function discard() {
    const id = draftId.current || voiceId;
    // The server also expires and reaps interrupted drafts, including an
    // upload whose acknowledgement never made it back to the phone.
    if (id) discardDraft(id);
    reset();
    if (voiceId) onVoice(null);
  }

  const cancel = <Button type="button" variant="ghost" size="sm" data-testid="note-voice-cancel"
    onClick={stage === 'consent' || stage === 'starting' ? reset : confirmDiscard}>Cancel</Button>;

  if (stage === 'discard') return (
    <LayoutRow className="order-first w-full" space="tight">
      <span className="text-small">{voiceId ? 'Remove audio? Text stays.' : 'Discard recording?'}</span>
      <Button type="button" size="sm" variant="outline" onClick={() => {
        discarding.current = false;
        if (voiceId) reset();
        else setStage('retry');
      }}>Keep</Button>
      <Button type="button" size="sm" variant="destructive" data-testid="note-voice-discard" onClick={discard}>Discard</Button>
    </LayoutRow>
  );
  if (stage === 'idle' && !voiceId) return <>
    <Button type="button" size="icon" variant="outline" aria-label="Record voice note"
      title="Record voice note" data-testid="note-voice-record" disabled={disabled}
      onClick={() => { setIssue(''); onBusy(true); setStage('consent'); }}><Mic /></Button>
    {issue && <span role="alert" className="order-first w-full text-small text-danger">{issue}</span>}
  </>;

  const id = voiceId || draftId.current;
  return (
    <LayoutStack space="tight" className="order-first w-full">
      {stage === 'consent' && <>
        <p className="text-small text-ink-muted">
          {status.data?.recording === false ? 'Recording is unavailable. Type a note or use keyboard dictation.'
            : status.isLoading ? 'Checking recording…'
            : status.isError ? 'Couldn’t check voice settings. Try again.'
            : <>Up to {NOTE_VOICE_SECONDS} seconds. {status.data?.transcription
              ? 'Deepgram transcribes your audio.' : 'Transcription is off. You can add text.'} Your team can replay posted audio. Leave out prices and codes.</>}
        </p>
        <LayoutRow>
          {!status.isError && status.data?.recording && <Button type="button" size="sm" variant="secondary" data-testid="note-voice-start" onClick={record}>
            <Mic /> Record
          </Button>}
          {status.isError && <Button type="button" size="sm" variant="secondary" onClick={() => void status.refetch()}>Retry</Button>}
          {cancel}
        </LayoutRow>
      </>}
      {stage === 'recording' && <LayoutRow>
        <Button type="button" size="sm" variant="destructive" data-testid="note-voice-stop" aria-label="Stop recording" onClick={() => stop.current()}>
          <Square /> Stop
        </Button>
        <span role="timer" aria-label="Recording time" className="text-small font-medium tabular-nums">{clock(seconds)} / {clock(NOTE_VOICE_SECONDS)}</span>
        {cancel}
      </LayoutRow>}
      {(stage === 'starting' || stage === 'uploading' || stage === 'transcribing') && <LayoutRow>
        <span role="status" className="text-small text-ink-muted">{statusLabel[stage]}</span>{cancel}
      </LayoutRow>}
      {id && (stage === 'retry' || stage === 'idle') && <LayoutRow wrap={false}>
        <audio className="min-w-0 flex-1" controls preload="metadata" src={voiceUrl(id)}
          aria-label="Review voice note" data-testid="note-voice-preview" />
        {voiceId && <Button type="button" size="sm" iconOnly="always" variant="ghost" disabled={disabled}
          aria-label="Remove recording" title="Remove recording" data-testid="note-voice-remove" onClick={confirmDiscard}><X /></Button>}
      </LayoutRow>}
      {voiceId && <p className="text-label text-ink-muted">Editing text leaves the audio unchanged. Remove the recording to post just the text.</p>}
      {stage === 'retry' && <>
        {issue && <span role="alert" className="text-small text-danger">{issue}</span>}
        <LayoutRow space="tight">
          <Button type="button" variant="secondary" size="sm" data-testid="note-voice-retry" onClick={() => void processClip()}>{issue ? 'Retry' : 'Continue'}</Button>
          {id && <Button type="button" size="sm" variant="outline" data-testid="note-voice-keep" onClick={() => attach()}>Use audio</Button>}
          {cancel}
        </LayoutRow>
      </>}
    </LayoutStack>
  );
}

import { speechParams } from '@shared/photoSpeech';
import type { DictationSession } from './dictationSession';

const RATE = 16000;
const SILENCE = 'No speech detected. Check your microphone and try again.';

// Keep at most one minute of mono PCM in memory. A dropped socket can be
// recovered using the same audio, without asking the user to dictate again.
export function wav(frames: Int16Array[], start: number) {
  const pcm = new Blob(frames as BlobPart[]).slice(start * 2);
  const header = new DataView(new ArrayBuffer(44));
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, 36 + pcm.size, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, RATE, true);
  header.setUint32(28, RATE * 2, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, pcm.size, true);
  return new Blob([header, pcm], { type: 'audio/wav' });
}

interface Result {
  type: string;
  is_final?: boolean;
  start?: number;
  duration?: number;
  channel?: { alternatives?: { transcript: string }[] };
}

export function liveDictation({ signal, append, status, finish }: DictationSession,
  context: AudioContext, mic: MediaStream, release: () => void, token?: string) {
  const source = context.createMediaStreamSource(mic);
  const processor = new AudioWorkletNode(context, 'photo-dictation', { channelCount: 1, channelCountMode: 'explicit' });
  const frames: Int16Array[] = [];
  let samples = 0;
  let committed = 0;
  let interim = '';
  let heard = false;
  let stopping = false;
  let socket: WebSocket | undefined;
  let deadline: number;
  let lastAudio = Date.now();
  let lastVoice = 0;
  let lastResult = 0;

  const disconnect = () => {
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    socket = undefined;
  };
  const endCapture = () => {
    clearInterval(watch);
    processor.port.close();
    source.disconnect();
    processor.disconnect();
    release();
  };
  const complete = (warning?: string) => {
    if (signal.aborted) return;
    if (interim) append(interim);
    finish(warning || (heard ? '' : SILENCE));
  };

  // A finalized Deepgram segment tells us exactly how much audio has
  // already been committed. Send only the unfinished remainder.
  const recorded = async () => {
    disconnect();
    clearTimeout(deadline);
    if (signal.aborted) return;
    if (samples <= committed || (!lastVoice && !interim)) { complete(); return; }
    status('Transcribing with Deepgram…');
    const failed = () => complete(interim ? 'Check the last words. Live dictation was interrupted.' : 'Could not transcribe. Check your connection or use keyboard dictation.');
    deadline = window.setTimeout(failed, 20000);
    try {
      const res = await fetch('/api/photos/dictation/audio', { method: 'POST', body: wav(frames, committed), signal });
      if (!res.ok) throw new Error();
      const result = await res.json();
      if (signal.aborted) return;
      if (result.text?.trim()) { interim = result.text.trim(); heard = true; }
      complete();
    } catch { failed(); }
  };
  const stop = () => {
    if (stopping || signal.aborted) return;
    stopping = true;
    endCapture();
    if (socket && socket.readyState === WebSocket.OPEN) {
      // CloseStream flushes the decoder before the server closes the socket.
      status('Finishing dictation…');
      socket.send(JSON.stringify({ type: 'CloseStream' }));
      deadline = window.setTimeout(() => void recorded(), 4500);
    } else void recorded();
  };

  const useRecording = () => {
    disconnect();
    if (stopping) void recorded();
    else status('Recording for Deepgram. Tap stop to transcribe.');
  };
  if (token) {
    const params = speechParams();
    params.set('encoding', 'linear16');
    params.set('sample_rate', String(RATE));
    params.set('interim_results', 'true');
    params.set('endpointing', '400');
    try {
      const ws = new WebSocket('wss://api.deepgram.com/v1/listen?' + params, ['bearer', token]);
      socket = ws;
      ws.onopen = () => {
        // Speech that began during connection setup must also be included.
        for (const frame of frames) ws.send(frame);
      };
      ws.onmessage = event => {
        let result: Result;
        try { result = JSON.parse(event.data); } catch { return; }
        if (result.type === 'Error') { useRecording(); return; }
        if (result.type !== 'Results') return;
        const phrase = result.channel?.alternatives?.[0]?.transcript.trim();
        if (!phrase) return;
        heard = true;
        lastResult = Date.now();
        if (result.is_final) {
          const end = Math.round(((result.start ?? 0) + (result.duration ?? 0)) * RATE);
          if (end && end <= committed) return;
          committed = end || samples;
          interim = '';
          append(phrase);
        } else interim = phrase;
        if (!signal.aborted && !stopping) status(interim ? 'Listening… ' + interim.slice(-60) : 'Listening… Tap to stop.');
      };
      ws.onerror = useRecording;
      ws.onclose = event => {
        if (stopping && event.code === 1000 && committed > 0 && !interim) complete();
        else useRecording();
      };
    } catch { useRecording(); }
  }

  const started = Date.now();
  status(socket ? 'Listening with Deepgram… Tap to stop.' : 'Recording for Deepgram. Tap stop to transcribe.');
  processor.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
    if (stopping || signal.aborted) return;
    frames.push(data);
    samples += data.length;
    lastAudio = Date.now();
    if (data.some(v => Math.abs(v) > 140)) lastVoice = lastAudio;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(data);
    if (samples >= RATE * 60) stop();
  };
  const watch = window.setInterval(() => {
    const now = Date.now();
    const elapsed = now - started;
    if (now - lastAudio > 3500) {
      if (samples) stop();
      else finish('Microphone sent no audio. Check access and try again.');
    } else if (elapsed >= 60000 || (!heard && !lastVoice && elapsed >= 9000)) stop();
    else if (socket && lastVoice > lastResult && now - (lastResult || started) > 7500) useRecording();
    else if (!socket || !lastResult || (!interim && now - lastResult > 1500)) {
      const mode = socket ? 'Deepgram' : 'Tap stop to transcribe';
      const activity = now - lastVoice < 700 ? 'Hearing audio' : 'Waiting for speech';
      status(activity + ' · ' + Math.floor(elapsed / 1000) + 's · ' + mode);
    }
  }, 500);
  signal.addEventListener('abort', () => {
    clearTimeout(deadline);
    if (!stopping) endCapture();
    disconnect();
    frames.length = 0;
  }, { once: true });
  source.connect(processor).connect(context.destination); // Processor outputs silence.
  return stop;
}

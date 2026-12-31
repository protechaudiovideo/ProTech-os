import { formatPhotoSpeech } from '@shared/photoSpeech';
import { fieldSpeechParams } from '@shared/projects/field-report-speech';
import { endpoint } from './common';

const rate = 16000; // dictation-processor.js always produces mono PCM16.
type Result = {
  type: string;
  is_final?: boolean;
  start?: number;
  duration?: number;
  channel?: { alternatives?: { transcript?: string }[] };
};

type Options = {
  signal: AbortSignal;
  interim: (text: string) => void;
  fallback?: () => void;
  finish: (unconfirmed: Int16Array[], confirmed: string) => void;
};

// Start listening right away while the browser obtains a short-lived grant.
// Only unconfirmed PCM stays in memory. Final text replaces the provisional
// words, and a broken stream retries from the exact last confirmed sample.
export function streamReport({ signal, interim, fallback, finish }: Options) {
  const pending: Int16Array[] = [];
  const texts: string[] = [];
  let received = 0, confirmed = 0;
  let socket: WebSocket | undefined;
  let stopping = false, closed = false, provisional = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const grant = new AbortController();

  function disconnect() {
    clearTimeout(deadline);
    grant.abort();
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    socket = undefined;
  }
  function complete(flushed = false) {
    if (closed || signal.aborted) return;
    closed = true;
    disconnect();
    signal.removeEventListener('abort', cancel);
    if (flushed) pending.length = 0;
    finish(pending.splice(0), texts.join(' '));
  }
  function cancel() {
    closed = true;
    pending.length = 0;
    disconnect();
  }
  function interrupted() {
    if (closed || grant.signal.aborted) return;
    disconnect();
    if (stopping) complete();
    else fallback?.();
  }
  function send(ws: WebSocket, data: string | Int16Array) {
    try {
      if (ws.bufferedAmount > rate * 2 * 8) return interrupted();
      ws.send(data);
    } catch { interrupted(); }
  }

  function result({ data }: MessageEvent) {
    let message: Result;
    try { message = JSON.parse(data); } catch { return interrupted(); }
    if (!message || message.type === 'Error') return interrupted();
    // A terminal packet without a final phrase can arrive after a dropped
    // connection. Recover the tail if provisional words are still on screen.
    if (message.type === 'Metadata' && stopping) return complete(!provisional);
    if (message.type !== 'Results') return;
    const text = message.channel?.alternatives?.[0]?.transcript;
    if (typeof text !== 'string') return interrupted();
    const phrase = formatPhotoSpeech(text.trim());
    if (!message.is_final) {
      if (phrase) { provisional = true; interim([...texts, phrase].join(' ')); }
      return;
    }
    if (typeof message.start !== 'number' || typeof message.duration !== 'number') return interrupted();
    const end = Math.round((message.start + message.duration) * rate);
    if (end <= confirmed) return;
    if (end > received + 640) return interrupted();
    let drop = Math.min(end, received) - confirmed;
    confirmed += drop;
    while (pending.length && drop >= pending[0].length) drop -= pending.shift()!.length;
    if (drop) pending[0] = pending[0].slice(drop);
    provisional = false;
    if (phrase) texts.push(phrase);
    interim(texts.join(' '));
  }

  async function connect() {
    const response = await fetch(endpoint + '/voice/token', {
      method: 'POST', signal: grant.signal, cache: 'no-store',
      headers: { 'X-Report-Consent': 'transcribe' },
    });
    if (!response.ok) return interrupted();
    const { token } = await response.json();
    if (closed || grant.signal.aborted) return;
    if (!token || typeof token !== 'string') return interrupted();
    const params = fieldSpeechParams();
    params.set('encoding', 'linear16');
    params.set('sample_rate', String(rate));
    params.set('interim_results', 'true');
    params.set('endpointing', '400');
    const ws = socket = new WebSocket('wss://api.deepgram.com/v1/listen?' + params, ['bearer', token]);
    ws.onopen = () => {
      clearTimeout(deadline);
      for (const frame of pending) {
        if (!socket) break;
        send(ws, frame);
      }
    };
    ws.onmessage = result;
    ws.onerror = ws.onclose = interrupted;
  }

  signal.addEventListener('abort', cancel, { once: true });
  deadline = setTimeout(interrupted, 8000);
  void connect().catch(interrupted);
  return {
    push(frame: Int16Array) {
      if (closed || stopping) return;
      received += frame.length;
      pending.push(frame);
      if (socket && socket.readyState === WebSocket.OPEN) send(socket, frame);
    },
    stop() {
      if (closed || stopping) return;
      stopping = true;
      if (!socket || socket.readyState !== WebSocket.OPEN) return complete();
      // CloseStream flushes remaining words before Deepgram sends Metadata.
      deadline = setTimeout(interrupted, 4500);
      send(socket, JSON.stringify({ type: 'CloseStream' }));
    },
  };
}

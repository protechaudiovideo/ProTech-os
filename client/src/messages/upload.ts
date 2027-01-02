import { del, post } from '@/lib/api';
import { MAX_MESSAGE_BYTES, MESSAGE_TYPES, type MessageUploadPlan } from '@shared/message-files';
import type { ChatFile } from '@shared/messages';

export { MAX_MESSAGE_BYTES };
export const ACCEPT_MESSAGE_FILE = Object.keys(MESSAGE_TYPES).map(ext => '.' + ext).join(',');
const route = '/api/messages/files';

export async function cancelMessageFile(id: string) {
  await del(route + '/' + encodeURIComponent(id));
}

function sendBytes(id: string, file: File, progress: (fraction: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    xhr.open('PUT', route + '/' + encodeURIComponent(id));
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = e => { if (e.lengthComputable) progress(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = 'Could not upload the file. Try again.';
      try { message = JSON.parse(xhr.responseText).error || message; } catch { /* Interrupted responses may be empty. */ }
      reject(new Error(message));
    };
    xhr.onerror = () => reject(new Error('Connection lost. Retry the upload.'));
    xhr.onabort = () => reject(new DOMException('Upload canceled.', 'AbortError'));
    xhr.onloadend = () => signal.removeEventListener('abort', abort);
    signal.addEventListener('abort', abort, { once: true });
    xhr.send(file);
  });
}

export async function uploadMessageFile(roomId: string, file: File, onProgress: (fraction: number) => void, signal: AbortSignal, me: string): Promise<ChatFile> {
  signal.throwIfAborted();
  if (!file.size) throw new Error('The file is empty. Choose another file.');
  if (file.size > MAX_MESSAGE_BYTES) throw new Error('Choose a file up to 40 MB.');
  // MediaRecorder appends a codec parameter. Some phone pickers omit the MIME type.
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const mime = file.type.split(';')[0].toLowerCase();
  const type = !mime || mime === 'application/octet-stream' || mime === 'audio/x-m4a' || mime === 'audio/x-wav'
    ? MESSAGE_TYPES[ext] : mime;
  if (!Object.values(MESSAGE_TYPES).includes(type)) throw new Error('Choose a photo, recording, PDF, document or spreadsheet.');
  const info = { name: file.name, size: file.size, type };
  const response = await fetch(route, {
    method: 'POST', credentials: 'same-origin', signal,
    headers: { 'Content-Type': 'application/json', 'X-Message-User': me },
    body: JSON.stringify({ roomId, ...info }),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new Error(error.error || 'Could not start the upload. Try again.');
  }
  const plan: MessageUploadPlan = await response.json();
  const progress = (fraction: number) => onProgress(Math.min(fraction, 0.99));
  try {
    signal.throwIfAborted();
    if (plan.mode === 'direct') {
      const { put } = await import('@vercel/blob/client');
      signal.throwIfAborted();
      await put(plan.pathname, file, {
        access: 'private', token: plan.clientToken, contentType: type, abortSignal: signal,
        onUploadProgress: event => progress(event.percentage / 100),
      });
      signal.throwIfAborted();
      await post(route + '/' + plan.id + '/complete');
    } else {
      await sendBytes(plan.id, file, progress, signal);
    }
    signal.throwIfAborted();
    onProgress(1);
    return { id: plan.id, ...info };
  } catch (error) {
    // DB cleanup also expires unposted uploads if connectivity was lost.
    void cancelMessageFile(plan.id).catch(() => undefined);
    throw error;
  }
}

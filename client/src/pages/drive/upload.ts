// Files uploads (docs/features/files.md, FIL-020..024): ask the server how to send each file, then send it:
// through the server (up to 4 MB) with an XHR so the progress bar moves, or straight to private Vercel Blob with
// the one-file token the server handed out (big PDFs and videos), then tell the server it has arrived.
import { post, del } from '@/lib/api';
import type { DriveUploadPlan } from '@shared/drive';

const TYPES: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', csv: 'text/csv', zip: 'application/zip', dwg: 'application/acad',
};

export function contentTypeOf(file: File) {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return TYPES[ext] ?? 'application/octet-stream';
}

function sendThroughServer(url: string, file: File, onProgress: (fraction: number) => void, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve();
      let message = `Upload failed (${xhr.status}).`;
      try { message = JSON.parse(xhr.responseText).error ?? message; } catch { /* keep the status */ }
      reject(new Error(message));
    };
    xhr.onerror = () => reject(new Error('The connection dropped. Please try again.'));
    xhr.onabort = () => reject(new DOMException('Cancelled', 'AbortError'));
    signal.addEventListener('abort', () => xhr.abort());
    xhr.send(file);
  });
}

/** Uploads one file into a place in Files. */
export async function uploadFile(at: string, file: File, onProgress: (fraction: number) => void, signal: AbortSignal) {
  const contentType = contentTypeOf(file);
  const plan = await post<DriveUploadPlan>('/api/drive/uploads', { at, name: file.name, size: file.size, contentType });
  try {
    if (plan.mode === 'direct') {
      const { put } = await import('@vercel/blob/client');
      await put(plan.pathname, file, {
        access: 'private', token: plan.clientToken, contentType, multipart: file.size > 64 * 1024 * 1024, abortSignal: signal,
        onUploadProgress: (e) => onProgress(e.percentage / 100),
      });
      await post(plan.completeUrl);
    } else {
      await sendThroughServer(plan.url, file, onProgress, signal);
    }
    onProgress(1);
  } catch (err) {
    await del(`/api/drive/uploads/${plan.id}`).catch(() => undefined);
    throw err;
  }
}

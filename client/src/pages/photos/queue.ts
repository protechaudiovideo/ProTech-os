// The upload queue (PHO-012..014): photos taken on site wait here, in IndexedDB, until they are uploaded, so a
// dropped signal or a closed app loses nothing. One photo uploads at a time with progress; network and server
// errors retry by themselves (sooner when the phone is back online); a refused photo stays with its reason until
// it is retried or removed. Each photo has a clientId, so a retry never stores it twice on the server.
import { useSyncExternalStore } from 'react';
import { frameHeader, isVideoType, VIDEO_PART_BYTES, type PhotoView } from '@shared/photos';
import { ApiError } from '@/lib/api';
import { queryClient } from '@/lib/queryClient';
import { preparePhoto, type PreparedPhoto, type CaptureDetails } from './prepare';

export type QueueStatus = 'preparing' | 'waiting' | 'uploading' | 'failed';
export interface QueueItem {
  id: string;
  jobId: string | null; customerId: string | null; label: string;
  status: QueueStatus; progress: number; error: string | null; attempts: number; nextAt: number;
  capture?: CaptureDetails;
  file: File | null; prepared: PreparedPhoto | null; createdAt: number;
}
// Some WebKit sessions support IndexedDB but reject File and Blob values.
// In that case keep the source bytes and re-create the smaller copies on reopen.
interface SourceBytes { data: ArrayBuffer; name: string; type: string; lastModified: number; poster?: ArrayBuffer }
type Stored = Omit<QueueItem, 'status' | 'progress' | 'nextAt'> & { retryOnOpen?: boolean; source?: SourceBytes };
const fallbackSources = new WeakMap<QueueItem, SourceBytes>();

const DB = 'protech-photos';
const STORE = 'uploads';
let items: QueueItem[] = [];
const listeners = new Set<() => void>();
const uploadedListeners = new Set<(p: PhotoView, clientId: string) => void>();
let started = false;
let running = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  items = [...items];
  for (const l of listeners) l();
}

// ---------- IndexedDB (best effort: private windows and old browsers keep the queue in memory only) ----------

let dbPromise: Promise<IDBDatabase | null> | null = null;
function idb(): Promise<IDBDatabase | null> {
  dbPromise ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  return dbPromise;
}

async function tx(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<unknown> {
  const db = await idb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req ? req.result : undefined);
      t.onerror = () => resolve(undefined);
      t.onabort = () => resolve(undefined);
    } catch {
      resolve(undefined);
    }
  });
}

const save = async (i: QueueItem) => {
  const { id, jobId, customerId, label, error, attempts, file, prepared, createdAt, capture } = i;
  const row: Stored = { retryOnOpen: i.status === 'waiting', id, jobId, customerId, label, error, attempts, capture, file: prepared ? null : file, prepared, createdAt };
  let source = fallbackSources.get(i);
  if (!source) {
    const key = await tx('readwrite', (s) => s.put(row));
    if (key === id || !capture || !file || !await idb()) return;
    try {
      source = { data: await file.arrayBuffer(), name: file.name, type: file.type, lastModified: file.lastModified,
        poster: await capture.poster?.arrayBuffer() };
    } catch { return; }
    fallbackSources.set(i, source);
  }
  if (!items.includes(i)) return;
  row.file = null;
  row.prepared = null;
  row.source = source;
  if (capture) row.capture = { ...capture, poster: undefined };
  await tx('readwrite', (s) => s.put(row));
};
const forget = (id: string) => tx('readwrite', (s) => s.delete(id));

// ---------- Public API ----------

export function startQueue() {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => retryAll());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pump(); });
  void (async () => {
    const rows = ((await tx('readonly', (s) => s.getAll())) as Stored[] | undefined) ?? [];
    for (const r of rows.sort((a, b) => a.createdAt - b.createdAt)) {
      if (items.some((x) => x.id === r.id)) continue;
      const { source, retryOnOpen, ...stored } = r;
      const status = r.error && !retryOnOpen ? 'failed' : r.prepared ? 'waiting' : 'preparing';
      const item: QueueItem = { ...stored, status, progress: 0, nextAt: 0 };
      if (source) {
        item.file = new File([source.data], source.name, { type: source.type, lastModified: source.lastModified });
        if (source.poster && item.capture) item.capture.poster = new Blob([source.poster], { type: 'image/jpeg' });
        fallbackSources.set(item, source);
      }
      items.push(item);
    }
    emit();
    for (const i of items.filter((x) => x.status === 'preparing' && x.file)) void prepare(i);
    pump();
  })();
}

/** Adds photos for a job (or a customer with no job). They are resized here, then uploaded in order. */
export function addPhotos(files: File[], target: { jobId: string | null; customerId: string | null; label: string }, capture?: CaptureDetails) {
  return queuePhotos(files, target, capture).length;
}

/** Queue ids allow a job question to wait for exactly its own offline attachments. */
export function queuePhotos(files: File[], target: { jobId: string | null; customerId: string | null; label: string }, capture?: CaptureDetails) {
  startQueue();
  const added: QueueItem[] = files.map((file) => ({
    id: crypto.randomUUID(), ...target, capture, status: 'preparing', progress: 0, error: null, attempts: 0, nextAt: 0, file, prepared: null, createdAt: Date.now(),
  }));
  items.push(...added);
  emit();
  void (async () => {
    // One at a time: decoding several 12-megapixel photos at once can run a phone out of memory.
    for (const i of added) { await save(i); await prepare(i); }
  })();
  return added.map((i) => i.id);
}

export function retry(id: string) {
  const i = items.find((x) => x.id === id);
  if (!i) return;
  if (!i.prepared && i.file) { i.status = 'preparing'; i.error = null; emit(); void prepare(i); return; }
  i.status = 'waiting'; i.error = null; i.nextAt = 0; emit();
  void save(i);
  pump();
}

export function retryAll() {
  for (const i of items) if (i.status === 'waiting') i.nextAt = 0;
  emit();
  pump();
}

export async function remove(id: string) {
  const item = items.find(x => x.id === id);
  items = items.filter((x) => x.id !== id);
  emit();
  await forget(id);
  if (item?.prepared && stagedVideo(item.prepared)) {
    // Offline removals are covered by the daily staging cleanup.
    void request('DELETE', `/api/photos/video/${id}`).catch(() => {});
  }
}

export function onUploaded(fn: (p: PhotoView, clientId: string) => void) {
  uploadedListeners.add(fn);
  return () => { uploadedListeners.delete(fn); };
}

const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function useUploadQueue(): QueueItem[] {
  return useSyncExternalStore(subscribe, () => items, () => items);
}

// ---------- Work ----------

async function prepare(i: QueueItem) {
  try {
    i.prepared = await preparePhoto(i.file!, i.capture);
    i.file = null;
    i.status = 'waiting';
    i.error = null;
  } catch (err) {
    i.status = 'failed';
    i.error = err instanceof Error ? err.message : 'This photo could not be read.';
  }
  emit();
  if (items.includes(i)) await save(i);
  pump();
}

function pump() {
  if (running) return;
  if (timer) { clearTimeout(timer); timer = null; }
  const now = Date.now();
  const next = items.find((x) => x.status === 'waiting' && x.nextAt <= now);
  if (!next) {
    const later = items.filter((x) => x.status === 'waiting').map((x) => x.nextAt).sort((a, b) => a - b)[0];
    if (later) timer = setTimeout(pump, Math.max(1000, later - now));
    return;
  }
  running = true;
  void upload(next).finally(() => { running = false; pump(); });
}

function stagedVideo(p: PreparedPhoto) {
  return isVideoType(p.original.type) && p.original.size > VIDEO_PART_BYTES;
}

function body(i: QueueItem): Blob {
  const p = i.prepared!;
  const video = stagedVideo(p) ? { size: p.original.size, type: p.original.type } : undefined;
  const parts = [
    ...(video ? [] : [{ name: 'original' as const, blob: p.original }]),
    ...(p.display ? [{ name: 'display' as const, blob: p.display }] : []),
    ...(p.annotated ? [{ name: 'annotated' as const, blob: p.annotated }] : []),
    ...(p.thumbnail ? [{ name: 'thumbnail' as const, blob: p.thumbnail }] : []),
  ];
  const meta = {
    video, caption: i.capture?.caption || undefined, markup: i.capture?.markup, durationMs: i.capture?.durationMs,
    clientId: i.id, jobId: i.jobId, customerId: i.customerId, takenAt: p.takenAt, lat: p.lat, lng: p.lng, filename: p.filename,
    parts: parts.map((x) => ({ name: x.name, type: x.blob.type || 'image/jpeg', size: x.blob.size })),
  };
  return new Blob([frameHeader(meta) as BlobPart, ...parts.map((x) => x.blob)], { type: 'application/octet-stream' });
}

interface UploadResponse { error?: string; photo?: PhotoView; received?: number[] }

function request(method: string, url: string, data?: Blob, progress?: (sent: number) => void): Promise<UploadResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.withCredentials = true;
    xhr.timeout = 120_000;
    if (data) xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.upload.onprogress = e => progress?.(e.loaded);
    xhr.onerror = () => reject(new ApiError(0, navigator.onLine === false ? 'Waiting for signal' : 'No connection. Trying again soon.'));
    xhr.ontimeout = () => reject(new ApiError(408, 'The upload timed out. Trying again soon.'));
    xhr.onload = () => {
      let result: UploadResponse = {};
      try { result = JSON.parse(xhr.responseText); } catch { /* 204 or a proxy error */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(result);
      else reject(new ApiError(xhr.status, result.error ?? `Upload refused (${xhr.status}).`));
    };
    xhr.send(data);
  });
}

async function send(i: QueueItem): Promise<PhotoView | undefined> {
  const p = i.prepared!;
  const frame = body(i);
  const total = frame.size + (stagedVideo(p) ? p.original.size : 0);
  let sent = 0;
  const progress = (bytes: number) => { i.progress = (sent + bytes) / total; emit(); };
  if (stagedVideo(p)) {
    const url = `/api/photos/video/${i.id}`;
    const { received, photo } = await request('GET', url);
    if (photo) return photo;
    const done = new Set(received);
    for (let index = 0; sent < p.original.size; index++) {
      if (!items.includes(i)) return;
      const part = p.original.slice(sent, sent + VIDEO_PART_BYTES);
      if (!done.has(index)) await request('PUT', `${url}/${index}`, part, progress);
      sent += part.size;
      progress(0);
    }
  }
  if (!items.includes(i)) return;
  return (await request('POST', '/api/photos/upload', frame, progress)).photo;
}

async function upload(i: QueueItem) {
  i.status = 'uploading'; i.progress = 0; emit();
  let photo: PhotoView | undefined;
  try {
    photo = await send(i);
    if (!items.includes(i)) return;
    if (!photo) throw new ApiError(503, 'The upload was not confirmed. Trying again soon.');
  } catch (err) {
    if (!items.includes(i)) return;
    const status = err instanceof ApiError ? err.status : 0;
    i.error = status === 401 ? 'Signed out. Sign in again, then retry.' :
      err instanceof Error ? err.message : 'The upload failed.';
    if (status >= 500 || status === 408 || status === 429 || status === 0) {
      i.attempts += 1;
      i.status = 'waiting';
      i.nextAt = Date.now() + Math.min(5 * 60_000, 5_000 * 2 ** Math.min(i.attempts - 1, 6));
    } else i.status = 'failed';
    emit();
    await save(i);
    return;
  }
  items = items.filter(x => x !== i);
  emit();
  await forget(i.id);
  void queryClient.invalidateQueries({ predicate: q => String(q.queryKey[0]).startsWith('/api/photos') });
  for (const listener of uploadedListeners) listener(photo, i.id);
}

// The upload queue (PHO-012..014): photos taken on site wait here, in IndexedDB, until they are uploaded, so a
// dropped signal or a closed app loses nothing. One photo uploads at a time with progress; network and server
// errors retry by themselves (sooner when the phone is back online); a refused photo stays with its reason until
// it is retried or removed. Each photo has a clientId, so a retry never stores it twice on the server.
import { useSyncExternalStore } from 'react';
import { frameHeader, type PhotoView } from '@shared/photos';
import { queryClient } from '@/lib/queryClient';
import { preparePhoto, type PreparedPhoto } from './prepare';

export type QueueStatus = 'preparing' | 'waiting' | 'uploading' | 'failed';
export interface QueueItem {
  id: string;
  jobId: string | null; customerId: string | null; label: string;
  status: QueueStatus; progress: number; error: string | null; attempts: number; nextAt: number;
  file: File | null; prepared: PreparedPhoto | null; createdAt: number;
}
type Stored = Omit<QueueItem, 'status' | 'progress' | 'nextAt'>;

const DB = 'protech-photos';
const STORE = 'uploads';
let items: QueueItem[] = [];
const listeners = new Set<() => void>();
const uploadedListeners = new Set<(p: PhotoView) => void>();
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

const save = (i: QueueItem) => {
  const { id, jobId, customerId, label, error, attempts, file, prepared, createdAt } = i;
  const row: Stored = { id, jobId, customerId, label, error, attempts, file: prepared ? null : file, prepared, createdAt };
  return tx('readwrite', (s) => s.put(row));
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
      items.push({ ...r, status: r.prepared ? (r.error ? 'failed' : 'waiting') : 'preparing', progress: 0, nextAt: 0 });
    }
    emit();
    for (const i of items.filter((x) => x.status === 'preparing' && x.file)) void prepare(i);
    pump();
  })();
}

/** Adds photos for a job (or a customer with no job). They are resized here, then uploaded in order. */
export function addPhotos(files: File[], target: { jobId: string | null; customerId: string | null; label: string }) {
  startQueue();
  const added: QueueItem[] = files.map((file) => ({
    id: crypto.randomUUID(), ...target, status: 'preparing', progress: 0, error: null, attempts: 0, nextAt: 0, file, prepared: null, createdAt: Date.now(),
  }));
  items.push(...added);
  emit();
  void (async () => {
    // One at a time: decoding several 12-megapixel photos at once can run a phone out of memory.
    for (const i of added) { await save(i); await prepare(i); }
  })();
  return added.length;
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
  items = items.filter((x) => x.id !== id);
  emit();
  await forget(id);
}

export function onUploaded(fn: (p: PhotoView) => void) {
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
    i.prepared = await preparePhoto(i.file!);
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

function body(i: QueueItem): Blob {
  const p = i.prepared!;
  const parts = [
    { name: 'original' as const, blob: p.original },
    ...(p.display ? [{ name: 'display' as const, blob: p.display }] : []),
    ...(p.thumbnail ? [{ name: 'thumbnail' as const, blob: p.thumbnail }] : []),
  ];
  const meta = {
    clientId: i.id, jobId: i.jobId, customerId: i.customerId, takenAt: p.takenAt, lat: p.lat, lng: p.lng, filename: p.filename,
    parts: parts.map((x) => ({ name: x.name, type: x.blob.type || 'image/jpeg', size: x.blob.size })),
  };
  return new Blob([frameHeader(meta) as BlobPart, ...parts.map((x) => x.blob)], { type: 'application/octet-stream' });
}

function upload(i: QueueItem): Promise<void> {
  i.status = 'uploading'; i.progress = 0; emit();
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/photos/upload');
    xhr.withCredentials = true;
    xhr.timeout = 120_000;
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) { i.progress = e.loaded / e.total; emit(); } };
    const later = (msg: string) => {
      i.attempts += 1;
      i.status = 'waiting';
      i.error = msg;
      i.nextAt = Date.now() + Math.min(5 * 60_000, 5_000 * 2 ** Math.min(i.attempts - 1, 6));
      emit();
      void save(i);
      resolve();
    };
    xhr.onerror = () => later(navigator.onLine === false ? 'Waiting for signal' : 'No connection. Trying again soon.');
    xhr.ontimeout = () => later('The upload timed out. Trying again soon.');
    xhr.onload = async () => {
      let data: { error?: string; photo?: PhotoView } = {};
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        items = items.filter((x) => x !== i);
        emit();
        await forget(i.id);
        void queryClient.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith('/api/photos') });
        if (data.photo) for (const l of uploadedListeners) l(data.photo);
        resolve();
        return;
      }
      if (xhr.status >= 500 || xhr.status === 408 || xhr.status === 429 || xhr.status === 0) return later(data.error ?? 'The server is busy. Trying again soon.');
      i.status = 'failed';
      i.error = xhr.status === 401 ? 'Signed out. Sign in again, then retry.' : (data.error ?? `Upload refused (${xhr.status}).`);
      emit();
      void save(i);
      resolve();
    };
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.send(body(i));
  });
}

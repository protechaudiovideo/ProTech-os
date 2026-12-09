import type { ApiErrorBody } from '@shared/proposals/commands';

/** Error thrown for any non-2xx API response. Messages come from the server and are user-safe. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public issues: { path: string; message: string }[] = [],
    public currentRevision?: number,
    public retryable?: boolean,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
  get isConflict() {
    return this.status === 409;
  }
  get isUnauthenticated() {
    return this.status === 401;
  }
}

export interface ApiOptions {
  method?: string;
  body?: unknown;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

let onUnauthenticated: (() => void) | null = null;
export function setUnauthenticatedHandler(fn: () => void) {
  onUnauthenticated = fn;
}

/**
 * Fieldline's API runs under /api/proposals in ProTech OS; callers keep Fieldline's /api/... paths (including
 * Fieldline's own /api/proposals/<snapshot> routes, which become /api/proposals/proposals/<snapshot>).
 */
export function apiUrl(path: string): string {
  return path.startsWith('/api/') ? `/api/proposals/${path.slice(5)}` : path;
}

export async function apiFetch<T = unknown>(path: string, opts: ApiOptions = {}): Promise<T> {
  const isForm = typeof FormData !== 'undefined' && opts.body instanceof FormData;
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        ...(opts.body !== undefined && !isForm ? { 'Content-Type': 'application/json' } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : isForm ? (opts.body as FormData) : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ApiError(0, 'network_error', 'ProTech OS could not reach the server. Check your connection and try again.', [], undefined, true);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const err = (data as ApiErrorBody | null)?.error;
    if (res.status === 401 && onUnauthenticated && !path.startsWith('/api/auth/')) onUnauthenticated();
    const { code, message, issues, currentRevision, retryable, ...extra } = (err ?? {}) as ApiErrorBody['error'] & Record<string, unknown>;
    throw new ApiError(
      res.status,
      code ?? `http_${res.status}`,
      message ?? `The server responded with ${res.status}.`,
      issues ?? [],
      currentRevision,
      retryable,
      extra,
    );
  }
  return data as T;
}

/** Stable per-operation request ID for retry-safe writes. */
export function newRequestId(prefix = 'ui'): string {
  const rand = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${rand}`;
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return 'Something went wrong.';
}

/** Triggers a browser download of a Blob. */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Downloads an authenticated API response as a file (uses Content-Disposition filename when present). */
export async function downloadFromApi(path: string, fallbackName: string) {
  const res = await fetch(apiUrl(path), { credentials: 'same-origin' });
  if (!res.ok) {
    let msg = `Download failed (${res.status}).`;
    try {
      msg = ((await res.json()) as ApiErrorBody).error.message;
    } catch {
      /* keep default */
    }
    throw new ApiError(res.status, 'download_failed', msg);
  }
  const cd = res.headers.get('content-disposition') ?? '';
  const m = /filename="([^"]+)"/.exec(cd);
  downloadBlob(await res.blob(), m ? m[1] : fallbackName);
}

// Mission Control's calls to its API (the app used an Orval-generated client). Errors keep the status and the body,
// because the inbox needs both (401/403 states, the sync rate-limit countdown, a closed question's 404).
export class McError extends Error {
  constructor(public status: number, public data: Record<string, unknown> | null) {
    super(typeof data?.error === 'string' ? data.error : `Request failed (${status})`);
  }
}

export async function mcFetch<T>(method: 'GET' | 'POST', url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) throw new McError(res.status, data && typeof data === 'object' ? (data as Record<string, unknown>) : null);
  return data as T;
}

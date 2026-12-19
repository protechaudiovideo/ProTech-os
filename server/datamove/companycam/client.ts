// CompanyCam read-only client for the move (docs/features/companycam-move.md CCM-001..). CompanyCam's Core API v2
// (https://companycam.readme.io, "legacy": CompanyCam says it is replaced by public_api/v1 and supported into 2027):
//   - Authorization: Bearer <access token> (made at app.companycam.com/access_tokens; Pro, Premium and Elite plans);
//   - GET 240 calls a minute per token; over it, 429 with Retry-After (seconds) and X-RateLimit-Limit / -Remaining /
//     -Reset (unix time) headers;
//   - lists: `page` + `per_page` (default 50, max 100) offset pages, and for photos also cursor pages (`after` from
//     the X-Next-Cursor header, X-Has-Next "true"/"false").
// Only GET (and HEAD/Range GET for image sizes) is ever sent. The token only goes to the API host: image files are
// read from CompanyCam's image links (static.companycam.com) without it. Nothing here logs the token or a URL with
// a secret in it.
import { createHash } from 'node:crypto';
import { env } from '../../env';

export const API_BASE_DEFAULT = 'https://api.companycam.com/v2';
export const PER_PAGE = 100;

export type CcFetch = (url: string, init?: RequestInit) => Promise<Response>;

/** Knobs the tests turn (no real waiting, no pacing). */
export const tuning = {
  /** Paced under CompanyCam's 240 GET a minute, leaving room for Ben's own use of CompanyCam. */
  perMinute: 200,
  maxDownloadBytes: 80 * 1024 * 1024,
  apiTimeoutMs: 30_000,
  downloadTimeoutMs: 90_000,
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  now: () => Date.now(),
};

let fetchOverride: CcFetch | null = null;
let fakeLoader: (() => CcFetch) | null = null;
/** Tests: answer every CompanyCam call with a fake. */
export function setCompanyCamFetch(f: CcFetch | null) {
  fetchOverride = f;
}
/** The in-process fake for local runs and the browser tests (COMPANYCAM_FAKE=1, never in production). */
export function registerFakeLoader(load: () => CcFetch) {
  fakeLoader = load;
}
export const fakeCompanyCamEnabled = () => env().COMPANYCAM_FAKE === '1' && env().NODE_ENV !== 'production';

function transport(): CcFetch {
  if (fetchOverride) return fetchOverride;
  if (fakeCompanyCamEnabled() && fakeLoader) return fakeLoader();
  return (url, init) => fetch(url, init);
}

export function apiBase(): string {
  return (env().COMPANYCAM_API_BASE?.trim() || API_BASE_DEFAULT).replace(/\/+$/, '');
}

// ---------------------------------------------------------------------------------------------------------------
// Shapes (only what the move reads; CompanyCam sends more, which is ignored)
// ---------------------------------------------------------------------------------------------------------------

export interface CcAddress {
  street_address_1?: string | null; street_address_2?: string | null; city?: string | null; state?: string | null; postal_code?: string | null; country?: string | null;
}
export interface CcProject {
  id: string; name?: string | null; status?: string | null; archived?: boolean | null; address?: CcAddress | null;
  primary_contact?: { name?: string | null; email?: string | null; phone_number?: string | null } | null;
  created_at?: number | null; updated_at?: number | null; project_url?: string | null;
}
export interface CcImageUri { type: string; uri?: string | null; url?: string | null }
export interface CcPhoto {
  id: string; company_id?: string | null; creator_id?: string | null; creator_type?: string | null; creator_name?: string | null; project_id?: string | null;
  processing_status?: string | null; status?: string | null; coordinates?: { lat?: number | null; lon?: number | null } | null;
  uris?: CcImageUri[] | null; hash?: string | null; description?: unknown; internal?: boolean | null; photo_url?: string | null;
  captured_at?: number | null; created_at?: number | null; updated_at?: number | null;
}
export interface CcComment { id: string; creator_name?: string | null; content?: string | null; created_at?: number | null; status?: string | null }
export interface CcTag { id: string; display_value?: string | null; value?: string | null }
export interface CcUser { id: string; email_address?: string | null; first_name?: string | null; last_name?: string | null; status?: string | null }
export interface CcCompany { id: string; name?: string | null }

export interface CcPage<T> { items: T[]; next: string | null }

// ---------------------------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------------------------

export class CompanyCamError extends Error {
  constructor(message: string, public status: number | null = null) {
    super(message);
  }
}
/** CompanyCam asked to wait longer than this call has left: the run continues on the next call. */
export class CompanyCamRateLimited extends CompanyCamError {
  constructor(public waitMs: number) {
    super(`CompanyCam asked to slow down for ${Math.ceil(waitMs / 1000)} s.`, 429);
  }
}
export class CompanyCamAuthError extends CompanyCamError {
  constructor(status: number) {
    super('CompanyCam did not accept the access token (401). Paste a new one on Admin → Integrations → CompanyCam.', status);
  }
}

/** Retry-After as seconds or an HTTP date; null when absent or unreadable. */
export function retryAfterMs(h: string | null, now = tuning.now()): number | null {
  if (!h) return null;
  const s = Number(h);
  if (Number.isFinite(s)) return Math.max(0, s * 1000);
  const d = Date.parse(h);
  return Number.isNaN(d) ? null : Math.max(0, d - now);
}

function query(q: Record<string, string | number | Array<string | number> | null | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(q)) {
    if (v === null || v === undefined || v === '') continue;
    // Arrays the Rails way (`tag_ids[]=1`); the docs list them as arrays without saying how to send them.
    if (Array.isArray(v)) for (const x of v) parts.push(`${encodeURIComponent(k)}[]=${encodeURIComponent(String(x))}`);
    else parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/** A cursor that is really an offset page (when CompanyCam sends no X-Next-Cursor header). */
const PAGE_CURSOR = /^page:(\d+)$/;

// ---------------------------------------------------------------------------------------------------------------
// The client
// ---------------------------------------------------------------------------------------------------------------

export class CompanyCamClient {
  /** API calls made (counted for the run). */
  calls = 0;
  downloads = 0;
  rateLimited = 0;
  private nextSlot = 0;
  private readonly base: string;
  private readonly f: CcFetch;

  constructor(private readonly token: string, private readonly opts: { base?: string; deadline?: number; strictOriginals?: boolean } = {}) {
    this.base = (opts.base ?? apiBase()).replace(/\/+$/, '');
    this.f = transport();
  }

  /** Spaces calls out so the run stays under the per-minute limit, shared by every parallel worker. */
  private async pace() {
    const interval = tuning.perMinute > 0 ? 60_000 / tuning.perMinute : 0;
    const now = tuning.now();
    const at = Math.max(now, this.nextSlot);
    this.nextSlot = at + interval;
    if (at > now) await tuning.sleep(at - now);
  }

  /** Waits, or gives up when the wait would run past this call's time (the next call continues). */
  private async backoff(waitMs: number) {
    const deadline = this.opts.deadline;
    if (deadline && tuning.now() + waitMs > deadline) throw new CompanyCamRateLimited(waitMs);
    this.nextSlot = Math.max(this.nextSlot, tuning.now() + waitMs); // every worker waits, not just this one
    await tuning.sleep(waitMs);
  }

  private timeout(maxMs: number) {
    if (!this.opts.strictOriginals || this.opts.deadline == null) return AbortSignal.timeout(maxMs);
    const remaining = this.opts.deadline - tuning.now();
    if (remaining <= 0) throw new CompanyCamError('CompanyCam check ran out of time.');
    return AbortSignal.timeout(Math.min(maxMs, remaining));
  }

  private async request(path: string, attempt = 0): Promise<Response> {
    await this.pace();
    this.calls++;
    let res: Response;
    try {
      res = await this.f(`${this.base}${path}`, {
        method: 'GET', redirect: 'error',
        headers: { Authorization: `Bearer ${this.token}`, Accept: 'application/json' },
        signal: this.timeout(tuning.apiTimeoutMs),
      });
    } catch (err) {
      if (attempt >= 3) throw new CompanyCamError(`CompanyCam could not be reached (${err instanceof Error ? err.name : 'network error'}).`);
      await this.backoff(1000 * 2 ** attempt);
      return this.request(path, attempt + 1);
    }
    if (res.status === 401) throw new CompanyCamAuthError(401);
    if (res.status === 403) throw new CompanyCamError(`CompanyCam refused ${path.split('?')[0]} (403): the token's CompanyCam user may not see it.`, 403);
    if (res.status === 429) {
      this.rateLimited++;
      if (attempt >= 6) throw new CompanyCamRateLimited(retryAfterMs(res.headers.get('retry-after')) ?? 60_000);
      await this.backoff(retryAfterMs(res.headers.get('retry-after')) ?? Math.min(60_000, 2000 * 2 ** attempt));
      return this.request(path, attempt + 1);
    }
    if (res.status >= 500) {
      if (attempt >= 3) throw new CompanyCamError(`CompanyCam answered ${res.status}.`, res.status);
      await this.backoff(1000 * 2 ** attempt);
      return this.request(path, attempt + 1);
    }
    if (!res.ok) throw new CompanyCamError(`CompanyCam answered ${res.status} for ${path.split('?')[0]}.`, res.status);
    // Close to the limit: wait for the window to reset rather than be refused.
    const remaining = Number(res.headers.get('x-ratelimit-remaining'));
    const reset = Number(res.headers.get('x-ratelimit-reset'));
    if (res.headers.get('x-ratelimit-remaining') !== null && remaining <= 1 && Number.isFinite(reset) && reset > 0) {
      this.nextSlot = Math.max(this.nextSlot, Math.min(reset * 1000, tuning.now() + 60_000));
    }
    return res;
  }

  async get<T>(path: string): Promise<{ data: T; headers: Headers }> {
    const res = await this.request(path);
    return { data: (await res.json()) as T, headers: res.headers };
  }

  /** An offset-paged list (`page`, `per_page`): the list ends on a short page. */
  private async offsetPage<T>(path: string, page: number, extra: Record<string, string> = {}): Promise<T[]> {
    const { data } = await this.get<T[]>(`${path}${query({ ...extra, page, per_page: PER_PAGE })}`);
    return Array.isArray(data) ? data : [];
  }

  /**
   * A cursor-paged photo list. `cursor` null = the first page. Uses X-Next-Cursor; if CompanyCam sends no cursor
   * header at all, falls back to offset pages (the next cursor is then "page:N").
   */
  private async cursorPage<T>(path: string, cursor: string | null, extra: Record<string, string | string[]> = {}): Promise<CcPage<T>> {
    const pageMode = cursor ? PAGE_CURSOR.exec(cursor) : null;
    const q = pageMode ? { ...extra, page: Number(pageMode[1]), per_page: PER_PAGE } : { ...extra, per_page: PER_PAGE, after: cursor };
    const { data, headers } = await this.get<T[]>(`${path}${query(q)}`);
    const items = Array.isArray(data) ? data : [];
    const nextHeader = headers.get('x-next-cursor');
    const hasNext = headers.get('x-has-next');
    if (pageMode || nextHeader === null) {
      const page = pageMode ? Number(pageMode[1]) : 1;
      return { items, next: items.length >= PER_PAGE ? `page:${page + 1}` : null };
    }
    const more = hasNext !== null ? hasNext === 'true' : Boolean(nextHeader);
    return { items, next: more && nextHeader && items.length ? nextHeader : null };
  }

  company() { return this.get<CcCompany>('/company').then((r) => r.data); }
  currentUser() { return this.get<CcUser>('/users/current').then((r) => r.data); }
  users(page: number) { return this.offsetPage<CcUser>('/users', page); }
  tags(page: number) { return this.offsetPage<CcTag>('/tags', page); }
  /** v2 lists only active/deleted as filters. Recovery requests all statuses, then excludes deleted projects in the worker. */
  async projects(page: number, allStatuses = false) {
    const { data } = await this.get<CcProject[]>(`/projects${query({ status: allStatuses ? undefined : 'active', page, per_page: PER_PAGE })}`);
    if (!Array.isArray(data)) throw new CompanyCamError('CompanyCam returned an invalid project list.');
    return data;
  }
  projectPhotos(projectId: string, cursor: string | null) { return this.cursorPage<CcPhoto>(`/projects/${encodeURIComponent(projectId)}/photos`, cursor); }
  photosWithTag(tagId: string, cursor: string | null) { return this.cursorPage<CcPhoto>('/photos', cursor, { tag_ids: [tagId] }); }
  photo(id: string) { return this.get<CcPhoto>(`/photos/${encodeURIComponent(id)}`).then((r) => r.data); }

  async photoTags(id: string): Promise<CcTag[]> {
    const out: CcTag[] = [];
    for (let page = 1; page < 20; page++) {
      const items = await this.offsetPage<CcTag>(`/photos/${encodeURIComponent(id)}/tags`, page);
      out.push(...items);
      if (items.length < PER_PAGE) break;
    }
    return out;
  }

  async photoComments(id: string): Promise<CcComment[]> {
    const out: CcComment[] = [];
    for (let page = 1; page < 50; page++) {
      const items = await this.offsetPage<CcComment>(`/photos/${encodeURIComponent(id)}/comments`, page);
      out.push(...items);
      if (items.length < PER_PAGE) break;
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------------------
  // Image files (CompanyCam's image links; no token sent)
  // ---------------------------------------------------------------------------------------------------------

  private imageUrl(raw: string): string {
    let u: URL;
    try {
      u = new URL(raw);
    } catch {
      throw new CompanyCamError('CompanyCam sent an image link that is not a web address.');
    }
    if (u.protocol !== 'https:') throw new CompanyCamError('CompanyCam sent an image link that is not https.');
    if (this.opts.strictOriginals && (!['static.companycam.com', 'img.companycam.com'].includes(u.hostname) || u.port || u.username || u.password)) {
      throw new CompanyCamError('CompanyCam returned an unexpected image host.');
    }
    return u.toString();
  }

  /** Downloads one image into memory (one at a time per worker), refusing anything over the size cap. */
  async download(raw: string, attempt = 0): Promise<{ data: Buffer; contentType: string; md5: string }> {
    const url = this.imageUrl(raw);
    this.downloads++;
    let res: Response;
    try {
      res = await this.f(url, { method: 'GET', redirect: this.opts.strictOriginals ? 'error' : 'follow', signal: this.timeout(tuning.downloadTimeoutMs) });
    } catch (err) {
      if (attempt >= 2) throw new CompanyCamError(`The image could not be downloaded (${err instanceof Error ? err.name : 'network error'}).`);
      await this.backoff(1000 * 2 ** attempt);
      return this.download(raw, attempt + 1);
    }
    if (res.status === 429 || res.status >= 500) {
      if (res.status === 429) this.rateLimited++;
      if (attempt >= 3) throw new CompanyCamError(`CompanyCam's image server answered ${res.status}.`, res.status);
      await this.backoff(retryAfterMs(res.headers.get('retry-after')) ?? 1000 * 2 ** attempt);
      return this.download(raw, attempt + 1);
    }
    if (!res.ok) throw new CompanyCamError(`CompanyCam's image server answered ${res.status}.`, res.status);
    if (this.opts.strictOriginals && (res.redirected || res.status !== 200)) throw new CompanyCamError('Expected a complete original without redirects.');
    const declared = res.headers.get('content-length') === null ? null : Number(res.headers.get('content-length'));
    if (declared !== null && declared > tuning.maxDownloadBytes) throw new CompanyCamError(`The image is ${Math.round(declared / 1048576)} MB, over the ${Math.round(tuning.maxDownloadBytes / 1048576)} MB limit.`);
    const data = await readCapped(res, tuning.maxDownloadBytes);
    if (declared !== null && Number.isFinite(declared) && data.length !== declared) {
      throw new CompanyCamError(`The image download was cut short (${data.length} of ${declared} bytes).`);
    }
    const contentType = (res.headers.get('content-type') ?? '').split(';')[0]!.trim() || 'image/jpeg';
    return { data, contentType, md5: createHash('md5').update(data).digest('hex') };
  }

  /** An image's size without downloading it: HEAD, else a one-byte range read. Null when neither says. */
  async size(raw: string): Promise<number | null> {
    const url = this.imageUrl(raw);
    try {
      const head = await this.f(url, { method: 'HEAD', signal: this.timeout(tuning.apiTimeoutMs) });
      const n = Number(head.headers.get('content-length'));
      if (head.ok && Number.isFinite(n) && n > 0) return n;
      const range = await this.f(url, { method: 'GET', headers: { Range: 'bytes=0-0' }, signal: this.timeout(tuning.apiTimeoutMs) });
      const total = /\/(\d+)$/.exec(range.headers.get('content-range') ?? '')?.[1];
      await range.body?.cancel().catch(() => {});
      return total ? Number(total) : null;
    } catch {
      return null;
    }
  }
}

async function readCapped(res: Response, cap: number): Promise<Buffer> {
  if (!res.body) return Buffer.from(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new CompanyCamError(`The image is over the ${Math.round(cap / 1048576)} MB limit.`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

/** The image links of a photo by kind: CompanyCam's own sizes, so the server never resizes anything. */
export function renditions(p: Pick<CcPhoto, 'uris'>) {
  const list = (p.uris ?? []).map((u) => ({ type: String(u.type ?? '').toLowerCase(), url: u.url || u.uri || '' })).filter((u) => u.url);
  const find = (...types: string[]) => {
    for (const t of types) {
      const hit = list.find((u) => u.type === t);
      if (hit) return hit.url;
    }
    return null;
  };
  // A marked-up version, if CompanyCam lists one (the v2 docs show original / web / thumbnail; the annotated kinds
  // are named here as CompanyCam's app names them, and any other kind with "annotat" in it is taken too).
  const annotated = find('original_annotation', 'annotation', 'annotated', 'web_annotation', 'large_annotation')
    ?? list.find((u) => /annotat|markup/.test(u.type))?.url ?? null;
  return {
    original: find('original'),
    display: find('web', 'large', 'medium'),
    thumbnail: find('thumbnail', 'small', 'thumb'),
    annotated,
    kinds: list.map((u) => u.type),
  };
}

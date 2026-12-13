// A fake CompanyCam (Core API v2 as its documentation describes it) for the server tests and the browser tests
// (COMPANYCAM_FAKE=1, never in production). It answers in-process: projects and users in offset pages, photos in
// cursor pages (X-Next-Cursor / X-Has-Next), the tag filter, comments and tags per photo, image files with their
// sizes, and 429s with Retry-After when told to. It refuses anything but GET/HEAD, so a test proves the move only reads.
import { createHash } from 'node:crypto';
import type { CcFetch } from './client';

export interface FakePhoto {
  id: string; project_id: string; creator_id?: string; creator_name?: string; captured_at?: number; description?: string; status?: string;
  processing_status?: string; coordinates?: { lat: number; lon: number }; tags?: string[]; comments?: Array<{ id: string; creator_name: string; content: string; created_at: number }>;
  /** Image kinds listed (default original, web, thumbnail). */
  kinds?: string[]; internal?: boolean;
}
export interface FakeData {
  company: { id: string; name: string };
  me: { id: string; first_name: string; last_name: string };
  users: Array<{ id: string; first_name: string; last_name: string; email_address: string }>;
  projects: Array<{ id: string; name: string; status?: string; archived?: boolean; address?: Record<string, string>; primary_contact?: { name?: string; email?: string; phone_number?: string } }>;
  tags: Array<{ id: string; display_value: string }>;
  photos: FakePhoto[];
}

export const FAKE_TOKEN = 'cc-fake-token-0123456789abcdef';
const API = 'api.companycam.com';
const STATIC = 'static.companycam.com';

/** The bytes of one image: small, distinct per photo and kind. */
export function imageBytes(photoId: string, kind: string): Buffer {
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
  return Buffer.concat([head, Buffer.from(`companycam ${photoId} ${kind} `.repeat(kind === 'original' ? 40 : 8))]);
}

export class FakeCompanyCam {
  calls: string[] = [];
  /** Answer the next n API calls with 429 (Retry-After seconds). */
  throttle = { n: 0, retryAfter: 1 };
  /** Photo ids whose original download fails (status), for retries. */
  brokenOriginals = new Map<string, number>();
  /** Whether /photos honours tag_ids (CompanyCam's documented filter). */
  honoursTagFilter = true;
  /** Send X-Next-Cursor headers (false = only offset pages). */
  cursorHeaders = true;
  constructor(public data: FakeData, public token = FAKE_TOKEN) {}

  fetch: CcFetch = async (url, init) => {
    const u = new URL(url);
    const method = (init?.method ?? 'GET').toUpperCase();
    this.calls.push(`${method} ${u.host}${u.pathname}${u.search}`);
    if (method !== 'GET' && method !== 'HEAD') return json({ errors: ['read only'] }, 405);
    if (u.host === STATIC) return this.image(u, method, init);
    if (u.host !== API) return json({ errors: ['unknown host'] }, 404);
    const auth = new Headers(init?.headers).get('authorization');
    if (auth !== `Bearer ${this.token}`) return json({ errors: ['Unauthorized'] }, 401);
    if (this.throttle.n > 0) {
      this.throttle.n--;
      return new Response(JSON.stringify({ errors: ['Too many requests'] }), { status: 429, headers: { 'Retry-After': String(this.throttle.retryAfter), 'X-RateLimit-Limit': '240', 'X-RateLimit-Remaining': '0' } });
    }
    return this.api(u.pathname.replace(/^\/v2/, ''), u.searchParams);
  };

  private api(path: string, q: URLSearchParams): Response {
    const d = this.data;
    const offset = <T,>(list: T[]) => {
      const per = Math.min(100, Number(q.get('per_page') ?? 50));
      const page = Math.max(1, Number(q.get('page') ?? 1));
      return json(list.slice((page - 1) * per, page * per));
    };
    let m: RegExpExecArray | null;
    if (path === '/company') return json(d.company);
    if (path === '/users/current') return json(d.me);
    if (path === '/users') return offset(d.users);
    if (path === '/tags') return offset(d.tags);
    if (path === '/projects') return offset(d.projects.filter((p) => q.get('status') !== 'active' || (p.status ?? 'active') === 'active').map((p) => ({ status: 'active', archived: false, ...p })));
    if ((m = /^\/projects\/([^/]+)\/photos$/.exec(path))) {
      if (!d.projects.some((p) => p.id === m![1])) return json({ errors: ['Record not found'] }, 404);
      return this.cursor(d.photos.filter((p) => p.project_id === m![1]), q);
    }
    if (path === '/photos') {
      const tagIds = q.getAll('tag_ids[]');
      const names = d.tags.filter((t) => tagIds.includes(t.id)).map((t) => t.display_value);
      return this.cursor(this.honoursTagFilter && tagIds.length ? d.photos.filter((p) => (p.tags ?? []).some((t) => names.includes(t))) : d.photos, q);
    }
    if ((m = /^\/photos\/([^/]+)$/.exec(path))) {
      const p = d.photos.find((x) => x.id === m![1]);
      return p ? json(this.photo(p)) : json({ errors: ['Record not found'] }, 404);
    }
    if ((m = /^\/photos\/([^/]+)\/tags$/.exec(path))) {
      const p = d.photos.find((x) => x.id === m![1]);
      if (!p) return json({ errors: ['Record not found'] }, 404);
      return offset(d.tags.filter((t) => (p.tags ?? []).includes(t.display_value)).map((t) => ({ ...t, value: t.display_value.toLowerCase() })));
    }
    if ((m = /^\/photos\/([^/]+)\/comments$/.exec(path))) {
      const p = d.photos.find((x) => x.id === m![1]);
      if (!p) return json({ errors: ['Record not found'] }, 404);
      return offset((p.comments ?? []).map((c) => ({ ...c, status: 'active', commentable_id: p.id, commentable_type: 'Photo' })));
    }
    return json({ errors: ['Not found'] }, 404);
  }

  /** Newest first, like CompanyCam; `after` is an opaque cursor (here, base64 of the offset). */
  private cursor(list: FakePhoto[], q: URLSearchParams): Response {
    const sorted = [...list].sort((a, b) => (b.captured_at ?? 0) - (a.captured_at ?? 0) || a.id.localeCompare(b.id));
    const per = Math.min(100, Number(q.get('per_page') ?? 50));
    const page = q.get('page');
    const start = page ? (Number(page) - 1) * per : q.get('after') ? Number(Buffer.from(q.get('after')!, 'base64url').toString()) : 0;
    const items = sorted.slice(start, start + per).map((p) => this.photo(p));
    const more = start + per < sorted.length;
    const headers: Record<string, string> = this.cursorHeaders
      ? { 'X-Next-Cursor': more ? Buffer.from(String(start + per)).toString('base64url') : '', 'X-Has-Next': String(more) }
      : {};
    return json(items, 200, headers);
  }

  private photo(p: FakePhoto) {
    const kinds = p.kinds ?? ['original', 'web', 'thumbnail'];
    return {
      id: p.id, company_id: this.data.company.id, creator_id: p.creator_id ?? null, creator_type: 'User', creator_name: p.creator_name ?? null, project_id: p.project_id,
      processing_status: p.processing_status ?? 'processed', status: p.status ?? 'active', coordinates: p.coordinates ?? null,
      uris: kinds.map((k) => ({ type: k, uri: `https://${STATIC}/${p.id}/${k}.jpg`, url: `https://${STATIC}/${p.id}/${k}.jpg` })),
      hash: md5(imageBytes(p.id, 'original')), description: p.description ?? null, internal: p.internal ?? false,
      photo_url: `https://app.companycam.com/photos/${p.id}`, captured_at: p.captured_at ?? 1_700_000_000, created_at: (p.captured_at ?? 1_700_000_000) + 60, updated_at: (p.captured_at ?? 1_700_000_000) + 60,
    };
  }

  private image(u: URL, method: string, init?: RequestInit): Response {
    if (init && new Headers(init.headers).has('authorization')) return json({ errors: ['the token must not go to the image server'] }, 400);
    const [, id, file] = u.pathname.split('/');
    const kind = (file ?? '').replace(/\.jpg$/, '');
    const p = this.data.photos.find((x) => x.id === id);
    if (!p) return new Response('not found', { status: 404 });
    if (kind === 'original' && this.brokenOriginals.has(p.id)) return new Response('broken', { status: this.brokenOriginals.get(p.id)! });
    const body = imageBytes(p.id, kind);
    const headers = { 'Content-Type': 'image/jpeg', 'Content-Length': String(body.length) };
    if (method === 'HEAD') return new Response(null, { status: 200, headers });
    return new Response(new Uint8Array(body), { status: 200, headers });
  }
}

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');

/** A small company for local runs and the browser tests: three projects, a few photos each. */
export function demoData(): FakeData {
  const t = 1_765_000_000;
  return {
    company: { id: 'c-1', name: 'ProTech Audio & Video (fake CompanyCam)' },
    me: { id: 'u-1', first_name: 'Ben', last_name: 'Owner' },
    users: [{ id: 'u-1', first_name: 'Ben', last_name: 'Owner', email_address: 'admin@e2e.test' }, { id: 'u-2', first_name: 'Mike', last_name: 'Tech', email_address: 'mike@protech.test' }],
    tags: [{ id: 't-1', display_value: 'Rough-in' }, { id: 't-2', display_value: 'Finished' }],
    projects: [
      { id: 'p-1', name: 'Hartley Residence', address: { street_address_1: '12 Orchard Lane', city: 'Chadds Ford', state: 'PA', postal_code: '19317' }, primary_contact: { name: 'Dana Hartley', email: 'dana@hartley.test' } },
      { id: 'p-2', name: 'Lakeview Dental - Waiting room TV', address: { street_address_1: '400 Lake Rd', city: 'Media', state: 'PA', postal_code: '19063' } },
      { id: 'p-3', name: 'Mystery shed', archived: true },
    ],
    photos: [
      { id: 'ph-1', project_id: 'p-1', creator_id: 'u-2', creator_name: 'Mike Tech', captured_at: t, description: 'Rack before', tags: ['Rough-in'], coordinates: { lat: 39.87, lon: -75.54 }, comments: [{ id: 'cm-1', creator_name: 'Ben Owner', content: 'Label the patch panel', created_at: t + 100 }] },
      { id: 'ph-2', project_id: 'p-1', creator_id: 'u-2', creator_name: 'Mike Tech', captured_at: t - 100, kinds: ['original', 'web', 'thumbnail', 'original_annotation'] },
      { id: 'ph-3', project_id: 'p-2', creator_id: 'u-1', creator_name: 'Ben Owner', captured_at: t - 200, tags: ['Finished'] },
      { id: 'ph-4', project_id: 'p-3', creator_id: 'u-1', creator_name: 'Ben Owner', captured_at: t - 300 },
    ],
  };
}

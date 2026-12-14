// Restoring product manual PDFs from a zip (D-51 follow-up): how zip entries are matched to manual rows, and the
// routes that let an admin or manager send one PDF to exactly the storage key a missing manual's row points to.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import * as S from '@shared/schema/projects';
import {
  downloadAllNames, isRestorablePdfPath, looseManualKey, planManualRestore, type RestoreManual,
} from '@shared/projects/manual-restore';
import { resetProjectsApp } from '../../../server/projects';
import { forgetStoredManualFiles } from '../../../server/projects/manual-files';
import { getStorage, setStorage, type FileStorage } from '../../../server/platform/files';
import { agent, createUser, db, loggedIn, resetDb } from '../helpers';

const P = (p: string) => `/api/projects${p}`;
const PDF = Buffer.from('%PDF-1.4\n% restored manual\n');

class FakeBlob implements FileStorage {
  kind = 'blob' as const;
  objects = new Map<string, Buffer>();
  grants: Array<{ key: string; maxBytes: number }> = [];
  async put(key: string, data: Buffer) {
    if (this.objects.has(key)) throw new Error('exists');
    this.objects.set(key, data);
  }
  async get(key: string) { return this.objects.get(key) ?? null; }
  async delete(key: string) { this.objects.delete(key); }
  async exists(key: string) { return this.objects.has(key); }
  async size(key: string) { return this.objects.get(key)?.length ?? null; }
  async list(prefix: string) { return [...this.objects.keys()].filter((k) => k.startsWith(prefix)); }
  async grantUpload(key: string, opts: { maxBytes: number; validForMs: number }) {
    this.grants.push({ key, maxBytes: opts.maxBytes });
    return `vercel_blob_client_fake_${this.grants.length}`;
  }
}

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
  forgetStoredManualFiles();
});
afterEach(async () => {
  setStorage(undefined);
  forgetStoredManualFiles();
  await fsp.rm(path.resolve('.tmp/test-files/projects/manuals'), { recursive: true, force: true }).catch(() => undefined);
});

describe('matching zip entries to manuals', () => {
  const m = (id: string, name: string, file: string, extra: Partial<RestoreManual> = {}): RestoreManual => ({
    id, name, fileName: `${file}`, fileUrl: `/os-manuals/manuals/${file}`, fileSize: null, fileStatus: 'missing', ...extra,
  });

  it('names entries exactly as the old app\'s "Download all manuals" zip: newest first, sanitized, repeats numbered', () => {
    const names = downloadAllNames([
      m('a', 'Sonos: Amp / Port?', 'a.pdf', { createdAt: '2025-01-03T00:00:00Z' }),
      m('b', 'sonos_ amp _ port_', 'b.pdf', { createdAt: '2025-01-01T00:00:00Z' }),
      m('c', 'Guide.PDF', 'c.pdf', { createdAt: '2025-01-02T00:00:00Z' }),
      m('d', 'Sonos_ Amp _ Port_', 'd.pdf', { createdAt: '2024-12-01T00:00:00Z' }),
      m('l', 'Spec link', '', { fileUrl: 'https://example.invalid/x.pdf', fileStatus: 'link', createdAt: '2026-01-01T00:00:00Z' }),
    ]);
    expect(Object.fromEntries(names)).toEqual({
      a: 'Sonos_ Amp _ Port_.pdf', c: 'Guide.PDF', b: 'sonos_ amp _ port_ (1).pdf', d: 'Sonos_ Amp _ Port_ (2).pdf',
    });
  });

  it('ignores folders, macOS extras and non-PDFs; loose keys drop case, punctuation, repeat numbers and stored prefixes', () => {
    expect(['Manuals/', '__MACOSX/._a.pdf', 'Manuals/._a.pdf', 'notes.txt', 'a.PDF', 'x/y/b.pdf'].map(isRestorablePdfPath))
      .toEqual([false, false, false, false, true, true]);
    expect(looseManualKey('Sonos  Amp (2).pdf')).toBe('sonosamp');
    expect(looseManualKey('1712345678901-ab12cd-Sonos_Amp.pdf')).toBe('sonosamp');
    expect(looseManualKey('Sónos-AMP')).toBe('sonosamp');
  });

  it('matches by stored file name, then the download-all name, then a loose name; sizes tell repeats apart', () => {
    const manuals: RestoreManual[] = [
      m('raw', 'Araknis Switch', '1700000000000-abc123-araknis.pdf', { createdAt: '2025-01-05T00:00:00Z' }),
      m('amp1', 'Sonos Amp', 'amp1.pdf', { fileSize: 100, createdAt: '2025-01-04T00:00:00Z' }),
      m('amp2', 'Sonos Amp', 'amp2.pdf', { fileSize: 200, createdAt: '2025-01-03T00:00:00Z' }),
      m('loose', 'Luma 510: Bullet Camera', 'luma.pdf', { createdAt: '2025-01-02T00:00:00Z' }),
      m('here', 'WattBox 800', 'wb.pdf', { fileStatus: 'stored', createdAt: '2025-01-01T00:00:00Z' }),
      m('gone', 'Not In Zip', 'gone.pdf', { createdAt: '2024-01-01T00:00:00Z' }),
      m('link', 'A link', '', { fileUrl: 'https://example.invalid/l.pdf', fileStatus: 'link' }),
    ];
    const plan = planManualRestore(manuals, [
      { path: 'Product_Manuals/1700000000000-abc123-araknis.pdf', size: 50 },
      // The zip's repeat numbering says amp1 is "Sonos Amp.pdf", but the sizes say otherwise.
      { path: 'Sonos Amp.pdf', size: 200 },
      { path: 'Sonos Amp (1).pdf', size: 100 },
      { path: 'luma 510 - bullet camera.pdf', size: 70 },
      { path: 'WattBox 800.pdf', size: 30 },
      { path: 'Mystery.pdf', size: 10 },
      { path: '__MACOSX/._Sonos Amp.pdf', size: 1 },
      { path: 'readme.txt', size: 5 },
      { path: 'Product_Manuals/', size: 0 },
    ]);
    expect(plan.restore.map((r) => [r.entry.path, r.manualId, r.how])).toEqual([
      ['Product_Manuals/1700000000000-abc123-araknis.pdf', 'raw', 'file'],
      ['Sonos Amp.pdf', 'amp2', 'similar'],
      ['Sonos Amp (1).pdf', 'amp1', 'similar'],
      ['luma 510 - bullet camera.pdf', 'loose', 'similar'],
    ]);
    expect(plan.present.map((p) => [p.entry.path, p.manualId])).toEqual([['WattBox 800.pdf', 'here']]);
    expect(plan.unmatched.map((e) => e.path)).toEqual(['Mystery.pdf']);
    expect(plan.ignored).toBe(3);
    expect(plan.stillMissing).toEqual(['gone']);
  });

  it('uses the download-all name when sizes agree or are unknown, and never gives one manual two files', () => {
    const manuals: RestoreManual[] = [
      m('x', 'Control4 EA-5', 'x.pdf', { fileSize: 10, createdAt: '2025-01-02T00:00:00Z' }),
      m('y', 'Control4 EA-5', 'y.pdf', { createdAt: '2025-01-01T00:00:00Z' }),
    ];
    const plan = planManualRestore(manuals, [
      { path: 'Control4 EA-5.pdf', size: 10 },
      { path: 'Control4 EA-5 (1).pdf', size: 99 },
      { path: 'control4 ea5.pdf', size: 99 },
    ]);
    expect(plan.restore.map((r) => [r.entry.path, r.manualId, r.how])).toEqual([
      ['Control4 EA-5.pdf', 'x', 'name'], ['Control4 EA-5 (1).pdf', 'y', 'name'],
    ]);
    expect(plan.unmatched.map((e) => e.path)).toEqual(['control4 ea5.pdf']);
  });
});

describe('restore routes', () => {
  async function people() {
    await createUser({ email: 'pm@example.com', role: 'project_manager' }); // the app's admin
    await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // view only
    return { pm: await loggedIn('pm@example.com'), va: await loggedIn('va@example.com') };
  }
  const row = async (name: string, fileUrl: string) =>
    (await db.insert(S.productManuals).values({ name, fileName: 'x.pdf', fileUrl, fileSize: PDF.length }).returning())[0]!;
  const ask = (a: Awaited<ReturnType<typeof loggedIn>>, id: string, body: object = { size: PDF.length, contentType: 'application/pdf' }) =>
    a.post(P(`/manuals/${id}/restore`)).send(body);

  it('admins and managers only; only a missing manual kept in storage; a PDF of at most 100 MB', async () => {
    const { pm, va } = await people();
    const missing = await row('Sonos Amp', '/os-manuals/manuals/1700000000000-abc123-Sonos_Amp.pdf');
    const link = await row('Spec', 'https://example.invalid/spec.pdf');
    const disk = await row('Old disk', '/uploads/manuals/old.pdf');
    const stored = await row('Stored', '/os-manuals/manuals/stored.pdf');
    await getStorage().put('projects/manuals/stored.pdf', PDF, 'application/pdf');

    expect((await agent().post(P(`/manuals/${missing.id}/restore`)).send({ size: 10, contentType: 'application/pdf' })).status).toBe(401);
    expect((await ask(va, missing.id)).status).toBe(403);
    expect((await va.put(P(`/manuals/${missing.id}/restore/content`)).set('Content-Type', 'application/octet-stream').send(PDF)).status).toBe(403);
    expect((await va.post(P(`/manuals/${missing.id}/restore/complete`))).status).toBe(403);

    expect((await ask(pm, '00000000-0000-0000-0000-000000000000')).status).toBe(404);
    expect((await ask(pm, link.id)).body.code).toBe('not_restorable');
    expect((await ask(pm, disk.id)).body.code).toBe('not_restorable');
    const already = await ask(pm, stored.id);
    expect(already.status).toBe(409);
    expect(already.body.code).toBe('already_stored');
    expect((await ask(pm, missing.id, { size: 10, contentType: 'application/zip' })).body.code).toBe('not_pdf');
    expect((await ask(pm, missing.id, { size: 0, contentType: 'application/pdf' })).body.code).toBe('empty');
    expect((await ask(pm, missing.id, { size: 100 * 1024 * 1024 + 1, contentType: 'application/pdf' })).status).toBe(413);
  });

  it('local storage: the PDF comes through the server to the row\'s own key; the list then shows it stored', async () => {
    const { pm, va } = await people();
    const missing = await row('Sonos Amp', '/os-manuals/manuals/1700000000000-abc123-Sonos_Amp.pdf');
    const before = (await va.get(P('/manuals'))).body as Array<{ id: string; fileStatus: string }>;
    expect(before.find((m) => m.id === missing.id)!.fileStatus).toBe('missing'); // now cached for a minute

    const plan = await ask(pm, missing.id);
    expect(plan.status).toBe(200);
    expect(plan.body).toEqual({ mode: 'server', url: `/api/manuals/${missing.id}/restore/content` });
    const content = (data: Buffer) => pm.put(P(`/manuals/${missing.id}/restore/content`)).set('Content-Type', 'application/octet-stream').send(data);
    expect((await content(Buffer.from('MZ not a pdf'))).body.code).toBe('not_pdf');
    expect((await content(PDF)).status).toBe(200);
    expect(await getStorage().get('projects/manuals/1700000000000-abc123-Sonos_Amp.pdf')).toEqual(PDF);
    // The cached listing was dropped: the manual is stored and opens.
    const after = (await va.get(P('/manuals'))).body as Array<{ id: string; fileStatus: string }>;
    expect(after.find((m) => m.id === missing.id)!.fileStatus).toBe('stored');
    const open = await va.get(P('/_root/os-manuals/manuals/1700000000000-abc123-Sonos_Amp.pdf'));
    expect(open.status).toBe(200);
    expect(open.headers['content-type']).toMatch(/application\/pdf/);
    // A second run is refused (nothing is overwritten), and the row itself never changed.
    expect((await ask(pm, missing.id)).body.code).toBe('already_stored');
    expect((await content(PDF)).body.code).toBe('already_stored');
    const [same] = await db.select().from(S.productManuals).where(eq(S.productManuals.id, missing.id));
    expect({ ...same, category: null }).toEqual(missing); // (listing gives copied rows a category; nothing else changes)
  });

  it('Blob: a one-file token for exactly the row\'s key and size; complete checks the PDF arrived', async () => {
    const blob = new FakeBlob();
    setStorage(blob);
    const { pm } = await people();
    const missing = await row('Sonos Amp', '/os-manuals/manuals/1700000000000-abc123-Sonos_Amp.pdf');
    const other = await row('Other', '/os-manuals/manuals/other.pdf');
    const size = 12 * 1024 * 1024;
    const plan = await ask(pm, missing.id, { size, contentType: 'application/pdf' });
    expect(plan.body).toEqual({
      mode: 'direct', pathname: 'projects/manuals/1700000000000-abc123-Sonos_Amp.pdf', clientToken: 'vercel_blob_client_fake_1',
      completeUrl: `/api/manuals/${missing.id}/restore/complete`,
    });
    expect(blob.grants).toEqual([{ key: 'projects/manuals/1700000000000-abc123-Sonos_Amp.pdf', maxBytes: size }]);
    // The token route never takes a key from the browser: whatever else is sent, the grant is the row's own key.
    await ask(pm, other.id, { size: 10, contentType: 'application/pdf', pathname: 'projects/manuals/1700000000000-abc123-Sonos_Amp.pdf', key: 'core/x' });
    expect(blob.grants[1]).toEqual({ key: 'projects/manuals/other.pdf', maxBytes: 10 });
    // Big bodies never come through the server on Blob.
    expect((await pm.put(P(`/manuals/${missing.id}/restore/content`)).set('Content-Type', 'application/octet-stream').send(Buffer.alloc(5 * 1024 * 1024, 1))).status).toBe(413);

    expect((await pm.post(P(`/manuals/${missing.id}/restore/complete`))).body.code).toBe('not_received');
    await blob.put('projects/manuals/1700000000000-abc123-Sonos_Amp.pdf', Buffer.alloc(size, 1));
    const done = await pm.post(P(`/manuals/${missing.id}/restore/complete`));
    expect(done.body).toEqual({ ok: true, size });
    expect((await ask(pm, missing.id, { size, contentType: 'application/pdf' })).body.code).toBe('already_stored');
    expect(((await pm.get(P('/manuals'))).body as Array<{ id: string; fileStatus: string }>).find((m) => m.id === missing.id)!.fileStatus).toBe('stored');

    // Bigger than the limit after all: removed again.
    await blob.put('projects/manuals/other.pdf', Buffer.alloc(100 * 1024 * 1024 + 1));
    expect((await pm.post(P(`/manuals/${other.id}/restore/complete`))).status).toBe(413);
    expect(blob.objects.has('projects/manuals/other.pdf')).toBe(false);
  });
});

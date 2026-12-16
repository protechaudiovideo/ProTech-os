// Product manuals (D-51): categories worked out from the name (and changed by admins), the category filter, and a
// manual whose PDF has not been moved over from the Replit app yet (the list says so; opening it never shows JSON).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fsp } from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import * as S from '@shared/schema/projects';
import { MANUAL_CATEGORIES, classifyManual, type ManualCategory } from '@shared/projects/manual-categories';
import { resetProjectsApp } from '../../../server/projects';
import { forgetStoredManualFiles } from '../../../server/projects/manual-files';
import { createUser, db, loggedIn, resetDb } from '../helpers';

const P = (p: string) => `/api/projects${p}`;
const PDF = Buffer.from('%PDF-1.4\n% manuals test\n');
type Listed = S.ProductManual & { fileStatus: 'stored' | 'link' | 'missing' };

beforeEach(async () => {
  await resetDb();
  resetProjectsApp();
  forgetStoredManualFiles();
});
afterEach(async () => {
  await fsp.rm(path.resolve('uploads/manuals'), { recursive: true, force: true }).catch(() => undefined);
});

async function people() {
  await createUser({ email: 'pm@example.com', role: 'project_manager' }); // the app's admin
  await createUser({ email: 'va@example.com', role: 'virtual_assistant' }); // view only
  return { pm: await loggedIn('pm@example.com'), va: await loggedIn('va@example.com') };
}

describe('manual categories: the classifier', () => {
  const cases: Array<[string, ManualCategory, string?]> = [
    ['Araknis AN-310-SW-R-24-POE Gigabit Managed Switch', 'networking'],
    ['AN-510-AP-I Quick Start', 'networking'],
    ['UniFi Dream Machine Pro', 'networking'],
    ['Luxul XWR-3150 Router', 'networking'],
    ['Ubiquiti U6 Pro', 'networking'],
    ['Sonos Amp User Guide', 'audio'],
    ['Sonance VP62R In-Ceiling Speaker', 'audio'],
    ['Episode 8in Subwoofer', 'audio'],
    ['C4-16AMP3 Installation', 'audio'], // a Control4 amp is sound, not control
    ['Sony HT-A7000 Soundbar', 'audio'], // a soundbar is sound even from a TV brand
    ['Ambisonic Room Kit', 'audio'],
    ['Adept Audio IC-62', 'audio'],
    ['Samsung QN85 Neo QLED TV User Manual', 'video'],
    ['Epson Home Cinema Projector', 'video'],
    ['Sanus VLT7 Advanced Tilt 4D Mount', 'video'],
    ['Binary B-900 HDMI Matrix', 'video'],
    ['Control4 T4 Series 8in Touchscreen', 'control'],
    ['Lutron Caseta Wireless Dimmer', 'control'], // a dimmer "wireless switch" is not networking
    ['Control4 EA-5 Controller', 'control'],
    ['Crestron Home', 'control'],
    ['WattBox WB-800-IPVM-12 IP Power Conditioner', 'power'], // "IP" power is power
    ['APC Smart-UPS 1500', 'power'],
    ['Panamax M5300 Surge Protector', 'power'],
    ['Luma Surveillance 510 Series Bullet Camera', 'cameras'],
    ['Luma 16-Channel NVR', 'cameras'],
    ['Video Doorbell Pro', 'cameras'],
    ['Lutron Sivoia QS Roller Shades', 'shades'], // shades before Lutron's controls
    ['Hunter Douglas PowerView Gen 3', 'shades'],
    ['Warranty card', 'other'],
    ['Clamp kit', 'other'], // "amp" only as a whole word
    ['Untitled', 'networking', 'araknis_an-110_quickstart.pdf'], // the file name counts too
  ];
  for (const [name, category, fileName] of cases) {
    it(`${name}${fileName ? ` (${fileName})` : ''} → ${category}`, () => {
      expect(classifyManual(name, fileName)).toBe(category);
    });
  }
  it('is deterministic and ignores the link placeholder file name', () => {
    expect(classifyManual('Sonos Port', '__link__')).toBe('audio');
    expect(classifyManual('Sonos Port', '__link__')).toBe(classifyManual('Sonos Port', '__link__'));
  });
});

describe('manual categories: storage and API', () => {
  it('assigns a category on upload and on add-link, and backfills rows without one when listed', async () => {
    const { pm } = await people();
    const up = await pm.post(P('/manuals/upload')).field('name', 'Araknis 310 Switch').attach('file', PDF, 'switch.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    expect(up.body.category).toBe('networking');
    const link = await pm.post(P('/manuals/add-link')).send({ name: 'Sonos Era 300 speaker', url: 'https://example.invalid/era.pdf' });
    expect(link.status).toBe(201);
    expect(link.body.category).toBe('audio');
    // A row as the data move copies it: no category.
    const [copied] = await db.insert(S.productManuals).values({ name: 'Samsung Frame TV', fileName: 'frame.pdf', fileUrl: 'https://example.invalid/frame.pdf', fileSize: 0 }).returning();
    expect(copied!.category).toBeNull();
    const list = (await pm.get(P('/manuals'))).body as Listed[];
    expect(Object.fromEntries(list.map((m) => [m.name, m.category]))).toEqual({
      'Araknis 310 Switch': 'networking', 'Sonos Era 300 speaker': 'audio', 'Samsung Frame TV': 'video',
    });
    const [row] = await db.select().from(S.productManuals).where(eq(S.productManuals.id, copied!.id));
    expect(row!.category).toBe('video'); // stored, not only answered
  });

  it('filters the list by category (?category=) and refuses an unknown one', async () => {
    const { va } = await people();
    for (const name of ['Sonos Amp', 'Sonance Speaker', 'Araknis Switch', 'WattBox 800']) {
      await db.insert(S.productManuals).values({ name, fileName: `${name}.pdf`, fileUrl: `https://example.invalid/${encodeURIComponent(name)}`, fileSize: 0 });
    }
    const audio = await va.get(P('/manuals?category=audio'));
    expect(audio.status).toBe(200);
    expect((audio.body as Listed[]).map((m) => m.name).sort()).toEqual(['Sonance Speaker', 'Sonos Amp']);
    expect(((await va.get(P('/manuals?category=power'))).body as Listed[]).map((m) => m.name)).toEqual(['WattBox 800']);
    expect(((await va.get(P('/manuals?category=shades'))).body as Listed[])).toEqual([]);
    expect((await va.get(P('/manuals'))).body).toHaveLength(4);
    expect((await va.get(P('/manuals?category=toasters'))).status).toBe(400);
  });

  it('admins change a category; a later rename keeps it, while an automatic one follows the new name', async () => {
    const { pm, va } = await people();
    const a = (await pm.post(P('/manuals/add-link')).send({ name: 'Mystery box', url: 'https://example.invalid/a.pdf' })).body as S.ProductManual;
    const b = (await pm.post(P('/manuals/add-link')).send({ name: 'Mystery box 2', url: 'https://example.invalid/b.pdf' })).body as S.ProductManual;
    expect([a.category, b.category]).toEqual(['other', 'other']);

    expect((await va.patch(P(`/manuals/${a.id}`)).send({ category: 'audio' })).status).toBe(403);
    expect((await pm.patch(P(`/manuals/${a.id}`)).send({ category: 'toasters' })).status).toBe(400);
    expect((await pm.patch(P(`/manuals/${a.id}`)).send({ category: 'audio' })).status).toBe(200);
    const get = async (id: string) => (await db.select().from(S.productManuals).where(eq(S.productManuals.id, id)))[0]!;
    expect((await get(a.id)).category).toBe('audio');

    // Renamed (as AI matching does): the admin's choice stays; the automatic one follows the new name.
    expect((await pm.patch(P(`/manuals/${a.id}`)).send({ name: 'Luma 510 Camera' })).status).toBe(200);
    expect((await get(a.id))).toMatchObject({ name: 'Luma 510 Camera', category: 'audio' });
    expect((await pm.patch(P(`/manuals/${b.id}`)).send({ name: 'Luma 510 Camera' })).status).toBe(200);
    expect((await get(b.id))).toMatchObject({ name: 'Luma 510 Camera', category: 'cameras' });
    expect((await pm.patch(P(`/manuals/${b.id}`)).send({})).status).toBe(400);
    for (const c of MANUAL_CATEGORIES) expect((await pm.patch(P(`/manuals/${b.id}`)).send({ category: c })).status).toBe(200);
  });
});

describe('a manual whose file has not been moved yet', () => {
  const MISSING = '/os-manuals/manuals/1700000000000-abc123-Sonos_Amp.pdf';

  it('is listed as missing; stored files and links are not', async () => {
    const { pm, va } = await people();
    const up = (await pm.post(P('/manuals/upload')).field('name', 'Stored amp').attach('file', PDF, 'amp.pdf')).body as S.ProductManual;
    await db.insert(S.productManuals).values({ name: 'Sonos Amp (copied)', fileName: 'Sonos_Amp.pdf', fileUrl: MISSING, fileSize: 1234 });
    await db.insert(S.productManuals).values({ name: 'Old disk manual', fileName: 'old.pdf', fileUrl: '/uploads/manuals/old.pdf', fileSize: 10 });
    await pm.post(P('/manuals/add-link')).send({ name: 'Spec sheet', url: 'https://example.invalid/spec.pdf' });
    const list = (await va.get(P('/manuals'))).body as Listed[];
    expect(Object.fromEntries(list.map((m) => [m.name, m.fileStatus]))).toEqual({
      'Stored amp': 'stored', 'Sonos Amp (copied)': 'missing', 'Old disk manual': 'missing', 'Spec sheet': 'link',
    });
    // The stored one still opens.
    const open = await va.get(P(`/_root${up.fileUrl}`));
    expect(open.status).toBe(200);
    expect(open.headers['content-type']).toMatch(/application\/pdf/);
  });

  it('opening it in a browser gives a plain page, never raw JSON; API callers get a JSON reason', async () => {
    const { va } = await people();
    const [row] = await db.insert(S.productManuals).values({ name: 'Sonos Amp (copied)', fileName: 'Sonos_Amp.pdf', fileUrl: MISSING, fileSize: 1234 }).returning();
    const page = await va.get(P(`/_root${MISSING}`)).set('Accept', 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8');
    expect(page.status).toBe(404);
    expect(page.headers['content-type']).toMatch(/text\/html/);
    expect(page.text).toContain('File not moved yet');
    expect(page.text).toContain('Sonos Amp (copied)');
    expect(page.text).toContain('href="/jobs/manuals"');
    expect(page.text).not.toContain('{"message"');

    const json = await va.get(P(`/_root${MISSING}`)).set('Accept', 'application/json');
    expect(json.status).toBe(404);
    expect(json.body).toEqual({ message: 'File not moved yet', code: 'file_not_moved' });

    const byId = await va.get(P(`/manuals/${row!.id}/file`));
    expect(byId.status).toBe(404);
    expect(byId.body).toMatchObject({ code: 'file_not_moved' });
  });

  it('is left out of the zip of all manuals instead of breaking it', async () => {
    const { pm } = await people();
    await pm.post(P('/manuals/upload')).field('name', 'Stored amp').attach('file', PDF, 'amp.pdf');
    await db.insert(S.productManuals).values({ name: 'Sonos Amp (copied)', fileName: 'Sonos_Amp.pdf', fileUrl: MISSING, fileSize: 1234 });
    const zip = await pm.get(P('/manuals/download-zip')).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(zip.status).toBe(200);
    const body = zip.body as Buffer;
    expect(body.subarray(0, 2).toString()).toBe('PK');
    expect(body.includes(Buffer.from('Stored amp.pdf'))).toBe(true);
    expect(body.includes(Buffer.from('Sonos Amp (copied).pdf'))).toBe(false);
  });
});

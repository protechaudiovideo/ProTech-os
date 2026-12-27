import { randomBytes } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import sharp from 'sharp';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { formatCents } from '@shared/proposals/money';
import { clientDocuments, clientSends, customers, properties, signDocuments } from '@shared/schema';
import { resetEnvCache } from '../../server/env';
import { setProposalsContext } from '../../server/proposals';
import { os, systemPrincipal } from '../../server/proposals/os/context';
import { saveAsset } from '../../server/proposals/services/assets';
import { app, createUser, db, loggedIn, resetDb } from './helpers';

beforeEach(async () => {
  vi.stubEnv('DATA_ENCRYPTION_KEY', randomBytes(32).toString('base64'));
  vi.stubEnv('APP_URL', 'https://os.example.test');
  vi.stubEnv('OUTBOUND_ENABLED', 'false');
  resetEnvCache();
  await resetDb();
  setProposalsContext(undefined);
  await createUser({ email: 'ben@example.com', name: 'Ben', role: 'admin' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCache();
});

async function fixture(allowPdfDownload: boolean, showImages = true) {
  const owner = await loggedIn('ben@example.com');
  const [client] = await db.insert(customers).values({ displayName: 'Alex Morgan', email: 'alex@example.test' }).returning();
  await db.insert(properties).values({ customerId: client!.id, address1: '18 Brookside Lane', city: 'Media', state: 'PA', postalCode: '19063' });
  const made = await owner.post('/api/proposals/os/proposals').send({ customerId: client!.id, name: 'Home theater and audio',
    crew: 'with_alman', paymentTermsKey: 'standard' }).expect(201);
  const id = made.body.quoteId as string;
  const run = async (command: Record<string, unknown>) => {
    const { revision } = (await owner.get('/api/proposals/workspace').expect(200)).body;
    await owner.post('/api/proposals/workspace').send({ command: { ...command, quoteId: id }, revision }).expect(200);
  };
  const { ctx, tenantId } = await os();
  const productPhoto = async (format: 'png' | 'jpeg') => {
    const bytes = await sharp({create: {width: 320, height: 180, channels: 3, background: '#285593'}}).toFormat(format).toBuffer();
    return (await saveAsset(ctx, systemPrincipal(tenantId, 'Test staff'), 'test.' + format, bytes)).url;
  };
  const tv = await productPhoto('jpeg');
  const speakers = await productPhoto('png');
  const lines = [
    { id: 'ln_display', name: '77″ OLED TV', priceCents: 300000, costCents: 212312, quantity: 1, laborHours: 2, system: 'Video', imageUrl: tv },
    { id: 'ln_mount', name: 'Full-motion TV mount', priceCents: 34900, quantity: 1, system: 'Video', imageUrl: '/api/assets/as_unavailable' },
    { id: 'ln_speakers', name: 'In-ceiling speaker', priceCents: 24900, quantity: 2, system: 'Audio', imageUrl: speakers },
    { id: 'ln_surround', name: 'Surround speaker', priceCents: 22900, quantity: 1, system: 'Audio', imageUrl: speakers },
    { id: 'ln_sub', name: 'Subwoofer', priceCents: 79900, quantity: 1, optional: true, selected: false, system: 'Audio',
      imageUrl: 'https://never-fetch.example.test/a.png' },
  ].map(line => ({ location: 'Family room', ...line }));
  await run({ type: 'quote.save', patch: { lines, scope: 'Install the display and calibrate the speakers.',
    presentation: { allowPdfDownload, showImages, showItemPrices: false, showOptionalPrices: true } } });
  await owner.post(`/api/proposals/os/quotes/${id}/apply-rules`).send({}).expect(200);
  const share = async () => {
    const result = await owner.post(`/api/client-portal/proposals/${id}/link`).send({}).expect(200);
    expect(result.body.sends).toEqual([]);
    return '/api/public' + new URL(result.body.url).pathname;
  };
  const path = await share();
  const ledger = async () => (await db.select().from(clientDocuments).where(eq(clientDocuments.refId, id)))[0]!;
  return { owner, path, run, share, ledger, id };
}

async function download(path: string, choices?: unknown) {
  const response = await request(app).post(path + '/pdf').send({ choices }).expect(200);
  expect(response.headers['content-type']).toMatch(/^application\/pdf/);
  expect(response.headers['content-disposition']).toMatch(/^attachment; filename="?Proposal-[A-Za-z0-9_-]+\.pdf"?$/);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['x-content-type-options']).toBe('nosniff');
  const pdf = await PDFDocument.load(response.body);
  const images = pdf.context.enumerateIndirectObjects().map(([,o]) => o).filter((o): o is PDFRawStream =>
    o instanceof PDFRawStream && o.dict.get(PDFName.of('Filter'))?.toString() === '/DCTDecode');
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: new Uint8Array(response.body), disableFontFace: true, verbosity: 0 });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      pages.push((await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join(' '));
    }
    return { text: pages.join(' ').replace(/\s+/g,' '), images };
  } finally {
    await task.destroy();
  }
}

it('downloads only a customer copy and recalculates selected options without saving or counting a view', async () => {
  const { path, ledger } = await fixture(true);
  const detail = (await request(app).get(path).expect(200)).body;
  const initial = await ledger();
  const linkAudit = await db.select().from(clientSends);
  const copy = await download(path);
  expect(copy.text).toContain('77" OLED TV');
  expect(copy.text).toContain('Subwoofer $799.00');
  expect(copy.text).toContain('Family room $4,076.00');
  expect(copy.text).toContain('Total ' + formatCents(detail.document.totals.totalCents));
  expect(copy.text).not.toMatch(/version 1|v1\b|Signature Name Date|By signing below|\$3,000.00|\$2,123.12|ln_display|api\/assets/);
  expect(copy.images).toHaveLength(2); // Same PNG twice and one JPEG. Missing and remote images stay out.
  const choices = { ...detail.choices.current, options: [detail.choices.options[0].key] };
  const price = (await request(app).post(path + '/price').send({ choices }).expect(200)).body;
  const selected = await download(path, choices);
  expect(selected.text).toContain('Family room $4,875.00');
  expect(selected.text).toContain('Total ' + formatCents(price.totals.totalCents));
  expect(selected.text).not.toContain('Options (not included in the total)');
  expect(price.totals.totalCents).toBeGreaterThan(detail.document.totals.totalCents);
  await request(app).post(path + '/pdf').send({ choices: { ...choices, options: ['o0'] } }).expect(400);
  await request(app).post(path + '/pdf').send({ choices: { plan: 'not-a-plan', options: [] } }).expect(400);
  expect(await ledger()).toEqual(initial);
  expect(await db.select().from(signDocuments)).toHaveLength(0);
  expect(await db.select().from(clientSends)).toEqual(linkAudit);
  expect((await request(app).get(path)).body.document).toEqual(detail.document);
});

it('denies disabled, stale, revoked and other-job links and rejects browser-supplied settings', async () => {
  const a = await fixture(true, false);
  const b = await fixture(false);
  const post = (path: string) => request(app).post(path + '/pdf');
  const publication = a.path.split('/').at(-1)!;
  await post(b.path).send({}).expect(404);
  await post(b.path).send({ presentation: { allowPdfDownload: true } }).expect(400);
  await post(b.path.replace(/[^/]+$/, publication)).send({}).expect(404);
  expect((await download(a.path)).images).toHaveLength(0);
  await a.run({ type: 'quote.transition', to: 'open' });
  await post(a.path).send({}).expect(409);
  await a.run({ type: 'quote.save', patch: { scope: 'Install speakers and demonstrate the wall controls.' } });
  const current = await a.share();
  expect(current).not.toBe(a.path);
  await post(a.path).send({}).expect(409);
  expect((await download(current)).text).toContain('demonstrate the wall controls');
  await a.owner.post(`/api/client-portal/jobs/${(await a.ledger()).jobId}/new-link`).send({}).expect(200);
  await post(current).send({}).expect(404);
});

it('keeps an accepted copy frozen and never accepts new options on a completed proposal', async () => {
  const { path, id } = await fixture(true);
  const pub = path.split('/').at(-1)!;
  const before = await download(path);
  await db.execute(sql`update proposals.quotes set status='accepted', accepted_publication_id=${pub} where id=${id}`);
  const accepted = await download(path);
  expect(accepted.text).toBe(before.text);
  await request(app).post(path + '/pdf').send({ choices: { options: ['o4'], plan: null } }).expect(409);
});

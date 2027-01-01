import { createHmac } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

// Use the existing E2E identities for the owner, invited manager and unrelated technician.
export const host = 'admin@e2e.test';
export const manager = 'pm@e2e.test';
export const outsider = 'tech@e2e.test';

export async function fixtureLogin(page: Page, email: string) {
  const db = new URL(E2E_DB);
  if (!['127.0.0.1', 'localhost'].includes(db.hostname) || !db.pathname.endsWith('_e2e')) throw Error('Local E2E data only');
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    return ['127.0.0.1', 'localhost'].includes(url.hostname) ? route.continue() : route.abort();
  });
  await login(page, email);
}

/** A real, versioned sold proposal. The second job shares customer and site, never the proposal. */
export async function connectJob(page: Page) {
  await fixtureLogin(page, host);
  const headers = { Origin: new URL(page.url()).origin };
  async function post(path: string, data: object) {
    const response = await page.request.post(path, { headers, data });
    await expect(response).toBeOK();
    return response.json();
  }
  const customer = await post('/api/crm/customers', {
    displayName: 'Willow Residence', firstName: 'Robin', email: 'willow-' + crypto.randomUUID() + '@example.test',
    property: { address1: '12 Willow Lane', city: 'Media', state: 'PA', postalCode: '19063' },
  });
  const { quoteId } = await post('/api/proposals/os/proposals', {
    customerId: customer.id, name: 'Living room and loft audio',
  });
  const { revision } = await (await page.request.get('/api/proposals/workspace')).json();
  const patch = {
    lines: [
      { id: 'ln_speaker', name: 'Ceiling speaker', manufacturer: 'Vista', model: 'CS-650', sku: 'CS-650', quantity: 4, priceCents: 30000, costCents: 15000, laborHours: 1, location: 'Living room', system: 'Audio' },
      { id: 'ln_amp', name: 'Network amplifier', manufacturer: 'Vista', model: 'AMP-100', sku: 'AMP-100', quantity: 1, priceCents: 70000, costCents: 30000, laborHours: 1, location: 'Loft', system: 'Audio' },
    ],
    scope: 'Living room: Install four ceiling speakers above the seating area.\nLoft: Route the cable to the amplifier in the cabinet.',
    exclusions: 'Painting is by others.',
  };
  await post('/api/proposals/workspace', { command: { type: 'quote.save', quoteId, patch }, revision });
  const expectedFingerprint = (await (await page.request.get('/api/proposals/proposals?quoteId=' + quoteId)).json()).current.fingerprint;
  const { publication } = await post('/api/proposals/proposals', { quoteId, expectedFingerprint, action: 'present' });
  await post('/api/proposals/proposals/' + publication.id + '/accept', {
    expectedFingerprint, approverName: 'Robin Willow', note: 'Fictional fixture', acknowledgeOffline: true,
  });
  const { projects } = await (await page.request.get('/api/crm/customers/' + customer.id)).json();
  expect(projects).toHaveLength(1);
  const jobId = projects[0].id as string;
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  let otherId: string;
  try {
    const properties = await db.query('select id from intake.property_keys where customer_id=$1 and address like $2', [customer.id, '12 Willow Lane%']);
    expect(properties.rows).toHaveLength(1);
    const site = properties.rows[0].id;
    await db.query('update core.projects set property_id=$1 where id=$2 and customer_id=$3 and property_id is null', [site, jobId, customer.id]);
    const result = await db.query("insert into core.projects (customer_id, property_id, name, status) values ($1,$2,'Garden lighting','active') returning id", [customer.id, site]);
    otherId = result.rows[0].id;
  } finally { await db.end(); }
  const plan = await post('/api/layout/jobs/' + jobId + '/plans', { name: 'Speaker locations' });
  const bytes = await planPdf();
  const up = await post('/api/layout/plans/' + plan.id + '/files', {
    name: 'Willow.pdf', size: bytes.length, contentType: 'application/pdf', pageCount: 2,
  });
  expect(up.mode).toBe('server');
  const upload = await page.request.put(up.url, { data: bytes, headers: { ...headers, 'Content-Type': 'application/octet-stream' } });
  await expect(upload).toBeOK();
  const file = await upload.json();
  const doc = {
    ...plan.doc,
    floors: ['Main floor', 'Upper floor'].map((name, pageIndex) => ({
      id: 'floor' + pageIndex, name, pageIndex, fileId: file.id,
      widthPt: 960, heightPt: 640, rotation: pageIndex * 90, legend: { x: 0, y: 0, scale: 1, visible: false },
    })),
    rooms: ['Living room', 'Loft'].map((name, i) => ({
      id: 'room' + i, floorId: 'floor' + i, name, points: [[80, 80], [590, 80], [590, 555], [80, 555]],
    })),
    devices: [[205, 210], [455, 210], [205, 410], [455, 410]].map(([x, y], i) => ({
      id: 'speaker' + i, floorId: 'floor0', type: 'ceiling_speaker', x, y, rot: 0, size: 1, label: 'CS-650',
    })),
  };
  const path = '/api/layout/plans/' + plan.id;
  await expect(await page.request.put(path, { headers, data: { expectedVersion: plan.version, doc } })).toBeOK();
  return { jobId, otherId, quoteId: String(quoteId), planId: String(plan.id), customerId: String(customer.id) };
}

async function planPdf() {
  const pdf = await PDFDocument.create();
  for (const rotated of [false, true]) {
    const page = pdf.addPage(rotated ? [640, 960] : [960, 640]);
    if (rotated) page.setRotation(degrees(90));
    const point = (x: number, y: number) => rotated ? { x: y, y: x } : { x, y: 640 - y };
    const wall = (x: number, y: number, x2: number, y2: number, thickness = 4) =>
      page.drawLine({ start: point(x, y), end: point(x2, y2), thickness, color: rgb(.22, .26, .31) });
    wall(80, 80, 880, 80);
    wall(80, 555, 880, 555);
    wall(80, 80, 80, 555);
    wall(880, 80, 880, 555);
    wall(590, 80, 590, 220);
    wall(590, 285, 590, 555);
    wall(590, 342, 740, 342);
    wall(805, 342, 880, 342);
    for (let i = 0; i < 10; i++) wall(802, 80 + i * 20, 880, 80 + i * 20, 1);
    wall(802, 80, 802, 260, 2);
    const label = (text: string, x: number, y: number, size = 13) => page.drawText(text, {
      ...point(x, y), size, rotate: degrees(rotated ? 90 : 0), color: rgb(.2, .26, .32),
    });
    label(rotated ? '02   /   Upper floor' : '01   /   Main floor', 80, 47, 19);
    label('Willow Residence', 748, 47);
    label(rotated ? 'Office' : 'Kitchen', 690, 444);
    label('Hall', 684, 210);
    label('Audio installation   /   Review set', 80, 601);
  }
  return Buffer.from(await pdf.save());
}

const secret = 'connect-e2e-local-only-key';

export async function enableRecorderFixture(page: Page) {
  const origin = new URL(page.url());
  if (process.env.CONNECT_TEST_PROVIDERS !== '1' || origin.hostname !== '127.0.0.1') throw Error('Providers must be simulated locally.');
  const endpoint = '/api/admin/integrations/fireflies';
  const headers = { Origin: origin.origin };
  const key = 'connect-fixture-not-a-token';
  await expect(await page.request.put(endpoint + '/keys/api', { headers, data: { key } })).toBeOK();
  await expect(await page.request.patch(endpoint, { headers, data: { enabled: true } })).toBeOK();
}

export async function signedEvent(page: Page, roomId: string, event: 'meeting.bot_joined' | 'meeting.summarized') {
  expect(roomId).toMatch(/^\d{11}$/);
  const data = JSON.stringify({ event, meeting_id: 'fixture-' + roomId, timestamp: Date.now() });
  const signature = createHmac('sha256', secret).update(data).digest('hex');
  const response = await page.request.post('/api/webhooks/fireflies', {
    headers: { 'Content-Type': 'application/json', 'x-hub-signature': 'sha256=' + signature },
    data,
  });
  await expect(response).toBeOK();
  return response.json();
}

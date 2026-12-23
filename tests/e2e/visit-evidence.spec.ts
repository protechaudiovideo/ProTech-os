import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import pg from 'pg';
import sharp from 'sharp';
import type { FieldBoard } from '../../shared/field-visits';
import type { KickoffAction, KickoffView } from '../../shared/kickoff';
import { frameHeader } from '../../shared/photos';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

// Use the signed-in app for the sale, reviews and evidence. Only the isolated
// Playwright database is used, and no presentation goes to a recipient.
function requests(page: Page) {
  return async (path: string, data?: object, method = data ? 'POST' : 'GET') => {
    const headers: Record<string, string> = { Origin: new URL(page.url()).origin };
    if (Buffer.isBuffer(data)) headers['Content-Type'] = 'application/octet-stream';
    const response = await page.request.fetch(path, { method, headers, data });
    if (!response.ok()) throw new Error(path + ' · ' + response.status() + ' · ' + (await response.text()).slice(0, 250));
    return response.json();
  };
}

async function sell(page: Page) {
  await login(page, 'admin@e2e.test');
  const api = requests(page);
  const tag = randomUUID().slice(0, 8);
  const client = await api('/api/crm/customers', {
    displayName: 'Brook House ' + tag, email: 'inspection-' + tag + '@example.test',
    property: { address1: '5 Brook Road', city: 'Media', state: 'PA', postalCode: '19063' },
  });
  const { quoteId } = await api('/api/proposals/os/proposals', { customerId: client.id, name: 'Room wiring ' + tag });
  const lines = ['Den', 'Studio'].map((location, i) => ({
    id: 'screen' + i, name: 'Wall display', manufacturer: 'Vista', model: 'T75', sku: 'T75',
    quantity: 1, priceCents: 250000, costCents: 110000, laborHours: 2, location, system: 'Video',
  }));
  const workspace = '/api/proposals/workspace';
  const patch = { lines, scope: 'Den: Wire for a wall display.\nStudio: Trim the cable endpoints.', exclusions: 'Painting by others.' };
  await api(workspace, { revision: (await api(workspace)).revision, command: { type: 'quote.save', quoteId, patch } });
  const quotes = '/api/proposals/proposals';
  const expectedFingerprint = (await api(quotes + '?quoteId=' + quoteId)).current.fingerprint;
  const { publication } = await api(quotes, { quoteId, expectedFingerprint, action: 'present' });
  await api(quotes + '/' + publication.id + '/accept', {
    expectedFingerprint, approverName: 'Test resident', acknowledgeOffline: true, note: 'Private fixture.',
  });
  const { items } = await api('/api/crm/projects?q=' + tag + '&status=all');
  const jobId: string = items.find((j: { customerId: string }) => j.customerId === client.id).id;
  const engineering = '/api/proposals/os/engineering/quotes/' + quoteId;
  await api(engineering, { revision: (await api(engineering)).revision, notes: 'Check both drops.', answers: {}, research: false });
  const { milestones } = await api('/api/money/jobs/' + jobId + '/invoices');
  const deposit = milestones.find((m: { trigger: string }) => m.trigger === 'acceptance');
  const today = (await api('/api/lifecycle/jobs/' + jobId + '/visits')).today;
  await api('/api/money/milestones/' + deposit.id + '/paid', {
    paidOn: today, method: 'ach', ref: 'Local fixture only', amountCents: deposit.amountCents,
  });
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
  return jobId;
}

async function prepareInspection(page: Page, jobId: string) {
  await login(page, 'pm@e2e.test');
  const api = requests(page);
  const job = '/api/lifecycle/jobs/' + jobId;
  const board = (): Promise<FieldBoard> => api(job + '/visits');
  const { people, today } = await board();
  const person = (name: string) => people.find(p => p.name === name)!.id;
  const pm = person('Pat Manager');
  const plan = await api('/api/layout/jobs/' + jobId + '/plans', { name: 'Cable locations' });
  const path = '/api/layout/plans/' + plan.id;
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 400]).drawText('Den cable route');
  const bytes = Buffer.from(await pdf.save());
  const upload = await api(path + '/files', { name: 'Den.pdf', size: bytes.length, contentType: 'application/pdf', pageCount: 1 });
  const { id: fileId } = await api(upload.url, bytes, 'PUT');
  const floorId = 'ground';
  const drawing = async (label: string, y: number) => {
    const doc = { ...plan.doc,
      floors: [{ id: floorId, fileId, name: 'Ground', pageIndex: 0, widthPt: 800, heightPt: 400, rotation: 0, legend: { x: 1, y: 1, scale: 1, visible: false } }],
      rooms: [{ id: 'den', name: 'Den', floorId, points: [[0,0],[400,0],[400,400],[0,400]] }],
      devices: [{ id: 'display', type: 'tv', floorId, x: 350, y, rot: 0, size: 1, label }],
    };
    plan.version = (await api(path, { expectedVersion: plan.version, doc }, 'PUT')).version;
    const kickoff = job + '/pm-package';
    let pkg: KickoffView = await api(kickoff);
    const record = async (change: KickoffAction) => {
      pkg = await api(kickoff, { change, version: pkg.version, operationId: randomUUID() });
    };
    if (!pkg.pmUserId) await record({ action: 'assign', pmUserId: pm });
    await record({ action: 'review', rooms: pkg.changedRooms, checkedPlans: true, noRackReason: 'Both displays mount on walls.' });
    if (!pkg.meeting) await record({ action: 'meeting', heldOn: today, attendeeId: person('Ada Admin'), summary: 'Reviewed both routes.' });
    await record({ action: 'accept', reviewId: pkg.review!.id });
    expect(pkg.accepted).toBe(true);
  };
  await drawing('East wall', 100);

  const photo = async (caption: string, index: number) => {
    const still = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 35 * index, g: 120, b: 170 } } }).jpeg().toBuffer();
    // Same miniature WebM fixture used by the Photos upload tests.
    const clip = caption === 'video' && Buffer.from('1a45dfa3874282847765626d18538067ff8381018685565f5650381f43b6758100', 'hex');
    const original = clip || still;
    const header = frameHeader({ jobId, clientId: randomUUID(), customerId: null, caption, takenAt: new Date().toISOString(),
      ...(clip && { durationMs: 1600 }), parts: [
        { name: 'original', type: clip ? 'video/webm' : 'image/jpeg', size: original.length },
        ...['display', 'thumbnail'].map(name => ({ name, size: still.length, type: 'image/jpeg' })),
      ] });
    return (await api('/api/photos/upload', Buffer.concat([header, original, still, still]))).photo.id as string;
  };
  const visit = async (room: string, prewire: boolean) => {
    const source = (await board()).rooms.find(r => r.room === room)!;
    const { visitId } = await api(job + '/visits/plan', {
      requestId: randomUUID(), roomKey: source.key, fingerprint: source.fingerprint, visitDate: today,
      phase: prewire ? 'prewire' : 'trim', points: prewire ? ['East wall'] : [], openWalls: prewire,
      trade: prewire ? 'Builder to hold drywall pending signed placement.' : '',
      crewUserIds: [person('Terry Tech')], goal: 'Inspect the cable route', leaveWhen: 'Verify both ends.',
      materials: [], noMaterialsReason: 'Inspect existing cabling only.',
    });
    const check = async (checkId: string, photos: string[] = []) => {
      const current = (await board()).visits.find(v => v.id === visitId)!;
      await api(job + '/visits/check', { visitId, requestId: randomUUID(), expectedVersion: current.version,
        checkId, outcome: 'passed', note: 'Verified on site in the ' + room + '.', photos });
    };
    const release = prewire ? ['trade', 'dispatch'] : ['dispatch', 'damage'];
    for (const key of ['site', 'crew', ...release, 'work', 'identity', 'test']) await check(key);
    if (prewire) {
      await check('length');
      for (const [index, role] of ['wide', 'detail', 'label', 'video'].entries())
        await check('point-0-' + role, [await photo(role, index)]);
    }
    await check('qc');
    if (prewire) await check('walk', [await photo('Walkthrough', 4)]);
    return visitId as string;
  };
  const studio = await visit('Studio', false);
  const den = await visit('Den', true);
  return { den, studio, drawing, signed: await photo('Signed placement', 5), pm, today };
}

test('unsigned placement blocks wall-close and moving the inspected drop reopens only its room', async ({ page }, info) => {
  test.setTimeout(90_000);
  const jobId = await sell(page);
  try {
    const { den, studio, drawing, signed, pm, today } = await prepareInspection(page, jobId);
    const row = page.getByTestId('visit-row-' + den);
    const other = page.getByTestId('visit-row-' + studio);
    const details = page.getByTestId('visit-details');
    const button = (id: string) => page.getByTestId('visit-check-' + id);
    const check = (id: string) => details.getByRole('listitem').filter({ has: button(id) });
    const dialog = page.getByRole('dialog');
    const outcome = page.getByTestId('visit-outcome');
    const note = page.getByTestId('visit-note');
    const submit = page.getByTestId('visit-submit');
    const save = async () => { await submit.click(); await expect(dialog).toBeHidden(); };
    const capture = async (target: Locator, name: string) => {
      if (process.env.VISIT_PROOF) await target.screenshot({
        path: process.env.VISIT_PROOF + '/' + name + '-' + info.project.name + '.png', scale: 'css', animations: 'disabled',
      });
    };

    await test.step('15 · Internal approval leaves a dated PM decision and blocks wall-close until signed', async () => {
      await page.goto('/');
      const card = page.getByTestId('card-today-room-checks');
      await expect(card).toBeVisible();
      const decision = page.getByTestId('today-item-room-checks-' + den + '-next');
      if (!await decision.count()) await card.getByRole('button', { name: /Show .* more/ }).click();
      await expect(decision).toContainText('Den · Obtain signed client placement before wall-close.');
      await expect(decision).toContainText('Pat Manager');
      await expect(decision).toContainText('Today');
      await capture(decision, 'unsigned');
      await decision.getByRole('link').click();
      await expect(row).toContainText('Obtain signed client placement before wall-close.');
      await expect(row).not.toContainText('Complete');
      await expect(check('trade')).toContainText('Verified');
      await expect(check('qc')).toContainText('Verified');
      await expect(check('walk')).toContainText('Verified');
      await expect(button('placement')).toHaveText('Record');
      await capture(details.locator('section').filter({ has: button('qc') }), 'internal-pass');
      await button('conceal').click();
      await expect(dialog).toContainText('First finish “Verify signed client placement”.');
      await expect(dialog).toContainText('No message goes to the builder.');
      await expect(outcome.locator('[value="passed"]')).toBeDisabled();
      await capture(dialog, 'wall-close');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await button('placement').click();
      await outcome.selectOption('passed');
      await note.fill('Signed copy received from the resident.');
      await dialog.locator('button').filter({ has: page.locator('img[src*="' + signed + '"]') }).click();
      await expect(submit).toBeDisabled();
      await dialog.getByLabel('Who signed the placement plan?').fill('Test resident');
      await save();
      await expect(check('placement')).toContainText('Signed by Test resident');
      await button('conceal').click();
      await outcome.selectOption('passed');
      await note.fill('Approved for wall closure.');
      await save();
      await expect(row).toContainText('Complete');
      await expect(other).toContainText('Complete');
    });

    await test.step('16 · A revised drawing requires new work, photos and test evidence in the moved room', async () => {
      await details.getByRole('button', { name: 'Report location change' }).click();
      await expect(dialog).toContainText('Work in this room stays on hold');
      await expect(page.getByTestId('visit-owner')).toHaveValue(pm);
      await expect(page.getByTestId('visit-due')).toHaveValue(today);
      await note.fill('Move the drop to the south wall.');
      await save();
      await expect(row).toContainText('Plan changed');
      await expect(row).toContainText('Move the drop to the south wall.');
      await expect(details).toContainText('Update the drawing and review this room at kickoff.');
      await expect(page.getByTestId('visit-edit')).toHaveText('Review new plan');
      await expect(other).toContainText('Complete');
      await capture(row, 'moved');
      await page.getByTestId('visit-edit').click();
      await page.getByTestId('visit-points').fill('South wall');
      await submit.click();
      await expect(dialog.getByRole('alert')).toContainText('Update and review the changed room drawing in kickoff first.');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await drawing('South wall', 370);
      await page.reload();
      await page.getByTestId('visit-edit').click();
      await page.getByTestId('visit-points').fill('South wall');
      await save();
      await expect(row).toContainText('On hold');
      await expect(button('dispatch')).toHaveText('Review');
      for (const key of ['work', 'test', 'qc', 'placement', 'conceal']) await expect(button(key)).toHaveText('Record');
      await expect(check('point-0-wide')).toContainText('South wall · Wide view');
      await expect(check('point-0-wide')).toContainText('Waiting for evidence');
      await details.locator('summary').click();
      const old = details.locator('ol li').filter({ hasText: 'East wall · Wide view' });
      await expect(old).toContainText('Previous plan');
      await expect(old.getByRole('link', { name: 'Open evidence 1' })).toBeVisible();
      await old.scrollIntoViewIfNeeded();
      await expect.poll(() => old.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
      await capture(old, 'old-evidence');
      await expect(other).toContainText('Complete');
      await row.click();
      await capture(page.getByTestId('field-visits'), 'reissued');
      await other.click();
      await expect(check('qc')).toContainText('Verified');
      await expect(check('test')).toContainText('Verified');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    });
  } finally {
    // Keep these synthetic rooms out of other tests' daily lists, photo feeds and purchasing queues.
    const db = new pg.Client({ connectionString: E2E_DB });
    await db.connect();
    try {
      await db.query('update core.field_visits set cancelled_at=now() where job_id=$1', [jobId]);
      await db.query('update core.photos set deleted_at=now() where job_id=$1', [jobId]);
      await db.query('update layout.plans set deleted_at=now() where core_project_id=$1', [jobId]);
      await db.query("update projects.projects set status='Archived' where core_project_id=$1", [jobId]);
      await db.query("update core.projects set status='completed' where id=$1", [jobId]);
    } finally { await db.end(); }
  }
});

// Sign in the browser: prepare and send an agreement, then a client signs it without an account.
import { makeDocx } from '../server/fixtures/docx';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { login } from './login';
import { openSection } from './nav';

async function samplePdf(path: string) {
  const d = await PDFDocument.create();
  const p = d.addPage([612, 792]);
  p.drawText('SERVICE AGREEMENT', { x: 200, y: 720, size: 18 });
  p.drawText('Client signature: ______________________', { x: 60, y: 200, size: 12 });
  await writeFile(path, await d.save());
}

async function senderSettings(request: APIRequestContext, baseURL: string) {
  const res = await request.put('/api/sign/settings', {
    headers: { Origin: baseURL },
    data: { businessName: 'ProTech Audio & Video', senderName: 'ProTech', senderEmail: 'sign@protech.example', reminderDays: 3, expirationDays: 30, logoUrl: '', brandColor: '#176b5b' },
  });
  expect(res.status()).toBe(200);
}

type FieldSpec = { type: 'signature' | 'initials' | 'date' | 'text' | 'checkbox' | 'name'; who?: number; required?: boolean; label?: string };
const SIZES = { signature: [0.26, 0.055], initials: [0.1, 0.05], date: [0.16, 0.032], text: [0.24, 0.032], checkbox: [0.03, 0.022], name: [0.22, 0.032] } as const;

/** Uploads a one-page PDF and, if people are given, saves them with their fields; optionally sends and copies the first person's link. */
async function createAgreement(page: Page, baseURL: string, opts: { title: string; people?: Array<{ name: string; email: string; requireCode?: boolean }>; fields?: FieldSpec[]; message?: string; send?: boolean }) {
  const headers = { Origin: baseURL };
  const d = await PDFDocument.create();
  d.addPage([612, 792]).drawText(opts.title, { x: 60, y: 720, size: 16 });
  const bytes = Buffer.from(await d.save());
  const up = await (await page.request.post('/api/sign/uploads', { headers, data: { name: 'agreement.pdf', size: bytes.length, contentType: 'application/pdf' } })).json();
  await page.request.put(up.url, { headers: { ...headers, 'Content-Type': 'application/octet-stream' }, data: bytes });
  const doc = await (await page.request.post('/api/sign/documents', { headers, data: { uploadId: up.uploadId, title: opts.title } })).json();
  const people = (opts.people ?? []).map((p) => ({ id: randomUUID(), role: 'Client', order: 1, requireCode: false, ...p }));
  const specs: FieldSpec[] = opts.fields ?? people.map((_, who) => ({ type: 'signature' as const, who }));
  const fields = specs.map((f, i) => ({
    id: randomUUID(), recipientId: people[f.who ?? 0]!.id, type: f.type, page: 1, x: 0.1, y: 0.1 + i * 0.12,
    width: SIZES[f.type][0], height: SIZES[f.type][1], required: f.required ?? f.type !== 'checkbox', label: f.label ?? '',
  }));
  if (people.length) {
    const saved = await page.request.put(`/api/sign/documents/${doc.id}`, { headers, data: { title: opts.title, sequential: false, message: opts.message ?? '', expirationDays: 30, recipients: people, fields } });
    expect(saved.status()).toBe(200);
  }
  let link = '';
  if (opts.send) {
    expect((await page.request.post(`/api/sign/documents/${doc.id}/actions`, { headers, data: { action: 'send' } })).status()).toBe(200);
    link = await newLink(page, baseURL, doc.id, people[0]!.id);
  }
  return { id: doc.id as string, people, fields, link };
}

async function newLink(page: Page, baseURL: string, docId: string, recipientId: string) {
  const res = await page.request.post(`/api/sign/documents/${docId}/actions`, { headers: { Origin: baseURL }, data: { action: 'link', recipientId } });
  expect(res.status()).toBe(200);
  return (await res.json()).url as string;
}

async function signAsClient(page: Page, url: string) {
  await page.goto(new URL(url).pathname);
  await expect(page.getByTestId('text-signing-title')).toBeVisible();
  await page.locator('[data-testid^="sign-field-"]').first().click();
  await page.getByTestId('tab-type').click();
  await expect(page.getByTestId('input-typed-signature')).not.toHaveValue('');
  await page.getByTestId('button-apply-signature').click();
  await page.getByTestId('checkbox-consent').click();
  await page.getByTestId('button-finish-signing').click();
  await expect(page.getByTestId('signing-notice')).toContainText(/signed/i);
}

test('prepare, send and sign an agreement; the staff page shows it completed', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'The field editor is a desktop task; phone signing is tested below.');
  const pdfPath = info.outputPath('agreement.pdf');
  await samplePdf(pdfPath);
  await login(page, 'pm@e2e.test');
  await senderSettings(page.request, baseURL!);

  await page.goto('/sign/documents/new');
  await page.getByTestId('input-file').setInputFiles(pdfPath);
  await page.getByRole('button', { name: 'Remove selected file' }).press('Enter');
  await expect(page.getByTestId('button-remove-file')).toHaveCount(0);
  await expect(page.getByTestId('input-file')).toHaveValue('');
  await page.getByTestId('input-file').setInputFiles(pdfPath);
  await expect(page.getByTestId('button-remove-file')).toBeVisible();
  await page.getByTestId('input-title').fill('Lee service agreement');
  await page.getByTestId('button-upload').click();
  await expect(page).toHaveURL(/\/sign\/documents\/[0-9a-f-]{36}$/);
  await expect(page.locator('[data-overlay]').first()).toBeVisible({ timeout: 15000 }); // PDF preview rendered

  await page.getByTestId('button-add-recipient').click();
  await page.getByTestId('input-recipient-name-0').fill('Jo Lee');
  await page.getByTestId('input-recipient-email-0').fill('jo.lee@example.com');
  await page.getByTestId('tab-fields').click();
  await page.getByTestId('tool-signature').click();
  await page.locator('[data-overlay]').first().click({ position: { x: 200, y: 500 } });
  await expect(page.locator('[data-testid^="field-"]')).toHaveCount(1);
  await page.getByTestId('button-save-draft').click();
  await expect(page.getByTestId('text-save-state')).toHaveText('All changes saved');
  await page.getByTestId('button-send').click();
  await page.getByTestId('button-confirm-send').click();
  await expect(page.locator('[data-testid^="row-recipient-"]')).toBeVisible();

  // Email is off in ProTech OS for now, so staff copy a fresh link (SGN-036).
  await page.locator('[data-testid^="button-link-"]').first().click();
  const url = await page.getByTestId('input-signing-link').inputValue();
  expect(url).toMatch(/\/sign\/[A-Za-z0-9_-]{43}$/);

  const client = await (await browser.newContext()).newPage();
  await signAsClient(client, url);
  await client.close();

  await page.reload();
  await expect(page.getByTestId('status-Completed').first()).toBeVisible();
  await expect(page.getByTestId('link-download-certificate')).toHaveCount(0); // inside the Downloads menu
  await page.getByTestId('button-downloads').click();
  await expect(page.getByTestId('link-download-certificate')).toBeVisible();
});

test('a client signs on a phone', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== 'phone', 'Phone only.');
  await login(page, 'admin@e2e.test');
  await senderSettings(page.request, baseURL!);
  const h = { headers: { Origin: baseURL! } };
  const pdfPath = info.outputPath('agreement.pdf');
  await samplePdf(pdfPath);
  const { readFile } = await import('node:fs/promises');
  const bytes = await readFile(pdfPath);
  const up = await (await page.request.post('/api/sign/uploads', { ...h, data: { name: 'a.pdf', size: bytes.length, contentType: 'application/pdf' } })).json();
  await page.request.put(up.url, { ...h, headers: { ...h.headers, 'Content-Type': 'application/octet-stream' }, data: bytes });
  const doc = await (await page.request.post('/api/sign/documents', { ...h, data: { uploadId: up.uploadId, title: 'Phone agreement' } })).json();
  const rid = randomUUID();
  await page.request.put(`/api/sign/documents/${doc.id}`, {
    ...h,
    data: {
      title: 'Phone agreement', sequential: false, message: '', expirationDays: 30,
      recipients: [{ id: rid, name: 'Sam Park', email: 'sam@example.com', role: 'Client', order: 1, requireCode: false }],
      fields: [{ id: randomUUID(), recipientId: rid, type: 'signature', page: 1, x: 0.1, y: 0.7, width: 0.26, height: 0.055, required: true }],
    },
  });
  expect((await page.request.post(`/api/sign/documents/${doc.id}/actions`, { ...h, data: { action: 'send' } })).status()).toBe(200);
  const { url } = await (await page.request.post(`/api/sign/documents/${doc.id}/actions`, { ...h, data: { action: 'link', recipientId: rid } })).json();
  const ctx = await browser.newContext({ ...info.project.use });
  const phone = await ctx.newPage();
  await signAsClient(phone, url);
  await ctx.close();
});

test('the editor: recipients, the six field types, moving, resizing, deleting and the before-sending checklist', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'The field editor is a desktop task.');
  await login(page, 'pm@e2e.test');
  await senderSettings(page.request, baseURL!);
  const { id } = await createAgreement(page, baseURL!, { title: 'Editor agreement' });
  await page.goto(`/sign/documents/${id}`);
  const overlay = page.locator('[data-overlay]').first();
  await expect(overlay).toBeVisible({ timeout: 15000 });

  // SGN-015: Send stays disabled while "Before sending" lists a problem.
  const problems = page.getByTestId('list-send-problems');
  await expect(problems).toContainText('Add at least one recipient.');
  await expect(page.getByTestId('button-send')).toBeDisabled();

  // SGN-009, SGN-010: recipients and the sign-in-order switch.
  await page.getByTestId('button-add-recipient').click();
  await expect(problems).toContainText('Recipient 1 needs a name and valid email.');
  await expect(problems).toContainText('Recipient 1 has no fields to fill.');
  await page.getByTestId('input-recipient-name-0').fill('Jo Lee');
  await page.getByTestId('input-recipient-email-0').fill('jo.lee@example.com');
  await page.getByTestId('button-add-recipient').click();
  await page.getByTestId('input-recipient-name-1').fill('Sam Park');
  await page.getByTestId('input-recipient-email-1').fill('sam.park@example.com');
  await expect(problems).toContainText('Jo Lee has no fields to fill.');
  await expect(problems).toContainText('Sam Park has no fields to fill.');
  await page.getByTestId('switch-sequential').click();
  await expect(page.getByTestId('input-recipient-order-1')).toBeVisible();
  await page.getByTestId('switch-sequential').click();
  await expect(page.getByTestId('input-recipient-order-1')).toHaveCount(0);

  // SGN-011, SGN-012: one field of each type for Jo, then a signature for Sam.
  await page.getByTestId('tab-fields').click();
  await page.getByTestId('chip-recipient-0').press('Enter');
  await expect(page.getByTestId('chip-recipient-0')).toHaveAttribute('aria-pressed', 'true');
  const fields = page.locator('[data-overlay] [data-testid^="field-"]');
  await page.getByTestId('tool-initials').press('Space');
  await expect(page.getByTestId('tool-initials')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Cancel', exact: true }).press('Enter');
  await expect(page.getByTestId('tool-initials')).toHaveAttribute('aria-pressed', 'false');
  await expect(fields).toHaveCount(0);
  const types = ['signature', 'initials', 'date', 'text', 'checkbox', 'name'] as const;
  for (const [i, t] of types.entries()) {
    await page.getByTestId(`tool-${t}`).click();
    await overlay.click({ position: { x: 160, y: 60 + i * 70 } });
    await expect(fields).toHaveCount(i + 1);
  }
  await expect(problems).not.toContainText('Jo Lee');
  await page.getByTestId('chip-recipient-1').click();
  await expect(page.getByTestId('chip-recipient-0')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByTestId('chip-recipient-1')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTestId('tool-signature').click();
  await overlay.click({ position: { x: 440, y: 500 } });
  await expect(fields).toHaveCount(7);
  await expect(problems).toHaveCount(0);
  await expect(page.getByTestId('button-send')).toBeEnabled();

  await page.getByTestId('button-save-draft').click();
  await expect(page.getByTestId('text-save-state')).toHaveText('All changes saved');
  type Doc = { message: string; expirationDays: number; recipients: Array<{ id: string; name: string }>; fields: Array<{ id: string; recipientId: string; type: string; width: number; height: number; required: boolean }> };
  let doc = (await (await page.request.get(`/api/sign/documents/${id}`)).json()) as Doc;
  const jo = doc.recipients.find((r) => r.name === 'Jo Lee')!;
  const joFields = doc.fields.filter((f) => f.recipientId === jo.id);
  expect(Object.fromEntries(joFields.map((f) => [f.type, [f.width, f.height, f.required]]))).toEqual({
    signature: [0.26, 0.055, true], initials: [0.1, 0.05, true], date: [0.16, 0.032, true], text: [0.24, 0.032, true], checkbox: [0.03, 0.022, false], name: [0.22, 0.032, true],
  });
  const idOf = (type: string) => joFields.find((f) => f.type === type)!.id;

  // Drag to move, drag the corner to resize.
  await page.evaluate(() => window.scrollTo(0, 0));
  const sig = page.getByTestId(`field-${idOf('signature')}`);
  const before = (await sig.boundingBox())!;
  await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await page.mouse.down();
  await page.mouse.move(before.x + before.width / 2 + 80, before.y + before.height / 2, { steps: 8 });
  await page.mouse.up();
  const moved = (await sig.boundingBox())!;
  expect(moved.x).toBeGreaterThan(before.x + 50);
  const handle = (await page.getByTestId(`resize-${idOf('signature')}`).boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 40, handle.y + 20, { steps: 8 });
  await page.mouse.up();
  expect((await sig.boundingBox())!.width).toBeGreaterThan(moved.width + 20);
  await page.getByTestId('input-field-label').fill('Client signs here');
  await expect(sig).toContainText('Client signs here *');

  // Delete removes the selected field; Escape clears the selection.
  await page.getByTestId(`field-${idOf('initials')}`).click();
  await expect(page.getByTestId('panel-selected-field')).toContainText('Initials');
  await page.keyboard.press('Delete');
  await expect(fields).toHaveCount(6);
  await page.getByTestId(`field-${idOf('date')}`).click();
  await expect(page.getByTestId('panel-selected-field')).toContainText('Date');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('panel-selected-field')).toHaveCount(0);

  // Removing a recipient removes their fields.
  await page.getByTestId('tab-recipients').click();
  await page.getByTestId('button-remove-recipient-0').click();
  await expect(fields).toHaveCount(1);

  // SGN-013: message and expiry.
  await page.getByTestId('tab-message').click();
  await page.getByTestId('input-message').fill('Please sign by Friday.');
  await page.getByTestId('input-expiration').fill('7');
  await page.getByTestId('button-save-draft').click();
  await expect(page.getByTestId('text-save-state')).toHaveText('All changes saved');
  doc = (await (await page.request.get(`/api/sign/documents/${id}`)).json()) as Doc;
  expect(doc).toMatchObject({ message: 'Please sign by Friday.', expirationDays: 7 });
  expect(doc.recipients.map((r) => r.name)).toEqual(['Sam Park']);
  expect(doc.fields).toHaveLength(1);

  // SGN-041 (changed, A-SGN-07): drafts can be deleted from the editor.
  await page.getByTestId('button-delete-draft').click();
  await page.getByTestId('button-confirm-delete-draft').click();
  await expect(page).toHaveURL(/\/sign\/documents$/);
  expect((await page.request.get(`/api/sign/documents/${id}`)).status()).toBe(404);
});

test('a signer sees only their fields, draws a signature, types initials and watches progress; staff see the history', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'Drawn with a mouse; phone signing is tested above.');
  await login(page, 'pm@e2e.test');
  await senderSettings(page.request, baseURL!);
  const { id, people, fields, link } = await createAgreement(page, baseURL!, {
    title: 'Fill-in agreement', message: 'Please sign by Friday.', send: true,
    people: [{ name: 'Jo Lee', email: 'jo.fill@example.com' }, { name: 'Sam Park', email: 'sam.fill@example.com' }],
    fields: [{ type: 'signature' }, { type: 'initials' }, { type: 'text', label: 'Lot number' }, { type: 'checkbox' }, { type: 'date' }, { type: 'name' }, { type: 'signature', who: 1 }],
  });
  const field = (type: string) => signer.getByTestId(`sign-field-${fields.find((f) => f.type === type && f.recipientId === people[0]!.id)!.id}`);

  const signer = await (await browser.newContext()).newPage();
  await signer.goto(new URL(link).pathname);
  // SGN-019: title, "For", the sender's message, and only this signer's fields; name and date filled in.
  await expect(signer.getByTestId('text-signing-title')).toHaveText('Fill-in agreement');
  await expect(signer.getByText('For Jo Lee')).toBeVisible();
  await expect(signer.getByText('Please sign by Friday.')).toBeVisible();
  await expect(signer.getByText(/Nothing is submitted until you choose/)).toBeVisible();
  await expect(signer.locator('[data-testid^="sign-field-"]')).toHaveCount(6);
  await expect(field('date')).toHaveValue(new Date().toISOString().slice(0, 10));
  await expect(field('name')).toHaveValue('Jo Lee');
  await expect(field('name')).toHaveAttribute('readonly', '');

  // Verify the PDF and its targets scale together, even on a wide desktop.
  const pdf = signer.locator('[data-page="1"]');
  const width = () => pdf.evaluate(el => el.getBoundingClientRect().width);
  const baseWidth = await width();
  const fit = signer.getByRole('button', { name: 'Fit to width' });
  for (const percent of [150, 200, 250]) {
    await signer.getByRole('button', { name: 'Zoom in' }).click();
    await expect(fit).toHaveText(`${percent}%`);
    await expect.poll(width).toBe(Math.floor(baseWidth * percent / 100));
    await expect.poll(() => field('signature').evaluate(el => el.getBoundingClientRect().left - el.closest('[data-page]')!.getBoundingClientRect().left))
      .toBeCloseTo(Math.floor(baseWidth * percent / 100) * 0.1, 1);
  }
  await fit.press('Enter');
  await expect.poll(width).toBe(baseWidth);

  // SGN-021: progress and "Go to next field".
  const progress = signer.getByTestId('text-progress');
  await expect(progress).toHaveText('2 of 5 required fields complete');
  await expect(signer.getByTestId('button-finish-signing')).toBeDisabled();
  await signer.getByTestId('button-next-field').click();
  await field('text').fill('Lot 12');
  await expect(progress).toHaveText('3 of 5 required fields complete');

  // SGN-022: draw (with Clear), then type initials.
  await field('signature').click();
  const canvas = signer.getByTestId('canvas-signature');
  const apply = signer.getByTestId('button-apply-signature');
  await expect(canvas).toBeVisible();
  await expect(apply).toBeDisabled();
  await signer.waitForTimeout(300); // the pad attaches just after the dialog opens
  const draw = async () => {
    const c = (await canvas.boundingBox())!;
    await signer.mouse.move(c.x + 30, c.y + c.height / 2);
    await signer.mouse.down();
    for (let i = 1; i <= 10; i++) await signer.mouse.move(c.x + 30 + i * 25, c.y + c.height / 2 + (i % 2 ? -20 : 20), { steps: 3 });
    await signer.mouse.up();
  };
  await draw();
  await expect(apply).toBeEnabled();
  await signer.getByTestId('button-clear-signature').click();
  await expect(apply).toBeDisabled();
  await draw();
  await apply.click();
  await expect(field('signature').locator('img')).toBeVisible();
  await expect(progress).toHaveText('4 of 5 required fields complete');
  await expect(signer.getByRole('dialog')).toHaveCount(0); // the signature dialog has finished closing
  await field('initials').click();
  await signer.getByTestId('tab-type').click();
  await expect(signer.getByTestId('input-typed-signature')).toHaveValue('JL');
  await apply.click();
  await expect(progress).toHaveText('5 of 5 required fields complete');
  await expect(signer.getByTestId('button-next-field')).toHaveCount(0);
  await field('checkbox').click();
  await expect(field('checkbox')).toHaveText('X');
  await expect(field('checkbox')).toHaveAttribute('aria-pressed', 'true');

  // SGN-024: consent first.
  await expect(signer.getByTestId('button-finish-signing')).toBeDisabled();
  await signer.getByTestId('checkbox-consent').click();
  await signer.getByTestId('button-finish-signing').click();
  await expect(signer.getByTestId('signing-notice')).toContainText('Signed. Thank you.');
  await expect(signer.getByTestId('signing-notice')).toContainText("We're waiting on the remaining signers");
  // SGN-027: coming back shows "already signed".
  await signer.reload();
  await expect(signer.getByTestId('signing-notice')).toContainText("You've already signed this.");
  await signer.context().close();

  const sam = await (await browser.newContext()).newPage();
  await signAsClient(sam, await newLink(page, baseURL!, id, people[1]!.id));
  await sam.context().close();

  // SGN-034, SGN-042, SGN-032, SGN-040 on the staff page.
  await page.goto(`/sign/documents/${id}`);
  await expect(page.getByTestId('status-Completed').first()).toBeVisible();
  await expect(page.locator('[data-testid^="row-recipient-"] [data-testid="status-Signed"]')).toHaveCount(2);
  const events = page.locator('[data-testid^="audit-"]');
  await expect(events.filter({ hasText: 'Electronic signature consent' })).toHaveCount(2);
  await expect(events.filter({ hasText: /Signature (drawn and typed|typed and drawn)\./ })).toHaveCount(1);
  await page.getByTestId('button-more').click();
  await page.getByTestId('menu-verify').click();
  await expect(page.getByText('Stored PDF and audit event hash chain both pass integrity verification.').first()).toBeVisible();
  // The first menu can still be closing when verification succeeds. Wait for its items to unmount.
  await expect(page.getByTestId('menu-verify')).toHaveCount(0);
  await page.getByTestId('button-more').click();
  await expect(page.getByTestId('menu-duplicate')).toBeVisible();
  await page.getByTestId('menu-duplicate').click();
  await expect(page.getByTestId('input-draft-title')).toHaveValue('Fill-in agreement (copy)');
});

test('signer notices: a bad link, declining, and asking for an emailed code', async ({ page, browser, baseURL }, info) => {
  await login(page, 'admin@e2e.test');
  await senderSettings(page.request, baseURL!);
  const ctx = await browser.newContext({ ...info.project.use });
  const signer = await ctx.newPage();
  const notice = signer.getByTestId('signing-notice');
  await signer.goto(`/sign/${'A'.repeat(43)}`);
  await expect(notice).toContainText('This link is no longer active.');

  // SGN-026: declining closes it for everyone.
  const tag = `${info.project.name}-${Date.now().toString(36)}`;
  const declined = await createAgreement(page, baseURL!, { title: `Decline ${tag}`, people: [{ name: 'Dee Cline', email: `dee.${tag}@example.com` }], send: true });
  await signer.goto(new URL(declined.link).pathname);
  await signer.getByTestId('button-decline').click();
  await signer.getByTestId('input-decline-reason').fill('Wrong price');
  await signer.getByTestId('button-confirm-decline').click();
  await expect(notice).toContainText('You declined to sign.');
  await signer.reload();
  await expect(notice).toContainText('This link is no longer active.');
  expect((await (await page.request.get(`/api/sign/documents/${declined.id}`)).json()).status).toBe('Declined');

  // SGN-023: the code box; Finish needs six digits; a wrong code is refused.
  const coded = await createAgreement(page, baseURL!, { title: `Code ${tag}`, people: [{ name: 'Cody Code', email: `cody.${tag}@example.com`, requireCode: true }], send: true });
  await signer.goto(new URL(coded.link).pathname);
  await expect(signer.getByTestId('input-code')).toBeVisible();
  await signer.getByTestId('button-request-code').click();
  await expect(signer.getByTestId('text-code-message')).toHaveText('A verification code has been queued for your email.');
  await signer.locator('[data-testid^="sign-field-"]').first().click();
  await signer.getByTestId('tab-type').click();
  await signer.getByTestId('button-apply-signature').click();
  await signer.getByTestId('checkbox-consent').click();
  await expect(signer.getByTestId('button-finish-signing')).toBeDisabled();
  await signer.getByTestId('input-code').fill('12345');
  await expect(signer.getByTestId('button-finish-signing')).toBeDisabled();
  await signer.getByTestId('input-code').fill('000000');
  await expect(signer.getByTestId('button-finish-signing')).toBeEnabled();
  await signer.getByTestId('button-finish-signing').click();
  await expect(signer.getByTestId('text-sign-error')).toHaveText(/Verification code is incorrect\.|Request a new verification code\./);
  await ctx.close();
});

test('Sign has one document search and a single way back from upload', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/sign');
  await openSection(page, 'link-nav-documents');
  await expect(page.getByLabel('Search documents', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'New document', exact: true }).click();
  await expect(page).toHaveURL(/\/sign\/documents\/new$/);
  await expect(page.getByLabel('Search documents', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(page).toHaveURL(/\/sign\/documents$/);
  await expect(page.getByLabel('Search documents', { exact: true })).toBeVisible();
});

test('dashboard counts, the document list, remind and void, readiness, contacts and templates', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop only.');
  await login(page, 'pm@e2e.test');
  await senderSettings(page.request, baseURL!);
  const tag = Date.now().toString(36);
  const sent = await createAgreement(page, baseURL!, { title: `Counted ${tag}`, people: [{ name: 'Cara Count', email: `cara.${tag}@example.com` }], send: true });

  // SGN-053: the tiles show the server's counts.
  await page.goto('/sign');
  const dash = await (await page.request.get('/api/sign/dashboard')).json();
  await expect(page.getByTestId('stat-Awaiting signature')).toHaveText(String(dash.awaiting));
  await expect(page.getByTestId('stat-Completed')).toHaveText(String(dash.completed));
  await expect(page.getByTestId('stat-Drafts')).toHaveText(String(dash.drafts));
  await expect(page.getByTestId('stat-All documents')).toHaveText(String(dash.total));
  await expect(page.getByTestId(`row-recent-${sent.id}`)).toContainText(`Counted ${tag}`);

  // Search by signer email, open, remind, then void (SGN-035, SGN-037).
  await openSection(page, 'link-nav-documents');
  await page.getByPlaceholder('Search documents').fill(`cara.${tag}`); // the shell has its own search box too
  await expect(page.locator('[data-testid^="row-document-"]')).toHaveCount(1);
  await page.getByTestId(`row-document-${sent.id}`).click();
  await expect(page.getByTestId('status-Sent').first()).toBeVisible();
  await page.getByTestId('button-remind').click();
  await expect(page.getByText('Reminder queued. Previous signing links have been replaced.').first()).toBeVisible();
  await page.getByTestId('button-remind').click();
  await expect(page.getByTestId('text-action-error')).toHaveText('Wait a minute before sending another reminder.');
  await page.getByTestId('button-more').click();
  await page.getByTestId('menu-void').click();
  await page.getByTestId('button-confirm-destructive').click();
  await expect(page.getByTestId('status-Voided').first()).toBeVisible();
  await expect(page.getByTestId('button-remind')).toHaveCount(0);

  // SGN-047: readiness and the read-only notification address.
  await openSection(page, 'link-nav-settings');
  await expect(page.getByTestId('ready-Sender address')).toContainText('Ready');
  await expect(page.getByTestId('ready-Email delivery')).toBeVisible();
  await expect(page.getByTestId('ready-File storage')).toContainText('Ready');
  await expect(page.getByTestId('text-admin-email')).toBeDisabled();

  // SGN-045: add, search, remove a contact.
  await openSection(page, 'link-nav-contacts');
  await page.getByTestId('button-add-contact').click();
  await page.getByTestId('input-contact-name').fill(`Ann ${tag}`);
  await page.getByTestId('input-contact-email').fill(`ann.${tag}@example.com`);
  await page.getByTestId('input-contact-company').fill('Ann Co');
  await page.getByTestId('button-save-contact').click();
  await expect(page.getByTestId('input-contact-name')).toBeHidden(); // typing while the dialog closes is lost
  await page.getByTestId('input-search-contacts').fill(`ann.${tag}`);
  const contactRows = page.locator('[data-testid^="row-contact-"]');
  await expect(contactRows).toHaveCount(1);
  await expect(contactRows).toContainText('Ann Co');
  await contactRows.locator('[data-testid^="button-delete-contact-"]').click();
  await page.getByTestId('button-confirm-delete-contact').click();
  await expect(contactRows).toHaveCount(0);

  // SGN-043, SGN-044: template from a document, use it, delete it.
  await openSection(page, 'link-nav-templates');
  await page.getByTestId('button-new-template').click();
  await page.getByTestId('select-template-document').click();
  await page.getByRole('option', { name: `Counted ${tag}` }).click();
  await page.getByTestId('input-template-name').fill(`Tpl ${tag}`);
  await page.getByTestId('input-template-category').fill('Installs');
  await page.getByTestId('button-save-template').click();
  const card = page.locator('[data-testid^="card-template-"]').filter({ hasText: `Tpl ${tag}` });
  await expect(card).toContainText('1 signer · 1 fields');
  await card.locator('[data-testid^="button-use-template-"]').click();
  await expect(page.getByTestId('input-draft-title')).toHaveValue(`Tpl ${tag}`);
  await expect(page.getByTestId('list-send-problems')).toContainText('Recipient 1 needs a name and valid email.');
  await openSection(page, 'link-nav-templates');
  await card.locator('[data-testid^="button-delete-template-"]').click();
  await page.getByTestId('button-confirm-delete-template').click();
  await expect(card).toHaveCount(0);
});

test('Sign pages need Sign access: a technician gets "Page not found", a signed-out visitor goes to the login', async ({ page, browser }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/sign/documents');
  await expect(page.getByTestId('text-not-found')).toBeVisible();
  await expect(page.getByTestId('link-nav-documents')).toHaveCount(0);
  const ctx = await browser.newContext();
  const anon = await ctx.newPage();
  await anon.goto('/sign/documents');
  await expect(anon).toHaveURL(/\/login$/);
  await ctx.close();
});

test('the upload page takes only PDF and Word files, fills the title, and turns a Word file into a PDF to prepare', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop only.');
  await login(page, 'pm@e2e.test');
  await page.goto('/sign/documents/new');
  await page.getByTestId('input-file').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
  await expect(page.getByTestId('text-error')).toHaveText('Only PDF and Word (.docx) files are accepted.');
  await expect(page.getByTestId('button-upload')).toBeDisabled();
  // A broken Word file gets the plain message (SGN-007).
  await page.getByTestId('input-file').setInputFiles({ name: 'Broken.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from('PK\u0003\u0004 not really a docx') });
  await page.getByTestId('button-upload').click();
  await expect(page.getByTestId('text-error')).toContainText('Export this document as a PDF');
  // A real one becomes a two-page PDF and opens in the editor (Ben, Dec 9: free Word → PDF).
  await page.goto('/sign/documents/new');
  await page.getByTestId('input-file').setInputFiles({ name: 'Lee install.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: await makeDocx({ pages: 2 }) });
  await expect(page.getByTestId('input-title')).toHaveValue('Lee install');
  await page.getByTestId('button-upload').click();
  await expect(page).toHaveURL(/\/sign\/documents\/[0-9a-f-]{36}$/, { timeout: 30_000 });
  await expect(page.getByTestId('input-draft-title')).toHaveValue('Lee install');
});

// Bugs these tests found, now fixed (see "Feature → test map" in docs/features/sign.md).
test('Settings: "Save settings" works when no logo is set', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop only.');
  await login(page, 'pm@e2e.test');
  await senderSettings(page.request, baseURL!);
  await page.goto('/sign/settings');
  await page.getByTestId('button-save-settings').click();
  await expect(page.getByText('Settings saved').first()).toBeVisible({ timeout: 5000 });
});

test('Settings: the readiness panel shows the API as ready', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop only.');
  await login(page, 'pm@e2e.test');
  await page.goto('/sign/settings');
  await expect(page.getByTestId('ready-API')).toContainText('Ready', { timeout: 5000 });
});

test('the email log lists a sent agreement\'s queued invitation', async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop only.');
  await login(page, 'pm@e2e.test');
  await senderSettings(page.request, baseURL!);
  const { id } = await createAgreement(page, baseURL!, { title: 'Logged agreement', people: [{ name: 'Lou Log', email: `lou.${Date.now().toString(36)}@example.com` }], send: true });
  await page.goto(`/sign/documents/${id}`);
  await expect(page.locator('[data-testid^="email-event-"]').first()).toBeVisible({ timeout: 5000 });
});

test('"Download records" downloads the backup ZIP', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop', 'Desktop only.');
  await login(page, 'pm@e2e.test');
  await page.goto('/sign');
  const res = await page.request.get((await page.getByTestId('link-export').getAttribute('href'))!);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toBe('application/zip');
});

// Sign in the browser: prepare and send an agreement, then a client signs it without an account.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { PASSWORD } from './users';

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByTestId('input-email').fill(email);
  await page.getByTestId('input-password').fill(PASSWORD);
  await page.getByTestId('button-sign-in').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
}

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

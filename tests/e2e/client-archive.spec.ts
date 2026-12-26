import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { login } from './login';

test('client records show structured household details and searchable, client-scoped PDFs', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const token = randomBytes(16).toString('hex');
  const url = 'https://app.notion.com/p/' + token;
  const name = 'Avery Lane', email = token + '@example.invalid';
  const notes = ['Notion client profile · 2026-12-14', 'Preferred contact — Text',
    'Confirm appointments in advance. Partner Sam. Children Alex and Jamie.', url].join('\n');
  const response = await page.request.post('/api/crm/customers', {
    data: { displayName: name, email, notes }, headers: { Origin: new URL(page.url()).origin },
  });
  expect(response.status()).toBe(201);
  const { id } = await response.json();
  const invoiceId = String(parseInt(token.slice(0, 12), 16));
  const records = [
    { kind: 'profile', name, url, preferred: 'Text', communication: 'Confirm appointments in advance.',
      updated: '2026-12-14', sections: [{ title: 'Household', items: ['Partner: Sam', 'Children: Alex and Jamie'] },
        { title: 'Preferences', items: ['Morning visits work best.'] }] },
    { kind: 'invoice', realm: '123', owner: token, address: '', email, copy: { id: invoiceId,
      number: 'S-123', clientName: name, date: '2026-11-01', asOf: '2026-12-17', dueDate: null,
      currency: 'USD', totalCents: 25000, balanceCents: 0, taxCents: 0,
      lines: [{ name: 'Installation', description: 'Test service', amountCents: 25000, quantity: '1', rate: '250' }] } },
  ];
  await page.goto('/customers');
  await page.getByTestId('button-client-archive').click();
  await page.getByTestId('input-client-archive').setInputFiles({
    name: 'sample.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 1, records })),
  });
  await expect(page.getByTestId('archive-preview')).toContainText('Invoices matched1');
  await page.getByTestId('button-archive-apply').click();
  await expect(page.getByText('Archive imported.')).toBeVisible();
  await page.goto('/customers/' + id);
  await expect(page.getByRole('link', { name: 'Open in Notion' })).toHaveAttribute('href', url);
  await expect(page.getByText('Household', { exact: true })).toBeVisible();
  await expect(page.getByTestId('text-customer-notes')).not.toContainText('https://');
  const pdf = page.getByTestId('invoice-pdf-' + invoiceId);
  await expect(pdf).toContainText('S-123');
  const search = page.getByLabel('Search QuickBooks invoices');
  await search.fill('absent');
  await expect(pdf).toHaveCount(0);
  await search.fill('paid');
  await pdf.click();
  await expect(page).toHaveURL(/invoicePreview=copy/);
  const preview = page.getByTestId('client-invoice-preview');
  await expect(preview.locator('[data-page="1"] canvas')).toBeVisible();
  // The PDF stays in the preview. Its title and actions share the app toolbar.
  const toolbar = page.getByTestId('page-toolbar');
  await expect(toolbar.getByRole('heading', { name: 'Invoice #S-123', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Go back', exact: true })).toHaveCount(1);
  const download = toolbar.getByTestId('download-client-invoice');
  await expect(download).toBeVisible();
  const href = await download.getAttribute('href');
  expect(href).toContain('/customers/' + id + '/invoice-copies/');
  await toolbar.getByRole('button', { name: 'Go back', exact: true }).click();
  await expect(search).toHaveValue('paid');
  await expect(pdf).toBeVisible();
  await expect(page).toHaveURL(new URL('/customers/' + id, page.url()).href);
  const document = await page.request.get(href!);
  expect(document.headers()['content-type']).toContain('application/pdf');
  expect((await document.body()).subarray(0, 5).toString()).toBe('%PDF-');
  expect(await page.evaluate(() => window.document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { emptyDoc } from '../../shared/layout/types';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('a private bug includes the visible PDF, flattened redactions and one conversation after a retry', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  const pdf = await PDFDocument.create();
  pdf.addPage([800, 600]).drawRectangle({ x: 0, y: 0, width: 800, height: 600, color: rgb(1, 0, 0.5) });
  const body = Buffer.from(await pdf.save());
  const doc = emptyDoc();
  doc.floors.push({ id: 'main', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 800, heightPt: 600,
    rotation: 0, legend: { x: 15, y: 15, scale: 1, visible: true } });
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const url = '/api/layout/plans/private-id';
  await page.route('**' + url + '/files/pdf/content', route => route.fulfill({ contentType: 'application/pdf', body }));
  await page.route('**' + url, route => route.fulfill({ json: { id: 'private-id', name: 'Plan', version: 1, doc, files, job: null } }));
  await page.goto('/layout/plans/private-id?person=private-name#secret');
  await page.locator('[data-testid="plan-canvas"] image[href^="blob:"]').waitFor();
  const preview = page.getByTestId('bug-preview');
  const report = page.getByTestId('button-submit-bug');
  const input = page.getByTestId('input-bug');
  const message = 'The device disappears after I zoom in. ' + Date.now();
  await page.getByTestId('button-report-bug').click();
  await expect(report).toBeDisabled();
  await expect(page.getByText('Ben reviews this report', { exact: false })).toBeVisible();
  await input.fill(message);
  await page.getByRole('button', { name: 'Retake' }).click();
  await expect(input).toHaveValue(message);
  await page.getByTestId('bug-redact').click();
  const center = () => preview.evaluate((canvas: HTMLCanvasElement) =>
    Array.from(canvas.getContext('2d')!.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data));
  // A security policy that blocks blob fetches must not drop the PDF from a report.
  expect((await center()).slice(0, 2)).toEqual([255, 0]);
  const box = (await preview.boundingBox())!;
  const draw = async () => {
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
    await page.mouse.up();
  };
  await draw();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  expect((await center()).slice(0, 2)).toEqual([255, 0]);
  await draw();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  const endpoint = '**/api/feedback/bugs';
  await page.route(endpoint, async route => {
    expect((await route.fetch()).ok()).toBe(true);
    await route.fulfill({ status: 503, json: { error: 'Lost response' } });
  }, { times: 1 });
  const sent = page.waitForRequest(endpoint);
  await report.click();
  await expect(page.getByTestId('bug-composer').getByRole('alert')).toBeVisible();
  await expect(input).toHaveValue(message);
  const first = (await sent).postDataJSON();
  expect(first.page).toBe('/layout/plans/record');
  expect(first.sensitive).toBe(true);
  expect(first.screenshot.startsWith('data:image/jpeg;base64,')).toBe(true);
  const retry = page.waitForResponse(endpoint);
  await report.click();
  const response = await retry;
  expect(response.request().postDataJSON().clientId).toBe(first.clientId);
  const { id } = await response.json();
  await page.getByRole('link', { name: 'Open report' }).click();
  await expect(page.getByTestId('bug-detail')).toContainText('Owner review');
  await expect(page.getByTestId('bug-assess')).toHaveCount(0);
  const photo = page.getByTestId('bug-screenshot').locator('img');
  // Reopen the actual JPEG from the private image route, after re-encoding.
  const centerRed = await photo.evaluate(async (img: HTMLImageElement) => {
    await img.decode();
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(img, img.naturalWidth / 2, img.naturalHeight / 2, 1, 1, 0, 0, 1, 1);
    return ctx.getImageData(0, 0, 1, 1).data[0];
  });
  expect(centerRed).toBeLessThan(40);
  await page.getByTestId('input-reply').fill('It happens on the second floor, too.');
  await page.getByTestId('send-reply').click();
  await expect(page.getByTestId('input-reply')).toHaveValue('');
  await page.getByRole('link', { name: 'Bugs', exact: true }).click();
  await expect(page.getByTestId('filter-bugs')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('row-feedback-' + id)).toContainText('1 reply');
  await expect(page.getByText(message, { exact: true })).toHaveCount(1);

  // The disposable test owner has a local worker. No external model or build is run.
  await page.context().clearCookies();
  await login(page, 'admin@e2e.test');
  expect(new URL(page.url()).hostname).toBe('127.0.0.1');
  const owner = await (await page.request.get('/api/auth/me')).json();
  expect(owner.email).toBe('admin@e2e.test');
  const minted = await page.request.post('/api/admin/tokens', {
    data: { userId: owner.id, name: 'Codex · ProTech OS', scopes: ['core:read'] },
  });
  expect(minted.ok()).toBe(true);
  const { token, id: tokenId } = await minted.json();
  try {
    const headers = { Authorization: 'Bearer ' + token };
    const claim = async () => (await (await page.request.post('/api/feedback/bugs/claim', {
      headers, data: { workerId: randomUUID() },
    })).json()).result.job;
    await page.goto('/admin/feedback?kind=bug');
    await page.getByTestId('row-feedback-' + id).getByTestId('feedback-open').click();
    await expect(page.getByTestId('development-build')).toBeDisabled();
    await expect(page.getByTestId('development-plan')).toBeDisabled();
    expect(await claim()).toBeNull();
    await page.getByTestId('bug-assess').click();
    await expect(page.getByTestId('bug-detail')).toContainText('Queued');
    const job = await claim();
    expect(job.id).toBe(id);
    expect(job.image.length).toBeGreaterThan(0);
    const summary = 'Reproduce this by zooming in on a plan with an icon.';
    const result = await page.request.post('/api/feedback/bugs/report', {
      headers, data: { id, lease: job.lease, threadId: randomUUID(), status: 'assessed', summary },
    });
    expect(result.ok()).toBe(true);
    await expect(page.getByTestId('bug-detail')).toContainText(summary, { timeout: 12_000 });
    await expect(page.getByTestId('development-build')).toBeEnabled();
    await expect(page.getByTestId('development-plan')).toBeEnabled();
    expect(await claim()).toBeNull();
  } finally {
    expect((await page.request.post('/api/admin/tokens/' + tokenId + '/revoke')).ok()).toBe(true);
  }
});

test('ordinary reports allow automatic assessment, manual review and text-only fallback', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/design');
  await page.getByTestId('design-button-primary').waitFor();
  await page.getByTestId('button-report-bug').click();
  const composer = page.getByTestId('bug-composer');
  await expect(composer).toContainText('Codex will assess');
  const sensitive = composer.getByRole('checkbox');
  await sensitive.click();
  await expect(composer).toContainText('Ben reviews');
  await sensitive.click();
  await page.getByTestId('input-bug').fill('My password is visible.');
  await expect(sensitive).toBeChecked();
  await expect(sensitive).toBeDisabled();
  await page.getByTestId('input-bug').fill('The button is too wide.');
  await composer.getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByTestId('bug-preview')).toHaveCount(0);
  await page.route('**/api/feedback/bugs', route => route.fulfill({ json: { id: randomUUID() } }));
  const sent = page.waitForRequest('**/api/feedback/bugs');
  await page.getByTestId('button-submit-bug').click();
  const payload = (await sent).postDataJSON();
  expect(payload.sensitive).toBe(false);
  expect(payload.page).toBe('/design');
  expect(payload.screenshot).toBeUndefined();
});

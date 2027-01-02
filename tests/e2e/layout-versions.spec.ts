// Disposable plans only. Server tests separately cover copying files and enforcing the issue lock.
import { expect, test, type Page } from '@playwright/test';
import { emptyDoc } from '../../shared/layout/types';
import { PDFDocument } from 'pdf-lib';

test.use({ serviceWorkers: 'block' });

async function fixture(page: Page, view = false) {
  const user = { id: 'staff', name: 'Taylor', role: 'staff', isAdmin: false, access: { layout: view ? 'view' : 'edit' } };
  const job = { id: 'house', name: 'Maple House' };
  const original = { id: 'source', job, coreProjectId: job.id, name: 'Main layout', status: 'current', issued: false, folder: '',
    seriesId: 'source', version: 7, devices: 0, floors: 0, doc: emptyDoc(), files: [], updatedAt: '2026-12-10T16:15:00Z', updatedByName: 'Taylor' };
  const draft = { ...original, id: 'draft', name: 'Kitchen option', status: 'draft', version: 1, folder: 'Alternatives' };
  const writes: string[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() !== 'GET') writes.push(req.method() + ' ' + path);
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === '/api/layout/jobs/house') return route.fulfill({ json: { job, plans: [draft, original] } });
    if (path.endsWith('/revisions')) return route.fulfill({ json: { items: [{ ...original, version: 6 }] } });
    if (path.endsWith('/save-as')) {
      const body = req.postDataJSON();
      Object.assign(draft, { name: body.name, folder: body.folder, doc: body.doc ?? original.doc });
      return route.fulfill({ json: draft });
    }
    if (path.endsWith('/make-current')) {
      if (!req.postDataJSON().preview) {
        Object.assign(draft, { status: 'current', issued: true, version: 2 });
        Object.assign(original, { status: 'previous', issued: true });
      }
      return route.fulfill({ json: { target: draft, current: original, token: 'reviewed' } });
    }
    if (path.endsWith('/folder')) {
      draft.folder = req.postDataJSON().folder;
      return route.fulfill({ json: draft });
    }
    if (path === '/api/layout/plans/source') {
      if (req.method() === 'PUT') Object.assign(original, { version: original.version + 1, doc: req.postDataJSON().doc });
      return route.fulfill({ json: original });
    }
    if (path === '/api/layout/plans/draft') return route.fulfill({ json: draft });
    return route.fulfill({ json: [] });
  });
  return writes;
}

async function actions(page: Page) {
  await page.getByTestId('layout-editor').waitFor();
  await page.getByTestId(test.info().project.use.isMobile ? 'button-phone-more' : 'button-plan-versions').click();
}

test('Save as preserves edits through a lost response and verifies the new draft before navigating', async ({ page }) => {
  const writes = await fixture(page);
  let fail = true;
  await page.route('**/api/layout/plans/source/save-as', route => {
    if (!fail) return route.fallback();
    fail = false;
    return route.fulfill({ status: 503, json: { error: 'Try again.' } });
  });
  await page.goto('/layout/plans/source');
  // Change the address in the already-visible desktop inspector just before Save as.
  if (!test.info().project.use.isMobile) await page.getByTestId('input-plan-address').fill('8 Maple Way');
  await actions(page);
  await page.getByTestId('button-plan-save-as').click();
  await page.getByTestId('version-name').fill('Kitchen revision');
  await page.getByTestId('version-folder').selectOption('new');
  await page.getByTestId('version-folder-new').fill('Sketches');
  const confirm = page.getByTestId('confirm-plan-revision');
  const nextCopy = () => page.waitForRequest(r => r.url().endsWith('/save-as'));
  const first = nextCopy();
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Try again.');
  await expect(page.getByTestId('version-name')).toHaveValue('Kitchen revision');
  const retry = nextCopy();
  await confirm.click();
  const data = (await first).postDataJSON();
  expect(data).toMatchObject({ expectedVersion: 7, folder: 'Sketches', name: 'Kitchen revision' });
  if (!test.info().project.use.isMobile) expect(data.doc.address).toBe('8 Maple Way');
  expect((await retry).postDataJSON()).toEqual(data);
  await expect(page).toHaveURL(/\/plans\/draft$/);
  await expect(page.getByTestId('layout-editor')).toContainText('Draft · Kitchen revision');
  expect(writes).toEqual(['POST /api/layout/plans/source/save-as']);
});

test('review the active version before issuing, then offer editing only in a separate copy', async ({ page }) => {
  const writes = await fixture(page);
  await page.goto('/layout/plans/draft');
  await actions(page);
  await page.getByTestId('button-plan-issue').click();
  await expect(page.getByTestId('dialog-plan-revision')).toContainText('Main layout');
  expect(writes).toHaveLength(1);
  const sent = page.waitForRequest(r => r.url().endsWith('/make-current'));
  await page.getByTestId('confirm-plan-revision').click();
  expect((await sent).postDataJSON()).toEqual({ expectedVersion: 1, preview: false, token: 'reviewed' });
  await expect(page.getByTestId('layout-editor')).toContainText('Issued · Kitchen option');
  await expect(page.getByTestId('input-plan-pdf-empty')).toHaveCount(0);
  await actions(page);
  await expect(page.getByTestId('button-plan-save-as')).toHaveText('Edit a copy');
  await expect(page.getByTestId('button-plan-issue')).toHaveCount(0);
});

test('installers see clearly labeled drafts under the current plan and can filter project folders', async ({ page }) => {
  const writes = await fixture(page, true);
  await page.goto('/layout/jobs/house');
  const rows = page.getByTestId('list-job-plans').locator('li');
  await expect(rows.first()).toContainText('Current');
  await expect(rows.last()).toContainText('Draft');
  await page.getByTestId('plan-folder-filter').selectOption({ label: 'No folder' });
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Current');
  await page.getByTestId('plan-folder-filter').selectOption({ label: 'Alternatives' });
  await expect(rows).toHaveCount(1);
  await page.getByTestId('link-plan-draft').click();
  await expect(page.getByTestId('layout-editor')).toContainText('Draft · Kitchen option');
  await expect(page.getByTestId('button-plan-versions')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('restore an opening checkpoint into a separate draft and file it without editing the source', async ({ page }) => {
  const writes = await fixture(page);
  await page.goto('/layout/plans/source');
  await actions(page);
  await page.getByTestId('button-plan-save-as').click();
  await page.getByLabel('Copy from').selectOption('6');
  const save = page.waitForRequest(r => r.url().endsWith('/save-as'));
  await page.getByTestId('confirm-plan-revision').click();
  const body = (await save).postDataJSON();
  expect(body).toMatchObject({ recoverVersion: 6, expectedVersion: 7 });
  expect(body).not.toHaveProperty('doc');
  await expect(page).toHaveURL(/\/plans\/draft$/);
  await actions(page);
  await page.getByTestId('button-plan-move-folder').click();
  await page.getByTestId('version-folder').selectOption('new');
  await page.getByTestId('version-folder-new').fill('Recovered');
  const move = page.waitForRequest(r => r.url().endsWith('/folder'));
  await page.getByTestId('confirm-plan-revision').click();
  expect((await move).postDataJSON()).toEqual({ expectedFolder: '', expectedVersion: 1, folder: 'Recovered' });
  await expect(page.getByTestId('dialog-plan-revision')).toHaveCount(0);
  await actions(page);
  await page.getByTestId('button-plan-move-folder').click();
  await expect(page.getByTestId('version-folder')).toHaveValue('folder-Recovered');
  expect(writes).toEqual(['POST /api/layout/plans/source/save-as', 'POST /api/layout/plans/draft/folder']);
});

async function editAddress(page: Page, value: string) {
  const phone = !!test.info().project.use.isMobile;
  if (phone) {
    await actions(page);
    await page.getByRole('menuitem', { name: 'Plan details' }).click();
  }
  await page.getByTestId('input-plan-address').fill(value);
  if (phone) await page.keyboard.press('Escape');
}

test('a concurrent issue permits copying pending changes but never overwriting the issued plan', async ({ page }) => {
  const writes = await fixture(page);
  await page.goto('/layout/plans/source');
  await page.getByTestId('layout-editor').waitFor();
  await page.route('**/api/layout/plans/source/save-as', r => r.fulfill({
    status: 409, json: { code: 'stale', error: 'Another designer issued this plan.' },
  }), { times: 1 });
  await page.route('**/api/layout/plans/source', r => r.request().method() === 'PUT'
    ? r.fulfill({ status: 409, json: { code: 'stale', error: 'Another designer issued this plan.' } })
    : r.fulfill({ json: { id: 'source', job: { id: 'house' }, issued: true, version: 8, updatedByName: 'Peer' } }));
  await editAddress(page, '12 Maple Way');
  // On phones the details drawer closes while the usual autosave runs.
  if (test.info().project.use.isMobile) await expect(page.getByTestId('bar-conflict')).toBeVisible();
  await actions(page);
  await page.getByTestId('button-plan-save-as').click();
  await page.getByTestId('confirm-plan-revision').click();
  await expect(page.getByTestId('dialog-plan-revision')).toContainText('The source plan changed');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('bar-conflict')).toBeVisible();
  await expect(page.getByTestId('button-conflict-keep')).toHaveCount(0);
  await page.getByTestId('button-conflict-copy').click();
  const retry = page.waitForRequest(r => r.url().endsWith('/save-as'));
  await page.getByTestId('confirm-plan-revision').click();
  expect((await retry).postDataJSON()).toMatchObject({ expectedVersion: 8, doc: { address: '12 Maple Way' } });
  await expect(page).toHaveURL(/\/plans\/draft$/);
  expect(writes).toEqual(['POST /api/layout/plans/source/save-as']);
});

test('cancel resumes autosaving with the original opening version', async ({ page }) => {
  await fixture(page);
  await page.goto('/layout/plans/source');
  const save = () => page.waitForRequest(r => r.url().endsWith('/plans/source') && r.method() === 'PUT');
  const first = save();
  await editAddress(page, '8 Maple Way');
  if (test.info().project.use.isMobile) await first;
  await actions(page);
  await page.getByTestId('button-plan-save-as').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  expect((await first).postDataJSON()).toMatchObject({ expectedVersion: 7, openingVersion: 7 });
  await expect(page.getByTestId('text-save-state')).toHaveAttribute('data-state', 'saved');
  const next = save();
  await editAddress(page, 'Main level');
  expect((await next).postDataJSON()).toMatchObject({ expectedVersion: 8, openingVersion: 7 });
});

for (const failure of ['forbidden', 'stale', 'paused']) {
  test('SPA back keeps the local drawing recoverable after ' + failure, async ({ page }) => {
    await fixture(page);
    let puts = 0;
    await page.route('**/api/layout/plans/source', r => {
      if (r.request().method() !== 'PUT') return r.fallback();
      puts++;
      return r.fulfill({
        status: failure === 'stale' ? 409 : 403,
        json: { code: failure, error: 'This change could not be saved.' },
      });
    });
    await page.goto('/layout/jobs/house');
    await page.getByTestId('link-plan-source').click();
    await page.getByTestId('layout-editor').waitFor();
    if (failure === 'paused') {
      if (test.info().project.use.isMobile) {
        // System back from the details drawer, before the debounce.
        await actions(page);
        await page.getByRole('menuitem', { name: 'Plan details' }).click();
      }
      await page.getByTestId('input-plan-address').fill('Recover me');
      if (!test.info().project.use.isMobile) {
        await actions(page);
        await page.getByTestId('button-plan-save-as').click();
      }
      await page.goBack();
    } else {
      await editAddress(page, 'Recover me');
      await expect(page.getByTestId('text-save-state')).toHaveAttribute('data-state', failure === 'stale' ? 'conflict' : 'error');
      await page.getByTestId('link-editor-back').click();
    }
    await expect(page.getByTestId('list-job-plans')).toBeVisible();
    await page.getByRole('button', { name: 'Reopen', exact: true }).click();
    await expect(page.getByTestId('bar-conflict')).toContainText('Recovered unsaved changes');
    await page.getByTestId('button-conflict-copy').click();
    const retry = page.waitForRequest(r => r.url().endsWith('/save-as'));
    await page.getByTestId('confirm-plan-revision').click();
    expect((await retry).postDataJSON()).toMatchObject({ doc: { address: 'Recover me' } });
    await expect(page).toHaveURL(/\/plans\/draft$/);
    if (failure === 'paused' && !test.info().project.use.isMobile) expect(puts).toBe(0);
    if (failure === 'stale') expect(puts).toBe(1);
    // A verified copy must release the recovery entry for its source.
    await page.goBack();
    await expect(page.getByTestId('layout-editor')).toContainText('Main layout');
    await expect(page.getByTestId('bar-conflict')).toHaveCount(0);
  });
}

test('a superseded plan cannot download as current and exports as Previous after reopening', async ({ page }) => {
  await fixture(page, true);
  const pdf = await PDFDocument.create();
  pdf.addPage([600, 400]).drawText('Site survey');
  const body = Buffer.from(await pdf.save());
  const doc = emptyDoc();
  doc.floors.push({
    id: 'main', name: 'Main', fileId: 'pdf', pageIndex: 0, widthPt: 600, heightPt: 400, rotation: 0,
    legend: { visible: true, x: 10, y: 10, scale: 1 },
  });
  const files = [{ id: 'pdf', name: 'Main.pdf', size: body.length, pageCount: 1, status: 'ready' }];
  const source = { id: 'source', name: 'Main layout', job: { id: 'house' }, version: 1, status: 'current', issued: true, doc, files };
  await page.route('**/plans/source/files/pdf/content', r => r.fulfill({ contentType: 'application/pdf', body }));
  await page.route('**/api/layout/plans/source', r => r.fulfill({ json: source }));
  await page.goto('/layout/plans/source');
  await page.getByTestId('button-export').click();
  Object.assign(source, { version: 2, status: 'previous' });
  await page.getByTestId('button-download-pdf').click();
  await expect(page.getByTestId('dialog-export')).toContainText('The current plan changed');
  await page.reload();
  await expect(page.getByTestId('layout-editor')).toContainText('Previous · Main layout');
  await page.getByTestId('button-export').click();
  const download = page.waitForEvent('download');
  await page.getByTestId('button-download-pdf').click();
  expect((await download).suggestedFilename()).toMatch(/^PREVIOUS - /);
});

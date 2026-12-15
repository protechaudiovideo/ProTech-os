import { expect, test } from '@playwright/test';

test('Intake waits for pending saves, retries only the original record and hides stale controls', async ({ page }) => {
  const user = { id: 'reviewer', name: 'Reviewer', email: 'reviewer@example.test', isAdmin: true, access: { intake: 'manage' } };
  const records = ['a', 'b'].map(id => ({
    id, name: 'Site ' + id, customerId: 'client-' + id, customerName: 'Client ' + id, pct: 0,
    answers: {}, version: 1, secretsHidden: false, secretsEnabled: false, clientUpdatedAt: null,
  }));
  const writes: { path: string; note: string }[] = [];
  let failFirst!: () => void;
  let finishLoading!: () => void;
  const firstSave = new Promise<void>(resolve => { failFirst = resolve; });
  const secondLoad = new Promise<void>(resolve => { finishLoading = resolve; });
  const base = '/api/intake/intakes';
  await page.setViewportSize({ width: 412, height: 924 });
  await page.route('**/api/**', async route => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path === base) return route.fulfill({ json: records });
    if (path.startsWith(base + '/') && req.method() === 'PATCH') {
      writes.push({ path, note: req.postDataJSON().answers.project_name.notes });
      if (writes.length === 1) {
        await firstSave;
        return route.fulfill({ status: 500, json: { error: 'Temporary failure' } });
      }
      return route.fulfill({ json: {} });
    }
    if (path === base + '/b') await secondLoad;
    const record = records.find(row => path === base + '/' + row.id);
    return route.fulfill({ json: record ?? [] });
  });

  await page.goto('/intake?id=a');
  const picker = page.getByTestId('select-intake');
  const title = page.getByTestId('text-intake-name');
  await expect(title).toHaveText('Site a');
  await page.getByTestId('notes-toggle-project_name').click();
  await page.getByTestId('notes-project_name').fill('Only A');
  await expect.poll(() => writes.length).toBe(1);
  // Make a newer edit while the first request is pending. The retry must keep the latest text.
  await page.getByTestId('notes-project_name').fill('Updated A');
  await page.getByRole('button', { name: 'Sections', exact: true }).click();
  await picker.selectOption('b');
  await expect(picker).toBeDisabled();
  await expect(title).toHaveText('Site a');
  failFirst();
  await expect(page.getByTestId('text-intake-error')).toBeVisible();
  await expect(picker).toHaveValue('a');
  await expect.poll(() => writes.length, { timeout: 10_000 }).toBe(2);
  await expect(page.getByTestId('text-intake-error')).toBeHidden();
  expect(writes).toEqual([
    { path: base + '/a', note: 'Only A' },
    { path: base + '/a', note: 'Updated A' },
  ]);

  await picker.selectOption('b');
  await expect(title).toHaveText('Intake');
  await expect(page.getByTestId('input-client_names')).toHaveCount(0);
  await expect(page.getByTestId('button-intake-client-link')).toBeDisabled();
  await expect(page.getByTestId('button-intake-delete')).toBeDisabled();
  finishLoading();
  await expect(title).toHaveText('Site b');
  await expect(page.getByTestId('button-intake-client-link')).toBeEnabled();
  expect(writes).toHaveLength(2);
});

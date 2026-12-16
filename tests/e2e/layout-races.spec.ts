// Synthetic plans, with responses released after the editor has switched to another plan.
import { expect, test, type Page } from '@playwright/test';
import { emptyDoc } from '../../shared/layout/types';

const plan = (id: string) => ({ id, name: 'Plan ' + id, version: id === 'a' ? 7 : 2, doc: emptyDoc(), files: [], job: null });

test.beforeEach(async ({ page }) => {
  const user = { id: 'designer', name: 'Designer', role: 'admin', isAdmin: true, access: { layout: 'edit' } };
  await page.route('**/api/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/auth/state') return route.fulfill({ json: { user } });
    if (path.startsWith('/api/layout/plans/')) return route.fulfill({ json: plan(path.split('/').pop()!) });
    return route.fulfill({ json: [] });
  });
});

async function switchPlan(page: Page) {
  await page.evaluate(() => history.pushState(null, '', '/layout/plans/b'));
  await expect(page.getByTestId('layout-editor')).toContainText('Plan b');
}

async function edit(page: Page, value: string) {
  const more = page.getByTestId('button-phone-more');
  if (await more.isVisible()) {
    await more.click();
    await page.getByRole('menuitem', { name: 'Plan details' }).click();
  }
  await page.getByTestId('input-plan-address').fill(value);
}

test('a slow plan load cannot replace a later editor', async ({ page }) => {
  const pending = page.waitForEvent('request', r => r.url().endsWith('/api/layout/plans/a'));
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/layout/plans/a', async route => {
    await gate;
    await route.fulfill({ json: plan('a') });
  });
  await page.goto('/layout/plans/a');
  const request = await pending;
  await switchPlan(page);
  release();
  await (await request.response())!.finished();
  await edit(page, 'second plan');
  await expect(page.getByTestId('input-plan-address')).toHaveValue('second plan');
});

for (const status of [200, 409, 503]) {
  test(`a late ${status} from another plan cannot acknowledge or block the current save`, async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const writes: string[] = [];
    await page.route('**/api/layout/plans/*', async route => {
      const req = route.request();
      if (req.method() !== 'PUT') return route.fallback();
      const id = req.url().split('/').pop()!;
      const { expectedVersion, doc } = req.postDataJSON();
      writes.push([id, expectedVersion, doc.address].join('/'));
      if (id === 'a') {
        await gate;
        return route.fulfill({ status, json: status === 200 ? { version: 8 } : { code: 'stale', error: 'Try again' } });
      }
      return route.fulfill({ json: { version: 3 } });
    });
    await page.goto('/layout/plans/a');
    await expect(page.getByTestId('layout-editor')).toBeVisible();
    await edit(page, 'first');
    await expect.poll(() => writes).toEqual(['a/7/first']);
    await switchPlan(page);
    await edit(page, 'second');
    release();
    await expect.poll(() => writes).toEqual(['a/7/first', 'b/2/second']);
    await expect(page.getByTestId('text-save-state')).toHaveAttribute('data-state', 'saved');
    await expect(page.getByTestId('bar-conflict')).toHaveCount(0);
  });
}

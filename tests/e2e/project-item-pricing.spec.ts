import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });

for (const role of ['admin', 'manager', 'technician']) {
  test('Item Details restricts unit prices and preserves inventory edits for ' + role, async ({ page, baseURL }) => {
    const admin = role === 'admin';
    const modules = MODULES.map(m => ({ ...m, level: role === 'technician' ? 'edit' : 'manage' }));
    const user = { id: 'test', name: 'Tester', email: 'test@example.invalid', isAdmin: admin, role,
      access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
    // Match the Projects adapter. OS edit maps to manager and manage maps to admin.
    const projectUser = { ...user, role: role === 'technician' ? 'manager' : 'admin' };
    const project = { id: 'qa', name: 'Sample', status: 'Active', totalItems: 1, stats: {} };
    const item = { id: 'ap', projectId: 'qa', location: 'Den', system: 'Network', itemName: 'Wireless access point',
      qtyRequired: 2, qtyFromLocker: 1, qtyOrdered: 0, installHoursPerUnit: 1, programmingHoursPerUnit: 0 };
    const data: Record<string, unknown> = {
      '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
      '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
      '/api/engineering/tests': { tasks: [] }, '/api/projects/settings/features': {},
      '/api/projects/auth/user': projectUser, '/api/projects/projects': [project],
      '/api/projects/projects/qa': project, '/api/projects/projects/qa/items': [item],
      '/api/projects/projects/qa/comment-counts': {},
      // Include an overprivileged fixture even for non-admins to exercise the UI boundary.
      '/api/projects/items/ap': { ...item, msrpCents: 132595, ourCostCents: 89910, costPerUnit: '932.60', discount: '2.00' },
    };
    await page.route('**/*', route => {
      const { pathname, origin } = new URL(route.request().url());
      if (origin !== new URL(baseURL!).origin) return route.abort();
      if (!pathname.startsWith('/api/')) return route.continue();
      return route.fulfill({ json: data[pathname] ?? [] });
    });
    await page.goto('/jobs/projects/qa');
    const panel = page.getByTestId('project-item-editor');
    const inventory = panel.getByLabel('From Inventory', { exact: true });
    for (const edit of [false, true]) {
      if (edit) {
        await page.getByTestId('button-item-menu-ap').filter({ visible: true }).click();
        await page.getByTestId('menu-edit-ap').click();
      } else {
        await page.getByTestId('button-view-ap').filter({ visible: true }).click();
      }
      await expect(inventory).toHaveValue('1');
      await expect(panel).not.toContainText('From Locker');
      if (admin) {
        const prices = panel.getByTestId('item-unit-prices');
        await expect(prices.locator('dt')).toHaveText(['MSRP', 'Our cost']);
        await expect(prices.locator('dd')).toHaveText(['$1,325.95', '$899.10']);
        if (edit) {
          await panel.getByText('Edit project costs').click();
          await expect(panel.getByLabel('Recorded unit cost')).toHaveValue('932.60');
        }
      } else {
        await expect(panel).not.toContainText(/MSRP|Our cost|Edit project costs|discount|932\.60/i);
        await expect(panel.getByTestId('input-cost-per-unit')).toHaveCount(0);
      }
      if (!edit) {
        await page.keyboard.press('Escape');
        await expect(panel).toBeHidden();
      }
    }
    await inventory.fill('2');
    const save = page.waitForRequest(r => r.method() === 'PATCH' && r.url().endsWith('/api/projects/items/ap'));
    await panel.getByTestId('button-save-item').click();
    const payload = (await save).postDataJSON();
    expect(payload.qtyFromLocker).toBe(2);
    for (const field of ['msrpCents', 'ourCostCents', 'costPerUnit', 'discount', 'installHoursPerUnit', 'programmingHoursPerUnit'])
      expect(payload).not.toHaveProperty(field);
  });
}

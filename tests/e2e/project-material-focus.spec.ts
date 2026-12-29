import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Tester', email: 'tester@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const project = { id: 'qa', name: 'Sample', createdAt: '2026-01-01', status: 'Active', totalItems: 2, stats: {} };
  const item = { id: 'ap', projectId: 'qa', location: 'Office', system: 'Network', itemName: 'Access point', qtyRequired: 1 };
  const data: Record<string, unknown> = {
    '/api/engineering/tests': { tasks: [] },
    '/api/auth/state': { user }, '/api/modules': modules, '/api/inbox/count': { open: 0 },
    '/api/notifications': { items: [], unread: 0 }, '/api/notifications/preferences': { categories: [] },
    '/api/projects/auth/user': user, '/api/projects/settings/features': { features: { project_documents: true } },
    '/api/projects/projects': [project], '/api/projects/projects/qa': project,
    '/api/projects/projects/qa/items': [{ ...item, id: 'ups', itemName: 'Battery backup' }, item],
    '/api/projects/projects/qa/documents': [{
      id: 'doc-0', fileName: 'Floor plan.pdf', category: 'Other', fileSize: 8192, createdAt: '2026-12-15',
      uploadedByName: 'Tester', mimeType: 'application/pdf',
    }],
    '/api/projects/projects/qa/comment-counts': {}, '/api/projects/projects/qa/technician-checklist': { items: [] },
    '/api/projects/items/ap': item,
  };
  await page.route('**/*', route => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== new URL(baseURL!).origin || request.method() !== 'GET') return route.abort();
    return pathname.startsWith('/api/') ? route.fulfill({ json: data[pathname] ?? [] }) : route.continue();
  });

  await page.goto('/jobs/projects/qa');
});

test('material drawers keep keyboard focus inside and restore the exact row or add button', async ({ page }) => {
  const menu = page.getByTestId('button-item-menu-ap').filter({ visible: true });
  const drawer = page.getByTestId('project-item-editor');
  for (const [triggerId, action] of [
    ['button-view-ap', ''],
    ['button-item-menu-ap', 'View Details'],
    ['button-item-menu-ap', 'Edit item'],
    ['button-add-item', ''],
  ]) {
    const opener = page.getByTestId(triggerId).filter({ visible: true });
    await opener.press('Enter');
    if (action) await page.getByRole('menuitem', { name: action }).press('Enter');
    await expect(drawer.getByRole('heading', { name: triggerId === 'button-add-item' ? 'Add New Item' : 'Item Details' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(drawer.locator(':focus')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
    await expect(opener).toBeFocused();
  }

  await menu.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeFocused();
  await expect(drawer).toHaveCount(0);
});

test('Escape returns from delete confirmation to the document action, then to the project', async ({ page }) => {
  const documents = page.getByTestId('button-project-documents').filter({ visible: true });
  await documents.press('Enter');
  const remove = page.getByRole('button', { name: 'Delete Floor plan.pdf' });
  await remove.press('Enter');
  const confirmation = page.getByRole('alertdialog');
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toHaveCount(0);
  await expect(remove).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(documents).toBeFocused();
});

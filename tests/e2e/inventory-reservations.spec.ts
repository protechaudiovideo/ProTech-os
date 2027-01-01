import { test, expect } from '@playwright/test';

test('a reservation opens its source job, even with duplicate names, and returns to only that job’s stock', async ({ page }) => {
  const user = { id: 'person', name: 'Inventory', email: 'viewer@example.test', role: 'admin', isAdmin: true,
    access: { inventory: 'manage', projects: 'manage' } };
  const location = { id: 'loc', slug: 'projects', name: 'Projects', type: 'projects', itemCount: 0, folderCount: 2, lowStockCount: 0 };
  const project = { id: 'p1', name: 'Living room', items: [], status: 'Active', clientName: 'Client' };
  const folder = { id: 'held', name: 'Renamed folder', slug: 'renamed', locationId: location.id, locationSlug: location.slug,
    lineCount: 1, unitCount: 3, unknownCount: 0, links: [{ projectId: project.id, projectName: project.name, lineCount: 1 }] };
  const manual = { ...folder, id: 'manual', name: project.name, slug: 'manual', links: [] };
  const item = { id: 'stock', name: 'Speaker', quantity: 3, category: 'equipment', isReserved: true,
    reservedProjectFolderId: folder.id, folderId: folder.id, projectStatus: 'locker', reservedLocationLabel: 'Warehouse' };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user }, '/api/inventory/auth/me': { user }, '/api/inventory/locations': [location],
    '/api/inventory/stats': { locations: [location], lowStockItems: [], recentItems: [] },
    '/api/inventory/locations/projects/page-data': { location, currentFolder: folder, items: [item], folders: [], folderGroups: [], folderSections: [] },
    '/api/engineering/tests': { tasks: [], editor: false },
    '/api/projects/auth/user': user, '/api/projects/settings/features': { features: { inventory_app: true } },
    '/api/projects/projects': [{ ...project, id: 'p2' }, project], '/api/projects/projects/p1': project,
  };
  await page.route('**/api/**', route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/inventory/reservation-overview') {
      const id = url.searchParams.get('projectId');
      return route.fulfill({ json: { connected: true, pending: [], folders: !id ? [folder, manual] : id === 'p1' ? [folder] : [] } });
    }
    return route.fulfill({ json: fixtures[url.pathname] ?? [] });
  });
  await page.goto('/inventory/inventory');
  await page.getByTestId('reservation-shortcut').click();
  await page.getByTestId('stock-set-aside').click();
  await expect(page.getByTestId('reservation-folder-manual')).toBeVisible();
  await page.getByTestId('reservation-folder-held').click();
  await expect(page.getByTestId('reserved-stock')).toContainText('Speaker');
  await page.getByTestId('open-job-p1').click();
  await expect(page).toHaveURL(/\/jobs\/projects\/living-room-p1$/);
  await page.getByTestId('job-stock').click();
  await expect(page).toHaveURL(/\/inventory\/reservations\?projectId=p1$/);
  await expect(page.getByTestId('reservation-folder-held')).toBeVisible();
  await expect(page.getByTestId('reservation-folder-manual')).toHaveCount(0);
});

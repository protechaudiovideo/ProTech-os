import { expect, test } from '@playwright/test';

test('a folder has one search and only shows matching groups while filtered', async ({ page }) => {
  const user = { id: 'tester', email: 'viewer@example.test', name: 'Reviewer', role: 'admin', access: { inventory: 'manage' } };
  const location = { id: 'wh', name: 'Warehouse', type: 'warehouse', slug: 'warehouse' };
  const folder = { id: 'f', name: 'Inventory', slug: 'stock', locationId: location.id };
  const fixtures: Record<string, unknown> = {
    '/api/auth/state': { user },
    '/api/inventory/auth/me': { user },
    '/api/inventory/locations': [location],
    '/api/inventory/locations/warehouse/page-data': {
      location, currentFolder: folder, folders: [],
      breadcrumbs: [{ ...location, type: 'location' }, { ...folder, type: 'folder' }],
      folderGroups: [{ id: 'a', name: 'Equipment', sortOrder: 1 }, { id: 'b', name: 'Cables', sortOrder: 3 }],
      folderSections: [{ id: 's', name: 'Other supplies', sortOrder: 2 }],
      items: ['Amplifier', 'Speaker wire'].map((name, i) => ({
        id: 'item' + i, name, folderId: 'f', locationId: 'wh', quantity: 2, status: 'good', category: 'equipment',
        groupName: i ? 'Cables' : 'Equipment', tags: i ? ['Wire'] : ['Amp'],
      })),
    },
  };
  await page.route('**/api/**', route => route.fulfill({ json: fixtures[new URL(route.request().url()).pathname] ?? [] }));
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/inventory/location/warehouse/stock');
  const field = page.getByTestId('input-folder-search');
  const cables = page.getByTestId('button-group-cables');
  const match = page.getByTestId('row-item-item0');
  await expect(page.getByText('Warehouse', { exact: true })).toHaveCount(1);
  await expect(page.getByTestId('input-mobile-search')).toHaveCount(0);
  await expect(field).toBeInViewport();
  await expect(cables).toBeVisible();
  await field.fill('Amplifier');
  await expect(page).toHaveURL(/\/location\/warehouse\/stock$/);
  await expect(match).toBeVisible();
  await expect(cables).toHaveCount(0);
  await expect(page.getByText('Other supplies')).toHaveCount(0);
  await page.getByTestId('button-clear-folder-search').click();
  await expect(cables).toBeVisible();
  await page.getByTestId('button-filter-tags').click();
  await page.getByTestId('badge-tag-Amp').click();
  await page.getByRole('button', { name: 'Done (1)', exact: true }).click();
  await expect(match).toBeVisible();
  await expect(cables).toHaveCount(0);
  await expect(page.getByText('1 of 2 items', { exact: true })).toBeVisible();
  await page.getByTestId('button-clear-tags').click();
  await expect(cables).toBeVisible();
  await field.fill('Nothing matches');
  await expect(page.getByText('No items match the selected filters')).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 852 });
  await expect(field).toHaveCount(1);
  await expect(field).toBeVisible();
  await expect(field).toHaveValue('Nothing matches');
});

import { expect, test } from '@playwright/test';

test('Photos selects across pages and confirms moves and recoverable deletion', async ({ page }) => {
  const user = { id: 'tester', name: 'Reviewer', email: 'reviewer@example.test', isAdmin: true, access: { photos: 'manage', crm: 'view' } };
  await page.setViewportSize({ width: 412, height: 924 });
  const job = { id: '10000000-0000-4000-8000-000000000001', name: 'Cedar House', customerName: 'Sample Client', number: 'J-42' };
  const ids = Array.from({ length: 63 }, (_, i) => `20000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
  const image = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
  const moved = new Set<string>();
  const deleted = new Set<string>();
  const writes: { path: string; body: unknown }[] = [];
  const offsets: number[] = [];
  await page.route('**/api/**', route => {
    const req = route.request();
    const { pathname, searchParams } = new URL(req.url());
    if (pathname === '/api/auth/state') return route.fulfill({ json: { user } });
    if (pathname === '/api/photos/facets') return route.fulfill({ json: { jobs: [], customers: [], tags: [], people: [] } });
    if (pathname === '/api/photos/projects') return route.fulfill({ json: {
      projects: [{ ...job, key: 'job-' + job.id, kind: 'job', jobId: job.id, count: 2, cover: image },
        { key: 'archive-west', kind: 'archive', id: 'west', name: 'Cedar House', address: '12 West Drive', count: 26, cover: image }],
      total: 2,
    } });
    if (pathname === '/api/photos' && req.method() === 'GET') {
      const offset = Number(searchParams.get('offset'));
      const limit = Number(searchParams.get('limit'));
      offsets.push(offset);
      const matches = ids.filter(id => deleted.has(id) === (searchParams.get('deleted') === '1'));
      const photos = matches.slice(offset, offset + limit).map(id => ({
        id, jobId: moved.has(id) ? job.id : null, jobName: moved.has(id) ? job.name : null,
        customerId: null, customerName: null, takenAt: '2026-12-10T12:00:00Z', takenById: user.id, takenByName: user.name,
        caption: null, tags: [], lat: null, lng: null, source: 'app', width: 1, height: 1, hasMarkup: false,
        deletedAt: deleted.has(id) ? '2026-12-11T12:00:00Z' : null, canEdit: true,
        urls: { thumb: image, display: image, original: image, annotated: null },
      }));
      return route.fulfill({ json: { photos, total: matches.length, permissions: { take: true, delete: true } } });
    }
    if (pathname.startsWith('/api/photos/') && req.method() !== 'GET') {
      const body = req.postDataJSON();
      writes.push({ path: `${req.method()} ${pathname}`, body });
      if (req.method() === 'POST' && pathname === '/api/photos/move') {
        for (const id of body.ids) moved.add(id);
        return route.fulfill({ json: { moved: body.ids.length } });
      }
      if (req.method() === 'POST' && pathname === '/api/photos/delete') {
        for (const id of body.ids) deleted.add(id);
        return route.fulfill({ json: { deleted: body.ids.length } });
      }
      return route.fulfill({ status: 405, json: {} });
    }
    return route.fulfill({ json: [] });
  });

  await page.goto('/photos/all');
  const tile = (i: number) => page.getByTestId(`photo-tile-${ids[i]}`);
  const count = page.getByTestId('text-selected-count');
  await tile(0).click({ delay: 650 });
  await expect(count).toHaveText('1 selected');
  await expect(tile(0)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('photo-viewer')).toHaveCount(0);
  await tile(1).click();
  await expect(count).toHaveText('2 selected');
  await expect(tile(60)).toHaveCount(0);
  await page.getByTestId('button-select-all-photos').click();
  await expect(count).toHaveText('63 selected');
  expect(offsets).toContain(60);
  await expect(tile(62)).toHaveAttribute('aria-pressed', 'true');

  await page.getByTestId('button-move-photos').click();
  await expect(page.getByTestId('pick-folder-archive-west')).toContainText('12 West Drive');
  await page.getByTestId(`pick-folder-job-${job.id}`).click();
  const move = page.getByTestId('dialog-move-photos');
  await expect(move).toContainText(job.name);
  expect(writes).toEqual([]);
  await move.getByRole('button', { name: 'Move here' }).click();
  await expect(tile(0)).toContainText(job.name);
  const moveRequest = { path: 'POST /api/photos/move', body: { ids, folderKey: 'job-' + job.id } };
  expect(writes).toEqual([moveRequest]);

  await page.getByTestId('button-select-photos').click();
  await tile(0).click();
  await tile(1).click();
  const remove = page.getByTestId('button-delete-photos');
  const dialog = page.getByTestId('dialog-delete-photos');
  await remove.click();
  await expect(dialog).toContainText('An admin can restore them later.');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(count).toHaveText('2 selected');
  expect(writes).toEqual([moveRequest]);
  await remove.click();
  await page.getByTestId('confirm-delete-photos').click();
  await expect(page.getByTestId('text-photo-count')).toHaveText('61 photos');
  expect(writes).toEqual([moveRequest, { path: 'POST /api/photos/delete', body: { ids: ids.slice(0, 2) } }]);
  await expect(tile(0)).toHaveCount(0);
  await page.getByTestId('toggle-deleted-photos').click();
  await expect(page.getByTestId('text-photo-count')).toHaveText('2 photos');
  await expect(tile(0)).toBeVisible();
  await expect(tile(1)).toBeVisible();
  await expect(page.getByTestId('button-select-photos')).toHaveCount(0);
});

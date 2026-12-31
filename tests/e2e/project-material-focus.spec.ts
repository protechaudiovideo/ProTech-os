import { expect, test } from '@playwright/test';
import { PDFDocument, rgb } from 'pdf-lib';
import { MODULES } from '../../shared/modules';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Tester', email: 'tester@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const project = { id: 'qa', originalProposalDocumentId: 'signed', name: 'Sample', createdAt: '2026-01-01', status: 'Active', totalItems: 2, stats: {} };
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
    }, {
      id: 'signed', fileName: 'Signed proposal.pdf', category: 'Proposal', fileSize: 8000,
      createdAt: '2026-12-15', mimeType: 'application/pdf',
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

test('only OS admins see the proposal shortcut and Documents stays crew-only', async ({ page }) => {
  const link = page.getByTestId('link-project-proposal');
  await expect(link).toHaveAttribute('href', '/api/projects/project-documents/signed/file');
  const original = await PDFDocument.create();
  original.addPage();
  const bytes = Buffer.from(await original.save());
  await page.route('**/api/projects/project-documents/signed/file', route =>
    route.fulfill({ contentType: 'application/pdf', body: bytes }));
  await link.click();
  await expect(page.getByRole('region', { name: 'PDF preview of Original proposal' }).locator('canvas')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByTestId('button-project-documents').filter({ visible: true }).click();
  await expect(page.getByRole('button', { name: 'Preview Floor plan.pdf' })).toBeVisible();
  await expect(page.getByText('Signed proposal.pdf')).toHaveCount(0);
  await page.getByRole('combobox', { name: 'Document category' }).click();
  await expect(page.getByRole('option', { name: 'Floor Plan' })).toBeVisible();
  await expect(page.getByRole('option', { name: 'Proposal' })).toHaveCount(0);
  await page.route('**/api/projects/projects/qa', route => route.fulfill({
    json: { id: 'qa', name: 'Sample', status: 'Active', totalItems: 2, stats: {} },
  }));
  await page.reload();
  await expect(link).toHaveAttribute('href', '/proposals/quotes');
  // Projects managers can have app-level 'admin' without being OS administrators.
  await page.route('**/api/auth/state', route => route.fulfill({
    json: { user: { id: 'qa', name: 'Tester', email: 'tester@example.invalid', role: 'manager', isAdmin: false, access: { projects: 'manage' } } },
  }));
  await page.reload();
  await expect(page.getByTestId('button-project-documents').filter({ visible: true })).toBeVisible();
  await expect(link).toHaveCount(0);
});

test('project PDF preview paints every page, supports retry and keeps the original download', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const pdf = await PDFDocument.create();
  for (const color of [rgb(1, 0, 0), rgb(0, 0, 1)]) {
    pdf.addPage([300, 500]).drawRectangle({ width: 300, height: 500, color });
  }
  const bytes = Buffer.from(await pdf.save());
  let unavailable = true;
  await page.route('**/api/projects/project-documents/doc-0/file', route => unavailable
    ? route.fulfill({ status: 503 })
    : route.fulfill({ contentType: 'application/pdf', body: bytes }));

  await page.getByTestId('button-project-documents').filter({ visible: true }).click();
  const preview = page.getByRole('button', { name: 'Preview Floor plan.pdf' });
  await preview.press('Enter');
  const region = page.getByRole('region', { name: 'PDF preview of Floor plan.pdf' });
  const retry = region.getByRole('button', { name: 'Try again' });
  await expect(retry).toBeVisible();
  await expect(page.getByRole('link', { name: 'Download document' }))
    .toHaveAttribute('href', '/api/projects/project-documents/doc-0/file?download=1');
  unavailable = false;
  await retry.click();
  const canvases = region.locator('canvas');
  await expect(canvases).toHaveCount(2);
  for (const [i, expected] of [[0, [255, 0, 0]], [1, [0, 0, 255]]] as const) {
    const canvas = canvases.nth(i);
    await canvas.scrollIntoViewIfNeeded();
    await expect.poll(() => canvas.evaluate((c: HTMLCanvasElement) =>
      Array.from(c.getContext('2d')!.getImageData(10, 10, 1, 1).data.slice(0, 3)))).toEqual(expected);
  }
  expect(await region.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const initial = await canvases.last().boundingBox();
  const fit = page.getByRole('button', { name: 'Fit to width' });
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(fit).toHaveText('125%');
  await expect(canvases.last()).toBeInViewport();
  expect((await canvases.last().boundingBox())!.width).toBeCloseTo(initial!.width * 1.25, 0);
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect(fit).toHaveText('100%');
  await region.evaluate(el => {
    const simulate = (name: string, span: number) => {
      const event = new Event(name, { bubbles: true, cancelable: true });
      const { x, y } = el.getBoundingClientRect();
      const touches = span ? [0, 1].map(i => ({ clientX: x + 40 + i * span, clientY: y + 100 })) : [];
      Object.defineProperty(event, 'touches', { value: touches });
      el.dispatchEvent(event);
    };
    simulate('touchstart', 50);
    simulate('touchmove', 100);
    simulate('touchend', 0);
  });
  await expect(fit).toHaveText('200%');
  expect(await region.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  await fit.click();
  await expect(fit).toHaveText('100%');
  await expect.poll(() => region.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  // Global reduced-motion styles must not defer the page resize past scroll restoration.
  await canvases.last().evaluate(el => el.scrollIntoView({ block: 'center' }));
  for (let i = 0; i < 8; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(fit).toHaveText('300%');
  await expect(canvases.last()).toBeInViewport();
  await fit.click();
  await expect(canvases.last()).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(preview).toBeFocused();
});

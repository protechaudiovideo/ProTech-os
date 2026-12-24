import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';
import { quoteContentSchema } from '../../shared/proposals/schemas';
import type { PendingProduct } from '../../shared/estimating';

test.use({ serviceWorkers: 'block' });

const pendingProducts: PendingProduct[] = [
  { query: 'AI Theta', name: 'UniFi AI Theta camera', sku: 'UVC-AI-Theta', productId: 'theta', status: 'needs_price',
    room: 'Entry', quantity: 2, referencePriceCents: 29900, sourceUrl: 'https://example.invalid/theta' },
  { query: 'black turret', name: 'Black outdoor turret camera', room: 'Backyard', status: 'needs_match' },
];

test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map(m => ({ ...m, level: 'manage' }));
  const user = { id: 'qa', name: 'Tester', email: 'tester@example.invalid', role: 'admin', isAdmin: true,
    access: Object.fromEntries(modules.map(m => [m.key, m.level])) };
  const content = quoteContentSchema.parse({
    title: 'Home security and networking',
    paymentSchedule: [{ id: 'payment', label: 'On completion', basisPoints: 10000 }],
    lines: [{ id: 'l1', name: 'Network video recorder', quantity: 1, priceCents: 29900, location: 'Office', category: 'Security' }],
  });
  const quote = { ...content, pendingProducts, id: 'qa', rev: 1, version: 1, number: 'P-100', status: 'open',
    expiresOn: '2027-01-30', opportunityId: 'opp' };
  const workspace = {
    revision: 1, today: '2026-12-01', opportunities: [{ id: 'opp', name: content.title, clientId: 'client', stage: 'estimating' }],
    clients: [{ id: 'client', name: 'Alex Smith' }], quotes: [quote], products: [], projects: [], templates: [], settings: {},
  };
  const product = { ...content.lines[0], id: 'theta', sku: 'UVC-AI-Theta', name: 'AI Theta', priceCents: 34900, pricingStatus: 'verified' };
  const data: Record<string, unknown> = {
    '/api/proposals/auth/state': { authenticated: true, user }, '/api/proposals/workspace': workspace,
    '/api/auth/state': { user }, '/api/modules': modules, '/api/notifications': { items: [], unread: 0 }, '/api/inbox/count': { open: 0 },
    '/api/proposals/catalog': { products: [product, { ...product, id: 'sample', name: 'Sample camera', pricingStatus: 'sample' }], categories: [], offset: 0, total: 2 },
    '/api/proposals/os/consultations/qa': {
      id: 'qa', title: content.title, source: 'paste', sourceLabel: 'Pasted transcript', status: 'draft_ready', statusLabel: 'Draft ready',
      createdAt: '2026-12-01', ready: { openai: true }, transcript: 'We want two cameras at the entry.', segments: [], suggestions: [], runs: [],
      openQuestionList: [], draft: { pendingProducts, lines: [{ key: 'l1', name: content.lines[0].name, quantity: 1, room: 'Office', unitPriceCents: 29900 }],
        labor: [], laborHours: 0, equipmentCents: 29900 },
    },
  };
  await page.route('**/*', route => {
    const u = new URL(route.request().url());
    if (u.origin !== new URL(baseURL!).origin) return route.abort();
    if (!u.pathname.startsWith('/api/')) return route.continue();
    if (u.pathname === '/api/proposals/workspace' && route.request().method() === 'POST') {
      Object.assign(quote, route.request().postDataJSON().command.patch);
      quote.rev++;
      workspace.revision++;
      return route.fulfill({ json: { workspace, revision: workspace.revision } });
    }
    return route.fulfill({ json: data[u.pathname] ?? [] });
  });
});

test('staff can review missing products in the consultation draft', async ({ page }) => {
  await page.goto('/proposals/consultations/qa');
  const draft = page.getByTestId('card-draft');
  await draft.scrollIntoViewIfNeeded();
  await draft.getByRole('button', { name: /2 pending products/ }).click();
  await expect(draft.getByText('UniFi AI Theta camera')).toBeVisible();
  await expect(draft.getByRole('button', { name: 'Match' })).toHaveCount(0);
});

test('a verified price and explicit dismissal clear pending products in the saved proposal', async ({ page }) => {
  await page.goto('/proposals/quotes/qa');
  await expect(page.getByRole('heading', { name: 'Home security and networking' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Client preview', disabled: false })).toHaveCount(0);
  await page.getByRole('button', { name: /2 pending products/ }).click();
  await expect(page.getByText('Reference $299.00')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Edit price' })).toHaveAttribute('href', /catalog\?focus=theta$/);
  await page.getByRole('button', { name: 'Match' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Search catalog')).toHaveValue('UVC-AI-Theta');
  await expect(dialog.getByLabel('Quantity')).toHaveValue('2');
  await expect(dialog.getByLabel('Destination room')).toHaveValue('Entry');
  await expect(dialog.getByRole('radio').last()).toBeDisabled();
  await dialog.getByRole('radio').first().check();
  await dialog.getByLabel('Quantity').fill('0');
  await expect(dialog.getByRole('button', { name: 'Add to proposal' })).toBeDisabled();
  await dialog.getByLabel('Quantity').fill('2');
  await dialog.getByRole('button', { name: 'Add to proposal' }).click();
  await page.getByRole('button', { name: 'Remove Black outdoor turret camera' }).click();
  await dialog.getByRole('button', { name: 'Remove' }).click();
  const request = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/api/proposals/workspace'));
  await page.getByRole('button', { name: /^Save( changes)?$/ }).first().click();
  const { command } = (await request).postDataJSON();
  expect(command.type).toBe('quote.save');
  expect(command.patch.pendingProducts).toEqual([]);
  expect(command.patch.lines).toHaveLength(2);
  expect(command.patch.lines[1]).toMatchObject({ productId: 'theta', quantity: 2, priceCents: 34900, location: 'Entry' });
  await expect(page.getByText('All changes saved').filter({ visible: true }).first()).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Client preview' }).first()).toBeEnabled();
  await expect(page.getByRole('button', { name: /pending product/ })).toHaveCount(0);
});

test('reviewing pricing from another proposal section opens the pending list', async ({ page }) => {
  await page.goto('/proposals/quotes/qa?tab=overview');
  await page.getByRole('button', { name: 'Review pricing' }).click();
  await expect(page.getByRole('button', { name: /2 pending products/ })).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'Match' }).first()).toBeVisible();
});

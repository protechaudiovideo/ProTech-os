import { expect, test } from '@playwright/test';
import { login } from './login';

test('invoice filters combine with search and the action menu opens D-Tools history', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  if (isMobile) await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/invoices');
  const search = page.getByRole('searchbox', { name: 'Search invoices', exact: true });
  const filters = page.getByTestId('button-invoices-all');
  await expect(search).toBeInViewport();
  await expect(filters).toHaveText('All invoices');
  await filters.click();
  await page.getByRole('menuitemradio', { name: 'Partially paid' }).click();
  await expect(filters).toHaveText('Partially paid');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  const sent = page.waitForRequest(req => {
    const url = new URL(req.url());
    return url.pathname === '/api/money/invoices' && url.searchParams.get('status') === 'partially_paid'
      && url.searchParams.get('q') === 'invoice pilot & missing';
  });
  await search.fill('invoice pilot & missing');
  await sent;
  await expect(page.getByTestId('list-issued-invoices')).toContainText('No invoices match your search.');
  await search.clear();
  await filters.click();
  await page.getByRole('menuitemradio', { name: 'All invoices' }).click();
  await page.getByRole('button', { name: 'Invoice options' }).click();
  await page.getByRole('menuitem', { name: 'D-Tools history' }).click();
  await expect(page.getByLabel('Search D-Tools history')).toBeInViewport();
});

import { expect, test } from '@playwright/test';
import { login } from './login';

test('compact job cards and directory tables use the shared surface without extra table padding', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await login(page, 'admin@e2e.test');
  await page.goto('/customers');
  // Earlier specs add clients. Find the seeded job owner even after the directory spans multiple pages.
  await page.getByTestId('input-customer-search').fill('Smith Residence');
  const client = page.getByRole('link', { name: 'Smith Residence', exact: true });
  const compact = page.locator('[data-slot="card"][data-card-density="compact"]');
  const directory = compact.filter({ has: client });
  await expect(directory).toBeVisible();
  await expect(directory.locator(':scope > div').first()).toHaveCSS('padding', '0px');
  const radius = await directory.evaluate(el => getComputedStyle(el).borderRadius);

  await client.click();
  await page.locator('[data-testid^="project-"]').getByText('Theater', { exact: true }).click();
  const links = page.getByTestId('list-job-links');
  const job = compact.filter({ has: links });
  await expect(job).toBeVisible();
  await expect(job).toHaveCSS('border-radius', radius);
  await expect(job.locator('[data-slot="card-title"]')).toHaveCSS('line-height', '20px');
  await expect(links).toHaveCSS('padding-left', '16px');
  await expect(links).toHaveCSS('padding-right', '16px');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);

  await page.goto('/design#ds-list');
  const list = page.getByTestId('design-list').getByRole('list');
  await expect(list).toHaveCSS('border-radius', radius);
  await expect(list.getByRole('listitem')).toHaveCount(3);
});

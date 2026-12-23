import { test, expect } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('a designer can review missing items, measurements and a presentation hold without online research', async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(90000);
  await page.setViewportSize(
    info.project.name === 'phone' ? { width: 393, height: 852 } : { width: 1440, height: 980 },
  );
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    await db.query(
      "insert into core.engineering_settings(environment,approver_id) select 'test',id from core.users where email='admin@e2e.test' on conflict do nothing",
    );
  } finally {
    await db.end();
  }
  async function post(path: string, data: unknown) {
    const response = await page.request.post(path, { headers: { Origin: baseURL! }, data });
    expect(response.ok(), await response.text()).toBeTruthy();
    return response.json();
  }
  const { id } = await post('/api/crm/customers', { displayName: 'Oak Lane Residence' });
  const { quoteId } = await post('/api/proposals/os/proposals', { customerId: id, name: 'Media room and entry' });
  const workspace = '/api/proposals/workspace';
  const { revision } = await (await page.request.get(workspace)).json();
  const lines = [
    {
      id: 'display',
      name: '75-inch TV',
      manufacturer: 'Fixture',
      model: 'T75',
      quantity: 1,
      location: 'Theater',
      system: 'Video',
      description: 'VESA 400 x 300 mm. Weight 46 lb.',
      priceCents: 155000,
      laborHours: 2,
    },
    {
      id: 'arm',
      name: 'Wall mount',
      manufacturer: 'Fixture',
      model: 'M22',
      quantity: 1,
      location: 'Theater',
      system: 'Video',
      description: 'VESA 200 x 200 mm. Max load 80 lb.',
      priceCents: 21000,
    },
    {
      id: 'entry',
      name: 'Doorbell',
      manufacturer: 'Fixture',
      model: 'D3',
      quantity: 1,
      location: 'Entry',
      system: 'Access',
      priceCents: 23500,
    },
  ];
  await post(workspace, {
    revision,
    command: {
      type: 'quote.save',
      quoteId,
      patch: { scope: 'Mount the TV in the 400 sq ft theater. Run cable to the entry doorbell.', lines },
    },
  });
  const path = '/proposals/quotes/' + quoteId;
  await page.goto(path + '?tab=engineering');
  const panel = page.getByTestId('engineering-review');
  await expect(panel).toContainText('VESA pattern');
  await page.evaluate(() => document.fonts.ready);
  await panel.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const proof = async (name: string) => {
    if (process.env.DESIGN_PROOF) {
      await expect(page.getByRole('button', { name: 'Dismiss notification' })).toHaveCount(0, { timeout: 10000 });
      await page.screenshot({
        path: process.env.DESIGN_PROOF + '/' + info.project.name + '-' + name + '-after.png',
        animations: 'disabled',
      });
    }
  };
  await expect(panel).toContainText('Unreviewed');
  await expect(panel).toContainText('Presentation on hold');
  await proof('engineering');
  const checks = page.getByRole('region', { name: 'Before you present' });
  await checks.locator('summary').filter({ hasText: 'Design services' }).click();
  await expect(checks).toContainText('$100.00');
  await checks.getByLabel('Affected area in square feet').fill('500');
  await expect(checks).toContainText('$125.00');
  await checks.locator('summary').filter({ hasText: 'Design services' }).click();
  await checks.locator('summary').filter({ hasText: 'Rooms and parts' }).click();
  await expect(checks).toContainText('junction boxes');
  await expect(checks).toContainText('Measurement due · Ada Admin · Before wire purchase');
  await expect(checks.getByRole('button', { name: 'Assign measurement' })).toHaveCount(0);
  await checks.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await proof('measurement');
  const task = panel.locator('details.bench-row').filter({ hasText: 'Measure cable route' });
  await task.locator('summary').first().click();
  await expect(task).not.toContainText('Find equipment');
  await task.getByText('Record measurement', { exact: true }).click();
  await task.getByLabel('Site and access conditions').fill('Closet open, wall path accessible');
  await task.getByLabel('Route and measured length with units').fill('Closet to front door, measured 65 ft');
  await task.getByLabel('Cable type and installation notes').fill('Cat6, label and terminate both ends.');
  await task.getByRole('combobox', { name: 'Result', exact: true }).selectOption('passed');
  await task.getByRole('button', { name: 'Save evidence' }).click();
  await expect(checks).toContainText('Measured');
  await expect(checks).toContainText('Presentation on hold');
  for (const width of [320, 393, 820, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  }
  await page.setViewportSize(
    info.project.name === 'phone' ? { width: 393, height: 852 } : { width: 1440, height: 980 },
  );
  await page.goto(path + '?tab=review');
  const actions = page.locator('.qe-review-side');
  await expect(actions.getByRole('button', { name: 'Preserve fixed snapshot' })).toBeEnabled();
  await expect(actions.getByRole('button', { name: 'Present', exact: true })).toBeDisabled();
  await expect(actions.getByRole('button', { name: 'Client preview' })).toBeEnabled();
  await expect(actions.getByRole('button', { name: 'Mark as presented…' })).toBeDisabled();
  await expect(actions.getByRole('link', { name: 'Review the saved design in Engineering' })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await actions.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  await proof('review');
  await page.goto(path + '/preview');
  await expect(page.getByText('Private preview · Saved proposal')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByText('Presentation on hold')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Present', exact: true })).toBeDisabled();
  await proof('preview');
  for (const mode of ['scroll', '1']) {
    await page.goto(path + '/preview?present=' + mode);
    await expect(page.getByText('Presentation on hold')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Print / Save PDF' })).toBeDisabled();
    await expect(page.getByTestId('section-cover')).toHaveCount(0);
    await expect(page.getByRole('main', { name: 'Scrolling proposal' })).toHaveCount(0);
  }
  await page.goto(path + '?tab=engineering');
  await panel.getByRole('button', { name: 'Check design' }).click();
  const advisory = panel.locator('li').filter({ hasText: 'Hardware and clearance' }).last();
  await advisory.getByRole('button', { name: 'Accept risk' }).click();
  const decision = page.getByRole('dialog', { name: 'Accept this risk?' });
  await expect(decision).toContainText('Theater · 1 × Fixture T75 · 1 × Fixture M22');
  const accept = decision.getByRole('button', { name: 'Accept risk' });
  await expect(accept).toBeDisabled();
  await decision.getByLabel('Evidence reviewed').fill('The outlet is outside the plate footprint.');
  await decision.getByLabel('Why accept the remaining risk?').fill('The crew carries the alternate spacer kit.');
  await decision.getByRole('checkbox').check();
  await proof('risk');
  await accept.click();
  await expect(advisory).toContainText('Risk accepted by');
  await expect(advisory).toContainText('Needs information');
  await expect(checks).toContainText('Presentation on hold');
});

import { expect, test } from '@playwright/test';
import { samplePlan } from '../../shared/membership-sample';

test('the support card distinguishes method setup from settlement and reopens after dismissal', async ({ page }) => {
  const path = '/service-access/' + 'a'.repeat(43);
  const data = {
    membership: samplePlan,
    name: 'Priority',
    address: samplePlan.address,
    number: 7,
    version: 1,
    receipts: [],
    tickets: [],
    amount: samplePlan.amount,
    coverage: 'pending',
    acceptance: 'accepted',
    authorization: 'pending',
    offer: null,
    firstPaymentConfirmed: false,
    coverageDetails: {},
  };
  await page.route('**/api' + path, (r) => r.fulfill({ json: data }));
  await page.goto(path);
  const card = page.getByRole('dialog', { name: 'ProTech 24/7 Support' });
  const help = page.getByRole('button', { name: '24/7 support', exact: true });
  await expect(help).toBeVisible();
  await expect(card).toHaveCount(0);
  data.authorization = 'valid';
  await page.reload();
  await expect(card).toContainText('Payment method verified');
  await expect(card).not.toContainText('payment received');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.reload();
  await expect(help).toBeVisible();
  await expect(card).toHaveCount(0);
  data.firstPaymentConfirmed = true;
  data.coverage = 'active';
  await page.reload();
  await expect(card).toContainText('First payment received');
  for (const [name, href] of [
    ['Call', 'tel:+12672146664'],
    ['Text', 'sms:+12672146664'],
    ['Email', 'mailto:support@protechaudiovideo.com'],
    ['Add to contacts', '/api/service-access/support.vcf'],
  ]) {
    await expect(card.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);
  }
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    card.getByRole('link', { name: 'Add to contacts' }).click(),
  ]);
  expect(file.suggestedFilename()).toBe('ProTech-24-7-Support.vcf');
  await page.keyboard.press('Escape');
  await page.reload();
  await help.click();
  await expect(card).toBeVisible();
});

test('the private sample never submits a signature or starts live billing', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/')) writes.push(new URL(r.url()).pathname);
  });
  await page.route('**/api/service-access/sample/preview', (r) =>
    r.fulfill({ json: { checkoutUrl: 'https://buy.stripe.com/test_AbC123' } }),
  );
  await page.goto('/service-access/sample#test-fixture');
  await expect(page.getByText('Test preview', { exact: true })).toBeVisible();
  await page.locator('#review').click();
  await page.locator('#sample-sig').click();
  for (const label of await page.locator('label.authorize').all()) await label.click();
  await page.locator('#continue').click();
  await expect(page.getByRole('link', { name: /Open \$1 test checkout/ })).toHaveAttribute(
    'href',
    'https://buy.stripe.com/test_AbC123',
  );
  await page.getByRole('link', { name: 'Preview support contact' }).click();
  const card = page.getByRole('dialog', { name: 'ProTech 24/7 Support' });
  await expect(card).toContainText('Test preview only');
  await expect(card).not.toContainText('payment received');
  expect(writes).toEqual(['/api/service-access/sample/preview']);
});

test('returned support sample keeps its price and contact action on the same line at narrow widths', async ({ page }) => {
  await page.goto('/service-access/sample#support');
  const card = page.getByRole('dialog', { name: 'ProTech 24/7 Support' });
  await expect(card).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  const amount = page.locator('.review-total .amount');
  const action = page.locator('#review');
  await expect(action).toHaveAccessibleName('Save support contact');
  await expect(amount).toContainText('Annual membership');
  // The arrow inside the contact button returns above 380px.
  for (const width of [320, 384, 393]) {
    await page.setViewportSize({ width, height: 700 });
    const price = await amount.boundingBox();
    const save = await action.boundingBox();
    expect(price!.x + price!.width).toBeLessThan(save!.x);
    expect(Math.abs(price!.y + price!.height / 2 - save!.y - save!.height / 2)).toBeLessThanOrEqual(1);
  }
  await action.click();
  await expect(card).toBeVisible();
});

test('closing terms after a resize reveals the focused button inside the review', async ({ page, isMobile }) => {
  const width = isMobile ? 393 : 1440;
  await page.setViewportSize({ width, height: isMobile ? 852 : 900 });
  await page.route('**/api/service-access/sample/preview', route => route.fulfill({ json: { checkoutUrl: null } }));
  await page.goto('/service-access/sample#practice');
  await page.locator('#review').click();
  const read = page.getByRole('button', { name: 'Read terms', exact: true });
  await read.evaluate(el => el.scrollIntoView({ block: 'center' }));
  await read.press('Enter');
  const terms = page.getByRole('region', { name: 'Service plan terms document' });
  await expect(terms).toBeVisible();
  await page.setViewportSize({ width, height: 325 });
  await expect(terms).toBeInViewport();
  const top = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('Escape');
  await expect(terms).toHaveCount(0);
  await expect(read).toBeFocused();
  await expect(read).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => window.scrollY)).toBe(top);
});

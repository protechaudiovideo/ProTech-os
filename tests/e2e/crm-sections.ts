import { expect, type Page } from '@playwright/test';

/** The seeded client has a billing address and a different project site.
 * Several other fixtures also have Smith in their names. */
export async function shoreHouseClient(page: Page) {
  const response = await page.request.get('/api/crm/customers?q=C-1001');
  expect(response.status()).toBe(200);
  const { items } = await response.json() as { items: { id: string; number: string | null }[] };
  const matches = items.filter((customer) => customer.number === 'C-1001');
  expect(matches).toHaveLength(1);
  return matches[0];
}

/** Phone profiles fold secondary actions and sections. Desktop exposes them inline. */
export async function revealCrmControl(page: Page, testId: string) {
  const control = page.getByTestId(testId);
  if (testId.startsWith('tab-')) {
    const more = page.getByTestId('crm-more-sections');
    await control.or(more).first().waitFor({ state: 'attached' });
    if (!await control.count() && await more.getAttribute('aria-expanded') === 'false') await more.click();
  }
  await control.waitFor({ state: 'attached' });
  const trigger = control.locator('xpath=ancestor::details[not(@open)]/summary');
  if (await trigger.count()) await trigger.click();
}

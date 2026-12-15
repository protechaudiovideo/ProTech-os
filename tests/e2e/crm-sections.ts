import type { Page } from '@playwright/test';

/** Phone profiles fold secondary actions and sections. Desktop exposes them inline. */
export async function revealCrmControl(page: Page, testId: string) {
  const control = page.getByTestId(testId);
  await control.waitFor({ state: 'attached' });
  const trigger = control.locator('xpath=ancestor::details[not(@open)]/summary');
  if (await trigger.count()) await trigger.click();
}

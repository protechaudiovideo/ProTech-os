import type { Page } from '@playwright/test';

/** Reveal the real section so tests can inspect labels and permissions before activation. */
export async function revealSection(page: Page, testId: string, moreTestId = 'tab-more') {
  const picker = page.getByTestId('section-picker').filter({ visible: true });
  const nav = page.locator('.pilot-sections:visible');
  const tab = page.getByTestId(testId).filter({ visible: true });
  await picker.or(nav).or(tab).first().waitFor();
  if (!(await tab.isVisible())) {
    if (await picker.isVisible()) await picker.click();
    else await nav.getByTestId(moreTestId).or(nav.locator('button[aria-haspopup="menu"]')).first().click();
  }
  await tab.waitFor();
  return tab;
}

export async function openSection(page: Page, testId: string, moreTestId = 'tab-more') {
  const tab = await revealSection(page, testId, moreTestId);
  await tab.click();
  // Do not target a menu that is still animating out during a second navigation.
  await page.getByRole('menu').filter({ has: page.getByTestId(testId) }).waitFor({ state: 'hidden' });
}

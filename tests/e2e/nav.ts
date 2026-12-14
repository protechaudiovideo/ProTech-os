import type { Page } from '@playwright/test';

/**
 * Opens an app section by its tab's test id. On phones an app's sections are in the bottom bar (D-48), and the ones
 * that do not fit are behind the bar's More; on desktop they are the tab row at the top.
 */
export async function openSection(page: Page, testId: string, moreTestId = 'tab-more') {
  const tab = page.getByTestId(testId);
  // The app's tabs are drawn: in the bar on a phone, at the top on desktop.
  await page.locator('[data-app-bar], [data-module-tabs]').first().waitFor();
  if (!(await tab.isVisible())) await page.getByTestId('bottom-tab-bar').getByTestId(moreTestId).click();
  await tab.click();
}

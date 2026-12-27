import { expect, test } from '@playwright/test';
import { login } from './login';

test('the catalog scopes shared colors, individual variants and disclosure state to live examples', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.setViewportSize({ width: isMobile ? 393 : 1440, height: 852 });
  await page.goto('/design');

  const invoice = page.getByTestId('design-sample-invoice');
  const proposal = page.getByTestId('design-sample-proposal');
  const outside = page.getByTestId('design-button-primary');
  const reset = page.getByTestId('design-sample-reset');
  const contrast = page.getByTestId('design-contrast');
  const swap = page.getByTestId('design-local-action');
  const primary = 'rgb(43, 165, 247)';
  const strong = 'rgb(9, 107, 180)';

  await expect(reset).toBeDisabled();
  for (const button of [invoice, proposal, outside]) {
    await expect(button).toHaveCSS('background-color', primary);
    await expect(button).toHaveCSS('text-shadow', 'none');
  }
  await contrast.click();
  await expect(contrast).toBeChecked();
  for (const button of [invoice, proposal]) await expect(button).toHaveCSS('background-color', strong);
  await expect(outside).toHaveCSS('background-color', primary);

  await swap.click();
  await page.getByRole('option', { name: 'Neutral', exact: true }).click();
  await expect(swap).toHaveText('Neutral');
  await expect(proposal).toHaveAttribute('data-clear-control', 'outline');
  await expect(proposal).not.toHaveCSS('background-color', strong);
  await expect(invoice).toHaveCSS('background-color', strong);
  await reset.click();
  await expect(reset).toBeDisabled();
  await expect(contrast).not.toBeChecked();
  await expect(swap).toHaveText('Primary');
  for (const button of [invoice, proposal]) await expect(button).toHaveCSS('background-color', primary);

  const card = page.getByTestId('design-card-example');
  const picker = page.getByTestId('design-section-picker');
  const summary = page.getByTestId('design-disclosure');
  const detail = card.getByText('Ceiling speakers added to the quote.');
  await expect(card).toHaveAttribute('data-card-variant', 'standard');
  await expect(detail).toBeHidden();
  await summary.click();
  await expect(detail).toBeVisible();
  await picker.click();
  await page.getByRole('menuitemradio', { name: 'Quiet' }).click();
  await expect(card).toHaveAttribute('data-card-variant', 'quiet');
  await expect(card).toHaveCSS('border-top-width', '0px');
  await expect(detail).toBeVisible();

  for (const width of isMobile ? [393, 320] : [1440, 820]) {
    await page.setViewportSize({ width, height: 852 });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    for (const example of [page.getByTestId('design-style-samples'), card]) {
      expect(await example.evaluate(el => [el, ...el.querySelectorAll('button, summary')].every(node =>
        node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth + 1,
      ))).toBe(true);
    }
  }
  await summary.press('Enter');
  await expect(detail).toBeHidden();
});

test('catalog actions can dismiss a notification and follow an inline link without hovering', async ({ page, isMobile }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/design#ds-buttons');
  const link = page.getByTestId('design-inline-link');
  await expect(link).toHaveAccessibleName('View all');
  await expect(link).toHaveAttribute('data-clear-control', 'link');
  await expect(link).toHaveCSS('font-size', '14px');
  await page.getByTestId('design-button-primary').click();
  const close = page.getByRole('button', { name: 'Dismiss notification' });
  await expect(close).toBeInViewport();
  await expect(close).toHaveCSS('opacity', '1');
  if (isMobile) await close.tap();
  else await close.press('Enter');
  await expect(close).toBeHidden();
  await link.focus();
  await expect(link).toBeFocused();
  await link.press('Enter');
  await expect(page).toHaveURL(/#ds-list$/);
});

test('primary actions keep flat white labels on sky and honor increased contrast', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.setViewportSize({ width: 393, height: 852 });
  await page.goto('/design');
  const primary = page.getByTestId('design-button-primary');
  const floating = page.getByTestId('button-fab-design');
  for (const contrast of ['no-preference', 'more'] as const) {
    await page.emulateMedia({ contrast });
    for (const target of [primary, floating, page.getByRole('button', { name: 'Disabled', exact: true })]) {
      await expect(target).toHaveCSS('background-color', contrast === 'more' ? 'rgb(9, 107, 180)' : 'rgb(43, 165, 247)');
      await expect(target).toHaveCSS('color', 'rgb(255, 255, 255)');
      await expect(target).toHaveCSS('text-shadow', 'none');
    }
    await expect(floating.locator('svg')).toHaveCSS('color', 'rgb(255, 255, 255)');
  }
  await page.emulateMedia({ contrast: 'no-preference' });
  await primary.focus();
  await expect(primary).toHaveCSS('text-shadow', 'none');
  if (!isMobile) {
    await primary.hover();
    await expect(primary).toHaveCSS('text-shadow', 'none');
    await page.mouse.down();
    await expect(primary).toHaveCSS('text-shadow', 'none');
    await page.mouse.up();
  }
});

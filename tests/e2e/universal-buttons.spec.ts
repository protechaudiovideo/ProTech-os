import { expect, test, type Locator } from '@playwright/test';
import { login } from './login';

async function square(control: Locator, size: number, glyph: number) {
  const box = (await control.boundingBox())!;
  const icon = (await control.locator('svg').first().boundingBox())!;
  expect(box.width).toBe(size);
  expect(box.height).toBe(size);
  expect(icon.width).toBe(glyph);
  expect(icon.height).toBe(glyph);
  expect(Math.abs(icon.x + icon.width / 2 - box.x - box.width / 2)).toBeLessThanOrEqual(1);
  expect(Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2)).toBeLessThanOrEqual(1);
}

test('shared button roles preserve compact rows, equal icon boxes and native actions', async ({ page, isMobile }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  await page.goto('/design');
  const copy = page.getByTestId('design-iconbutton-copy');
  const rename = page.getByRole('button', { name: 'Rename', exact: true });
  const primary = page.getByTestId('button-job-primary');
  const more = page.getByTestId('button-job-more');
  await expect(copy).toHaveAttribute('data-clear-control', 'ghost');
  await expect(copy).toHaveAccessibleName('Copy tracking number');
  await expect(copy).toHaveAttribute('type', 'button');
  await expect(page.getByRole('button', { name: 'Disabled', exact: true }).first()).toBeDisabled();
  await expect(page.getByTestId('design-inline-link')).toHaveRole('link');
  for (const width of isMobile ? [320, 393] : [820, 1440]) {
    await page.setViewportSize({ width, height: 852 });
    await copy.scrollIntoViewIfNeeded();
    await square(copy, 32, 16);
    await square(rename, 32, 12);
    await more.scrollIntoViewIfNeeded();
    await square(more, 44, 20);
    await expect(primary).toHaveCSS('height', '44px');
    await expect(page.getByTestId('design-button-row')).toHaveCSS('height', '44px');
    const action = (await primary.boundingBox())!;
    const menu = (await more.boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(action.x + action.width);
    expect(Math.abs(menu.y - action.y)).toBeLessThanOrEqual(1);
  }
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitem', { name: 'Take photo' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
});

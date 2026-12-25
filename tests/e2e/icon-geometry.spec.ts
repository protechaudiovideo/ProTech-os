import { test, expect } from '@playwright/test';
import { login } from './login';

test('icon actions stay square when toolbar labels disappear', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const actions = [
    ['/files', 'button-drive-new-folder'],
    ['/auto-sms', 'button-refresh'],
    ['/jobs', 'button-new-project'],
    ['/calculator/origin/project-builder', 'button-save-project'],
    ['/rack-builder/devices', 'button-rack-rules'],
  ] as const;
  for (const [path, id] of actions) {
    await page.goto(path);
    const action = page.getByTestId(id);
    await expect(action).toBeVisible();
    for (const width of isMobile ? [320, 393] : [820, 1440]) {
      await page.setViewportSize({ width, height: 852 });
      const box = (await action.boundingBox())!;
      const icon = (await action.locator('svg').first().boundingBox())!;
      if (isMobile || id === 'button-rack-rules') {
        expect(Math.abs(box.width - box.height), path + ' at ' + width).toBeLessThanOrEqual(1);
        expect(Math.abs(icon.x + icon.width / 2 - box.x - box.width / 2)).toBeLessThanOrEqual(1);
        expect(Math.abs(icon.y + icon.height / 2 - box.y - box.height / 2)).toBeLessThanOrEqual(1);
      } else {
        expect(box.width).toBeGreaterThan(box.height);
        expect(await action.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      }
    }
  }
});

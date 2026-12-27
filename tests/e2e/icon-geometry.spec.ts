import { test, expect } from '@playwright/test';
import { login } from './login';

test('icon actions stay square when toolbar labels disappear', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  const actions = [
    ['/files', 'button-drive-new-folder'],
    ['/auto-sms', 'button-refresh'],
    ['/jobs', 'button-new-project'],
    ['/rack-builder', 'button-new-rack'],
    ['/sign/documents', 'link-new-document'],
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
      const add = ['button-new-project', 'button-new-rack', 'link-new-document'].includes(id);
      if (add) {
        await expect(action).toHaveAccessibleName(/^(new|add) .+/i);
        await expect(action).toHaveText('');
        await expect(action.locator('svg.lucide-plus')).toHaveCount(1);
      }
      if (isMobile || add || id === 'button-rack-rules') {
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

test('Auto SMS keeps its secondary action after Add event across reloads', async ({ page, isMobile }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/auto-sms');
  const refresh = page.getByTestId('button-refresh');
  const add = page.getByTestId('button-add-event');
  for (let pass = 0; pass < 2; pass++) {
    if (pass) await page.reload();
    await expect(refresh).toBeVisible();
    await expect(add).toBeVisible();
    const a = (await add.boundingBox())!;
    const b = (await refresh.boundingBox())!;
    if (isMobile) {
      expect(b.y + b.height).toBeLessThan(a.y);
    } else {
      expect(a.x + a.width).toBeLessThan(b.x);
      await add.focus();
      await page.keyboard.press('Tab');
      await expect(refresh).toBeFocused();
    }
  }
});

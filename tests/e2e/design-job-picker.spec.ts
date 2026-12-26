import { expect, test } from '@playwright/test';
import { login } from './login';

test('plan and rack job pickers share compact results and distinguish a failed search from no matches', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const jobs = Array.from({ length: 10 }, (_, i) => ({
    id: String(i), name: 'Cedar Ridge', number: 'J-' + (800 + i), address: '10 Main St',
    customerName: 'Taylor', customerId: 'a', status: i === 1 ? 'closed' : 'active',
  }));
  let firstSize;
  for (const [path, api, newButton] of [
    ['/layout', 'layout', 'button-new-plan'],
    ['/rack-builder', 'rackbuilder', 'button-new-rack'],
  ]) {
    let deny = true;
    await page.route(`**/api/${api}/jobs?*`, route => {
      const query = new URL(route.request().url()).searchParams.get('q');
      if (deny) {
        deny = false;
        return route.fulfill({ status: 403, json: { message: 'Denied' } });
      }
      return route.fulfill({ json: query ? jobs.filter(job => job.number === query) : jobs });
    });
    await page.goto(path);
    await page.getByTestId(newButton).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('alert')).toContainText('access to jobs');
    await dialog.getByRole('button', { name: 'Try again' }).click();
    const rows = dialog.getByTestId(/^option-job-/);
    await expect(rows).toHaveCount(jobs.length);
    const size = await rows.first().evaluate(row => {
      const list = row.parentElement!;
      const height = row.getBoundingClientRect().height;
      return { height, visible: Math.floor(list.clientHeight / height), overflow: list.scrollWidth - list.clientWidth };
    });
    expect(size.visible).toBeGreaterThanOrEqual(6);
    expect(size.overflow).toEqual(0);
    firstSize ??= size;
    expect(size.height).toEqual(firstSize.height);

    const search = dialog.getByRole('textbox', { name: 'Search jobs' });
    await search.fill('missing');
    await expect(dialog.getByRole('status')).toHaveText('No jobs match.');
    await search.fill(' J-801 ');
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText('J-801 · Taylor · 10 Main St');
    await expect(rows).toContainText('closed');
    await search.press('Tab');
    await expect(rows).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  }
});

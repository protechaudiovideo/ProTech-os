import { expect, test, type Locator, type Page } from '@playwright/test';
import { login } from './login';

// Set LAYOUT_SCREENSHOTS=1 to keep matched state captures in each project's
// Playwright output directory. Always assert the transition, even without PNGs.
test.use({ serviceWorkers: 'block', reducedMotion: 'reduce' });

async function inspect(page: Page, name: string, target: Locator) {
  await expect(target).toBeInViewport({ ratio: 0.99 });
  await page.evaluate(() => document.fonts.ready);
  const bounds = await target.evaluate(el => {
    const box = el.getBoundingClientRect();
    return {
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      outside: Math.max(-box.left, -box.top, box.right - innerWidth, box.bottom - innerHeight),
      covered: !el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)),
    };
  });
  expect(bounds.overflow, name).toBeLessThanOrEqual(1);
  expect(bounds.outside, name).toBeLessThanOrEqual(1);
  expect(bounds.covered, name).toBe(false);
  if (process.env.LAYOUT_SCREENSHOTS === '1') {
    await page.screenshot({ path: test.info().outputPath(name + '.png'), scale: 'css', animations: 'disabled', caret: 'hide' });
  }
}

test.beforeEach(async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await login(page, 'admin@e2e.test');
});

test('no-results pages keep one directory field and a reachable way to clear the query', async ({ page }) => {
  test.setTimeout(60_000);
  const directories = [
    ['/customers', 'No clients match.'],
    ['/projects', 'No projects match.'],
    ['/products', 'No products match.'],
    ['/service', 'No matching tickets.', true],
    ['/service/plans', 'No matching plans.', true],
    ['/service/sites', 'No matching sites.', true],
    ['/parking-tickets', 'No matching tickets', true],
    ['/invoices', 'No invoices match your search.'],
    ['/admin/health', 'No matches for these filters.', true],
    ['/layout/icons', 'No matching icons.'],
  ] as const;
  for (const [route, message, hasReset] of directories) {
    await test.step(route, async () => {
      await page.goto(route);
      const search = page.locator('[data-design-search="page"] input:visible');
      await expect(search).toHaveCount(1);
      await search.fill('UnmatchedLookup93455');
      const empty = page.getByText(message, { exact: false }).first();
      await expect(empty).toBeVisible();
      await inspect(page, route.slice(1).replaceAll('/', '-') + '-filtered', search);
      if (hasReset) {
        const panel = page.locator('[data-empty-state="filtered"]').filter({ hasText: message });
        const reset = panel.getByRole('button', { name: 'Clear filter', exact: true });
        await expect(reset).toBeInViewport({ ratio: 0.99 });
        await reset.click();
        await expect(panel).toBeHidden();
      } else {
        await search.clear();
        await expect(search).toBeFocused();
      }
      await expect(search).toHaveValue('');
    });
  }
});

test('a picker in a form and an invoice filter dismiss one layer at a time', async ({ page }) => {
  await page.goto('/customers');
  await page.getByTestId('button-new-customer').click();
  const form = page.getByRole('dialog');
  const picker = form.getByRole('combobox').first();
  await inspect(page, 'clients-form', picker);
  await picker.press('Enter');
  const choices = page.getByRole('listbox');
  await inspect(page, 'clients-type', choices.getByRole('option').first());
  await page.keyboard.press('Escape');
  await expect(choices).toBeHidden();
  await expect(picker).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(form).toBeHidden();

  await page.goto('/invoices');
  const trigger = page.getByTestId('button-invoices-all');
  await trigger.press('Enter');
  const menu = page.getByRole('menu');
  await inspect(page, 'invoice-filter', menu.getByRole('menuitemradio', { checked: true }));
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('new project keeps both footer actions visible inside the form', async ({ page, isMobile }) => {
  await page.goto('/jobs');
  await page.getByTestId('button-new-project').click();
  const form = page.getByRole('dialog');
  const cancel = form.getByTestId('button-cancel-create');
  const submit = form.getByTestId('button-create-project-submit');
  await expect(submit).toBeVisible();
  for (const width of isMobile ? [393, 320] : [1440, 820]) {
    await page.setViewportSize({ width, height: width < 768 ? 852 : 900 });
    await submit.scrollIntoViewIfNeeded();
    await inspect(page, 'new-project-' + width, cancel);
    await expect(submit).toBeInViewport({ ratio: 0.99 });
    const parent = (await form.boundingBox())!;
    for (const action of [cancel, submit]) {
      const box = (await action.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(parent.x);
      expect(box.x + box.width).toBeLessThanOrEqual(parent.x + parent.width);
    }
  }
  await cancel.click();
  await expect(form).toBeHidden();
});

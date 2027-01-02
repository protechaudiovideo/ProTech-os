import { expect, test } from '@playwright/test';
import type { TodayView } from '../../shared/today';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('Today distinguishes a provider failure, a missing count and a confirmed zero', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const today: TodayView = await (await page.request.get('/api/today')).json();
  const cards = [
    { id: 'packages', title: 'This card could not load', error: true, items: [], empty: 'Try again in a minute.' },
    { id: 'purchasing', title: 'Purchasing', count: null, items: [], empty: 'No orders.', href: '/purchasing' },
    { id: 'daily-reports', title: 'Daily reports', count: 0, items: [], empty: 'No reports due.' },
  ];
  await page.route('**/api/today', route => route.fulfill({ json: { ...today, cards } }));
  await page.goto('/');
  const dashboard = page.getByTestId('grid-today');
  await expect(dashboard.getByRole('alert')).toHaveText(/This card could not load.*Try again in a minute/);
  await expect(page.getByTestId('text-today-count-packages')).toHaveCount(0);
  await expect(page.getByTestId('text-today-count-purchasing')).toHaveCount(0);
  await expect(page.getByTestId('text-today-count-daily-reports')).toHaveText('0');
  expect(await dashboard.locator('section[data-testid]').evaluateAll(nodes => nodes.map(n => n.dataset.testid)))
    .toEqual(cards.map(c => 'card-today-' + c.id));
  const summary = page.getByTestId('card-today-purchasing').locator('summary');
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('text-today-empty-purchasing')).toBeVisible();
  await page.keyboard.press('Space');
  await expect(page.getByTestId('text-today-empty-purchasing')).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(page.getByTestId('link-today-purchasing')).toBeFocused();
  await expect(page.getByTestId('link-today-purchasing')).toHaveAttribute('href', '/purchasing');
  await page.locator('#all-apps').click();
  await expect(page.getByTestId('grid-modules')).toBeHidden();
  await page.locator('#all-apps').click();
  await expect(page.getByTestId('grid-modules')).toBeVisible();
});

test('long Today labels and statuses wrap without losing the source count or the action', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const today: TodayView = await (await page.request.get('/api/today')).json();
  const label = 'LongLabel'.repeat(10);
  const card = {
    id: 'jobs-week', title: label, count: 123456789, href: '/jobs', linkLabel: 'All jobs', empty: '',
    items: [{ id: 'test', title: label, subtitle: label, badge: label, href: '/jobs' }],
  };
  await page.route('**/api/today', route => route.fulfill({ json: { ...today, cards: [card] } }));
  await page.goto('/');
  await page.addStyleTag({ content: 'html { font-size: 125% !important }' });
  const section = page.getByTestId('card-today-jobs-week');
  await expect(section.getByTestId('text-today-count-jobs-week')).toHaveText(String(card.count));
  await expect(section.getByRole('link', { name: 'All jobs' })).toHaveAttribute('href', card.href);
  for (const width of [402, 820, 1440]) {
    await page.setViewportSize({ width, height: 874 });
    await expect.poll(() => section.evaluate(el => {
      const targets = [el, ...el.querySelectorAll('h2, a, [data-slot=badge]')];
      return Math.max(...targets.map(node => node.scrollWidth - node.clientWidth), document.documentElement.scrollWidth - innerWidth);
    })).toBeLessThanOrEqual(1);
  }
});

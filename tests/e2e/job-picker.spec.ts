import { expect, test } from '@playwright/test';
import { login } from './login';

// The unsaved design exercises the shared picker inside another modal. A
// selection only changes the draft, and this test never saves the design.
test('job picker separates the current job from keyboard focus and discards stale results', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const jobs = ['Library speakers', 'Dining room audio', 'Garden speakers'].map((name, i) => ({
    id: 'a245580b-31f7-4404-b6ab-00000000000' + i, name, number: 'P-83' + i, customerName: 'River House', status: 'Active',
  }));
  const origin = new URL(page.url()).origin;
  let failOnce = true;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
    if (url.pathname === '/api/crm/projects/' + jobs[0].id) return route.fulfill({ json: jobs[0] });
    if (url.pathname !== '/api/crm/projects') return route.continue();
    const q = url.searchParams.get('q') ?? '';
    if (q && failOnce) {
      failOnce = false;
      return route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } });
    }
    return route.fulfill({ json: { items: jobs.filter(job => job.name.includes(q)) } });
  });
  await page.goto('/calculator/origin/project-builder?job=' + jobs[0].id);
  await expect(page.getByTestId('text-pending-job')).toContainText(jobs[0].name);
  await page.getByTestId('button-save-project').click();
  const save = page.getByRole('dialog', { name: 'Save design' });
  const open = save.getByTestId('button-pick-design-job');
  const picker = page.getByRole('dialog', { name: 'Link to a job' });
  const search = picker.getByRole('combobox', { name: 'Search jobs' });
  const selected = picker.getByRole('option', { selected: true });
  const last = picker.getByTestId('option-job-' + jobs[2].id);
  await open.press('Enter');
  await expect(search).toBeFocused();
  await expect(selected).toContainText(jobs[0].name);
  await search.press('ArrowUp');
  await expect(search).toHaveAttribute('aria-activedescendant', (await last.getAttribute('id'))!);
  await expect(last).toHaveAttribute('data-highlighted', '');
  await expect(selected).toContainText(jobs[0].name);
  await search.press('Escape');
  await expect(open).toBeFocused();
  await expect(save.getByTestId('text-pending-job')).toContainText(jobs[0].name);

  await open.press('Enter');
  await expect(last).toBeVisible();
  await search.press('ArrowDown');
  await search.fill('speakers');
  await search.press('Enter');
  await expect(picker.getByRole('option')).toHaveCount(0);
  await expect(picker.getByRole('alert')).toContainText('jobs');
  await picker.getByRole('button', { name: 'Try again' }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('speakers');
  await expect(picker.getByRole('option')).toHaveCount(2);
  await search.press('ArrowDown');
  await search.press('ArrowDown');
  await search.press('Enter');
  await expect(open).toBeFocused();
  await expect(save.getByTestId('text-pending-job')).toContainText(jobs[2].name);
});

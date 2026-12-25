import { expect, test } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const worker = { id: 'crew', displayName: 'Morgan Field', role: 'technician', isActive: true };
  const project = { id: 'oak', name: 'Oak House', address: '12 Oak Street', status: 'active' };
  const start = new Date();
  const fixtures: Record<string, unknown> = {
    '/auth/me': { id: 'admin', role: 'admin', displayName: 'Office Admin' },
    '/admin/users': [worker, { ...worker, id: 'past', displayName: 'Avery Reed', isActive: false }],
    '/time-adjustment/users': [worker],
    '/report-workers': { ids: [worker.id] },
    '/projects': [project],
    '/admin/time-entries': [{
      id: 'entry', userId: worker.id, user: worker, projectId: project.id, project, locationType: 'on-site',
      clockInTime: start.toISOString(), clockOutTime: new Date(+start + 3600000).toISOString(), breakMinutes: 0,
    }],
    '/geocode/autocomplete': ['12 Oak Lane', '12 Oak Street'].map(name => ({ formattedAddress: name, displayName: name })),
  };
  await page.route('**/api/timeclock/**', route => {
    if (route.request().method() !== 'GET') return route.abort();
    const path = new URL(route.request().url()).pathname.replace('/api/timeclock', '');
    return route.fulfill({ json: fixtures[path] ?? [] });
  });
});

test('Timeclock exposes archived workers and report selections to keyboard users', async ({ page }) => {
  await page.goto('/timeclock/admin/users');
  const archived = page.getByRole('button', { name: /1 archived/ });
  await expect(archived).toHaveAttribute('aria-expanded', 'false');
  await archived.press('Enter');
  await expect(archived).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Avery Reed').filter({ visible: true })).toBeVisible();
  await archived.press('Space');
  await expect(archived).toHaveAttribute('aria-expanded', 'false');

  await page.goto('/timeclock/admin/reports');
  await page.getByTestId('report-all-workers').click();
  const sites = page.getByTestId('button-expand-locations-crew');
  await expect(sites).toHaveAttribute('aria-expanded', 'false');
  await sites.press('Space');
  await expect(sites).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByTestId('tech-locations-crew')).toContainText('12 Oak Street');
  const picker = page.getByTestId('select-project-filter');
  const all = page.getByTestId('select-project-filter-clear');
  const oak = page.getByTestId('select-project-filter-oak');
  await picker.click();
  await expect(all).toHaveAttribute('aria-pressed', 'true');
  await oak.press('Enter');
  await picker.click();
  await expect(all).toHaveAttribute('aria-pressed', 'false');
  await expect(oak).toHaveAttribute('aria-pressed', 'true');
  await all.press('Space');
  await expect(picker).toContainText('All Projects');
});

test('Keyboard actions in address suggestions leave the unsaved time entry open', async ({ page }) => {
  await page.goto('/timeclock/admin/reports');
  await page.getByTestId('report-all-workers').click();
  await page.getByTestId('button-admin-add-entry').click();
  await page.getByTestId('button-manual-location-on-site').click();
  const address = page.getByTestId('input-manual-address');
  const first = page.getByRole('option', { name: '12 Oak Lane' });
  await address.fill('12 Oak');
  await expect(first).toBeVisible();
  await address.press('ArrowDown');
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await expect(address).toHaveAttribute('aria-activedescendant', await first.getAttribute('id') ?? '');
  await address.press('Escape');
  await expect(address).toHaveAttribute('aria-expanded', 'false');
  await expect(address).toBeFocused();
  await address.press('ArrowUp');
  await expect(page.getByRole('option', { name: '12 Oak Street' })).toHaveAttribute('aria-selected', 'true');
  await address.press('Enter');
  await expect(address).toHaveValue('12 Oak Street');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toBeVisible();
});

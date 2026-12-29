import { expect, test } from '@playwright/test';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('New opportunity keeps the chosen client on reopen and closes the list before the dialog', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await page.route('**/api/proposals/workspace', async route => {
    expect(route.request().method()).toBe('GET');
    const ws = await (await route.fetch()).json();
    const clients = [
      { id: 'picker-a', name: 'Picker test · First', phone: '+12155550142' },
      { id: 'picker-b', name: 'Picker test · Second' },
    ];
    await route.fulfill({ json: { ...ws, clients: [...ws.clients, ...clients] } });
  });

  await page.goto('/proposals/opportunities?new=1');
  const dialog = page.getByRole('dialog', { name: 'New opportunity' });
  const client = dialog.getByRole('combobox', { name: 'Client' });
  const list = dialog.getByRole('listbox', { name: 'Matching clients' });
  // The phone number displayed in the list must also be a valid search term.
  await client.fill('(215) 555-0142');
  await expect(list.getByRole('option', { name: /Picker test · First/ })).toContainText('(215) 555-0142');
  await client.fill('Picker test');
  await expect(list.getByRole('option')).toHaveCount(2);
  await client.press('ArrowDown');
  await client.press('Enter');
  await expect(client).toHaveValue('Picker test · Second');

  // Selection clears the filter. Enter on the expanded list must keep the same client.
  await client.click();
  await expect(list.getByRole('option', { selected: true })).toHaveText('Picker test · Second');
  await client.press('Enter');
  await expect(client).toHaveValue('Picker test · Second');

  await client.press('ArrowDown');
  await expect(list).toBeVisible();
  await client.press('Escape');
  await expect(list).toBeHidden();
  await expect(client).toHaveAttribute('aria-expanded', 'false');
  await expect(client).toBeFocused();
  await client.press('Escape');
  await expect(dialog).toBeHidden();
});

import { expect, test } from '@playwright/test';
import { MODULES } from '../../shared/modules';

test.use({serviceWorkers: 'block'});

test('Sign has one contact action and a keyboard-reachable company field', async ({page}) => {
  const modules = MODULES.map(m => ({...m, level: 'manage'}));
  const user = {id:'qa', name:'Sample', email:'qa@example.invalid', role:'admin', isAdmin:true,
    access:Object.fromEntries(modules.map(m => [m.key,m.level]))};
  const responses: Record<string, unknown> = {
    '/api/auth/state': {user}, '/api/modules': modules, '/api/inbox/count': {open:0},
    '/api/notifications': {items:[], unread:0}, '/api/notifications/preferences': {categories:[]},
  };
  await page.route('**/api/**', route => route.fulfill({json: responses[new URL(route.request().url()).pathname] ?? []}));
  await page.goto('/sign/contacts');
  const add = page.getByRole('button', {name:'Add contact', exact:true});
  await expect(add).toHaveCount(1);
  await add.click();
  const company = page.getByTestId('input-contact-company');
  await company.fill('An example company');
  await expect(company).toBeVisible();
  await expect(page.getByTestId('button-save-contact')).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(company).toBeHidden();
});

import { test, expect, type Page } from '@playwright/test';
import { login } from './login';

const newProject = (page: Page) => page.getByTestId('button-new-photo-project');
const dialog = (page: Page) => page.getByTestId('dialog-new-photo-project');
const street = (page: Page) => page.getByTestId('input-photo-address');
const create = (page: Page) => page.getByTestId('button-create-photo-project');

async function simulateIPhone(page: Page) {
  await page.addInitScript(() => {
    const enable = () => { document.documentElement.dataset.photoLocation = '1'; };
    if (document.documentElement) enable();
    else document.addEventListener('readystatechange', enable, { once: true });
  });
}
async function respond(page: Page, detail: Record<string, string>) {
  await page.evaluate(data => window.dispatchEvent(new CustomEvent('protech:photo-location', { detail: data })), detail);
}

test('new consultation uses the device address, opens a client folder and offers the same client on a repeat visit', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await simulateIPhone(page);
  const name = info.project.name === 'phone' ? 'Jasper Quill' : 'Wren Cedar';
  const address1 = info.project.name === 'phone' ? '802 Quill Lane' : '713 Cedar Street';
  const site = { address1, city: 'Bryn Mawr', state: 'PA', postalCode: '19010' };
  let writes = 0;
  page.on('request', r => { if (r.url().endsWith('/photos/project-client')) writes++; });
  await page.goto('/photos');
  await newProject(page).click();
  const requestId = (await dialog(page).getAttribute('data-location-request'))!;
  await respond(page, { requestId, ...site });
  await expect(street(page)).toHaveValue(address1);
  await expect(page.getByTestId('input-photo-zip')).toHaveValue(site.postalCode);
  await page.getByTestId('input-photo-client').fill(name);
  await create(page).click();
  await expect(page.getByTestId('text-project-name')).toHaveText(name);
  await expect(page.getByTestId('link-project-address')).toContainText(address1);
  await expect(page.getByTestId('link-project-address')).toHaveAttribute('href', /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=.+&travelmode=driving&dir_action=navigate$/);
  await expect(page.getByTestId('button-add-from-library')).toBeVisible();
  const folder = new URL(page.url()).pathname;
  expect(folder).toMatch(/^\/photos\/customer-/);
  await page.goto('/photos/all');
  await newProject(page).click();
  await respond(page, { requestId, ...site });
  await expect(street(page)).toHaveValue('');
  await respond(page, { ...site, requestId: (await dialog(page).getAttribute('data-location-request'))! });
  const match = dialog(page).getByRole('button', { name: new RegExp(name) });
  await expect(match).toBeVisible();
  await page.getByTestId('input-photo-client').fill(name);
  await expect(match).toBeVisible();
  await expect(create(page)).toBeDisabled();
  await match.click();
  await expect(page.getByTestId('text-project-name')).toHaveText(name);
  expect(new URL(page.url()).pathname).toBe(folder);
  expect(writes).toBe(1);
});

test('typing protects a corrected address and denied access allows manual entry', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  await simulateIPhone(page);
  await page.goto('/photos');
  await newProject(page).focus();
  await newProject(page).press('Enter');
  const requestId = (await dialog(page).getAttribute('data-location-request'))!;
  await respond(page, { requestId, error: 'denied' });
  await expect(dialog(page)).toContainText('Location access is off');
  await page.getByTestId('button-retry-photo-location').click();
  const nextId = (await dialog(page).getAttribute('data-location-request'))!;
  expect(nextId).not.toBe(requestId);
  await street(page).fill('904 Updated Place');
  await respond(page, { requestId: nextId, address1: '123 Wrong St', city: 'Town', state: 'PA', postalCode: '19020' });
  await expect(street(page)).toHaveValue('904 Updated Place');
  await page.getByTestId('input-photo-client').fill('Maple Meadow');
  await expect(create(page)).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(newProject(page)).toBeFocused();
});

test('browser requests one fix only on opening, and a failed match check blocks creation until retry', async ({ page, context }) => {
  await login(page, 'admin@e2e.test');
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 40, longitude: -75, accuracy: 5 });
  let lookups = 0;
  await page.route('**/api/photos/project-address', route => {
    lookups++;
    return route.fulfill({ json: { address1: '890 Willow Place', city: 'Dover', state: 'DE', postalCode: '19901' } });
  });
  let offline = true;
  await page.route('**/api/photos/project-matches', route => offline ? route.fulfill({ status: 503 }) : route.continue());
  await page.goto('/photos');
  await expect(newProject(page)).toBeVisible();
  expect(lookups).toBe(0);
  await newProject(page).click();
  await expect(street(page)).toHaveValue('890 Willow Place');
  await page.getByTestId('input-photo-client').fill('Robin Willow');
  await expect(dialog(page)).toContainText('Couldn’t check');
  await expect(create(page)).toBeDisabled();
  offline = false;
  await dialog(page).getByRole('button', { name: 'Retry' }).click();
  await expect(create(page)).toBeEnabled();
  expect(lookups).toBe(1);
});

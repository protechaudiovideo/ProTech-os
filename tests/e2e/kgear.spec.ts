import { openSection } from './nav';
// KGEAR Calculator in the browser: the Project Builder workflows (KGR-019..023) and role access.
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

async function pickSpeaker(page: Page, zone: number, row: number, id: string) {
  await page.getByTestId(`card-zone-${zone}`).getByTestId('select-speaker').nth(row).click();
  await page.getByTestId(`option-speaker-${id}`).click();
}

async function pickAppType(page: Page, zone: number, key: string) {
  await page.getByTestId(`card-zone-${zone}`).getByTestId('select-app-type').click();
  await page.getByTestId(`option-app-type-${key}`).click();
}

test('build zones, calculate the minimum amplifiers, read the results and export the CSV', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  // Plan 5.11: KGEAR is the KGEAR side of the one "Speaker & amp calculator" (the old /kgear address redirects).
  await page.getByTestId('card-module-calculator').click();
  await openSection(page, 'switch-engine-kgear');
  await expect(page).toHaveURL(/\/calculator\/kgear$/);
  await expect(page.getByRole('heading', { name: 'Project Builder' })).toBeVisible();
  await expect(page.getByText('Based on KGEAR Amplifier to Speaker Matching Table Rev. 20240524')).toBeVisible();

  // KGR-019: starts with Zone 1, Bar / Restaurant, one empty row; Calculate is off until a row is complete.
  await expect(page.getByTestId('card-zone-0').getByTestId('input-zone-name')).toHaveValue('Zone 1');
  await expect(page.getByTestId('card-zone-0').getByTestId('select-app-type')).toContainText('Bar / Restaurant');
  await expect(page.getByTestId('card-zone-0').getByTestId('select-app-type')).toContainText('60-90%');
  await expect(page.getByTestId('button-calculate')).toBeDisabled();
  await expect(page.getByTestId('button-remove-zone')).toHaveCount(0);

  // The speaker list is grouped by category and shows the impedance text.
  await page.getByTestId('card-zone-0').getByTestId('select-speaker').click();
  await expect(page.getByRole('listbox').getByText('Full-Range Speakers')).toBeVisible();
  await expect(page.getByTestId('option-speaker-gf42')).toContainText('8Ω – 32Ω selectable');
  await page.getByTestId('option-speaker-gh8').click();
  await page.getByTestId('card-zone-0').getByTestId('input-qty').fill('6');
  await expect(page.getByTestId('button-calculate')).toBeEnabled();

  // A second zone with two rows; then remove one row.
  await page.getByTestId('button-add-zone').click();
  await expect(page.getByTestId('card-zone-1').getByTestId('input-zone-name')).toHaveValue('Zone 2');
  await page.getByTestId('card-zone-1').getByTestId('input-zone-name').fill('Patio');
  await pickAppType(page, 1, 'outdoor');
  await pickSpeaker(page, 1, 0, 'gh12');
  await page.getByTestId('card-zone-1').getByTestId('input-qty').first().fill('4');
  await page.getByTestId('card-zone-1').getByTestId('button-add-speaker').click();
  await expect(page.getByTestId('card-zone-1').getByTestId('row-speaker')).toHaveCount(2);
  await page.getByTestId('card-zone-1').getByTestId('button-remove-speaker').nth(1).click();
  await expect(page.getByTestId('card-zone-1').getByTestId('row-speaker')).toHaveCount(1);

  // KGR-020/021
  await page.getByTestId('button-calculate').click();
  await expect(page.getByTestId('box-minimum')).toBeVisible();
  await expect(page.getByTestId('text-total-amps')).toHaveText('1 amp');
  await expect(page.getByTestId('box-minimum')).toContainText('1× GA43');
  await expect(page.getByTestId('tiles-summary')).toContainText('10Speakers');
  await expect(page.getByTestId('tiles-summary')).toContainText('2Zones');
  await expect(page.getByTestId('tiles-summary')).toContainText('3.0kWSystem Power');
  await expect(page.getByTestId('tiles-summary')).toContainText('100%Ch. Utilization');
  await expect(page.getByTestId('card-zone-result')).toHaveCount(2);
  await expect(page.getByTestId('card-zone-result').first()).toContainText('6× GH8');
  await expect(page.getByTestId('card-zone-result').first()).toContainText('at 16Ω');
  await expect(page.getByTestId('card-zone-result').first()).toContainText('63% of 300W');
  await expect(page.getByTestId('card-zone-result').nth(1)).toContainText('Outdoor / Boat / High Noise');
  await expect(page.getByTestId('card-zone-result').nth(1)).toContainText('94% of 400W');
  await expect(page.getByTestId('card-amp-unit')).toHaveCount(1);
  await expect(page.getByTestId('card-amp-unit')).toContainText('GA43 #1');
  await expect(page.getByTestId('card-amp-unit')).toContainText('4/4 ch (100%)');
  await expect(page.getByTestId('table-shopping-list')).toContainText('GA43');

  // KGR-022: CSV download.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByTestId('button-export-csv').click()]);
  expect(download.suggestedFilename()).toMatch(/^kgear-config-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = readFileSync((await download.path())!, 'utf8');
  expect(csv).toContain('SYSTEM SUMMARY\nTotal Zones,2\nTotal Speakers,10\nTotal Amplifiers,1\nTotal System Power (W),3000');
  expect(csv).toContain('Bar / Restaurant'); // zone 1 kept the default type
  expect(csv).toContain('Patio,Outdoor / Boat / High Noise,GH12,4,');

  // Any edit clears the result (KGR-019).
  await page.getByTestId('card-zone-0').getByTestId('input-qty').fill('7');
  await expect(page.getByTestId('box-minimum')).toHaveCount(0);
});

test('70V speakers are warned and nothing can be matched', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/kgear');
  await pickSpeaker(page, 0, 0, 'gc6t');
  await page.getByTestId('input-qty').fill('8');
  await page.getByTestId('button-calculate').click();
  await expect(page.getByTestId('text-error')).toHaveText('No compatible amplifier configurations found for the selected speakers.');
  await expect(page.getByTestId('box-warnings')).toContainText('GC6T in Zone 1 — 70V/100V speaker — not supported for direct amp matching');
  await expect(page.getByTestId('box-minimum')).toHaveCount(0);
});

test('save, save as, load, new and delete projects', async ({ page }, info) => {
  const name = `Smith bar ${info.project.name}`;
  await login(page, 'pm@e2e.test');
  await page.goto('/kgear');
  await expect(page.getByTestId('input-project-name')).toHaveValue('Untitled Project');
  await page.getByTestId('input-project-name').fill(name);
  await page.getByTestId('card-zone-0').getByTestId('input-zone-name').fill('Main bar');
  await pickAppType(page, 0, 'dj-dance');
  await pickSpeaker(page, 0, 0, 'gs18');
  await page.getByTestId('input-qty').fill('2');
  await page.getByTestId('button-save').click();
  await expect(page.getByTestId('button-save')).toHaveText('Saved');

  // Save As asks for a name and always makes a new project.
  await page.getByTestId('button-design-options').click();
  await page.getByTestId('button-save-as').click();
  const saveCopy = page.getByRole('dialog', { name: 'Save as a copy' });
  await expect(saveCopy.getByLabel('Project name')).toHaveValue(name);
  await saveCopy.getByLabel('Project name').fill(`${name} copy`);
  await saveCopy.getByRole('button', { name: 'Save copy' }).click();
  await expect(page.getByTestId('input-project-name')).toHaveValue(`${name} copy`);
  // Saving can finish before the closing menu unmounts. Reopen only after it leaves the DOM.
  await expect(page.getByTestId('button-save-as')).toHaveCount(0);

  // New Project resets the page.
  await page.getByTestId('button-design-options').click();
  await page.getByTestId('button-new-project').click();
  await expect(page.getByTestId('input-project-name')).toHaveValue('Untitled Project');
  await expect(page.getByTestId('card-zone-0').getByTestId('input-zone-name')).toHaveValue('Zone 1');

  // Load brings back only the inputs.
  await page.getByTestId('button-load-projects').click();
  const list = page.getByTestId('list-projects');
  await expect(list.getByText(name, { exact: true })).toBeVisible();
  await expect(list.getByText(`${name} copy`, { exact: true })).toBeVisible();
  await list.getByText(name, { exact: true }).click();
  await expect(page.getByTestId('list-projects')).toHaveCount(0);
  await expect(page.getByTestId('input-project-name')).toHaveValue(name);
  await expect(page.getByTestId('card-zone-0').getByTestId('input-zone-name')).toHaveValue('Main bar');
  await expect(page.getByTestId('card-zone-0').getByTestId('select-app-type')).toContainText('DJ / Dance');
  await expect(page.getByTestId('card-zone-0').getByTestId('select-speaker')).toContainText('GS18');
  await expect(page.getByTestId('input-qty')).toHaveValue('2');
  await expect(page.getByTestId('box-minimum')).toHaveCount(0);

  // Save again updates the loaded project (no third copy).
  await page.getByTestId('input-qty').fill('3');
  await page.getByTestId('button-save').click();
  await expect(page.getByTestId('button-save')).toHaveText('Saved');
  await page.getByTestId('button-load-projects').click();
  await expect(page.getByTestId('list-projects').getByText(name, { exact: true })).toHaveCount(1);

  // Delete after confirming; the open project becomes Untitled.
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('list-projects').getByRole('button', { name: `Delete ${name}`, exact: true }).click();
  await expect(page.getByTestId('list-projects').getByText(name, { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('input-project-name')).toHaveValue('Untitled Project');
  await expect(page.getByTestId('list-projects').getByText(`${name} copy`, { exact: true })).toBeVisible();
});

test('technicians calculate and save their own projects; virtual assistants have no KGEAR', async ({ page, browser }) => {
  await login(page, 'tech@e2e.test'); // Ben, Dec 9: technicians save their own projects (KGEAR edit)
  await expect(page.getByTestId('card-module-calculator')).toBeVisible();
  await page.goto('/kgear');
  await expect(page).toHaveURL(/\/calculator\/kgear$/);
  await expect(page.getByTestId('button-save')).toBeVisible();
  await expect(page.getByTestId('text-save-hint')).toHaveCount(0);
  await pickSpeaker(page, 0, 0, 'gc6');
  await page.getByTestId('input-qty').fill('8');
  await page.getByTestId('button-calculate').click();
  await expect(page.getByTestId('text-total-amps')).toHaveText('1 amp');
  expect((await page.request.post('/api/kgear/projects', { data: { name: 'Tech job', data: {} } })).status()).toBe(200);

  const va = await browser.newPage();
  await login(va, 'va@e2e.test');
  await expect(va.getByTestId('card-module-calculator')).toHaveCount(0);
  await va.goto('/kgear');
  await expect(va.getByTestId('text-not-found')).toBeVisible();
  expect((await va.request.get('/api/kgear/speakers')).status()).toBe(403);
  await va.close();
});

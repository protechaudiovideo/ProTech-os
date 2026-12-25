import { openSection } from './nav';
// Origin Calculator in the browser: build a project, generate the rack, swap amps, download the PDF,
// save, share and open the shared link without an account; the Database and Analytics pages; roles.
import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { login } from './login';

/** Picks a speaker in group (zone, group) with the search picker and sets the quantity. */
async function pickSpeaker(page: Page, zone: number, group: number, name: string, qty: number) {
  const g = page.getByTestId(`group-${zone}-${group}`);
  await g.getByTestId('select-speaker').click();
  await g.getByTestId('input-search-speaker').fill(name);
  await g.getByTestId('option').filter({ hasText: new RegExp(`^${name}\\s+—`) }).first().click();
  await g.getByTestId('input-quantity').fill(String(qty));
}

async function calc(page: Page, baseURL: string, zones: unknown[]) {
  const res = await page.request.post('/api/origin/calculate/project', { headers: { Origin: baseURL }, data: { zones, requireDante: false, optimizeFor: 'price' } });
  expect(res.status()).toBe(200);
  return res.json();
}

async function speakerId(page: Page, name: string) {
  const list = await (await page.request.get('/api/origin/speakers')).json();
  return list.find((s: { name: string }) => s.name === name).id as string;
}

test('build, generate, swap, PDF, save, share and open the shared link (ORG-055..067)', async ({ page, browser, baseURL, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL });
  await login(page, 'pm@e2e.test');
  await page.goto('/origin');
  await expect(page.getByTestId('link-origin-dashboard')).toHaveCount(1);
  await expect(page.getByTestId('link-origin-database')).toHaveCount(0); // edit, not manage

  await openSection(page, 'link-origin-project-builder');
  await expect(page.getByTestId('panel-rack-empty')).toBeVisible();
  await expect(page.getByTestId('input-zone-name-0')).toHaveValue('Main Area');
  await page.getByTestId('input-zone-name-0').fill('Patio');
  await pickSpeaker(page, 0, 0, 'PC60', 4);
  // PC60 supports both modes; switch to Hi-Z, which picks the first tap (60W)
  await page.getByTestId('group-0-0').getByTestId('button-mode-hiz').click();
  await page.getByTestId('group-0-0').getByTestId('select-tap').click();
  await page.getByTestId('group-0-0').getByTestId('option').filter({ hasText: '30W (70V)' }).first().click();

  await page.getByTestId('button-add-zone').click();
  await page.getByTestId('input-zone-name-1').fill('Den');
  await pickSpeaker(page, 1, 0, 'D65', 4);

  const pc60 = await speakerId(page, 'PC60');
  const d65 = await speakerId(page, 'D65');
  const expected = await calc(page, baseURL!, [
    { name: 'Patio', speakerGroups: [{ speakerId: pc60, quantity: 4, impedanceMode: 'hiZ', tapWattage: 30, loZWattage: null }] },
    { name: 'Den', speakerGroups: [{ speakerId: d65, quantity: 4, impedanceMode: 'lowZ', tapWattage: null, loZWattage: 40, longWireRun: false }] },
  ]);

  await page.getByTestId('button-generate-rack').click();
  await expect(page.getByTestId('panel-rack')).toBeVisible();
  await expect(page.getByTestId('text-rack-total')).toHaveText(`$${expected.totalCost.toLocaleString()}`);
  for (const [i, amp] of expected.amplifierRack.entries()) await expect(page.getByTestId(`text-amp-name-${i}`)).toHaveText(amp.amplifierName);

  // Dante swap changes the card and the total (ORG-058)
  const first = expected.amplifierRack[0];
  const dantePrice = first.danteVariant ? first.danteVariant.price : first.danteAlternative.totalCost;
  await page.getByTestId('button-dante-0').click();
  await expect(page.getByTestId('text-rack-total')).toHaveText(`$${(expected.totalCost - first.totalCost + dantePrice).toLocaleString()}`);
  await page.getByTestId('button-dante-0').click();
  await expect(page.getByTestId('text-rack-total')).toHaveText(`$${expected.totalCost.toLocaleString()}`);

  // PDF (ORG-060): downloaded with the project name once saved; the unsaved file name first
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByTestId('button-download-pdf').click()]);
  expect(pdf.suggestedFilename()).toBe('speaker_rack_design.pdf');
  const bytes = await readFile((await pdf.path())!);
  expect(bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(bytes.toString('latin1')).toContain('SYSTEM SUMMARY');

  // Save (ORG-061)
  const projectName = `Shore House ${info.project.name}`;
  await page.getByTestId('button-save-project').click();
  await page.getByTestId('input-config-name').fill(projectName);
  await page.getByTestId('button-save-confirm').click();
  await expect(page.getByTestId('toast-origin')).toHaveText(`Saved "${projectName}"`);

  // Share (ORG-066): link copied, then the copy and revoke buttons show
  await page.getByTestId('button-share-project').click();
  await expect(page.getByTestId('toast-origin')).toHaveText('Share link copied to clipboard');
  await expect(page.getByTestId('button-copy-share')).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/\/origin\/shared\/[0-9a-f]{32}$/);

  // The shared link works with no account (ORG-067)
  const guest = await browser.newContext();
  const gp = await guest.newPage();
  await gp.goto(link);
  await expect(gp.getByTestId('text-shared-name')).toHaveText(projectName);
  await expect(gp.getByTestId('panel-shared-rack')).toBeVisible();
  await expect(gp.getByText(`$${expected.totalCost.toLocaleString()}`).first()).toBeVisible();

  // Revoke: the link stops working
  await page.getByTestId('button-revoke-share').click();
  await expect(page.getByTestId('toast-origin')).toHaveText('Share link revoked');
  await gp.reload();
  await expect(gp.getByTestId('text-shared-not-found')).toBeVisible();
  await guest.close();

  // Dashboard: open, duplicate, delete (ORG-063)
  await openSection(page, 'link-origin-dashboard');
  const card = page.locator('[data-testid^="card-project-"]').filter({ hasText: projectName }).first();
  await expect(card).toContainText('2 zones');
  // The speaker count adds the form's text values ("00404 speakers"), as the app does (bug listed for Ben).
  const cardId = (await card.getAttribute('data-testid'))!.replace('card-project-', '');
  await page.getByTestId(`button-duplicate-project-${cardId}`).click();
  await expect(page.getByTestId('toast-origin')).toHaveText('Project duplicated');
  const copy = page.locator('[data-testid^="card-project-"]').filter({ hasText: `${projectName} (Copy)` });
  await expect(copy).toHaveCount(1);
  const copyId = (await copy.getAttribute('data-testid'))!.replace('card-project-', '');
  await copy.hover();
  await page.getByTestId(`button-delete-project-${copyId}`).click();
  await page.getByTestId(`button-confirm-delete-project-${copyId}`).click();
  await expect(page.getByTestId('toast-origin')).toHaveText('Project deleted');
  await page.getByTestId(`button-open-project-${cardId}`).click();
  await expect(page).toHaveURL(/\/origin\/project-builder$/);
  await expect(page.getByTestId('toast-origin')).toHaveText(`Loaded "${projectName}"`);
  await expect(page.getByTestId('input-zone-name-1')).toHaveValue('Den');
});

test('above-target rack offers the optimal amp; the swap updates card, total and PDF (ORG-041, ORG-059, A-ORG-12, D-13)', async ({ page, baseURL }) => {
  await login(page, 'pm@e2e.test');
  await page.goto('/origin/project-builder');
  // 2x D83 (50W, 6 ohm): one per channel on a ProA125.1 at 83.3%, above the 80% target
  await pickSpeaker(page, 0, 0, 'D83', 2);
  const d83 = await speakerId(page, 'D83');
  const expected = await calc(page, baseURL!, [{ name: 'Main Area', speakerGroups: [{ speakerId: d83, quantity: 2, impedanceMode: 'lowZ', tapWattage: null, loZWattage: 50, longWireRun: false }] }]);
  const amp = expected.amplifierRack[0];
  expect(amp.status).toBe('aboveTarget');
  await page.getByTestId('button-generate-rack').click();
  await expect(page.getByTestId('card-amp-0').getByTestId('badge-status')).toHaveText('Above Target');
  await expect(page.getByTestId('card-amp-0').getByTestId('text-power-utilization')).toContainText('Above Target');
  await page.getByTestId('button-optimal-0').click();
  await expect(page.getByTestId('text-amp-name-0')).toHaveText(amp.optimalAlternative.name);
  await expect(page.getByTestId('card-amp-0').getByTestId('badge-status')).toHaveText('Optimal');
  await expect(page.getByTestId('text-rack-total')).toHaveText(`$${amp.optimalAlternative.price.toLocaleString()}`);
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByTestId('button-download-pdf').click()]);
  const text = (await readFile((await pdf.path())!)).toString('latin1');
  expect(text).toContain(`(${amp.optimalAlternative.name})`);
  expect(text).toContain(`$${amp.optimalAlternative.price.toLocaleString()}`);
  expect(text).not.toContain('Safe');
  await page.getByTestId('button-revert-0').click();
  await expect(page.getByTestId('text-rack-total')).toHaveText(`$${amp.totalCost.toLocaleString()}`);
});

test('speaker specs popover and Lo-Z controls (ORG-045, ORG-006, ORG-009)', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/origin/project-builder');
  await pickSpeaker(page, 0, 0, 'D65', 2);
  const g = page.getByTestId('group-0-0');
  await expect(g.getByTestId('input-watts')).toHaveValue('40');
  await expect(g.getByTestId('button-long-wire')).toHaveAttribute('title', /under 100ft/);
  await g.getByTestId('button-long-wire').click();
  await expect(g.getByTestId('button-long-wire')).toHaveAttribute('title', /over 100ft/);
  await g.getByTestId('button-speaker-specs').click();
  await expect(page.getByText('Director 6 Series', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Impedance').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Close specifications for .*D65/i })).toBeVisible();
  // On phones the popover can sit over the zone input. The gutter is always outside.
  await page.mouse.click(4, Math.round(page.viewportSize()!.height / 2));
  await expect(page.getByText('Director 6 Series', { exact: true })).toHaveCount(0);
  // Technician (view): calculator yes, saving no (D-14)
  await expect(page.getByTestId('button-save-project')).toHaveCount(0);
  await expect(page.getByTestId('button-load-project')).toBeVisible();
  await page.getByTestId('button-generate-rack').click();
  await expect(page.getByTestId('panel-rack')).toBeVisible();
  await expect(page.getByTestId('link-origin-database')).toHaveCount(0);
  await expect(page.getByTestId('link-origin-analytics')).toHaveCount(0);
  await page.goto('/origin/database');
  await expect(page.getByTestId('text-origin-not-found')).toBeVisible();
});

test('speaker details stay in view and a late response cannot replace the new model', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/origin/project-builder');
  const first = await speakerId(page, 'D65');
  const second = await speakerId(page, 'D83');
  let release!: () => void;
  const delay = new Promise<void>(resolve => { release = resolve; });
  let firstWasRequested = false;
  await page.route(`**/api/origin/speakers/${first}/specs`, async route => {
    firstWasRequested = true;
    await delay;
    await route.fulfill({ json: { series: 'First model', powerWatts: 40 } });
  });
  await page.route(`**/api/origin/speakers/${second}/specs`, route =>
    route.fulfill({ json: { series: 'Second model', powerWatts: 50 } }));
  const info = page.getByTestId('button-speaker-specs');
  await pickSpeaker(page, 0, 0, 'D65', 2);
  try {
    expect(firstWasRequested).toBe(false);
    await info.click();
    await expect.poll(() => firstWasRequested).toBe(true);
    await page.keyboard.press('Escape');
    await expect(info).toBeFocused();
    await pickSpeaker(page, 0, 0, 'D83', 2);
    await info.click();
    const panel = page.getByRole('dialog', { name: /Specifications for D83/ });
    await expect(panel).toBeInViewport({ ratio: 0.99 });
    await expect(panel).toContainText('Second model');
    const pending = page.waitForResponse(res => res.url().endsWith(`/speakers/${first}/specs`));
    release();
    await (await pending).finished();
    await page.keyboard.press('Escape');
    await expect(info).toBeFocused();
    await info.click();
    await expect(panel).toContainText('50W');
    await expect(panel).not.toContainText('First model');
  } finally {
    release();
  }
});

test('Database page: browse, search, add, edit and delete (ORG-049, ORG-050, ORG-051)', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/origin');
  await openSection(page, 'link-origin-database');
  const items = page.locator('[data-testid="row-item"]:visible, [data-testid="card-item"]:visible');
  await expect(items).toHaveCount(134);
  await expect(page.getByTestId('text-count').first()).toContainText('134 speakers / 22 subwoofers');
  await page.getByTestId('input-search-speakers').fill('PC60');
  await expect(items).toHaveCount(5); // PC60, PC60S, PPC60T, PPC60T-8, PPC60TDT
  const name = `ZZ Test ${info.project.name}`;
  await page.getByTestId('button-add').click();
  await page.locator('[data-testid="input-model-name"]:visible').fill(name);
  await page.locator('[data-testid="input-power-watts"]:visible').fill('50');
  await page.locator('[data-testid="button-submit"]:visible').click();
  // After a save the page shows its loading screen and rebuilds the search box (as in the app),
  // so a search typed while it reloads can be lost: type it again until the new speaker shows.
  await expect(async () => {
    await page.getByTestId('input-search-speakers').fill(name);
    await expect(items).toHaveCount(1, { timeout: 1000 });
  }).toPass();
  await items.first().getByTestId('button-edit').click();
  await page.locator('[data-testid="input-series"]:visible').fill('Lab');
  await page.locator('[data-testid="button-submit"]:visible').click();
  await expect(items.first()).toContainText('Lab');
  await items.first().getByTestId('button-edit').click();
  await items.first().getByTestId('button-delete').click();
  await items.first().getByTestId('button-confirm-delete').click();
  await expect(items).toHaveCount(0);

  await page.getByTestId('tab-amplifiers').click();
  await expect(items).toHaveCount(20);
  await expect(page.getByTestId('text-count').first()).toContainText('20 amplifiers / 8 Dante-enabled');
  await page.getByTestId('input-search-amplifiers').fill('ProA125.1');
  await expect(items).toHaveCount(2);
  await items.first().click();
  // A manager opens the edit form first. Cancel leaves the amplifier details expanded.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('2Ω per ch').locator('visible=true').first()).toBeVisible();
});

test('Analytics is gone, even for manage (ORG-077 removed, cut list A7); roles without Origin do not see Origin (ORG-075)', async ({ page, browser }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/calculator/origin');
  await expect(page.getByTestId('link-origin-database')).toHaveCount(1);
  await expect(page.getByTestId('link-origin-analytics')).toHaveCount(0);
  await page.goto('/origin/analytics');
  await expect(page.getByTestId('text-origin-not-found')).toBeVisible();

  const ctx = await browser.newContext();
  const va = await ctx.newPage();
  await login(va, 'va@e2e.test');
  await expect(va.getByTestId('nav-module-origin')).toHaveCount(0);
  await va.goto('/origin/project-builder');
  await expect(va.getByTestId('text-not-found')).toBeVisible();
  await ctx.close();
});

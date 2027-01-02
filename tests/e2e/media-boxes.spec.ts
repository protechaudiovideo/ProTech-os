import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

async function jobForMediaBox(name = 'Portside Residence') {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  try {
    const result = await db.query(`insert into core.projects (customer_id, name, status)
      select id, $1, 'active' from core.customers where display_name='Smith Residence' limit 1 returning id`, [name]);
    return result.rows[0].id as string;
  } finally { await db.end(); }
}

test('long job and rack names stay clear of directory actions', async ({ page, isMobile }) => {
  await login(page, 'pm@e2e.test');
  await page.setViewportSize(isMobile ? { width: 402, height: 874 } : { width: 1440, height: 900 });
  const name = 'RiverfrontClubhouse_MainLevel_TheaterAndLivingRoom_AudioDistribution_' + Date.now();
  const jobId = await jobForMediaBox(name);
  const rackName = 'ResidentialNetworkEnclosureLevel2Distribution0102';
  const rack = await page.request.post('/api/rackbuilder/jobs/' + jobId + '/racks', {
    data: { name: rackName, heightU: 24, depthIn: 20, type: 'floor' },
  });
  expect(rack.ok()).toBe(true);
  const { id } = await rack.json();
  await page.goto('/rack-builder');
  const title = page.getByTestId('link-job-' + jobId);
  await expect(title).toBeVisible();
  const open = page.getByTestId('group-job-' + jobId).getByRole('button', { name: 'Open job' });
  const right = (el: Element) => el.getBoundingClientRect().right;
  const left = (el: Element) => el.getBoundingClientRect().left;
  expect(await title.evaluate(right)).toBeLessThanOrEqual(await open.evaluate(left));
  const row = page.getByTestId('link-rack-' + id);
  expect(await row.getByText(rackName).evaluate(right)).toBeLessThanOrEqual(await row.locator('svg').last().evaluate(left));
  await page.goto('/rack-builder/media-boxes?jobId=' + jobId);
  const job = page.getByText(name, { exact: true });
  await expect(job).toBeVisible();
  expect(await job.evaluate(right)).toBeLessThanOrEqual(await page.getByRole('link', { name: 'All jobs' }).evaluate(left));
});

async function measure(page: Page, sizes: string[]) {
  for (const [index, label] of ['Width', 'Height', 'Depth'].entries()) {
    const container = await page.getByRole('dialog').isVisible() ? page.getByRole('dialog') : page.getByRole('tabpanel');
    await container.getByLabel(label + ' (in)', { exact: true }).first().fill(sizes[index]!);
  }
}

test('create, measure, position, verify and lock a media box, then open an independent copy', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const jobId = await jobForMediaBox();
  const id = (key: string) => page.getByTestId(key);
  const saved = () => expect(id('media-save-state')).toContainText('Saved', { timeout: 10000 });
  await page.goto('/rack-builder/media-boxes?jobId=' + jobId);
  await id('new-media-box').click();
  await page.getByLabel('Location or name').fill('Living room TV');
  await id('media-enclosure').selectOption('custom');
  await id('create-media-box').click();
  await expect(id('media-editor')).toBeVisible();
  const url = page.url();
  await page.getByRole('tab', { name: 'Box', exact: true }).click();
  await measure(page, ['14', '20', '3.5']);
  await id('media-add').click();
  await page.getByRole('button', { name: 'Custom', exact: true }).click();
  await page.getByRole('dialog').getByLabel('Item name').fill('Mini amplifier');
  await measure(page, ['6', '4', '2']);
  await id('media-add-custom').click();
  await expect(id('media-fit-result')).toContainText('Fits');
  await page.getByLabel('Back (in)', { exact: true }).fill('2');
  await expect(id('media-fit-result')).toContainText('Conflict');
  await page.getByLabel('Back (in)', { exact: true }).fill('0.25');
  await expect(id('media-fit-result')).toContainText('Fits');
  await saved();
  await page.reload();
  await id('media-item-0').click();
  await expect(page.getByLabel('Back (in)', { exact: true })).toHaveValue('0.25');
  await id('media-box-angle').getByText('3D').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(1);
  await id('media-actions').click();
  await page.getByRole('menuitem', { name: 'Lock for install' }).click();
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(id('media-editor').getByText(/Locked by Pat/)).toBeVisible();
  await expect(id('media-add')).toHaveCount(0);
  await id('media-actions').click();
  await page.getByRole('menuitem', { name: 'Duplicate' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Duplicate', exact: true }).click();
  await expect(page).not.toHaveURL(url);
  await expect(id('media-add')).toBeVisible();
  await expect(id('media-item-0')).toContainText('Mini amplifier');
  await page.goto(url);
  await expect(id('media-editor').getByText(/Locked by Pat/)).toBeVisible();
});

test('a wired box keeps version history, resets its test after moving equipment and protects invalid edits', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const jobId = await jobForMediaBox();
  const api = '/api/rackbuilder/media-boxes';
  const box = { id: 'custom', name: 'Test enclosure', usableWidth: 14, usableHeight: 20, usableDepth: 3.5 };
  const items = ['Receiver', 'Display'].map((name, index) => ({
    id: String(index), name, kind: 'device', width: 4, height: 3, depth: 1, rotation: 0, x: 1, y: 1 + index * 9, z: 0,
    ports: [{ id: 'p', label: 'HDMI 1', signal: 'hdmi', direction: index ? 'in' : 'out', face: index ? 'top' : 'bottom' }],
  }));
  const response = await page.request.post(api, { data: { jobId, name: 'Theater', doc: { schema: 1, box, items, connections: [] } } });
  expect(response.ok()).toBe(true);
  const { id } = await response.json();
  const path = '/rack-builder/media-boxes/' + id;
  const editor = page.getByTestId('media-editor');
  const saved = () => expect(page.getByTestId('media-save-state')).toContainText('Saved', { timeout: 10000 });
  await page.goto(path);
  await page.getByRole('tab', { name: 'Wiring' }).click();
  await page.getByRole('combobox', { name: 'From' }).selectOption({ index: 1 });
  await page.getByRole('combobox', { name: 'To', exact: true }).selectOption({ index: 1 });
  await page.getByRole('button', { name: 'Connect', exact: true }).click();
  await page.getByLabel('Cable label').fill('TV-1');
  await page.getByLabel('Plug depth (in)').fill('0.5');
  await page.getByLabel('Bend radius (in)').fill('0.5');
  await page.getByRole('button', { name: 'Bend', exact: true }).click();
  await page.getByText('Tested', { exact: true }).first().click();
  await saved();
  const savedDoc = async () => (await page.request.get(api + '/' + id)).json();
  const wired = await savedDoc();
  expect(wired.doc.connections[0]).toMatchObject({ label: 'TV-1', tested: true, signal: 'hdmi' });
  expect(wired.doc.connections[0].points).toHaveLength(1);
  await page.getByRole('tab', { name: 'Items' }).click();
  await page.getByTestId('media-item-0').click();
  await page.getByLabel('Top (in)', { exact: true }).fill('2');
  await page.getByText('Mount, fasteners and service space').click();
  await page.getByLabel('Rear', { exact: true }).fill('0.25');
  await page.getByLabel('Rear', { exact: true }).fill('');
  await saved();
  expect((await savedDoc()).doc.connections[0].tested).toBe(false);
  await page.getByLabel('Item name').fill('');
  const back = editor.getByRole('link', { name: 'Media boxes', exact: true });
  await back.click();
  await expect(editor.getByRole('alert')).toContainText('Check');
  await expect(page).toHaveURL(path);
  await page.getByLabel('Item name').fill('Updated receiver');
  await back.click();
  await expect(page.getByTestId('media-row-' + id)).toBeVisible();
  expect((await savedDoc()).doc.items[0].name).toEqual('Updated receiver');
  await page.goto(path + '?version=' + wired.version);
  await expect(page.getByTestId('media-add')).toHaveCount(0);
  await expect(page.getByTestId('media-item-0')).toContainText('Receiver');
  await page.getByTestId('media-actions').click();
  await page.getByRole('menuitem', { name: 'Restore version' }).click();
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page).toHaveURL(path);
  await expect(page.getByTestId('media-add')).toBeVisible();
  expect((await savedDoc()).doc.items[0].name).toEqual('Receiver');
});

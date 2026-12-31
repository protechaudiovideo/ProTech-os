import { expect, test } from '@playwright/test';
import type { ConduitPlan } from '../../shared/conduit/plan';
import { login } from './login';

test('a floor import keeps device assignments, asks for unknown cables and saves only the selected floor', async ({ page }, info) => {
  await login(page, 'admin@e2e.test');
  const create = async (url: string, data: object): Promise<string> => {
    const response = await page.request.post(url, { data });
    expect(response.status()).toBe(201);
    return (await response.json()).id;
  };
  const projectId = await create('/api/projects/projects', { name: 'Conduit fixture ' + info.project.name });
  const items = '/api/projects/projects/' + projectId + '/items';
  const ap = await create(items, {
    itemName: 'Access point', modelPartSku: 'U7-Pro', qtyRequired: 2, location: 'Second Floor > Hall',
  });
  const display = await create(items, { itemName: 'Display', qtyRequired: 1, location: 'Second Floor > Office' });
  await create(items, { itemName: 'Data jack', qtyRequired: 1, location: 'Basement' });
  await create(items, { itemName: 'Cat6 cable reel', qtyRequired: 1000, location: 'Second Floor > Hall' });

  const tool = '/api/agent/tools/projects_conduit_';
  const read = async (): Promise<ConduitPlan> => {
    const response = await page.request.post(tool + 'get', { data: { projectId } });
    await expect(response).toBeOK();
    return (await response.json()).result;
  };
  const initial = await read();
  expect(initial).toMatchObject({ version: 0, runs: [], queued: false });
  expect(initial.devices).toHaveLength(3);

  await page.goto('/conduit?project=' + projectId);
  await expect(page.getByTestId('conduit-calculator')).toBeVisible();
  const add = page.getByTestId('conduit-add-devices');
  const dialog = page.getByTestId('conduit-devices');
  const rows = dialog.getByTestId('device-row');
  const aps = rows.filter({ hasText: 'Access point' });
  const screen = rows.filter({ hasText: 'Display' });
  await add.click();
  await expect(rows).toHaveCount(3);
  await dialog.getByTestId('device-floor').selectOption('Second Floor');
  await expect(rows).toHaveCount(2);
  await expect(dialog.getByText('Data jack', { exact: true })).toHaveCount(0);
  await dialog.getByTestId('device-room').selectOption('Second Floor > Office');
  await expect(rows).toHaveCount(1);
  await expect(screen).toBeVisible();
  await dialog.getByTestId('device-room').selectOption('');
  await dialog.getByTestId('device-select-all').check();
  await expect(aps.getByTestId('device-cable')).toHaveValue('cat6');
  const quantity = aps.getByTestId('device-qty');
  await expect(quantity).toHaveValue('2');
  await quantity.fill('10000');
  expect(await quantity.evaluate(e => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
  await quantity.fill('2');
  const apply = dialog.getByTestId('device-apply');
  await expect(apply).toBeDisabled();
  await screen.getByTestId('device-cable').selectOption('hdmi');
  await screen.getByRole('button', { name: 'Add another cable for Display' }).click();
  await expect(apply).toBeDisabled();
  await screen.getByTestId('device-cable').nth(1).selectOption('cat6a');
  await expect(apply).toHaveText('Add 4 cables');
  await apply.click();
  await expect(dialog).toBeHidden();
  const cables = page.getByTestId('conduit-cable-row');
  await expect(cables).toHaveCount(3);
  await expect(page.getByTestId('conduit-fill')).not.toHaveText('0%');
  const save = page.getByTestId('conduit-save');
  const saved = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(tool + 'save'));
  await save.click();
  expect((await saved).ok()).toBe(true);
  await expect(save).toBeDisabled();
  const plan = await read();
  expect(plan).toMatchObject({ version: 1, queued: false, projectId });
  expect(plan.runs).toHaveLength(1);
  expect(plan.runs[0].cables).toEqual([
    { deviceId: ap, deviceName: 'Access point', id: 'cat6', qty: 2 },
    { deviceId: display, deviceName: 'Display', id: 'hdmi', qty: 1 },
    { deviceId: display, deviceName: 'Display', id: 'cat6a', qty: 1 },
  ]);

  await page.reload();
  await expect(cables).toHaveCount(3);
  await add.click();
  await expect(aps.getByTestId('device-check')).toBeDisabled();
  await expect(screen.getByTestId('device-check')).toBeDisabled();
  await expect(rows.filter({ hasText: 'Data jack' }).getByTestId('device-check')).toBeEnabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // Clear through the signed-in tool mirror. The project and its inventory stay intact.
  const cleared = await page.request.post(tool + 'save', { data: { projectId, version: plan.version, runs: [] } });
  await expect(cleared).toBeOK();
  const empty = await read();
  expect(empty).toMatchObject({ version: 2, runs: [], queued: false });
  expect(empty.devices).toEqual(initial.devices);
  await page.reload();
  await expect(add).toBeEnabled();
  await expect(cables).toHaveCount(0);
});

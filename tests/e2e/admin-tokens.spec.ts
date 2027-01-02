import { expect, test } from '@playwright/test';
import { login } from './login';

test('estimator reports must be selected alone and never default on', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/tokens');
  const open = page.getByTestId('button-new-token');
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'New bot token' });
  const basics = dialog.getByRole('checkbox', { name: 'ProTech OS basics · read' });
  const proposals = dialog.getByRole('group', { name: 'Proposals' });
  const reports = proposals.getByRole('checkbox', { name: /Estimator reports only/ });
  const writer = proposals.getByRole('checkbox', { name: 'Proposals · read and change' });
  const checked = dialog.getByRole('checkbox', { checked: true });
  await expect(basics).toBeChecked();
  await expect(proposals.getByRole('checkbox')).toHaveCount(3);
  await expect(proposals.getByRole('checkbox').last()).toHaveAccessibleName(/Estimator reports only/);
  await expect(reports).not.toBeChecked();
  const help = dialog.getByText('Counts only. No client details or edits.', { exact: true });
  await expect(help).toBeVisible();

  await writer.click();
  await expect(checked).toHaveCount(2);
  await help.click();
  await expect(reports).toBeChecked();
  await expect(checked).toHaveCount(1);
  await basics.click();
  await expect(reports).not.toBeChecked();
  await expect(checked).toHaveCount(1);
  await reports.click();
  await expect(basics).not.toBeChecked();
  await expect(reports).toBeChecked();
  await writer.click();
  await expect(reports).not.toBeChecked();
  await expect(writer).toBeChecked();
  await reports.click();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await open.click();
  await expect(basics).toBeChecked();
  await expect(reports).not.toBeChecked();
});

test('Messages requires an explicit standalone choice for your own account', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/admin/tokens');
  await page.getByTestId('button-new-token').click();
  const dialog = page.getByRole('dialog', { name: 'New bot token' });
  const messages = dialog.getByRole('group', { name: 'Messages', exact: true });
  const read = messages.getByRole('checkbox', { name: 'Read public channel text' });
  const write = messages.getByRole('checkbox', { name: 'Read and send public channel text' });
  const create = dialog.getByRole('button', { name: 'Create token' });
  await expect(read).not.toBeChecked();
  await expect(write).not.toBeChecked();
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: 'Pat Manager' }).click();
  await read.click();
  await expect(dialog.getByRole('checkbox', { checked: true })).toHaveCount(1);
  await expect(create).toBeDisabled();
  const warning = messages.getByRole('alert');
  await expect(warning).toContainText('your own account');
  const alertBox = (await warning.boundingBox())!;
  expect((await create.boundingBox())!.y).toBeGreaterThan(alertBox.y + alertBox.height);
  await dialog.getByRole('combobox').click();
  await page.getByRole('option', { name: 'Ada Admin' }).click();
  await write.click();
  await expect(read).not.toBeChecked();
  await expect(write).toBeChecked();
  await expect(create).toBeEnabled();
  await dialog.getByRole('checkbox', { name: 'ProTech OS basics · read' }).click();
  await expect(write).not.toBeChecked();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
});

test('empty tokens show a result and long bot names keep the action visible', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  let populated = false;
  await page.route('**/api/admin/tokens', route => route.fulfill({ json: {
    availableScopes: ['messages:read'],
    tokens: populated ? [{
      id: 'example', tokenPrefix: 'abc123', name: 'AutomationKitReleaseReview_ExclusiveBotControls_2026_QuarterThreeDecember',
      userName: 'Synthetic bot manager', scopes: ['messages:read'], lastUsedAt: '2026-12-28T19:14:00Z',
    }] : [],
  } }));
  await page.goto('/admin/tokens');
  await expect(page.getByText('No bot tokens yet')).toBeVisible();
  populated = true;
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.reload();
  const actions = page.locator('summary[aria-label^="Actions for AutomationKit"]');
  await expect(actions).toBeInViewport({ ratio: 0.99 });
  await actions.click();
  await expect(page.getByRole('button', { name: /^Revoke AutomationKit/ })).toBeInViewport({ ratio: 0.99 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole('button', { name: 'Revoke', exact: true })).toBeInViewport({ ratio: 0.99 });
});

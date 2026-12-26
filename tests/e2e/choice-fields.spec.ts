import { expect, test } from '@playwright/test';
import { login } from './login';

test('the enrollment checkbox submits once by its original field name and follows form resets', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/service/contracts');
  await page.getByRole('group', { name: 'Contract view' }).getByRole('button', { name: 'Enroll' }).click();
  const check = page.getByRole('checkbox', { name: 'Signed evidence verified' });
  const values = () => check.evaluate((input: HTMLInputElement) => new FormData(input.form!).getAll('accepted'));

  await expect(check).not.toBeChecked();
  await expect(check).toHaveAttribute('data-kit-choice', '');
  expect(await values()).toEqual([]);
  await page.getByText('Signed evidence verified', { exact: true }).click();
  await expect(check).toBeChecked();
  await expect(check).toHaveAttribute('data-state', 'checked');
  expect(await values()).toEqual(['on']);

  await check.evaluate((input: HTMLInputElement) => input.form!.reset());
  await expect(check).not.toBeChecked();
  await expect(check).toHaveAttribute('data-state', 'unchecked');
  expect(await values()).toEqual([]);
  await check.press('Space');
  await expect(check).toBeChecked();
});

test('shared choices keep their labels and keyboard behavior', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  await page.goto('/design');
  const check = page.getByRole('checkbox', { name: 'Text the customer when it ships' });
  await expect(check).toBeChecked();
  await check.press('Space');
  await expect(check).not.toBeChecked();
  await expect(check).toHaveAttribute('data-state', 'unchecked');
  const shop = page.getByRole('radio', { name: 'Shop', exact: true });
  const site = page.getByRole('radio', { name: 'Job site', exact: true });
  await expect(shop).toBeChecked();
  // Radix moves focus on the next frame while the arrow key is held.
  await shop.focus();
  await page.keyboard.down('ArrowRight');
  try {
    await expect(site).toBeFocused();
    await expect(site).toBeChecked();
    await expect(shop).not.toBeChecked();
  } finally {
    await page.keyboard.up('ArrowRight');
  }
});

test('invoice choices support keyboard selection and lock while validation is pending', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  // Stub both requests in the browser. Neither the account nor a payment provider is contacted.
  await page.route('**/api/balances', route => route.fulfill({ json: {
    paymentsLive: false, confirmOverCents: 2_500_000,
    sites: [{
      id: 'snapav', name: 'SnapAV', status: 'ok', payBlocked: ['HOLD'],
      data: {
        balanceDueCents: 5_200_000,
        invoices: ['DUE', 'HOLD'].map(invoiceNumber => ({
          invoiceNumber, dueDate: '2020-01-01', issueDate: '2019-12-01', balanceCents: 2_600_000,
        })),
        paymentMethods: ['1001', '2002'].map(last4 => ({
          rawValue: 'wallet-' + last4, label: 'Test ' + last4, last4, brand: 'Test',
        })),
        creditMemos: [],
      },
    }],
  } }));
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/api/balances/sites/**/pay', async route => {
    await pending;
    await route.fulfill({ json: { status: 'ok', dryRun: true, totalChargedCents: 2_600_000 } });
  });
  await page.goto('/balances/invoices/snapav?dryRun=true');
  await page.getByTestId('open-pay-dialog').click();
  const dialog = page.getByTestId('pay-invoices-dialog');
  const held = dialog.getByTestId('invoice-checkbox-HOLD');
  const due = dialog.getByTestId('invoice-checkbox-DUE');
  const confirm = dialog.getByTestId('confirm-over-limit');
  const first = dialog.getByRole('radio', { name: /1001/ });
  const second = dialog.getByRole('radio', { name: /2002/ });
  const submit = dialog.getByTestId('pay-submit');
  await expect(held).toBeDisabled();
  await expect(held).not.toBeChecked();
  await expect(due).toBeChecked();
  await due.press('Space');
  await expect(confirm).toHaveCount(0);
  await due.press('Space');
  await first.click();
  await expect(first).toBeChecked();
  await dialog.getByTestId('cvv-input').fill('123');
  await expect(submit).toBeDisabled();
  await confirm.press('Space');
  await expect(submit).toBeEnabled();
  await expect(first).toBeChecked();
  await first.focus();
  await page.keyboard.down('ArrowDown');
  try {
    await expect(second).toBeFocused();
    await expect(second).toBeChecked();
    await expect(first).not.toBeChecked();
  } finally {
    await page.keyboard.up('ArrowDown');
  }
  // The second card requires its own code, including in flows that clear it on change.
  await dialog.getByTestId('cvv-input').fill('456');
  await expect(submit).toBeEnabled();
  const request = page.waitForRequest('**/api/balances/sites/snapav/pay');
  try {
    await submit.press('Enter');
    expect((await request).postDataJSON()).toMatchObject({
      invoiceNumbers: ['DUE'], dryRun: true, confirmOverLimit: true, walletRawValue: 'wallet-2002',
    });
    for (const control of [due, held, confirm, first, second, submit]) await expect(control).toBeDisabled();
  } finally {
    resume();
  }
  await expect(dialog.getByTestId('pay-success-text')).toBeVisible();
});

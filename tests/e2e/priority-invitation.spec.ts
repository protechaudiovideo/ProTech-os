import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';

test('review a private Priority invitation from email to signature without enrolling', async ({ page }, info) => {
  test.setTimeout(80000);
  const label = 'Example Tavern ' + info.project.name;
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  let siteId: string;
  try {
    const [client] = (
      await db.query('insert into core.customers(display_name,email) values($1,$2) returning id', [
        'Example Guest',
        info.project.name + '@example.test',
      ])
    ).rows;
    siteId = (
      await db.query(
        "insert into core.service_sites(customer_id,name,address) values($1,$2,'900 Example Street') returning id",
        [client.id, label],
      )
    ).rows[0].id;
  } finally {
    await db.end();
  }
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/api/service')) writes.push(new URL(r.url()).pathname);
  });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const snap = async (label: string) => {
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    if (process.env.INVITATION_PROOF)
      await page.screenshot({
        path: process.env.INVITATION_PROOF + '/' + info.project.name + '-' + label + '.png',
        animations: 'disabled',
      });
  };
  await login(page, 'admin@e2e.test');
  await page.goto('/service/contracts');
  await page.getByText('Enroll', { exact: true }).first().click();
  await button('Priority invitation').click();
  await expect(page.getByText('New invitation', { exact: true })).toBeVisible();
  await snap('compose');
  await expect(page.locator('select[name=cadence]')).toHaveValue('annual');
  await expect(page.locator('select[name=siteId]')).toContainText(label);
  await page.locator('select[name=siteId]').click();
  await page.getByRole('option', { name: new RegExp(label) }).click();
  await expect(page.locator('select[name=siteId]')).toHaveValue(siteId);
  await page.locator('select[name=theme]').click();
  await page.getByRole('option', { name: 'Sports bar' }).click();
  await page.getByText('Replace existing billing for the same coverage').click();
  await page.locator('[name=note]').fill('Private history for reviewing the existing biller.');
  await button('Save draft').click();
  await expect(page.getByText('Billing review', { exact: true })).toBeVisible();
  await page.reload();
  const mail = page.getByRole('region', { name: 'Invitation email' });
  await expect(mail).toContainText(/(?:Hey|Hi) Example,/);
  await expect(mail).toContainText('You can review the benefits and terms');
  await expect(mail).toContainText(/Thanks,\s*Ben\s*$/);
  await expect(mail).not.toContainText(/Longjohn|System Designer|\(267\)/);
  await expect(mail).not.toContainText(/\$|discount|billing|cable box/i);
  await expect(mail).not.toContainText('Private history');
  await snap('email');
  const action = mail.getByRole('link', { name: /Review my support plan/ });
  await expect(action).toHaveAttribute('href', '#membership');
  await expect(action).toHaveCSS('background-color', 'rgb(43, 165, 247)');
  await action.click();
  const review = page.getByRole('dialog', { name: 'Membership preview' });
  await expect(review).toBeVisible();
  await expect(review.locator('#pricing')).toContainText('$1,825.20');
  await expect(review.locator('.benefits article')).toHaveCount(8);
  await expect(review.getByRole('heading', { name: 'Priority Support', exact: true })).toHaveCSS(
    'font-style',
    'normal',
  );
  await snap('page');
  await review.locator('#review').click();
  await expect(page.locator('#continue')).toBeDisabled();
  await button('Read terms').click();
  await button('Priority · p. 3').click();
  await expect(page.locator('.reflow')).toContainText('Priority Membership:');
  await snap('terms');
  await button('Done').click();
  await page.locator('#sample-sig').click();
  for (const consent of await page.locator('label.authorize').all()) await consent.click();
  await snap('sign');
  await page.locator('#continue').click();
  await expect(page.getByText('Secure payment preview', { exact: true })).toBeVisible();
  await button('Return to membership').click();
  await expect(page.locator('#continue')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(review).toHaveCount(0);
  expect(writes).toEqual(['/api/service/contracts/invitations']);
  await expect(button('Create private link')).toHaveCount(0);
});

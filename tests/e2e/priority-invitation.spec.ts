import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';
import { readFileSync } from 'node:fs';

const termsPages: string[][] = JSON.parse(readFileSync('client/src/pages/service/membership/terms-v4.json', 'utf8'));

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
  await expect(review.locator('.compare-link')).toHaveCount(2);
  await button('Need a faster response?').click();
  const chart = review.getByRole('region', { name: 'Compare support plans' });
  await expect(chart).toBeVisible();
  await expect(chart.locator('.compare-highlight')).toContainText('10 min');
  await expect(chart).toContainText('$2,689.20');
  await expect(chart).toContainText('$5,281.20');
  await expect(chart).not.toContainText('Essentials');
  await button('Need an earlier visit?').click();
  await expect(chart.locator('.compare-highlight')).toContainText('Next day');
  await button('Request Signature').click();
  await button('Preview request').click();
  await expect(page.getByText('Preview complete')).toBeVisible();
  await button('Done').click();
  await button('Hide comparison').click();
  await expect(chart).not.toBeVisible();
  await expect(review.locator('#pricing')).toContainText('$1,825.20');
  expect(writes.some((path) => path.endsWith('/upgrade-request'))).toBe(false);
  await review.locator('#review').click();
  await expect(page.locator('#continue')).toBeDisabled();
  await button('Read terms').click();
  const terms = page.getByRole('region', { name: 'Service plan terms document' });
  await expect(terms).toBeVisible();
  // Match every word of the source in PDF reading order, excluding repeated version footers.
  const source = termsPages.map((lines) => lines.filter((line) => line !== 'v 4.0'));
  source[0] = source[0].map((line) => line
    .replace('1300 S Columbus Blvd #1145, Philadelphia, PA 19147', '1800 N American St, Philadelphia, PA 19122')
    .replace('Document last updated: 4.23.26', 'Document last updated: 12.31.26'));
  await expect(terms).toContainText('1800 N American St, Philadelphia, PA 19122');
  await expect(terms).not.toContainText('Columbus Blvd');
  await expect(page.getByLabel('Download full PDF')).toHaveAttribute('href', '/membership/terms-v4-2.pdf');
  source[18] = source[18].map((line) => line.replace('herein. We reserve the right to', 'herein.'));
  const clause = terms.locator('p').filter({ hasText: /^Entire Agreement\./ });
  await expect(clause).toHaveText(/concerning the subject matter herein\.$/);
  await expect(clause.locator('xpath=following-sibling::p[1]')).toHaveText(/^Equitable Relief\./);
  const rates = source[1].findIndex((text) => text.startsWith('Standard Hourly Rate'));
  const nonMembers = source[1].indexOf('Support for Non-Members:');
  const policy = source[1];
  source[1] = [...policy.slice(0, nonMembers), ...policy.slice(rates), ...policy.slice(nonMembers, rates)];
  const rendered = await terms.locator('article > *').allTextContents();
  expect(rendered.join(' ').replace(/\s+/g, ' ')).toBe(source.flat().join(' ').replace(/\s+/g, ' '));
  await expect(terms.locator('article')).toHaveCSS('font-family', /Times New Roman/);
  const end = terms.getByText('PLEASE PRINT THESE TERMS OF SERVICE FOR YOUR RECORDS.');
  await expect(end).toHaveCount(1);
  await button('Priority').click();
  await expect(terms.getByRole('heading', { name: 'Priority Membership:' })).toBeInViewport();
  await snap('terms');
  await button('Billing').click();
  await expect(terms.getByRole('heading', { name: 'Billing Policies.' })).toBeInViewport();
  await terms.evaluate((el) => (el.scrollTop = el.scrollHeight));
  await expect(end).toBeInViewport();
  await expect(terms.getByRole('heading', { name: 'Priority Membership:' })).not.toBeInViewport();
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

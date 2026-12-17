import { expect, test } from '@playwright/test';
import { login } from './login';

test('Amazon Business requires explicit authorization and a separate read-only report check', async ({ page }) => {
  await login(page,'admin@e2e.test');
  const connection = {
    id:'amazon-business', name:'Amazon Business reports', app:'Package Track', status:'missing',
    detail:'Set up Amazon Business Analytics.', href:null, issue:null, lastSuccess:null, canAuthorize:false,
  };
  await page.route('**/api/admin/health',route=>route.fulfill({json:{
    environment:'Local', checkedAt:new Date().toISOString(), outbound:false,
    connections:[connection], jobs:[], delivery:[], foundation:[],
  }}));
  await page.route('**/api/admin/health/amazon/start',route=>{
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({});
    return route.fulfill({json:{url:'https://www.amazon.com.invalid/b2b/abws/oauth'}});
  });
  let verified = false;
  await page.route('**/api/admin/health/parcel-check/amazon-business',route=>{
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON()).toEqual({});
    return route.fulfill({json:{ok:verified,detail:verified?'Both reports verified.':'Report access denied.'}});
  });
  const row = page.locator('details').filter({hasText:connection.name});
  const connect = row.getByRole('button',{name:'Connect Amazon Business'});
  const verify = row.getByRole('button',{name:'Verify reports'});
  await page.goto('/admin/health?amazon=denied');
  await expect(page).toHaveURL(/\/admin\/health$/);
  await expect(page.getByText(/authorization was declined/)).toBeVisible();
  await row.locator('summary').click();
  await expect(row).toContainText(connection.detail);
  await expect(row).toContainText('Email tracking and GrokBot continue independently');
  await expect(row.getByRole('button',{name:'Check setup'})).toHaveCount(0);
  await expect(connect).toHaveCount(0);
  await expect(verify).toHaveCount(0);

  connection.canAuthorize = true;
  await page.reload();
  await expect(page.getByText(/authorization was declined/)).toHaveCount(0);
  await row.locator('summary').click();
  await connect.click();
  await expect(row.getByRole('alert')).toContainText('Could not open Amazon Business');
  await expect(page).toHaveURL(/\/admin\/health$/);

  Object.assign(connection,{status:'connected',canAuthorize:true,detail:'Shipment reports connected.'});
  await page.goto('/admin/health?amazon=connected');
  await expect(page.getByText(/authorization saved/)).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/health$/);
  await row.locator('summary').click();
  await verify.click();
  await expect(row.getByRole('alert')).toHaveText('Report access denied.');
  await expect(page.getByText(/authorization saved/)).toHaveCount(0);
  verified = true;
  await verify.click();
  await expect(row.getByRole('status')).toHaveText('Both reports verified.');
  await expect(row.getByRole('alert')).toHaveCount(0);
});

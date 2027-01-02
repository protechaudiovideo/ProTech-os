import { expect, test } from '@playwright/test';
import pg from 'pg';
import { E2E_DB } from '../../playwright.config';
import { login } from './login';
import type { EquipmentProgress } from '../../shared/equipment-progress';
import { easternDate } from '../../shared/today';

test('a manager can review the equipment, change a deadline, and return it to automatic timing', async ({ page, isMobile }) => {
  const db = new pg.Client({ connectionString: E2E_DB });
  await db.connect();
  const name = 'Aspen Court · Whole home audio and lighting ' + (isMobile ? 'East' : 'West');
  const result = await db.query(`insert into projects.projects(name,project_date) values($1,$2::date+25) returning id`, [name, easternDate()]);
  const id = result.rows[0].id;
  try {
    await db.query("insert into projects.items(project_id,item_name,qty_required,qty_ordered) values($1,'Ceiling speakers',4,2)",[id]);
    await login(page, 'pm@e2e.test');
    const card = page.getByTestId('card-today-upcoming-projects');
    const open = page.getByTestId('equipment-' + id);
    const show = async () => {
      await expect(card).toBeVisible();
      if (!await open.count()) await card.getByRole('button',{ name:/All \d+/ }).click();
      await expect(open).toBeVisible();
    };
    await show();
    await expect(open).toContainText('Orders by');
    await expect(open.getByRole('img')).toHaveCount(4);
    const dialog = page.getByRole('dialog');
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toContainText('Ceiling speakers');
    await page.keyboard.press('Escape');
    await expect(open).toBeFocused();
    await open.click();
    await dialog.getByText('Edit deadlines').click();
    const order = dialog.getByLabel('Ordered', { exact:true });
    const submit = dialog.getByRole('button',{ name:'Save deadlines' });
    await expect(submit).toBeDisabled();
    const automatic = await order.inputValue();
    expect(automatic > easternDate()).toBeTruthy();
    await order.fill(easternDate());
    await page.route('**/api/today/equipment-deadlines', route => route.fulfill({
      status:400, json:{ error:'Check these dates.' },
    }), { times:1 });
    await submit.click();
    await expect(dialog.getByRole('alert')).toContainText('Check these dates.');
    await expect(order).toHaveValue(easternDate());
    await submit.click();
    await expect(dialog).toBeHidden();
    await expect(open).toContainText('Orders due today');
    await page.reload();
    await show();
    await expect(open).toContainText('Orders due today');
    await open.click();
    await dialog.getByText('Edit deadlines').click();
    await expect(order).toHaveValue(easternDate());
    await dialog.getByRole('button', { name:'Reset Ordered to automatic' }).click();
    await expect(order).toHaveValue(automatic);
    await submit.click();
    await expect(open).toContainText('Orders by');
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    await open.click();
    await dialog.getByText('Materials list').click();
    await expect(page).toHaveURL(/\/jobs\/projects\//);
  } finally {
    await db.query('delete from projects.projects where id=$1',[id]);
    await db.end();
  }
});

test('staging stays alongside its own materials list when a long name wraps', async ({ page }) => {
  await login(page, 'pm@e2e.test');
  const lists = [
    { id: 'audio', name: 'Conference room speakers and distributed audio processors' },
    { id: 'lobby', name: 'Lobby' },
  ];
  const day = easternDate();
  const equipment: EquipmentProgress = {
    lists, canStage: true, canEdit: false, date: day, steps: [], status: 'unknown', revision: 1, note: null,
    overrides: { accounted: null, ordered: null, processed: null, staged: null },
  };
  const item = { id: 'test', title: 'Lakeshore upgrade', equipment };
  const cards = [{ id: 'upcoming-projects', title: 'Upcoming projects', items: [item] }];
  await page.route('**/api/today', route => route.fulfill({ json: { date: day, cards } }));
  await page.goto('/');
  await page.getByTestId('equipment-test').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.evaluate(async el => {
    await document.fonts.ready;
    await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
  });
  for (const { id, name } of lists) {
    const link = dialog.getByRole('link', { name, exact: true });
    const stage = dialog.getByRole('link', { name: 'Staging for ' + name });
    await expect(link).toHaveAttribute('href', '/jobs/projects/' + id);
    await expect(stage).toHaveAttribute('href', '/inventory/staging?projectId=' + id);
    const a = (await link.boundingBox())!;
    const b = (await stage.boundingBox())!;
    expect(a.x + a.width).toBeLessThan(b.x);
    expect(Math.abs(a.y + a.height / 2 - b.y - b.height / 2)).toBeLessThanOrEqual(1);
  }
  expect(await dialog.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
});

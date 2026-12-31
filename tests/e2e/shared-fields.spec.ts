import { expect, test, type Locator } from '@playwright/test';
import { login } from './login';

async function checkReplyGeometry(input: Locator, action: Locator) {
  const field = await input.boundingBox();
  const button = await action.boundingBox();
  const inset = await input.evaluate(el => parseFloat(getComputedStyle(el).paddingRight));
  expect(field!.height).toBe(36);
  expect(button!.x).toBeGreaterThanOrEqual(field!.x + field!.width - inset);
  expect(button!.x + button!.width).toBeLessThanOrEqual(field!.x + field!.width);
  expect(Math.abs((button!.y + button!.height / 2) - (field!.y + field!.height / 2))).toBeLessThan(1);
}

test('long Inbox decision keeps the evidence link separate and an editable reply on one line', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 320, height: 720 } : { width: 1440, height: 900 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const item = {
    id: 'estimate-review', group: 'Taylor Residence', status: 'open', type: 'action_item', typeLabel: 'Action item',
    title: 'Review incomplete estimate', body: 'Confirm the proposed scope and equipment before adding labor. '.repeat(7),
    evidenceUrl: '/proposals', createdBy: 'Consultations', createdAt: new Date().toISOString(),
    options: ['Done', 'Not needed'], needsPerson: false,
  };
  const answers: unknown[] = [];
  let done = false;
  await page.route('**/api/inbox', route => route.fulfill({ json: done
    ? { items: [], groups: [], open: 0 }
    : { items: [item], groups: [{ group: item.group, items: [item] }], open: 1 },
  }));
  await page.route('**/api/inbox/estimate-review/answer', route => {
    answers.push(route.request().postDataJSON());
    if (answers.length === 1) return route.fulfill({ status: 409, json: { message: 'Please try again' } });
    done = true;
    return route.fulfill({ json: { already: false, item: { ...item, status: 'answered' } } });
  });

  await page.goto('/inbox');
  const card = page.getByTestId('inbox-item-estimate-review');
  const more = card.getByRole('button', { name: 'More', exact: true });
  const why = card.getByRole('link', { name: 'Why?' });
  const input = card.getByRole('textbox', { name: 'Your answer' });
  const send = card.getByRole('button', { name: 'Send answer' });
  await expect(input).toBeVisible();
  await expect(why).toHaveAttribute('href', '/proposals');
  for (const action of [more, why]) {
    await expect(action).toHaveAttribute('data-clear-control', 'link');
    await expect(action).toHaveCSS('font-size', '14px');
  }
  await expect(card.locator('a button, button a')).toHaveCount(0);
  const first = (await more.boundingBox())!;
  const second = (await why.boundingBox())!;
  expect(second.x - (first.x + first.width)).toBeGreaterThanOrEqual(12);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await checkReplyGeometry(input, send);
  await input.fill('   ');
  await expect(send).toBeDisabled();
  await input.press('Enter');
  const message = 'Add labor before we review it.';
  await input.fill(message);
  await expect(send).toBeEnabled();
  await expect(send).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(input).toHaveCSS('font-size', isMobile ? '16px' : '14px');
  await expect(input).toHaveCSS('box-shadow', 'none');
  await checkReplyGeometry(input, send);
  await more.click();
  await expect(card.getByRole('button', { name: 'Less' })).toHaveAttribute('aria-expanded', 'true');
  await expect(input).toHaveValue(message);
  expect(answers).toEqual([]);
  await input.press('Enter');
  await expect(page.getByText('Not saved', { exact: true })).toBeVisible();
  await expect(input).toHaveValue(message);
  await send.click();
  await expect(card).toHaveCount(0);
  expect(answers).toEqual([{ answer: message }, { answer: message }]);
});

test('the live library renders the same entry, reply and selection control surfaces', async ({ page, isMobile }) => {
  await page.setViewportSize(isMobile ? { width: 393, height: 852 } : { width: 1440, height: 900 });
  await login(page, 'tech@e2e.test');
  await page.goto('/design#ds-kit');
  const kit = page.getByTestId('design-section-kit');
  const entry = kit.getByRole('textbox', { name: 'Package name' });
  const choice = kit.getByRole('combobox', { name: 'Where', exact: true });
  const native = kit.getByRole('combobox', { name: 'Leave type' });
  const notes = kit.getByRole('textbox', { name: 'Notes', exact: true });
  const reply = kit.getByTestId('design-reply');
  const send = kit.getByRole('button', { name: 'Preview answer' });
  for (const theme of ['dark', 'light']) {
    await page.getByTestId('design-preview-' + theme).click();
    await expect(entry).toBeVisible();
    await expect(choice).toHaveCSS('border-radius', '999px');
    // Sample the resting surface after the theme transition, not the previous theme's first frame.
    await expect(page.getByTestId('design-preview-pane')).toHaveAttribute('data-theme', theme);
    const fill = await choice.evaluate(async el => {
      await Promise.allSettled(el.getAnimations().map(animation => animation.finished));
      return getComputedStyle(el).backgroundColor;
    });
    expect(fill).not.toBe('rgba(0, 0, 0, 0)');
    for (const field of [entry, native, reply, choice]) {
      await expect(field).toHaveCSS('background-color', fill);
      await expect(field).toHaveCSS('height', '36px');
      await expect(field).toHaveCSS('border-radius', '999px');
      await expect(field).toHaveCSS('font-size', '14px');
      await expect(field).toHaveCSS('backdrop-filter', 'none');
    }
    await expect(notes).toHaveCSS('background-color', fill);
    await expect(notes).toHaveCSS('border-radius', '16px');
    await expect(notes).toHaveCSS('height', '72px');
    await native.evaluate(el => el.setAttribute('aria-invalid', 'true'));
    await expect(native).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await native.evaluate(el => el.removeAttribute('aria-invalid'));
  }
  await checkReplyGeometry(reply, send);
  await reply.fill('Leave at the shop');
  await reply.press('Enter');
  await expect(kit.getByText('Preview · Leave at the shop')).toBeVisible();
  await expect(send).toBeDisabled();
  await expect(entry).toHaveValue('');
  await expect(native).toHaveValue('pto');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

test('the library picker delegates its search to the kit and short notes discard on Escape', async ({ page }) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/design#ds-kit');
  const filter = page.getByTestId('design-room-filter');
  await filter.click();
  const search = page.getByRole('combobox', { name: 'Room', exact: true });
  await expect(search).toHaveAttribute('data-field-variant', 'embedded');
  const surface = page.locator('[cmdk-input-wrapper]');
  await expect(surface).toHaveCSS('height', '36px');
  await expect(surface).toHaveCSS('border-radius', '999px');
  await search.fill('office');
  await expect(page.getByRole('option', { name: 'Office' })).toBeVisible();
  await search.press('Enter');
  await expect(filter).toHaveText('Office');
  await expect(search).toHaveCount(0);
  const open = page.getByTestId('design-kit-dialog');
  await open.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Add a note' });
  const note = dialog.getByRole('textbox', { name: 'Note' });
  await expect(note).toHaveCSS('border-radius', '999px');
  await note.fill('Draft only');
  await note.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await expect(note).toHaveValue('');
  await expect(dialog.getByRole('button', { name: 'Add note' })).toBeDisabled();
});

test('embedded multiline drafts keep the surrounding surface and standard notes keep their height',async({page})=>{
  await login(page,'pm@e2e.test');
  await page.goto('/design#ds-kit');
  const draft=page.getByRole('textbox',{name:'Embedded notes',exact:true});
  const notes=page.getByRole('textbox',{name:'Notes',exact:true}).first();
  await expect(draft).toBeVisible();
  await expect(draft).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  const compact=(await draft.boundingBox())!.height;
  expect(compact).toBeLessThan((await notes.boundingBox())!.height);
  await draft.fill('Left channel buzzes.\nRecheck the amp.');
  await expect.poll(async()=>(await draft.boundingBox())!.height).toBeGreaterThan(compact);
});

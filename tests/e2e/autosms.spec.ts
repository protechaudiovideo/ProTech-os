// Auto SMS in the browser (docs/features/auto-sms.md): dashboard, add / preview / send / skip / delete events,
// templates, settings tabs, rules, opt-outs, message logs, conversations and role access, on desktop and phone.
// Nothing reaches ClickSend or Google: the e2e server has no ClickSend keys, OUTBOUND_ENABLED is off and Google
// Calendar is not connected. The browser runs in Los Angeles time to show the pages stay on Eastern (SMS-060).
import { expect, test, type Page } from '@playwright/test';
import { login } from './login';
import { openSection } from './nav';

test.use({ timezoneId: 'America/Los_Angeles' });

async function chooseSettingsSection(page: Page, value: string) {
  const menu = page.getByTestId('section-picker-autosms');
  const tab = page.getByTestId('tab-' + value);
  await expect(menu.filter({visible:true}).or(tab.filter({visible:true})).first()).toBeVisible();
  if (await menu.isVisible()) {
    await menu.click();
    await page.getByTestId('section-option-' + value).click();
  } else {
    await tab.click();
  }
}

const toast = (page: Page, text: string) => expect(page.getByText(text, { exact: true }).first()).toBeVisible();

async function addEvent(page: Page, title: string, description: string, start: string) {
  await page.getByTestId('button-add-event').click();
  await page.getByTestId('input-event-title').fill(title);
  await page.getByTestId('input-event-description').fill(description);
  await page.getByTestId('input-event-start').fill(start);
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/api/autosms/events'));
  await page.getByTestId('button-create-event').click();
  await toast(page, 'Event created and parsed');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const event = await (await created).json();
  return event.id as string;
}

const row = (page: Page, title: string) => page.locator('[data-testid^="event-row-"]').filter({ hasText: title });

async function pick(page: Page, trigger: string, option: string) {
  await page.getByTestId(trigger).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test('add an event, preview its text, send it in Dry Run, and find it in the logs and conversations', async ({ page }, info) => {
  // Retries share the database. Keep the phone search and conversation unique to this attempt.
  const attempt = info.repeatEachIndex * (info.project.retries + 1) + info.retry;
  const phone = `215-555-${String((info.project.name === 'phone' ? 201 : 101) + attempt).padStart(4, '0')}`;
  const name = info.project.name === 'phone' ? 'Pam Roe' : 'Jane Doe';
  const name2 = info.project.name === 'phone' ? 'Ron Ray' : 'Tim Toe';
  await login(page, 'pm@e2e.test');
  await page.getByTestId('card-module-autosms').click();
  await expect(page).toHaveURL(/\/auto-sms$/);
  await expect(page.getByTestId('text-dashboard-title')).toHaveText('Dashboard');
  // SMS-058: the send state; texting is off in ProTech OS.
  await expect(page.getByTestId('send-state')).toContainText('Dry Run');
  await expect(page.getByTestId('send-state')).toContainText('Paused');
  await expect(page.getByTestId('text-outbound-off')).toBeVisible();

  // SMS-025: a manual event is parsed like a calendar event (browser in LA: 2:30 PM there is 5:30 PM Eastern).
  const consultation = await addEvent(page, `Consultation - ${name}`, `Consultation\nPhone: ${phone}\nNotes: Side door`, '2030-01-15T14:30');
  const r = row(page, name).and(page.getByTestId(`event-row-${consultation}`));
  await expect(r).toHaveCount(1);
  await expect(r).toContainText('Consultation'); // display title without " - Name"
  await expect(r).toContainText(`(${phone.slice(0, 3)}) ${phone.slice(4)}`);
  await expect(r).toContainText('Jan 15, 5:30 PM');
  await expect(r.getByTestId('badge-status-ready')).toBeVisible();

  // A second event without a phone shows the warning badge.
  const meeting = await addEvent(page, `Meeting - ${name2}`, 'meeting about the rack', '2030-01-16T09:00');
  const r2 = row(page, name2).and(page.getByTestId(`event-row-${meeting}`));
  await expect(r2.getByTestId('badge-status-missing_phone')).toBeVisible();
  await expect(r2).toContainText('No phone');

  // SMS-021: preview.
  await r.locator('[data-testid^="button-menu-"]').click();
  await page.getByTestId(`menu-preview-${consultation}`).click();
  await expect(page.getByTestId('text-preview-body')).toHaveText(
    `Hi ${name.split(' ')[0]}, this is Ben from ProTech Audio & Video. Just confirming your consultation on Tue, Jan 15 at 5:30 PM. Please reply YES to confirm or NO if you need to reschedule. Thanks!`,
  );
  await expect(page.getByTestId('preview-message-content')).toContainText('Consultation Confirmation');
  await page.keyboard.press('Escape');

  // SMS-022: Send Now in Dry Run.
  await r.locator('[data-testid^="button-menu-"]').click();
  await page.getByTestId(`menu-send-${consultation}`).click();
  await toast(page, 'SMS logged (dry run)');
  await expect(r.getByTestId('badge-status-dry_run')).toHaveText('Dry run');

  // SMS-023 / SMS-024: skip and delete the second one.
  await r2.locator('[data-testid^="button-menu-"]').click();
  await page.getByTestId(`menu-skip-${meeting}`).click();
  await toast(page, 'Event skipped');
  await expect(r2.getByTestId('badge-status-skipped')).toBeVisible();
  // The list refreshes once more after "Event skipped", which can close a menu opened in that moment: retry.
  await expect(async () => {
    if (await r2.count()) {
      const remove = page.getByTestId(`menu-delete-${meeting}`);
      if (!(await remove.isVisible())) await r2.locator('[data-testid^="button-menu-"]').click();
      await remove.click({ timeout: 2000 });
    }
    await expect(r2).toHaveCount(0, { timeout: 3000 });
  }).toPass({ timeout: 20000 });

  // SMS-019: search by formatted phone. A dry run has no submission receipt.
  await page.getByTestId('input-search-events').fill(`${phone.slice(4)}`);
  await expect(page.locator('[data-testid^="event-row-"]')).toHaveCount(1);
  await page.getByTestId('input-search-events').fill('nobody at all');
  await expect(page.getByText('No events found')).toBeVisible();
  await page.getByTestId('input-search-events').fill('');
  await page.getByTestId('stat-submitted').click();
  await expect(r).toHaveCount(0);
  await page.getByTestId('stat-submitted').click();
  await expect(r).toBeVisible();

  // SMS-020: event detail with the message history.
  await r.getByTestId(/text-event-title-/).click();
  await expect(page.getByRole('dialog')).toContainText('Message History');
  await expect(page.getByRole('dialog')).toContainText('Dry run');
  await expect(page.getByRole('dialog')).toContainText('Side door');
  await page.keyboard.press('Escape');

  // SMS-050: Message Logs with search and status filter.
  await openSection(page, 'link-messages');
  await expect(page.getByTestId('text-messages-title')).toHaveText('Message Logs');
  await page.getByTestId('input-search-messages').fill(phone.slice(4));
  await expect(page.getByText(`Hi ${name.split(' ')[0]}, this is Ben`)).toBeVisible();
  await pick(page, 'select-status-filter', 'Failed');
  await expect(page.getByText('No messages found')).toBeVisible();
  await pick(page, 'select-status-filter', 'Dry Run');
  await expect(page.getByText(`Hi ${name.split(' ')[0]}, this is Ben`)).toBeVisible();

  // SMS-051: Conversations.
  await openSection(page, 'link-conversations');
  const normalized = `+1${phone.replace(/-/g, '')}`;
  await page.getByTestId(`thread-${normalized}`).click();
  await expect(page.getByText('1 message', { exact:true })).toBeVisible();
});

test('admin: templates, settings tabs, rules, opt-outs; Auto mode holds texts while ProTech OS texting is off', async ({ page }, info) => {
  const suffix = info.project.name === 'phone' ? 'P' : 'D';
  await login(page, 'admin@e2e.test');
  await page.goto('/auto-sms/templates');
  await expect(page.getByText('Service Call', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('service_call', { exact: true })).toHaveCount(0);

  // SMS-038: template editor with tags, counts and sample preview.
  await page.getByTestId('button-new-template').click();
  await page.getByTestId('input-template-name').fill(`Meeting Note ${suffix}`);
  await pick(page, 'select-event-type', 'Meeting');
  await page.getByTestId('input-template-body').fill('Hello ');
  await page.getByTestId('button-tag-{first_name}').click();
  await expect(page.getByRole('dialog')).toContainText('18 chars / 1 SMS');
  await page.getByTestId('button-preview').click();
  await expect(page.getByTestId('text-preview')).toHaveText('Hello John');
  await page.getByTestId('button-save-template').click();
  await toast(page, 'Template created');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(`Meeting Note ${suffix}`, { exact: true })).toBeVisible();
  await page.getByText(`Meeting Note ${suffix}`, { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded")][1]').locator('[data-testid^="button-edit-template-"]').click();
  await page.getByTestId('input-template-name').fill(`Meeting Note ${suffix} 2`);
  await page.getByTestId('button-save-template').click();
  await toast(page, 'Template updated');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByText(`Meeting Note ${suffix} 2`, { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded")][1]').getByTestId('template-actions').click();
  await page.getByText(`Meeting Note ${suffix} 2`, { exact: true }).locator('xpath=ancestor::div[contains(@class,"rounded")][1]').locator('[data-testid^="button-delete-template-"]').click();
  await toast(page, 'Template deleted');
  await expect(page.getByText(`Meeting Note ${suffix} 2`, { exact: true })).toHaveCount(0);
  await expect(page.getByText('Reply Templates')).toBeVisible();

  // Settings: the tabs.
  await openSection(page, 'link-settings');
  await expect(page.getByTestId('text-settings-title')).toHaveText('Settings');
  await expect(page.getByTestId('text-notifications')).toContainText('ProTech OS notification');
  await chooseSettingsSection(page, 'clicksend');
  await page.getByTestId('provider-details').click();
  await expect(page.getByTestId('input-clicksend-apikey')).toHaveValue('Not set');
  await expect(page.getByTestId('text-outbound-state')).toContainText('Texting is off in ProTech OS');
  await chooseSettingsSection(page, 'scheduling');
  await expect(page.getByText('Reminders delayed by more than an hour are marked Missed.')).toBeVisible();
  await chooseSettingsSection(page, 'calendar');
  await expect(page.getByTestId('text-calendar-status')).toHaveText('Not Connected');
  await expect(page.getByTestId('text-calendar-message')).toHaveText('Google Calendar is not connected. An admin connects it in Admin → Integrations.');
  await expect(page.getByTestId('link-calendar-admin')).toHaveAttribute('href', '/admin/integrations?section=google_calendar');
  await expect(page.getByTestId('button-sync-calendar')).toHaveCount(0);

  // SMS-056: rules.
  await chooseSettingsSection(page, 'rules');
  await page.getByTestId('button-new-rule').click();
  await pick(page, 'select-rule-event-type', 'Project');
  await page.getByTestId('input-offset-hours').fill('3');
  await page.getByTestId('input-offset-minutes').fill('15');
  await page.getByTestId('button-save-rule').click();
  await toast(page, 'Rule created');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText('3h 15m before event').first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Delete scheduling rule for .*, 3h 15m before event/ }).first()).toBeVisible();

  // SMS-049: opt-outs (stored normalized, A-SMS-05).
  await chooseSettingsSection(page, 'optouts');
  await page.getByTestId('input-new-optout').fill(suffix === 'P' ? '215 555 0298' : '215.555.0198');
  await page.getByTestId('button-add-optout').click();
  const shown = suffix === 'P' ? '(215) 555-0298' : '(215) 555-0198';
  await expect(page.getByText(shown)).toBeVisible();
  await page.getByRole('button', { name: `Remove opt-out for ${shown}` }).click();
  await expect(page.getByText(shown)).toHaveCount(0);

  // SMS-035 / SMS-055 / SMS-058: Auto Send, switch on, save; the indicator follows.
  await chooseSettingsSection(page, 'general');
  await page.getByTestId('switch-global-send').click();
  await pick(page, 'select-send-mode', 'Auto Send (sends automatically)');
  await page.getByTestId('button-save-settings').click();
  await toast(page, 'Settings saved');
  await expect(page.getByTestId('send-state')).toContainText('Auto Send');
  await expect(page.getByTestId('send-state')).toContainText('Held');
  await expect(page.getByTestId('text-outbound-off')).toBeVisible();

  // Send Now while ProTech OS texting is off: held, and the event waits as Scheduled.
  await openSection(page, 'link-dashboard');
  const name = suffix === 'P' ? 'Hal Poe' : 'Hal Doe';
  await addEvent(page, `Project - ${name}`, 'project 215-555-0177', '2030-02-01T10:00');
  const r = row(page, name);
  await r.locator('[data-testid^="button-menu-"]').click();
  await page.locator('[data-testid^="menu-send-"]').click();
  await toast(page, 'SMS held');
  await expect(r.getByTestId('badge-status-held')).toHaveText('Held');
  await openSection(page, 'link-messages');
  await pick(page, 'select-status-filter', 'Held');
  await expect(page.getByText('Hi Hal, this is Ben').first()).toBeVisible();

  // Put Dry Run back for the next run.
  await openSection(page, 'link-settings');
  await page.getByTestId('switch-global-send').click();
  await pick(page, 'select-send-mode', 'Dry Run (log only, no SMS sent)');
  await page.getByTestId('button-save-settings').click();
  await toast(page, 'Settings saved');
  await expect(page.getByTestId('send-state')).toContainText('Dry Run');
});

test('role access: virtual assistants work events but not settings; technicians have no Auto SMS', async ({ page, browser }) => {
  await login(page, 'va@e2e.test');
  await page.getByTestId('card-module-autosms').click();
  await expect(page.getByTestId('button-add-event')).toBeVisible();
  await openSection(page, 'link-templates');
  await expect(page.getByTestId('button-new-template')).toBeVisible();
  await openSection(page, 'link-settings');
  await expect(page.getByTestId('button-save-settings')).toBeDisabled();
  await expect(page.getByTestId('input-company-name')).toBeDisabled();
  await chooseSettingsSection(page, 'rules');
  await expect(page.getByTestId('button-new-rule')).toHaveCount(0);
  await chooseSettingsSection(page, 'optouts');
  await expect(page.getByTestId('input-new-optout')).toBeEnabled();
  expect((await page.request.patch('/api/autosms/settings', { data: { companyName: 'x' } })).status()).toBe(403);

  const tech = await browser.newPage();
  await login(tech, 'tech@e2e.test');
  await expect(tech.getByTestId('card-module-autosms')).toHaveCount(0);
  await tech.goto('/auto-sms');
  await expect(tech.getByTestId('text-not-found')).toBeVisible();
  expect((await tech.request.get('/api/autosms/events')).status()).toBe(403);
  await tech.close();
});

test('receipt status controls resubmission and the Submitted filter, including legacy simulations', async ({page}) => {
  await login(page, 'pm@e2e.test');
  const cases = [
    ['legacy', 'sent', 'dry_run', false],
    ['simulated', 'scheduled', 'dry_run', false],
    ['approval', 'scheduled', 'queued', true],
    ['held', 'scheduled', 'held', true],
    ['accepted', 'sent', 'sent', false],
    ['delivered', 'sent', 'delivered', false],
    ['uncertain', 'scheduled', 'unknown', false],
  ] as const;
  const events = cases.map(([id, status, deliveryStatus]) => ({
    id, status, deliveryStatus, rawTitle: 'Consultation - ' + id, fullName: id,
    eventType: 'consultation', eventStart: '2030-01-15T22:30:00Z', phoneNormalized: '+12155550144',
  }));
  await page.route('**/api/autosms/events?*', route => route.fulfill({json:events}));
  await page.route('**/api/autosms/stats', route => route.fulfill({json:{upcoming:events.length,sent:2,confirmed:0,notSent:0}}));
  await page.goto('/auto-sms');
  const rows = page.locator('[data-testid^="event-row-"]');
  await expect(rows).toHaveCount(events.length);
  for (const [id, , deliveryStatus, maySend] of cases) {
    await expect(page.getByTestId('event-row-' + id).getByTestId('badge-status-' + deliveryStatus)).toBeVisible();
    await page.getByTestId('button-menu-' + id).click();
    const view = page.getByTestId('menu-view-' + id);
    await expect(view).toBeVisible();
    const send = page.getByTestId('menu-send-' + id);
    if (maySend) await expect(send).toBeEnabled();
    else await expect(send).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(view).toHaveCount(0);
  }
  await page.getByTestId('stat-submitted').click();
  await expect(rows).toHaveCount(2);
  for (const id of ['accepted', 'delivered']) await expect(page.getByTestId('event-row-' + id)).toBeVisible();
});

test('only a verified customer reply appears in Confirmed, including when the text was delivered', async ({page}) => {
  await login(page, 'pm@e2e.test');
  const reminder = {rawTitle:'Service call', eventType:'service_call', eventStart:'2030-01-15T22:30:00Z',
    status:'confirmed', deliveryStatus:'delivered', phoneNormalized:'+12155550144'};
  const events = [
    {...reminder,id:'old-flag',fullName:'Flag only'},
    {...reminder,id:'no-match',fullName:'Wrong reply',status:'reschedule_requested',replyVerified:false},
    {...reminder,id:'yes',fullName:'Matched yes',replyVerified:true},
    {...reminder,id:'no',fullName:'Matched no',status:'reschedule_requested',replyVerified:true},
  ];
  await page.route('**/api/autosms/events?*', route => route.fulfill({json:events}));
  await page.route('**/api/autosms/messages/event/old-flag', route => route.fulfill({json:[]}));
  await page.route('**/api/autosms/stats', route => route.fulfill({json:{upcoming:4,sent:4,confirmed:1,notSent:0}}));
  await page.goto('/auto-sms');
  for (const id of ['old-flag','no-match'])
    await expect(page.getByTestId('event-row-'+id).getByTestId('badge-status-check_reply')).toBeVisible();
  await expect(page.getByTestId('event-row-no').getByTestId('badge-status-reschedule_requested')).toBeVisible();
  await page.getByTestId('text-event-title-old-flag').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('No verified reply for this visit time');
  await expect(dialog).not.toContainText('A reply is on file');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await page.getByTestId('stat-confirmed').click();
  await expect(page.locator('[data-testid^="event-row-"]')).toHaveCount(1);
  await expect(page.getByTestId('event-row-yes').getByTestId('badge-status-confirmed')).toBeVisible();
});

for (const uncertain of [true,false]) {
  test(`Send Now shows ${uncertain ? 'unknown delivery' : 'a rejection'} without a success notice`, async ({page,isMobile}) => {
    await login(page,'pm@e2e.test');
    await page.setViewportSize(isMobile ? {width:393,height:852} : {width:1440,height:960});
    await page.emulateMedia({reducedMotion:'reduce',colorScheme:'light'});
    let submissions = 0;
    const deliveryStatus = uncertain ? 'unknown' : 'failed';
    await page.route('**/api/autosms/events?*', route => route.fulfill({json:[{
      id:'local-event', rawTitle:'Consultation - Taylor Example', fullName:'Taylor Example', eventType:'consultation',
      eventStart:'2030-01-15T22:30:00Z',phoneNormalized:'+12155550144', status:submissions?'error':'ready',
      deliveryStatus:submissions?deliveryStatus:null,
    }]}));
    await page.route('**/api/autosms/stats', route => route.fulfill({json:{upcoming:1,sent:0,confirmed:0,notSent:0}}));
    await page.route('**/api/autosms/events/local-event/send-now', route => {
      submissions++;
      expect(route.request().postDataJSON()).toMatchObject({expectedStart:'2030-01-15T22:30:00Z'});
      return route.fulfill({json:{success:false,uncertain,error:'Private provider reference 123 at +12155550199'}});
    });
    await page.goto('/auto-sms');
    await page.getByTestId('button-menu-local-event').click();
    await page.getByTestId('menu-send-local-event').click();
    await toast(page,uncertain?'Check SMS delivery':'SMS not sent');
    await expect(page.getByTestId('badge-status-'+deliveryStatus)).toBeVisible();
    await expect(page.getByText('SMS sent successfully!')).toHaveCount(0);
    await expect(page.getByText(/Private provider|2155550199/)).toHaveCount(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.getByTestId('button-menu-local-event').click();
    await expect(page.getByTestId('menu-send-local-event')).toHaveCount(0);
    await page.keyboard.press('Escape');
    if (uncertain) {
      const phone = '+12155550144';
      await page.route('**/api/autosms/messages**', route => route.fulfill({json:[{
        id:'local-message',eventId:'local-event',phone,direction:'outbound',status:'failed',sentAt:null,
        body:'Your upcoming visit',createdAt:'2030-01-14T22:30:00Z',
        errorDetails:'No message reference. Verify delivery with the provider before trying again.',
      }]}));
      await page.getByTestId('text-event-title-local-event').click();
      await expect(page.getByRole('dialog')).toContainText('Check delivery');
      await expect(page.getByRole('dialog').getByText('Sent',{exact:true})).toHaveCount(0);
      await page.goto('/auto-sms/messages');
      await pick(page,'select-status-filter','Check delivery');
      await expect(page.getByText('Your upcoming visit')).toBeVisible();
      await page.goto('/auto-sms/conversations');
      await page.getByTestId('thread-'+phone).click();
      await expect(page.getByText('Check delivery',{exact:true})).toBeVisible();
    }
    expect(submissions).toBe(1);
  });
}

test('empty message history hides its tools and an unmatched filter can restore the list', async ({ page }) => {
  await login(page, 'admin@e2e.test');
  const entry = {
    id: 'sample-message', phone: '+12155550144', direction: 'inbound', status: 'delivered',
    body: 'Confirmed for the morning', createdAt: '2030-01-12T14:00:00Z',
  };
  let populated = false;
  await page.route('**/api/autosms/messages', route => route.fulfill({ json: populated ? [entry] : [] }));
  await page.goto('/auto-sms/messages');
  const search = page.getByTestId('input-search-messages');
  const status = page.getByTestId('select-status-filter');
  const direction = page.getByTestId('select-direction-filter');
  await expect(page.getByRole('heading', { name: 'No messages found' })).toBeVisible();
  for (const control of [search, status, direction]) await expect(control).toHaveCount(0);

  populated = true;
  await page.reload();
  await expect(page.getByText(entry.body)).toBeVisible();
  await search.fill('Unmatched');
  await pick(page, 'select-direction-filter', 'Outbound');
  await pick(page, 'select-status-filter', 'Failed');
  await page.getByRole('button', { name: 'Clear filter', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(status).toHaveText('All statuses');
  await expect(direction).toHaveText('All directions');
  await expect(page.getByText(entry.body)).toBeVisible();
});

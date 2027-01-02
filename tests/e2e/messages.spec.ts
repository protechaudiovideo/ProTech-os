import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { ChatHome, Post, SearchInput } from '../../shared/messages';
import { login } from './login';

async function home(page: Page): Promise<ChatHome> {
  const response = await page.request.post('/api/messages/home', {data: {}});
  expect(response.ok()).toBeTruthy();
  return response.json();
}

async function search(page: Page, data: SearchInput): Promise<Post[]> {
  const response = await page.request.post('/api/messages/search', {data});
  expect(response.ok()).toBeTruthy();
  return response.json();
}

test('a lost acknowledgement can be retried once without duplicating a private message or its photos', async ({ page, browser }) => {
  test.setTimeout(60_000);
  const recipient = await browser.newPage();
  const outsider = await browser.newPage();
  const name = 'rack-' + randomUUID().slice(0, 8);
  const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  try {
    await login(page, 'tech@e2e.test');
    await page.goto('/messages');
    await page.getByRole('button', {name: 'New conversation'}).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Pat Manager', {exact: true}).click();
    await dialog.getByRole('button', {name: 'Open conversation'}).click();
    const input = page.getByLabel('Message Pat Manager', {exact: true});
    await input.fill(name);
    await page.getByTestId('message-files').setInputFiles([
      {name: name + '.png', mimeType: 'image/png', buffer: photo},
      {name: name + '.txt', mimeType: 'text/plain', buffer: Buffer.from(name)},
    ]);

    // The transaction commits and the browser loses only the response. The
    // original request ID and staged file references must survive the retry.
    const attempts: string[] = [];
    await page.route('**/api/messages/action', async route => {
      const body = route.request().postDataJSON();
      if (body?.action === 'send') {
        attempts.push(body.post.requestId);
        if (attempts.length === 1) {
          const first = await route.fetch();
          expect(first.ok()).toBeTruthy();
          return route.abort();
        }
      }
      return route.continue();
    });
    await page.getByTestId('message-send').click();
    await page.getByTestId('message-retry').click();
    await expect(input).toHaveValue('');
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    const sent = await search(page, {q: name});
    expect(sent).toHaveLength(1);
    const [message] = sent;
    expect(message.files).toHaveLength(2);
    const url = '/api/messages/files/' + message.files.find(f => f.type === 'image/png')!.id;
    const room = (await home(page)).rooms.find(r => r.id === message.roomId);
    expect(room).toMatchObject({kind: 'direct', private: true});

    await login(recipient, 'pm@e2e.test');
    expect((await search(recipient, {q: name, filter:'unread'})).map(p => p.id)).toEqual([message.id]);
    await recipient.goto('/messages');
    await recipient.getByTestId('messages-room-' + message.roomId).click();
    await recipient.getByRole('button', {name: 'View ' + name + '.png'}).click();
    const original = recipient.getByRole('region', {name: 'Original photo'}).getByRole('img');
    await expect.poll(() => original.evaluate(img => (img as HTMLImageElement).naturalWidth)).toBe(1);
    await recipient.getByRole('button', {name: 'Zoom in'}).click();
    expect(await (await recipient.request.get(url + '?download=1')).body()).toEqual(photo);
    await expect.poll(async () => (await search(recipient, {q:name, filter:'unread'})).length).toBe(0);
    await expect.poll(async () => (await search(page, {q:name}))[0]?.readBy).toContain((await home(recipient)).me);

    // An administrator is not a participant, even with exact deep links.
    await login(outsider, 'admin@e2e.test');
    expect((await home(outsider)).rooms.map(r => r.id)).not.toContain(message.roomId);
    expect(await search(outsider, {q: name})).toEqual([]);
    expect(await search(outsider, {roomId: message.roomId, around: message.id})).toEqual([]);
    for (const suffix of ['', '?preview=1', '?download=1']) {
      expect((await outsider.request.get(url + suffix)).status()).toBe(404);
    }
  } finally {
    await Promise.all([recipient.close(), outsider.close()]);
  }
});

test('quick messages moves keyboard focus into the panel and returns it on dismissal', async ({page, isMobile}) => {
  test.skip(isMobile, 'Phones navigate straight to Messages.');
  await login(page, 'admin@e2e.test');
  const trigger = page.getByTestId('button-messages');
  const panel = page.getByRole('complementary', {name:'Quick messages'});
  await trigger.press('Enter');
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(panel.getByRole('link', {name:'Full page'})).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(panel.getByRole('button', {name:'Close messages'})).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(trigger).toBeFocused();

  await trigger.click();
  const search = panel.getByLabel('Search messages', {exact:true});
  await search.fill('fixture');
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await search.press('Escape');
  await expect(trigger).toBeFocused();
});

test('channel drafts survive reload, mentions are searchable and replies stay in their thread', async ({ page, browser, isMobile }) => {
  test.setTimeout(60_000);
  const teammate = await browser.newPage();
  const line = 'Check the cable ' + randomUUID().slice(0, 8);
  try {
    await login(page, 'pm@e2e.test');
    await page.getByTestId('button-messages').click();
    if (!isMobile) {
      const panel = page.getByTestId('quick-messages');
      await expect(panel.getByLabel('Search messages', {exact:true})).toBeVisible();
      await panel.getByRole('link', {name:'Full page'}).click();
    }
    const general = (await home(page)).rooms.find(r => r.kind === 'channel' && r.name === 'General' && !r.private)!;
    await page.getByTestId('messages-room-' + general.id).click();
    const draft = page.getByTestId('message-input');
    await draft.fill(line);
    await page.reload();
    await expect(draft).toHaveValue(line);
    await draft.fill(line + ' @Terry');
    await page.getByRole('option', {name: 'Terry Tech'}).click();
    await page.getByTestId('message-send').click();
    await expect(draft).toHaveValue('');
    const [message] = await search(page, {q:line});
    expect(message.text).toBe(line + ' @Terry Tech');

    await login(teammate, 'tech@e2e.test');
    await teammate.goto('/messages');
    await teammate.getByLabel('Search messages', {exact:true}).fill(line);
    await teammate.getByRole('button', {name:'Mentions', exact:true}).click();
    await teammate.getByTestId('messages-search-result').filter({hasText:line}).click();
    await expect(teammate).toHaveURL(new RegExp('post=' + message.id));
    const row = teammate.locator('article').filter({hasText:line});
    await row.getByRole('button', {name:'Message actions for Pat Manager'}).click();
    await teammate.getByRole('menuitem', {name:'Reply in thread'}).click();
    const reply = teammate.getByTestId('message-composer').filter({has:teammate.getByLabel('Reply in thread', {exact:true})});
    await reply.getByTestId('message-input').fill('Checked ' + line);
    await reply.getByTestId('message-send').click();
    await expect.poll(async () => (await search(page, {roomId: general.id, parentId: message.id})).map(p => p.text))
      .toEqual([message.text, 'Checked ' + line]);
    await page.bringToFront();
    await expect(page.locator('article').filter({hasText:'Checked ' + line})).toBeVisible({timeout:10_000});
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  } finally {
    await teammate.close();
  }
});

test('a removed member loses access to private project search, direct links and files', async ({ page, browser }) => {
  const tech = await browser.newPage();
  try {
    await login(page, 'pm@e2e.test');
    await login(tech, 'tech@e2e.test');
    const {people} = await home(page);
    const staff = people.find(p => p.name === 'Terry Tech')!;
    const other = people.find(p => p.name === 'Val Assistant')!;
    const q = 'Punch list ' + randomUUID().slice(0, 8);
    const created = await page.request.post('/api/messages/action', {data:{
      action:'create', kind:'project', private:true, name:q, members:[staff.id,other.id],
    }});
    expect(created.ok()).toBeTruthy();
    const {id:roomId} = await created.json();
    const bytes = Buffer.from('Fixture only');
    const staged = await page.request.post('/api/messages/files', {data:{roomId, name:'fixture.txt', type:'text/plain', size:bytes.length}});
    expect(staged.ok()).toBeTruthy();
    const {id:fileId} = await staged.json();
    const url = '/api/messages/files/' + fileId;
    expect((await page.request.put(url, {data:bytes, headers:{'Content-Type':'application/octet-stream'}})).ok()).toBeTruthy();
    const sent = await page.request.post('/api/messages/action', {data:{
      action:'send', post:{roomId, text:q, requestId:randomUUID(), fileIds:[fileId]},
    }});
    expect(sent.ok()).toBeTruthy();
    const {id} = await sent.json();
    expect((await search(tech, {q})).map(p => p.id)).toEqual([id]);
    expect(await (await tech.request.get(url)).body()).toEqual(bytes);
    const changed = await page.request.post('/api/messages/action', {data:{action:'manage', roomId, members:[other.id]}});
    expect(changed.ok()).toBeTruthy();
    expect(await search(tech, {q})).toEqual([]);
    expect(await search(tech, {roomId, around:id})).toEqual([]);
    expect((await tech.request.get(url)).status()).toBe(404);
    expect((await tech.request.post('/api/messages/action', {data:{
      action:'send', post:{roomId, text:'No longer a member', requestId:randomUUID()},
    }})).status()).toBe(404);
  } finally {
    await tech.close();
  }
});

test('a group can favorite a conversation, react, pin, edit and delete with a visible marker', async ({page}) => {
  await login(page, 'tech@e2e.test');
  await page.goto('/messages');
  await page.getByRole('button', {name: 'New conversation'}).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByText('Pat Manager', {exact:true}).click();
  await dialog.getByText('Val Assistant', {exact:true}).click();
  const name = 'Install crew ' + randomUUID().slice(0, 8);
  await dialog.getByLabel('Group name (optional)').fill(name);
  await dialog.getByRole('button', {name:'Create group'}).click();
  await page.getByRole('button', {name:'Conversation settings'}).click();
  await dialog.getByText('Mark as favorite').click();
  await dialog.getByRole('button', {name:'Save changes'}).click();
  await expect(dialog).toHaveCount(0);
  expect((await home(page)).rooms.find(r => r.name === name)).toMatchObject({favorite:true, private:true, kind:'group'});
  await page.getByTestId('message-input').fill('Cable run ready');
  await page.getByTestId('message-send').click();
  const row = page.getByTestId('message-timeline').getByRole('article');
  const choose = async (action: string) => {
    await row.getByRole('button', {name:'Message actions for Terry Tech'}).click();
    await page.getByRole('menuitem', {name:action, exact:true}).click();
  };
  await choose('React with 👍');
  await expect(row.getByRole('button', {name:'👍 reaction from Terry Tech'})).toBeVisible();
  await choose('Pin message');
  await expect(row.getByRole('img', {name:'Pinned'})).toBeVisible();
  await page.getByRole('button', {name:'Pinned messages'}).click();
  await expect(page.getByTestId('message-conversation')).toContainText('Cable run ready');
  await page.getByRole('button', {name:'Back to conversation', exact:true}).click();
  await choose('Edit message');
  await dialog.getByLabel('Message', {exact:true}).fill('Cable run checked');
  await dialog.getByRole('button', {name:'Save changes'}).click();
  await expect(row).toContainText('Cable run checked (edited)');
  await choose('Delete message');
  await dialog.getByRole('button', {name:'Delete message'}).click();
  await expect(row).toContainText('Message deleted');
  await expect(row).not.toContainText('Cable run checked');
});

test('Team has four named channels and admins can see staff receipts without sharing their own', async ({page, browser}) => {
  test.setTimeout(60_000);
  const staff = await browser.newPage();
  try {
    await login(page, 'admin@e2e.test');
    await page.goto('/messages');
    const directory = page.getByRole('navigation', { name: 'Conversations' });
    const team = directory.getByRole('region', {name:'Team'});
    const channels = team.locator('[data-testid^="messages-room-"]');
    await expect(channels).toHaveCount(4);
    expect(await channels.evaluateAll(rows => rows.map(row => row.getAttribute('title'))))
      .toEqual(['General', 'Announcements', 'Weekly Meeting', 'App Ideas']);
    await expect(team.locator('.lucide-hash')).toHaveCount(0);
    for (const name of ['Projects', 'Direct Messages']) await expect(directory.getByRole('region', {name})).toBeVisible();

    const filter = directory.getByLabel('Search messages', {exact:true});
    await filter.fill('Inventory');
    await expect(directory.getByRole('button', {name:'Inventory Archived'})).toBeVisible();
    await filter.press('Escape');
    await expect(team).toBeVisible();

    const settings = directory.getByRole('button', {name:'Message settings'});
    const dialog = page.getByRole('dialog');
    const direct = dialog.getByRole('checkbox', {name:'Direct messages', exact:true});
    await settings.click();
    await expect(direct).not.toBeChecked();
    await expect(dialog.getByRole('checkbox', {name:'Channels and groups'})).not.toBeChecked();
    await direct.check();
    await dialog.getByRole('button', {name:'Save changes'}).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await settings.click();
    await expect(direct).toBeChecked();
    await direct.uncheck();
    await dialog.getByRole('button', {name:'Save changes'}).click();
    await expect(dialog).toHaveCount(0);

    await login(staff, 'tech@e2e.test');
    const reader = await home(staff);
    expect(reader.prefs).toMatchObject({receipts:true, channelReceipts:true});
    const result = await page.request.post('/api/messages/action', {data:{
      action:'create', kind:'direct', private:true, name:'', members:[reader.me],
    }});
    expect(result.ok()).toBeTruthy();
    const {id:roomId} = await result.json();
    const key = randomUUID().slice(0,8);
    for (const [sender, text] of [[page, 'Ready? ' + key], [staff, 'Ready ' + key]] as const) {
      const response = await sender.request.post('/api/messages/action', {data:{
        action:'send', post:{roomId, requestId:randomUUID(), text},
      }});
      expect(response.ok()).toBeTruthy();
    }
    const url = '/messages?room=' + roomId;
    await staff.goto(url);
    await expect(staff.getByRole('article').filter({hasText:'Ready? ' + key})).toBeVisible();
    await page.bringToFront();
    await page.goto(url);
    const outgoing = page.locator('article[data-side=outgoing]').filter({hasText:key});
    const incoming = page.locator('article[data-side=incoming]').filter({hasText:key});
    const receipt = outgoing.getByRole('button', {name:'Read by Terry Tech'});
    await expect(receipt).toBeVisible({timeout:10_000});
    const mine = await outgoing.locator('[data-message-body]').boundingBox();
    const theirs = await incoming.locator('[data-message-body]').boundingBox();
    expect(mine!.x).toBeGreaterThan(theirs!.x + theirs!.width);
    await receipt.click();
    await expect(page.getByRole('dialog', {name:'Read by'})).toContainText('Terry Tech');
    await page.keyboard.press('Escape');
    const [reply] = await search(staff, {q:'Ready ' + key,roomId});
    await expect.poll(async () => (await home(page)).rooms.find(r => r.id === roomId)?.lastRead).toBeGreaterThanOrEqual(reply.seq);
    expect((await search(staff, {q:'Ready ' + key,roomId}))[0].readBy).toEqual([]);
  } finally {
    await staff.close();
  }
});

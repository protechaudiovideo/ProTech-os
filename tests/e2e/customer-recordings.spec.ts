import { expect, test } from '@playwright/test';
import { login } from './login';
import { revealCrmControl, shoreHouseClient } from './crm-sections';

test('client call recordings and transcripts stay private and open on demand', async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 393 : 1440, height: 852 });
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const { id } = await shoreHouseClient(page);
  const customer = '/api/crm/customers/' + id;
  const call = {
    id: 'call-1', title: 'Incoming call · Patio speakers', kind: 'call', occurredAt: '2026-12-22T20:15:00Z',
    body: 'Discussed speaker placement and scheduling.', module: 'import:justcall',
    call: { hasRecording: true, hasTranscript: true, canLookup: false },
  };
  const note = { id: 'note-1', title: 'Site photos added', kind: 'note', occurredAt: '2026-12-21T20:15:00Z' };
  await page.route('**' + customer + '/timeline*', route => route.fulfill({ json: {
    items: new URL(route.request().url()).searchParams.get('kind') === 'call' ? [call] : [call, note], hasMore: false,
  } }));
  const path = customer + '/calls/' + call.id;
  let details = 0;
  let media = 0;
  const transcript = 'Alex: Can we put the speakers under the eaves?\nSam: Yes. We can check the wiring on Friday.';
  await page.route('**' + path, route => {
    details++;
    return route.fulfill({ json: { recordingUrl: path + '/audio', transcript } });
  });
  await page.route('**' + path + '/audio', route => {
    media++;
    return route.fulfill({ status: 404 });
  });
  await page.goto('/customers/' + id + '?tab=timeline');
  await expect(page.getByText(note.title)).toBeVisible();
  const player = page.getByLabel('Call recording');
  await expect(player).toHaveAttribute('src', path + '/audio');
  await expect(player).toHaveAttribute('preload', 'none');
  expect(details).toBe(0);
  expect(media).toBe(0);
  const show = page.getByRole('button', { name: 'Show transcript' });
  await show.click();
  await expect(page.getByText(transcript)).toBeVisible();
  await page.getByRole('button', { name: 'Hide details' }).click();
  await expect(page.getByText(transcript)).toBeHidden();
  await revealCrmControl(page, 'tab-calls');
  await page.getByTestId('tab-calls').click();
  await expect(page).toHaveURL(/\?tab=calls$/);
  await expect(show).toBeVisible();
  await expect(page.getByText(note.title)).toHaveCount(0);
  await show.click();
  await expect(page.getByText(transcript)).toBeVisible();
  await expect(player).toHaveAttribute('src', path + '/audio');
  expect(media).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await player.evaluate((element: HTMLAudioElement) => element.play().catch(() => {}));
  await expect(page.getByText('Couldn’t load the recording.')).toBeVisible();
  expect(media).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(player).toBeVisible();
});

test('older calls can look up missing details without exposing provider links', async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 320 : 1024, height: 780 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await login(page, 'admin@e2e.test');
  const { id } = await shoreHouseClient(page);
  const customer = '/api/crm/customers/' + id;
  const path = customer + '/calls/older';
  await page.route('**' + customer + '/timeline*', route => route.fulfill({ json: {
    items: [{ id: 'older', kind: 'call', title: 'Outgoing call', occurredAt: '2026-12-12T12:00:00Z',
      call: { hasRecording: false, hasTranscript: false, canLookup: true } }], hasMore: false,
  } }));
  let reads = 0;
  await page.route('**' + path, route => {
    reads++;
    return route.fulfill({ json: { recordingUrl: 'https://private.invalid/hidden', transcript: 'A'.repeat(400) } });
  });
  await page.goto('/customers/' + id + '?tab=calls');
  const lookup = page.getByRole('button', { name: 'Check for recording and transcript' });
  await expect(lookup).toBeVisible();
  expect(reads).toBe(0);
  await lookup.click();
  await expect(page.getByText('A'.repeat(400))).toBeVisible();
  expect(reads).toBe(1);
  await expect(page.locator('audio, [href*="private.invalid"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
});

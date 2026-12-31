import { test } from './project-note-fixture';
import { expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { login } from './login';

async function openProject(page: Page, id: string) {
  await login(page, 'tech@e2e.test');
  await page.goto('/jobs/projects/' + id);
  await page.getByTestId('link-project-photos').waitFor();
  await page.getByTestId('button-project-notes').click();
  await expect(page.getByText('No notes yet')).toBeVisible();
}

test('project notes save a captured photo once, link an existing photo, protect a draft and respect read-only access', async ({ page, job }) => {
  const { projectId: id, jobId: coreProjectId } = job;
  await openProject(page, id);
  const body = page.getByTestId('notes-body');
  const send = page.getByTestId('notes-post');
  const rows = page.getByTestId('project-note');
  await expect(send).toBeDisabled();
  await body.fill('Rack labels are on the lower shelf.');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await page.getByTestId('notes-plus').click();
  const file = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Take a photo' }).click();
  await (await file).setFiles({ name: 'shelf.jpg', mimeType: 'image/jpeg',
    buffer: await sharp({ create: { width: 420, height: 300, channels: 3, background: 'steelblue' } }).jpeg().toBuffer() });
  await expect(page.getByRole('button', { name: 'Remove photo 1' })).toBeVisible();
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 345 });
  await body.focus();
  await expect(send).toBeInViewport({ ratio: 1 });
  // Simulate a lost acknowledgement after the server commits. Retrying must not duplicate the note.
  await page.route('**/api/project-notes', async route => {
    const result = await route.fetch();
    expect(result.status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  await send.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Retry' })).toBeVisible();
  await expect(body).toHaveValue('Rack labels are on the lower shelf.');
  await expect(send).toBeInViewport({ ratio: 1 });
  await page.setViewportSize(viewport);
  await send.click();
  await expect(rows).toHaveCount(1);
  await expect(rows.first().locator('time')).toHaveAttribute('datetime', /T/);
  const notes = (await (await page.request.get('/api/project-notes?projectId=' + id)).json()).data;
  expect(notes).toHaveLength(1);
  expect(notes[0].photos[0].jobId).toBe(coreProjectId);
  const photos = (await (await page.request.get('/api/photos?jobId=' + coreProjectId)).json()).photos;
  expect(photos.filter((p: { id: string }) => p.id === notes[0].photos[0].id)).toHaveLength(1);
  const position = photos.findIndex((p: { id: string }) => p.id === notes[0].photos[0].id);
  await page.getByTestId('notes-plus').click();
  await page.getByTestId('notes-browse').click();
  await page.getByRole('button', { name: new RegExp('^Photo ' + (position + 1) + ' ·') }).click();
  await page.getByTestId('notes-attach').click();
  await send.click();
  await expect(rows).toHaveCount(2);
  await rows.last().getByRole('button', { name: 'View photo 1' }).click();
  await expect(page.getByRole('dialog', { name: 'Project photo', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('project-notes')).toBeVisible();
  const read = await (await page.request.get('/api/project-notes?projectId=' + id)).json();
  expect(read.data[0].photos[0].id).toBe(notes[0].photos[0].id);
  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  await page.goto('/jobs/projects/' + id + '?notes=1');
  await expect(rows).toHaveCount(2);
  await expect(body).toHaveCount(0);
  await expect(send).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('project-notes')).toHaveCount(0);
});

test('voice note captures audio, retries transcription and publishes only after review', async ({ page, job }) => {
  // The browser worklet records a generated signal. Only the hosted speech provider is simulated.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
      const context = new AudioContext();
      await context.resume();
      const stream = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      tone.connect(stream); tone.start();
      return stream.stream;
    } });
  });
  await page.route('**/api/project-notes/voice/status', route => route.fulfill({ json: { recording: true, transcription: true, maxSeconds: 90 } }));
  let attempts = 0;
  await page.route('**/api/project-notes/voice/*/transcribe', route => {
    attempts++;
    return attempts === 1 ? route.fulfill({ status: 503, json: { error: 'Speech connection interrupted.' } })
      : route.fulfill({ json: { transcript: 'The amp is on shelf three.' } });
  });
  const { projectId: id } = job;
  await openProject(page, id);
  const send = page.getByTestId('notes-post');
  const body = page.getByTestId('notes-body');
  await body.fill('Theater rack');
  await page.getByTestId('note-voice-record').click();
  await page.getByTestId('note-voice-start').click();
  await expect(page.getByTestId('note-voice-stop')).toBeVisible();
  await expect(send).toHaveCount(0);
  await page.waitForTimeout(680);
  await page.getByTestId('note-voice-stop').click();
  await expect(page.getByText('Speech connection interrupted.')).toBeVisible();
  await page.getByTestId('note-voice-retry').click();
  await expect(body).toHaveValue('Theater rack\nThe amp is on shelf three.');
  await expect(page.getByTestId('project-note')).toHaveCount(0);
  const draftURL = await page.getByTestId('note-voice-preview').getAttribute('src');
  expect(draftURL).toBeTruthy();
  await body.fill('Theater rack · The amp is on shelf two.');
  await send.click();
  await expect(page.getByTestId('project-note')).toContainText('shelf two');
  await page.goto('/jobs/projects/' + id + '?notes=1');
  const audio = page.getByTestId('project-note').locator('audio');
  await expect(audio).toHaveAttribute('src', draftURL!);
  const recording = await page.request.get(draftURL!);
  expect((await recording.body()).subarray(0, 4).toString()).toBe('RIFF');
  await audio.evaluate(node => (node as HTMLAudioElement).load());
  await expect.poll(() => audio.evaluate(node => (node as HTMLAudioElement).duration || 0).catch(() => 0),
    { timeout: 4000 }).toBeGreaterThan(0);
  expect(attempts).toBe(2);
});

test('a project without a job accepts text and allows an admin to link photos without losing a draft', async ({ page, job }) => {
  await job.db.query('update projects.projects set core_project_id=null where id=$1', [job.projectId]);
  await login(page, 'admin@e2e.test');
  await page.goto('/jobs');
  await page.getByTestId('card-project-' + job.projectId).click();
  await page.getByTestId('button-project-notes').click();
  await page.getByTestId('notes-body').fill('Waiting for wall plates');
  await page.getByTestId('notes-post').click();
  await expect(page.getByTestId('project-note')).toContainText('Waiting for wall plates');
  await page.getByTestId('notes-body').fill('Add the rack photo');
  await page.evaluate(() => window.history.back());
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await page.getByTestId('notes-plus').click();
  await page.getByTestId('notes-photo-options').getByTestId('button-change-job').click();
  await page.getByTestId('input-job-search').fill('Media room');
  await page.getByTestId('option-job-' + job.jobId).click();
  await page.getByTestId('notes-browse').click();
  await expect(page.getByText('No project photos yet')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('notes-body')).toHaveValue('Add the rack photo');
});

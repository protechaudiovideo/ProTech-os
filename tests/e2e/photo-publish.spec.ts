import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import sharp from 'sharp';
import { frameHeader } from '../../shared/photos';
import { login } from './login';
import { test } from './project-note-fixture';

async function upload(page: Page, jobId: string) {
  const image = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#154353' } }).jpeg().toBuffer();
  const parts = ['original', 'display', 'thumbnail'].map(name => ({ name, size: image.length, type: 'image/jpeg' }));
  const header = frameHeader({ clientId: randomUUID(), jobId, customerId: null, takenAt: null, parts });
  const res = await page.request.post('/api/photos/upload', {
    headers: { Origin: new URL(page.url()).origin, 'Content-Type': 'application/octet-stream' },
    data: Buffer.concat([header, image, image, image]),
  });
  expect(res.status()).toBe(201);
  return (await res.json()).photo.id;
}

async function mark(page: Page) {
  const canvas = page.getByTestId('markup-canvas');
  await page.getByTestId('tool-arrow').click();
  const b = (await canvas.boundingBox())!;
  await page.mouse.move(b.x + b.width * 0.25, b.y + b.height * 0.35);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width * 0.6, b.y + b.height * 0.45, { steps: 6 });
  await page.mouse.up();
  await expect(canvas).toHaveAttribute('data-shapes', '1');
  await page.getByTestId('button-markup-publish').click();
}

test('a technician publishes the saved markup, retaining the comment and preventing duplicates after a lost response', async ({ page, job }) => {
  await login(page, 'tech@e2e.test');
  const id = await upload(page, job.jobId);
  await page.goto('/photos/job-' + job.jobId);
  await page.getByTestId('photo-tile-' + id).click();
  await page.getByTestId('button-markup').click();
  await mark(page);
  const dialog = page.getByTestId('photo-publish-dialog');
  await expect(dialog).toContainText('Maple Residence');
  await expect(dialog.getByRole('img')).toHaveAttribute('alt', 'Saved markup');
  const read = async () => (await page.request.get('/api/project-notes?projectId=' + job.projectId)).json();
  expect((await read()).total).toBe(0);
  const body = 'Test the network drop by the door.';
  const field = page.getByTestId('photo-publish-comment');
  await field.fill(body);
  await page.route('**/api/project-notes', async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    await route.abort();
  }, { times: 1 });
  const confirm = page.getByTestId('photo-publish-confirm');
  await confirm.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(field).toHaveValue(body);
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Published to project notes').first()).toBeVisible();
  const link = page.getByText('View notes', { exact: true }).first();
  await expect(link).toHaveAttribute('href', '/jobs/projects/' + job.projectId + '?notes=1');
  await link.click();
  await expect(page.getByTestId('project-notes')).toContainText(body);
  const notes = await read();
  expect(notes.total).toBe(1);
  expect(notes.data[0]).toMatchObject({ body, author: 'Terry Tech', photos: [{ id, hasMarkup: true }] });
  expect(Date.parse(notes.data[0].createdAt)).toBeGreaterThan(0);
  expect((await page.request.get(notes.data[0].photos[0].urls.annotated)).ok()).toBe(true);
});

test('a missing link or multiple lists require resolving the exact destination, and Escape preserves the viewer', async ({ page, job }) => {
  await login(page, 'pm@e2e.test');
  const id = await upload(page, job.jobId);
  await job.db.query('update projects.projects set core_project_id=null where id=$1', [job.projectId]);
  await page.goto('/photos/job-' + job.jobId);
  await page.getByTestId('photo-tile-' + id).click();
  const open = page.getByTestId('button-publish-photo');
  await open.click();
  const dialog = page.getByTestId('photo-publish-dialog');
  await expect(dialog).toContainText('No project is linked');
  const confirm = page.getByTestId('photo-publish-confirm');
  await expect(confirm).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  const other = randomUUID();
  await job.db.query('update projects.projects set core_project_id=$1 where id=$2', [job.jobId, job.projectId]);
  await job.db.query("insert into projects.projects(id, name, core_project_id) values ($1, 'Back patio', $2)", [other, job.jobId]);
  await open.click();
  await expect(confirm).toBeDisabled();
  await dialog.getByLabel('Project', { exact: true }).click();
  await page.getByRole('option', { name: 'Back patio' }).click();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  const { rows } = await job.db.query('select project_id, body from projects.project_notes where project_id in ($1,$2)', [job.projectId, other]);
  expect(rows).toEqual([{ project_id: other, body: '' }]);
});

test('camera markup uploads to Photos once before explicit publication', async ({ page, job }) => {
  // Fake only the device. Exercise the real photo queue, server upload, markup and note.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 720; canvas.height = 960;
      const ctx = canvas.getContext('2d')!;
      const stream = canvas.captureStream(15);
      const timer = setInterval(() => {
        if (!stream.active) { clearInterval(timer); return; }
        ctx.fillStyle = '#154353'; ctx.fillRect(0, 0, 720, 960);
      }, 70);
      return stream;
    } });
  });
  await login(page, 'tech@e2e.test');
  await page.goto('/photos/job-' + job.jobId);
  await page.getByTestId('button-take-photos').first().click();
  await page.getByTestId('camera-shutter').click();
  await page.getByTestId('camera-input').fill('Before closing the rack');
  await page.getByTestId('camera-markup').click();
  const uploadResult = page.waitForResponse(r => r.url().endsWith('/api/photos/upload'));
  await mark(page);
  const { photo } = await (await uploadResult).json();
  expect(photo).toMatchObject({ jobId: job.jobId, hasMarkup: true });
  await expect(page.getByTestId('photo-publish-comment')).toHaveValue('Before closing the rack');
  await page.getByTestId('photo-publish-confirm').click();
  await expect(page.getByTestId('photo-publish-dialog')).toHaveCount(0);
  const read = await (await page.request.get('/api/project-notes?projectId=' + job.projectId)).json();
  expect(read).toMatchObject({ total: 1, data: [{ body: 'Before closing the rack', photos: [{ id: photo.id, hasMarkup: true }] }] });
  expect((await page.request.get('/api/photos?jobId=' + job.jobId).then(r => r.json())).total).toBe(1);
});

test('a read-only project user can see the image without a publish action or destination query', async ({ page, job }) => {
  await login(page, 'tech@e2e.test');
  const id = await upload(page, job.jobId);
  await page.request.post('/api/auth/logout', { headers: { Origin: new URL(page.url()).origin } });
  await page.context().clearCookies();
  await login(page, 'va@e2e.test');
  let queried = false;
  page.on('request', request => { if (request.url().includes('/api/project-notes')) queried = true; });
  await page.goto('/photos/job-' + job.jobId);
  await page.getByTestId('photo-tile-' + id).click();
  await expect(page.getByTestId('img-photo-full')).toBeVisible();
  await expect(page.getByTestId('button-publish-photo')).toHaveCount(0);
  expect(queried).toBe(false);
});

import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

// Simulate the devices only. Canvas frames go through the browser's real recorder,
// photo preparation, IndexedDB, upload, authenticated playback and markup paths.
async function devices(page: Page) {
  await page.addInitScript(() => {
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { cameraTracks: tracks });
    // Retain the same MediaDevices wrapper between camera switches in WebKit.
    Object.defineProperty(navigator, 'mediaDevices', { value: navigator.mediaDevices });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async (constraints: MediaStreamConstraints) => {
      if (!constraints.video) throw new DOMException('No microphone', 'NotAllowedError');
      const canvas = document.createElement('canvas');
      canvas.width = 720; canvas.height = 960;
      const ctx = canvas.getContext('2d')!;
      const stream = canvas.captureStream(24);
      tracks.push(...stream.getTracks());
      const timer = window.setInterval(() => {
        if (!stream.active) { clearInterval(timer); return; }
        const wall = ctx.createLinearGradient(0, 0, 720, 960);
        wall.addColorStop(0, '#b2b1a8'); wall.addColorStop(1, '#525760');
        ctx.fillStyle = wall; ctx.fillRect(0, 0, 720, 960);
        ctx.fillStyle = '#111316'; ctx.fillRect(105, 80, 510, 880);
        for (let i = 0; i < 10; i++) {
          const y = 124 + i * 80;
          ctx.fillStyle = i === 2 ? '#adb2b6' : '#2d3239'; ctx.fillRect(128, y, 464, 74);
          ctx.fillStyle = '#151921'; ctx.fillRect(150, y + 18, 414, 38);
          for (let j = 0; j < 16; j++) {
            ctx.fillStyle = '#38424a'; ctx.fillRect(158 + 25 * j, y + 28, 22, 16);
            ctx.fillStyle = (Date.now() / 500 + i + j) % 5 < 1 ? '#42ff8a' : '#46796b';
            ctx.fillRect(158 + 25 * j, y + 22, 6, 3);
          }
        }
      }, 45);
      return stream;
    } });
    class Speech {
      onstart?: () => void;
      onend?: () => void;
      onresult?: (event: unknown) => void;
      start() {
        this.onstart?.();
        this.onresult?.({ results: [Object.assign([{ transcript: 'Rack wall' }], { isFinal: true })] });
      }
      stop() { this.onend?.(); }
      abort() {}
    }
    Object.assign(window, { SpeechRecognition: undefined, webkitSpeechRecognition: Speech });
  });
}

async function openCamera(page: Page) {
  await login(page, 'tech@e2e.test');
  await page.goto('/photos');
  await page.getByTestId('button-take-photos').first().click();
  const dialog = page.getByTestId('dialog-take-photos');
  await dialog.getByTestId('input-job-search').fill('Theater');
  await dialog.locator('[data-testid^="pick-job-"]').first().click();
  await dialog.getByTestId('button-open-camera').click();
  await expect(page.getByTestId('in-app-camera')).toBeVisible();
}

async function uploaded(page: Page) {
  const response = await page.waitForResponse(r => r.url().endsWith('/api/photos/upload'));
  const data = await response.json();
  expect(response.status(), JSON.stringify(data)).toBe(201);
  return data.photo;
}

test('take a photo, dictate a description and editable label, then record and play a clip', async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  await devices(page);
  await openCamera(page);
  const id = (name: string) => page.getByTestId('camera-' + name);
  const screenshot = async (name: string) => {
    if (isMobile && process.env.CAMERA_SHOTS) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: process.env.CAMERA_SHOTS + '/' + name + '.png', scale: 'css' });
    }
  };
  await expect(id('live')).toHaveAttribute('data-ready', 'true');
  await screenshot('live');
  await id('shutter').click();
  await expect(id('preview')).toBeVisible();
  await id('retake').click();
  await id('switch').click();
  await id('shutter').click();
  await expect(id('preview')).toBeVisible();
  await id('input').fill('Theater');
  await id('microphone').click();
  await expect(id('save')).toBeDisabled();
  await id('microphone').click();
  await expect(id('input')).toHaveValue('Theater Rack wall');
  await id('overlay').click();
  await id('microphone').click();
  await id('microphone').click();
  await expect(id('input')).toHaveValue('Rack wall');
  await id('preview').click({ position: { x: 34, y: 45 } });
  await screenshot('after');
  const photoSaved = uploaded(page);
  await id('another').click();
  const photo = await photoSaved;
  expect(photo).toMatchObject({ caption: 'Theater Rack wall', hasMarkup: true });
  const detail = await (await page.request.get('/api/photos/' + photo.id)).json();
  expect(detail.markup.shapes[0]).toMatchObject({ t: 'text', text: 'Rack wall' });
  expect(detail.markup.shapes[0].y).toBeLessThan(0.5);
  await id('mode-video').click();
  await id('shutter').click();
  await expect(id('recording')).toContainText('00:01');
  await expect(id('sound')).toHaveAttribute('aria-pressed', 'false');
  await id('shutter').click();
  await expect(id('clip')).toBeVisible();
  expect(await page.evaluate(() => (window as Window & {cameraTracks?: MediaStreamTrack[]}).cameraTracks?.every(t => t.readyState === 'ended'))).toBe(true);
  await id('input').fill('Video walkthrough');
  const clipSaved = uploaded(page);
  await id('save').click();
  const clip = await clipSaved;
  expect(clip.videoType).toMatch(/^video\/(mp4|webm)$/);
  expect(clip.jobId).toBe(photo.jobId);
  await expect(page.getByTestId('in-app-camera')).toHaveCount(0);
  await page.goto('/photos/job-' + photo.jobId);
  const tile = page.getByTestId('photo-tile-' + clip.id);
  await expect(tile.getByTestId('video-badge')).toBeVisible();
  await tile.click();
  await expect(page.getByTestId('button-markup')).toHaveCount(0);
  const player = page.getByTestId('video-photo-full');
  await player.evaluate((video: HTMLVideoElement) => video.play());
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(0);
  await page.getByTestId('button-close-viewer').click();
  await page.getByTestId('photo-tile-' + photo.id).click();
  await expect(page.getByTestId('button-show-original')).toBeVisible();
  await page.getByTestId('button-markup').click();
  await expect(page.getByTestId('markup-editor')).toBeVisible();
});

test('camera denial offers a native photo picker and allows closing', async ({ page }) => {
  await page.addInitScript(() => {
    // Retain the same MediaDevices wrapper between camera switches in WebKit.
    Object.defineProperty(navigator, 'mediaDevices', { value: navigator.mediaDevices });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { value: async () => { throw new DOMException('Denied', 'NotAllowedError'); } });
  });
  await openCamera(page);
  await expect(page.getByTestId('in-app-camera')).toContainText('Allow camera access');
  const chooser = page.waitForEvent('filechooser');
  await page.getByTestId('camera-fallback').click();
  expect((await chooser).isMultiple()).toBe(true);
  await page.getByTestId('camera-close').click();
  await expect(page.getByTestId('button-open-camera')).toBeVisible();
});

test('typed notes and marks survive a lost connection and reopening Photos without speech support', async ({ page }) => {
  await devices(page);
  await openCamera(page);
  await page.evaluate(() => {
    Object.assign(window, { webkitSpeechRecognition: undefined });
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (value, key) {
      if (this.name === 'uploads' && value.file instanceof File) throw new DOMException('File storage unavailable', 'DataCloneError');
      return put.call(this, value, key);
    };
  });
  await page.getByTestId('camera-shutter').click();
  await page.getByTestId('camera-microphone').click();
  await expect(page.getByTestId('camera-review')).toContainText('keyboard');
  await page.getByTestId('camera-input').fill('Wiring complete');
  await page.getByTestId('camera-overlay').click();
  await page.getByTestId('camera-input').fill('Speaker\nlocation');
  await page.route('**/api/photos/upload', route => route.abort('internetdisconnected'));
  const interrupted = page.waitForEvent('requestfailed', req => req.url().endsWith('/api/photos/upload'));
  await page.getByTestId('camera-save').click();
  await interrupted;
  await expect(page.getByTestId('upload-dock')).toBeVisible();
  await page.unroute('**/api/photos/upload');
  const resumed = uploaded(page);
  await page.reload();
  const photo = await resumed;
  expect(photo).toMatchObject({ caption: 'Wiring complete', hasMarkup: true });
  const detail = await (await page.request.get('/api/photos/' + photo.id)).json();
  expect(detail.markup.shapes[0].text).toBe('Speaker\nlocation');
  await expect(page.getByTestId('upload-dock')).toHaveCount(0);
});

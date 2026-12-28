import { expect, test, type Page } from '@playwright/test';
import { login } from './login';

// Simulate the devices only. Canvas frames go through the browser's real recorder,
// photo preparation, IndexedDB, upload, authenticated playback and markup paths.
async function devices(page: Page, audio = false) {
  await page.addInitScript(allowAudio => {
    const tracks: MediaStreamTrack[] = [];
    Object.assign(window, { cameraTracks: tracks });
    // Retain the same MediaDevices wrapper between camera switches in WebKit.
    Object.defineProperty(navigator, 'mediaDevices', { value: navigator.mediaDevices });
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async (constraints: MediaStreamConstraints) => {
      if (!constraints.video) {
        if (!allowAudio) throw new DOMException('No microphone', 'NotAllowedError');
        const ctx = new AudioContext();
        const dest = ctx.createMediaStreamDestination();
        const oscillator = ctx.createOscillator();
        oscillator.connect(dest);
        oscillator.start();
        void ctx.resume();
        tracks.push(...dest.stream.getTracks());
        return dest.stream;
      }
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
  }, audio);
}

async function openCamera(page: Page) {
  await login(page, 'tech@e2e.test');
  await page.goto('/photos');
  await page.getByTestId('button-take-photos').first().click();
  const dialog = page.getByTestId('dialog-take-photos');
  // Billing and other fixtures can add more jobs containing "Theater".
  const { items } = await (await page.request.get('/api/crm/projects?q=Theater&status=all')).json();
  const job = items.find((item: { name: string }) => item.name === 'Theater');
  expect(job?.id).toBeTruthy();
  await dialog.getByTestId('input-job-search').fill('Theater');
  await dialog.getByTestId(`pick-job-${job.id}`).click();
  await dialog.getByTestId('button-open-camera').click();
  await expect(page.getByTestId('in-app-camera')).toBeVisible();
}

async function uploaded(page: Page) {
  const response = await page.waitForResponse(r => r.url().endsWith('/api/photos/upload'));
  const data = await response.json();
  expect(response.status(), JSON.stringify(data)).toBe(201);
  return data.photo;
}

async function startPhotoText(page: Page) {
  await page.getByTestId('camera-markup').click();
  const editor = page.getByTestId('markup-editor');
  await editor.getByTestId('tool-text').click();
  await editor.getByTestId('color-4').click();
  await editor.getByTestId('markup-canvas').click({ position: { x: 34, y: 45 } });
  return editor;
}

test('navigation and full-screen photo controls clear the phone status bar fade', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Phone safe areas');
  await devices(page);
  await openCamera(page);
  const inset = (px: number) => page.evaluate(value => {
    document.documentElement.setAttribute('data-iphone-app', '');
    document.documentElement.style.setProperty('--safe-top', value + 'px');
  }, px);
  const checkRow = async (id: string, center = 102) => {
    const button = page.getByTestId(id);
    const box = (await button.boundingBox())!;
    expect(box.y + box.height / 2, id).toBeCloseTo(center, 0);
    if (center === 102) expect(box.y, id).toBeGreaterThanOrEqual(62 + 18);
    await expect(button).toHaveCSS('filter', 'none');
  };
  const header = page.locator('[data-shell-header]');
  // The camera is portaled outside the shell. Each surface needs the inset exactly once.
  await inset(0);
  await checkRow('camera-close', 28);
  await expect(header).toHaveCSS('height', '56px');
  await inset(20);
  await expect(header).toHaveCSS('height', '84px');
  await checkRow('camera-close', 60);
  await inset(62);
  await expect(header).toHaveCSS('height', '126px');
  await checkRow('button-sidebar-toggle');
  await checkRow('camera-close');
  await page.getByTestId('camera-shutter').click();
  await expect(page.getByTestId('camera-preview')).toBeVisible();
  await checkRow('camera-save');
  await page.getByTestId('camera-markup').click();
  await expect(page.getByTestId('markup-canvas')).toBeVisible();
  await checkRow('button-markup-save');
  await checkRow('button-markup-undo');
  await checkRow('button-markup-cancel');
  await page.getByTestId('tool-crop').click();
  await checkRow('button-crop-done');
  await page.getByTestId('button-crop-cancel').click();
  await page.getByTestId('tool-text').click();
  await page.getByTestId('markup-canvas').click();
  await expect(page.getByTestId('input-markup-text')).toBeFocused();
  await checkRow('button-markup-text-add');
  await page.getByRole('button', { name: 'Cancel text' }).click();
  await page.getByTestId('tool-icons').click();
  await page.evaluate(() => document.documentElement.style.setProperty('--vv-height', '500px'));
  const picker = page.getByTestId('markup-icon-picker');
  await expect(picker).toBeVisible();
  const box = (await picker.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(70);
  expect(box.y + box.height).toBeLessThanOrEqual(500);
  await page.getByRole('button', { name: 'Close icons' }).click();
  await inset(0);
  await checkRow('button-markup-save', 28);
});

test('take a photo, dictate a description and editable label, then record and play a clip', async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  await devices(page);
  await openCamera(page);
  const id = (name: string) => page.getByTestId('camera-' + name);
  const screenshot = async (name: string) => {
    if (isMobile && process.env.CAMERA_SHOTS) {
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: process.env.CAMERA_SHOTS + '/' + name + '.png', scale: 'css', animations: 'disabled' });
    }
  };
  await expect(id('live')).toHaveAttribute('data-ready', 'true');
  await id('mode-video').click();
  await expect(id('live')).toHaveAttribute('data-ready', 'true');
  await expect(page.getByText('Up to 5 min or 64 MB')).toBeVisible();
  if (process.env.CAMERA_SHOTS) await page.waitForTimeout(350);
  await screenshot('after');
  await id('access').click();
  await expect(id('access-help')).toContainText('Website Settings');
  await screenshot('access');
  await page.getByRole('button', { name: 'Close permissions' }).click();
  await id('mode-photo').click();
  await id('shutter').click();
  await expect(id('preview')).toBeVisible();
  await id('retake').click();
  await expect(id('live')).toHaveAttribute('data-ready', 'true');
  expect(await page.evaluate(() => (window as Window & {cameraTracks?: MediaStreamTrack[]}).cameraTracks?.length)).toBe(1);
  await id('switch').click();
  await id('shutter').click();
  await expect(id('preview')).toBeVisible();
  await id('description').click();
  await expect(id('input')).toBeFocused();
  await id('input').fill('Theater');
  await id('microphone').click();
  await expect(id('save')).toBeDisabled();
  await expect(id('markup')).toBeDisabled();
  await expect(id('input')).toHaveValue('Theater Rack wall');
  await id('microphone').click();
  await expect(id('input')).toHaveValue('Theater Rack wall');
  await expect(id('markup')).toBeEnabled();
  await screenshot('review');
  const editor = await startPhotoText(page);
  const mic = editor.getByTestId('camera-microphone');
  await mic.click();
  await expect(editor.getByTestId('input-markup-text')).toHaveValue('Rack wall');
  await mic.click();
  await editor.getByTestId('button-markup-text-add').click();
  const canvas = editor.getByTestId('markup-canvas');
  await editor.getByTestId('tool-arrow').click();
  await editor.getByTestId('color-1').click();
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + 0.87 * box.width, box.y + 0.14 * box.height);
  await page.mouse.down();
  await page.mouse.move(box.x + 0.7 * box.width, box.y + 0.32 * box.height, { steps: 5 });
  await page.mouse.up();
  await editor.getByTestId('tool-icons').click();
  await page.getByTestId('input-markup-icon-search').fill('rack');
  await page.getByTestId('markup-icon-rack').click();
  await editor.getByTestId('button-markup-label-larger').click();
  await editor.getByTestId('button-markup-done').click();
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  await screenshot('editor');
  const done = editor.getByTestId('button-markup-save');
  await expect(done).toHaveText('Done');
  await done.click();
  await expect(id('input')).toHaveValue('Theater Rack wall');
  await screenshot('marked');
  // Reopening edits the existing draft. Cancel discards only this visit's change.
  await id('markup').click();
  await expect(canvas).toHaveAttribute('data-shapes', '3');
  await canvas.click();
  await editor.getByTestId('button-markup-delete').click();
  await expect(canvas).toHaveAttribute('data-shapes', '2');
  await editor.getByTestId('button-markup-cancel').click();
  const photoSaved = uploaded(page);
  await id('another').click();
  const photo = await photoSaved;
  expect(photo).toMatchObject({ caption: 'Theater Rack wall', hasMarkup: true });
  const detail = await (await page.request.get('/api/photos/' + photo.id)).json();
  expect(detail.markup.shapes).toMatchObject([
    { t: 'text', text: 'Rack wall' }, { t: 'arrow' }, { t: 'icon', key: 'rack', labelScale: 1.25 },
  ]);
  expect(detail.markup.shapes[0].y).toBeLessThan(0.5);
  await id('shutter').click();
  await expect(id('input')).toHaveValue('');
  await id('markup').click();
  await expect(canvas).toHaveAttribute('data-shapes', '0');
  await editor.getByTestId('button-markup-cancel').click();
  await id('retake').click();
  await id('mode-video').click();
  await id('shutter').click();
  await expect(id('recording')).toContainText('00:01');
  await expect(id('sound')).toHaveAttribute('aria-pressed', 'false');
  await id('shutter').click();
  await expect(id('clip')).toBeVisible();
  await expect(id('markup')).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & {cameraTracks?: MediaStreamTrack[]}).cameraTracks?.every(t => !t.enabled || t.readyState === 'ended'))).toBe(true);
  await id('input').fill('Video walkthrough');
  const clipSaved = uploaded(page);
  await id('save').click();
  const clip = await clipSaved;
  expect(clip.videoType).toMatch(/^video\/(mp4|webm)$/);
  expect(clip.jobId).toBe(photo.jobId);
  await expect(page.getByTestId('in-app-camera')).toHaveCount(0);
  expect(await page.evaluate(() => (window as Window & {cameraTracks?: MediaStreamTrack[]}).cameraTracks?.every(t => t.readyState === 'ended'))).toBe(true);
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
  await expect(canvas).toHaveAttribute('data-shapes', '3');
});

test('markup is optional and can be cleared before saving a capture', async ({ page }) => {
  await devices(page);
  await openCamera(page);
  const id = (name: string) => page.getByTestId(name);
  await id('camera-shutter').click();
  await id('camera-markup').click();
  await id('tool-highlighter').click();
  await id('markup-canvas').click();
  await id('button-markup-save').click();
  await expect(id('camera-markup')).toHaveText('Edit markup');
  await id('camera-markup').click();
  await id('markup-canvas').click();
  await id('button-markup-delete').click();
  await id('button-markup-save').click();
  await expect(id('camera-markup')).toHaveText('Markup');
  await id('camera-input').fill('No marks');
  const plain = uploaded(page);
  await id('camera-another').click();
  expect(await plain).toMatchObject({ caption: 'No marks', hasMarkup: false });

  await id('camera-shutter').click();
  await id('camera-markup').click();
  await id('tool-crop').click();
  await id('button-rotate').click();
  await id('button-crop-done').click();
  await id('button-markup-save').click();
  await expect(id('camera-preview')).toHaveAttribute('width', '960');
  await id('camera-input').fill('Rotated rack');
  const rotated = uploaded(page);
  await id('camera-save').click();
  const photo = await rotated;
  expect(photo).toMatchObject({ hasMarkup: true, caption: 'Rotated rack' });
  const detail = await (await page.request.get('/api/photos/' + photo.id)).json();
  expect(detail.markup).toMatchObject({ shapes: [], rotate: 270 });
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
  const editor = await startPhotoText(page);
  await editor.getByTestId('input-markup-text').fill('Speaker\nlocation');
  await editor.getByTestId('button-markup-text-add').click();
  await editor.getByTestId('tool-crop').click();
  await editor.getByTestId('button-rotate').click();
  const handle = (await editor.getByTestId('crop-handle-ne').boundingBox())!;
  // The handle straddles the photo edge. Grab its inner quadrant on narrow screens.
  await page.mouse.move(handle.x + handle.width / 4, handle.y + handle.height * 0.75);
  await page.mouse.down();
  await page.mouse.move(handle.x - 35, handle.y + 55, { steps: 5 });
  await page.mouse.up();
  await editor.getByTestId('button-crop-done').click();
  await editor.getByTestId('button-markup-save').click();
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
  expect(detail.markup.rotate).toBe(270);
  const { w, h } = detail.markup.crop;
  expect(w).toBeLessThan(1);
  expect(h).toBeLessThan(1);
  const dimensions = await page.evaluate(async urls => Promise.all(urls.map(async (url: string) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  })), [photo.urls.original, photo.urls.annotated]);
  expect(dimensions).toEqual([[720, 960], [Math.round(960 * w), Math.round(720 * h)]]);
  await expect(page.getByTestId('upload-dock')).toHaveCount(0);
});

test('live speech shows partial words, recovers on disconnect and reuses the mic', async ({ page, isMobile }) => {
  await devices(page, true);
  await page.route('**/api/photos/dictation/provider', route => route.fulfill({ json: { mode: 'deepgram' } }));
  await page.route('**/api/photos/dictation/session', route => route.fulfill({ json: { mode: 'live', token: 'test' } }));
  // WebKit omits Blob bytes from intercepted network requests. Inspect the
  // WAV at the source so we can check both engines without sending audio out.
  await page.addInitScript(() => {
    const send = window.fetch;
    window.fetch = (input, init) => {
      if (input === '/api/photos/dictation/audio' && init?.body instanceof Blob) {
        const audio = init.body;
        return audio.slice(44).arrayBuffer().then(buffer => {
          const audible = new Int16Array(buffer).some(sample => Math.abs(sample) > 1000);
          Object.assign(window, { retrySize: audio.size, retryType: audio.type, audible });
          return Response.json({ text: 'HDMI cable.' });
        });
      }
      return send(input, init);
    };
  });
  let attempts = 0;
  await page.routeWebSocket('wss://api.deepgram.com/v1/listen*', socket => {
    const attempt = ++attempts;
    let sent = false;
    const result = (is_final: boolean) => socket.send(JSON.stringify({ type: 'Results', start: 0, duration: 1, is_final,
      channel: { alternatives: [{ transcript: is_final ? 'Rack wall.' : 'Rack wall' }] } }));
    socket.onMessage(data => {
      if (typeof data === 'string') {
        if (attempt === 1) result(true);
        void socket.close({ code: 1000 });
      } else if (!sent) {
        // A newly enabled mic can emit silence first. Simulate the response or
        // disconnect only after the synthetic tone has reached the provider.
        const pcm = new Int16Array(Uint8Array.from(data).buffer);
        if (!pcm.some(sample => Math.abs(sample) > 1000)) return;
        sent = true;
        if (attempt === 1) result(false);
        else void socket.close({ code: 1000 });
      }
    });
  });
  await openCamera(page);
  const id = (name: string) => page.getByTestId('camera-' + name);
  await id('shutter').click();
  await id('microphone').click();
  await expect(id('review')).toContainText('Listening… Rack wall');
  if (isMobile && process.env.CAMERA_SHOTS) await page.screenshot({ path: process.env.CAMERA_SHOTS + '/after-mic.png', scale: 'css' });
  await id('microphone').click();
  await expect(id('input')).toHaveValue('Rack wall.');
  await expect(id('save')).toBeEnabled();
  const editor = await startPhotoText(page);
  const mic = editor.getByTestId('camera-microphone');
  await mic.click();
  await expect(editor).toContainText(/stop to transcribe/i);
  await mic.click();
  await expect(editor.getByTestId('input-markup-text')).toHaveValue('HDMI cable.');
  const retry = await page.evaluate(() => {
    const props = window as Window & { retrySize?: number; retryType?: string; audible?: boolean };
    return { size: props.retrySize, type: props.retryType, audible: props.audible };
  });
  expect(retry.type).toBe('audio/wav');
  expect(retry.size).toBeGreaterThan(44);
  expect(retry.audible).toBe(true);
  const audio = await page.evaluate(() => (window as Window & {cameraTracks?: MediaStreamTrack[]}).cameraTracks?.filter(t => t.kind === 'audio').map(t => t.enabled));
  expect(audio).toEqual([false]);
});

test('records beyond twenty seconds and saves a video larger than one request', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'Long recording on the phone viewport');
  test.setTimeout(75000);
  await devices(page);
  // Append a padding element to the real recording so the upload test does
  // not depend on the codec or how well the synthetic frames compress.
  await page.addInitScript(() => {
    const NativeFile = window.File;
    window.File = class extends NativeFile {
      constructor(parts: BlobPart[], name: string, options?: FilePropertyBag) {
        if (options?.type?.startsWith('video/')) {
          const padding = new Uint8Array(5 * 1024 * 1024);
          // MP4 free box or WebM Void with a four-byte size field.
          padding.set(options.type === 'video/mp4' ? [0, 80, 0, 0, 102, 114, 101, 101] : [236, 16, 79, 255, 251]);
          parts = [...parts, padding];
        }
        super(parts, name, options);
      }
    };
  });
  await openCamera(page);
  const id = (name: string) => page.getByTestId('camera-' + name);
  await id('mode-video').click();
  await id('sound').click();
  await id('shutter').click();
  await expect(id('recording')).toContainText(/00:2[1-9] \/ 05:00/, { timeout: 30000 });
  await id('shutter').click();
  await expect(id('clip')).toBeVisible();
  await id('input').fill('Long video');
  const parts: number[] = [];
  page.on('request', r => { if (r.method() === 'PUT' && r.url().includes('/photos/video/')) parts.push(r.postDataBuffer()?.length ?? 0); });
  const saved = uploaded(page);
  await id('save').click();
  const photo = await saved;
  expect(photo.durationMs).toBeGreaterThan(20000);
  expect(parts.length).toBeGreaterThan(1);
  const original = await page.request.get(photo.urls.original, { headers: { Range: 'bytes=0-1' } });
  expect(original.status()).toBe(206);
  expect(Number(original.headers()['content-range'].split('/')[1])).toBeGreaterThan(4 * 1024 * 1024);
});

test('iPhone shell shows camera permission steps in Settings', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: navigator.userAgent + ' ProTechOS-iPhone/1.2.3' });
    Object.defineProperty(navigator, 'mediaDevices', { value: {
      getUserMedia: async () => { throw new DOMException('Denied', 'NotAllowedError'); },
    } });
  });
  await openCamera(page);
  await expect(page.getByTestId('in-app-camera')).toContainText('iPhone Settings');
  await page.getByTestId('camera-access').click();
  const help = page.getByTestId('camera-access-help');
  await expect(help).toContainText('Privacy & Security');
  await expect(help).not.toContainText(/Safari|browser|Home Screen/i);
  await help.getByRole('button', { name: 'Close permissions' }).click();
  await expect(help).toBeHidden();
});

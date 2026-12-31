import { expect } from '@playwright/test';
import { test } from './project-note-fixture';
import { login } from './login';

test.use({ serviceWorkers: 'block' });

test('report microphone shows provisional speech, flushes a correction and recovers an interrupted tail', async ({page, job}) => {
  await login(page, 'pm@e2e.test');
  // The real worklet receives only a synthetic signal. No provider calls.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: { getUserMedia: async () => {
      const context = new AudioContext();
      void context.resume();
      const dest = context.createMediaStreamDestination();
      const tone = context.createOscillator();
      tone.connect(dest);
      tone.start();
      return dest.stream;
    } } });
  });
  await page.route('**/field-reports/voice/status', r => r.fulfill({ json: { transcription: true, formatting: true } }));
  await page.route('**/field-reports/voice/token', r => r.fulfill({ json: { token: 'test-token' } }));
  let uploads = 0, streams = 0;
  await page.route('**/field-reports/voice/transcribe', r => {
    uploads++;
    return r.fulfill({ json: { transcript: 'Return with brackets.' } });
  });
  await page.routeWebSocket('wss://api.deepgram.com/v1/listen*', ws => {
    const index = ++streams;
    let count = 0;
    const result = (transcript: string, is_final: boolean) => ws.send(JSON.stringify({
      type: 'Results', start: 0, duration: 0.04, is_final,
      channel: { alternatives: [{ transcript }] },
    }));
    ws.onMessage(data => {
      if (typeof data === 'string') {
        result('Mounted the TV.', true);
        ws.send(JSON.stringify({ type: 'Metadata' }));
      } else if (++count === 1) {
        if (index === 1) result('Mount', false);
        else result('Tested the TV.', true);
      } else if (index === 2 && count === 3) void ws.close({ code: 1000 });
    });
  });

  await page.goto('/jobs/field-reports?projectId=' + job.projectId);
  const notes = page.getByLabel('Report notes', { exact: true });
  const mic = page.getByTestId('record-field-report'), stop = page.getByTestId('stop-field-recording');
  await expect(mic).toHaveAccessibleName(/Deepgram/);
  await notes.fill('Living room.');
  await mic.click();
  await expect(notes).toHaveValue('Living room.\nMount');
  await stop.click();
  await expect(notes).toHaveValue('Living room.\nMounted the TV.');
  await expect(notes).toBeEditable();
  expect(uploads).toBe(0);
  await mic.click();
  await expect(page.getByText(/Stop to transcribe/i)).toBeVisible();
  await stop.click();
  await expect(notes).toHaveValue('Living room.\nMounted the TV.\nTested the TV.\nReturn with brackets.');
  await expect(page.getByTestId('review-field-report')).toBeVisible();
  expect(streams).toBe(2);
  expect(uploads).toBe(1);
});

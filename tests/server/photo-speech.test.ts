import { afterEach, expect, it, vi } from 'vitest';
import { startDictation } from '@/pages/photos/dictationSession';
import { formatPhotoSpeech, speechParams } from '@shared/photoSpeech';

it('shares the Nova-3 model and AV keyterms between live and recorded dictation', () => {
  const params = speechParams();
  expect(params.get('model')).toBe('nova-3');
  expect(params.getAll('keyterm')).toEqual(expect.arrayContaining(['Lutron', 'Sonos', 'Control4', 'HDMI', 'Cat6']));
});

it('formats common AV terms without replacing ordinary numbers or words', () => {
  expect(formatPhotoSpeech('Mount the t v. Run H D M I and cat six cable.')).toBe('Mount the TV. Run HDMI and Cat6 cable.');
  expect(formatPhotoSpeech('Control four remote in the a v rack, cat 6 a jack')).toBe('Control4 remote in the AV rack, Cat6A jack');
  expect(formatPhotoSpeech('Use the keypad to control four speakers, not six.')).toBe('Use the keypad to control four speakers, not six.');
  expect(formatPhotoSpeech('Check the cat six times.')).toBe('Check the cat six times.');
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function safariSession() {
  vi.useFakeTimers();
  class Speech {
    onresult?: (event: unknown) => void;
    onerror?: (event: { error: string }) => void;
    start() {}
    stop() {}
    abort() {}
  }
  const speech = new Speech();
  vi.stubGlobal('window', { setTimeout, webkitSpeechRecognition: class { constructor() { return speech; } } });
  const controller = new AbortController();
  const append = vi.fn();
  const status = vi.fn();
  const finish = vi.fn((_message?: string) => controller.abort());
  const stop = startDictation({ signal: controller.signal, append, status, finish });
  const result = (...phrases: [string, boolean][]) => speech.onresult?.({
    results: phrases.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })),
  });
  return { result, append, status, finish, stop, speech, controller };
}

it('commits final phrases only once and recovers the last interim words on a stalled stop', () => {
  const { result, append, status, stop, finish } = safariSession();
  result(['Run', true], ['h d', false]);
  result(['Run', true], ['h d m i', false]);
  expect(status).toHaveBeenLastCalledWith(expect.stringContaining('h d m i'));
  stop();
  vi.advanceTimersByTime(4100);
  expect(append.mock.calls).toEqual([['Run'], ['HDMI']]);
  expect(finish).toHaveBeenCalledOnce();
});

it('keeps the visible preview on a recognition error but discards it on cancellation', () => {
  const interrupted = safariSession();
  interrupted.result(['Cat six cable', false]);
  interrupted.speech.onerror?.({ error: 'network' });
  expect(interrupted.append).toHaveBeenCalledWith('Cat6 cable');
  const cancelled = safariSession();
  cancelled.result(['Another note', false]);
  cancelled.controller.abort();
  vi.advanceTimersByTime(70000);
  expect(cancelled.append).not.toHaveBeenCalled();
});

it('ends silent browser sessions with an explanation', () => {
  const { finish } = safariSession();
  vi.advanceTimersByTime(9500);
  expect(finish).toHaveBeenCalledWith(expect.stringContaining('No speech'));
});

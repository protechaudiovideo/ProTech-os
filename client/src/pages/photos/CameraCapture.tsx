import { isIPhoneApp } from '@/lib/iphone-app';
import { useEffect, useRef, useState } from 'react';
import { CameraOff, LoaderCircle, Mic, MicOff, SwitchCamera, X } from 'lucide-react';
import { PHOTO_SIZES, VIDEO_MAX_BYTES, VIDEO_SECONDS as SECONDS, VIDEO_TYPES } from '@shared/photos';
import { acquireMicrophone, openCameraDevices } from './cameraDevices';
import { CameraAccess } from './CameraAccess';
import { Segmented } from '@/components/ds/segmented';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { scaled, toJpeg } from './prepare';

export interface CameraShot {
  file: File;
  poster?: Blob;
  durationMs?: number;
}

interface CameraProps {
  paused: boolean;
  label: string;
  onClose: () => void;
  onFallback: () => void;
  onCapture: (shot: CameraShot) => void;
}

const clock = (seconds: number) => [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
const release = (stream: MediaStream | null | undefined) => stream?.getTracks().forEach(track => track.stop());

function cameraError(error: unknown) {
  const name = (error as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return isIPhoneApp()
    ? 'Allow camera access for ProTech OS in iPhone Settings, then try again.'
    : 'Allow camera access in your browser’s site settings, then try again.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'This camera is unavailable. Try the other camera or use the device camera.';
  if (name === 'NotReadableError') return 'Close any other apps using the camera, then try again.';
  return 'Could not open the camera. Try again or use the device camera.';
}

/** Snapshot the actual frame, independent of the preview's CSS size and orientation. */
async function snapshot(video: HTMLVideoElement, poster = false) {
  if (!video.videoWidth || video.readyState < 2) throw new Error('The camera isn’t ready yet.');
  const frame = scaled(video, video.videoWidth, video.videoHeight, poster ? 800 : PHOTO_SIZES.original);
  const image = await toJpeg(frame, poster ? 0.74 : 0.94);
  if (!poster || image.size <= 180_000) return image;
  return toJpeg(scaled(frame, frame.width, frame.height, 480), 0.65);
}

function recordingFormat() {
  if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return undefined;
  return VIDEO_TYPES.find(type => MediaRecorder.isTypeSupported(type));
}

function recordClip(recorder: MediaRecorder, signal: AbortSignal, tick: (elapsed: number, bytes: number) => void) {
  return new Promise<{ file: File; durationMs: number }>((resolve, reject) => {
    const chunks: Blob[] = [];
    const started = Date.now();
    const type = recorder.mimeType.split(';')[0].trim().toLowerCase();
    let bytes = 0;
    const stop = () => { if (recorder.state === 'recording') recorder.stop(); };
    recorder.ondataavailable = ({ data }) => {
      bytes += data.size;
      if (data.size) chunks.push(data);
      if (bytes >= VIDEO_MAX_BYTES - 2 * 1024 * 1024) stop();
    };
    recorder.onerror = () => reject(new Error('Could not record video. Try a new clip.'));
    recorder.onstop = () => {
      if (!bytes) return reject(new Error('The recording was empty. Try again.'));
      if (bytes > VIDEO_MAX_BYTES) return reject(new Error('This clip is too large to upload. Try a shorter recording.'));
      const file = new File(chunks, `VID_${started}.${type === 'video/mp4' ? 'mp4' : 'webm'}`, { type, lastModified: started });
      resolve({ file, durationMs: Math.max(1, Math.min(SECONDS * 1000, Date.now() - started)) });
    };
    recorder.start(500);
    tick(0, 0);
    const timer = window.setInterval(() => tick(Math.min(SECONDS, Math.floor((Date.now() - started) / 1000)), bytes), 250);
    const limit = window.setTimeout(stop, SECONDS * 1000);
    signal.addEventListener('abort', stop, { once: true });
    const cleanup = () => {
      clearInterval(timer);
      clearTimeout(limit);
      signal.removeEventListener('abort', stop);
    };
    recorder.addEventListener('stop', cleanup, { once: true });
    recorder.addEventListener('error', cleanup, { once: true });
  });
}

export function CameraCapture({ paused, label, onClose, onFallback, onCapture }: CameraProps) {
  const session = useRef<ReturnType<typeof openCameraDevices> | null>(null);
  const [almostFull, setAlmostFull] = useState(false);
  const preview = useRef<HTMLVideoElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const attempt = useRef<AbortController | null>(null);
  const [mode, setMode] = useState<'photo' | 'video'>('photo');
  const [front, setFront] = useState(false);
  const [retry, setRetry] = useState(0);
  const [ready, setReady] = useState(false);
  const [hidden, setHidden] = useState(document.hidden);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [sound, setSound] = useState(true);
  const [busy, setBusy] = useState(false);
  const [elapsed, setElapsed] = useState<number | null>(null);
  const recording = elapsed !== null;
  const movie = mode === 'video';
  const format = recordingFormat();

  useEffect(() => {
    const owner = openCameraDevices();
    session.current = owner;
    const visibility = () => {
      if (document.hidden) {
        // Finalize an active recording, but discard a pending mic permission request.
        if (recorder.current?.state === 'recording') recorder.current.stop();
        else if (recorder.current === null) attempt.current?.abort();
        // iOS can suspend JavaScript before React has a chance to clean up.
        release(recorder.current?.stream);
        release(preview.current?.srcObject as MediaStream | null);
      }
      setHidden(document.hidden);
    };
    document.addEventListener('visibilitychange', visibility);
    return () => {
      owner.close();
      session.current = null;
      document.removeEventListener('visibilitychange', visibility);
      attempt.current?.abort();
    };
  }, []);

  useEffect(() => {
    // Stop the active preview while reviewing a capture.
    if (paused) return;
    const video = preview.current!;
    const controller = new AbortController();
    let stream: MediaStream | null = null;
    let disposed = false;
    const interrupted = () => {
      if (disposed) return;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      setReady(false);
      setError('The camera stopped. Try opening it again.');
    };
    setReady(false);
    setError('');
    if (hidden) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(isIPhoneApp() ? 'Use your iPhone camera to take a photo.' : 'In-app capture isn’t available in this browser. Use your device camera to take a photo.');
      return;
    }
    const open = async () => {
      try {
        const source = await session.current!.devices.preview(front, movie, controller.signal);
        if (disposed || document.hidden) { release(source); return; }
        stream = source;
        source.getVideoTracks()[0]?.addEventListener('ended', interrupted);
        video.srcObject = source;
        await video.play();
        if (!disposed && source.active) setReady(true);
      } catch (err) {
        release(stream);
        if (!disposed) setError(cameraError(err));
      }
    };
    // Avoid opening two streams when React immediately remounts a development effect.
    queueMicrotask(() => { if (!disposed) void open(); });
    return () => {
      controller.abort();
      disposed = true;
      release(stream);
      video.srcObject = null;
    };
  }, [front, movie, retry, hidden, paused]);

  const shoot = async () => {
    if (recorder.current?.state === 'recording') { recorder.current.stop(); return; }
    const video = preview.current;
    if (!ready || attempt.current || !video?.srcObject) return;
    const source = video.srcObject as MediaStream;
    const controller = new AbortController();
    attempt.current = controller;
    const { signal } = controller;
    setBusy(true);
    setNotice('');
    let microphone: MediaStream | null = null;
    try {
      let shot: CameraShot;
      if (movie && format) {
        if (sound) {
          try { microphone = await acquireMicrophone(); }
          catch { if (!signal.aborted) setSound(false); }
        }
        if (signal.aborted) return;
        signal.addEventListener('abort', () => release(microphone), { once: true });
        const poster = await snapshot(video, true);
        if (signal.aborted) return;
        const stream = new MediaStream([...source.getVideoTracks(), ...(microphone?.getAudioTracks() ?? [])]);
        const active = new MediaRecorder(stream, { mimeType: format, videoBitsPerSecond: 1_100_000, audioBitsPerSecond: 64_000 });
        recorder.current = active;
        shot = { poster, ...await recordClip(active, signal, (seconds, bytes) => {
          setElapsed(seconds);
          setAlmostFull(bytes >= VIDEO_MAX_BYTES * 0.9);
        }) };
      } else {
        const time = Date.now();
        const blob = await snapshot(video);
        shot = { file: new File([blob], `IMG_${time}.jpg`, { type: 'image/jpeg', lastModified: time }) };
      }
      if (!signal.aborted) onCapture(shot);
    } catch (err) {
      if (!signal.aborted) setNotice(err instanceof Error && !(err instanceof DOMException) ? err.message : 'Capture failed. Try again.');
    } finally {
      release(microphone);
      recorder.current = null;
      attempt.current = null;
      setBusy(false);
      setElapsed(null);
    }
  };

  if (paused) return null;
  const status = notice || (movie && !format ? 'Video recording isn’t supported here. Switch to Photo.' :
    movie && recording && almostFull ? 'Almost at the size limit' :
    movie && !recording ? (sound ? '' : 'Sound off · ') + 'Up to 5 min or 64 MB' :
    movie && !sound ? 'Video without sound' : '');
  return (
    <div className="flex size-full min-h-0 select-none flex-col bg-black text-white"
      style={{ padding: '0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)' }}>
      <header className="top-row grid grid-cols-[44px_1fr_44px] gap-3 px-4">
        <Button surface="camera-tool" type="button" tabIndex={0} aria-label="Close camera" data-testid="camera-close" disabled={recording} onClick={onClose}><X /></Button>
        {recording
          ? <div role="status" aria-label="Recording video" data-testid="camera-recording" className="mx-auto flex items-center gap-2 rounded-full bg-red-600 px-3 py-1.5 text-sm font-semibold tabular-nums">
            <span className="size-2 rounded-full bg-white" />{clock(elapsed)} / {clock(SECONDS)}
          </div>
          : <div className="truncate text-center text-[15px] font-semibold">{label}</div>}
        <Button surface="camera-tool" type="button" tabIndex={0} disabled={busy} onClick={() => { setFront(!front); setNotice(''); }}
          aria-label={front ? 'Use rear camera' : 'Use front camera'} data-testid="camera-switch"><SwitchCamera /></Button>
      </header>

      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        <video ref={preview} autoPlay playsInline muted aria-label="Live camera preview" data-testid="camera-live" data-ready={ready}
          className={cn('absolute inset-0 size-full object-contain', front && '-scale-x-100')} />
        {error ? (
          <div className="relative flex max-h-full max-w-sm flex-col items-center gap-3 overflow-y-auto px-6 py-3 text-center">
            <CameraOff className="size-8 text-white/60" />
            <p role="alert" className="text-[15px] text-white/85">{error}</p>
            <Button type="button" onClick={() => setRetry(retry + 1)}>Try again</Button>
            <Button type="button" variant="outline" className="dark" onClick={onFallback} data-testid="camera-fallback">Use device camera</Button>
          </div>
        ) : !ready && (
          <div role="status" className="relative flex flex-col items-center gap-3 text-sm text-white/75"><LoaderCircle className="size-6 animate-spin" />Opening camera…</div>
        )}
        {ready && status && <p role="status" className="absolute bottom-2 rounded-full bg-black/75 px-4 py-2 text-center text-sm">{status}</p>}
      </div>

      <footer className="mx-auto w-full max-w-sm px-5 pb-4 pt-1">
        <div className="dark flex justify-center pb-2">
          <Segmented<'photo' | 'video'>
            aria-label="Capture mode"
            value={mode}
            fill={false}
            onChange={value => { setMode(value); setNotice(''); }}
            options={[
              { value: 'photo', label: 'Photo', disabled: busy, testId: 'camera-mode-photo', tabIndex: 0 },
              { value: 'video', label: 'Video', disabled: busy, testId: 'camera-mode-video', tabIndex: 0 },
            ]}
          />
        </div>
        <div className="grid grid-cols-[1fr_auto_1fr] items-center justify-items-center">
          <div>
            {movie && <Button surface="camera-tool" type="button" tabIndex={0} aria-label="Record sound" aria-pressed={sound} disabled={busy}
              onClick={() => setSound(!sound)} data-testid="camera-sound">{sound ? <Mic /> : <MicOff />}</Button>}
          </div>
          <button type="button" tabIndex={0} onClick={shoot} disabled={!ready || (busy && !recording) || (movie && !format)}
            className="flex size-[76px] items-center justify-center rounded-full border-4 border-white active:scale-95 disabled:opacity-40"
            aria-label={recording ? 'Stop recording' : movie ? 'Record video' : 'Take photo'} data-testid="camera-shutter">
            {busy && !recording ? <LoaderCircle className="size-7 animate-spin" />
              : <span className={cn('transition-all', movie ? 'bg-red-500' : 'bg-white', recording ? 'size-7 rounded-md' : 'size-[62px] rounded-full')} />}
          </button>
          <CameraAccess disabled={busy} />
        </div>
      </footer>
    </div>
  );
}

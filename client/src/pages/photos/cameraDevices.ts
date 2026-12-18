// A session lasts only while the in-app camera (including review) is open.
// Disabled source tracks give the next shot or note a reusable device without
// capturing frames or sound in between. Consumers always stop their own clones.
class CameraDevices {
  private camera?: MediaStreamTrack;
  private microphone?: MediaStreamTrack;
  private front = false;
  private revision = 0;

  release = () => {
    this.revision++;
    this.camera?.stop();
    this.microphone?.stop();
    this.camera = this.microphone = undefined;
  };

  async preview(front: boolean, movie: boolean, signal: AbortSignal) {
    const revision = this.revision;
    const size = { width: { ideal: movie ? 1280 : 2560 }, height: { ideal: movie ? 720 : 1920 } };
    if (this.camera && this.front === front && this.camera.readyState === 'live' && !this.camera.muted) {
      // WebKit can keep the same lens while switching between Photo and Video.
      try { await this.camera.applyConstraints(size); } catch { /* Keep the existing resolution. */ }
    } else {
      this.camera?.stop();
      this.camera = undefined;
      const source = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: front ? { exact: 'user' } : { ideal: 'environment' }, ...size }, audio: false,
      });
      const track = source.getVideoTracks()[0];
      if (signal.aborted || this.revision !== revision || document.hidden) {
        track.stop();
        throw new DOMException('Closed', 'AbortError');
      }
      this.front = front;
      this.camera = track;
      track.enabled = false;
    }
    if (signal.aborted || this.revision !== revision || !this.camera) throw new DOMException('Closed', 'AbortError');
    const clone = this.camera.clone();
    clone.enabled = true;
    return new MediaStream([clone]);
  }

  async audio() {
    const revision = this.revision;
    if (!this.microphone || this.microphone.readyState !== 'live' || this.microphone.muted) {
      this.microphone?.stop();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const track = stream.getAudioTracks()[0];
      if (document.hidden || this.revision !== revision) {
        track.stop();
        throw new DOMException('Closed', 'AbortError');
      }
      this.microphone?.stop();
      this.microphone = track;
      track.enabled = false;
    }
    const clone = this.microphone.clone();
    clone.enabled = true;
    return new MediaStream([clone]);
  }
}

let current: CameraDevices | undefined;

export function openCameraDevices() {
  const devices = new CameraDevices();
  current = devices;
  const visibility = () => { if (document.hidden) devices.release(); };
  document.addEventListener('visibilitychange', visibility);
  window.addEventListener('pagehide', devices.release);
  return {
    devices,
    close() {
      if (current === devices) current = undefined;
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', devices.release);
      devices.release();
    },
  };
}

// Markup outside of camera review does not keep a device session open.
export const acquireMicrophone = () => current ? current.audio() : navigator.mediaDevices.getUserMedia({ audio: true });

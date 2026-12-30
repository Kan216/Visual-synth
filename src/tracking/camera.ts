export type CameraProblem = 'denied' | 'missing' | 'busy' | 'insecure' | 'unknown';

export class CameraError extends Error {
  constructor(readonly problem: CameraProblem) {
    super(`Camera unavailable: ${problem}`);
  }
}

/** The front camera. Frames stay in memory on this device; nothing is stored or sent. */
export class Camera {
  readonly video: HTMLVideoElement;
  private stream: MediaStream | null = null;
  /** Called if the camera stops by itself, for example when another app takes it. */
  onLost: () => void = () => {};

  constructor() {
    this.video = document.createElement('video');
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
  }

  async start(): Promise<void> {
    if (this.active) return;
    if (!navigator.mediaDevices?.getUserMedia) throw new CameraError('insecure');
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: 'user',
          // The model works at 224 px, so more pixels only add delay. More
          // frames per second, though, directly shortens it.
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 60, min: 15 },
          // Without this, some browsers crop the picture to match the size
          // above, which narrows the space the hands can move in.
          resizeMode: { ideal: 'none' },
        } as MediaTrackConstraints,
      });
    } catch (e) {
      throw new CameraError(problemFrom(e));
    }
    for (const track of this.stream.getVideoTracks()) {
      track.addEventListener('ended', () => {
        if (this.stream) this.onLost();
      });
    }
    this.video.srcObject = this.stream;
    try {
      await this.video.play();
    } catch {
      this.stop();
      throw new CameraError('unknown');
    }
  }

  stop(): void {
    const stream = this.stream;
    this.stream = null;
    stream?.getTracks().forEach((t) => t.stop());
    this.video.srcObject = null;
  }

  /** Pictures shown so far, for the diagnostics readout. In a dark room there are fewer per second. */
  get pictures(): number {
    return this.video.getVideoPlaybackQuality?.().totalVideoFrames ?? 0;
  }

  get active(): boolean {
    return this.stream?.getVideoTracks()[0]?.readyState === 'live';
  }
}

function problemFrom(e: unknown): CameraProblem {
  switch (e instanceof DOMException ? e.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'denied';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'missing';
    case 'NotReadableError':
    case 'AbortError':
      return 'busy';
    default:
      return 'unknown';
  }
}

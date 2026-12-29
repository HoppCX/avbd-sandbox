// Pictures and videos of the canvas, handed to the browser as downloads.

/** H.264 plays everywhere. Its encoders take even sizes only, up to about 4K. */
const MP4 = 'video/mp4;codecs=avc1.640033';
const FORMATS = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];
/** Bits per pixel and second: enough for flat paper with fine lines on it, and bounds for tiny and huge windows. */
const BITS_PER_PIXEL = 8;
const BITS: readonly [number, number] = [8e6, 40e6];

export function formatFor(width: number, height: number, supported: (format: string) => boolean): string | undefined {
  const plain = width % 2 === 0 && height % 2 === 0 && Math.max(width, height) <= 4096;
  return (plain ? [MP4, ...FORMATS] : FORMATS).find(supported);
}

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // The browser needs the address a little longer than the click.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/**
 * Hands over a picture or a film. A phone has no folder for downloads that anybody finds, so there its own menu asks where to put it; true if that
 * has been answered, one way or the other.
 */
export async function handOver(blob: Blob, name: string): Promise<boolean> {
  const files = [new File([blob], name, { type: blob.type })];
  if (window.matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files })) {
    try {
      await navigator.share({ files });
      return true;
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return true;
      // Too long after the tap, for example. Then as everywhere else.
    }
  }
  download(blob, name);
  return false;
}

/** "avbd-card-tower-20250131-142530" */
export function fileName(scene: string, at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `avbd-${scene}-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
}

export class Recorder {
  private recorder: MediaRecorder | null = null;
  private startedAt = 0;
  private lock: WakeLockSentinel | null = null;

  constructor() {
    // Browsers take the lock away from a page that is not seen, and do not give it back.
    document.addEventListener('visibilitychange', () => void this.stayAwake());
  }

  /** A film goes on without a touch, and the screen must not go dark in the middle of it. At any other time that is for the phone to decide. */
  private async stayAwake(): Promise<void> {
    if (!this.recorder || document.visibilityState !== 'visible') return;
    // Refused when the battery is low.
    const lock = await navigator.wakeLock?.request('screen').catch(() => null);
    if (!this.recorder) void lock?.release();
    else this.lock = lock ?? null;
  }

  /** Seconds since start, or null when idle. */
  get seconds(): number | null { return this.recorder ? (performance.now() - this.startedAt) / 1000 : null; }

  /** Returns false when the browser cannot record a canvas. `done` receives the finished video, or null if it has no pictures, and its file extension. */
  start(canvas: HTMLCanvasElement, done: (video: Blob | null, extension: string) => void): boolean {
    if (this.recorder) return true;
    const mimeType = typeof MediaRecorder === 'undefined' ? undefined : formatFor(canvas.width, canvas.height, (f) => MediaRecorder.isTypeSupported(f));
    if (!mimeType) return false;
    let stream: MediaStream, recorder: MediaRecorder;
    try {
      stream = canvas.captureStream(60);
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: Math.min(BITS[1], Math.max(BITS[0], canvas.width * canvas.height * BITS_PER_PIXEL)) });
    } catch {
      return false; // not every browser can film a canvas that WebGPU draws on
    }
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      done(chunks.length > 0 ? new Blob(chunks, { type: mimeType }) : null, mimeType.startsWith('video/mp4') ? 'mp4' : 'webm');
    };
    // An encoder may give up, for example when the window has been resized. What there is by then is still a film.
    recorder.onerror = () => this.stop();
    recorder.start(1000);
    this.recorder = recorder;
    this.startedAt = performance.now();
    void this.stayAwake();
    return true;
  }

  /** H.264 keeps the size of its first picture, so the film ends here. The others adapt. */
  resized(): void { if (this.recorder?.mimeType.startsWith('video/mp4')) this.stop(); }

  stop(): void {
    const { recorder } = this;
    this.recorder = null;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
    void this.lock?.release();
    this.lock = null;
  }
}

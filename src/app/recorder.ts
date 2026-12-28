// Pictures and videos of the canvas, handed to the browser as downloads.

const FORMATS = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm', 'video/mp4'];

export function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // The browser needs the address a little longer than the click.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** "avbd-card-tower-20250131-142530" */
export function fileName(scene: string, at: Date): string {
  const two = (n: number): string => String(n).padStart(2, '0');
  return `avbd-${scene}-${at.getFullYear()}${two(at.getMonth() + 1)}${two(at.getDate())}-${two(at.getHours())}${two(at.getMinutes())}${two(at.getSeconds())}`;
}

export class Recorder {
  private recorder: MediaRecorder | null = null;
  private startedAt = 0;

  /** Seconds since start, or null when idle. */
  get seconds(): number | null { return this.recorder ? (performance.now() - this.startedAt) / 1000 : null; }

  /** Returns false when the browser cannot record a canvas. `done` receives the finished video, or null if it has no pictures, and its file extension. */
  start(canvas: HTMLCanvasElement, done: (video: Blob | null, extension: string) => void): boolean {
    if (this.recorder) return true;
    const mimeType = typeof MediaRecorder === 'undefined' ? undefined : FORMATS.find((f) => MediaRecorder.isTypeSupported(f));
    if (!mimeType) return false;
    let stream: MediaStream, recorder: MediaRecorder;
    try {
      stream = canvas.captureStream(60);
      recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 16_000_000 });
    } catch {
      return false; // not every browser can film a canvas that WebGPU draws on
    }
    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
    recorder.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      done(chunks.length > 0 ? new Blob(chunks, { type: mimeType }) : null, mimeType.startsWith('video/mp4') ? 'mp4' : 'webm');
    };
    recorder.start(1000);
    this.recorder = recorder;
    this.startedAt = performance.now();
    return true;
  }

  stop(): void {
    this.recorder?.stop();
    this.recorder = null;
  }
}

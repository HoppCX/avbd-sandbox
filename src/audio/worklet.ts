// The part that runs on the audio thread. Loaded by sound.ts.
import { Synth } from './synth.ts';
import type { Strike } from './timbres.ts';

export type Message = { strikes: readonly Strike[]; rumble: number } | { volume: number };

/** The scope of a worklet is in no TypeScript library. */
declare const sampleRate: number;
declare function registerProcessor(name: string, processor: new () => AudioWorkletProcessorBase): void;
interface AudioWorkletProcessorBase { readonly port: MessagePort; process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean }
declare const AudioWorkletProcessor: new () => { readonly port: MessagePort };

registerProcessor('plate-synth', class extends AudioWorkletProcessor {
  private readonly synth = new Synth(sampleRate);

  constructor() {
    super();
    this.port.onmessage = ({ data }: MessageEvent<Message>) => {
      if ('volume' in data) return this.synth.setVolume(data.volume);
      for (const s of data.strikes) this.synth.strike(s);
      if (data.rumble > 0) this.synth.rumble(data.rumble);
    };
  }

  process(_: Float32Array[][], [output]: Float32Array[][]): boolean {
    const [left, right] = output ?? [];
    if (left) this.synth.render(left, right ?? left);
    return true;
  }
});

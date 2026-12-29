// Two worlds in one picture, each on its side of a divider. Both are drawn one after the other with the same transient buffers and into the same
// targets, everything limited to their part of it. So the second world costs time, but next to no memory: a second set of uniforms and bind groups.
import { B, FRAGMENT, Source, VERTEX, drawing, group, groupLayout, type Drawing } from './gpu.ts';
import { renderWgsl } from './modules.ts';
import { HALO, drawTitles, type SplitTitles } from './split-titles.ts';
import { THEMES } from './theme.ts';
import type { ThemeName } from './types.ts';

/** What the picture shows of two worlds. */
export interface Split {
  /** Where the divider stands, 0..1 from the left edge. */
  at: number;
  /** Names and readings to draw into the picture, for films and stills. The page has its own. */
  titles: SplitTitles | null;
}

/** Columns of pixels, from `x` on. */
export interface Strip { x: number; width: number }
export interface Part {
  /** What the finished picture shows of this world. */
  own: Strip;
  /** The same with a margin, for the passes that look at the surroundings of a pixel. */
  work: Strip;
}

/**
 * Pixels beyond the divider that light on this side can depend on: the reach of the occlusion (ao.wgsl) and of the filters after it. With them
 * every side of the picture is what the whole picture of that world would be.
 */
const MARGIN = 128;

/** The parts of a picture `width` pixels wide. */
export function splitParts(at: number, width: number): [Part, Part] {
  const middle = Math.min(width, Math.max(0, Math.round(at * width)));
  const part = (lo: number, hi: number): Part => {
    const from = Math.max(0, lo - MARGIN), to = Math.min(width, hi + MARGIN);
    return { own: { x: lo, width: hi - lo }, work: hi > lo ? { x: from, width: to - from } : { x: lo, width: 0 } };
  };
  return [part(0, middle), part(middle, width)];
}

const WORDS = 16;
const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/** The divider itself, and what else it takes that a single world does not. Exists only while two worlds are shown. */
export class SplitStage {
  /** The uniforms of the frame, for the second world. Copied over those of the first between the two. */
  readonly frame: GPUBuffer;
  private readonly uniform: GPUBuffer;
  private readonly lineGroup: GPUBindGroup;
  private readonly titleLayout: GPUBindGroupLayout;
  private readonly line: Drawing;
  private readonly title: Drawing;
  private titles: { key: string; texture: GPUTexture; group: GPUBindGroup } | null = null;

  constructor(private readonly device: GPUDevice, frameBytes: number, format: GPUTextureFormat) {
    const layout = groupLayout(device, 'split', VERTEX | FRAGMENT, [B.uniform]);
    this.titleLayout = groupLayout(device, 'split titles', VERTEX | FRAGMENT, [B.texture]);
    this.frame = device.createBuffer({ label: 'frame, second world', size: frameBytes, usage: GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
    this.uniform = device.createBuffer({ label: 'split', size: WORDS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.lineGroup = group(device, layout, [this.uniform]);
    const source = new Source(device, 'split', renderWgsl('split'));
    const over: GPUBlendComponent = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
    const pipeline = (vertex: string, fragment: string, bindGroupLayouts: GPUBindGroupLayout[]): Drawing => drawing(device, source, (module) => ({
      label: `split ${vertex}`, layout: device.createPipelineLayout({ bindGroupLayouts }), primitive: { topology: 'triangle-strip' },
      vertex: { module, entryPoint: vertex }, fragment: { module, entryPoint: fragment, targets: [{ format, blend: { color: over, alpha: over } }] },
    }));
    this.line = pipeline('line', 'lineColor', [layout]);
    this.title = pipeline('title', 'titleColor', [layout, this.titleLayout]);
  }

  needs(): Drawing[] { return [this.line, this.title]; }

  /** `density`: canvas pixels per CSS pixel. */
  draw(pass: GPURenderPassEncoder, split: Split, canvas: readonly [number, number], density: number, theme: ThemeName): void {
    const { ink, background } = THEMES[theme], [width, height] = canvas, { titles } = split;
    // Whole pixels of ink, the middle of which may lie between two.
    const stroke = Math.max(1, Math.round(1.5 * density)), centre = Math.round(split.at * width) + (stroke % 2) / 2;
    this.device.queue.writeBuffer(this.uniform, 0, new Float32Array([width, height, centre, stroke / 2, ...rgb(ink), 2.5 * density, ...rgb(background), Math.round(((titles?.top ?? HALO) - HALO) * density), (titles?.middle ?? 0) * density]));
    pass.setBindGroup(0, this.lineGroup);
    pass.setPipeline(this.line.pipeline);
    pass.draw(4);
    if (!titles) return;
    pass.setPipeline(this.title.pipeline);
    pass.setBindGroup(1, this.titleGroup(titles, density));
    pass.draw(4);
  }

  private titleGroup(titles: SplitTitles, density: number): GPUBindGroup {
    const { top: _, middle: __, ...drawn } = titles, key = JSON.stringify([drawn, density]);
    if (this.titles?.key !== key) {
      const { device } = this, picture = drawTitles(titles, density), size = [picture.width, picture.height];
      this.titles?.texture.destroy();
      const texture = device.createTexture({
        label: 'split titles', size, format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
      });
      device.queue.copyExternalImageToTexture({ source: picture }, { texture, premultipliedAlpha: true }, size);
      this.titles = { key, texture, group: group(device, this.titleLayout, [texture.createView()]) };
    }
    return this.titles.group;
  }

  destroy(): void {
    this.frame.destroy();
    this.uniform.destroy();
    this.titles?.texture.destroy();
  }
}

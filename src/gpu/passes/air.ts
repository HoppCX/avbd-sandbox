import type { SceneDesc } from '../../scene/types.ts';
import { AIR, airTriangles, windShader } from '../../sim/air.ts';
import type { WorldBuffers } from '../buffers.ts';
import { bind, computeLayout, kernel, lateWgsl, type Kernel } from '../kernel.ts';
import { PARAMS, Words } from '../layout.ts';

const TRIANGLE_WORDS = 8;

/** Wind and still air on the surfaces that feel them, before every substep. A scene without such surfaces has no such pass. */
export class AirPass {
  private constructor(
    private readonly buffers: WorldBuffers, private readonly press: Kernel, private readonly gather: Kernel,
    private readonly pressGroup: GPUBindGroup, private readonly gatherGroup: GPUBindGroup, private readonly vertices: number, private readonly owned: readonly GPUBuffer[],
  ) {}

  static create(device: GPUDevice, buffers: WorldBuffers, scene: SceneDesc): AirPass | null {
    const list = airTriangles(scene);
    if (list.length === 0) return null;
    buffers.paramWords.u[PARAMS.airTriangleCount] = list.length;
    buffers.uploadParams();

    const triangles = new Words(list.length * TRIANGLE_WORDS), around = new Map<number, number[]>();
    list.forEach(({ bodies, tears, held }, t) => {
      triangles.u.set(bodies, t * TRIANGLE_WORDS);
      triangles.f[t * TRIANGLE_WORDS + 3] = held;
      triangles.u.set(tears, t * TRIANGLE_WORDS + 4);
      for (const b of bodies) around.set(b, [...(around.get(b) ?? []), t]);
    });
    const heads: number[] = [around.size], entries: number[] = [], first = 1 + 2 * (around.size + 1);
    for (const [body, own] of around) {
      heads.push(body, first + entries.length);
      entries.push(...own);
    }
    heads.push(0, first + entries.length);

    const upload = (label: string, words: Uint32Array | Float32Array): GPUBuffer => {
      const buffer = device.createBuffer({ label, size: words.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      device.queue.writeBuffer(buffer, 0, words as Float32Array<ArrayBuffer>);
      return buffer;
    };
    const { params, poses, bodies, springs, velocities } = buffers;
    const sheet = upload('air.triangles', triangles.f), members = upload('air.members', Uint32Array.from([...heads, ...entries]));
    const pushes = device.createBuffer({ label: 'air.pushes', size: list.length * 16, usage: GPUBufferUsage.STORAGE });
    const pressLayout = computeLayout(device, 'air', ['uniform', 'read', 'read', 'read', 'read', 'read', 'rw']);
    const gatherLayout = computeLayout(device, 'air.gather', ['uniform', 'read', 'read', 'read', 'rw']);
    const defines = { WIND: windShader(), PRESSURE: AIR.pressure, FRICTION: AIR.friction };
    return new AirPass(
      buffers,
      kernel(device, { label: 'air.press', code: lateWgsl('air'), late: true, entryPoint: 'press', layouts: [pressLayout], defines }),
      kernel(device, { label: 'air.gather', code: lateWgsl('air_gather'), late: true, layouts: [gatherLayout] }),
      bind(device, pressLayout, [params, sheet, poses, bodies, springs, velocities, pushes], 'air'),
      bind(device, gatherLayout, [params, members, pushes, bodies, velocities], 'air.gather'),
      around.size, [sheet, members, pushes],
    );
  }

  needs(): Kernel[] { return [this.press, this.gather]; }

  /** Sets the clock of the gusts and lets the wind carry the air on by one tick. Both are words of the uniform, so the history knows them. */
  advance(tick: number, dt: number): void {
    const { f } = this.buffers.paramWords;
    f[PARAMS.time] = tick * dt;
    for (let c = 0; c < 3; c++) f[PARAMS.drift + c]! += f[PARAMS.wind + c]! * dt;
  }

  encode(pass: GPUComputePassEncoder): void {
    const { u, f } = this.buffers.paramWords;
    if (f[PARAMS.airDensity] === 0) return;
    pass.setPipeline(this.press.pipeline);
    pass.setBindGroup(0, this.pressGroup);
    pass.dispatchWorkgroups(Math.ceil(u[PARAMS.airTriangleCount]! / 64));
    pass.setPipeline(this.gather.pipeline);
    pass.setBindGroup(0, this.gatherGroup);
    pass.dispatchWorkgroups(Math.ceil(this.vertices / 64));
  }

  destroy(): void { for (const b of this.owned) b.destroy(); }
}

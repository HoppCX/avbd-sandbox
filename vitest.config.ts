import { basename } from 'node:path';
import { defineConfig } from 'vitest/config';
import { BaseSequencer, type TestSpecification } from 'vitest/node';
import { playwright } from '@vitest/browser-playwright';
import seconds from './tests/gpu/seconds.json' with { type: 'json' };

/** Deals the files out to the shards by how long they take, longest first, each to the shard with the least to do. New files count as average. */
class ByDuration extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const known: Record<string, number> = seconds;
    const average = Object.values(known).reduce((sum, s) => sum + s, 0) / Object.values(known).length;
    const cost = (f: TestSpecification): number => known[basename(f.moduleId, '.test.ts')] ?? average;
    const shards = Array.from({ length: count }, () => ({ total: 0, files: [] as TestSpecification[] }));
    for (const file of [...files].sort((a, b) => cost(b) - cost(a) || (a.moduleId < b.moduleId ? -1 : 1))) {
      const least = shards.reduce((a, b) => (b.total < a.total ? b : a));
      least.files.push(file);
      least.total += cost(file);
    }
    return shards[index - 1]!.files;
  }
}

// Two suites:
//   unit: CPU-side code, runs in Node.
//   gpu:  runs inside a real browser with WebGPU. On machines without a GPU, Chromium falls back to SwiftShader.
export default defineConfig({
  test: {
    sequence: { sequencer: ByDuration },
    projects: [
      { test: { name: 'unit', environment: 'node', include: ['tests/unit/**/*.test.ts', 'tests/play/**/*.test.ts'], setupFiles: ['tests/setup.ts'], testTimeout: 60_000 } },
      {
        test: {
          name: 'gpu',
          include: ['tests/gpu/**/*.test.ts'],
          setupFiles: ['tests/setup.ts'],
          testTimeout: 180_000,
          hookTimeout: 60_000,
          fileParallelism: false,
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright({ launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan'] } }),
            instances: [{ browser: 'chromium' }],
          },
        },
      },
    ],
  },
});

import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Two suites:
//   unit: CPU-side code, runs in Node.
//   gpu:  runs inside a real browser with WebGPU. On machines without a GPU, Chromium falls back to SwiftShader.
export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', environment: 'node', include: ['tests/unit/**/*.test.ts'], testTimeout: 60_000 } },
      {
        test: {
          name: 'gpu',
          include: ['tests/gpu/**/*.test.ts'],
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

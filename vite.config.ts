import { defineConfig } from 'vitest/config';

// base './' keeps asset URLs relative so WebSite/ can be hosted under any sub-path.
export default defineConfig({
  base: './',
  build: { outDir: '../WebSite', emptyOutDir: true },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
});

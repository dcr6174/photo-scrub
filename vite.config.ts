import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { target: 'es2022', chunkSizeWarningLimit: 600 },
  test: { include: ['test/**/*.test.ts'] },
} as any);

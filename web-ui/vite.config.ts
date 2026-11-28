/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';
import { swPlugin } from './src/sw/buildPlugin';

export default defineConfig({
  plugins: [preact(), swPlugin()],
  build: {
    target: ['es2020', 'chrome109', 'safari16.4', 'firefox115'],
    outDir: 'dist',
  },
  server: {
    proxy: {
      '/api': 'http://localhost:8080',
      '/healthz': 'http://localhost:8080',
      '/ws': { target: 'ws://localhost:8080', ws: true },
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test-setup.ts'],
    // Several suites are CPU-bound (crypto, image pipeline, 1M-doc index pieces). 5 s is fine on an idle laptop and fails on a loaded CI
    // runner for no reason; a real hang still fails, just later.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

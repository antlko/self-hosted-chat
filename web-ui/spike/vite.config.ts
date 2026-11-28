import preact from '@preact/preset-vite';
import { defineConfig } from 'vite';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [preact()],
  resolve: { alias: { react: 'preact/compat', 'react-dom': 'preact/compat', 'react/jsx-runtime': 'preact/jsx-runtime' } },
  build: { outDir: 'dist', emptyOutDir: true, target: ['es2020', 'chrome109', 'safari16.4', 'firefox115'] },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Served under /explorer/ by scripts/serve.ts so all three apps and the lab share
 * one origin — LocalSliderAdapter's default target URL is
 * http://localhost:4700/target.
 */
export default defineConfig({
  base: '/explorer/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true },
  // @pie/core is a workspace package of TypeScript source, not a built artifact.
  // Vite must treat it as source to transform rather than pre-bundle it.
  optimizeDeps: { exclude: ['@pie/core', '@pie/ui'] },
});

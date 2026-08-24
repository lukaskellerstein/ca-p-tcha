import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/recaptcha3/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true },
  optimizeDeps: { exclude: ['@pie/core', '@pie/ui'] },
});

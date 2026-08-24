import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  base: '/gc-rotate/',
  plugins: [react()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: true },
  optimizeDeps: { exclude: ['@pie/core', '@pie/ui'] },
  // The GoCaptcha service is a separate process (services/gocaptcha). In dev
  // the app talks to it directly; when served from :4700 the shared origin
  // proxies /api/gocaptcha/* instead.
  server: {
    proxy: {
      '/api/gocaptcha': {
        target: 'http://127.0.0.1:4720',
        rewrite: (p) => p.replace(/^\/api\/gocaptcha/, '/api/v1/public'),
      },
    },
  },
});

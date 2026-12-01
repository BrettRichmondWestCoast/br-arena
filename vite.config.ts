import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths so the build can be hosted from any sub-path.
  base: './',
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  server: {
    host: true,
  },
});

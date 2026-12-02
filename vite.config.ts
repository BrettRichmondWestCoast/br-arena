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
    // `npm run dev` beside `npm run serve`: online play goes through to the game server.
    proxy: {
      '/online': 'http://localhost:8080',
      '/play': { target: 'ws://localhost:8080', ws: true },
    },
  },
});

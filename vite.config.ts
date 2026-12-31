import { defineConfig } from 'vite';

// Base './' keeps the built app portable (static hosting, sub-paths, file previews).
export default defineConfig({
  base: './',
  server: {
    port: 5173,
    strictPort: true,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2500,
  },
});

import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';

/** Builds the real-device connection check page into the Pages artifact. */
export default defineConfig({
  root: fileURLToPath(new URL('./connection-check/', import.meta.url)),
  base: './',
  build: {
    rollupOptions: {
      input: ['index.html', 'rear/index.html', 'face/index.html'].map((page) =>
        fileURLToPath(new URL(`./connection-check/${page}`, import.meta.url))
      )
    },
    outDir: fileURLToPath(new URL('./_site/connection-check/', import.meta.url)),
    emptyOutDir: true
  }
});

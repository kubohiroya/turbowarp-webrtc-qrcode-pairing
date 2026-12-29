import {fileURLToPath} from 'node:url';
import {defineConfig} from 'vite';

/** Builds the real-device connection check page into the Pages artifact. */
export default defineConfig({
  root: fileURLToPath(new URL('./connection-check/', import.meta.url)),
  base: './',
  build: {
    outDir: fileURLToPath(new URL('./_site/connection-check/', import.meta.url)),
    emptyOutDir: true
  }
});

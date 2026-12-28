import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

const shared = resolve(__dirname, 'src/shared');

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'src/main/docwerk.ts'),
        // Bundling ws breaks its optional native bufferutil/utf-8-validate
        // loading (bufferUtil.unmask is not a function at runtime).
        // electron-updater picks its platform updater with lazy require()s
        // and reads its own package data at run time; it ships in
        // node_modules like any production dependency.
        external: ['ws', 'bufferutil', 'utf-8-validate', 'electron-updater'],
      },
    },
    resolve: { alias: { '@shared': shared } },
  },
  preload: {
    build: {
      rollupOptions: { input: resolve(__dirname, 'src/docwerk/preload.ts') },
    },
    resolve: { alias: { '@shared': shared } },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: {
          docwerk: resolve(__dirname, 'src/renderer/docwerk/index.html'),
        },
      },
    },
    // The spellchecker's worker (spellcheckWorker.ts) code-splits, which
    // only module workers can.
    worker: { format: 'es' },
    resolve: { alias: { '@shared': shared } },
  },
});

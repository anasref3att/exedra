import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The relay embeds app/ and serves it as it is, so the build lands there:
// app/index.html plus app/assets/<name>-<hash>.(js|css). The server reads the
// filenames out of index.html, so hashing is fine.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: '../app',
    emptyOutDir: false,
    assetsDir: 'assets',
    sourcemap: false,
    target: 'es2020',
  },
});

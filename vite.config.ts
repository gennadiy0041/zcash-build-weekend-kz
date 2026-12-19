import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';

const { PORT = '8787' } = loadEnv('development', import.meta.dirname, 'PORT');
const api = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  root: 'src/web',
  publicDir: 'public',
  plugins: [react()],
  build: {
    outDir: '../../dist/web',
    emptyOutDir: true,
    target: 'es2022',
    // The largest part is the PDF library. It is loaded only when somebody asks for a report.
    chunkSizeWarningLimit: 1_200,
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': api, '/samples': api },
  },
});

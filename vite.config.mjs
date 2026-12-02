import { defineConfig } from 'vite';
import { viteCommonjs } from '@originjs/vite-plugin-commonjs';

export default defineConfig({
  base: './',
  plugins: [viteCommonjs()],
  optimizeDeps: {
    exclude: ['@cornerstonejs/dicom-image-loader'],
    include: ['dicom-parser'],
  },
  worker: { format: 'es' },
  build: { outDir: 'dist', target: 'esnext', chunkSizeWarningLimit: 8000 },
  server: { port: 5173, strictPort: true },
  // Solo para pruebas de la versión web: VISOR_ORTHANC=http://localhost:8042
  // expone ese servidor en /orthanc para evitar CORS en el navegador.
  preview: process.env.VISOR_ORTHANC
    ? { port: 4173, proxy: { '/orthanc': { target: process.env.VISOR_ORTHANC, changeOrigin: true, rewrite: (p) => p.replace(/^\/orthanc/, '') } } }
    : { port: 4173 },
});

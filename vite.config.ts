import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function stepFolderPlugin(): Plugin {
  const stepDir = path.resolve(__dirname, 'public', 'step-files');
  const distStepDir = path.resolve(__dirname, 'dist', 'step-files');

  const listStepFiles = () => {
    if (!fs.existsSync(stepDir)) return [];
    return fs
      .readdirSync(stepDir, { withFileTypes: true })
      .filter((d) => d.isFile() && /\.(step|stp)$/i.test(d.name))
      .map((d) => {
        const stat = fs.statSync(path.join(stepDir, d.name));
        return {
          name: d.name,
          url: `/step-files/${encodeURIComponent(d.name)}`,
          size: stat.size,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  return {
    name: 'step-folder-api',
    configureServer(server) {
      server.middlewares.use('/api/step-files', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ files: listStepFiles() }));
      });
    },
    configurePreviewServer(server) {
      server.middlewares.use('/api/step-files', (_req, res) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ files: listStepFiles() }));
      });
    },
    closeBundle() {
      // Keep dist/ lightweight for mobile & static hosting: ship pre-baked dist/models/*.s3dz, not raw 50MB STEP sources
      if (fs.existsSync(distStepDir)) {
        fs.rmSync(distStepDir, { recursive: true, force: true });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), stepFolderPlugin()],
  worker: {
    format: 'es',
  },
  assetsInclude: ['**/*.wasm', '**/*.s3dz'],
  server: {
    host: true,
    port: 5173,
    watch: {
      ignored: ['**/public/step-files/**', '**/public/models/**', '**/step-wasm/target/**'],
    },
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  preview: {
    host: true,
    port: 4173,
  },
});

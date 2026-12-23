import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import {
  handleDriveDownload,
  handleDriveStatus,
  handleDriveUpload,
  type NodeReq,
  type NodeRes,
} from './server/googleDrive';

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

  const attachMiddlewares = (middlewares: {
    use: (path: string, fn: (req: NodeReq, res: NodeRes) => void) => void;
  }) => {
    middlewares.use('/api/step-files', (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ files: listStepFiles() }));
    });
    middlewares.use('/api/drive/status', (req, res) => void handleDriveStatus(req, res));
    middlewares.use('/api/drive/upload', (req, res) => void handleDriveUpload(req, res));
    middlewares.use('/api/drive/download', (req, res) => void handleDriveDownload(req, res));
  };

  return {
    name: 'step-folder-api',
    configureServer(server) {
      attachMiddlewares(server.middlewares);
    },
    configurePreviewServer(server) {
      attachMiddlewares(server.middlewares);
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
  },
  preview: {
    host: true,
    port: 4173,
  },
});

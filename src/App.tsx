import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Box, FolderOpen, Sparkles, Zap } from 'lucide-react';
import { StepViewport } from './components/StepViewport';
import { Toolbar, type LocalStepFileEntry } from './components/Toolbar';
import { Sidebar } from './components/Sidebar';
import { DropOverlay } from './components/DropOverlay';
import { SAMPLE_STEPS } from './samples/sampleSteps';
import {
  decodePrebakedStepMesh,
  type PrebakedManifest,
  type PrebakedModelEntry,
} from './utils/stepMeshFormat';
import type {
  CameraPreset,
  DisplayMode,
  ParsedStepModel,
  ViewerSettings,
  WorkerParseRequest,
  WorkerResponse,
} from './types/step';

const DEFAULT_SETTINGS: ViewerSettings = {
  displayMode: 'shaded-edges',
  showGrid: true,
  showAxes: true,
  showBoundingBox: false,
  autoRotate: false,
  useStepColors: true,
  modelColor: '#94a3b8',
  edgeCreaseAngle: 22,
  tolerance: 0.25,
};

interface ActiveSource {
  displayName: string;
  fileSizeBytes: number;
  stepText: string;
}

export default function App() {
  const [model, setModel] = useState<ParsedStepModel | null>(null);
  const [settings, setSettings] = useState<ViewerSettings>(DEFAULT_SETTINGS);
  // Hide inspector by default on mobile so the 3D viewport gets full screen
  const [showSidebar, setShowSidebar] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 900 : true
  );
  const [isLoading, setIsLoading] = useState(false);
  const [loadingStage, setLoadingStage] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [prebakedModels, setPrebakedModels] = useState<PrebakedModelEntry[]>([]);
  const [localFiles, setLocalFiles] = useState<LocalStepFileEntry[]>([]);
  const [activeModelId, setActiveModelId] = useState<string | null>(null);
  const [copiedLink, setCopiedLink] = useState(false);
  const [cameraCommand, setCameraCommand] = useState<{
    preset: CameraPreset;
    seq: number;
  } | null>(null);

  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const activeSourceRef = useRef<ActiveSource | null>(null);
  const pendingMetaRef = useRef<{ displayName: string; fileSizeBytes: number } | null>(null);
  const dragCounterRef = useRef(0);
  const emptyFileInputRef = useRef<HTMLInputElement | null>(null);

  // Initialize Web Worker that runs our Rust WebAssembly STEP engine (for live STEP uploads)
  useEffect(() => {
    const worker = new Worker(new URL('./workers/stepWorker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (msg.id !== requestIdRef.current) return;

      if (msg.type === 'progress') {
        setLoadingStage(msg.stage);
      } else if (msg.type === 'result') {
        const metaInfo = pendingMetaRef.current ?? {
          displayName: 'model.step',
          fileSizeBytes: 0,
        };
        setModel({
          displayName: metaInfo.displayName,
          fileSizeBytes: metaInfo.fileSizeBytes,
          positions: msg.positions,
          normals: msg.normals,
          colors: msg.colors,
          indices: msg.indices,
          metadata: msg.metadata,
        });
        setIsLoading(false);
        setLoadingStage('');
        setErrorMsg(null);
      } else if (msg.type === 'error') {
        setIsLoading(false);
        setLoadingStage('');
        setErrorMsg(msg.message);
      }
    };

    worker.onerror = (err) => {
      setIsLoading(false);
      setLoadingStage('');
      setErrorMsg(`WebAssembly Worker error: ${err.message}`);
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, []);

  // Load pre-baked instant .s3dz model with live download progress
  const loadPrebakedModel = useCallback(async (entry: PrebakedModelEntry) => {
    const reqId = ++requestIdRef.current;
    activeSourceRef.current = null;
    setActiveModelId(entry.id);
    setIsLoading(true);
    setErrorMsg(null);
    setLoadingStage(`กำลังเปิดโมเดล ${entry.name}...`);

    try {
      const resp = await fetch(entry.url);
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }

      const contentLength = Number(resp.headers.get('content-length') || entry.bakedSizeBytes || 0);
      let rawBuffer: ArrayBuffer;

      if (resp.body && contentLength > 512 * 1024) {
        const reader = resp.body.getReader();
        const chunks: Uint8Array[] = [];
        let received = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (reqId !== requestIdRef.current) return;
          chunks.push(value);
          received += value.byteLength;
          const pct = Math.min(99, Math.round((received / contentLength) * 100));
          setLoadingStage(`กำลังโหลด ${entry.name} (${pct}%)...`);
        }
        const merged = new Uint8Array(received);
        let pos = 0;
        for (const chunk of chunks) {
          merged.set(chunk, pos);
          pos += chunk.byteLength;
        }
        rawBuffer = merged.buffer;
      } else {
        rawBuffer = await resp.arrayBuffer();
      }

      if (reqId !== requestIdRef.current) return;
      setLoadingStage(`กำลังเตรียมฉาก 3D (${entry.name})...`);

      const parsed = await decodePrebakedStepMesh(rawBuffer, entry.name, entry.bakedSizeBytes);
      if (reqId !== requestIdRef.current) return;

      setModel(parsed);
      setIsLoading(false);
      setLoadingStage('');
      setErrorMsg(null);

      // Update shareable URL query parameter cleanly
      const url = new URL(window.location.href);
      url.searchParams.set('model', entry.id);
      window.history.replaceState({}, '', url.toString());
    } catch (err) {
      if (reqId !== requestIdRef.current) return;
      setIsLoading(false);
      setLoadingStage('');
      setErrorMsg(`ไม่สามารถเปิดโมเดล ${entry.name} ได้: ${String(err)}`);
    }
  }, []);

  const parseStepText = useCallback(
    (displayName: string, stepText: string, fileSizeBytes: number, tolerance: number) => {
      const worker = workerRef.current;
      if (!worker) return;

      activeSourceRef.current = { displayName, stepText, fileSizeBytes };
      pendingMetaRef.current = { displayName, fileSizeBytes };
      setActiveModelId(null);

      const id = ++requestIdRef.current;
      setIsLoading(true);
      setErrorMsg(null);
      setLoadingStage('กำลังส่งไฟล์ไปยัง Rust WebAssembly...');

      const req: WorkerParseRequest = {
        type: 'parse',
        id,
        stepText,
        tolerance,
      };
      worker.postMessage(req);
    },
    []
  );

  const refreshLocalFiles = useCallback(async () => {
    try {
      const resp = await fetch('/api/step-files');
      if (!resp.ok) return;
      const data = (await resp.json()) as { files?: LocalStepFileEntry[] };
      if (Array.isArray(data.files)) {
        setLocalFiles(data.files);
      }
    } catch {
      // Running as static build without dev server API — pre-baked manifest handles everything
    }
  }, []);

  // On initial page load: load pre-baked manifest and IMMEDIATELY open the default (or ?model=...) 3D model!
  useEffect(() => {
    let cancelled = false;
    refreshLocalFiles();

    (async () => {
      try {
        const resp = await fetch('/models/manifest.json', { cache: 'no-cache' });
        if (!resp.ok) return;
        const manifest = (await resp.json()) as PrebakedManifest;
        if (cancelled || !Array.isArray(manifest.models)) return;
        setPrebakedModels(manifest.models);

        if (manifest.models.length > 0) {
          const urlModelId = new URLSearchParams(window.location.search).get('model');
          const target =
            (urlModelId && manifest.models.find((m) => m.id === urlModelId)) ||
            (manifest.defaultModelId &&
              manifest.models.find((m) => m.id === manifest.defaultModelId)) ||
            manifest.models[0];
          if (target) {
            loadPrebakedModel(target);
          }
        }
      } catch {
        // No pre-baked manifest yet
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [loadPrebakedModel, refreshLocalFiles]);

  const handleSelectFile = useCallback(
    async (file: File) => {
      const lower = file.name.toLowerCase();
      if (!lower.endsWith('.step') && !lower.endsWith('.stp')) {
        setErrorMsg('กรุณาเลือกไฟล์นามสกุล .step หรือ .stp เท่านั้น');
        return;
      }
      try {
        setIsLoading(true);
        setErrorMsg(null);
        setLoadingStage(`กำลังอ่านไฟล์ ${file.name}...`);
        const text = await file.text();
        parseStepText(file.name, text, file.size, settings.tolerance);
      } catch (err) {
        setIsLoading(false);
        setErrorMsg(`ไม่สามารถอ่านไฟล์ได้: ${String(err)}`);
      }
    },
    [parseStepText, settings.tolerance]
  );

  const handleSelectSample = useCallback(
    (sampleId: string) => {
      const sample = SAMPLE_STEPS.find((s) => s.id === sampleId);
      if (!sample) return;
      const byteSize = new TextEncoder().encode(sample.content).length;
      parseStepText(sample.fileName, sample.content, byteSize, settings.tolerance);
    },
    [parseStepText, settings.tolerance]
  );

  const handleSelectLocalFile = useCallback(
    async (entry: LocalStepFileEntry) => {
      try {
        setIsLoading(true);
        setErrorMsg(null);
        setLoadingStage(`กำลังโหลด ${entry.name}...`);
        const resp = await fetch(entry.url);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const text = await resp.text();
        const byteSize = entry.size || new TextEncoder().encode(text).length;
        parseStepText(entry.name, text, byteSize, settings.tolerance);
      } catch (err) {
        setIsLoading(false);
        setErrorMsg(`ไม่สามารถโหลดไฟล์ ${entry.name} ได้: ${String(err)}`);
      }
    },
    [parseStepText, settings.tolerance]
  );

  const handleRetessellate = useCallback(() => {
    const src = activeSourceRef.current;
    if (!src) return;
    parseStepText(src.displayName, src.stepText, src.fileSizeBytes, settings.tolerance);
  }, [parseStepText, settings.tolerance]);

  const handleShareLink = useCallback(async () => {
    const shareUrl = window.location.href;
    if (navigator.share && window.innerWidth < 900) {
      try {
        await navigator.share({
          title: model ? `3D Preview: ${model.displayName}` : 'STEP 3D Viewer',
          url: shareUrl,
        });
        return;
      } catch {
        // Fallback to clipboard
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // Fallback prompt
      window.prompt('คัดลอกลิงก์นี้เพื่อส่งให้คนอื่น:', shareUrl);
    }
  }, [model]);

  const handleCameraPreset = useCallback((preset: CameraPreset) => {
    setCameraCommand((prev) => ({ preset, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleUpdateSettings = useCallback((patch: Partial<ViewerSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleChangeDisplayMode = useCallback((displayMode: DisplayMode) => {
    setSettings((prev) => ({ ...prev, displayMode }));
  }, []);

  const handleToggleSetting = useCallback((key: 'showGrid' | 'showAxes' | 'autoRotate') => {
    setSettings((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);

  const handleDragEnter = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes('Files')) {
      setIsDragging(true);
    }
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setIsDragging(false);
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      handleSelectFile(file);
    }
  };

  return (
    <div
      className="app-shell"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      <Toolbar
        settings={settings}
        hasModel={Boolean(model)}
        isLoading={isLoading}
        showSidebar={showSidebar}
        activeModelId={activeModelId}
        copiedLink={copiedLink}
        prebakedModels={prebakedModels}
        localFiles={localFiles}
        onSelectFile={handleSelectFile}
        onSelectPrebaked={loadPrebakedModel}
        onSelectSample={handleSelectSample}
        onSelectLocalFile={handleSelectLocalFile}
        onRefreshLocalFiles={refreshLocalFiles}
        onShareLink={handleShareLink}
        onChangeDisplayMode={handleChangeDisplayMode}
        onToggleSetting={handleToggleSetting}
        onCameraPreset={handleCameraPreset}
        onToggleSidebar={() => setShowSidebar((v) => !v)}
      />

      <main className="workspace">
        <div className="viewport-container">
          <StepViewport
            model={model}
            settings={settings}
            cameraCommand={cameraCommand}
          />

          {isLoading && (
            <div className="status-overlay" role="status">
              <div className="spinner" />
              <span>{loadingStage || 'กำลังโหลดโมเดล 3D...'}</span>
            </div>
          )}

          {errorMsg && !isLoading && (
            <div className="status-overlay error" role="alert">
              <AlertCircle size={17} style={{ flexShrink: 0 }} />
              <span style={{ flex: 1 }}>{errorMsg}</span>
              <button
                className="btn"
                style={{ height: 26, padding: '0 8px' }}
                onClick={() => setErrorMsg(null)}
              >
                ปิด
              </button>
            </div>
          )}

          {!model && !isLoading && (
            <div className="empty-state">
              <div className="empty-card">
                <div className="empty-icon">
                  <Box size={28} />
                </div>
                <h2>เปิดไฟล์ STEP เพื่อดูโมเดล 3D</h2>
                <p>
                  เลือกโมเดลที่เตรียมไว้พร้อมเปิดทันที หรือลากไฟล์{' '}
                  <strong>.step</strong> / <strong>.stp</strong> มาวางที่หน้าจอนี้
                </p>

                <input
                  ref={emptyFileInputRef}
                  type="file"
                  accept=".step,.stp,.STEP,.STP"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) {
                      handleSelectFile(f);
                      e.target.value = '';
                    }
                  }}
                />

                <div className="empty-actions">
                  {prebakedModels.map((entry) => (
                    <button
                      key={entry.id}
                      className="btn btn-primary"
                      onClick={() => loadPrebakedModel(entry)}
                    >
                      <Zap size={14} />
                      {entry.name}
                    </button>
                  ))}
                  <button
                    className="btn"
                    onClick={() => emptyFileInputRef.current?.click()}
                  >
                    <FolderOpen size={15} />
                    เลือกไฟล์ .STEP / .STP
                  </button>
                  {SAMPLE_STEPS.map((sample) => (
                    <button
                      key={sample.id}
                      className="btn"
                      onClick={() => handleSelectSample(sample.id)}
                    >
                      <Sparkles size={14} />
                      {sample.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {model && (
            <>
              <div className="camera-hud" aria-label="มุมกล้องมาตรฐาน">
                <button className="btn" onClick={() => handleCameraPreset('iso')}>
                  Iso
                </button>
                <button className="btn" onClick={() => handleCameraPreset('front')}>
                  Front
                </button>
                <button className="btn" onClick={() => handleCameraPreset('top')}>
                  Top
                </button>
                <button className="btn" onClick={() => handleCameraPreset('right')}>
                  Right
                </button>
                <button className="btn hide-mobile" onClick={() => handleCameraPreset('left')}>
                  Left
                </button>
                <button className="btn hide-mobile" onClick={() => handleCameraPreset('back')}>
                  Back
                </button>
                <button className="btn" onClick={() => handleCameraPreset('fit')}>
                  Fit
                </button>
              </div>

              <div className="controls-hint">
                <span className="desktop-only-hint">
                  <span>
                    <kbd>ลากซ้าย</kbd>หมุน
                  </span>
                  <span>
                    <kbd>ลากขวา</kbd>เลื่อน
                  </span>
                  <span>
                    <kbd>Scroll</kbd>ซูม
                  </span>
                </span>
                <span className="mobile-only-hint">1 นิ้วหมุน · 2 นิ้วซูม/เลื่อน</span>
              </div>
            </>
          )}
        </div>

        {showSidebar && (
          <>
            <div className="mobile-backdrop" onClick={() => setShowSidebar(false)} />
            <Sidebar
              model={model}
              settings={settings}
              isLoading={isLoading}
              canRetessellate={Boolean(activeSourceRef.current)}
              onUpdateSettings={handleUpdateSettings}
              onRetessellate={handleRetessellate}
            />
          </>
        )}
      </main>

      <DropOverlay visible={isDragging} />
    </div>
  );
}

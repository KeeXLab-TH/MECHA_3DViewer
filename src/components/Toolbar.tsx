import React, { useRef } from 'react';
import {
  Box,
  Check,
  Cpu,
  Eye,
  FolderOpen,
  Grid3x3,
  Maximize2,
  RotateCw,
  Share2,
  SlidersHorizontal,
} from 'lucide-react';
import type { CameraPreset, DisplayMode, ViewerSettings } from '../types/step';
import type { PrebakedModelEntry } from '../utils/stepMeshFormat';
import { SAMPLE_STEPS } from '../samples/sampleSteps';

export interface LocalStepFileEntry {
  name: string;
  url: string;
  size: number;
}

interface ToolbarProps {
  settings: ViewerSettings;
  hasModel: boolean;
  isLoading: boolean;
  showSidebar: boolean;
  activeModelId: string | null;
  copiedLink: boolean;
  prebakedModels: PrebakedModelEntry[];
  localFiles: LocalStepFileEntry[];
  onSelectFile: (file: File) => void;
  onSelectPrebaked: (entry: PrebakedModelEntry) => void;
  onSelectSample: (sampleId: string) => void;
  onSelectLocalFile: (entry: LocalStepFileEntry) => void;
  onRefreshLocalFiles: () => void;
  onShareLink: () => void;
  onChangeDisplayMode: (mode: DisplayMode) => void;
  onToggleSetting: (key: 'showGrid' | 'showAxes' | 'autoRotate') => void;
  onCameraPreset: (preset: CameraPreset) => void;
  onToggleSidebar: () => void;
}

function formatMB(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const Toolbar: React.FC<ToolbarProps> = ({
  settings,
  hasModel,
  isLoading,
  showSidebar,
  activeModelId,
  copiedLink,
  prebakedModels,
  localFiles,
  onSelectFile,
  onSelectPrebaked,
  onSelectSample,
  onSelectLocalFile,
  onRefreshLocalFiles,
  onShareLink,
  onChangeDisplayMode,
  onToggleSetting,
  onCameraPreset,
  onToggleSidebar,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      onSelectFile(file);
      e.target.value = '';
    }
  };

  // Only show raw local STEP files that aren't already pre-baked
  const bakedNames = new Set(prebakedModels.map((m) => m.name.toLowerCase()));
  const unbakedLocalFiles = localFiles.filter((f) => !bakedNames.has(f.name.toLowerCase()));

  const selectedValue =
    activeModelId && prebakedModels.some((m) => m.id === activeModelId)
      ? `baked:${activeModelId}`
      : '';

  return (
    <header className="toolbar">
      <div className="toolbar-group">
        <div className="brand">
          <div className="brand-icon">
            <Box size={17} />
          </div>
          <div>
            <div className="brand-title">STEP 3D Viewer</div>
            <div className="brand-sub">React + Rust WebAssembly</div>
          </div>
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".step,.stp,.STEP,.STP"
          style={{ display: 'none' }}
          onChange={handleFileChange}
        />

        <select
          className="select-input"
          value={selectedValue}
          disabled={isLoading}
          onFocus={onRefreshLocalFiles}
          onChange={(e) => {
            const val = e.target.value;
            if (!val) return;
            if (val.startsWith('baked:')) {
              const id = val.slice('baked:'.length);
              const entry = prebakedModels.find((m) => m.id === id);
              if (entry) onSelectPrebaked(entry);
            } else if (val.startsWith('local:')) {
              const name = val.slice('local:'.length);
              const entry = localFiles.find((f) => f.name === name);
              if (entry) onSelectLocalFile(entry);
            } else if (val.startsWith('sample:')) {
              onSelectSample(val.slice('sample:'.length));
            }
          }}
          title="เลือกโมเดลที่พร้อมเปิดทันที หรือไฟล์ STEP ตัวอย่าง"
        >
          <option value="" disabled>
            เลือกโมเดล 3D...
          </option>
          {prebakedModels.length > 0 && (
            <optgroup label="⚡ พร้อมเปิดทันที (คอม & มือถือ)">
              {prebakedModels.map((m) => (
                <option key={m.id} value={`baked:${m.id}`}>
                  ⚡ {m.name} ({formatMB(m.bakedSizeBytes)})
                </option>
              ))}
            </optgroup>
          )}
          {unbakedLocalFiles.length > 0 && (
            <optgroup label="ไฟล์ STEP ดิบ (แปลงสดด้วย WASM)">
              {unbakedLocalFiles.map((f) => (
                <option key={f.name} value={`local:${f.name}`}>
                  {f.name} ({formatMB(f.size)})
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="ตัวอย่างในตัว">
            {SAMPLE_STEPS.map((sample) => (
              <option key={sample.id} value={`sample:${sample.id}`}>
                {sample.label}
              </option>
            ))}
          </optgroup>
        </select>

        <button
          className="btn btn-primary"
          onClick={() => fileInputRef.current?.click()}
          disabled={isLoading}
          title="เปิดไฟล์ .step หรือ .stp จากเครื่อง"
        >
          <FolderOpen size={15} />
          <span className="hide-mobile">เปิดไฟล์ STEP</span>
        </button>

        {hasModel && (
          <button
            className={`btn ${copiedLink ? 'btn-active' : ''}`}
            onClick={onShareLink}
            title="คัดลอกลิงก์เพื่อส่งให้คนอื่นเปิดดูบนคอมหรือมือถือ"
          >
            {copiedLink ? <Check size={14} /> : <Share2 size={14} />}
            <span className="hide-mobile">{copiedLink ? 'คัดลอกแล้ว' : 'แชร์ลิงก์'}</span>
          </button>
        )}
      </div>

      <div className="toolbar-group">
        <div className="segmented" role="group" aria-label="โหมดการแสดงผล">
          <button
            className={`btn ${settings.displayMode === 'shaded-edges' ? 'btn-active' : ''}`}
            onClick={() => onChangeDisplayMode('shaded-edges')}
            title="แสดงพื้นผิวพร้อมเส้นขอบ CAD"
          >
            Solid
          </button>
          <button
            className={`btn hide-mobile ${settings.displayMode === 'shaded' ? 'btn-active' : ''}`}
            onClick={() => onChangeDisplayMode('shaded')}
            title="แสดงพื้นผิวเรียบ"
          >
            Shaded
          </button>
          <button
            className={`btn ${settings.displayMode === 'wireframe' ? 'btn-active' : ''}`}
            onClick={() => onChangeDisplayMode('wireframe')}
            title="แสดงโครงสร้างสามเหลี่ยม"
          >
            Wire
          </button>
          <button
            className={`btn ${settings.displayMode === 'xray' ? 'btn-active' : ''}`}
            onClick={() => onChangeDisplayMode('xray')}
            title="แสดงแบบโปร่งแสง"
          >
            <Eye size={13} />
            X-Ray
          </button>
        </div>

        <div className="toolbar-divider" />

        <button
          className={`btn btn-icon hide-mobile ${settings.showGrid ? 'btn-active' : ''}`}
          onClick={() => onToggleSetting('showGrid')}
          title="เปิด/ปิด Grid"
        >
          <Grid3x3 size={15} />
        </button>

        <button
          className={`btn btn-icon ${settings.autoRotate ? 'btn-active' : ''}`}
          onClick={() => onToggleSetting('autoRotate')}
          disabled={!hasModel}
          title="หมุนโมเดลอัตโนมัติ"
        >
          <RotateCw size={15} />
        </button>

        <button
          className="btn btn-icon"
          onClick={() => onCameraPreset('fit')}
          disabled={!hasModel}
          title="จัดกล้องให้พอดีโมเดล (Fit View)"
        >
          <Maximize2 size={15} />
        </button>

        <div className="toolbar-divider" />

        <span className="badge-wasm" title="ประมวลผล STEP ด้วย Rust WebAssembly">
          <Cpu size={12} />
          WASM
        </span>

        <button
          className={`btn btn-icon ${showSidebar ? 'btn-active' : ''}`}
          onClick={onToggleSidebar}
          title="แสดง/ซ่อนแถบรายละเอียด"
        >
          <SlidersHorizontal size={15} />
        </button>
      </div>
    </header>
  );
};

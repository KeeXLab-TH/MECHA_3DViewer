import React from 'react';
import {
  AlertTriangle,
  Box,
  FileCode2,
  Info,
  Palette,
  RefreshCw,
  Ruler,
} from 'lucide-react';
import type { ParsedStepModel, ViewerSettings } from '../types/step';

interface SidebarProps {
  model: ParsedStepModel | null;
  settings: ViewerSettings;
  isLoading: boolean;
  canRetessellate?: boolean;
  onUpdateSettings: (patch: Partial<ViewerSettings>) => void;
  onRetessellate: () => void;
}

const MODEL_SWATCHES = [
  { color: '#94a3b8', name: 'Steel Silver' },
  { color: '#60a5fa', name: 'CAD Blue' },
  { color: '#34d399', name: 'Emerald' },
  { color: '#fbbf24', name: 'Brass Gold' },
  { color: '#f87171', name: 'Coral Red' },
  { color: '#e2e8f0', name: 'Ceramic White' },
];

function formatNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const Sidebar: React.FC<SidebarProps> = ({
  model,
  settings,
  isLoading,
  canRetessellate = true,
  onUpdateSettings,
  onRetessellate,
}) => {
  const meta = model?.metadata;
  const dimX = meta ? meta.bboxMax[0] - meta.bboxMin[0] : 0;
  const dimY = meta ? meta.bboxMax[1] - meta.bboxMin[1] : 0;
  const dimZ = meta ? meta.bboxMax[2] - meta.bboxMin[2] : 0;

  return (
    <aside className="sidebar">
      {/* Model Stats */}
      <section className="sidebar-section">
        <h3 className="section-title">
          <Box size={13} />
          ข้อมูลโมเดล 3D
        </h3>

        {model && meta ? (
          <>
            <div className="meta-list" style={{ marginBottom: 10 }}>
              <div className="meta-item">
                <span className="meta-key">ชื่อไฟล์</span>
                <span className="meta-val">{model.displayName}</span>
              </div>
              <div className="meta-item">
                <span className="meta-key">ขนาดไฟล์ / เวลาแปลง (Rust WASM)</span>
                <span className="meta-val mono-val">
                  {formatBytes(model.fileSizeBytes)} · {meta.parseTimeMs.toFixed(1)} ms
                </span>
              </div>
            </div>

            <div className="stat-grid">
              <div className="stat-box">
                <div className="stat-label">Triangles</div>
                <div className="stat-value">{formatNumber(meta.triangleCount)}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Vertices</div>
                <div className="stat-value">{formatNumber(meta.vertexCount)}</div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Shells / Instances</div>
                <div className="stat-value">
                  {meta.shellsCount} / {meta.instancesCount}
                </div>
              </div>
              <div className="stat-box">
                <div className="stat-label">Faces</div>
                <div className="stat-value">{formatNumber(meta.facesCount)}</div>
              </div>
            </div>

            {meta.warnings.length > 0 && (
              <div className="warning-box">
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600, marginBottom: 4 }}>
                  <AlertTriangle size={13} />
                  แจ้งเตือนระหว่างแปลง STEP
                </div>
                {meta.warnings.slice(0, 4).map((w, idx) => (
                  <div key={idx}>• {w}</div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div style={{ color: 'var(--text-muted)', fontSize: 12 }}>
            ยังไม่ได้เปิดไฟล์ STEP — ลากไฟล์มาวางหรือเลือกไฟล์ตัวอย่างด้านบน
          </div>
        )}
      </section>

      {/* Bounding Box Dimensions */}
      {meta && (
        <section className="sidebar-section">
          <h3 className="section-title">
            <Ruler size={13} />
            ขนาด Bounding Box
          </h3>
          <div className="dim-row">
            <span className="dim-axis">
              <span className="axis-dot axis-x" />
              แกน X (กว้าง)
            </span>
            <span className="mono-val">{dimX.toFixed(2)}</span>
          </div>
          <div className="dim-row">
            <span className="dim-axis">
              <span className="axis-dot axis-y" />
              แกน Y (สูง)
            </span>
            <span className="mono-val">{dimY.toFixed(2)}</span>
          </div>
          <div className="dim-row">
            <span className="dim-axis">
              <span className="axis-dot axis-z" />
              แกน Z (ลึก)
            </span>
            <span className="mono-val">{dimZ.toFixed(2)}</span>
          </div>
        </section>
      )}

      {/* Tessellation & Appearance Controls */}
      <section className="sidebar-section">
        <h3 className="section-title">
          <Palette size={13} />
          การแสดงผล &amp; ความละเอียด Mesh
        </h3>

        {meta?.hasColors && (
          <div className="control-row">
            <span className="control-label">ใช้สีจริงจากไฟล์ STEP</span>
            <button
              className={`toggle-btn ${settings.useStepColors ? 'on' : ''}`}
              onClick={() => onUpdateSettings({ useStepColors: !settings.useStepColors })}
              aria-label="Toggle STEP Colors"
            />
          </div>
        )}

        <div className="control-row">
          <span className="control-label">สีพื้นผิว (กำหนดเอง)</span>
          <div className="color-swatches">
            {MODEL_SWATCHES.map((s) => (
              <button
                key={s.color}
                className={`swatch ${!settings.useStepColors && settings.modelColor === s.color ? 'active' : ''}`}
                style={{ backgroundColor: s.color }}
                title={s.name}
                onClick={() =>
                  onUpdateSettings({ modelColor: s.color, useStepColors: false })
                }
              />
            ))}
          </div>
        </div>

        <div className="control-row">
          <span className="control-label">แกนพิกัด (Axes)</span>
          <button
            className={`toggle-btn ${settings.showAxes ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ showAxes: !settings.showAxes })}
            aria-label="Toggle Axes"
          />
        </div>

        <div className="control-row">
          <span className="control-label">กรอบ Bounding Box</span>
          <button
            className={`toggle-btn ${settings.showBoundingBox ? 'on' : ''}`}
            onClick={() => onUpdateSettings({ showBoundingBox: !settings.showBoundingBox })}
            aria-label="Toggle Bounding Box"
          />
        </div>

        <div style={{ marginTop: 12 }}>
          <div className="control-row" style={{ marginBottom: 4 }}>
            <span className="control-label">ความละเอียดผิวโค้ง (Tolerance)</span>
            <span className="mono-val">{settings.tolerance.toFixed(2)}</span>
          </div>
          <input
            type="range"
            className="slider"
            min={0.02}
            max={1.0}
            step={0.02}
            value={settings.tolerance}
            onChange={(e) => onUpdateSettings({ tolerance: parseFloat(e.target.value) })}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--text-muted)', marginBottom: 8 }}>
            <span>ละเอียดมาก (0.02)</span>
            <span>หยาบ/เร็ว (1.0)</span>
          </div>
          {model && canRetessellate && (
            <button
              className="btn"
              style={{ width: '100%' }}
              disabled={isLoading}
              onClick={onRetessellate}
            >
              <RefreshCw size={13} />
              แปลง Mesh ใหม่ด้วยค่านี้
            </button>
          )}
        </div>
      </section>

      {/* STEP Header Metadata */}
      {meta && (
        <section className="sidebar-section">
          <h3 className="section-title">
            <FileCode2 size={13} />
            STEP Header Info
          </h3>
          <div className="meta-list">
            <div className="meta-item">
              <span className="meta-key">Schema</span>
              <span className="meta-val mono-val">{meta.schema || '—'}</span>
            </div>
            <div className="meta-item">
              <span className="meta-key">STEP File Name</span>
              <span className="meta-val">{meta.fileName || '—'}</span>
            </div>
            <div className="meta-item">
              <span className="meta-key">Description</span>
              <span className="meta-val">{meta.description || '—'}</span>
            </div>
          </div>
        </section>
      )}

      <section className="sidebar-section" style={{ borderBottom: 'none' }}>
        <h3 className="section-title">
          <Info size={13} />
          วิธีควบคุมกล้อง
        </h3>
        <div style={{ color: 'var(--text-secondary)', fontSize: 12, lineHeight: 1.65 }}>
          <div>• <strong>คลิกซ้ายค้าง + ลาก</strong>: หมุนดูรอบโมเดล (Orbit)</div>
          <div>• <strong>คลิกขวาค้าง + ลาก</strong>: เลื่อนมุมมอง (Pan)</div>
          <div>• <strong>หมุนลูกกลิ้งเมาส์</strong>: ซูมเข้า / ออก (Zoom)</div>
        </div>
      </section>
    </aside>
  );
};

import React, { useState } from 'react';
import { AlertTriangle, ChevronDown, X } from 'lucide-react';
import type { ParsedStepModel, ViewerSettings } from '../types/step';
import { fmtBytes, fmtInt } from '../utils/format';

export type Quality = 'fast' | 'balanced' | 'fine';

export const QUALITY_TOLERANCE: Record<Quality, number> = {
  fast: 1.0,
  balanced: 0.5,
  fine: 0.2,
};

interface InspectorProps {
  model: ParsedStepModel | null;
  settings: ViewerSettings;
  quality: Quality;
  canReprocess: boolean;
  onQuality: (q: Quality) => void;
  onUpdate: (patch: Partial<ViewerSettings>) => void;
  onClose: () => void;
}

const SWATCHES = ['#94a3b8', '#60a5fa', '#34d399', '#fbbf24', '#f87171', '#e2e8f0'];

const Switch: React.FC<{ on: boolean; onChange: () => void; label: string }> = ({
  on,
  onChange,
  label,
}) => (
  <button
    className={`switch ${on ? 'on' : ''}`}
    role="switch"
    aria-checked={on}
    aria-label={label}
    onClick={onChange}
  />
);

export const Inspector: React.FC<InspectorProps> = ({
  model,
  settings,
  quality,
  canReprocess,
  onQuality,
  onUpdate,
  onClose,
}) => {
  const [showWarn, setShowWarn] = useState(false);
  const meta = model?.metadata;
  const dx = meta ? meta.bboxMax[0] - meta.bboxMin[0] : 0;
  const dy = meta ? meta.bboxMax[1] - meta.bboxMin[1] : 0;
  const dz = meta ? meta.bboxMax[2] - meta.bboxMin[2] : 0;

  return (
    <aside className="inspector glass">
      <div className="inspector-head">
        <h2>รายละเอียด</h2>
        <button className="btn icon ghost sm" onClick={onClose} aria-label="ปิดแผง">
          <X size={16} />
        </button>
      </div>

      <div className="inspector-body">
        {model && meta ? (
          <>
            <section>
              <h3>ข้อมูลโมเดล</h3>
              <div className="stat-grid">
                <div className="stat">
                  <span>สามเหลี่ยม</span>
                  <strong>{fmtInt(meta.triangleCount)}</strong>
                </div>
                <div className="stat">
                  <span>ชิ้นส่วน</span>
                  <strong>{fmtInt(meta.instancesCount)}</strong>
                </div>
                <div className="stat">
                  <span>จุดยอด</span>
                  <strong>{fmtInt(meta.vertexCount)}</strong>
                </div>
                <div className="stat">
                  <span>พื้นผิว</span>
                  <strong>{fmtInt(meta.facesCount)}</strong>
                </div>
              </div>
              <p className="muted small">
                {fmtBytes(model.fileSizeBytes)} · ประมวลผล {(meta.parseTimeMs / 1000).toFixed(1)} วินาที
              </p>
            </section>

            <section>
              <h3>ขนาด (หน่วยตามไฟล์)</h3>
              <div className="dims">
                <div className="dim x">
                  <i />
                  <span>กว้าง X</span>
                  <b>{dx.toFixed(1)}</b>
                </div>
                <div className="dim y">
                  <i />
                  <span>สูง Y</span>
                  <b>{dy.toFixed(1)}</b>
                </div>
                <div className="dim z">
                  <i />
                  <span>ลึก Z</span>
                  <b>{dz.toFixed(1)}</b>
                </div>
              </div>
            </section>
          </>
        ) : (
          <section>
            <p className="muted">เปิดไฟล์ STEP เพื่อดูรายละเอียดโมเดล</p>
          </section>
        )}

        <section>
          <h3>การแสดงผล</h3>
          {meta?.hasColors && (
            <div className="row">
              <span>ใช้สีจากไฟล์ STEP</span>
              <Switch
                on={settings.useStepColors}
                onChange={() => onUpdate({ useStepColors: !settings.useStepColors })}
                label="ใช้สีจากไฟล์ STEP"
              />
            </div>
          )}
          <div className="row">
            <span>สีตัวโมเดล</span>
            <div className="swatches">
              {SWATCHES.map((c) => (
                <button
                  key={c}
                  className={`swatch ${!settings.useStepColors && settings.modelColor === c ? 'active' : ''}`}
                  style={{ background: c }}
                  onClick={() => onUpdate({ modelColor: c, useStepColors: false })}
                  aria-label={`สี ${c}`}
                />
              ))}
            </div>
          </div>
        </section>

        <section>
          <h3>คุณภาพผิวโค้ง</h3>
          <div className="seg">
            {(
              [
                ['fast', 'เร็ว'],
                ['balanced', 'สมดุล'],
                ['fine', 'ละเอียด'],
              ] as [Quality, string][]
            ).map(([id, label]) => (
              <button
                key={id}
                className={quality === id ? 'active' : ''}
                onClick={() => onQuality(id)}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="muted small">
            {canReprocess
              ? 'เปลี่ยนแล้วจะประมวลผลไฟล์ใหม่ทันที (ครั้งต่อไปเปิดได้ไว)'
              : 'ใช้กับไฟล์ที่เปิดครั้งต่อไป'}
          </p>
        </section>

        {meta && meta.warnings.length > 0 && (
          <section>
            <button className="warn-toggle" onClick={() => setShowWarn((v) => !v)}>
              <AlertTriangle size={14} />
              <span>
                พบพื้นผิวที่แปลงไม่ได้ {meta.failedFacesCount > 0 ? `${fmtInt(meta.failedFacesCount)} ส่วน` : ''}
              </span>
              <ChevronDown size={14} className={showWarn ? 'rot' : ''} />
            </button>
            {showWarn && (
              <ul className="warn-list">
                {meta.warnings.slice(0, 8).map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
          </section>
        )}

        {meta && (
          <section>
            <h3>ข้อมูลไฟล์ STEP</h3>
            <dl className="kv">
              <dt>Schema</dt>
              <dd>{meta.schema || '—'}</dd>
              <dt>รายละเอียด</dt>
              <dd>{meta.description || '—'}</dd>
            </dl>
          </section>
        )}
      </div>
    </aside>
  );
};

import React from 'react';
import {
  Cuboid,
  Eye,
  Grid3x3,
  Hexagon,
  Maximize2,
  Move3d,
  RotateCw,
  Scan,
  Triangle,
} from 'lucide-react';
import type { CameraPreset, DisplayMode, ViewerSettings } from '../types/step';

interface ToolDockProps {
  settings: ViewerSettings;
  onDisplayMode: (mode: DisplayMode) => void;
  onToggle: (key: 'showGrid' | 'showAxes' | 'autoRotate' | 'showBoundingBox') => void;
  onFit: () => void;
}

const MODES: { id: DisplayMode; label: string; icon: React.ReactNode; key: string }[] = [
  { id: 'shaded-edges', label: 'ทึบ + เส้นขอบ', icon: <Cuboid size={18} />, key: '1' },
  { id: 'shaded', label: 'ทึบเรียบ', icon: <Hexagon size={18} />, key: '2' },
  { id: 'wireframe', label: 'โครงลวด', icon: <Triangle size={18} />, key: '3' },
  { id: 'xray', label: 'โปร่งแสง (X-Ray)', icon: <Eye size={18} />, key: '4' },
];

export const ToolDock: React.FC<ToolDockProps> = ({ settings, onDisplayMode, onToggle, onFit }) => (
  <nav className="tool-dock glass" aria-label="เครื่องมือมุมมอง">
    {MODES.map((m) => (
      <button
        key={m.id}
        className={`dock-btn ${settings.displayMode === m.id ? 'active' : ''}`}
        onClick={() => onDisplayMode(m.id)}
        aria-label={m.label}
        data-tip={`${m.label}  [${m.key}]`}
      >
        {m.icon}
      </button>
    ))}
    <div className="dock-sep" />
    <button
      className={`dock-btn ${settings.showGrid ? 'active' : ''}`}
      onClick={() => onToggle('showGrid')}
      aria-label="พื้นกริด"
      data-tip="พื้นกริด  [G]"
    >
      <Grid3x3 size={18} />
    </button>
    <button
      className={`dock-btn ${settings.showAxes ? 'active' : ''}`}
      onClick={() => onToggle('showAxes')}
      aria-label="แกนพิกัด"
      data-tip="แกนพิกัด  [X]"
    >
      <Move3d size={18} />
    </button>
    <button
      className={`dock-btn ${settings.showBoundingBox ? 'active' : ''}`}
      onClick={() => onToggle('showBoundingBox')}
      aria-label="กรอบขอบเขต"
      data-tip="กรอบขอบเขต  [B]"
    >
      <Scan size={18} />
    </button>
    <button
      className={`dock-btn ${settings.autoRotate ? 'active' : ''}`}
      onClick={() => onToggle('autoRotate')}
      aria-label="หมุนอัตโนมัติ"
      data-tip="หมุนอัตโนมัติ  [R]"
    >
      <RotateCw size={18} />
    </button>
    <div className="dock-sep" />
    <button className="dock-btn" onClick={onFit} aria-label="พอดีหน้าจอ" data-tip="พอดีหน้าจอ  [F]">
      <Maximize2 size={18} />
    </button>
  </nav>
);

interface ViewBarProps {
  onPreset: (p: CameraPreset) => void;
}

const VIEWS: { id: CameraPreset; label: string }[] = [
  { id: 'iso', label: 'ไอโซ' },
  { id: 'front', label: 'หน้า' },
  { id: 'back', label: 'หลัง' },
  { id: 'left', label: 'ซ้าย' },
  { id: 'right', label: 'ขวา' },
  { id: 'top', label: 'บน' },
  { id: 'bottom', label: 'ล่าง' },
];

export const ViewBar: React.FC<ViewBarProps> = ({ onPreset }) => (
  <div className="view-bar glass" role="group" aria-label="มุมมองมาตรฐาน">
    {VIEWS.map((v) => (
      <button key={v.id} className="view-btn" onClick={() => onPreset(v.id)}>
        {v.label}
      </button>
    ))}
  </div>
);

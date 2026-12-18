import React from 'react';
import { Upload } from 'lucide-react';

interface DropOverlayProps {
  visible: boolean;
}

export const DropOverlay: React.FC<DropOverlayProps> = ({ visible }) => {
  if (!visible) return null;

  return (
    <div className="drop-overlay">
      <div className="drop-box">
        <Upload size={42} color="#60a5fa" />
        <h3>วางไฟล์ STEP ที่นี่เพื่อดูตัวอย่าง 3D</h3>
        <p>รองรับไฟล์ .step และ .stp (ISO-10303-21)</p>
      </div>
    </div>
  );
};

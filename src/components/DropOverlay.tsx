import React from 'react';
import { Upload } from 'lucide-react';

export const DropOverlay: React.FC<{ visible: boolean }> = ({ visible }) => {
  if (!visible) return null;
  return (
    <div className="drop-overlay">
      <div className="drop-box">
        <div className="drop-ring">
          <Upload size={34} strokeWidth={1.8} />
        </div>
        <h3>ปล่อยไฟล์เพื่อเปิดดูทันที</h3>
        <p>รองรับ .step · .stp · .s3dz</p>
      </div>
    </div>
  );
};

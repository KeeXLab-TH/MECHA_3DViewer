import React from 'react';
import { Box, Clock, FolderOpen, Sparkles, Trash2, Upload, Zap } from 'lucide-react';
import type { RecentEntry } from '../utils/modelCache';
import type { PrebakedModelEntry } from '../utils/stepMeshFormat';
import { fmtBytes, fmtCompact, timeAgo } from '../utils/format';

interface EmptyStateProps {
  dragging: boolean;
  recents: RecentEntry[];
  prebaked: PrebakedModelEntry[];
  onPickFile: () => void;
  onOpenSample: () => void;
  onOpenRecent: (e: RecentEntry) => void;
  onDeleteRecent: (e: RecentEntry) => void;
  onOpenPrebaked: (e: PrebakedModelEntry) => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  dragging,
  recents,
  prebaked,
  onPickFile,
  onOpenSample,
  onOpenRecent,
  onDeleteRecent,
  onOpenPrebaked,
}) => (
  <div className="empty">
    <div className="empty-inner">
      <div className="hero">
        <img src="/logo-full.png" alt="Initial Automation LAB" width={132} height={132} />
        <h1 className="hero-title">Initial 3D Viewer</h1>
        <p className="hero-sub">เปิดดูโมเดล 3D จากไฟล์ STEP ได้ทันที ไม่ต้องติดตั้งโปรแกรม</p>
      </div>

      <button
        className={`dropzone ${dragging ? 'dragging' : ''}`}
        onClick={onPickFile}
        aria-label="เลือกไฟล์ STEP"
      >
        <div className="dropzone-icon">
          <Upload size={30} strokeWidth={1.8} />
        </div>
        <h2>วางไฟล์ STEP ที่นี่ เพื่อเปิดดูได้ทันที</h2>
        <p>
          ลากไฟล์ <b>.step</b> / <b>.stp</b> มาวาง หรือ <u>คลิกเพื่อเลือกไฟล์</u>
          <br />
          ประมวลผลบนเครื่องคุณ ไม่อัปโหลดไฟล์ออกไปไหน
        </p>
        <div className="dropzone-actions">
          <span className="btn primary lg">
            <FolderOpen size={17} />
            เลือกไฟล์
          </span>
        </div>
      </button>

      {(recents.length > 0 || prebaked.length > 0) && (
        <div className="recent-wrap">
          {recents.length > 0 && (
            <>
              <div className="section-label">
                <Clock size={13} /> เปิดล่าสุด · เปิดทันทีไม่ต้องรอ
              </div>
              <div className="recent-grid">
                {recents.map((r) => (
                  <div key={r.key} className="recent-card glass">
                    <button className="recent-main" onClick={() => onOpenRecent(r)}>
                      <span className="recent-icon">
                        <Zap size={16} />
                      </span>
                      <span className="recent-text">
                        <span className="recent-name">{r.name}</span>
                        <span className="recent-sub">
                          {fmtBytes(r.size)} · {fmtCompact(r.triangleCount)} สามเหลี่ยม · {timeAgo(r.savedAt)}
                        </span>
                      </span>
                    </button>
                    <button
                      className="recent-del"
                      onClick={() => onDeleteRecent(r)}
                      aria-label={`ลบ ${r.name} ออกจากรายการ`}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}

          {prebaked.length > 0 && (
            <>
              <div className="section-label">
                <Box size={13} /> โมเดลที่เผยแพร่
              </div>
              <div className="recent-grid">
                {prebaked.map((p) => (
                  <div key={p.id} className="recent-card glass">
                    <button className="recent-main" onClick={() => onOpenPrebaked(p)}>
                      <span className="recent-icon alt">
                        <Box size={16} />
                      </span>
                      <span className="recent-text">
                        <span className="recent-name">{p.name}</span>
                        <span className="recent-sub">
                          {fmtBytes(p.bakedSizeBytes)} · {fmtCompact(p.triangleCount)} สามเหลี่ยม
                        </span>
                      </span>
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <button className="link-btn" onClick={onOpenSample}>
        <Sparkles size={14} /> ลองดูด้วยไฟล์ตัวอย่าง
      </button>
    </div>
  </div>
);

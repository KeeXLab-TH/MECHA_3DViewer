import React, { useEffect, useRef, useState } from 'react';
import {
  Clock,
  FolderOpen,
  PanelRight,
  Share2,
  Check,
  Zap,
  Box,
  Trash2,
  Shield,
  LogOut,
  LogIn,
} from 'lucide-react';
import type { ParsedStepModel } from '../types/step';
import type { AuthUser } from '../types/auth';
import type { RecentEntry } from '../utils/modelCache';
import type { PrebakedModelEntry } from '../utils/stepMeshFormat';
import { fmtBytes, fmtCompact, timeAgo } from '../utils/format';

interface TopBarProps {
  user: AuthUser | null;
  sharedByName?: string | null;
  isPublicView?: boolean;
  model: ParsedStepModel | null;
  recents: RecentEntry[];
  prebaked: PrebakedModelEntry[];
  inspectorOpen: boolean;
  canShare: boolean;
  copied: boolean;
  onPickFile: () => void;
  onOpenRecent: (entry: RecentEntry) => void;
  onDeleteRecent: (entry: RecentEntry) => void;
  onOpenPrebaked: (entry: PrebakedModelEntry) => void;
  onToggleInspector: () => void;
  onShare: () => void;
  onGoHome: () => void;
  onOpenAdmin: () => void;
  onLogout: () => void;
  onRequireLogin: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  user,
  sharedByName,
  isPublicView,
  model,
  recents,
  prebaked,
  inspectorOpen,
  canShare,
  copied,
  onPickFile,
  onOpenRecent,
  onDeleteRecent,
  onOpenPrebaked,
  onToggleInspector,
  onShare,
  onGoHome,
  onOpenAdmin,
  onLogout,
  onRequireLogin,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const hasMenu = recents.length > 0 || prebaked.length > 0;

  return (
    <>
      <header className="topbar glass">
        <button
          type="button"
          className="topbar-left topbar-brand-btn"
          onClick={onGoHome}
          title="กลับหน้าแรก"
          aria-label="กลับหน้าแรก"
        >
          <div className="logo">
            <img src="/logo-mark.png" alt="Initial Automation LAB" width={40} height={40} />
          </div>
          <div className="logo-text">
            <strong>Initial 3D Viewer</strong>
            <span>Automation LAB</span>
          </div>
        </button>

        {model && (
          <div className="file-chip" title={model.displayName}>
            <div className="file-chip-row">
              <span className="file-chip-name">{model.displayName}</span>
              {(sharedByName || isPublicView) && (
                <span className="shared-by-badge">
                  {sharedByName ? `แชร์โดย ${sharedByName}` : 'แชร์สาธารณะ'}
                </span>
              )}
            </div>
            <span className="file-chip-meta">
              {fmtCompact(model.metadata.triangleCount)} สามเหลี่ยม · {model.metadata.instancesCount} ชิ้นส่วน
            </span>
          </div>
        )}

      <div className="topbar-right">
        {user && (
          <div className="menu-wrap" ref={menuRef}>
            {hasMenu && (
              <button
                className={`btn ghost ${menuOpen ? 'active' : ''}`}
                onClick={() => setMenuOpen((v) => !v)}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
              >
                <Clock size={15} />
                <span className="hide-sm">ไฟล์ล่าสุด</span>
              </button>
            )}
            {menuOpen && (
              <div className="menu glass" role="menu">
                {recents.length > 0 && <div className="menu-title">เปิดล่าสุด (เปิดทันที)</div>}
                {recents.map((r) => (
                  <div key={r.key} className="menu-row">
                    <button
                      className="menu-item"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenRecent(r);
                      }}
                    >
                      <Zap size={14} className="menu-icon" />
                      <span className="menu-main">
                        <span className="menu-name">{r.name}</span>
                        <span className="menu-sub">
                          {fmtBytes(r.size)} · {timeAgo(r.savedAt)}
                        </span>
                      </span>
                    </button>
                    <button
                      className="menu-del"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteRecent(r);
                      }}
                      title={`ลบ ${r.name}`}
                      aria-label={`ลบ ${r.name} ออกจากรายการ`}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
                {prebaked.length > 0 && <div className="menu-title">โมเดลที่เผยแพร่</div>}
                {prebaked.map((p) => (
                  <button
                    key={p.id}
                    className="menu-item"
                    role="menuitem"
                    onClick={() => {
                      setMenuOpen(false);
                      onOpenPrebaked(p);
                    }}
                  >
                    <Box size={14} className="menu-icon" />
                    <span className="menu-main">
                      <span className="menu-name">{p.name}</span>
                      <span className="menu-sub">{fmtBytes(p.bakedSizeBytes)}</span>
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {canShare && (
          <button className={`btn ghost ${copied ? 'active' : ''}`} onClick={onShare}>
            {copied ? <Check size={15} /> : <Share2 size={15} />}
            <span className="hide-sm">{copied ? 'คัดลอกแล้ว' : 'แชร์'}</span>
          </button>
        )}

        {user && user.canImport && (
          <button className="btn primary" onClick={onPickFile}>
            <FolderOpen size={15} />
            <span>เปิดไฟล์</span>
          </button>
        )}

        <button
          className={`btn icon ghost ${inspectorOpen ? 'active' : ''}`}
          onClick={onToggleInspector}
          aria-label="แสดง/ซ่อนแผงรายละเอียด"
          title="แผงรายละเอียด (I)"
        >
          <PanelRight size={17} />
        </button>

        {user?.role === 'admin' && (
          <button
            className="btn ghost"
            onClick={onOpenAdmin}
            title="อนุมัติและจัดการสมาชิก"
          >
            <Shield size={15} />
            <span className="hide-sm">Admin</span>
          </button>
        )}

        {user ? (
          <button
            className="btn icon ghost"
            onClick={onLogout}
            title={`ออกจากระบบ (${user.firstName} ${user.lastName})`}
            aria-label="ออกจากระบบ"
          >
            <LogOut size={16} />
          </button>
        ) : (
          <button className="btn primary" onClick={onRequireLogin}>
            <LogIn size={15} />
            <span>เข้าสู่ระบบ</span>
          </button>
        )}
      </div>
    </header>

      {model && (
        <div className="mobile-model-pill glass">
          <div className="mobile-model-top">
            <span className="mobile-model-name" title={model.displayName}>
              {model.displayName}
            </span>
            <span className="mobile-model-count">
              {fmtCompact(model.metadata.triangleCount)} · {model.metadata.instancesCount} ชิ้น
            </span>
          </div>
          {(sharedByName || isPublicView) && (
            <div className="mobile-model-sharer">
              <span className="shared-by-badge">
                {sharedByName ? `แชร์โดย ${sharedByName}` : 'แชร์สาธารณะ'}
              </span>
            </div>
          )}
        </div>
      )}
    </>
  );
};

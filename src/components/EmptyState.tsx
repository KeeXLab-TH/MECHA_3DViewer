import React, { useEffect, useRef, useState } from 'react';
import {
  AlignJustify,
  Box,
  Check,
  Clock,
  Copy,
  FolderOpen,
  Globe,
  Grid2x2,
  LayoutGrid,
  LayoutList,
  List,
  Lock,
  Monitor,
  MoreVertical,
  QrCode,
  Rows3,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Zap,
} from 'lucide-react';
import type { RecentEntry } from '../utils/modelCache';
import type { PrebakedModelEntry } from '../utils/stepMeshFormat';
import { normalizeModelName } from '../utils/modelCache';
import { fmtBytes, fmtCompact, timeAgo } from '../utils/format';
import { getLocalThumbnail } from '../utils/modelThumbnail';
import { makeModelSlug } from '../lib/firebase';

export type BrowserViewMode =
  | 'cards'
  | 'extra-large'
  | 'large'
  | 'medium'
  | 'small'
  | 'list'
  | 'details'
  | 'tiles'
  | 'content';

const VIEW_MODE_STORAGE_KEY = 'initial-3d-viewer:browser-view-mode:v2';

const VIEW_OPTIONS: {
  id: BrowserViewMode;
  label: string;
  en: string;
  icon: React.ReactNode;
}[] = [
  { id: 'cards', label: 'การ์ดแนวนอน', en: 'Horizontal cards', icon: <LayoutGrid size={15} /> },
  { id: 'extra-large', label: 'ไอคอนใหญ่พิเศษ', en: 'Extra large icons', icon: <Monitor size={15} /> },
  { id: 'large', label: 'ไอคอนใหญ่', en: 'Large icons', icon: <Square size={15} /> },
  { id: 'medium', label: 'ไอคอนกลาง', en: 'Medium icons', icon: <LayoutGrid size={15} /> },
  { id: 'small', label: 'ไอคอนเล็ก', en: 'Small icons', icon: <Grid2x2 size={15} /> },
  { id: 'list', label: 'รายการ', en: 'List', icon: <List size={15} /> },
  { id: 'details', label: 'รายละเอียด', en: 'Details', icon: <AlignJustify size={15} /> },
  { id: 'tiles', label: 'ไทล์', en: 'Tiles', icon: <LayoutList size={15} /> },
  { id: 'content', label: 'เนื้อหา', en: 'Content', icon: <Rows3 size={15} /> },
];

interface EmptyStateProps {
  dragging: boolean;
  canImport: boolean;
  canShare: boolean;
  canDeletePrebaked: boolean;
  recents: RecentEntry[];
  prebaked: PrebakedModelEntry[];
  allPrebaked: PrebakedModelEntry[];
  publicModelIds: Set<string>;
  onPickFile: () => void;
  onOpenSample: () => void;
  onOpenRecent: (e: RecentEntry) => void;
  onDeleteRecent: (e: RecentEntry) => Promise<void> | void;
  onOpenPrebaked: (e: PrebakedModelEntry) => void;
  onDeletePrebaked: (e: PrebakedModelEntry) => Promise<void> | void;
  onTogglePublicShare: (id: string, name: string) => Promise<void>;
  onOpenShareModal: (target: { id: string; name: string; isPublished: boolean }) => void;
}

export const EmptyState: React.FC<EmptyStateProps> = ({
  dragging,
  canImport,
  canShare,
  canDeletePrebaked,
  recents,
  prebaked,
  allPrebaked,
  publicModelIds,
  onPickFile,
  onOpenSample,
  onOpenRecent,
  onDeleteRecent,
  onOpenPrebaked,
  onDeletePrebaked,
  onTogglePublicShare,
  onOpenShareModal,
}) => {
  const [viewMode, setViewMode] = useState<BrowserViewMode>(() => {
    try {
      const saved = localStorage.getItem(VIEW_MODE_STORAGE_KEY) as BrowserViewMode | null;
      if (saved && VIEW_OPTIONS.some((v) => v.id === saved)) return saved;
    } catch {
      // ignore
    }
    return 'cards';
  });

  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [openDotsKey, setOpenDotsKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sharingId, setSharingId] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'recent'; item: RecentEntry }
    | { kind: 'prebaked'; item: PrebakedModelEntry }
    | null
  >(null);
  const [deleting, setDeleting] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const changeViewMode = (next: BrowserViewMode) => {
    setViewMode(next);
    setCtxMenu(null);
    try {
      localStorage.setItem(VIEW_MODE_STORAGE_KEY, next);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (!ctxMenu && !openDotsKey) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('.ctx-menu') || target?.closest('.dots-wrap')) return;
      setCtxMenu(null);
      setOpenDotsKey(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCtxMenu(null);
        setOpenDotsKey(null);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu, openDotsKey]);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setOpenDotsKey(null);
    const menuW = 230;
    const menuH = 330;
    const x = Math.min(e.clientX, window.innerWidth - menuW - 12);
    const y = Math.min(e.clientY, window.innerHeight - menuH - 12);
    setCtxMenu({ x: Math.max(12, x), y: Math.max(12, y) });
  };

  const handleCopyLink = async (modelId: string) => {
    const url = `${window.location.origin}/?model=${encodeURIComponent(modelId)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(modelId);
      setTimeout(() => setCopiedId((prev) => (prev === modelId ? null : prev)), 1800);
    } catch {
      window.prompt('คัดลอกลิงก์แชร์สาธารณะ:', url);
    }
  };

  const handleToggleShare = async (id: string, name: string) => {
    setSharingId(id);
    try {
      await onTogglePublicShare(id, name);
    } finally {
      setSharingId(null);
    }
  };

  const resolveRecentShareTarget = (entry: RecentEntry) => {
    const norm = normalizeModelName(entry.name);
    const matched = allPrebaked.find(
      (p) => normalizeModelName(p.id) === norm || normalizeModelName(p.name) === norm
    );
    if (matched) {
      return { id: matched.id, name: matched.name, isPublished: true };
    }
    const slug = entry.name.trim().replace(/\.(step|stp|s3dz)$/i, '');
    return { id: slug || entry.key, name: entry.name, isPublished: false };
  };

  const currentViewOption = VIEW_OPTIONS.find((v) => v.id === viewMode) ?? VIEW_OPTIONS[6];

  return (
    <div className="empty" onContextMenu={handleContextMenu}>
      <div className="empty-inner">
        <div className="hero">
          <img src="/logo-full.png" alt="Initial Automation LAB" width={132} height={132} />
          <h1 className="hero-title">Initial 3D Viewer</h1>
          <p className="hero-sub">เปิดดูโมเดล 3D จากไฟล์ STEP ได้ทันที ไม่ต้องติดตั้งโปรแกรม</p>
        </div>

        {canImport ? (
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
        ) : (
          <div className="dropzone disabled-box">
            <div className="dropzone-icon muted-icon">
              <Lock size={28} strokeWidth={1.8} />
            </div>
            <h2>โหมดเปิดดูอย่างเดียว (View Only)</h2>
            <p>บัญชีของคุณไม่ได้รับสิทธิ์นำเข้าไฟล์ใหม่ สามารถเปิดดูโมเดลที่เผยแพร่ด้านล่างได้</p>
          </div>
        )}

        {(recents.length > 0 || prebaked.length > 0) && (
          <div className="recent-wrap" ref={wrapRef}>
            <div className="browser-bar">
              <span className="browser-hint">คลิกขวาที่รายการเพื่อเปลี่ยนมุมมอง</span>
              <button
                type="button"
                className="view-switch-pill"
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  setCtxMenu({
                    x: Math.min(rect.left, window.innerWidth - 240),
                    y: Math.min(rect.bottom + 6, window.innerHeight - 340),
                  });
                }}
              >
                {currentViewOption.icon}
                <span>มุมมอง: {currentViewOption.label}</span>
              </button>
            </div>

            {recents.length > 0 && (
              <>
                <div className="section-label">
                  <Clock size={13} /> เปิดล่าสุด · เปิดทันทีไม่ต้องรอ
                </div>
                {viewMode === 'details' && (
                  <div className="details-header">
                    <span>ชื่อไฟล์</span>
                    <span>ขนาด</span>
                    <span>สามเหลี่ยม</span>
                    <span>อัปเดต</span>
                    <span />
                  </div>
                )}
                <div className={`browser-items mode-${viewMode}`}>
                  {recents.map((r) => {
                    const dotsKey = `recent:${r.key}`;
                    const menuOpen = openDotsKey === dotsKey;
                    const shareTarget = resolveRecentShareTarget(r);
                    const isPub = publicModelIds.has(shareTarget.id);
                    const isSharing = sharingId === shareTarget.id;
                    const thumb = r.thumbnail || getLocalThumbnail(makeModelSlug(r.name));
                    return (
                      <div key={r.key} className={`browser-card glass mode-${viewMode}`}>
                        <button className="browser-main" onClick={() => onOpenRecent(r)}>
                          {viewMode === 'cards' ? (
                            <>
                              <div className="card-thumb recent">
                                <div className="card-thumb-grid" />
                                {thumb ? (
                                  <img
                                    className="card-thumb-img"
                                    src={thumb}
                                    alt={r.name}
                                    loading="lazy"
                                  />
                                ) : (
                                  <div className="card-thumb-center">
                                    <Zap size={30} strokeWidth={1.8} />
                                  </div>
                                )}
                                <span className="card-thumb-ext">
                                  {r.name.split('.').pop()?.toUpperCase() || 'STEP'}
                                </span>
                                {isPub && (
                                  <span className="card-thumb-pub" title="เปิดแชร์สาธารณะอยู่">
                                    <Globe size={11} /> สาธารณะ
                                  </span>
                                )}
                              </div>
                              <div className="card-body">
                                <span className="card-badge-icon">
                                  <Zap size={13} />
                                </span>
                                <span className="browser-name" title={r.name}>
                                  {r.name}
                                </span>
                                <span className="card-meta">
                                  {fmtCompact(r.triangleCount)} สามเหลี่ยม · {fmtBytes(r.size)}
                                </span>
                              </div>
                            </>
                          ) : (
                            <>
                              <span className="browser-icon">
                                <Zap size={viewMode === 'extra-large' ? 28 : viewMode === 'large' ? 22 : 16} />
                              </span>
                              <span className="browser-text">
                                <span className="browser-name" title={r.name}>
                                  {r.name}
                                  {isPub && (
                                    <span className="pub-pill" title="เปิดแชร์สาธารณะอยู่">
                                      <Globe size={11} /> สาธารณะ
                                    </span>
                                  )}
                                </span>
                                <span className="browser-sub">
                                  {fmtBytes(r.size)} · {fmtCompact(r.triangleCount)} สามเหลี่ยม · {timeAgo(r.savedAt)}
                                </span>
                              </span>
                              {viewMode === 'details' && (
                                <>
                                  <span className="detail-col">{fmtBytes(r.size)}</span>
                                  <span className="detail-col">{fmtCompact(r.triangleCount)}</span>
                                  <span className="detail-col">{timeAgo(r.savedAt)}</span>
                                </>
                              )}
                            </>
                          )}
                        </button>
                        <div className={viewMode === 'cards' ? 'card-footer' : undefined}>
                          {viewMode === 'cards' && (
                            <span className="card-source">
                              <Monitor size={12} />
                              <span>บนเครื่องนี้ · {timeAgo(r.savedAt)}</span>
                            </span>
                          )}
                          <div className="dots-wrap">
                          <button
                            type="button"
                            className={`dots-btn ${menuOpen ? 'active' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setCtxMenu(null);
                              setOpenDotsKey((prev) => (prev === dotsKey ? null : dotsKey));
                            }}
                            aria-label={`ตัวเลือกสำหรับ ${r.name}`}
                            title="ตัวเลือกเพิ่มเติม"
                          >
                            <MoreVertical size={15} />
                          </button>
                          {menuOpen && (
                            <div className="dots-menu glass" role="menu">
                              <button
                                className="dots-item"
                                onClick={() => {
                                  setOpenDotsKey(null);
                                  onOpenRecent(r);
                                }}
                              >
                                <Zap size={14} />
                                <span>เปิดดูโมเดล</span>
                              </button>
                              {canShare && (
                                <>
                                  <button
                                    className="dots-item"
                                    disabled={isSharing}
                                    onClick={() => void handleToggleShare(shareTarget.id, shareTarget.name)}
                                  >
                                    {isPub ? <Lock size={14} /> : <Globe size={14} />}
                                    <span>
                                      {isSharing
                                        ? 'กำลังบันทึก...'
                                        : isPub
                                          ? 'ปิดแชร์สาธารณะ'
                                          : 'เปิดแชร์สาธารณะ'}
                                    </span>
                                  </button>
                                  <button
                                    className="dots-item"
                                    onClick={() => {
                                      setOpenDotsKey(null);
                                      onOpenShareModal(shareTarget);
                                    }}
                                  >
                                    <QrCode size={14} />
                                    <span>แชร์ลิงก์ & QR Code</span>
                                  </button>
                                  <button
                                    className="dots-item"
                                    onClick={() => void handleCopyLink(shareTarget.id)}
                                  >
                                    {copiedId === shareTarget.id ? <Check size={14} /> : <Copy size={14} />}
                                    <span>
                                      {copiedId === shareTarget.id ? 'คัดลอกลิงก์แล้ว' : 'คัดลอกลิงก์'}
                                    </span>
                                  </button>
                                </>
                              )}
                              <button
                                className="dots-item danger"
                                onClick={() => {
                                  setOpenDotsKey(null);
                                  setConfirmDelete({ kind: 'recent', item: r });
                                }}
                              >
                                <Trash2 size={14} />
                                <span>ลบออกจากรายการ</span>
                              </button>
                            </div>
                          )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {prebaked.length > 0 && (
              <>
                <div className="section-label">
                  <Box size={13} /> โมเดลที่เผยแพร่
                </div>
                {viewMode === 'details' && (
                  <div className="details-header">
                    <span>ชื่อไฟล์</span>
                    <span>ขนาด</span>
                    <span>สามเหลี่ยม</span>
                    <span>สถานะแชร์</span>
                    <span />
                  </div>
                )}
                <div className={`browser-items mode-${viewMode}`}>
                  {prebaked.map((p) => {
                    const isPub = publicModelIds.has(p.id);
                    const dotsKey = `prebaked:${p.id}`;
                    const menuOpen = openDotsKey === dotsKey;
                    const isSharing = sharingId === p.id;
                    const thumb = p.thumbnail || getLocalThumbnail(p.id);
                    return (
                      <div key={p.id} className={`browser-card glass mode-${viewMode}`}>
                        <button className="browser-main" onClick={() => onOpenPrebaked(p)}>
                          {viewMode === 'cards' ? (
                            <>
                              <div className="card-thumb">
                                <div className="card-thumb-grid" />
                                {thumb ? (
                                  <img
                                    className="card-thumb-img"
                                    src={thumb}
                                    alt={p.name}
                                    loading="lazy"
                                  />
                                ) : (
                                  <div className="card-thumb-center">
                                    <Box size={30} strokeWidth={1.8} />
                                  </div>
                                )}
                                <span className="card-thumb-ext">
                                  {p.name.split('.').pop()?.toUpperCase() || 'STEP'}
                                </span>
                                {isPub && (
                                  <span className="card-thumb-pub" title="เปิดแชร์สาธารณะอยู่">
                                    <Globe size={11} /> สาธารณะ
                                  </span>
                                )}
                              </div>
                              <div className="card-body">
                                <span className="card-badge-icon alt">
                                  <Box size={13} />
                                </span>
                                <span className="browser-name" title={p.name}>
                                  {p.name}
                                </span>
                                <span className="card-meta">
                                  {fmtCompact(p.triangleCount)} สามเหลี่ยม · {fmtBytes(p.bakedSizeBytes)}
                                </span>
                              </div>
                            </>
                          ) : (
                            <>
                              <span className="browser-icon alt">
                                <Box size={viewMode === 'extra-large' ? 28 : viewMode === 'large' ? 22 : 16} />
                              </span>
                              <span className="browser-text">
                                <span className="browser-name" title={p.name}>
                                  {p.name}
                                  {isPub && (
                                    <span className="pub-pill" title="เปิดแชร์สาธารณะอยู่">
                                      <Globe size={11} /> สาธารณะ
                                    </span>
                                  )}
                                </span>
                                <span className="browser-sub">
                                  {fmtBytes(p.bakedSizeBytes)} · {fmtCompact(p.triangleCount)} สามเหลี่ยม
                                </span>
                              </span>
                              {viewMode === 'details' && (
                                <>
                                  <span className="detail-col">{fmtBytes(p.bakedSizeBytes)}</span>
                                  <span className="detail-col">{fmtCompact(p.triangleCount)}</span>
                                  <span className="detail-col">{isPub ? 'สาธารณะ' : 'ส่วนตัว'}</span>
                                </>
                              )}
                            </>
                          )}
                        </button>
                        <div className={viewMode === 'cards' ? 'card-footer' : undefined}>
                          {viewMode === 'cards' && (
                            <span className="card-source">
                              {isPub ? <Globe size={12} /> : <Lock size={12} />}
                              <span>{isPub ? 'เปิดแชร์สาธารณะ' : 'ส่วนตัว'}</span>
                            </span>
                          )}
                          <div className="dots-wrap">
                          <button
                            type="button"
                            className={`dots-btn ${menuOpen ? 'active' : ''}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setCtxMenu(null);
                              setOpenDotsKey((prev) => (prev === dotsKey ? null : dotsKey));
                            }}
                            aria-label={`ตัวเลือกสำหรับ ${p.name}`}
                            title="ตัวเลือกเพิ่มเติม"
                          >
                            <MoreVertical size={15} />
                          </button>
                          {menuOpen && (
                            <div className="dots-menu glass" role="menu">
                              <button
                                className="dots-item"
                                onClick={() => {
                                  setOpenDotsKey(null);
                                  onOpenPrebaked(p);
                                }}
                              >
                                <Box size={14} />
                                <span>เปิดดูโมเดล</span>
                              </button>
                              {canShare && (
                                <>
                                  <button
                                    className="dots-item"
                                    disabled={isSharing}
                                    onClick={() => void handleToggleShare(p.id, p.name)}
                                  >
                                    {isPub ? <Lock size={14} /> : <Globe size={14} />}
                                    <span>
                                      {isSharing
                                        ? 'กำลังบันทึก...'
                                        : isPub
                                          ? 'ปิดแชร์สาธารณะ'
                                          : 'เปิดแชร์สาธารณะ'}
                                    </span>
                                  </button>
                                  <button
                                    className="dots-item"
                                    onClick={() => {
                                      setOpenDotsKey(null);
                                      onOpenShareModal({ id: p.id, name: p.name, isPublished: true });
                                    }}
                                  >
                                    <QrCode size={14} />
                                    <span>แชร์ลิงก์ & QR Code</span>
                                  </button>
                                  <button
                                    className="dots-item"
                                    onClick={() => void handleCopyLink(p.id)}
                                  >
                                    {copiedId === p.id ? <Check size={14} /> : <Copy size={14} />}
                                    <span>
                                      {copiedId === p.id ? 'คัดลอกลิงก์แล้ว' : 'คัดลอกลิงก์'}
                                    </span>
                                  </button>
                                </>
                              )}
                              {canDeletePrebaked && (
                                <button
                                  className="dots-item danger"
                                  onClick={() => {
                                    setOpenDotsKey(null);
                                    setConfirmDelete({ kind: 'prebaked', item: p });
                                  }}
                                >
                                  <Trash2 size={14} />
                                  <span>ลบโมเดล</span>
                                </button>
                              )}
                            </div>
                          )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        )}

        {canImport && (
          <button className="link-btn" onClick={onOpenSample}>
            <Sparkles size={14} /> ลองดูด้วยไฟล์ตัวอย่าง
          </button>
        )}
      </div>

      {ctxMenu && (
        <div
          className="ctx-menu glass"
          role="menu"
          style={{ left: ctxMenu.x, top: ctxMenu.y }}
          aria-label="มุมมองรายการไฟล์"
        >
          <div className="ctx-title">มุมมอง (View)</div>
          {VIEW_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              className={`ctx-item ${viewMode === opt.id ? 'active' : ''}`}
              role="menuitemradio"
              aria-checked={viewMode === opt.id}
              onClick={() => changeViewMode(opt.id)}
            >
              <span className="ctx-dot">{viewMode === opt.id ? '•' : ''}</span>
              <span className="ctx-icon">{opt.icon}</span>
              <span className="ctx-label">{opt.label}</span>
              <span className="ctx-en">{opt.en}</span>
            </button>
          ))}
        </div>
      )}

      {confirmDelete && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-delete-title"
          onClick={() => {
            if (!deleting) setConfirmDelete(null);
          }}
        >
          <div className="confirm-modal glass" onClick={(e) => e.stopPropagation()}>
            <div className="confirm-head">
              <div className="confirm-icon">
                <Trash2 size={20} />
              </div>
              <div>
                <h3 id="confirm-delete-title">
                  {confirmDelete.kind === 'prebaked'
                    ? 'ยืนยันการลบโมเดลที่เผยแพร่'
                    : 'ยืนยันการลบออกจากรายการล่าสุด'}
                </h3>
                <p>
                  คุณต้องการลบ <strong>{confirmDelete.item.name}</strong>{' '}
                  {confirmDelete.kind === 'prebaked'
                    ? 'ออกจากรายการโมเดลที่เผยแพร่หรือไม่?'
                    : 'ออกจากรายการไฟล์ล่าสุดบนเครื่องนี้หรือไม่?'}
                </p>
              </div>
            </div>
            <div className="confirm-actions">
              <button
                type="button"
                className="confirm-cancel"
                disabled={deleting}
                onClick={() => setConfirmDelete(null)}
              >
                ยกเลิก
              </button>
              <button
                type="button"
                className="confirm-danger"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true);
                  try {
                    if (confirmDelete.kind === 'prebaked') {
                      await onDeletePrebaked(confirmDelete.item);
                    } else {
                      await onDeleteRecent(confirmDelete.item);
                    }
                    setConfirmDelete(null);
                  } finally {
                    setDeleting(false);
                  }
                }}
              >
                {deleting ? 'กำลังลบ...' : 'ยืนยันการลบ'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

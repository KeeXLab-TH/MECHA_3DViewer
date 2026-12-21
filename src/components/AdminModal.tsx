import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Globe,
  Lock,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  UserCheck,
  Users,
  UserX,
  X,
} from 'lucide-react';
import type { AuthUser, UserStatus } from '../types/auth';
import type { PrebakedModelEntry } from '../utils/stepMeshFormat';
import {
  listAllUsersAdmin,
  listPublicModelIds,
  setModelPublicShare,
  updateUserAdmin,
  updateUserPermissionsAdmin,
} from '../lib/firebase';
import { fmtBytes, fmtCompact } from '../utils/format';

interface AdminModalProps {
  currentUser: AuthUser;
  prebaked: PrebakedModelEntry[];
  onClose: () => void;
}

type AdminSection = 'users' | 'shares';
type FilterTab = 'all' | UserStatus;

export const AdminModal: React.FC<AdminModalProps> = ({ currentUser, prebaked, onClose }) => {
  const [section, setSection] = useState<AdminSection>('users');
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [publicIds, setPublicIds] = useState<Set<string>>(new Set());
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<FilterTab>('pending');
  const [query, setQuery] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [list, pub] = await Promise.all([listAllUsersAdmin(), listPublicModelIds()]);
      setUsers(list);
      setPublicIds(pub);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'โหลดข้อมูลไม่สำเร็จ');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const runAction = async (
    target: AuthUser,
    action: 'approve' | 'reject' | 'delete' | 'make_admin' | 'make_user'
  ) => {
    if (action === 'delete' && !window.confirm('ต้องการลบบัญชีผู้ใช้นี้ถาวรใช่หรือไม่?')) {
      return;
    }
    setBusyId(target.id);
    setError(null);
    try {
      await updateUserAdmin(target, action);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ดำเนินการไม่สำเร็จ');
    } finally {
      setBusyId(null);
    }
  };

  const togglePermission = async (target: AuthUser, key: 'canImport' | 'canShare') => {
    setBusyId(target.id);
    setError(null);
    const nextVal = !target[key];
    try {
      await updateUserPermissionsAdmin(target.id, { [key]: nextVal });
      setUsers((prev) =>
        prev.map((u) => (u.id === target.id ? { ...u, [key]: nextVal } : u))
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'อัปเดตสิทธิ์ไม่สำเร็จ');
    } finally {
      setBusyId(null);
    }
  };

  const togglePublicShare = async (model: PrebakedModelEntry) => {
    const nextPublic = !publicIds.has(model.id);
    setBusyId(model.id);
    setError(null);
    const sharerName = `${currentUser.firstName} ${currentUser.lastName}`.trim() || currentUser.username;
    try {
      await setModelPublicShare(model.id, model.name, nextPublic, currentUser.id, sharerName);
      setPublicIds((prev) => {
        const next = new Set(prev);
        if (nextPublic) next.add(model.id);
        else next.delete(model.id);
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เปลี่ยนสถานะการแชร์ไม่สำเร็จ');
    } finally {
      setBusyId(null);
    }
  };

  const copyShareUrl = async (modelId: string) => {
    const url = `${window.location.origin}/?model=${encodeURIComponent(modelId)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(modelId);
      setTimeout(() => setCopiedId((prev) => (prev === modelId ? null : prev)), 1800);
    } catch {
      window.prompt('คัดลอกลิงก์แชร์สาธารณะ:', url);
    }
  };

  const counts = useMemo(() => {
    const c = { all: users.length, pending: 0, approved: 0, rejected: 0 };
    for (const u of users) c[u.status] += 1;
    return c;
  }, [users]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return users.filter((u) => {
      if (tab !== 'all' && u.status !== tab) return false;
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.email.toLowerCase().includes(q) ||
        u.firstName.toLowerCase().includes(q) ||
        u.lastName.toLowerCase().includes(q) ||
        u.phone.toLowerCase().includes(q)
      );
    });
  }, [query, tab, users]);

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="จัดการสมาชิก (Admin)">
      <div className="admin-modal glass">
        <div className="admin-head">
          <div className="admin-title">
            <Shield size={18} />
            <div>
              <h2>อนุมัติและจัดการสมาชิก (Admin)</h2>
              <p>ตรวจสอบคำขอสมัครสมาชิกใหม่และควบคุมสิทธิ์การเข้าใช้งาน</p>
            </div>
          </div>
          <div className="admin-head-actions">
            <button
              className="btn icon ghost"
              onClick={() => void loadAll()}
              title="รีเฟรชข้อมูล"
              aria-label="รีเฟรชข้อมูล"
            >
              <RefreshCw size={16} className={loading ? 'spin-icon' : ''} />
            </button>
            <button className="btn icon ghost" onClick={onClose} aria-label="ปิดหน้าต่าง">
              <X size={17} />
            </button>
          </div>
        </div>

        <div className="admin-section-bar">
          <button
            className={`admin-sec-btn ${section === 'users' ? 'active' : ''}`}
            onClick={() => setSection('users')}
          >
            <Users size={15} />
            <span>อนุมัติสมาชิก ({counts.pending > 0 ? `รอ ${counts.pending}` : counts.all})</span>
          </button>
          <button
            className={`admin-sec-btn ${section === 'shares' ? 'active' : ''}`}
            onClick={() => setSection('shares')}
          >
            <Globe size={15} />
            <span>แชร์โมเดลสาธารณะ ({publicIds.size}/{prebaked.length})</span>
          </button>
        </div>

        {section === 'users' && (
          <div className="admin-toolbar">
            <div className="admin-tabs">
              {(
                [
                  ['pending', `รออนุมัติ (${counts.pending})`],
                  ['approved', `อนุมัติแล้ว (${counts.approved})`],
                  ['rejected', `ระงับ/ปฏิเสธ (${counts.rejected})`],
                  ['all', `ทั้งหมด (${counts.all})`],
                ] as [FilterTab, string][]
              ).map(([id, label]) => (
                <button
                  key={id}
                  className={tab === id ? 'active' : ''}
                  onClick={() => setTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="admin-search">
              <Search size={15} />
              <input
                type="text"
                placeholder="ค้นหาชื่อ, username, อีเมล, เบอร์โทร..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>
        )}

        {error && (
          <div className="auth-alert error" style={{ margin: '10px 20px 0' }}>
            <ShieldAlert size={16} />
            <span>{error}</span>
          </div>
        )}

        {section === 'shares' ? (
          <div className="admin-list">
            {prebaked.length === 0 ? (
              <div className="admin-empty">ยังไม่มีโมเดลที่เผยแพร่ในระบบ (public/models)</div>
            ) : (
              prebaked.map((m) => {
                const isPub = publicIds.has(m.id);
                const isBusy = busyId === m.id;
                const shareUrl = `/?model=${m.id}`;
                return (
                  <div key={m.id} className="admin-user-row">
                    <div className="admin-user-info">
                      <div className="admin-user-top">
                        <strong>{m.name}</strong>
                        <span className={`badge ${isPub ? 'approved' : 'pending'}`}>
                          {isPub ? 'เปิดแชร์สาธารณะ' : 'ส่วนตัว (ต้องล็อกอิน)'}
                        </span>
                      </div>
                      <div className="admin-user-meta">
                        <span>{fmtBytes(m.bakedSizeBytes)}</span>
                        <span>·</span>
                        <span>{fmtCompact(m.triangleCount)} สามเหลี่ยม</span>
                        <span>·</span>
                        <code>{shareUrl}</code>
                      </div>
                    </div>

                    <div className="admin-user-actions">
                      <button
                        className={`btn sm-pill ${isPub ? 'warn' : 'ok'}`}
                        disabled={isBusy}
                        onClick={() => void togglePublicShare(m)}
                      >
                        {isPub ? <Lock size={14} /> : <Globe size={14} />}
                        {isPub ? 'ปิดแชร์สาธารณะ' : 'เปิดแชร์สาธารณะ'}
                      </button>
                      {isPub && (
                        <button
                          className="btn sm-pill"
                          onClick={() => void copyShareUrl(m.id)}
                          title="คัดลอกลิงก์สำหรับส่งให้คนที่ไม่มีบัญชี"
                        >
                          {copiedId === m.id ? <Check size={14} /> : <Copy size={14} />}
                          {copiedId === m.id ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : (
          <div className="admin-list">
          {loading && users.length === 0 ? (
            <div className="admin-empty">กำลังโหลดรายชื่อสมาชิก...</div>
          ) : filtered.length === 0 ? (
            <div className="admin-empty">ไม่มีรายการในหมวดนี้</div>
          ) : (
            filtered.map((u) => {
              const isSelf = u.id === currentUser.id;
              const isBusy = busyId === u.id;
              return (
                <div key={u.id} className="admin-user-row">
                  <div className="admin-user-info">
                    <div className="admin-user-top">
                      <strong>
                        {u.firstName} {u.lastName}
                      </strong>
                      <span className={`badge ${u.status}`}>
                        {u.status === 'pending'
                          ? 'รออนุมัติ'
                          : u.status === 'approved'
                            ? 'อนุมัติแล้ว'
                            : 'ระงับ/ปฏิเสธ'}
                      </span>
                      {u.role === 'admin' && <span className="badge admin">Admin</span>}
                      {isSelf && <span className="badge self">คุณ</span>}
                    </div>
                    <div className="admin-user-meta">
                      <span>@{u.username}</span>
                      <span>·</span>
                      <span>{u.email}</span>
                      <span>·</span>
                      <span>โทร: {u.phone}</span>
                      <span>·</span>
                      <span>สมัครเมื่อ {new Date(u.createdAt).toLocaleString('th-TH')}</span>
                    </div>
                    {u.status === 'approved' && u.role !== 'admin' && (
                      <div className="admin-perm-row">
                        <label className="perm-toggle">
                          <input
                            type="checkbox"
                            checked={u.canImport}
                            disabled={isBusy}
                            onChange={() => void togglePermission(u, 'canImport')}
                          />
                          <span>อนุญาตให้นำเข้าไฟล์</span>
                        </label>
                        <label className="perm-toggle">
                          <input
                            type="checkbox"
                            checked={u.canShare}
                            disabled={isBusy}
                            onChange={() => void togglePermission(u, 'canShare')}
                          />
                          <span>อนุญาตให้เปิดแชร์</span>
                        </label>
                      </div>
                    )}
                  </div>

                  <div className="admin-user-actions">
                    {u.status !== 'approved' && (
                      <button
                        className="btn sm-pill ok"
                        disabled={isBusy}
                        onClick={() => void runAction(u, 'approve')}
                      >
                        <Check size={14} />
                        อนุมัติ
                      </button>
                    )}
                    {!isSelf && u.status !== 'rejected' && (
                      <button
                        className="btn sm-pill warn"
                        disabled={isBusy}
                        onClick={() => void runAction(u, 'reject')}
                      >
                        <UserX size={14} />
                        {u.status === 'pending' ? 'ปฏิเสธ' : 'ระงับ'}
                      </button>
                    )}
                    {!isSelf && u.status === 'approved' && (
                      <button
                        className="btn sm-pill"
                        disabled={isBusy}
                        onClick={() =>
                          void runAction(u, u.role === 'admin' ? 'make_user' : 'make_admin')
                        }
                        title={u.role === 'admin' ? 'ลดเป็นสมาชิกทั่วไป' : 'ตั้งเป็น Admin'}
                      >
                        <UserCheck size={14} />
                        {u.role === 'admin' ? 'ลดสิทธิ์' : 'ตั้ง Admin'}
                      </button>
                    )}
                    {!isSelf && (
                      <button
                        className="btn icon sm danger-btn"
                        disabled={isBusy}
                        onClick={() => void runAction(u, 'delete')}
                        title="ลบบัญชีถาวร"
                        aria-label={`ลบ ${u.username}`}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
          </div>
        )}
      </div>
    </div>
  );
};

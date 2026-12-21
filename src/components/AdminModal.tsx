import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  RefreshCw,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  UserCheck,
  UserX,
  X,
} from 'lucide-react';
import type { AuthUser, UserStatus } from '../types/auth';

interface AdminModalProps {
  currentUser: AuthUser;
  onClose: () => void;
}

type FilterTab = 'all' | UserStatus;

export const AdminModal: React.FC<AdminModalProps> = ({ currentUser, onClose }) => {
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<FilterTab>('pending');
  const [query, setQuery] = useState('');

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/admin/users', { credentials: 'same-origin' });
      const data = (await resp.json()) as { users?: AuthUser[]; error?: string };
      if (!resp.ok || !data.users) {
        setError(data.error || 'โหลดรายชื่อผู้ใช้ไม่สำเร็จ');
      } else {
        setUsers(data.users);
      }
    } catch {
      setError('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  const runAction = async (
    userId: string,
    action: 'approve' | 'reject' | 'delete' | 'make_admin' | 'make_user'
  ) => {
    if (action === 'delete' && !window.confirm('ต้องการลบบัญชีผู้ใช้นี้ถาวรใช่หรือไม่?')) {
      return;
    }
    setBusyId(userId);
    setError(null);
    try {
      const resp = await fetch('/api/admin/users', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ userId, action }),
      });
      const data = (await resp.json()) as { users?: AuthUser[]; error?: string };
      if (!resp.ok || !data.users) {
        setError(data.error || 'ดำเนินการไม่สำเร็จ');
      } else {
        setUsers(data.users);
      }
    } catch {
      setError('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์ได้');
    } finally {
      setBusyId(null);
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
              onClick={() => void loadUsers()}
              title="รีเฟรชรายชื่อ"
              aria-label="รีเฟรชรายชื่อ"
            >
              <RefreshCw size={16} className={loading ? 'spin-icon' : ''} />
            </button>
            <button className="btn icon ghost" onClick={onClose} aria-label="ปิดหน้าต่าง">
              <X size={17} />
            </button>
          </div>
        </div>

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

        {error && (
          <div className="auth-alert error" style={{ margin: '0 20px 10px' }}>
            <ShieldAlert size={16} />
            <span>{error}</span>
          </div>
        )}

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
                  </div>

                  <div className="admin-user-actions">
                    {u.status !== 'approved' && (
                      <button
                        className="btn sm-pill ok"
                        disabled={isBusy}
                        onClick={() => void runAction(u.id, 'approve')}
                      >
                        <Check size={14} />
                        อนุมัติ
                      </button>
                    )}
                    {!isSelf && u.status !== 'rejected' && (
                      <button
                        className="btn sm-pill warn"
                        disabled={isBusy}
                        onClick={() => void runAction(u.id, 'reject')}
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
                          void runAction(u.id, u.role === 'admin' ? 'make_user' : 'make_admin')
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
                        onClick={() => void runAction(u.id, 'delete')}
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
      </div>
    </div>
  );
};

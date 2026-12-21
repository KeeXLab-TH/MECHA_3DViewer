import React, { useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Lock,
  LogIn,
  Mail,
  Phone,
  ShieldCheck,
  User,
  UserPlus,
} from 'lucide-react';
import type { AuthUser } from '../types/auth';
import {
  isFirebaseConfigured,
  loginWithFirebase,
  registerWithFirebase,
} from '../lib/firebase';

interface AuthGateProps {
  initialNotice?: string | null;
  onSuccess: (user: AuthUser) => void;
}

type Mode = 'login' | 'register';

export const AuthGate: React.FC<AuthGateProps> = ({ initialNotice, onSuccess }) => {
  const [mode, setMode] = useState<Mode>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialNotice ?? null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showPass, setShowPass] = useState(false);

  // Login state
  const [identifier, setIdentifier] = useState('');
  const [loginPassword, setLoginPassword] = useState('');

  // Register state
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [regPassword, setRegPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const switchMode = (next: Mode) => {
    setMode(next);
    setError(null);
    setNotice(null);
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    setBusy(true);

    try {
      const user = await loginWithFirebase(identifier, loginPassword);
      setLoginPassword('');
      onSuccess(user);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'เข้าสู่ระบบไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);

    if (regPassword !== confirmPassword) {
      setError('รหัสผ่านและยืนยันรหัสผ่านไม่ตรงกัน');
      return;
    }

    setBusy(true);
    try {
      const res = await registerWithFirebase({
        username,
        email,
        password: regPassword,
        firstName,
        lastName,
        phone,
      });
      setRegPassword('');
      setConfirmPassword('');
      setMode('login');
      setIdentifier(username || email);
      setNotice(res.message);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'สมัครสมาชิกไม่สำเร็จ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-screen">
      <div className="auth-card glass">
        <div className="auth-brand">
          <img src="/logo-mark.png" alt="Initial Automation LAB" width={54} height={54} />
          <div>
            <h1>Initial 3D Viewer</h1>
            <p>Automation LAB · ระบบยืนยันตัวตน</p>
          </div>
        </div>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={mode === 'login' ? 'active' : ''}
            onClick={() => switchMode('login')}
          >
            <LogIn size={15} />
            เข้าสู่ระบบ
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={mode === 'register' ? 'active' : ''}
            onClick={() => switchMode('register')}
          >
            <UserPlus size={15} />
            สมัครสมาชิก
          </button>
        </div>

        {!isFirebaseConfigured && (
          <div className="auth-alert error" role="alert">
            <AlertCircle size={16} />
            <span>
              ยังไม่ได้ตั้งค่า Firebase (กรุณาเพิ่มตัวแปร VITE_FIREBASE_* ใน Environment Variables)
            </span>
          </div>
        )}

        {error && (
          <div className="auth-alert error" role="alert">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        {notice && (
          <div className="auth-alert ok" role="status">
            <CheckCircle2 size={16} />
            <span>{notice}</span>
          </div>
        )}

        {mode === 'login' ? (
          <form className="auth-form" onSubmit={(e) => void handleLogin(e)}>
            <label className="field">
              <span>Username หรือ อีเมล</span>
              <div className="input-wrap">
                <User size={16} />
                <input
                  type="text"
                  autoComplete="username"
                  placeholder="กรอก Username หรือ Email"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  required
                />
              </div>
            </label>

            <label className="field">
              <span>รหัสผ่าน</span>
              <div className="input-wrap">
                <Lock size={16} />
                <input
                  type={showPass ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="กรอกรหัสผ่าน"
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  required
                />
                <button
                  type="button"
                  className="input-eye"
                  onClick={() => setShowPass((v) => !v)}
                  aria-label={showPass ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                >
                  {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </label>

            <button type="submit" className="btn primary lg auth-submit" disabled={busy}>
              <LogIn size={17} />
              <span>{busy ? 'กำลังตรวจสอบ...' : 'เข้าสู่ระบบ'}</span>
            </button>
          </form>
        ) : (
          <form className="auth-form" onSubmit={(e) => void handleRegister(e)}>
            <div className="field-row">
              <label className="field">
                <span>ชื่อ</span>
                <div className="input-wrap">
                  <input
                    type="text"
                    autoComplete="given-name"
                    placeholder="ชื่อจริง"
                    value={firstName}
                    onChange={(e) => setFirstName(e.target.value)}
                    required
                  />
                </div>
              </label>
              <label className="field">
                <span>นามสกุล</span>
                <div className="input-wrap">
                  <input
                    type="text"
                    autoComplete="family-name"
                    placeholder="นามสกุล"
                    value={lastName}
                    onChange={(e) => setLastName(e.target.value)}
                    required
                  />
                </div>
              </label>
            </div>

            <div className="field-row">
              <label className="field">
                <span>Username</span>
                <div className="input-wrap">
                  <User size={15} />
                  <input
                    type="text"
                    autoComplete="username"
                    placeholder="เช่น somchai_01"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                  />
                </div>
              </label>
              <label className="field">
                <span>เบอร์โทรศัพท์</span>
                <div className="input-wrap">
                  <Phone size={15} />
                  <input
                    type="tel"
                    autoComplete="tel"
                    placeholder="08x-xxx-xxxx"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    required
                  />
                </div>
              </label>
            </div>

            <label className="field">
              <span>อีเมล</span>
              <div className="input-wrap">
                <Mail size={15} />
                <input
                  type="email"
                  autoComplete="email"
                  placeholder="name@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                />
              </div>
            </label>

            <div className="field-row">
              <label className="field">
                <span>รหัสผ่าน (อย่างน้อย 8 ตัว)</span>
                <div className="input-wrap">
                  <Lock size={15} />
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="อย่างน้อย 8 ตัวอักษร"
                    minLength={8}
                    value={regPassword}
                    onChange={(e) => setRegPassword(e.target.value)}
                    required
                  />
                </div>
              </label>
              <label className="field">
                <span>ยืนยันรหัสผ่าน</span>
                <div className="input-wrap">
                  <Lock size={15} />
                  <input
                    type={showPass ? 'text' : 'password'}
                    autoComplete="new-password"
                    placeholder="พิมพ์รหัสผ่านอีกครั้ง"
                    minLength={8}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    required
                  />
                  <button
                    type="button"
                    className="input-eye"
                    onClick={() => setShowPass((v) => !v)}
                    aria-label={showPass ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'}
                  >
                    {showPass ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </label>
            </div>

            <button type="submit" className="btn primary lg auth-submit" disabled={busy}>
              <UserPlus size={17} />
              <span>{busy ? 'กำลังส่งคำขอ...' : 'สมัครสมาชิก'}</span>
            </button>
          </form>
        )}

        <div className="auth-foot">
          <ShieldCheck size={14} />
          <span>รหัสผ่านเข้ารหัสด้วย Firebase Auth (scrypt) และต้องผ่านการอนุมัติจาก Admin</span>
        </div>
      </div>
    </div>
  );
};

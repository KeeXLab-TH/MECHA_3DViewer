import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, Download, Globe, Lock, QrCode, Share2, X } from 'lucide-react';

interface ShareModalProps {
  modelId: string;
  modelName: string;
  isPublic: boolean;
  sharedByName?: string | null;
  isPublishedOnServer: boolean;
  canTogglePublic: boolean;
  onTogglePublic: () => Promise<void>;
  onClose: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  modelId,
  modelName,
  isPublic,
  sharedByName,
  isPublishedOnServer,
  canTogglePublic,
  onTogglePublic,
  onClose,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  const shareUrl = `${window.location.origin}/?model=${encodeURIComponent(modelId)}`;

  useEffect(() => {
    let cancelled = false;
    void QRCode.toDataURL(shareUrl, {
      width: 240,
      margin: 2,
      color: {
        dark: '#0f2d5c',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [shareUrl]);

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      window.prompt('คัดลอกลิงก์แชร์:', shareUrl);
    }
  };

  const downloadQr = () => {
    if (!qrDataUrl) return;
    const a = document.createElement('a');
    a.href = qrDataUrl;
    a.download = `qr-${modelId}.png`;
    a.click();
  };

  const handleToggle = async () => {
    setBusy(true);
    try {
      await onTogglePublic();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="แชร์โมเดล">
      <div className="share-modal glass">
        <div className="admin-head">
          <div className="admin-title">
            <Share2 size={18} />
            <div>
              <h2>แชร์โมเดล 3D</h2>
              <p>{modelName}</p>
            </div>
          </div>
          <button className="btn icon ghost" onClick={onClose} aria-label="ปิดหน้าต่าง">
            <X size={17} />
          </button>
        </div>

        <div className="share-body">
          <div className="share-status-card">
            <div className="share-status-info">
              <div className="share-status-top">
                {isPublic ? <Globe size={16} className="ok-ico" /> : <Lock size={16} />}
                <strong>{isPublic ? 'เปิดแชร์สาธารณะอยู่' : 'ส่วนตัว (ต้องเข้าสู่ระบบ)'}</strong>
              </div>
              <p>
                {isPublic
                  ? sharedByName
                    ? `ผู้ที่ไม่มีบัญชีสามารถสแกน QR Code เปิดดูได้ (แสดงชื่อ: แชร์โดย ${sharedByName})`
                    : 'ผู้ที่ไม่มีบัญชีสามารถสแกน QR Code หรือเปิดลิงก์นี้เพื่อดูโมเดล 3D ได้ทันที'
                  : 'เมื่อปิดแชร์สาธารณะ ผู้ที่ไม่มีบัญชีจะเปิดลิงก์นี้ไม่ได้'}
              </p>
            </div>
            {canTogglePublic && (
              <button
                type="button"
                className={`btn sm-pill ${isPublic ? 'warn' : 'ok'}`}
                disabled={busy}
                onClick={() => void handleToggle()}
              >
                {isPublic ? <Lock size={14} /> : <Globe size={14} />}
                <span>{busy ? 'กำลังบันทึก...' : isPublic ? 'ปิดแชร์' : 'เปิดแชร์สาธารณะ'}</span>
              </button>
            )}
          </div>

          {!isPublishedOnServer && (
            <div className="auth-alert error">
              <span>
                ไฟล์นี้อยู่เฉพาะในเครื่องของคุณ (ยังไม่ได้ pre-bake ลง public/models) — ผู้ใช้อื่นที่ไม่มีไฟล์นี้อาจเปิดผ่านลิงก์สาธารณะไม่ได้
              </span>
            </div>
          )}

          <div className="qr-box">
            {qrDataUrl ? (
              <img src={qrDataUrl} alt={`QR Code สำหรับ ${modelName}`} width={200} height={200} />
            ) : (
              <div className="qr-placeholder">
                <QrCode size={42} />
                <span>กำลังสร้าง QR Code...</span>
              </div>
            )}
          </div>

          <div className="share-url-row">
            <input type="text" readOnly value={shareUrl} onClick={(e) => e.currentTarget.select()} />
            <button type="button" className="btn primary" onClick={() => void copyLink()}>
              {copied ? <Check size={15} /> : <Copy size={15} />}
              <span>{copied ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}</span>
            </button>
          </div>

          {qrDataUrl && (
            <button type="button" className="btn share-dl-btn" onClick={downloadQr}>
              <Download size={15} />
              <span>ดาวน์โหลด QR Code (PNG)</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export type NodeReq = IncomingMessage & { body?: unknown };
export type NodeRes = ServerResponse;

const FIREBASE_PROJECT_ID =
  process.env.VITE_FIREBASE_PROJECT_ID?.trim() || 'mce2023-c4b3a';
const FIREBASE_API_KEY =
  process.env.VITE_FIREBASE_API_KEY?.trim() || 'AIzaSyBIlF9q5Sk-SLL-xnuTkqCqznvjNHlq30g';

const MAX_CHUNK_BYTES = 3 * 1024 * 1024; // 3 MB (< 4.5 MB Vercel Serverless limit)

function getDriveConfig() {
  const scriptUrl = process.env.GOOGLE_DRIVE_SCRIPT_URL?.trim() ?? '';
  const clientEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL?.trim() ?? '';
  const rawKey = process.env.GOOGLE_PRIVATE_KEY?.trim() ?? '';
  const privateKey = rawKey.replace(/\\n/g, '\n');
  const folderId = process.env.GOOGLE_DRIVE_FOLDER_ID?.trim() ?? '';
  return { scriptUrl, clientEmail, privateKey, folderId };
}

export function isDriveConfigured(): boolean {
  const { scriptUrl, clientEmail, privateKey, folderId } = getDriveConfig();
  return Boolean((scriptUrl && folderId) || (clientEmail && privateKey && folderId));
}

function sendJson(res: NodeRes, status: number, data: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

async function readRawBody(req: NodeReq, maxBytes = 4 * 1024 * 1024): Promise<Buffer> {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  if (req.body && typeof req.body === 'object') {
    return Buffer.from(JSON.stringify(req.body), 'utf8');
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        reject(new Error('Payload too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

let cachedToken: { token: string; expiresAt: number } | null = null;

async function getDriveAccessToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.expiresAt - 60 > now) {
    return cachedToken.token;
  }

  const { clientEmail, privateKey } = getDriveConfig();
  if (!clientEmail || !privateKey) {
    throw new Error('ยังไม่ได้ตั้งค่า Google Service Account');
  }

  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: clientEmail,
      scope: 'https://www.googleapis.com/auth/drive',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
  ).toString('base64url');

  const unsigned = `${header}.${claim}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsigned);
  const signature = signer.sign(privateKey, 'base64url');
  const assertion = `${unsigned}.${signature}`;

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Google OAuth error (${resp.status}): ${errText}`);
  }

  const data = (await resp.json()) as { access_token: string; expires_in: number };
  cachedToken = {
    token: data.access_token,
    expiresAt: now + (data.expires_in || 3600),
  };
  return cachedToken.token;
}

async function verifyFirebaseImporter(req: NodeReq): Promise<{ uid: string } | null> {
  const authHeader = String(req.headers.authorization ?? '');
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  if (!idToken) return null;

  const lookupResp = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${FIREBASE_API_KEY}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken }),
    }
  );
  if (!lookupResp.ok) return null;
  const lookupData = (await lookupResp.json()) as { users?: Array<{ localId?: string }> };
  const uid = lookupData.users?.[0]?.localId;
  if (!uid) return null;

  const userDocResp = await fetch(
    `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${uid}`,
    {
      headers: { Authorization: `Bearer ${idToken}` },
    }
  );
  if (!userDocResp.ok) return null;
  const userDoc = (await userDocResp.json()) as {
    fields?: {
      status?: { stringValue?: string };
      role?: { stringValue?: string };
      canImport?: { booleanValue?: boolean };
    };
  };

  const fields = userDoc.fields;
  if (!fields || fields.status?.stringValue !== 'approved') return null;
  const isAdmin = fields.role?.stringValue === 'admin';
  const canImport = fields.canImport?.booleanValue !== false;
  if (!isAdmin && !canImport) return null;

  return { uid };
}

export async function handleDriveStatus(req: NodeReq, res: NodeRes): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  sendJson(res, 200, { configured: isDriveConfigured() });
}

export async function handleDriveUpload(req: NodeReq, res: NodeRes): Promise<void> {
  if (!isDriveConfigured()) {
    sendJson(res, 501, { error: 'Google Drive ยังไม่ได้ตั้งค่า Environment Variables' });
    return;
  }

  try {
    const importer = await verifyFirebaseImporter(req);
    if (!importer) {
      sendJson(res, 403, { error: 'บัญชีของคุณไม่มีสิทธิ์อัปโหลดไฟล์ขึ้น Google Drive' });
      return;
    }

    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const action = reqUrl.searchParams.get('action') || 'init';

    if (action === 'init' && req.method === 'POST') {
      const raw = await readRawBody(req, 64 * 1024);
      const body = JSON.parse(raw.toString('utf8')) as {
        fileName?: string;
        totalSize?: number;
      };
      const fileName = String(body.fileName ?? '').replace(/[^a-zA-Z0-9._-]/g, '_');
      const totalSize = Number(body.totalSize ?? 0);
      if (!fileName || totalSize <= 0) {
        sendJson(res, 400, { error: 'ข้อมูลไฟล์ไม่ถูกต้อง' });
        return;
      }

      const { scriptUrl, folderId } = getDriveConfig();

      if (scriptUrl) {
        const scriptResp = await fetch(scriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'init', fileName, totalSize, folderId }),
          redirect: 'follow',
        });
        const scriptJson = (await scriptResp.json()) as {
          uploadUrl?: string;
          existingFileId?: string | null;
          error?: string;
        };
        if (!scriptResp.ok || !scriptJson.uploadUrl) {
          sendJson(res, 502, {
            error: scriptJson.error || `Google Drive script init failed (${scriptResp.status})`,
          });
          return;
        }
        sendJson(res, 200, {
          uploadUrl: scriptJson.uploadUrl,
          existingFileId: scriptJson.existingFileId ?? null,
        });
        return;
      }

      const token = await getDriveAccessToken();

      // Check if a file with the exact same name already exists in the folder -> overwrite it!
      const q = encodeURIComponent(
        `'${folderId}' in parents and name = '${fileName}' and trashed = false`
      );
      const searchResp = await fetch(
        `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
        { headers: { Authorization: `Bearer ${token}` } }
      );
      const searchJson = searchResp.ok
        ? ((await searchResp.json()) as { files?: Array<{ id: string }> })
        : {};
      const existingId = searchJson.files?.[0]?.id;

      const initUrl = existingId
        ? `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=resumable&supportsAllDrives=true`
        : `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&supportsAllDrives=true`;

      const metadata = existingId ? { name: fileName } : { name: fileName, parents: [folderId] };
      const initResp = await fetch(initUrl, {
        method: existingId ? 'PATCH' : 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': 'application/octet-stream',
          'X-Upload-Content-Length': String(totalSize),
        },
        body: JSON.stringify(metadata),
      });

      if (!initResp.ok) {
        const errText = await initResp.text();
        sendJson(res, 502, { error: `Google Drive init failed (${initResp.status}): ${errText}` });
        return;
      }

      const uploadUrl = initResp.headers.get('location');
      if (!uploadUrl) {
        sendJson(res, 502, { error: 'Google Drive did not return upload session URL' });
        return;
      }

      sendJson(res, 200, { uploadUrl, existingFileId: existingId ?? null });
      return;
    }

    if (action === 'chunk' && req.method === 'PUT') {
      const uploadUrl = String(req.headers['x-upload-url'] ?? '');
      const contentRange = String(req.headers['content-range'] ?? '');
      if (!uploadUrl.startsWith('https://www.googleapis.com/upload/drive/v3/') || !contentRange) {
        sendJson(res, 400, { error: 'Missing upload session or content-range' });
        return;
      }

      const chunkBuf = await readRawBody(req, 4 * 1024 * 1024);
      const putResp = await fetch(uploadUrl, {
        method: 'PUT',
        headers: {
          'Content-Length': String(chunkBuf.byteLength),
          'Content-Range': contentRange,
        },
        body: new Uint8Array(chunkBuf),
      });

      if (putResp.status === 308) {
        sendJson(res, 200, { done: false });
        return;
      }

      if (putResp.ok) {
        const fileData = (await putResp.json()) as { id: string; name?: string };
        sendJson(res, 200, { done: true, fileId: fileData.id });
        return;
      }

      const errText = await putResp.text();
      sendJson(res, 502, { error: `Google Drive chunk upload failed (${putResp.status}): ${errText}` });
      return;
    }

    sendJson(res, 405, { error: 'Method or action not allowed' });
  } catch (err) {
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Google Drive upload error',
    });
  }
}

export async function handleDriveDownload(req: NodeReq, res: NodeRes): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  if (!isDriveConfigured()) {
    sendJson(res, 501, { error: 'Google Drive is not configured' });
    return;
  }

  try {
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const fileId = reqUrl.searchParams.get('fileId')?.trim() ?? '';
    if (!/^[a-zA-Z0-9_-]{10,120}$/.test(fileId)) {
      sendJson(res, 400, { error: 'Invalid fileId' });
      return;
    }

    const start = Math.max(0, Number(reqUrl.searchParams.get('start') ?? '0'));
    const requestedEnd = Number(reqUrl.searchParams.get('end') ?? String(start + MAX_CHUNK_BYTES - 1));
    const end = Math.min(requestedEnd, start + MAX_CHUNK_BYTES - 1);

    const { scriptUrl } = getDriveConfig();
    if (scriptUrl) {
      const scriptResp = await fetch(scriptUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'downloadChunk', fileId, start, end }),
        redirect: 'follow',
      });
      const scriptJson = (await scriptResp.json()) as {
        base64?: string;
        contentRange?: string;
        error?: string;
      };
      if (!scriptResp.ok || !scriptJson.base64) {
        sendJson(res, 502, {
          error: scriptJson.error || `Google Drive script download error (${scriptResp.status})`,
        });
        return;
      }
      const buf = Buffer.from(scriptJson.base64, 'base64');
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Cache-Control', 'no-store');
      if (scriptJson.contentRange) {
        res.setHeader('X-Content-Range', scriptJson.contentRange);
      }
      res.end(buf);
      return;
    }

    const token = await getDriveAccessToken();
    const driveResp = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          Range: `bytes=${start}-${end}`,
        },
      }
    );

    if (!driveResp.ok && driveResp.status !== 206) {
      const errText = await driveResp.text();
      sendJson(res, driveResp.status, { error: `Google Drive download error: ${errText}` });
      return;
    }

    const buf = Buffer.from(await driveResp.arrayBuffer());
    const contentRange = driveResp.headers.get('content-range');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    if (contentRange) {
      res.setHeader('X-Content-Range', contentRange);
    }
    res.end(buf);
  } catch (err) {
    sendJson(res, 500, {
      error: err instanceof Error ? err.message : 'Google Drive download error',
    });
  }
}

import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  parseCookies,
  SESSION_COOKIE_NAME,
  signSessionToken,
  verifyPassword,
  verifySessionToken,
} from './authCrypto';
import {
  createPendingUser,
  findUserById,
  findUserByLogin,
  listAllUsers,
  toPublicUser,
  updateUserStatus,
  type PublicUser,
} from './userStore';

export type NodeReq = IncomingMessage & { body?: unknown };
export type NodeRes = ServerResponse;

function isSecureRequest(req: NodeReq): boolean {
  const proto = req.headers['x-forwarded-proto'];
  if (typeof proto === 'string') return proto.split(',')[0].trim() === 'https';
  return Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
}

function sendJson(res: NodeRes, status: number, data: unknown, extraHeaders?: Record<string, string>) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      res.setHeader(k, v);
    }
  }
  res.end(JSON.stringify(data));
}

async function readJsonBody<T = Record<string, unknown>>(req: NodeReq): Promise<T | null> {
  if (req.body && typeof req.body === 'object') {
    return req.body as T;
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 64 * 1024) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? (JSON.parse(raw) as T) : ({} as T));
      } catch {
        resolve(null);
      }
    });
    req.on('error', () => resolve(null));
  });
}

async function getAuthenticatedUser(req: NodeReq): Promise<PublicUser | null> {
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE_NAME];
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (!payload) return null;
  const user = await findUserById(payload.uid);
  if (!user || user.status !== 'approved') return null;
  return toPublicUser(user);
}

export async function handleMe(req: NodeReq, res: NodeRes): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) {
      sendJson(res, 200, { authenticated: false, user: null });
      return;
    }
    sendJson(res, 200, { authenticated: true, user });
  } catch (err) {
    sendJson(res, 500, {
      error: 'ระบบฐานข้อมูลยังไม่พร้อมใช้งาน (กรุณาตรวจสอบ DATABASE_URL และ AUTH_SECRET)',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function handleRegister(req: NodeReq, res: NodeRes): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const body = await readJsonBody<{
    username?: string;
    email?: string;
    password?: string;
    firstName?: string;
    lastName?: string;
    phone?: string;
  }>(req);

  if (!body) {
    sendJson(res, 400, { error: 'ข้อมูลไม่ถูกต้อง' });
    return;
  }

  const username = String(body.username ?? '').trim();
  const email = String(body.email ?? '').trim();
  const password = String(body.password ?? '');
  const firstName = String(body.firstName ?? '').trim();
  const lastName = String(body.lastName ?? '').trim();
  const phone = String(body.phone ?? '').trim();

  if (!/^[a-zA-Z0-9_.-]{3,32}$/.test(username)) {
    sendJson(res, 400, { error: 'Username ต้องเป็นภาษาอังกฤษ/ตัวเลข 3-32 ตัวอักษร (ใช้ _ . - ได้)' });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    sendJson(res, 400, { error: 'รูปแบบอีเมลไม่ถูกต้อง' });
    return;
  }
  if (password.length < 8 || password.length > 128) {
    sendJson(res, 400, { error: 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร' });
    return;
  }
  if (!firstName || !lastName) {
    sendJson(res, 400, { error: 'กรุณากรอกชื่อและนามสกุล' });
    return;
  }
  if (!/^[0-9+\-\s()]{8,20}$/.test(phone)) {
    sendJson(res, 400, { error: 'กรุณากรอกเบอร์โทรศัพท์ที่ถูกต้อง' });
    return;
  }

  try {
    const result = await createPendingUser({
      username,
      email,
      password,
      firstName,
      lastName,
      phone,
    });
    if (result.conflict) {
      sendJson(res, 409, { error: result.conflict });
      return;
    }
    const created = result.user!;
    sendJson(res, 201, {
      ok: true,
      autoApproved: created.status === 'approved',
      message:
        created.status === 'approved'
          ? 'สร้างบัญชีผู้ดูแลระบบคนแรกเรียบร้อย สามารถเข้าสู่ระบบได้ทันที'
          : 'สมัครสมาชิกสำเร็จ กรุณารอผู้ดูแลระบบ (Admin) อนุมัติก่อนเข้าใช้งาน',
    });
  } catch (err) {
    sendJson(res, 500, {
      error: 'ไม่สามารถสมัครสมาชิกได้',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function handleLogin(req: NodeReq, res: NodeRes): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const body = await readJsonBody<{ identifier?: string; password?: string }>(req);
  if (!body) {
    sendJson(res, 400, { error: 'ข้อมูลไม่ถูกต้อง' });
    return;
  }
  const identifier = String(body.identifier ?? '').trim();
  const password = String(body.password ?? '');
  if (!identifier || !password) {
    sendJson(res, 400, { error: 'กรุณากรอก Username/อีเมล และรหัสผ่าน' });
    return;
  }

  try {
    const user = await findUserByLogin(identifier);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      sendJson(res, 401, { error: 'Username/อีเมล หรือรหัสผ่านไม่ถูกต้อง' });
      return;
    }

    if (user.status === 'pending') {
      sendJson(res, 403, { error: 'บัญชีของคุณกำลังรอการอนุมัติจากผู้ดูแลระบบ (Admin)' });
      return;
    }
    if (user.status === 'rejected') {
      sendJson(res, 403, { error: 'บัญชีนี้ถูกปฏิเสธหรือระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ' });
      return;
    }

    const token = signSessionToken(user.id, user.role);
    const cookie = buildSessionCookie(token, isSecureRequest(req));
    sendJson(res, 200, { ok: true, user: toPublicUser(user) }, { 'Set-Cookie': cookie });
  } catch (err) {
    sendJson(res, 500, {
      error: 'ไม่สามารถเข้าสู่ระบบได้',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function handleLogout(req: NodeReq, res: NodeRes): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const cookie = buildClearSessionCookie(isSecureRequest(req));
  sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
}

export async function handleAdminUsers(req: NodeReq, res: NodeRes): Promise<void> {
  try {
    const current = await getAuthenticatedUser(req);
    if (!current) {
      sendJson(res, 401, { error: 'กรุณาเข้าสู่ระบบ' });
      return;
    }
    if (current.role !== 'admin') {
      sendJson(res, 403, { error: 'เฉพาะผู้ดูแลระบบ (Admin) เท่านั้นที่เข้าถึงส่วนนี้ได้' });
      return;
    }

    if (req.method === 'GET') {
      const users = await listAllUsers();
      sendJson(res, 200, { users });
      return;
    }

    if (req.method === 'POST') {
      const body = await readJsonBody<{
        userId?: string;
        action?: 'approve' | 'reject' | 'delete' | 'make_admin' | 'make_user';
      }>(req);
      const userId = String(body?.userId ?? '').trim();
      const action = body?.action;
      if (
        !userId ||
        !action ||
        !['approve', 'reject', 'delete', 'make_admin', 'make_user'].includes(action)
      ) {
        sendJson(res, 400, { error: 'คำสั่งไม่ถูกต้อง' });
        return;
      }
      if (userId === current.id && (action === 'reject' || action === 'delete' || action === 'make_user')) {
        sendJson(res, 400, { error: 'ไม่สามารถระงับ ลบ หรือลดสิทธิ์บัญชีของตัวเองได้' });
        return;
      }
      const ok = await updateUserStatus(userId, action);
      if (!ok) {
        sendJson(res, 404, { error: 'ไม่พบผู้ใช้ที่ระบุ' });
        return;
      }
      const users = await listAllUsers();
      sendJson(res, 200, { ok: true, users });
      return;
    }

    sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    sendJson(res, 500, {
      error: 'ไม่สามารถจัดการข้อมูลผู้ใช้ได้',
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

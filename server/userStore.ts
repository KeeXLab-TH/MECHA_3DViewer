import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { neon } from '@neondatabase/serverless';
import { hashPassword } from './authCrypto';

export type UserRole = 'user' | 'admin';
export type UserStatus = 'pending' | 'approved' | 'rejected';

export interface StoredUser {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  phone: string;
  role: UserRole;
  status: UserStatus;
  createdAt: string;
  approvedAt: string | null;
}

export type PublicUser = Omit<StoredUser, 'passwordHash'>;

export function toPublicUser(u: StoredUser): PublicUser {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    firstName: u.firstName,
    lastName: u.lastName,
    phone: u.phone,
    role: u.role,
    status: u.status,
    createdAt: u.createdAt,
    approvedAt: u.approvedAt,
  };
}

function getDatabaseUrl(): string | null {
  return (
    process.env.DATABASE_URL?.trim() ||
    process.env.POSTGRES_URL?.trim() ||
    process.env.NEON_DATABASE_URL?.trim() ||
    null
  );
}

const LOCAL_DB_PATH = path.resolve(process.cwd(), '.local-auth-db.json');

interface LocalDbFile {
  users: StoredUser[];
}

function readLocalDb(): LocalDbFile {
  try {
    if (!fs.existsSync(LOCAL_DB_PATH)) return { users: [] };
    const parsed = JSON.parse(fs.readFileSync(LOCAL_DB_PATH, 'utf8')) as LocalDbFile;
    return { users: Array.isArray(parsed.users) ? parsed.users : [] };
  } catch {
    return { users: [] };
  }
}

function writeLocalDb(db: LocalDbFile): void {
  fs.writeFileSync(LOCAL_DB_PATH, JSON.stringify(db, null, 2), 'utf8');
}

let pgSchemaPromise: Promise<void> | null = null;

async function ensurePgSchema(dbUrl: string) {
  const sql = neon(dbUrl);
  if (!pgSchemaPromise) {
    pgSchemaPromise = (async () => {
      await sql`
        CREATE TABLE IF NOT EXISTS app_users (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          email TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          first_name TEXT NOT NULL,
          last_name TEXT NOT NULL,
          phone TEXT NOT NULL,
          role TEXT NOT NULL DEFAULT 'user',
          status TEXT NOT NULL DEFAULT 'pending',
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          approved_at TIMESTAMPTZ
        )
      `;
    })().catch((err) => {
      pgSchemaPromise = null;
      throw err;
    });
  }
  await pgSchemaPromise;
  return sql;
}

function mapPgRow(row: Record<string, unknown>): StoredUser {
  return {
    id: String(row.id),
    username: String(row.username),
    email: String(row.email),
    passwordHash: String(row.password_hash),
    firstName: String(row.first_name),
    lastName: String(row.last_name),
    phone: String(row.phone),
    role: row.role === 'admin' ? 'admin' : 'user',
    status:
      row.status === 'approved' ? 'approved' : row.status === 'rejected' ? 'rejected' : 'pending',
    createdAt: new Date(String(row.created_at)).toISOString(),
    approvedAt: row.approved_at ? new Date(String(row.approved_at)).toISOString() : null,
  };
}

let adminBootstrapped = false;

/**
 * Seeds or syncs the initial admin account from server-side environment variables
 * (`ADMIN_USERNAME`, `ADMIN_PASSWORD` or `ADMIN_PASSWORD_HASH`, `ADMIN_EMAIL`)
 * without ever hardcoding credentials in source code.
 */
export async function ensureAdminFromEnv(): Promise<void> {
  if (adminBootstrapped) return;
  const adminUsername = process.env.ADMIN_USERNAME?.trim().toLowerCase();
  const adminPasswordHash = process.env.ADMIN_PASSWORD_HASH?.trim();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!adminUsername || (!adminPasswordHash && !adminPassword)) {
    adminBootstrapped = true;
    return;
  }

  const adminEmail = (process.env.ADMIN_EMAIL?.trim() || `${adminUsername}@admin.local`).toLowerCase();
  const passwordHash = adminPasswordHash || hashPassword(adminPassword!);

  const dbUrl = getDatabaseUrl();
  if (dbUrl) {
    const sql = await ensurePgSchema(dbUrl);
    const existing = await sql`
      SELECT id FROM app_users WHERE LOWER(username) = ${adminUsername} LIMIT 1
    `;
    if (existing.length === 0) {
      const id = crypto.randomUUID();
      await sql`
        INSERT INTO app_users (id, username, email, password_hash, first_name, last_name, phone, role, status, approved_at)
        VALUES (${id}, ${adminUsername}, ${adminEmail}, ${passwordHash}, 'System', 'Admin', '-', 'admin', 'approved', NOW())
      `;
    } else {
      await sql`
        UPDATE app_users
        SET role = 'admin', status = 'approved', approved_at = COALESCE(approved_at, NOW())
        WHERE LOWER(username) = ${adminUsername}
      `;
    }
    adminBootstrapped = true;
    return;
  }

  if (process.env.VERCEL || process.env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL environment variable is not configured');
  }

  const db = readLocalDb();
  const existing = db.users.find((u) => u.username.toLowerCase() === adminUsername);
  if (!existing) {
    db.users.push({
      id: crypto.randomUUID(),
      username: adminUsername,
      email: adminEmail,
      passwordHash,
      firstName: 'System',
      lastName: 'Admin',
      phone: '-',
      role: 'admin',
      status: 'approved',
      createdAt: new Date().toISOString(),
      approvedAt: new Date().toISOString(),
    });
    writeLocalDb(db);
  } else {
    existing.role = 'admin';
    existing.status = 'approved';
    existing.approvedAt = existing.approvedAt ?? new Date().toISOString();
    writeLocalDb(db);
  }
  adminBootstrapped = true;
}

function assertDbConfigured(): string | null {
  const dbUrl = getDatabaseUrl();
  if (!dbUrl && (process.env.VERCEL || process.env.NODE_ENV === 'production')) {
    throw new Error('DATABASE_URL environment variable is not configured');
  }
  return dbUrl;
}

export async function findUserByLogin(identifier: string): Promise<StoredUser | null> {
  await ensureAdminFromEnv();
  const norm = identifier.trim().toLowerCase();
  const dbUrl = assertDbConfigured();

  if (dbUrl) {
    const sql = await ensurePgSchema(dbUrl);
    const rows = await sql`
      SELECT * FROM app_users
      WHERE LOWER(username) = ${norm} OR LOWER(email) = ${norm}
      LIMIT 1
    `;
    return rows[0] ? mapPgRow(rows[0] as Record<string, unknown>) : null;
  }

  const db = readLocalDb();
  return (
    db.users.find((u) => u.username.toLowerCase() === norm || u.email.toLowerCase() === norm) ?? null
  );
}

export async function findUserById(id: string): Promise<StoredUser | null> {
  await ensureAdminFromEnv();
  const dbUrl = assertDbConfigured();

  if (dbUrl) {
    const sql = await ensurePgSchema(dbUrl);
    const rows = await sql`SELECT * FROM app_users WHERE id = ${id} LIMIT 1`;
    return rows[0] ? mapPgRow(rows[0] as Record<string, unknown>) : null;
  }

  const db = readLocalDb();
  return db.users.find((u) => u.id === id) ?? null;
}

export async function createPendingUser(input: {
  username: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone: string;
}): Promise<{ user?: PublicUser; conflict?: string }> {
  await ensureAdminFromEnv();
  const username = input.username.trim().toLowerCase();
  const email = input.email.trim().toLowerCase();
  const passwordHash = hashPassword(input.password);
  const dbUrl = assertDbConfigured();

  if (dbUrl) {
    const sql = await ensurePgSchema(dbUrl);
    const existing = await sql`
      SELECT username, email FROM app_users
      WHERE LOWER(username) = ${username} OR LOWER(email) = ${email}
      LIMIT 1
    `;
    if (existing.length > 0) {
      const row = existing[0] as { username: string; email: string };
      return {
        conflict:
          row.username.toLowerCase() === username
            ? 'Username นี้ถูกใช้งานแล้ว'
            : 'อีเมลนี้ถูกใช้งานแล้ว',
      };
    }

    const totalRows = await sql`SELECT COUNT(*)::int AS count FROM app_users`;
    const isFirstUserNoEnvAdmin =
      Number((totalRows[0] as { count: number }).count) === 0 && !process.env.ADMIN_USERNAME;

    const id = crypto.randomUUID();
    const role: UserRole = isFirstUserNoEnvAdmin ? 'admin' : 'user';
    const status: UserStatus = isFirstUserNoEnvAdmin ? 'approved' : 'pending';

    const inserted = await sql`
      INSERT INTO app_users (id, username, email, password_hash, first_name, last_name, phone, role, status, approved_at)
      VALUES (
        ${id},
        ${username},
        ${email},
        ${passwordHash},
        ${input.firstName.trim()},
        ${input.lastName.trim()},
        ${input.phone.trim()},
        ${role},
        ${status},
        ${status === 'approved' ? new Date().toISOString() : null}
      )
      RETURNING *
    `;
    return { user: toPublicUser(mapPgRow(inserted[0] as Record<string, unknown>)) };
  }

  const db = readLocalDb();
  const dupUser = db.users.find((u) => u.username.toLowerCase() === username);
  if (dupUser) return { conflict: 'Username นี้ถูกใช้งานแล้ว' };
  const dupEmail = db.users.find((u) => u.email.toLowerCase() === email);
  if (dupEmail) return { conflict: 'อีเมลนี้ถูกใช้งานแล้ว' };

  const isFirstUserNoEnvAdmin = db.users.length === 0 && !process.env.ADMIN_USERNAME;
  const role: UserRole = isFirstUserNoEnvAdmin ? 'admin' : 'user';
  const status: UserStatus = isFirstUserNoEnvAdmin ? 'approved' : 'pending';
  const now = new Date().toISOString();

  const created: StoredUser = {
    id: crypto.randomUUID(),
    username,
    email,
    passwordHash,
    firstName: input.firstName.trim(),
    lastName: input.lastName.trim(),
    phone: input.phone.trim(),
    role,
    status,
    createdAt: now,
    approvedAt: status === 'approved' ? now : null,
  };
  db.users.push(created);
  writeLocalDb(db);
  return { user: toPublicUser(created) };
}

export async function listAllUsers(): Promise<PublicUser[]> {
  await ensureAdminFromEnv();
  const dbUrl = assertDbConfigured();

  if (dbUrl) {
    const sql = await ensurePgSchema(dbUrl);
    const rows = await sql`
      SELECT id, username, email, first_name, last_name, phone, role, status, created_at, approved_at
      FROM app_users
      ORDER BY
        CASE status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,
        created_at DESC
    `;
    return rows.map((r) => mapPgRow({ ...(r as Record<string, unknown>), password_hash: '' })).map(toPublicUser);
  }

  const db = readLocalDb();
  const order = { pending: 0, approved: 1, rejected: 2 };
  return [...db.users]
    .sort((a, b) => order[a.status] - order[b.status] || b.createdAt.localeCompare(a.createdAt))
    .map(toPublicUser);
}

export async function updateUserStatus(
  targetId: string,
  action: 'approve' | 'reject' | 'delete' | 'make_admin' | 'make_user'
): Promise<boolean> {
  const dbUrl = assertDbConfigured();

  if (dbUrl) {
    const sql = await ensurePgSchema(dbUrl);
    if (action === 'delete') {
      const res = await sql`DELETE FROM app_users WHERE id = ${targetId} RETURNING id`;
      return res.length > 0;
    }
    if (action === 'approve') {
      const res = await sql`
        UPDATE app_users SET status = 'approved', approved_at = NOW()
        WHERE id = ${targetId} RETURNING id
      `;
      return res.length > 0;
    }
    if (action === 'reject') {
      const res = await sql`
        UPDATE app_users SET status = 'rejected'
        WHERE id = ${targetId} RETURNING id
      `;
      return res.length > 0;
    }
    if (action === 'make_admin' || action === 'make_user') {
      const nextRole = action === 'make_admin' ? 'admin' : 'user';
      const res = await sql`
        UPDATE app_users SET role = ${nextRole}
        WHERE id = ${targetId} RETURNING id
      `;
      return res.length > 0;
    }
    return false;
  }

  const db = readLocalDb();
  const idx = db.users.findIndex((u) => u.id === targetId);
  if (idx === -1) return false;
  if (action === 'delete') {
    db.users.splice(idx, 1);
  } else if (action === 'approve') {
    db.users[idx].status = 'approved';
    db.users[idx].approvedAt = db.users[idx].approvedAt ?? new Date().toISOString();
  } else if (action === 'reject') {
    db.users[idx].status = 'rejected';
  } else if (action === 'make_admin') {
    db.users[idx].role = 'admin';
  } else if (action === 'make_user') {
    db.users[idx].role = 'user';
  }
  writeLocalDb(db);
  return true;
}

import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  initializeFirestore,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  type Firestore,
  type Timestamp,
} from 'firebase/firestore';
import type { AuthUser, UserRole, UserStatus } from '../types/auth';
import type { ParsedStepModel } from '../types/step';
import type { PrebakedModelEntry } from '../utils/stepMeshFormat';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim() || 'AIzaSyBIlF9q5Sk-SLL-xnuTkqCqznvjNHlq30g',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim() || 'mce2023-c4b3a.firebaseapp.com',
  databaseURL:
    import.meta.env.VITE_FIREBASE_DATABASE_URL?.trim() ||
    'https://mce2023-c4b3a-default-rtdb.firebaseio.com',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim() || 'mce2023-c4b3a',
  storageBucket:
    import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim() || 'mce2023-c4b3a.firebasestorage.app',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID?.trim() || '342551489220',
  appId:
    import.meta.env.VITE_FIREBASE_APP_ID?.trim() || '1:342551489220:web:f2dceb89bb0b897f89f791',
  measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID?.trim() || 'G-1ZFSHPKF1D',
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.authDomain && firebaseConfig.projectId && firebaseConfig.appId
);

let app: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;
let registrationInProgress = false;

if (isFirebaseConfigured) {
  app = initializeApp(firebaseConfig);
  authInstance = getAuth(app);
  dbInstance = initializeFirestore(app, {
    experimentalAutoDetectLongPolling: true,
  });
}

function withTimeout<T>(promise: Promise<T>, ms = 12000, msg?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(
        new Error(
          msg ||
            'เชื่อมต่อ Firebase นานเกินไป กรุณาตรวจสอบว่าเปิด Firestore Database และ Email/Password แล้ว'
        )
      );
    }, ms);
    promise.then(
      (val) => {
        window.clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function requireFirebase(): { auth: Auth; db: Firestore } {
  if (!authInstance || !dbInstance) {
    throw new Error(
      'ยังไม่ได้ตั้งค่า Firebase Environment Variables (VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_APP_ID)'
    );
  }
  return { auth: authInstance, db: dbInstance };
}

function formatTs(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof (val as Timestamp).toDate === 'function') {
    return (val as Timestamp).toDate().toISOString();
  }
  return new Date().toISOString();
}

function mapUserDoc(uid: string, data: Record<string, unknown>): AuthUser {
  const role: UserRole = data.role === 'admin' ? 'admin' : 'user';
  const status: UserStatus =
    data.status === 'approved' ? 'approved' : data.status === 'rejected' ? 'rejected' : 'pending';
  return {
    id: uid,
    username: String(data.username ?? ''),
    email: String(data.email ?? ''),
    firstName: String(data.firstName ?? ''),
    lastName: String(data.lastName ?? ''),
    phone: String(data.phone ?? ''),
    role,
    status,
    canImport: role === 'admin' || data.canImport !== false,
    canShare: role === 'admin' || data.canShare !== false,
    createdAt: formatTs(data.createdAt),
    approvedAt: data.approvedAt ? formatTs(data.approvedAt) : null,
  };
}

function mapFirebaseError(err: unknown): string {
  const code = (err as { code?: string })?.code ?? '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Username/อีเมล หรือรหัสผ่านไม่ถูกต้อง';
    case 'auth/email-already-in-use':
      return 'อีเมลนี้ถูกใช้งานแล้ว';
    case 'auth/weak-password':
      return 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร';
    case 'auth/invalid-email':
      return 'รูปแบบอีเมลไม่ถูกต้อง';
    case 'auth/too-many-requests':
      return 'พยายามเข้าสู่ระบบบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่';
    case 'permission-denied':
      return 'ไม่มีสิทธิ์เข้าถึงข้อมูล (กรุณา Publish กฎใน Firestore Database -> Rules)';
    case 'unavailable':
      return 'ไม่สามารถติดต่อ Firestore Database ได้ (ตรวจสอบว่าสร้าง Firestore Database ใน Firebase Console แล้ว)';
    default:
      return err instanceof Error ? err.message : 'เกิดข้อผิดพลาดในการเชื่อมต่อ Firebase';
  }
}

export async function registerWithFirebase(input: {
  username: string;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  phone: string;
}): Promise<{ message: string }> {
  const { auth, db } = requireFirebase();
  const username = input.username.trim().toLowerCase();
  const email = input.email.trim().toLowerCase();
  const firstName = input.firstName.trim();
  const lastName = input.lastName.trim();
  const phone = input.phone.trim();

  if (!/^[a-z0-9_.-]{3,32}$/.test(username)) {
    throw new Error('Username ต้องเป็นภาษาอังกฤษ/ตัวเลข 3-32 ตัวอักษร (ใช้ _ . - ได้)');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('รูปแบบอีเมลไม่ถูกต้อง');
  }
  if (input.password.length < 8) {
    throw new Error('รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร');
  }
  if (!firstName || !lastName) {
    throw new Error('กรุณากรอกชื่อและนามสกุล');
  }
  if (!/^[0-9+\-\s()]{8,20}$/.test(phone)) {
    throw new Error('กรุณากรอกเบอร์โทรศัพท์ที่ถูกต้อง');
  }

  registrationInProgress = true;
  try {
    // Check if username is already taken
    const lookupRef = doc(db, 'username_lookup', username);
    const existingLookup = await withTimeout(getDoc(lookupRef));
    if (existingLookup.exists()) {
      throw new Error('Username นี้ถูกใช้งานแล้ว');
    }

    const cred = await withTimeout(createUserWithEmailAndPassword(auth, email, input.password));
    const uid = cred.user.uid;

    try {
      await withTimeout(
        setDoc(doc(db, 'users', uid), {
          username,
          email,
          firstName,
          lastName,
          phone,
          role: 'user',
          status: 'pending',
          canImport: true,
          canShare: true,
          createdAt: serverTimestamp(),
          approvedAt: null,
        })
      );
      await withTimeout(setDoc(lookupRef, { email, uid }));
    } catch (writeErr) {
      // Clean up auth user if Firestore write fails
      await cred.user.delete().catch(() => {});
      throw writeErr;
    }

    // Sign out immediately so pending users cannot enter before Admin approves
    await signOut(auth);
    return {
      message: 'สมัครสมาชิกสำเร็จ กรุณารอผู้ดูแลระบบ (Admin) อนุมัติก่อนเข้าใช้งาน',
    };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  } finally {
    registrationInProgress = false;
  }
}

export async function loginWithFirebase(identifier: string, password: string): Promise<AuthUser> {
  const { auth, db } = requireFirebase();
  const clean = identifier.trim().toLowerCase();
  if (!clean || !password) {
    throw new Error('กรุณากรอก Username/อีเมล และรหัสผ่าน');
  }

  try {
    let email = clean;
    if (!clean.includes('@')) {
      const lookupSnap = await withTimeout(getDoc(doc(db, 'username_lookup', clean)));
      if (!lookupSnap.exists()) {
        throw new Error('Username/อีเมล หรือรหัสผ่านไม่ถูกต้อง');
      }
      email = String(lookupSnap.data().email ?? '');
      if (!email) {
        throw new Error('Username/อีเมล หรือรหัสผ่านไม่ถูกต้อง');
      }
    }

    const cred = await withTimeout(signInWithEmailAndPassword(auth, email, password));
    const profileSnap = await withTimeout(getDoc(doc(db, 'users', cred.user.uid)));
    if (!profileSnap.exists()) {
      await signOut(auth);
      throw new Error('ไม่พบข้อมูลโปรไฟล์ผู้ใช้ในระบบ');
    }
    const profile = mapUserDoc(cred.user.uid, profileSnap.data());
    if (profile.status === 'pending') {
      await signOut(auth);
      throw new Error('บัญชีของคุณกำลังรอการอนุมัติจากผู้ดูแลระบบ (Admin)');
    }
    if (profile.status === 'rejected') {
      await signOut(auth);
      throw new Error('บัญชีนี้ถูกปฏิเสธหรือระงับการใช้งาน กรุณาติดต่อผู้ดูแลระบบ');
    }
    return profile;
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function logoutFirebase(): Promise<void> {
  if (!authInstance) return;
  await signOut(authInstance);
}

export function subscribeAuthProfile(
  onUpdate: (state: { loading: boolean; user: AuthUser | null }) => void
): () => void {
  if (!isFirebaseConfigured || !authInstance || !dbInstance) {
    onUpdate({ loading: false, user: null });
    return () => {};
  }

  const auth = authInstance;
  const db = dbInstance;
  let unsubProfile: (() => void) | null = null;

  const unsubAuth = onAuthStateChanged(auth, (fbUser) => {
    if (unsubProfile) {
      unsubProfile();
      unsubProfile = null;
    }

    if (!fbUser || registrationInProgress) {
      onUpdate({ loading: false, user: null });
      return;
    }

    unsubProfile = onSnapshot(
      doc(db, 'users', fbUser.uid),
      (snap) => {
        if (!snap.exists()) {
          void signOut(auth);
          onUpdate({ loading: false, user: null });
          return;
        }
        const profile = mapUserDoc(fbUser.uid, snap.data());
        if (profile.status !== 'approved') {
          void signOut(auth);
          onUpdate({ loading: false, user: null });
          return;
        }
        onUpdate({ loading: false, user: profile });
      },
      () => {
        onUpdate({ loading: false, user: null });
      }
    );
  });

  return () => {
    if (unsubProfile) unsubProfile();
    unsubAuth();
  };
}

export async function listAllUsersAdmin(): Promise<AuthUser[]> {
  const { db } = requireFirebase();
  try {
    const q = query(collection(db, 'users'), orderBy('createdAt', 'desc'));
    const snap = await getDocs(q);
    const list = snap.docs.map((d) => mapUserDoc(d.id, d.data()));
    const order = { pending: 0, approved: 1, rejected: 2 };
    return list.sort((a, b) => order[a.status] - order[b.status]);
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function updateUserAdmin(
  targetUser: AuthUser,
  action: 'approve' | 'reject' | 'delete' | 'make_admin' | 'make_user'
): Promise<void> {
  const { db } = requireFirebase();
  const userRef = doc(db, 'users', targetUser.id);
  try {
    if (action === 'approve') {
      await updateDoc(userRef, {
        status: 'approved',
        approvedAt: serverTimestamp(),
      });
    } else if (action === 'reject') {
      await updateDoc(userRef, { status: 'rejected' });
    } else if (action === 'make_admin') {
      await updateDoc(userRef, { role: 'admin' });
    } else if (action === 'make_user') {
      await updateDoc(userRef, { role: 'user' });
    } else if (action === 'delete') {
      await deleteDoc(userRef);
      if (targetUser.username) {
        await deleteDoc(doc(db, 'username_lookup', targetUser.username.toLowerCase())).catch(
          () => {}
        );
      }
    }
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export async function updateUserPermissionsAdmin(
  userId: string,
  patch: { canImport?: boolean; canShare?: boolean }
): Promise<void> {
  const { db } = requireFirebase();
  try {
    await withTimeout(updateDoc(doc(db, 'users', userId), patch));
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

export interface PublicShareInfo {
  isPublic: boolean;
  sharedByName: string | null;
}

export async function getPublicModelShareInfo(modelId: string): Promise<PublicShareInfo> {
  if (!dbInstance || !modelId) return { isPublic: false, sharedByName: null };
  try {
    const snap = await withTimeout(getDoc(doc(dbInstance, 'shared_models', modelId)), 8000);
    if (!snap.exists()) return { isPublic: false, sharedByName: null };
    const data = snap.data();
    return {
      isPublic: data.isPublic === true,
      sharedByName: typeof data.sharedByName === 'string' && data.sharedByName.trim() ? data.sharedByName.trim() : null,
    };
  } catch {
    return { isPublic: false, sharedByName: null };
  }
}

export async function isModelPubliclyShared(modelId: string): Promise<boolean> {
  const info = await getPublicModelShareInfo(modelId);
  return info.isPublic;
}

export async function listPublicModelMap(currentUser?: {
  id: string;
  fullName: string;
  isAdmin?: boolean;
}): Promise<Map<string, string | null>> {
  if (!dbInstance) return new Map();
  try {
    const snap = await withTimeout(getDocs(collection(dbInstance, 'shared_models')), 8000);
    const map = new Map<string, string | null>();
    for (const d of snap.docs) {
      const data = d.data();
      if (data.isPublic === true) {
        let name =
          typeof data.sharedByName === 'string' && data.sharedByName.trim()
            ? data.sharedByName.trim()
            : null;
        if (!name && currentUser) {
          if (data.updatedBy && data.updatedBy !== currentUser.id && currentUser.isAdmin) {
            try {
              const ownerSnap = await getDoc(doc(dbInstance, 'users', String(data.updatedBy)));
              if (ownerSnap.exists()) {
                const od = ownerSnap.data();
                const resolved = `${String(od.firstName ?? '')} ${String(od.lastName ?? '')}`.trim();
                if (resolved) name = resolved;
              }
            } catch {
              // ignore
            }
          }
          if (!name && (data.updatedBy === currentUser.id || currentUser.isAdmin) && currentUser.fullName) {
            name = currentUser.fullName;
          }
          if (name) {
            void updateDoc(doc(dbInstance, 'shared_models', d.id), {
              sharedByName: name,
            }).catch(() => {});
          }
        }
        map.set(d.id, name);
      }
    }
    return map;
  } catch {
    return new Map();
  }
}

export async function listPublicModelIds(): Promise<Set<string>> {
  const map = await listPublicModelMap();
  return new Set(map.keys());
}

export async function setModelPublicShare(
  modelId: string,
  modelName: string,
  isPublic: boolean,
  updatedByUid: string,
  sharedByName?: string
): Promise<void> {
  const { db } = requireFirebase();
  try {
    await withTimeout(
      setDoc(doc(db, 'shared_models', modelId), {
        isPublic,
        name: modelName,
        updatedBy: updatedByUid,
        sharedByName: sharedByName ?? '',
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}


export function makeModelSlug(fileName: string): string {
  return (
    fileName
      .trim()
      .replace(/\.(step|stp|s3dz)$/i, '')
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'model'
  );
}

function mapPublishedDoc(id: string, data: Record<string, unknown>): PrebakedModelEntry | null {
  const url = typeof data.url === 'string' ? data.url : '';
  const name = typeof data.name === 'string' ? data.name : id;
  if (!url) return null;
  return {
    id,
    name,
    url,
    version: typeof data.version === 'string' ? data.version : undefined,
    updatedAt: data.updatedAt ? formatTs(data.updatedAt) : undefined,
    bakedSizeBytes: Number(data.bakedSizeBytes ?? 0),
    sourceSizeBytes: Number(data.sourceSizeBytes ?? 0),
    triangleCount: Number(data.triangleCount ?? 0),
    vertexCount: Number(data.vertexCount ?? 0),
    instancesCount: Number(data.instancesCount ?? 1),
    hasColors: Boolean(data.hasColors),
  };
}

export async function getPublishedCloudModel(modelId: string): Promise<PrebakedModelEntry | null> {
  if (!dbInstance || !modelId) return null;
  try {
    const snap = await withTimeout(getDoc(doc(dbInstance, 'published_models', modelId)), 8000);
    if (!snap.exists()) return null;
    return mapPublishedDoc(snap.id, snap.data());
  } catch {
    return null;
  }
}

export async function listPublishedCloudModels(): Promise<PrebakedModelEntry[]> {
  if (!dbInstance) return [];
  try {
    const snap = await withTimeout(getDocs(collection(dbInstance, 'published_models')), 8000);
    const out: PrebakedModelEntry[] = [];
    for (const d of snap.docs) {
      const mapped = mapPublishedDoc(d.id, d.data());
      if (mapped) out.push(mapped);
    }
    return out;
  } catch {
    return [];
  }
}

const CLOUD_CHUNK_BYTES = 500 * 1024; // 500 KB raw -> ~667 KB base64 (< 1 MiB Firestore doc limit)

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const sliceSize = 0x8000;
  for (let i = 0; i < bytes.length; i += sliceSize) {
    const chunk = bytes.subarray(i, Math.min(i + sliceSize, bytes.length));
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export async function downloadCloudModelBytes(
  modelId: string,
  chunkCount: number,
  onProgress?: (pct: number) => void
): Promise<ArrayBuffer> {
  const { db } = requireFirebase();
  const chunks: Uint8Array[] = new Array(chunkCount);
  let completed = 0;
  let totalBytes = 0;
  const BATCH = 5;

  for (let start = 0; start < chunkCount; start += BATCH) {
    const end = Math.min(chunkCount, start + BATCH);
    await Promise.all(
      Array.from({ length: end - start }, async (_, offset) => {
        const idx = start + offset;
        const snap = await withTimeout(
          getDoc(doc(db, 'published_models', modelId, 'chunks', String(idx))),
          15000
        );
        if (!snap.exists()) {
          throw new Error(`ไม่พบข้อมูลโมเดลส่วนที่ ${idx + 1}/${chunkCount}`);
        }
        const raw = base64ToUint8(String(snap.data().data ?? ''));
        chunks[idx] = raw;
        totalBytes += raw.byteLength;
        completed += 1;
        if (onProgress) {
          onProgress(Math.min(99, Math.round((completed / chunkCount) * 100)));
        }
      })
    );
  }

  const merged = new Uint8Array(totalBytes);
  let pos = 0;
  for (const c of chunks) {
    merged.set(c, pos);
    pos += c.byteLength;
  }
  return merged.buffer;
}

export async function publishCloudModel(
  model: ParsedStepModel,
  compressedBytes: Uint8Array,
  uploadedByUid: string,
  onProgress?: (pct: number) => void
): Promise<PrebakedModelEntry> {
  const { db } = requireFirebase();
  const modelId = makeModelSlug(model.displayName);
  const chunkCount = Math.max(1, Math.ceil(compressedBytes.byteLength / CLOUD_CHUNK_BYTES));
  const version = `${compressedBytes.byteLength}-${Date.now()}`;
  const updatedIso = new Date().toISOString();
  const url = `firestore://${modelId}?chunks=${chunkCount}&v=${encodeURIComponent(version)}`;

  try {
    // Upload chunks in parallel batches of 4 (100% free Firestore Spark tier, no Storage billing!)
    let uploaded = 0;
    const BATCH = 4;
    for (let start = 0; start < chunkCount; start += BATCH) {
      const end = Math.min(chunkCount, start + BATCH);
      await Promise.all(
        Array.from({ length: end - start }, async (_, offset) => {
          const idx = start + offset;
          const from = idx * CLOUD_CHUNK_BYTES;
          const to = Math.min(compressedBytes.byteLength, from + CLOUD_CHUNK_BYTES);
          const slice = compressedBytes.subarray(from, to);
          await withTimeout(
            setDoc(doc(db, 'published_models', modelId, 'chunks', String(idx)), {
              data: uint8ToBase64(slice),
              version,
            }),
            20000
          );
          uploaded += 1;
          if (onProgress) {
            onProgress(Math.round((uploaded / chunkCount) * 100));
          }
        })
      );
    }

    await withTimeout(
      setDoc(doc(db, 'published_models', modelId), {
        name: model.displayName,
        url,
        version,
        chunkCount,
        bakedSizeBytes: compressedBytes.byteLength,
        sourceSizeBytes: model.fileSizeBytes,
        triangleCount: model.metadata.triangleCount,
        vertexCount: model.metadata.vertexCount,
        instancesCount: model.metadata.instancesCount,
        hasColors: model.metadata.hasColors,
        updatedBy: uploadedByUid,
        updatedAt: serverTimestamp(),
      })
    );

    return {
      id: modelId,
      name: model.displayName,
      url,
      version,
      updatedAt: updatedIso,
      bakedSizeBytes: compressedBytes.byteLength,
      sourceSizeBytes: model.fileSizeBytes,
      triangleCount: model.metadata.triangleCount,
      vertexCount: model.metadata.vertexCount,
      instancesCount: model.metadata.instancesCount,
      hasColors: model.metadata.hasColors,
    };
  } catch (err) {
    throw new Error(mapFirebaseError(err));
  }
}

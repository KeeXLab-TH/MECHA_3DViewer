import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, X } from 'lucide-react';
import { StepViewport } from './components/StepViewport';
import { TopBar } from './components/TopBar';
import { ToolDock, ViewBar } from './components/ToolDock';
import { Inspector, QUALITY_TOLERANCE, type Quality } from './components/Inspector';
import { EmptyState } from './components/EmptyState';
import { LoadingCard } from './components/LoadingCard';
import { DropOverlay } from './components/DropOverlay';
import { AuthGate } from './components/AuthGate';
import { AdminModal } from './components/AdminModal';
import { ShareModal } from './components/ShareModal';
import {
  deleteCloudModel,
  downloadCloudModelBytes,
  downloadDriveModelBytes,
  getPublicModelShareInfo,
  getPublishedCloudModel,
  listPublicModelMap,
  listPublishedCloudModels,
  logoutFirebase,
  makeModelSlug,
  publishCloudModel,
  setModelPublicShare,
  subscribeAuthProfile,
} from './lib/firebase';
import { SAMPLE_STEPS } from './samples/sampleSteps';
import {
  decodePrebakedStepMesh,
  encodePrebakedStepMesh,
  type PrebakedManifest,
  type PrebakedModelEntry,
} from './utils/stepMeshFormat';
import { generateModelThumbnail, saveLocalThumbnail } from './utils/modelThumbnail';
import {
  deleteCached,
  getCached,
  getLastOpened,
  listRecent,
  makeCacheKey,
  normalizeModelName,
  putCached,
  setLastOpened,
  touchCached,
  type RecentEntry,
} from './utils/modelCache';
import type {
  CameraPreset,
  DisplayMode,
  ParsedStepModel,
  ViewerSettings,
  WorkerParseRequest,
  WorkerResponse,
} from './types/step';
import type { AuthUser } from './types/auth';

const DEFAULT_SETTINGS: ViewerSettings = {
  displayMode: 'shaded-edges',
  showGrid: true,
  showAxes: false,
  showBoundingBox: false,
  autoRotate: false,
  useStepColors: true,
  modelColor: '#94a3b8',
  edgeCreaseAngle: 38,
  edgeOpacity: 0.88,
  enableCavityAO: true,
  aoStrength: 0.85,
  tolerance: QUALITY_TOLERANCE.balanced,
};

interface LoadingState {
  title: string;
  stage: string;
  startedAt: number;
}

interface PendingParse {
  key: string | null;
  displayName: string;
  fileSizeBytes: number;
}

function getModelUrlSlug(name: string): string {
  return name.trim().replace(/\.(step|stp|s3dz)$/i, '');
}

function setModelUrlParam(name: string): void {
  const slug = getModelUrlSlug(name);
  if (!slug) return;
  const url = new URL(window.location.href);
  url.searchParams.set('model', slug);
  window.history.replaceState({}, '', url.toString());
}

function mergePrebakedAndCloud(
  staticModels: PrebakedModelEntry[],
  staticGeneratedAt: string | undefined,
  cloudModels: PrebakedModelEntry[]
): PrebakedModelEntry[] {
  const map = new Map<string, PrebakedModelEntry>();
  for (const m of staticModels) {
    map.set(m.id, { ...m, updatedAt: m.updatedAt ?? staticGeneratedAt });
  }
  for (const c of cloudModels) {
    map.set(c.id, c);
  }
  return Array.from(map.values());
}

function clearModelUrlParam(): void {
  const url = new URL(window.location.href);
  if (url.searchParams.has('model')) {
    url.searchParams.delete('model');
    window.history.replaceState({}, '', url.toString());
  }
}

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [guestAllowed, setGuestAllowed] = useState(false);
  const [guestSharedByName, setGuestSharedByName] = useState<string | null>(null);
  const [authGateNotice, setAuthGateNotice] = useState<string | null>(null);
  const [adminOpen, setAdminOpen] = useState(false);

  const [model, setModel] = useState<ParsedStepModel | null>(null);
  const [settings, setSettings] = useState<ViewerSettings>(DEFAULT_SETTINGS);
  const [quality, setQuality] = useState<Quality>('balanced');
  const [inspectorOpen, setInspectorOpen] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 1100
  );
  const [loading, setLoading] = useState<LoadingState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cloudSyncMsg, setCloudSyncMsg] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [recents, setRecents] = useState<RecentEntry[]>([]);
  const [prebaked, setPrebaked] = useState<PrebakedModelEntry[]>([]);
  const [publicModelMap, setPublicModelMap] = useState<Map<string, string | null>>(new Map());
  const publicModelIds = useMemo(() => new Set(publicModelMap.keys()), [publicModelMap]);
  const [activePrebakedId, setActivePrebakedId] = useState<string | null>(null);
  const [shareTargetModal, setShareTargetModal] = useState<{
    id: string;
    name: string;
    isPublished: boolean;
  } | null>(null);
  const [copied] = useState(false);
  const [cameraCommand, setCameraCommand] = useState<{ preset: CameraPreset; seq: number } | null>(
    null
  );

  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  const pendingRef = useRef<PendingParse | null>(null);
  const lastFileRef = useRef<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);
  const authUserRef = useRef<AuthUser | null>(null);
  authUserRef.current = authUser;

  const refreshRecents = useCallback(async () => {
    setRecents(await listRecent());
  }, []);

  const syncModelToCloud = useCallback(async (parsed: ParsedStepModel, precomputedThumb?: string) => {
    const curUser = authUserRef.current;
    if (!curUser || !curUser.canImport) return;

    const slug = makeModelSlug(parsed.displayName);
    setCloudSyncMsg(`กำลังบันทึก ${slug} ลงระบบคลาวด์...`);
    try {
      const thumb = precomputedThumb ?? generateModelThumbnail(parsed);
      if (thumb) saveLocalThumbnail(slug, thumb);
      const encoded = await encodePrebakedStepMesh(parsed);
      const published = await publishCloudModel(
        parsed,
        encoded,
        curUser.id,
        (pct) => {
          setCloudSyncMsg(`กำลังบันทึก ${slug} ลงระบบคลาวด์ ${pct}%`);
        },
        thumb
      );
      setPrebaked((prev) => {
        const next = prev.filter((m) => m.id !== published.id);
        return [published, ...next];
      });
      setActivePrebakedId(published.id);
      setCloudSyncMsg(
        `บันทึก ${published.name} ลงระบบแล้ว — เปิดดูได้จากทุกเครื่องและทุกๆ ลิงก์`
      );
      window.setTimeout(() => {
        setCloudSyncMsg((prev) =>
          prev?.startsWith(`บันทึก ${published.name}`) ? null : prev
        );
      }, 4500);
    } catch (err) {
      setCloudSyncMsg(null);
      setError(
        `บันทึกขึ้นคลาวด์ไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }, []);

  // ----- Rust WebAssembly worker -----
  useEffect(() => {
    const worker = new Worker(new URL('./workers/stepWorker.ts', import.meta.url), {
      type: 'module',
    });
    workerRef.current = worker;

    worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
      const msg = event.data;
      if (msg.id !== requestIdRef.current) return;

      if (msg.type === 'progress') {
        setLoading((prev) => (prev ? { ...prev, stage: msg.stage } : prev));
      } else if (msg.type === 'result') {
        const p = pendingRef.current;
        const parsed: ParsedStepModel = {
          displayName: p?.displayName ?? 'model.step',
          fileSizeBytes: p?.fileSizeBytes ?? 0,
          positions: msg.positions,
          normals: msg.normals,
          colors: msg.colors,
          indices: msg.indices,
          metadata: msg.metadata,
        };
        setModel(parsed);
        setLoading(null);
        setError(null);
        if (p?.key) {
          setModelUrlParam(parsed.displayName);
          const thumb = generateModelThumbnail(parsed);
          if (thumb) saveLocalThumbnail(makeModelSlug(parsed.displayName), thumb);
          void putCached(p.key, parsed, thumb).then(refreshRecents);
          void syncModelToCloud(parsed, thumb);
        } else {
          clearModelUrlParam();
        }
      } else if (msg.type === 'error') {
        setLoading(null);
        setError(msg.message);
      }
    };

    worker.onerror = (err) => {
      setLoading(null);
      setError(`ตัวประมวลผลขัดข้อง: ${err.message}`);
    };

    return () => {
      worker.terminate();
      workerRef.current = null;
    };
  }, [refreshRecents, syncModelToCloud]);

  // ----- Open helpers -----
  const parseWithWorker = useCallback(
    (source: File | string, p: PendingParse, tolerance: number) => {
      const worker = workerRef.current;
      if (!worker) return;
      const id = ++requestIdRef.current;
      pendingRef.current = p;
      setActivePrebakedId(null);
      setLoading({
        title: p.displayName,
        stage: 'กำลังเริ่มประมวลผลด้วย Rust WebAssembly...',
        startedAt: Date.now(),
      });
      setError(null);
      const req: WorkerParseRequest = { type: 'parse', id, source, tolerance };
      worker.postMessage(req);
    },
    []
  );

  const openFile = useCallback(
    async (file: File, tolerance = settings.tolerance) => {
      if (authUser && !authUser.canImport) {
        setError('บัญชีของคุณไม่ได้รับสิทธิ์นำเข้าไฟล์ใหม่');
        return;
      }
      const lower = file.name.toLowerCase();
      const isStep = lower.endsWith('.step') || lower.endsWith('.stp');
      const isBaked = lower.endsWith('.s3dz');
      if (!isStep && !isBaked) {
        setError('รองรับเฉพาะไฟล์ .step, .stp และ .s3dz');
        return;
      }

      const reqId = ++requestIdRef.current;
      const key = makeCacheKey(file.name);
      setError(null);
      clearModelUrlParam();

      if (isBaked) {
        setLoading({ title: file.name, stage: 'กำลังเปิดโมเดล...', startedAt: Date.now() });
        try {
          const parsed = await decodePrebakedStepMesh(await file.arrayBuffer(), file.name, file.size);
          if (reqId !== requestIdRef.current) return;
          setModel(parsed);
          setActivePrebakedId(null);
          lastFileRef.current = null;
          setModelUrlParam(file.name);
          const thumb = generateModelThumbnail(parsed);
          if (thumb) saveLocalThumbnail(makeModelSlug(file.name), thumb);
          void putCached(key, parsed, thumb).then(refreshRecents);
          void syncModelToCloud(parsed, thumb);
        } catch (e) {
          setError(`เปิดไฟล์ไม่ได้: ${String(e)}`);
        }
        setLoading(null);
        return;
      }

      lastFileRef.current = file;
      parseWithWorker(file, { key, displayName: file.name, fileSizeBytes: file.size }, tolerance);
    },
    [authUser, parseWithWorker, refreshRecents, settings.tolerance, syncModelToCloud]
  );

  const openRecent = useCallback(
    async (entry: RecentEntry) => {
      const reqId = ++requestIdRef.current;
      setError(null);
      setLoading({ title: entry.name, stage: 'กำลังโหลดจากความจำเครื่อง...', startedAt: Date.now() });
      const cached = await getCached(entry.key);
      if (reqId !== requestIdRef.current) return;
      if (cached) {
        setModel(cached);
        setActivePrebakedId(null);
        lastFileRef.current = null;
        setModelUrlParam(entry.name);
        if (!entry.thumbnail) {
          const thumb = generateModelThumbnail(cached);
          if (thumb) {
            saveLocalThumbnail(makeModelSlug(entry.name), thumb);
            void putCached(entry.key, cached, thumb).then(refreshRecents);
          } else {
            void touchCached(entry.key).then(refreshRecents);
          }
        } else {
          void touchCached(entry.key).then(refreshRecents);
        }
      } else {
        setError('ไม่พบข้อมูลที่บันทึกไว้ กรุณาเปิดไฟล์อีกครั้ง');
        clearModelUrlParam();
        void deleteCached(entry.key).then(refreshRecents);
      }
      setLoading(null);
    },
    [refreshRecents]
  );

  const deleteRecent = useCallback(
    async (entry: RecentEntry) => {
      await deleteCached(entry.key);
      const updated = await listRecent();
      setRecents(updated);
      if (!getLastOpened() && updated.length > 0) {
        setLastOpened({ type: 'recent', key: updated[0].key, name: updated[0].name });
      }
      if (
        !activePrebakedId &&
        model &&
        normalizeModelName(model.displayName) === normalizeModelName(entry.name)
      ) {
        setModel(null);
        lastFileRef.current = null;
        clearModelUrlParam();
      }
    },
    [activePrebakedId, model]
  );

  const deletePrebaked = useCallback(
    async (entry: PrebakedModelEntry) => {
      try {
        await deleteCloudModel(entry.id);
        setPrebaked((prev) => prev.filter((m) => m.id !== entry.id));
        setPublicModelMap((prev) => {
          if (!prev.has(entry.id)) return prev;
          const next = new Map(prev);
          next.delete(entry.id);
          return next;
        });
        if (activePrebakedId === entry.id) {
          setActivePrebakedId(null);
        }
        setCloudSyncMsg(`ลบโมเดล ${entry.name} ออกจากรายการเผยแพร่แล้ว`);
        window.setTimeout(() => {
          setCloudSyncMsg((prev) =>
            prev?.startsWith(`ลบโมเดล ${entry.name}`) ? null : prev
          );
        }, 3500);
      } catch (err) {
        setError(
          `ลบโมเดลไม่สำเร็จ: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    },
    [activePrebakedId]
  );

  const openPrebaked = useCallback(
    async (
      entry: PrebakedModelEntry,
      options: { remember?: boolean; syncUrl?: boolean } = { remember: true, syncUrl: true }
    ) => {
      const reqId = ++requestIdRef.current;
      lastFileRef.current = null;
      setError(null);
      setLoading({ title: entry.name, stage: 'กำลังดาวน์โหลดโมเดล...', startedAt: Date.now() });

      try {
        let buffer: ArrayBuffer;

        if (entry.url.startsWith('drive://')) {
          const withoutScheme = entry.url.slice('drive://'.length);
          const [rawPath, rawQuery = ''] = withoutScheme.split('?');
          const fileId = rawPath.replace(/^\/+|\/+$/g, '');
          const searchParams = new URLSearchParams(rawQuery);
          const totalSize = Number(searchParams.get('size') || entry.bakedSizeBytes || '0');
          buffer = await downloadDriveModelBytes(fileId, totalSize, (pct) => {
            if (reqId === requestIdRef.current) {
              setLoading((prev) =>
                prev ? { ...prev, stage: `กำลังดาวน์โหลดโมเดล ${pct}%` } : prev
              );
            }
          });
        } else if (entry.url.startsWith('firestore://')) {
          const parsedUrl = new URL(entry.url.replace('firestore://', 'https://cloud.local/'));
          const chunkCount = Math.max(1, Number(parsedUrl.searchParams.get('chunks') || '1'));
          buffer = await downloadCloudModelBytes(entry.id, chunkCount, (pct) => {
            if (reqId === requestIdRef.current) {
              setLoading((prev) =>
                prev ? { ...prev, stage: `กำลังดาวน์โหลดโมเดล ${pct}%` } : prev
              );
            }
          });
        } else {
          const versionTag =
            entry.version ||
            `${entry.bakedSizeBytes}-${entry.sourceSizeBytes}-${entry.triangleCount}`;
          const fetchUrl = entry.url.includes('?')
            ? `${entry.url}&v=${encodeURIComponent(versionTag)}`
            : `${entry.url}?v=${encodeURIComponent(versionTag)}`;
          const resp = await fetch(fetchUrl, { cache: 'no-cache' });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          const total = Number(resp.headers.get('content-length') || entry.bakedSizeBytes || 0);

          if (resp.body && total > 512 * 1024) {
            const reader = resp.body.getReader();
            const chunks: Uint8Array[] = [];
            let received = 0;
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (reqId !== requestIdRef.current) return;
              chunks.push(value);
              received += value.byteLength;
              const pct = Math.min(99, Math.round((received / total) * 100));
              setLoading((prev) =>
                prev ? { ...prev, stage: `กำลังดาวน์โหลดโมเดล ${pct}%` } : prev
              );
            }
            const merged = new Uint8Array(received);
            let pos = 0;
            for (const c of chunks) {
              merged.set(c, pos);
              pos += c.byteLength;
            }
            buffer = merged.buffer;
          } else {
            buffer = await resp.arrayBuffer();
          }
        }

        if (reqId !== requestIdRef.current) return;
        setLoading((prev) => (prev ? { ...prev, stage: 'กำลังเตรียมฉาก 3D...' } : prev));
        const parsed = await decodePrebakedStepMesh(buffer, entry.name, entry.bakedSizeBytes);
        if (reqId !== requestIdRef.current) return;
        setModel(parsed);
        setActivePrebakedId(entry.id);
        if (!entry.thumbnail) {
          const thumb = generateModelThumbnail(parsed);
          if (thumb) {
            saveLocalThumbnail(entry.id, thumb);
            setPrebaked((prev) =>
              prev.map((m) => (m.id === entry.id ? { ...m, thumbnail: thumb } : m))
            );
          }
        }
        if (options.remember) {
          setLastOpened({ type: 'prebaked', id: entry.id, name: entry.name });
        }
        if (options.syncUrl) {
          const url = new URL(window.location.href);
          url.searchParams.set('model', entry.id);
          window.history.replaceState({}, '', url.toString());
        }
      } catch (e) {
        if (reqId === requestIdRef.current) setError(`เปิดโมเดล ${entry.name} ไม่ได้: ${String(e)}`);
      }
      if (reqId === requestIdRef.current) setLoading(null);
    },
    []
  );

  const openSample = useCallback(() => {
    const s = SAMPLE_STEPS[0];
    if (!s) return;
    lastFileRef.current = null;
    clearModelUrlParam();
    parseWithWorker(
      s.content,
      { key: null, displayName: s.fileName, fileSizeBytes: new TextEncoder().encode(s.content).length },
      settings.tolerance
    );
  }, [parseWithWorker, settings.tolerance]);

  // Hide prebaked models that have been replaced by a newly imported file with the same name
  const visiblePrebaked = useMemo(() => {
    if (recents.length === 0) return prebaked;
    const recentNames = new Set(recents.map((r) => normalizeModelName(r.name)));
    return prebaked.filter((p) => !recentNames.has(normalizeModelName(p.name)));
  }, [prebaked, recents]);

  // ----- Verify Firebase session & check public ?model= guest access on startup -----
  useEffect(() => {
    let cancelled = false;
    return subscribeAuthProfile(({ loading: checking, user }) => {
      if (cancelled) return;
      if (checking) {
        setAuthChecking(true);
        return;
      }
      setAuthUser(user);
      if (user) {
        setGuestAllowed(false);
        setGuestSharedByName(null);
        setAuthGateNotice(null);
        setAuthChecking(false);
        return;
      }

      setAdminOpen(false);
      const wantedParam = new URLSearchParams(window.location.search).get('model')?.trim() ?? '';
      if (!wantedParam) {
        setGuestAllowed(false);
        setGuestSharedByName(null);
        setAuthChecking(false);
        return;
      }

      // Unauthenticated visitor with ?model=... -> allow ONLY if that model is marked public in Firestore
      (async () => {
        try {
          const wantedSlug = makeModelSlug(wantedParam);
          const [resp, directCloud] = await Promise.all([
            fetch('/models/manifest.json', { cache: 'no-cache' }).catch(() => null),
            getPublishedCloudModel(wantedSlug),
          ]);
          const manifest = resp && resp.ok ? ((await resp.json()) as PrebakedManifest) : null;
          const staticModels = Array.isArray(manifest?.models) ? manifest.models : [];
          const models = mergePrebakedAndCloud(
            staticModels,
            manifest?.generatedAt,
            directCloud ? [directCloud] : []
          );
          const wantedNorm = normalizeModelName(wantedParam);
          const match = models.find(
            (m) =>
              normalizeModelName(m.id) === wantedNorm || normalizeModelName(m.name) === wantedNorm
          );
          if (match) {
            const shareInfo = await getPublicModelShareInfo(match.id);
            if (!cancelled && shareInfo.isPublic) {
              setPrebaked(models);
              setGuestAllowed(true);
              setGuestSharedByName(shareInfo.sharedByName);
              setAuthChecking(false);
              void openPrebaked(match, { remember: false, syncUrl: true });
              return;
            }
          }
          if (!cancelled) {
            setGuestAllowed(false);
            setGuestSharedByName(null);
            setAuthGateNotice('โมเดลนี้ไม่ได้เปิดแชร์สาธารณะ กรุณาเข้าสู่ระบบเพื่อเปิดดู');
          }
        } catch {
          if (!cancelled) {
            setGuestAllowed(false);
          }
        } finally {
          if (!cancelled) setAuthChecking(false);
        }
      })();
    });
  }, [openPrebaked]);

  // ----- Startup for signed-in users: open only if URL specifies /?model=<name>; otherwise stay on normal home screen -----
  useEffect(() => {
    if (!authUser) return;
    let cancelled = false;

    (async () => {
      const wantedParam = new URLSearchParams(window.location.search).get('model')?.trim() ?? '';

      const currentUserSummary = {
        id: authUser.id,
        fullName: `${authUser.firstName} ${authUser.lastName}`.trim() || authUser.username,
        isAdmin: authUser.role === 'admin',
      };
      const [initialRecents, manifest, pubMap, cloudModels] = await Promise.all([
        listRecent(),
        fetch('/models/manifest.json', { cache: 'no-cache' })
          .then((r) => (r.ok ? (r.json() as Promise<PrebakedManifest>) : null))
          .catch(() => null),
        listPublicModelMap(currentUserSummary),
        listPublishedCloudModels(),
      ]);

      if (cancelled) return;
      setPublicModelMap(pubMap);
      const staticModels = Array.isArray(manifest?.models) ? manifest.models : [];
      const models = mergePrebakedAndCloud(staticModels, manifest?.generatedAt, cloudModels);
      setPrebaked(models);

      // Purge any local IndexedDB copy that is older than the cloud/server version
      const cloudByNorm = new Map<string, number>();
      for (const m of models) {
        const ms = m.updatedAt ? Date.parse(m.updatedAt) : 0;
        if (Number.isFinite(ms) && ms > 0) {
          cloudByNorm.set(normalizeModelName(m.name), ms);
          cloudByNorm.set(normalizeModelName(m.id), ms);
        }
      }
      const freshRecents: RecentEntry[] = [];
      for (const r of initialRecents) {
        const cloudMs = cloudByNorm.get(normalizeModelName(r.name)) ?? 0;
        if (cloudMs > r.savedAt) {
          void deleteCached(r.key);
        } else {
          freshRecents.push(r);
        }
      }
      setRecents(freshRecents);

      // No ?model= in URL -> show normal home screen (EmptyState)
      if (!wantedParam) return;

      const wantedNorm = normalizeModelName(wantedParam);

      const matchingPrebaked = models.find(
        (m) => normalizeModelName(m.id) === wantedNorm || normalizeModelName(m.name) === wantedNorm
      );
      const publishedUpdatedMs = matchingPrebaked?.updatedAt
        ? Date.parse(matchingPrebaked.updatedAt)
        : manifest?.generatedAt
          ? Date.parse(manifest.generatedAt)
          : 0;

      // 1. Check imported recents first — unless the server/cloud published model was updated more recently
      const matchingRecent = freshRecents.find(
        (r) => normalizeModelName(r.name) === wantedNorm || r.key === wantedNorm
      );
      const serverIsNewer =
        Boolean(matchingPrebaked) &&
        Number.isFinite(publishedUpdatedMs) &&
        publishedUpdatedMs > (matchingRecent?.savedAt ?? 0);

      if (matchingRecent && !serverIsNewer) {
        const cached = await getCached(matchingRecent.key);
        if (cancelled) return;
        if (cached) {
          setModel(cached);
          setActivePrebakedId(null);
          setModelUrlParam(matchingRecent.name);
          return;
        }
      }

      // 2. Check published pre-baked models by id or file name (case-insensitive)
      if (matchingPrebaked) {
        void openPrebaked(matchingPrebaked, { remember: false, syncUrl: true });
        return;
      }

      // Not found -> keep normal home screen with a clear notice
      setError(`ไม่พบชิ้นงานชื่อ "${wantedParam}"`);
    })();

    return () => {
      cancelled = true;
    };
  }, [authUser, openPrebaked]);

  // ----- Quality change: re-process the current file -----
  const changeQuality = useCallback(
    (q: Quality) => {
      setQuality(q);
      const tol = QUALITY_TOLERANCE[q];
      setSettings((s) => ({ ...s, tolerance: tol }));
      if (lastFileRef.current) void openFile(lastFileRef.current, tol);
    },
    [openFile]
  );

  // ----- Whole-window drag & drop -----
  useEffect(() => {
    if (!authUser?.canImport) return;
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));
    const onEnter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setDragging(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragging(false);
    };
    const onOver = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const onDrop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragging(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) void openFile(file);
    };
    window.addEventListener('dragenter', onEnter);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('dragover', onOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onEnter);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [authUser, openFile]);

  const goHome = useCallback(() => {
    if (!authUser) {
      setGuestAllowed(false);
      setModel(null);
      clearModelUrlParam();
      return;
    }
    requestIdRef.current += 1;
    setModel(null);
    setActivePrebakedId(null);
    setLoading(null);
    setError(null);
    lastFileRef.current = null;
    clearModelUrlParam();
  }, [authUser]);

  const requireLogin = useCallback(() => {
    setGuestAllowed(false);
    setAuthGateNotice(null);
  }, []);

  const logout = useCallback(async () => {
    await logoutFirebase().catch(() => {});
    requestIdRef.current += 1;
    setAuthUser(null);
    setAdminOpen(false);
    setModel(null);
    setActivePrebakedId(null);
    setLoading(null);
    setError(null);
    lastFileRef.current = null;
  }, []);

  // ----- Actions -----
  const pickFile = useCallback(() => fileInputRef.current?.click(), []);
  const preset = useCallback(
    (p: CameraPreset) => setCameraCommand((prev) => ({ preset: p, seq: (prev?.seq ?? 0) + 1 })),
    []
  );
  const updateSettings = useCallback(
    (patch: Partial<ViewerSettings>) => setSettings((s) => ({ ...s, ...patch })),
    []
  );
  const setDisplayMode = useCallback(
    (displayMode: DisplayMode) => setSettings((s) => ({ ...s, displayMode })),
    []
  );
  const toggle = useCallback(
    (key: 'showGrid' | 'showAxes' | 'autoRotate' | 'showBoundingBox') =>
      setSettings((s) => ({ ...s, [key]: !s[key] })),
    []
  );

  const toggleShareById = useCallback(
    async (modelId: string, modelName: string) => {
      if (!authUser || !authUser.canShare) {
        setError('บัญชีของคุณไม่ได้รับสิทธิ์เปิดแชร์สาธารณะ');
        return;
      }
      const nextPublic = !publicModelIds.has(modelId);
      const sharerName = `${authUser.firstName} ${authUser.lastName}`.trim() || authUser.username;
      try {
        await setModelPublicShare(modelId, modelName, nextPublic, authUser.id, sharerName);
        setPublicModelMap((prev) => {
          const next = new Map(prev);
          if (nextPublic) next.set(modelId, sharerName);
          else next.delete(modelId);
          return next;
        });
      } catch (err) {
        setError(err instanceof Error ? err.message : 'เปลี่ยนสถานะการแชร์ไม่สำเร็จ');
      }
    },
    [authUser, publicModelIds]
  );

  const activeShareTarget = useMemo(() => {
    if (!model) return null;
    if (activePrebakedId) {
      const found = prebaked.find((p) => p.id === activePrebakedId);
      return {
        id: activePrebakedId,
        name: found?.name ?? model.displayName,
        isPublished: true,
      };
    }
    const norm = normalizeModelName(model.displayName);
    const matched = prebaked.find(
      (p) => normalizeModelName(p.id) === norm || normalizeModelName(p.name) === norm
    );
    if (matched) {
      return { id: matched.id, name: matched.name, isPublished: true };
    }
    const slug = model.displayName.trim().replace(/\.(step|stp|s3dz)$/i, '');
    return { id: slug || 'model', name: model.displayName, isPublished: false };
  }, [activePrebakedId, model, prebaked]);

  const activeSharedByName = useMemo(() => {
    if (!authUser) return guestSharedByName;
    if (!activeShareTarget) return null;
    return publicModelMap.get(activeShareTarget.id) ?? null;
  }, [activeShareTarget, authUser, guestSharedByName, publicModelMap]);

  const share = useCallback(() => {
    if (!activeShareTarget) return;
    setShareTargetModal(activeShareTarget);
  }, [activeShareTarget]);

  // ----- Keyboard shortcuts -----
  useEffect(() => {
    if (!authUser) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      switch (e.key.toLowerCase()) {
        case 'o':
          if (authUser.canImport) pickFile();
          break;
        case 'i':
          setInspectorOpen((v) => !v);
          break;
        case 'f':
          preset('fit');
          break;
        case 'g':
          toggle('showGrid');
          break;
        case 'x':
          toggle('showAxes');
          break;
        case 'b':
          toggle('showBoundingBox');
          break;
        case 'r':
          toggle('autoRotate');
          break;
        case '1':
          setDisplayMode('shaded-edges');
          break;
        case '2':
          setDisplayMode('shaded');
          break;
        case '3':
          setDisplayMode('wireframe');
          break;
        case '4':
          setDisplayMode('xray');
          break;
        default:
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [authUser, pickFile, preset, setDisplayMode, toggle]);

  if (authChecking) {
    return (
      <div className="app">
        <div className="stage" />
        <LoadingCard title="Initial 3D Viewer" stage="กำลังตรวจสอบสิทธิ์การเข้าใช้งาน..." startedAt={Date.now()} />
      </div>
    );
  }

  if (!authUser && !guestAllowed) {
    return (
      <div className="app">
        <div className="stage" />
        <AuthGate
          initialNotice={authGateNotice}
          onSuccess={(u) => {
            setAuthGateNotice(null);
            setGuestAllowed(false);
            setAuthUser(u);
          }}
        />
      </div>
    );
  }

  return (
    <div className="app">
      <input
        ref={fileInputRef}
        type="file"
        accept=".step,.stp,.s3dz"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void openFile(f);
          e.target.value = '';
        }}
      />

      <div className="stage">
        <StepViewport model={model} settings={settings} cameraCommand={cameraCommand} />
      </div>

      {!model && !loading && authUser && (
        <EmptyState
          dragging={dragging}
          canImport={authUser.canImport}
          canShare={authUser.canShare}
          canDeletePrebaked={authUser.role === 'admin'}
          recents={recents}
          prebaked={visiblePrebaked}
          allPrebaked={prebaked}
          publicModelIds={publicModelIds}
          onPickFile={pickFile}
          onOpenSample={openSample}
          onOpenRecent={openRecent}
          onDeleteRecent={deleteRecent}
          onOpenPrebaked={(e) => void openPrebaked(e)}
          onDeletePrebaked={deletePrebaked}
          onTogglePublicShare={toggleShareById}
          onOpenShareModal={(target) => setShareTargetModal(target)}
        />
      )}

      <TopBar
        user={authUser}
        sharedByName={activeSharedByName}
        isPublicView={Boolean((!authUser && guestAllowed) || (activeShareTarget && publicModelIds.has(activeShareTarget.id)))}
        model={model}
        recents={recents}
        prebaked={visiblePrebaked}
        inspectorOpen={inspectorOpen}
        canShare={Boolean(activeShareTarget) && (authUser ? authUser.canShare : true)}
        copied={copied}
        onPickFile={pickFile}
        onOpenRecent={openRecent}
        onDeleteRecent={deleteRecent}
        onOpenPrebaked={(e) => void openPrebaked(e)}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onShare={share}
        onGoHome={goHome}
        onOpenAdmin={() => setAdminOpen(true)}
        onLogout={() => void logout()}
        onRequireLogin={requireLogin}
      />

      {model && (
        <>
          <ToolDock
            settings={settings}
            onDisplayMode={setDisplayMode}
            onToggle={toggle}
            onFit={() => preset('fit')}
          />
          <ViewBar onPreset={preset} />
        </>
      )}

      {inspectorOpen && (
        <Inspector
          model={model}
          settings={settings}
          quality={quality}
          canReprocess={Boolean(lastFileRef.current)}
          onQuality={changeQuality}
          onUpdate={updateSettings}
          onClose={() => setInspectorOpen(false)}
        />
      )}

      {loading && <LoadingCard title={loading.title} stage={loading.stage} startedAt={loading.startedAt} />}

      {error && !loading && (
        <div className="toast glass" role="alert">
          <AlertCircle size={18} />
          <span>{error}</span>
          <button className="btn icon ghost sm" onClick={() => setError(null)} aria-label="ปิด">
            <X size={15} />
          </button>
        </div>
      )}

      {cloudSyncMsg && !loading && !error && (
        <div className="toast toast-info glass" role="status">
          <span>{cloudSyncMsg}</span>
          <button
            className="btn icon ghost sm"
            onClick={() => setCloudSyncMsg(null)}
            aria-label="ปิด"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {shareTargetModal && (
        <ShareModal
          modelId={shareTargetModal.id}
          modelName={shareTargetModal.name}
          isPublic={publicModelIds.has(shareTargetModal.id) || (!authUser && guestAllowed)}
          sharedByName={
            publicModelMap.get(shareTargetModal.id) ??
            (!authUser ? guestSharedByName : null)
          }
          isPublishedOnServer={shareTargetModal.isPublished}
          canTogglePublic={Boolean(authUser?.canShare)}
          onTogglePublic={() => toggleShareById(shareTargetModal.id, shareTargetModal.name)}
          onClose={() => setShareTargetModal(null)}
        />
      )}

      {adminOpen && authUser?.role === 'admin' && (
        <AdminModal
          currentUser={authUser}
          prebaked={prebaked}
          onClose={() => {
            setAdminOpen(false);
            if (authUser) {
              void listPublicModelMap({
                id: authUser.id,
                fullName:
                  `${authUser.firstName} ${authUser.lastName}`.trim() || authUser.username,
                isAdmin: authUser.role === 'admin',
              }).then(setPublicModelMap);
            }
          }}
        />
      )}

      <DropOverlay visible={dragging && Boolean(model)} />
    </div>
  );
}

import * as THREE from 'three';
import type { ParsedStepModel } from '../types/step';

const THUMB_STORAGE_PREFIX = 'initial-3d-viewer:thumb:';

export function getLocalThumbnail(id: string): string | undefined {
  if (!id) return undefined;
  try {
    return localStorage.getItem(`${THUMB_STORAGE_PREFIX}${id}`) ?? undefined;
  } catch {
    return undefined;
  }
}

export function saveLocalThumbnail(id: string, dataUrl: string | undefined): void {
  if (!id || !dataUrl) return;
  try {
    localStorage.setItem(`${THUMB_STORAGE_PREFIX}${id}`, dataUrl);
  } catch {
    // ignore quota errors
  }
}

export function generateModelThumbnail(model: ParsedStepModel): string | undefined {
  if (typeof document === 'undefined' || model.positions.length === 0) {
    return undefined;
  }

  const width = 360;
  const height = 220;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  let renderer: THREE.WebGLRenderer | null = null;
  let geometry: THREE.BufferGeometry | null = null;
  let material: THREE.MeshStandardMaterial | null = null;

  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'low-power',
    });
    renderer.setSize(width, height, false);
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;

    const scene = new THREE.Scene();

    const hemi = new THREE.HemisphereLight(0xffffff, 0xcbd5e1, 1.35);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xffffff, 1.45);
    keyLight.position.set(1.4, 2.2, 1.6);
    scene.add(keyLight);

    const fillLight = new THREE.DirectionalLight(0xdbeafe, 0.75);
    fillLight.position.set(-1.6, 0.6, -1.2);
    scene.add(fillLight);

    geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(model.positions, 3));
    if (model.normals.length === model.positions.length) {
      geometry.setAttribute('normal', new THREE.BufferAttribute(model.normals, 3));
    } else {
      geometry.computeVertexNormals();
    }
    if (model.indices.length > 0) {
      geometry.setIndex(new THREE.BufferAttribute(model.indices, 1));
    }

    const useColors =
      model.metadata.hasColors && model.colors.length === model.positions.length;
    if (useColors) {
      geometry.setAttribute('color', new THREE.BufferAttribute(model.colors, 3));
    }

    material = new THREE.MeshStandardMaterial({
      color: useColors ? 0xffffff : 0x60a5fa,
      vertexColors: useColors,
      metalness: 0.16,
      roughness: 0.48,
      side: THREE.DoubleSide,
    });

    const mesh = new THREE.Mesh(geometry, material);
    scene.add(mesh);

    const [minX, minY, minZ] = model.metadata.bboxMin;
    const [maxX, maxY, maxZ] = model.metadata.bboxMax;
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const dx = maxX - minX;
    const dy = maxY - minY;
    const dz = maxZ - minZ;
    const radius = Math.max(0.001, Math.hypot(dx, dy, dz) * 0.5);

    const fov = 34;
    const camera = new THREE.PerspectiveCamera(fov, width / height, radius * 0.02, radius * 20);
    const dist = (radius / Math.sin(THREE.MathUtils.degToRad(fov * 0.5))) * 1.05;
    const dir = new THREE.Vector3(1, 0.72, 1).normalize();
    camera.position.set(cx + dir.x * dist, cy + dir.y * dist, cz + dir.z * dist);
    camera.lookAt(cx, cy, cz);
    camera.updateProjectionMatrix();

    renderer.render(scene, camera);

    const webp = canvas.toDataURL('image/webp', 0.82);
    if (webp.startsWith('data:image/webp')) {
      return webp;
    }
    return canvas.toDataURL('image/png');
  } catch {
    return undefined;
  } finally {
    geometry?.dispose();
    material?.dispose();
    renderer?.dispose();
  }
}

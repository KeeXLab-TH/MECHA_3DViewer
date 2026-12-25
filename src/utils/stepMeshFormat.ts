import type { ParsedStepModel, StepMetadata } from '../types/step';

export interface PrebakedModelEntry {
  id: string;
  name: string;
  url: string;
  version?: string;
  updatedAt?: string;
  bakedSizeBytes: number;
  sourceSizeBytes: number;
  triangleCount: number;
  vertexCount: number;
  instancesCount: number;
  hasColors: boolean;
  thumbnail?: string;
}

export interface PrebakedManifest {
  generatedAt: string;
  defaultModelId: string | null;
  models: PrebakedModelEntry[];
}

function align4(n: number): number {
  return (n + 3) & ~3;
}

async function maybeGunzip(rawBuffer: ArrayBuffer): Promise<ArrayBuffer> {
  const bytes = new Uint8Array(rawBuffer);
  // Check gzip magic header 0x1F 0x8B
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('เบราว์เซอร์นี้ไม่รองรับ DecompressionStream (กรุณาอัปเดตเบราว์เซอร์)');
    }
    const ds = new DecompressionStream('gzip');
    const decompressedStream = new Blob([bytes]).stream().pipeThrough(ds);
    return new Response(decompressedStream).arrayBuffer();
  }
  return rawBuffer;
}

export async function decodePrebakedStepMesh(
  rawBuffer: ArrayBuffer,
  displayName: string,
  fileSizeBytes: number
): Promise<ParsedStepModel> {
  const t0 = performance.now();
  const buffer = await maybeGunzip(rawBuffer);
  const view = new DataView(buffer);

  // Verify magic "SM3D"
  if (
    buffer.byteLength < 48 ||
    view.getUint8(0) !== 0x53 ||
    view.getUint8(1) !== 0x4d ||
    view.getUint8(2) !== 0x33 ||
    view.getUint8(3) !== 0x44
  ) {
    throw new Error('รูปแบบไฟล์โมเดล 3D ไม่ถูกต้อง (Invalid SM3D header)');
  }

  const version = view.getUint32(4, true);
  if (version !== 1) {
    throw new Error(`ไม่รองรับเวอร์ชันไฟล์โมเดล v${version}`);
  }

  const metaLen = view.getUint32(8, true);
  const vertexCount = view.getUint32(12, true);
  const indexCount = view.getUint32(16, true);
  const flags = view.getUint32(20, true);
  const hasColors = (flags & 1) !== 0;
  const useUint16Indices = (flags & 2) !== 0;

  const minX = view.getFloat32(24, true);
  const minY = view.getFloat32(28, true);
  const minZ = view.getFloat32(32, true);
  const maxX = view.getFloat32(36, true);
  const maxY = view.getFloat32(40, true);
  const maxZ = view.getFloat32(44, true);

  const spanX = Math.max(maxX - minX, 1e-6) / 65535;
  const spanY = Math.max(maxY - minY, 1e-6) / 65535;
  const spanZ = Math.max(maxZ - minZ, 1e-6) / 65535;

  let offset = 48;
  const metaJson = new TextDecoder().decode(new Uint8Array(buffer, offset, metaLen));
  const metadata = JSON.parse(metaJson) as StepMetadata;
  offset += align4(metaLen);

  // Dequantize positions
  const posQ = new Uint16Array(buffer, offset, vertexCount * 3);
  const positions = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    const k = i * 3;
    positions[k] = minX + posQ[k] * spanX;
    positions[k + 1] = minY + posQ[k + 1] * spanY;
    positions[k + 2] = minZ + posQ[k + 2] * spanZ;
  }
  offset += align4(vertexCount * 3 * 2);

  // Dequantize normals
  const norQ = new Int8Array(buffer, offset, vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const inv127 = 1 / 127;
  for (let i = 0; i < vertexCount * 3; i++) {
    normals[i] = norQ[i] * inv127;
  }
  offset += align4(vertexCount * 3);

  // Dequantize colors
  let colors: Float32Array;
  if (hasColors) {
    const colQ = new Uint8Array(buffer, offset, vertexCount * 3);
    colors = new Float32Array(vertexCount * 3);
    const inv255 = 1 / 255;
    for (let i = 0; i < vertexCount * 3; i++) {
      colors[i] = colQ[i] * inv255;
    }
    offset += align4(vertexCount * 3);
  } else {
    colors = new Float32Array(0);
  }

  // Indices
  let indices: Uint32Array;
  if (useUint16Indices) {
    const idx16 = new Uint16Array(buffer, offset, indexCount);
    indices = new Uint32Array(indexCount);
    indices.set(idx16);
  } else {
    indices = new Uint32Array(buffer, offset, indexCount).slice();
  }

  metadata.parseTimeMs = performance.now() - t0;

  return {
    displayName,
    fileSizeBytes,
    positions,
    normals,
    colors,
    indices,
    metadata,
  };
}

export async function encodePrebakedStepMesh(model: ParsedStepModel): Promise<Uint8Array> {
  const { positions, normals, colors, indices, metadata } = model;
  const vertexCount = Math.floor(positions.length / 3);
  const indexCount = indices.length;
  const hasColors = Boolean(metadata.hasColors) && colors.length === positions.length;
  const useUint16Indices = vertexCount <= 65535;
  const flags = (hasColors ? 1 : 0) | (useUint16Indices ? 2 : 0);

  const [minX, minY, minZ] = metadata.bboxMin;
  const [maxX, maxY, maxZ] = metadata.bboxMax;
  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  const spanZ = Math.max(maxZ - minZ, 1e-6);

  const metaBytes = new TextEncoder().encode(JSON.stringify(metadata));
  const metaPadded = align4(metaBytes.length);
  const posBytes = align4(vertexCount * 3 * 2);
  const norBytes = align4(vertexCount * 3);
  const colBytes = hasColors ? align4(vertexCount * 3) : 0;
  const idxBytes = indexCount * (useUint16Indices ? 2 : 4);

  const headerSize = 48;
  const totalSize = headerSize + metaPadded + posBytes + norBytes + colBytes + idxBytes;
  const raw = new ArrayBuffer(totalSize);
  const u8 = new Uint8Array(raw);
  const view = new DataView(raw);

  // Magic "SM3D"
  u8[0] = 0x53;
  u8[1] = 0x4d;
  u8[2] = 0x33;
  u8[3] = 0x44;
  view.setUint32(4, 1, true);
  view.setUint32(8, metaBytes.length, true);
  view.setUint32(12, vertexCount, true);
  view.setUint32(16, indexCount, true);
  view.setUint32(20, flags, true);
  view.setFloat32(24, minX, true);
  view.setFloat32(28, minY, true);
  view.setFloat32(32, minZ, true);
  view.setFloat32(36, maxX, true);
  view.setFloat32(40, maxY, true);
  view.setFloat32(44, maxZ, true);

  let offset = headerSize;
  u8.set(metaBytes, offset);
  offset += metaPadded;

  const posOut = new Uint16Array(raw, offset, vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    const k = i * 3;
    posOut[k] = Math.max(0, Math.min(65535, Math.round(((positions[k] - minX) / spanX) * 65535)));
    posOut[k + 1] = Math.max(
      0,
      Math.min(65535, Math.round(((positions[k + 1] - minY) / spanY) * 65535))
    );
    posOut[k + 2] = Math.max(
      0,
      Math.min(65535, Math.round(((positions[k + 2] - minZ) / spanZ) * 65535))
    );
  }
  offset += posBytes;

  const norOut = new Int8Array(raw, offset, vertexCount * 3);
  for (let i = 0; i < vertexCount * 3; i++) {
    norOut[i] = Math.max(-127, Math.min(127, Math.round(normals[i] * 127)));
  }
  offset += norBytes;

  if (hasColors) {
    const colOut = new Uint8Array(raw, offset, vertexCount * 3);
    for (let i = 0; i < vertexCount * 3; i++) {
      colOut[i] = Math.max(0, Math.min(255, Math.round(colors[i] * 255)));
    }
    offset += colBytes;
  }

  if (useUint16Indices) {
    const idxOut = new Uint16Array(raw, offset, indexCount);
    for (let i = 0; i < indexCount; i++) idxOut[i] = indices[i];
  } else {
    const idxOut = new Uint32Array(raw, offset, indexCount);
    idxOut.set(indices);
  }

  if (typeof CompressionStream === 'undefined') {
    return u8;
  }
  const cs = new CompressionStream('gzip');
  const compressedStream = new Blob([u8]).stream().pipeThrough(cs);
  const compressedBuf = await new Response(compressedStream).arrayBuffer();
  return new Uint8Array(compressedBuf);
}

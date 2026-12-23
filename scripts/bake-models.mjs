import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const STEP_DIR = path.join(ROOT, 'public', 'step-files');
const OUT_DIR = path.join(ROOT, 'public', 'models');
const WASM_JS = path.join(ROOT, 'src', 'wasm-pkg', 'step_wasm.js');
const WASM_BIN = path.join(ROOT, 'src', 'wasm-pkg', 'step_wasm_bg.wasm');

// Tolerance tuned for smooth round curves + fast mobile & desktop viewing
const BAKE_TOLERANCE = Number(process.env.BAKE_TOLERANCE ?? '0.45');

function align4(n) {
  return (n + 3) & ~3;
}

function encodeStepMeshBinary(positions, normals, colors, indices, metadata) {
  const vertexCount = positions.length / 3;
  const indexCount = indices.length;
  const hasColors = Boolean(metadata.hasColors) && colors.length === positions.length;
  const useUint16Indices = vertexCount <= 65535;
  const flags = (hasColors ? 1 : 0) | (useUint16Indices ? 2 : 0);

  const [minX, minY, minZ] = metadata.bboxMin;
  const [maxX, maxY, maxZ] = metadata.bboxMax;
  const spanX = Math.max(maxX - minX, 1e-6);
  const spanY = Math.max(maxY - minY, 1e-6);
  const spanZ = Math.max(maxZ - minZ, 1e-6);

  const metaBytes = Buffer.from(JSON.stringify(metadata), 'utf8');
  const metaPadded = align4(metaBytes.length);
  const posBytes = align4(vertexCount * 3 * 2); // Uint16
  const norBytes = align4(vertexCount * 3); // Int8
  const colBytes = hasColors ? align4(vertexCount * 3) : 0; // Uint8
  const idxBytes = indexCount * (useUint16Indices ? 2 : 4);

  const headerSize = 48;
  const totalSize = headerSize + metaPadded + posBytes + norBytes + colBytes + idxBytes;
  const buf = Buffer.alloc(totalSize);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  // Magic "SM3D"
  buf.write('SM3D', 0, 4, 'ascii');
  view.setUint32(4, 1, true); // version 1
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
  metaBytes.copy(buf, offset);
  offset += metaPadded;

  // Quantized 16-bit positions (sub-0.05mm precision across 3 meters!)
  const posOut = new Uint16Array(buf.buffer, buf.byteOffset + offset, vertexCount * 3);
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

  // Quantized 8-bit normals
  const norOut = new Int8Array(buf.buffer, buf.byteOffset + offset, vertexCount * 3);
  for (let i = 0; i < vertexCount * 3; i++) {
    norOut[i] = Math.max(-127, Math.min(127, Math.round(normals[i] * 127)));
  }
  offset += norBytes;

  // Quantized 8-bit RGB colors
  if (hasColors) {
    const colOut = new Uint8Array(buf.buffer, buf.byteOffset + offset, vertexCount * 3);
    for (let i = 0; i < vertexCount * 3; i++) {
      colOut[i] = Math.max(0, Math.min(255, Math.round(colors[i] * 255)));
    }
    offset += colBytes;
  }

  // Indices
  if (useUint16Indices) {
    const idxOut = new Uint16Array(buf.buffer, buf.byteOffset + offset, indexCount);
    for (let i = 0; i < indexCount; i++) idxOut[i] = indices[i];
  } else {
    const idxOut = new Uint32Array(buf.buffer, buf.byteOffset + offset, indexCount);
    idxOut.set(indices);
  }

  return zlib.gzipSync(buf, { level: 9 });
}

function makeSlug(fileName) {
  return fileName
    .replace(/\.(step|stp)$/i, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

async function main() {
  if (!fs.existsSync(WASM_BIN)) {
    console.error('Missing WASM binary. Run "npm run build:wasm" first.');
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const wasmBytes = fs.readFileSync(WASM_BIN);
  const wasmUrl = new URL(`file:///${WASM_JS.replace(/\\/g, '/')}`);
  const mod = await import(wasmUrl.href);
  await mod.default({ module_or_path: wasmBytes });

  if (!fs.existsSync(STEP_DIR)) {
    console.log('No public/step-files directory found.');
    fs.writeFileSync(path.join(OUT_DIR, 'manifest.json'), JSON.stringify({ models: [] }, null, 2));
    return;
  }

  const stepFiles = fs
    .readdirSync(STEP_DIR, { withFileTypes: true })
    .filter((d) => d.isFile() && /\.(step|stp)$/i.test(d.name))
    .map((d) => ({
      name: d.name,
      mtimeMs: fs.statSync(path.join(STEP_DIR, d.name)).mtimeMs,
    }))
    .sort((a, b) => {
      // Put user's real STEP files ahead of example_*, and newest modified file first as default!
      const aEx = a.name.toLowerCase().startsWith('example_') ? 1 : 0;
      const bEx = b.name.toLowerCase().startsWith('example_') ? 1 : 0;
      if (aEx !== bEx) return aEx - bEx;
      return b.mtimeMs - a.mtimeMs;
    })
    .map((d) => d.name);

  // Remove stale .s3dz files that no longer have a source STEP
  const expectedSlugs = new Set(stepFiles.map(makeSlug));
  for (const existing of fs.readdirSync(OUT_DIR)) {
    if (existing.endsWith('.s3dz')) {
      const slug = existing.slice(0, -'.s3dz'.length);
      if (!expectedSlugs.has(slug)) {
        fs.unlinkSync(path.join(OUT_DIR, existing));
      }
    }
  }

  const manifestModels = [];

  for (const fileName of stepFiles) {
    const srcPath = path.join(STEP_DIR, fileName);
    const stat = fs.statSync(srcPath);
    const slug = makeSlug(fileName);
    const outFile = `${slug}.s3dz`;
    const outPath = path.join(OUT_DIR, outFile);

    console.log(`\nBaking ${fileName} (${(stat.size / (1024 * 1024)).toFixed(2)} MB)...`);
    const t0 = Date.now();
    const stepText = fs.readFileSync(srcPath, 'utf8');
    const res = mod.parse_step(stepText, BAKE_TOLERANCE, (msg) => {
      process.stdout.write(`\r  ${msg}   `);
    });
    process.stdout.write('\n');

    try {
      const positions = new Float32Array(res.positions);
      const normals = new Float32Array(res.normals);
      const colors = new Float32Array(res.colors);
      const indices = new Uint32Array(res.indices);
      const metadata = JSON.parse(res.metadata_json);

      const compressed = encodeStepMeshBinary(positions, normals, colors, indices, metadata);
      fs.writeFileSync(outPath, compressed);

      const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
      const ratio = ((compressed.length / stat.size) * 100).toFixed(1);
      console.log(
        `  -> ${outFile}: ${(compressed.length / (1024 * 1024)).toFixed(2)} MB (${ratio}% of STEP), ` +
          `${metadata.triangleCount.toLocaleString()} tris, ${metadata.instancesCount} instances in ${elapsed}s`
      );

      manifestModels.push({
        id: slug,
        name: fileName,
        url: `/models/${encodeURIComponent(outFile)}`,
        version: `${compressed.length}-${stat.size}-${Math.round(stat.mtimeMs)}`,
        bakedSizeBytes: compressed.length,
        sourceSizeBytes: stat.size,
        triangleCount: metadata.triangleCount,
        vertexCount: metadata.vertexCount,
        instancesCount: metadata.instancesCount,
        hasColors: metadata.hasColors,
      });
    } finally {
      res.free();
    }
  }

  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  fs.writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        generatedAt: new Date().toISOString(),
        defaultModelId: manifestModels[0]?.id ?? null,
        models: manifestModels,
      },
      null,
      2
    )
  );
  console.log(`\nWrote ${manifestPath} with ${manifestModels.length} pre-baked model(s).`);
}

main().catch((err) => {
  console.error('Bake failed:', err);
  process.exit(1);
});

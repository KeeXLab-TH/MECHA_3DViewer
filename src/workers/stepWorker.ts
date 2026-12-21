import init, { parse_step } from '../wasm-pkg/step_wasm';
import wasmUrl from '../wasm-pkg/step_wasm_bg.wasm?url';
import type { StepMetadata, WorkerParseRequest, WorkerResponse } from '../types/step';

let wasmInitPromise: Promise<unknown> | null = null;

function ensureWasmInitialized(): Promise<unknown> {
  if (!wasmInitPromise) {
    wasmInitPromise = init({ module_or_path: wasmUrl });
  }
  return wasmInitPromise;
}

self.onmessage = async (event: MessageEvent<WorkerParseRequest>) => {
  const req = event.data;
  if (req.type !== 'parse') return;

  const postProgress = (stage: string) => {
    const msg: WorkerResponse = {
      type: 'progress',
      id: req.id,
      stage,
    };
    self.postMessage(msg);
  };

  try {
    postProgress('กำลังเตรียมตัวประมวลผล...');
    const [stepText] = await Promise.all([
      typeof req.source === 'string' ? Promise.resolve(req.source) : req.source.text(),
      ensureWasmInitialized(),
    ]);

    const wasmResult = parse_step(stepText, req.tolerance, (stage: string) => {
      postProgress(stage);
    });

    try {
      const positions = new Float32Array(wasmResult.positions);
      const normals = new Float32Array(wasmResult.normals);
      const colors = new Float32Array(wasmResult.colors);
      const indices = new Uint32Array(wasmResult.indices);
      const metadata: StepMetadata = JSON.parse(wasmResult.metadata_json);

      const response: WorkerResponse = {
        type: 'result',
        id: req.id,
        positions,
        normals,
        colors,
        indices,
        metadata,
      };

      const transferables: Transferable[] = [
        positions.buffer,
        normals.buffer,
        indices.buffer,
      ];
      if (colors.buffer.byteLength > 0) {
        transferables.push(colors.buffer);
      }

      self.postMessage(response, transferables);
    } finally {
      wasmResult.free();
    }
  } catch (err) {
    const message =
      err instanceof Error ? err.message : typeof err === 'string' ? err : String(err);
    const errorResp: WorkerResponse = {
      type: 'error',
      id: req.id,
      message,
    };
    self.postMessage(errorResp);
  }
};

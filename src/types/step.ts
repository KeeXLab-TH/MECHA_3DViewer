export interface StepMetadata {
  fileName: string;
  schema: string;
  description: string;
  solidsCount: number;
  shellsCount: number;
  instancesCount: number;
  facesCount: number;
  failedFacesCount: number;
  vertexCount: number;
  triangleCount: number;
  hasColors: boolean;
  bboxMin: [number, number, number];
  bboxMax: [number, number, number];
  parseTimeMs: number;
  warnings: string[];
}

export interface ParsedStepModel {
  displayName: string;
  fileSizeBytes: number;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  metadata: StepMetadata;
}

export type DisplayMode = 'shaded-edges' | 'shaded' | 'wireframe' | 'xray';

export type CameraPreset = 'iso' | 'front' | 'back' | 'top' | 'bottom' | 'left' | 'right' | 'fit';

export interface ViewerSettings {
  displayMode: DisplayMode;
  showGrid: boolean;
  showAxes: boolean;
  showBoundingBox: boolean;
  autoRotate: boolean;
  useStepColors: boolean;
  modelColor: string;
  edgeCreaseAngle: number;
  edgeOpacity: number;
  enableCavityAO: boolean;
  aoStrength: number;
  tolerance: number;
}

export interface WorkerParseRequest {
  type: 'parse';
  id: number;
  /** A File (read inside the worker, keeps the UI thread free) or raw STEP text */
  source: File | string;
  tolerance: number;
}

export interface WorkerParseSuccess {
  type: 'result';
  id: number;
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  indices: Uint32Array;
  metadata: StepMetadata;
}

export interface WorkerParseError {
  type: 'error';
  id: number;
  message: string;
}

export interface WorkerProgress {
  type: 'progress';
  id: number;
  stage: string;
}

export type WorkerResponse = WorkerParseSuccess | WorkerParseError | WorkerProgress;

/**
 * Lazy onnxruntime-web face embedder.
 *
 * Loaded by URL from /liveness/wasm/ort/ (same vendoring pattern as MediaPipe)
 * so Vite never rewrites import.meta.url inside the ORT bundle.
 */

import { alignFace112, canvasToRgbFloat32 } from './align';
import type { Landmark } from '../session/landmarker';

const BASE = '/liveness';
const ORT_JS = `${BASE}/wasm/ort/ort.wasm.min.js`;
const MODEL_URL = `${BASE}/wasm/models/face_recognizer.onnx`;
const WASM_PATHS = `${BASE}/wasm/ort/`;

interface OrtTensor {
  data: Float32Array;
  dims: number[];
}

interface OrtSession {
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
  inputNames: string[];
  outputNames: string[];
}

interface OrtNamespace {
  InferenceSession: {
    create(path: string, options?: Record<string, unknown>): Promise<OrtSession>;
  };
  Tensor: new (type: string, data: Float32Array, dims: number[]) => OrtTensor;
  env: {
    wasm: { wasmPaths?: string; numThreads?: number; proxy?: boolean };
  };
}

let ortPromise: Promise<OrtNamespace> | null = null;
let sessionPromise: Promise<OrtSession> | null = null;

function loadOrt(): Promise<OrtNamespace> {
  if (ortPromise) return ortPromise;
  ortPromise = (async () => {
    // ORT ships a UMD build. Load it as a classic script and read window.ort.
    await new Promise<void>((resolve, reject) => {
      const existing = document.querySelector(`script[data-ort="1"]`);
      if (existing) {
        resolve();
        return;
      }
      const s = document.createElement('script');
      s.src = ORT_JS;
      s.async = true;
      s.dataset.ort = '1';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Failed to load onnxruntime from ${ORT_JS}`));
      document.head.appendChild(s);
    });
    const ort = (window as unknown as { ort?: OrtNamespace }).ort;
    if (!ort) throw new Error('onnxruntime-web did not expose window.ort');
    ort.env.wasm.wasmPaths = WASM_PATHS;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    return ort;
  })();
  return ortPromise;
}

export async function getEmbedderSession(): Promise<OrtSession> {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (async () => {
    const ort = await loadOrt();
    return ort.InferenceSession.create(MODEL_URL, {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
  })();
  return sessionPromise;
}

export async function embedAlignedCanvas(canvas: HTMLCanvasElement): Promise<Float32Array> {
  const ort = await loadOrt();
  const session = await getEmbedderSession();
  const input = canvasToRgbFloat32(canvas);
  const tensor = new ort.Tensor('float32', input, [1, 3, canvas.height, canvas.width]);
  const feeds: Record<string, OrtTensor> = { [session.inputNames[0]]: tensor };
  const out = await session.run(feeds);
  const first = out[session.outputNames[0]];
  return first.data instanceof Float32Array
    ? first.data.slice()
    : Float32Array.from(first.data as unknown as ArrayLike<number>);
}

export async function embedFace(
  source: CanvasImageSource,
  landmarks: Landmark[],
  imageW: number,
  imageH: number,
): Promise<Float32Array> {
  const aligned = alignFace112(source, landmarks, imageW, imageH);
  return embedAlignedCanvas(aligned);
}

export function resetEmbedderForTests(): void {
  ortPromise = null;
  sessionPromise = null;
}

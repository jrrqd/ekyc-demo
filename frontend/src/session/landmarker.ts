// Lazy-loaded MediaPipe bundle. We import the *vendored* mjs by URL rather than
// the npm package because the bundle uses `import.meta.url` to resolve its
// sibling wasm files. Vite's bundler would otherwise rewrite that URL to point
// at the bundled JS asset, breaking the sibling-file fetches at runtime.
//
// The vendored copy lives at /wasm/tasks-vision/vision_bundle.mjs, with its
// sibling .wasm files in the same directory. `prebuild.mjs` keeps them in
// sync with the @mediapipe/tasks-vision package on every build.

const BASE = '/liveness';
const VENDORED_BUNDLE_URL = `${BASE}/wasm/tasks-vision/vision_bundle.mjs`;
const WASM_BASE = `${BASE}/wasm/tasks-vision`;
const MODEL_URL = `${BASE}/wasm/models/face_landmarker.task`;

export interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

export interface Category {
  categoryName: string;
  score: number;
}

export interface FaceDetectionResult {
  faceLandmarks?: Landmark[][];
  faceBlendshapes?: Array<{ categories: Category[] }>;
  facialTransformationMatrixes?: Array<{ data: ArrayLike<number> }>;
}

/** The subset of the MediaPipe FaceLandmarker API this app actually uses. */
export interface FaceLandmarkerLike {
  detectForVideo(video: HTMLVideoElement, timestampMs: number): FaceDetectionResult;
  detect?(image: HTMLCanvasElement | HTMLImageElement | ImageBitmap): FaceDetectionResult;
  close(): void;
}

interface TasksVisionModule {
  FaceLandmarker: {
    createFromOptions(
      fileset: unknown,
      options: Record<string, unknown>,
    ): Promise<FaceLandmarkerLike>;
  };
  FilesetResolver: {
    forVisionTasks(baseUrl: string): Promise<unknown>;
  };
}

let modulePromise: Promise<TasksVisionModule> | null = null;

function loadModule(): Promise<TasksVisionModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      // Bypass Vite's static-analysis resolution so the import URL is taken
      // at runtime from the literal path. The browser fetches the vendored
      // bundle as a static asset at /liveness/wasm/tasks-vision/vision_bundle.mjs.
      const url = VENDORED_BUNDLE_URL;
      return (await import(/* @vite-ignore */ url)) as TasksVisionModule;
    })();
  }
  return modulePromise;
}

let landmarker: FaceLandmarkerLike | null = null;
let pending: Promise<FaceLandmarkerLike> | null = null;
let delegate: 'GPU' | 'CPU' | null = null;

function describeError(err: unknown, context: string): string {
  if (err instanceof Error) return `${context}: ${err.message}`;
  if (typeof err === 'string') return `${context}: ${err}`;
  if (err == null) return `${context}: unknown error`;
  return `${context}: ${String(err)}`;
}

export async function getFaceLandmarker(): Promise<FaceLandmarkerLike> {
  if (landmarker) return landmarker;
  if (pending) return pending;

  pending = (async () => {
    let mod: TasksVisionModule;
    try {
      mod = await loadModule();
    } catch (err: unknown) {
      throw new Error(
        describeError(
          err,
          `Failed to load MediaPipe bundle from ${VENDORED_BUNDLE_URL}`,
        ),
      );
    }

    const { FilesetResolver, FaceLandmarker } = mod;

    let fileset: unknown;
    try {
      fileset = await FilesetResolver.forVisionTasks(WASM_BASE);
    } catch (err: unknown) {
      throw new Error(
        describeError(
          err,
          `FilesetResolver failed (wasm base ${WASM_BASE})`,
        ),
      );
    }

    const tryCreate = async (del: 'GPU' | 'CPU'): Promise<FaceLandmarkerLike> =>
      FaceLandmarker.createFromOptions(fileset, {
        baseOptions: {
          modelAssetPath: MODEL_URL,
          delegate: del,
        },
        outputFaceBlendshapes: true,
        outputFacialTransformationMatrixes: true,
        runningMode: 'VIDEO',
        numFaces: 1,
      });

    let fl: FaceLandmarkerLike;
    try {
      fl = await tryCreate('GPU');
      delegate = 'GPU';
    } catch (gpuErr: unknown) {
      const gpuDesc = describeError(gpuErr, 'GPU init failed');
      console.warn(gpuDesc, gpuErr);
      try {
        fl = await tryCreate('CPU');
        delegate = 'CPU';
      } catch (cpuErr: unknown) {
        const cpuDesc = describeError(cpuErr, 'CPU init failed');
        throw new Error(
          `FaceLandmarker could not initialise. ${gpuDesc}. ${cpuDesc}. ` +
            `Model URL: ${MODEL_URL}. ` +
            `Check that the file is reachable and that the browser can run WASM (no ` +
            `third-party content blockers on /wasm/).`,
        );
      }
    }

    landmarker = fl;
    return fl;
  })();
  return pending;
}

export function getDelegate(): 'GPU' | 'CPU' | null {
  return delegate;
}

export function closeFaceLandmarker(): void {
  landmarker?.close();
  landmarker = null;
  pending = null;
  modulePromise = null;
}

let imageLandmarker: FaceLandmarkerLike | null = null;
let imagePending: Promise<FaceLandmarkerLike> | null = null;

/**
 * A separate IMAGE-mode landmarker for still photos (ID card portraits).
 * Shares the vendored fileset with the video landmarker but cannot share the
 * instance: MediaPipe forbids mixing VIDEO and IMAGE on one landmarker.
 */
export async function getImageFaceLandmarker(): Promise<FaceLandmarkerLike> {
  if (imageLandmarker) return imageLandmarker;
  if (imagePending) return imagePending;

  imagePending = (async () => {
    const mod = await loadModule();
    const fileset = await mod.FilesetResolver.forVisionTasks(WASM_BASE);
    const tryCreate = async (del: 'GPU' | 'CPU') =>
      mod.FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: del },
        outputFaceBlendshapes: false,
        outputFacialTransformationMatrixes: false,
        runningMode: 'IMAGE',
        numFaces: 1,
      });
    let fl: FaceLandmarkerLike;
    try {
      fl = await tryCreate('GPU');
    } catch {
      fl = await tryCreate('CPU');
    }
    imageLandmarker = fl;
    return fl;
  })();
  return imagePending;
}

export async function detectFaceInImage(
  image: HTMLCanvasElement | HTMLImageElement | ImageBitmap,
): Promise<FaceDetectionResult> {
  const fl = await getImageFaceLandmarker();
  if (!fl.detect) throw new Error('IMAGE-mode landmarker missing detect()');
  return fl.detect(image);
}
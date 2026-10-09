import type { Landmark } from '../session/landmarker';

/** ArcFace / MobileFaceNet 5-point template for 112x112. */
export const ARCFACE_DST: Array<[number, number]> = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
];

/** MediaPipe landmark indices for left eye, right eye, nose, mouth L/R. */
export const ALIGN_INDICES = [33, 263, 1, 61, 291] as const;

export interface Point {
  x: number;
  y: number;
}

/**
 * Estimate a similarity transform (scale, rotation, translation) mapping
 * `src` onto `dst` via least squares. Returns a 2x3 affine matrix
 * [a, b, tx; c, d, ty] suitable for canvas.setTransform / drawImage warp.
 */
export function estimateSimilarity(
  src: Point[],
  dst: Point[],
): [number, number, number, number, number, number] {
  if (src.length !== dst.length || src.length < 2) {
    throw new Error('need matching point sets');
  }
  const n = src.length;
  let srcCx = 0;
  let srcCy = 0;
  let dstCx = 0;
  let dstCy = 0;
  for (let i = 0; i < n; i++) {
    srcCx += src[i].x;
    srcCy += src[i].y;
    dstCx += dst[i].x;
    dstCy += dst[i].y;
  }
  srcCx /= n;
  srcCy /= n;
  dstCx /= n;
  dstCy /= n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const sx = src[i].x - srcCx;
    const sy = src[i].y - srcCy;
    const dx = dst[i].x - dstCx;
    const dy = dst[i].y - dstCy;
    num += sx * dy - sy * dx;
    den += sx * dx + sy * dy;
  }
  const angle = Math.atan2(num, den);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);

  let srcVar = 0;
  let cov = 0;
  for (let i = 0; i < n; i++) {
    const sx = src[i].x - srcCx;
    const sy = src[i].y - srcCy;
    const dx = dst[i].x - dstCx;
    const dy = dst[i].y - dstCy;
    srcVar += sx * sx + sy * sy;
    cov += sx * (cos * dx + sin * dy) + sy * (-sin * dx + cos * dy);
  }
  const scale = srcVar > 1e-8 ? cov / srcVar : 1;
  // x' = a*x + b*y + tx; y' = c*x + d*y + ty
  const aOut = scale * cos;
  const bOut = -scale * sin;
  const cOut = scale * sin;
  const dOut = scale * cos;
  const tx = dstCx - (aOut * srcCx + bOut * srcCy);
  const ty = dstCy - (cOut * srcCx + dOut * srcCy);
  return [aOut, bOut, tx, cOut, dOut, ty];
}

export function landmarksToAlignPoints(
  landmarks: Landmark[],
  imageW: number,
  imageH: number,
): Point[] {
  return ALIGN_INDICES.map((idx) => {
    const lm = landmarks[idx];
    return { x: lm.x * imageW, y: lm.y * imageH };
  });
}

/** Warp a face into a 112x112 canvas using the 5-point ArcFace template. */
export function alignFace112(
  source: CanvasImageSource,
  landmarks: Landmark[],
  imageW: number,
  imageH: number,
): HTMLCanvasElement {
  const src = landmarksToAlignPoints(landmarks, imageW, imageH);
  const dst = ARCFACE_DST.map(([x, y]) => ({ x, y }));
  const [a, b, tx, c, d, ty] = estimateSimilarity(src, dst);

  const canvas = document.createElement('canvas');
  canvas.width = 112;
  canvas.height = 112;
  const ctx = canvas.getContext('2d')!;
  // Canvas transform is column-major: setTransform(a, c, b, d, e, f)
  // maps (x,y) -> (a*x + b*y + e, c*x + d*y + f). Our matrix is
  // [aOut, bOut, tx; cOut, dOut, ty], so:
  ctx.setTransform(a, c, b, d, tx, ty);
  ctx.drawImage(source, 0, 0, imageW, imageH);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  return canvas;
}

export function canvasToRgbFloat32(canvas: HTMLCanvasElement): Float32Array {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  // NCHW float32, normalized to [-1, 1] (InsightFace convention).
  const out = new Float32Array(3 * canvas.width * canvas.height);
  const plane = canvas.width * canvas.height;
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    out[p] = data[i] / 127.5 - 1;
    out[plane + p] = data[i + 1] / 127.5 - 1;
    out[2 * plane + p] = data[i + 2] / 127.5 - 1;
  }
  return out;
}

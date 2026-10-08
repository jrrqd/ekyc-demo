import type { Landmark } from '../session/landmarker';

export interface BoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function faceBoundingBox(landmarks: Landmark[]): BoundingBox {
  let minX = 1, minY = 1, maxX = 0, maxY = 0;
  for (const l of landmarks) {
    if (l.x < minX) minX = l.x;
    if (l.y < minY) minY = l.y;
    if (l.x > maxX) maxX = l.x;
    if (l.y > maxY) maxY = l.y;
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function boxIoU(a: BoundingBox, b: BoundingBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

export function drawRoi(ctx: CanvasRenderingContext2D, video: HTMLVideoElement, box: BoundingBox, size = 96): void {
  ctx.canvas.width = size;
  ctx.canvas.height = size;
  // Mirror the box because the visible video is mirrored.
  const sx = 1 - (box.x + box.w);
  ctx.drawImage(
    video,
    sx * video.videoWidth,
    box.y * video.videoHeight,
    box.w * video.videoWidth,
    box.h * video.videoHeight,
    0, 0, size, size,
  );
}

const LEFT_EYE_OUTLINE = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const RIGHT_EYE_OUTLINE = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];
const LIPS_OUTER = [61, 146, 91, 181, 84, 17, 314, 405, 321, 375, 291, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95, 78];

export function drawLandmarks(ctx: CanvasRenderingContext2D, landmarks: Landmark[], mirror = true): void {
  const w = ctx.canvas.width;
  const h = ctx.canvas.height;

  // Batch every landmark dot into a single path. Calling beginPath/arc/fill
  // 478 times per frame is a measurable cost at 30fps.
  ctx.fillStyle = 'rgba(94, 234, 212, 0.5)';
  ctx.beginPath();
  for (let i = 0; i < landmarks.length; i++) {
    const l = landmarks[i];
    const x = mirror ? (1 - l.x) * w : l.x * w;
    const y = l.y * h;
    ctx.moveTo(x + 1.2, y);
    ctx.arc(x, y, 1.2, 0, Math.PI * 2);
  }
  ctx.fill();

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = 'rgba(251, 191, 36, 0.85)';
  strokeContour(ctx, landmarks, LEFT_EYE_OUTLINE, w, h, mirror);
  strokeContour(ctx, landmarks, RIGHT_EYE_OUTLINE, w, h, mirror);
  strokeContour(ctx, landmarks, LIPS_OUTER, w, h, mirror);
}

function strokeContour(
  ctx: CanvasRenderingContext2D,
  lms: Landmark[],
  indices: readonly number[],
  w: number,
  h: number,
  mirror: boolean,
): void {
  ctx.beginPath();
  for (let i = 0; i < indices.length; i++) {
    const l = lms[indices[i]];
    if (!l) continue;
    const x = mirror ? (1 - l.x) * w : l.x * w;
    const y = l.y * h;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.stroke();
}

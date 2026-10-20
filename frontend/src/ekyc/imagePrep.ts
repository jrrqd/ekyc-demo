/** Client-side image prep: downscale, blur/glare checks. */

export const MAX_EDGE = 1600;
export const MAX_BYTES = 900_000;
/** Tighter copy sent only to OCR. A ~900 KB camera photo gets an empty reply. */
export const OCR_MAX_EDGE = 1024;
export const OCR_MAX_BYTES = 280_000;
export const BLUR_MIN = 40;
export const GLARE_MAX = 0.18;

export interface ImageQuality {
  blur: number;
  glare: number;
  ok: boolean;
  width: number;
  height: number;
}

export async function fileToImageBitmap(file: Blob): Promise<ImageBitmap> {
  return createImageBitmap(file);
}

/** Longest edge capped at maxEdge, aspect preserved. */
export function fitWithin(
  sourceW: number,
  sourceH: number,
  maxEdge: number,
): { width: number; height: number } {
  const scale = Math.min(1, maxEdge / Math.max(sourceW, sourceH, 1));
  return {
    width: Math.max(1, Math.round(sourceW * scale)),
    height: Math.max(1, Math.round(sourceH * scale)),
  };
}

/**
 * Drop JPEG quality until the data URL is within the byte budget.
 * `maxBytes` is decoded size; base64 data URLs are about 4/3 of that.
 */
export function shrinkDataUrl(
  encode: (quality: number) => string,
  maxBytes: number,
): string {
  let quality = 0.88;
  let dataUrl = encode(quality);
  while (dataUrl.length > maxBytes * 1.37 && quality > 0.45) {
    quality -= 0.08;
    dataUrl = encode(quality);
  }
  return dataUrl;
}

export async function downscaleToJpeg(
  source: CanvasImageSource,
  sourceW: number,
  sourceH: number,
  maxEdge = MAX_EDGE,
  maxBytes = MAX_BYTES,
): Promise<{ dataUrl: string; width: number; height: number }> {
  const { width: w, height: h } = fitWithin(sourceW, sourceH, maxEdge);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(source, 0, 0, w, h);

  const dataUrl = shrinkDataUrl((quality) => canvas.toDataURL('image/jpeg', quality), maxBytes);
  return { dataUrl, width: w, height: h };
}

export function measureQuality(canvas: HTMLCanvasElement): ImageQuality {
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const { width, height } = canvas;
  const { data } = ctx.getImageData(0, 0, width, height);
  const gray = new Float32Array(width * height);
  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    gray[p] = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
  }

  // Laplacian variance (blur).
  let lapSum = 0;
  let lapSq = 0;
  let n = 0;
  let bright = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const lap =
        -gray[i - width] - gray[i - 1] + 4 * gray[i] - gray[i + 1] - gray[i + width];
      lapSum += lap;
      lapSq += lap * lap;
      n++;
      if (gray[i] >= 230) bright++;
    }
  }
  const mean = lapSum / Math.max(1, n);
  const blur = lapSq / Math.max(1, n) - mean * mean;
  const glare = bright / Math.max(1, n);
  return {
    blur,
    glare,
    ok: blur >= BLUR_MIN && glare <= GLARE_MAX,
    width,
    height,
  };
}

export async function prepareIdImage(file: Blob): Promise<{
  dataUrl: string;
  ocrDataUrl: string;
  quality: ImageQuality;
  width: number;
  height: number;
}> {
  const bmp = await fileToImageBitmap(file);
  try {
    const { dataUrl, width, height } = await downscaleToJpeg(bmp, bmp.width, bmp.height);
    // Smaller copy for text reading. The full photo stays for match and review.
    const ocr = await downscaleToJpeg(
      bmp,
      bmp.width,
      bmp.height,
      OCR_MAX_EDGE,
      OCR_MAX_BYTES,
    );
    const canvas = document.createElement('canvas');
    // Measure on a smaller canvas for speed.
    const mw = Math.min(320, width);
    const mh = Math.round((height / width) * mw);
    canvas.width = mw;
    canvas.height = mh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0, mw, mh);
    const quality = measureQuality(canvas);
    return { dataUrl, ocrDataUrl: ocr.dataUrl, quality, width, height };
  } finally {
    bmp.close();
  }
}

/** Crop a face bounding box (normalized 0-1) to a JPEG data URL. */
export function cropNormalizedBox(
  source: CanvasImageSource,
  sourceW: number,
  sourceH: number,
  box: { x: number; y: number; w: number; h: number },
  outSize = 224,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = outSize;
  canvas.height = outSize;
  const ctx = canvas.getContext('2d')!;
  const pad = 0.15;
  const x = Math.max(0, (box.x - pad * box.w) * sourceW);
  const y = Math.max(0, (box.y - pad * box.h) * sourceH);
  const w = Math.min(sourceW - x, box.w * (1 + 2 * pad) * sourceW);
  const h = Math.min(sourceH - y, box.h * (1 + 2 * pad) * sourceH);
  ctx.drawImage(source, x, y, w, h, 0, 0, outSize, outSize);
  return canvas.toDataURL('image/jpeg', 0.85);
}

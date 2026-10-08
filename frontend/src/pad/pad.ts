import type { PadFinding } from '../types';

export interface PadSample {
  roiCanvas: HTMLCanvasElement | OffscreenCanvas;
  frameIoU: number;
  boundingBox: { x: number; y: number; w: number; h: number };
  videoW: number;
  videoH: number;
}

export const PAD_THRESHOLDS = {
  flatTextureLaplacian: 60,
  flatTextureGradient: 4.0,
  screenSpectrumRatio: 3.0,
  screenSpectrumBand: [0.15, 0.45] as const,
  rigidIoU: 0.97,
  rigidCoverage: 0.9,
  hueRangeFlatMax: 2,
  hueRangeScreenMin: 25,
  /** Max luma variance across the bright cluster for a flat, glare-like patch. */
  specularMaxVariance: 900,
  specularIntensityMin: 220,
} as const;

interface InternalSample {
  skinHues: number[];
  meanIoU: number;
  laplacianVar: number;
  gradientMean: number;
  spectrumRatio: number;
  specularFlag: boolean;
}

/** Collects PAD samples during a session and reduces them to PadFinding[]. */
export class PadReducer {
  private samples: InternalSample[] = [];

  reset(): void {
    this.samples = [];
  }

  push(sample: PadSample): void {
    const ctx = sample.roiCanvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) return;

    const w = sample.roiCanvas.width;
    const h = sample.roiCanvas.height;
    if (w < 3 || h < 3) return;

    const data = ctx.getImageData(0, 0, w, h).data;
    const lum = grayscale(data, w * h);

    this.samples.push({
      skinHues: sampleSkinHues(data, w, h),
      meanIoU: sample.frameIoU,
      laplacianVar: laplacianVariance(lum, w, h),
      gradientMean: meanGradient(lum, w, h),
      spectrumRatio: spectrumRatio(lum, w, h, PAD_THRESHOLDS.screenSpectrumBand),
      specularFlag: detectSpecular(lum),
    });
  }

  result(): PadFinding[] {
    if (this.samples.length === 0) return defaultFindings();
    const flat = this.aggregate(
      (s) => s.laplacianVar,
      (s) => s.laplacianVar < PAD_THRESHOLDS.flatTextureLaplacian && s.gradientMean < PAD_THRESHOLDS.flatTextureGradient,
      0.6,
    );
    const screen = this.aggregate(
      (s) => s.spectrumRatio,
      (s) => s.spectrumRatio > PAD_THRESHOLDS.screenSpectrumRatio,
      0.5,
    );
    const rigid = this.aggregateIoU();
    const hue = this.aggregateHue();
    const spec = this.aggregate(
      null,
      (s) => s.specularFlag,
      0.5,
    );

    return [
      { kind: 'flat_texture', fired: flat.fired, metric: flat.metric, threshold: PAD_THRESHOLDS.flatTextureLaplacian },
      { kind: 'screen_pattern', fired: screen.fired, metric: screen.metric, threshold: PAD_THRESHOLDS.screenSpectrumRatio },
      { kind: 'rigid_framing', fired: rigid.fired, metric: rigid.metric, threshold: PAD_THRESHOLDS.rigidIoU },
      { kind: 'hue_drift', fired: hue.fired, metric: hue.metric, threshold: PAD_THRESHOLDS.hueRangeFlatMax },
      { kind: 'specular', fired: spec.fired, metric: spec.metric, threshold: PAD_THRESHOLDS.specularIntensityMin },
    ];
  }

  private aggregate(
    pickAvg: ((s: InternalSample) => number) | null,
    firedFn: (s: InternalSample) => boolean,
    coverageThreshold: number,
  ): { fired: boolean; metric: number } {
    let total = 0;
    let fired = 0;
    let sumMetric = 0;
    for (const s of this.samples) {
      total++;
      if (firedFn(s)) fired++;
      if (pickAvg) sumMetric += pickAvg(s);
    }
    const firedRatio = total ? fired / total : 0;
    return {
      fired: firedRatio >= coverageThreshold,
      metric: total ? sumMetric / total : 0,
    };
  }

  private aggregateIoU(): { fired: boolean; metric: number } {
    if (this.samples.length === 0) return { fired: false, metric: 0 };
    const all = this.samples.map((s) => s.meanIoU);
    const stuckAtHigh = all.filter((x) => x > PAD_THRESHOLDS.rigidIoU).length / all.length;
    return {
      fired: stuckAtHigh >= PAD_THRESHOLDS.rigidCoverage && all.every((x) => x > 0.9),
      metric: all.reduce((a, b) => a + b, 0) / all.length,
    };
  }

  private aggregateHue(): { fired: boolean; metric: number } {
    const allHues = this.samples.flatMap((s) => s.skinHues);
    if (allHues.length === 0) return { fired: false, metric: 0 };
    const range = hueRange(allHues);
    return {
      fired: range < PAD_THRESHOLDS.hueRangeFlatMax || range > PAD_THRESHOLDS.hueRangeScreenMin,
      metric: range,
    };
  }
}

function defaultFindings(): PadFinding[] {
  return [
    { kind: 'flat_texture', fired: false, metric: 0, threshold: PAD_THRESHOLDS.flatTextureLaplacian, notes: 'no samples' },
    { kind: 'screen_pattern', fired: false, metric: 0, threshold: PAD_THRESHOLDS.screenSpectrumRatio, notes: 'no samples' },
    { kind: 'rigid_framing', fired: false, metric: 0, threshold: PAD_THRESHOLDS.rigidIoU, notes: 'no samples' },
    { kind: 'hue_drift', fired: false, metric: 0, threshold: PAD_THRESHOLDS.hueRangeFlatMax, notes: 'no samples' },
    { kind: 'specular', fired: false, metric: 0, threshold: PAD_THRESHOLDS.specularIntensityMin, notes: 'no samples' },
  ];
}

function grayscale(rgba: Uint8ClampedArray, n: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(n);
  for (let i = 0; i < n; i++) {
    const r = rgba[i * 4], g = rgba[i * 4 + 1], b = rgba[i * 4 + 2];
    out[i] = (0.299 * r + 0.587 * g + 0.114 * b) | 0;
  }
  return out;
}

function laplacianVariance(lum: Uint8ClampedArray, w: number, h: number): number {
  if (w < 3 || h < 3) return 0;
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      const lap =
        -lum[idx - w - 1] - lum[idx - w] - lum[idx - w + 1]
        - lum[idx - 1] + 8 * lum[idx] - lum[idx + 1]
        - lum[idx + w - 1] - lum[idx + w] - lum[idx + w + 1];
      sum += lap;
      sumSq += lap * lap;
      n++;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

function meanGradient(lum: Uint8ClampedArray, w: number, h: number): number {
  if (w < 2 || h < 2) return 0;
  let sum = 0;
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const gx = x + 1 < w ? Math.abs(lum[idx] - lum[idx + 1]) : 0;
      const gy = y + 1 < h ? Math.abs(lum[idx] - lum[idx + w]) : 0;
      sum += gx + gy;
      n++;
    }
  }
  return n ? (sum / n) / 2 : 0;
}

function spectrumRatio(lum: Uint8ClampedArray, w: number, h: number, band: readonly [number, number]): number {
  // Separable approximation: sum the row-wise FFT magnitude across sampled
  // rows. A full 2D FFT is not worth the cost at this sample size.
  //
  // cols is forced to a power of two so fftMagnitudeReal always takes its
  // O(N log N) path. The ROI is 96px wide, so this downsamples to 64.
  const rows = Math.min(64, h);
  const cols = w >= 128 ? 128 : 64;
  const bins = cols / 2 + 1;
  const fftMag = new Float64Array(bins);
  const row = new Float64Array(cols);

  for (let y = 0; y < rows; y++) {
    const base = y * w;
    for (let x = 0; x < cols; x++) row[x] = lum[base + x] - 128;
    const mag = fftMagnitudeReal(row);
    for (let i = 0; i < bins; i++) fftMag[i] += mag[i];
  }

  let baseline = 0;
  let bandE = 0;
  const bLo = Math.max(1, Math.floor(cols * band[0]));
  const bHi = Math.min(cols / 2, Math.floor(cols * band[1]));

  for (let i = 1; i < bins; i++) {
    if (i >= bLo && i <= bHi) bandE += fftMag[i];
    else baseline += fftMag[i];
  }

  const bandCount = Math.max(1, bHi - bLo + 1);
  const baselineCount = Math.max(1, bins - 1 - bandCount);
  const bandNorm = bandE / bandCount;
  const baselineNorm = baseline / baselineCount;
  return baselineNorm > 0 ? bandNorm / baselineNorm : 0;
}
/**
 * Half-spectrum magnitude of a real signal via radix-2 Cooley-Tukey FFT.
 *
 * The previous naive DFT was O(N^2): ~1M trig calls per PAD sample. This is
 * O(N log N) with a precomputed twiddle recurrence. N must be a power of two
 * (the caller always passes 64 or 128); other lengths fall back to the naive
 * path.
 */
function fftMagnitudeReal(real: Float64Array): Float64Array {
  const N = real.length;
  if (N === 0) return new Float64Array(1);
  if ((N & (N - 1)) !== 0) return naiveMagnitude(real);

  // Bit-reversal permutation.
  const a = new Float64Array(N);
  for (let i = 0, j = 0; i < N; i++) {
    a[i] = real[i];
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const t = a[i];
      a[i] = a[j];
      a[j] = t;
    }
  }

  // Iterative butterflies with a running twiddle factor (no per-butterfly trig).
  for (let len = 2; len <= N; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    const half = len >> 1;
    for (let i = 0; i < N; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < half; k++) {
        const uRe = a[i + k];
        const uIm = a[i + k + half];
        const vRe = uRe * curRe - uIm * curIm;
        a[i + k] = uRe + vRe;
        a[i + k + half] = uRe - vRe;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }

  const half = N >> 1;
  const out = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) {
    out[k] = Math.hypot(a[k], a[k + half]);
  }
  return out;
}

/** Fallback for non-power-of-two lengths. */
function naiveMagnitude(real: Float64Array): Float64Array {
  const N = real.length;
  const half = N >> 1;
  const out = new Float64Array(half + 1);
  for (let k = 0; k <= half; k++) {
    let re = 0;
    let im = 0;
    for (let n = 0; n < N; n++) {
      const ang = (-2 * Math.PI * k * n) / N;
      re += real[n] * Math.cos(ang);
      im += real[n] * Math.sin(ang);
    }
    out[k] = Math.hypot(re, im);
  }
  return out;
}
function sampleSkinHues(rgba: Uint8ClampedArray, w: number, h: number): number[] {
  const out: number[] = [];
  const total = w * h;
  const step = Math.max(1, Math.floor(total / 400));
  for (let i = 0; i < total; i += step) {
    const o = i * 4;
    const r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    const hi = r > g ? (r > b ? r : b) : g > b ? g : b;
    const lo = r < g ? (r < b ? r : b) : g < b ? g : b;
    if (r > 95 && g > 40 && b > 20 && r > g && r > b && hi - lo > 15) {
      const hsv = rgbToHsv(r, g, b);
      if (hsv.s > 0.2 && hsv.v > 0.3 && hsv.v < 0.95) out.push(hsv.h);
    }
  }
  return out;
}

function hueRange(hues: number[]): number {
  if (hues.length === 0) return 0;
  // Map hues to unit-circle-aware range.
  let min = hues[0], max = hues[0];
  for (const h of hues) {
    let d = h - min;
    if (d > 180) min += 360;
    if (d < -180) max -= 360;
    if (h < min) min = h;
    if (h > max) max = h;
  }
  return Math.abs(max - min);
}

/**
 * Detects a broad, flat specular highlight: a cluster of very bright pixels
 * whose luma barely varies.
 *
 * This previously computed the MEAN of the bright pixels and compared it to
 * `specularNarrowSpec`, which can never fire (the mean of values all at or
 * above 220 is always at or above 220). It now computes the actual variance,
 * so a genuinely flat highlight (screen glare) registers and a real specular
 * point on skin does not.
 */
function detectSpecular(lum: Uint8ClampedArray): boolean {
  let count = 0;
  let sum = 0;
  for (let i = 0; i < lum.length; i++) {
    if (lum[i] >= PAD_THRESHOLDS.specularIntensityMin) {
      count++;
      sum += lum[i];
    }
  }
  if (count < 8) return false;

  const mean = sum / count;
  let sqSum = 0;
  for (let i = 0; i < lum.length; i++) {
    if (lum[i] >= PAD_THRESHOLDS.specularIntensityMin) {
      const d = lum[i] - mean;
      sqSum += d * d;
    }
  }
  const variance = sqSum / count;

  // Flat variance means a uniform blown-out patch rather than a real highlight.
  return variance < PAD_THRESHOLDS.specularMaxVariance && count / lum.length > 0.01;
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return { h, s, v: max };
}
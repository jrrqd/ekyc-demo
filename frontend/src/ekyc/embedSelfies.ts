/**
 * Embed selfie crops for face matching. Pure orchestration over detectors so
 * callers can await embeddings from the crops CaptureView just finished,
 * instead of racing React state updates.
 */

import { detectFaceInImage } from '../session/landmarker';
import { embedFace } from '../face/embedder';
import type { SelfieCrop } from '../types';

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image load failed'));
    img.src = dataUrl;
  });
}

/** Embed each crop that has a usable face. Skips bad crops silently. */
export async function embedSelfieCrops(crops: SelfieCrop[]): Promise<Float32Array[]> {
  const embeds: Float32Array[] = [];
  for (const crop of crops) {
    try {
      const img = await loadImage(crop.dataUrl);
      const det = await detectFaceInImage(img);
      const lms = det.faceLandmarks?.[0];
      if (!lms || lms.length === 0) continue;
      const emb = await embedFace(img, lms, img.width, img.height);
      embeds.push(emb);
    } catch {
      /* skip bad crop */
    }
  }
  return embeds;
}

import type { Provenance } from '../types';

export const PROVENANCE: Record<string, Provenance> = {
  blink: {
    label: 'Blink detection',
    source: 'MediaPipe FaceLandmarker blendshapes: eyeBlinkLeft, eyeBlinkRight',
    method: 'Eye Aspect Ratio (EAR): max(eyeBlinkLeft, eyeBlinkRight). Closed when score crosses 0.70, open when score drops below 0.30. Counts one open-to-closed-to-open cycle as one blink. Closed phase must last at least 60ms.',
    weight: 0.20,
  },
  mouth: {
    label: 'Mouth open',
    source: 'MediaPipe FaceLandmarker blendshape: jawOpen',
    method: 'jawOpen greater than 0.45 sustained for at least 300ms. EMA smoothing at alpha 0.4 to suppress single-frame noise.',
    weight: 0.15,
  },
  headPose: {
    label: 'Head turn',
    source: 'MediaPipe FaceLandmarker facialTransformationMatrixes (4 by 4)',
    method: 'Decompose the matrix into yaw, pitch, and roll. Pass when yaw reaches plus or minus 25 degrees, or pitch reaches plus or minus 20 degrees, at any point in the session.',
    weight: 0.25,
  },
  gaze: {
    label: 'Gaze shift',
    source: 'MediaPipe FaceLandmarker landmarks: iris centers (468, 473) and eye corners (33, 133, 263, 362)',
    method: 'Iris offset from the eye-corner midpoint, normalized by eye width. Threshold 0.15, sustained for at least 500ms.',
    weight: 0.20,
  },
  challenge: {
    label: 'Random challenge',
    source: 'Generated per session: 1 to 3 prompts at evenly-spaced times',
    method: 'A randomized prompt the user must follow, such as "blink twice" or "turn left." A prerecorded replay cannot follow an unseen prompt. Satisfied when the relevant signal meets its threshold while the prompt is active.',
    weight: 0.20,
  },
  padFlat: {
    label: 'Flat texture',
    source: 'Face ROI canvas, downsampled to 96 by 96',
    method: 'Laplacian variance below 60 AND mean gradient magnitude below 4.0 across at least 60% of samples. Paper printouts have unusually uniform micro-texture.',
    weight: 0,
  },
  padScreen: {
    label: 'Screen moire',
    source: 'Face ROI luminance',
    method: 'Naive DFT of luminance rows. Ratio of energy in the 0.15 to 0.45 normalized-frequency band versus baseline. A ratio above 3x is suggestive of display moire. Cheap but indicative.',
    weight: 0,
  },
  padRigid: {
    label: 'Rigid framing',
    source: 'Per-frame face bounding box',
    method: 'IoU of consecutive face boxes above 0.97 across at least 90% of samples, while the face appears to be moving. A photo or screen held still while the head is supposed to be turning is anomalous.',
    weight: 0,
  },
  padHue: {
    label: 'Hue drift',
    source: 'Pixels in the face ROI classified as skin by RGB thresholds',
    method: 'Range of HSV hue over the session. Below 2 degrees is too flat (paper). Above 25 degrees is too variable (screen auto-brightness or color cast).',
    weight: 0,
  },
  padSpec: {
    label: 'Specular hotspot',
    source: 'Luminance histogram in the face ROI',
    method: 'Cluster of pixels above 220 luma with low intensity variance (narrow range). Typical of a glossy display surface reflecting room light.',
    weight: 0,
  },
};

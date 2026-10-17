#!/usr/bin/env node
// Pre-build: download MediaPipe FaceLandmarker wasm + model, onnxruntime-web
// wasm, and the face recognition ONNX into public/liveness/wasm/.

import { createWriteStream, mkdirSync, statSync, existsSync, copyFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname as pathDirname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createReadStream, createWriteStream as crs } from 'node:fs';
import { Readable } from 'node:stream';

const __dirname = pathDirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = pathDirname(__dirname) + '/public';
const WASM_DIR = `${PUBLIC_DIR}/liveness/wasm`;
const NPM_ROOT = pathDirname(__dirname) + '/node_modules';

const FILES = [
  {
    name: 'models/face_landmarker.task',
    url: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
    minBytes: 1_000_000,
  },
  {
    // MobileFaceNet ArcFace (immich buffalo_s recognition). Research/demo use.
    name: 'models/face_recognizer.onnx',
    url: 'https://huggingface.co/immich-app/buffalo_s/resolve/main/recognition/model.onnx',
    minBytes: 5_000_000,
  },
];

const TASKS_VISION_COPIES = [
  ['wasm/vision_wasm_internal.js', 'tasks-vision/vision_wasm_internal.js'],
  ['wasm/vision_wasm_internal.wasm', 'tasks-vision/vision_wasm_internal.wasm'],
  ['wasm/vision_wasm_module_internal.js', 'tasks-vision/vision_wasm_module_internal.js'],
  ['wasm/vision_wasm_module_internal.wasm', 'tasks-vision/vision_wasm_module_internal.wasm'],
  ['wasm/vision_wasm_nosimd_internal.js', 'tasks-vision/vision_wasm_nosimd_internal.js'],
  ['wasm/vision_wasm_nosimd_internal.wasm', 'tasks-vision/vision_wasm_nosimd_internal.wasm'],
  ['vision_bundle.mjs', 'tasks-vision/vision_bundle.mjs'],
];

async function downloadOnce(url, dest, minBytes) {
  const targetDir = dirname(dest);
  mkdirSync(targetDir, { recursive: true });
  if (existsSync(dest) && statSync(dest).size >= minBytes) {
    return;
  }
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok || !r.body) {
    throw new Error(`download failed ${r.status} ${url}`);
  }
  await pipeline(Readable.fromWeb(r.body), createWriteStream(dest));
  if (statSync(dest).size < minBytes) {
    throw new Error(`downloaded ${url} is too small`);
  }
}

function copyOrtWasm() {
  const ortDir = join(NPM_ROOT, 'onnxruntime-web', 'dist');
  if (!existsSync(ortDir)) {
    throw new Error('onnxruntime-web not installed; cannot vendor wasm');
  }
  const destDir = join(WASM_DIR, 'ort');
  mkdirSync(destDir, { recursive: true });

  // UMD entry used by embedder.ts (loads as a classic script).
  const umd = join(ortDir, 'ort.wasm.min.js');
  if (!existsSync(umd)) throw new Error(`missing ${umd}`);
  copyFileSync(umd, join(destDir, 'ort.wasm.min.js'));

  for (const name of readdirSync(ortDir)) {
    if (
      name.endsWith('.wasm') ||
      name.endsWith('.mjs') ||
      name.includes('wasm-core') ||
      name.includes('wasm-simd') ||
      name.includes('wasm-threaded')
    ) {
      // Keep the set small: only the wasm binaries + the UMD helper siblings.
      if (name.endsWith('.wasm') || name === 'ort.wasm.min.js' || name.startsWith('ort-wasm')) {
        copyFileSync(join(ortDir, name), join(destDir, name));
      }
    }
  }
  // Always copy every .wasm under dist/.
  for (const name of readdirSync(ortDir)) {
    if (name.endsWith('.wasm')) {
      copyFileSync(join(ortDir, name), join(destDir, name));
    }
  }
}

// Directories this script manages. Anything else under public/liveness/wasm/ is
// a leftover from a reverted approach and must not be copied into dist/.
const MANAGED_WASM_DIRS = ['models', 'tasks-vision', 'ort'];

function pruneStaleWasmDirs() {
  if (!existsSync(WASM_DIR)) return;
  for (const name of readdirSync(WASM_DIR)) {
    const full = `${WASM_DIR}/${name}`;
    if (!statSync(full).isDirectory()) continue;
    if (MANAGED_WASM_DIRS.includes(name)) continue;
    process.stdout.write(`prune stale wasm dir ${name}\n`);
    rmSync(full, { recursive: true, force: true });
  }
}

async function main() {
  pruneStaleWasmDirs();
  mkdirSync(`${WASM_DIR}/models`, { recursive: true });
  mkdirSync(`${WASM_DIR}/tasks-vision`, { recursive: true });

  for (const f of FILES) {
    const dest = `${WASM_DIR}/${f.name}`;
    process.stdout.write(`fetch ${f.url} → ${dest}\n`);
    await downloadOnce(f.url, dest, f.minBytes);
  }

  const npmDir = `${NPM_ROOT}/@mediapipe/tasks-vision`;
  for (const [relSrc, relDst] of TASKS_VISION_COPIES) {
    const src = `${npmDir}/${relSrc}`;
    const dest = `${WASM_DIR}/${relDst}`;
    if (!existsSync(src)) {
      throw new Error(`@mediapipe/tasks-vision not installed; cannot copy ${src}`);
    }
    mkdirSync(dirname(dest), { recursive: true });
    if (!existsSync(dest) || statSync(dest).size !== statSync(src).size) {
      await pipeline(createReadStream(src), crs(dest));
    }
  }

  copyOrtWasm();
  process.stdout.write('prebuild: wasm assets ready\n');
}

void __dirname;
main().catch((e) => {
  process.stderr.write(`prebuild failed: ${e.message ?? e}\n`);
  process.exit(1);
});

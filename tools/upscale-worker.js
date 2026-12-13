/**
 * tools/upscale-worker.js
 * Dedicated Web Worker for parallel Swin2SR AI super-resolution tile inference.
 * Uses a single WASM SIMD thread per OS worker (zero SharedArrayBuffer dependency),
 * or WebGPU with live warmup verification before committing to GPU execution.
 */

'use strict';

let transformersPromise = null;
let loadedHfId = null;
let activePipe = null;
let RawImageClass = null;
let activeDevice = 'wasm';

/**
 * Load Transformers.js once per worker and configure ONNX WASM flags for worker threads.
 */
async function ensureTransformers() {
  if (transformersPromise) return transformersPromise;

  transformersPromise = (async () => {
    let mod = null;
    try {
      mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.4.0/dist/transformers.min.js');
    } catch (_err) {
      mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers');
    }

    if (mod && mod.env) {
      mod.env.allowLocalModels = false;
      mod.env.useBrowserCache = true;

      // Each worker already runs on its own OS thread; keep numThreads=1 and proxy=false for parallel pool safety
      const wasmCfg = mod.env.backends?.onnx?.wasm;
      if (wasmCfg) {
        wasmCfg.simd = true;
        wasmCfg.proxy = false;
        wasmCfg.numThreads = 1;
      }
    }

    return mod;
  })().catch((err) => {
    transformersPromise = null;
    throw err;
  });

  return transformersPromise;
}

/**
 * Convert a model output RawImage into a packed RGBA buffer ready for Transferable return.
 */
function rawImageToRgbaBuffer(rawImg) {
  const w = rawImg.width;
  const h = rawImg.height;
  const ch = rawImg.channels || 3;
  const src = rawImg.data;
  const rgba = new Uint8ClampedArray(w * h * 4);

  if (ch === 4 && src.length === rgba.length) {
    rgba.set(src);
  } else {
    for (let i = 0, s = 0, d = 0; i < w * h; i += 1, s += ch, d += 4) {
      rgba[d] = src[s];
      rgba[d + 1] = ch > 1 ? src[s + 1] : src[s];
      rgba[d + 2] = ch > 2 ? src[s + 2] : src[s];
      rgba[d + 3] = ch === 4 ? src[s + 3] : 255;
    }
  }

  return { width: w, height: h, buffer: rgba.buffer };
}

/**
 * Initialize pipeline with live 16x16 WebGPU warmup check and automatic WASM fallback.
 */
async function handleInit({ hfId, preferWebGPU }) {
  try {
    const mod = await ensureTransformers();
    const { pipeline, RawImage } = mod;
    RawImageClass = RawImage;

    if (activePipe && loadedHfId === hfId) {
      self.postMessage({
        type: 'ready',
        deviceUsed: activeDevice,
        webgpuFallbackReason: null,
      });
      return;
    }

    const progressCallback = (info) => {
      if (info && info.status === 'progress' && typeof info.progress === 'number') {
        self.postMessage({
          type: 'progress',
          progress: Math.round(info.progress),
        });
      }
    };

    let pipe = null;
    let deviceUsed = 'wasm';
    let webgpuFallbackReason = null;

    if (preferWebGPU && self.navigator?.gpu && typeof self.navigator.gpu.requestAdapter === 'function') {
      try {
        let adapter = await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) {
          adapter = await self.navigator.gpu.requestAdapter();
        }
        if (!adapter) {
          throw new Error('No WebGPU adapter available.');
        }

        const candidatePipe = await pipeline('image-to-image', hfId, {
          device: 'webgpu',
          dtype: 'fp32',
          progress_callback: progressCallback,
        });

        // Verify real WebGPU kernel execution using a tiny 16x16 warmup pass
        const dummyRgba = new Uint8ClampedArray(16 * 16 * 4);
        const warmupImg = new RawImage(dummyRgba, 16, 16, 4);
        await candidatePipe(warmupImg);

        pipe = candidatePipe;
        deviceUsed = 'webgpu';
      } catch (gpuErr) {
        webgpuFallbackReason = gpuErr?.message || String(gpuErr);
        pipe = null;
      }
    }

    if (!pipe) {
      try {
        pipe = await pipeline('image-to-image', hfId, {
          device: 'wasm',
          dtype: 'q8',
          progress_callback: progressCallback,
        });
      } catch (_q8Err) {
        pipe = await pipeline('image-to-image', hfId, {
          device: 'wasm',
          progress_callback: progressCallback,
        });
      }
      deviceUsed = 'wasm';
    }

    activePipe = pipe;
    loadedHfId = hfId;
    activeDevice = deviceUsed;

    self.postMessage({
      type: 'ready',
      deviceUsed,
      webgpuFallbackReason,
    });
  } catch (err) {
    self.postMessage({
      type: 'init-error',
      error: err?.message || String(err),
    });
  }
}

/**
 * Process one RGBA image tile and return the upscaled RGBA buffer via Transferable.
 */
async function handleTile({ jobId, tileIndex, width, height, buffer }) {
  try {
    if (!activePipe || !RawImageClass) {
      throw new Error('Model pipeline is not initialized inside the worker.');
    }

    const inputRaw = new RawImageClass(new Uint8ClampedArray(buffer), width, height, 4);
    const outRaw = await activePipe(inputRaw);
    const result = rawImageToRgbaBuffer(outRaw);

    self.postMessage(
      {
        type: 'tile-done',
        jobId,
        tileIndex,
        width: result.width,
        height: result.height,
        buffer: result.buffer,
      },
      [result.buffer]
    );
  } catch (err) {
    self.postMessage({
      type: 'tile-error',
      jobId,
      tileIndex,
      error: err?.message || String(err),
    });
  }
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || !data.type) return;

  if (data.type === 'init') {
    handleInit(data);
  } else if (data.type === 'tile') {
    handleTile(data);
  }
});

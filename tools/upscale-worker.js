/**
 * tools/upscale-worker.js
 * Dedicated Web Worker for parallel Swin2SR AI super-resolution tile inference.
 * Uses a single WASM SIMD thread per OS worker (zero SharedArrayBuffer dependency),
 * or WebGPU with live 64x64 RGB warmup verification before committing to GPU execution.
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
      mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js');
    } catch (_err1) {
      try {
        mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3');
      } catch (_err2) {
        mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers');
      }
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
 * Initialize pipeline with live 64x64 RGB WebGPU warmup check and WASM fallback.
 */
async function handleInit({ hfId, preferWebGPU, forceWebGPU }) {
  try {
    const mod = await ensureTransformers();
    const { pipeline, RawImage } = mod;
    RawImageClass = RawImage;

    if (
      activePipe &&
      loadedHfId === hfId &&
      (!preferWebGPU || activeDevice === 'webgpu')
    ) {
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

    if (preferWebGPU) {
      try {
        if (!self.navigator?.gpu || typeof self.navigator.gpu.requestAdapter !== 'function') {
          throw new Error('WebGPU API is unavailable inside Web Worker in this browser.');
        }

        let adapter = await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) {
          adapter = await self.navigator.gpu.requestAdapter();
        }
        if (!adapter) {
          throw new Error('No WebGPU GPU adapter found inside Worker.');
        }

        let candidatePipe = null;
        try {
          candidatePipe = await pipeline('image-to-image', hfId, {
            device: 'webgpu',
            dtype: 'fp32',
            progress_callback: progressCallback,
          });
        } catch (_fp32Err) {
          candidatePipe = await pipeline('image-to-image', hfId, {
            device: 'webgpu',
            progress_callback: progressCallback,
          });
        }

        // Verify real WebGPU kernel execution on Swin2SR's native 64x64 3-channel RGB patch
        const dummyRgb = new Uint8ClampedArray(64 * 64 * 3);
        const warmupImg = new RawImage(dummyRgb, 64, 64, 3);
        await candidatePipe(warmupImg);

        pipe = candidatePipe;
        deviceUsed = 'webgpu';
      } catch (gpuErr) {
        webgpuFallbackReason = gpuErr?.message || String(gpuErr);
        pipe = null;

        if (forceWebGPU) {
          self.postMessage({
            type: 'ready',
            deviceUsed: 'webgpu-failed',
            webgpuFallbackReason,
          });
          return;
        }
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
 * Process one RGBA image tile (converted cleanly to RGB) and return the upscaled RGBA buffer via Transferable.
 */
async function handleTile({ jobId, tileIndex, width, height, buffer }) {
  try {
    if (!activePipe || !RawImageClass) {
      throw new Error('Model pipeline is not initialized inside the worker.');
    }

    let inputRaw = new RawImageClass(new Uint8ClampedArray(buffer), width, height, 4);
    if (typeof inputRaw.rgb === 'function') {
      inputRaw = inputRaw.rgb();
    }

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

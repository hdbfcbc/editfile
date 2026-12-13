'use strict';

/* ==========================================================================
   EditFileOS - AI Image Upscaler Studio (tools/upscale-image.js)
   Upscayl-inspired workflow running 100% on client hardware:
   1. Swin2SR neural networks via @huggingface/transformers (WebGPU / Multi-Worker WASM)
   2. Parallel tile-level worker pool with overlapped tiling & zero PNG overhead
   3. Upscale & Settings tabs, CPU Power selector, Ctrl+V paste, & Batch ZIP export
   4. 1x / 2x / 4x comparison zoom lens + direct download
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. Constants, Platform Detection & Model Configurations -----------------
  const SUPPORTED_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const UA = navigator.userAgent || '';
  const IS_IOS =
    /iPad|iPhone|iPod/i.test(UA) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const IS_MOBILE = IS_IOS || /Android|Mobile/i.test(UA);

  function getMaxOutputDim() {
    if (IS_IOS) return 2048;
    if (IS_MOBILE) return 3072;
    return 4096;
  }

  const MODELS = {
    'realworld-4x': {
      hfId: 'Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr',
      nativeScale: 4,
      postSharpen: 0.28,
      clarity: 0.16,
      label: 'Real-World 4x AI',
    },
    'digital-art': {
      hfId: 'Xenova/swin2SR-classical-sr-x2-64',
      nativeScale: 2,
      postSharpen: 0.35,
      clarity: 0.22,
      label: 'Digital Art AI',
    },
    ultrasharp: {
      hfId: 'Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr',
      nativeScale: 4,
      postSharpen: 0.65,
      clarity: 0.30,
      label: 'UltraSharp 4x AI',
    },
    'fast-local': {
      hfId: null,
      nativeScale: 1,
      postSharpen: 0.85,
      clarity: 0.28,
      label: 'Fast Local HD',
    },
  };

  // ----------------- 2. DOM Elements -----------------
  const studioContainer = document.getElementById('studioContainer');
  const collapseSidebarBtn = document.getElementById('collapseSidebarBtn');
  const tabUpscaleBtn = document.getElementById('tabUpscaleBtn');
  const tabSettingsBtn = document.getElementById('tabSettingsBtn');
  const panelUpscale = document.getElementById('panelUpscale');
  const panelSettings = document.getElementById('panelSettings');

  const batchModeToggle = document.getElementById('batchModeToggle');
  const selectImageBtn = document.getElementById('selectImageBtn');
  const fileInput = document.getElementById('fileInput');
  const selectedFileMeta = document.getElementById('selectedFileMeta');

  const modelSelect = document.getElementById('modelSelect');
  const doubleUpscaleToggle = document.getElementById('doubleUpscaleToggle');
  const scaleBadge = document.getElementById('scaleBadge');
  const scaleRange = document.getElementById('scaleRange');
  const targetDimsPreview = document.getElementById('targetDimsPreview');

  const formatSummaryNote = document.getElementById('formatSummaryNote');
  const formatSelect = document.getElementById('formatSelect');
  const polishRange = document.getElementById('polishRange');
  const polishValue = document.getElementById('polishValue');
  const computeDeviceSelect = document.getElementById('computeDeviceSelect');
  const cpuPowerSelect = document.getElementById('cpuPowerSelect');
  const autoDownloadToggle = document.getElementById('autoDownloadToggle');

  const downloadBtn = document.getElementById('downloadBtn');
  const topDownloadBtn = document.getElementById('topDownloadBtn');
  const upscaleBtn = document.getElementById('upscaleBtn');
  const cancelBtn = document.getElementById('cancelBtn');
  const overlayCancelBtn = document.getElementById('overlayCancelBtn');
  const hardwareBadge = document.getElementById('hardwareBadge');

  const dropZone = document.getElementById('dropZone');
  const progressOverlay = document.getElementById('progressOverlay');
  const progressPercent = document.getElementById('progressPercent');
  const progressFill = document.getElementById('progressFill');
  const progressText = document.getElementById('progressText');

  const singleViewport = document.getElementById('singleViewport');
  const zoom1Btn = document.getElementById('zoom1Btn');
  const zoom2Btn = document.getElementById('zoom2Btn');
  const zoom4Btn = document.getElementById('zoom4Btn');
  const viewportDimsBadge = document.getElementById('viewportDimsBadge');
  const resetBtn = document.getElementById('resetBtn');

  const originalPreviewBox = document.getElementById('originalPreviewBox');
  const originalPreviewImg = document.getElementById('originalPreviewImg');

  const compareSection = document.getElementById('compareSection');
  const compareStage = document.getElementById('compareStage');
  const beforeImage = document.getElementById('beforeImage');
  const afterImage = document.getElementById('afterImage');
  const afterBadgeLabel = document.getElementById('afterBadgeLabel');
  const compareDivider = document.getElementById('compareDivider');
  const compareHandle = document.getElementById('compareHandle');
  const compareSlider = document.getElementById('compareSlider');
  const compareHint = document.getElementById('compareHint');

  const batchViewport = document.getElementById('batchViewport');
  const batchSummary = document.getElementById('batchSummary');
  const clearBatchBtn = document.getElementById('clearBatchBtn');
  const batchGrid = document.getElementById('batchGrid');

  // ----------------- 3. Studio State -----------------
  const state = {
    batchMode: false,
    hasWebGPU: false,
    cpuThreads: 1,
    isProcessing: false,
    cancelRequested: false,
    zoom: 1,
    originX: 50,
    originY: 50,
    single: {
      file: null,
      originalUrl: null,
      origW: 0,
      origH: 0,
      resultBlob: null,
      resultUrl: null,
      outW: 0,
      outH: 0,
      outMime: 'image/png',
    },
    batchItems: [],
    nextBatchId: 1,
  };

  let transformersModulePromise = null;
  const pipelineCache = new Map();

  // ----------------- 4. Client Hardware Detection, Parallel Worker Pool, & Fallback -----------------

  /**
   * Compute parallel worker count based on platform safety, device cores, memory, and CPU Power setting.
   */
  function getTargetWorkerCount() {
    // Strictly lock iOS Safari to 1 worker to prevent Jetsam memory crashes
    if (IS_IOS) return 1;

    const cores = navigator.hardwareConcurrency || 4;
    const memGB = navigator.deviceMemory || (IS_MOBILE ? 3 : 8);
    const mode = cpuPowerSelect ? cpuPowerSelect.value : 'auto';

    if (IS_MOBILE) {
      if (mode === 'turbo') return Math.min(3, Math.max(1, cores - 1));
      if (mode === 'eco') return 1;
      return Math.min(2, Math.max(1, Math.floor(cores / 2)));
    }

    if (mode === 'turbo') {
      return Math.min(14, Math.max(2, cores - 1));
    }
    if (mode === 'balanced') {
      return Math.min(8, Math.max(2, Math.floor(cores / 2)));
    }
    if (mode === 'eco') {
      return 2;
    }

    // Auto mode on desktop: high utilization balanced with safe RAM headroom
    if (memGB <= 2) return 2;
    if (memGB <= 4) return Math.min(4, Math.max(2, Math.floor(cores * 0.5)));
    return Math.min(10, Math.max(2, cores - 2));
  }

  async function detectClientHardware() {
    const cores = navigator.hardwareConcurrency || 4;
    const targetWorkers = getTargetWorkerCount();
    const computeMode = computeDeviceSelect ? computeDeviceSelect.value : 'auto';
    state.cpuThreads = targetWorkers;
    hardwareBadge.removeAttribute('title');

    if (IS_IOS) {
      state.hasWebGPU = false;
      if (cpuPowerSelect) {
        cpuPowerSelect.value = 'eco';
        cpuPowerSelect.disabled = true;
        cpuPowerSelect.title = 'Locked to Safe Mode on iPhone/iPad to prevent Safari memory crashes';
      }
      hardwareBadge.textContent = '📱 iPhone Safe Mode (Single-Core Low-Memory AI • up to 2K)';
      return;
    }

    if (navigator.gpu && typeof navigator.gpu.requestAdapter === 'function') {
      try {
        let adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
        if (!adapter) {
          adapter = await navigator.gpu.requestAdapter();
        }
        if (adapter) {
          state.hasWebGPU = true;
          if (computeMode === 'cpu') {
            hardwareBadge.textContent = `🚀 Local CPU Only: ${targetWorkers} of ${cores} parallel cores (SIMD)`;
          } else {
            hardwareBadge.textContent = `⚡ Local GPU (WebGPU) + ${targetWorkers}-Core CPU Fallback`;
          }
          return;
        }
      } catch (_err) {
        // Fall back to multi-worker CPU when WebGPU adapter is unavailable
      }
    }

    state.hasWebGPU = false;
    hardwareBadge.textContent =
      window.location.protocol === 'file:'
        ? `🚀 Local CPU: ${targetWorkers} of ${cores} parallel cores (open editfileos.com for WebGPU)`
        : computeMode === 'webgpu'
          ? `⚠️ WebGPU unavailable on this browser • CPU Fallback (${targetWorkers} cores)`
          : `🚀 Local CPU: ${targetWorkers} of ${cores} parallel cores (SIMD)`;
  }

  // Inline mirror of tools/upscale-worker.js used as Blob fallback on file:// or restricted hosts
  const INLINE_WORKER_SOURCE = [
    "'use strict';",
    'let transformersPromise = null;',
    'let loadedHfId = null;',
    'let activePipe = null;',
    'let RawImageClass = null;',
    "let activeDevice = 'wasm';",
    'async function ensureTransformers() {',
    '  if (transformersPromise) return transformersPromise;',
    '  transformersPromise = (async () => {',
    '    let mod = null;',
    '    try {',
    "      mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.5.1/dist/transformers.min.js');",
    '    } catch (_err1) {',
    '      try {',
    "        mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3');",
    '      } catch (_err2) {',
    "        mod = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers');",
    '      }',
    '    }',
    '    if (mod && mod.env) {',
    '      mod.env.allowLocalModels = false;',
    '      mod.env.useBrowserCache = true;',
    '      const wasmCfg = mod.env.backends?.onnx?.wasm;',
    '      if (wasmCfg) {',
    '        wasmCfg.simd = true;',
    '        wasmCfg.proxy = false;',
    '        wasmCfg.numThreads = 1;',
    '      }',
    '    }',
    '    return mod;',
    '  })().catch((err) => {',
    '    transformersPromise = null;',
    '    throw err;',
    '  });',
    '  return transformersPromise;',
    '}',
    'function rawImageToRgbaBuffer(rawImg) {',
    '  const w = rawImg.width;',
    '  const h = rawImg.height;',
    '  const ch = rawImg.channels || 3;',
    '  const src = rawImg.data;',
    '  const rgba = new Uint8ClampedArray(w * h * 4);',
    '  if (ch === 4 && src.length === rgba.length) {',
    '    rgba.set(src);',
    '  } else {',
    '    for (let i = 0, s = 0, d = 0; i < w * h; i += 1, s += ch, d += 4) {',
    '      rgba[d] = src[s];',
    '      rgba[d + 1] = ch > 1 ? src[s + 1] : src[s];',
    '      rgba[d + 2] = ch > 2 ? src[s + 2] : src[s];',
    '      rgba[d + 3] = ch === 4 ? src[s + 3] : 255;',
    '    }',
    '  }',
    '  return { width: w, height: h, buffer: rgba.buffer };',
    '}',
    'async function handleInit({ hfId, preferWebGPU, forceWebGPU }) {',
    '  try {',
    '    const mod = await ensureTransformers();',
    '    const { pipeline, RawImage } = mod;',
    '    RawImageClass = RawImage;',
    '    if (activePipe && loadedHfId === hfId && (!preferWebGPU || activeDevice === "webgpu")) {',
    "      self.postMessage({ type: 'ready', deviceUsed: activeDevice, webgpuFallbackReason: null });",
    '      return;',
    '    }',
    '    const progressCallback = (info) => {',
    "      if (info && info.status === 'progress' && typeof info.progress === 'number') {",
    "        self.postMessage({ type: 'progress', progress: Math.round(info.progress) });",
    '      }',
    '    };',
    '    let pipe = null;',
    "    let deviceUsed = 'wasm';",
    '    let webgpuFallbackReason = null;',
    '    if (preferWebGPU) {',
    '      try {',
    "        if (!self.navigator?.gpu || typeof self.navigator.gpu.requestAdapter !== 'function') {",
    "          throw new Error('WebGPU API unavailable inside Web Worker.');",
    '        }',
    "        let adapter = await self.navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });",
    '        if (!adapter) adapter = await self.navigator.gpu.requestAdapter();',
    "        if (!adapter) throw new Error('No WebGPU GPU adapter found inside Worker.');",
    '        let candidatePipe = null;',
    '        try {',
    "          candidatePipe = await pipeline('image-to-image', hfId, {",
    "            device: 'webgpu',",
    "            dtype: 'fp32',",
    '            progress_callback: progressCallback,',
    '          });',
    '        } catch (_fp32Err) {',
    "          candidatePipe = await pipeline('image-to-image', hfId, {",
    "            device: 'webgpu',",
    '            progress_callback: progressCallback,',
    '          });',
    '        }',
    '        const dummyRgb = new Uint8ClampedArray(64 * 64 * 3);',
    '        const warmupImg = new RawImage(dummyRgb, 64, 64, 3);',
    '        await candidatePipe(warmupImg);',
    '        pipe = candidatePipe;',
    "        deviceUsed = 'webgpu';",
    '      } catch (gpuErr) {',
    '        webgpuFallbackReason = gpuErr?.message || String(gpuErr);',
    '        pipe = null;',
    '        if (forceWebGPU) {',
    "          self.postMessage({ type: 'ready', deviceUsed: 'webgpu-failed', webgpuFallbackReason });",
    '          return;',
    '        }',
    '      }',
    '    }',
    '    if (!pipe) {',
    '      try {',
    "        pipe = await pipeline('image-to-image', hfId, { device: 'wasm', dtype: 'q8', progress_callback: progressCallback });",
    '      } catch (_q8Err) {',
    "        pipe = await pipeline('image-to-image', hfId, { device: 'wasm', progress_callback: progressCallback });",
    '      }',
    "      deviceUsed = 'wasm';",
    '    }',
    '    activePipe = pipe;',
    '    loadedHfId = hfId;',
    '    activeDevice = deviceUsed;',
    "    self.postMessage({ type: 'ready', deviceUsed, webgpuFallbackReason });",
    '  } catch (err) {',
    "    self.postMessage({ type: 'init-error', error: err?.message || String(err) });",
    '  }',
    '}',
    'async function handleTile({ jobId, tileIndex, width, height, buffer }) {',
    '  try {',
    "    if (!activePipe || !RawImageClass) throw new Error('Pipeline not ready');",
    '    let inputRaw = new RawImageClass(new Uint8ClampedArray(buffer), width, height, 4);',
    "    if (typeof inputRaw.rgb === 'function') inputRaw = inputRaw.rgb();",
    '    const outRaw = await activePipe(inputRaw);',
    '    const result = rawImageToRgbaBuffer(outRaw);',
    "    self.postMessage({ type: 'tile-done', jobId, tileIndex, width: result.width, height: result.height, buffer: result.buffer }, [result.buffer]);",
    '  } catch (err) {',
    "    self.postMessage({ type: 'tile-error', jobId, tileIndex, error: err?.message || String(err) });",
    '  }',
    '}',
    "self.addEventListener('message', (event) => {",
    '  const data = event.data;',
    '  if (!data || !data.type) return;',
    "  if (data.type === 'init') handleInit(data);",
    "  else if (data.type === 'tile') handleTile(data);",
    '});',
  ].join('\n');

  const workerPool = {
    hfId: null,
    deviceUsed: null,
    workers: [],
    blobUrl: null,
    targetWorkers: 0,
    jobSeq: 1,
  };

  function getInlineBlobUrl() {
    if (!workerPool.blobUrl) {
      const blob = new Blob([INLINE_WORKER_SOURCE], { type: 'text/javascript' });
      workerPool.blobUrl = URL.createObjectURL(blob);
    }
    return workerPool.blobUrl;
  }

  /**
   * Spawn a module Web Worker, falling back to Blob Worker on file:// URLs.
   */
  function spawnRawWorker(forceBlob = false) {
    if (!forceBlob && window.location.protocol !== 'file:') {
      try {
        return new Worker('./upscale-worker.js', { type: 'module' });
      } catch (_secErr) {
        // Fall back to Blob Worker if external worker load fails
      }
    }
    return new Worker(getInlineBlobUrl(), { type: 'module' });
  }

  /**
   * Immediately terminate all active pool workers and reject pending work.
   */
  function terminateWorkerPool(cancelError = null) {
    for (const handle of workerPool.workers) {
      if (handle.pendingInit) {
        handle.pendingInit.reject(cancelError || new Error('WORKER_TERMINATED'));
        handle.pendingInit = null;
      }
      if (handle.pendingTile) {
        handle.pendingTile.reject(cancelError || new Error('WORKER_TERMINATED'));
        handle.pendingTile = null;
      }
      try {
        handle.worker.terminate();
      } catch (_err) {
        // Ignore termination failures
      }
    }
    workerPool.workers = [];
    workerPool.hfId = null;
    workerPool.deviceUsed = null;
    workerPool.targetWorkers = 0;

    if (workerPool.blobUrl) {
      URL.revokeObjectURL(workerPool.blobUrl);
      workerPool.blobUrl = null;
    }
  }

  /**
   * Create and initialize a single worker handle with Blob fallback on script load error.
   */
  function createAndInitWorker(
    hfId,
    preferWebGPU,
    forceWebGPU,
    onDownloadProgress,
    forceBlob = false
  ) {
    return new Promise((resolve, reject) => {
      let worker = null;
      try {
        worker = spawnRawWorker(forceBlob);
      } catch (err) {
        reject(err);
        return;
      }

      const handle = {
        worker,
        pendingInit: { resolve, reject },
        pendingTile: null,
      };
      workerPool.workers.push(handle);

      const cleanupFail = (errObj) => {
        if (handle.pendingInit) {
          const p = handle.pendingInit;
          handle.pendingInit = null;
          p.reject(errObj);
        } else if (handle.pendingTile) {
          const p = handle.pendingTile;
          handle.pendingTile = null;
          p.reject(errObj);
        }
      };

      worker.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || !msg.type) return;

        if (msg.type === 'progress' && onDownloadProgress) {
          onDownloadProgress(msg.progress);
        } else if (msg.type === 'ready' && handle.pendingInit) {
          const p = handle.pendingInit;
          handle.pendingInit = null;
          p.resolve({
            handle,
            deviceUsed: msg.deviceUsed,
            webgpuFallbackReason: msg.webgpuFallbackReason,
          });
        } else if (msg.type === 'init-error' && handle.pendingInit) {
          const p = handle.pendingInit;
          handle.pendingInit = null;
          p.reject(new Error(msg.error || 'Failed to initialize AI model inside worker.'));
        } else if (msg.type === 'tile-done' && handle.pendingTile) {
          const p = handle.pendingTile;
          handle.pendingTile = null;
          p.resolve({
            width: msg.width,
            height: msg.height,
            buffer: msg.buffer,
          });
        } else if (msg.type === 'tile-error' && handle.pendingTile) {
          const p = handle.pendingTile;
          handle.pendingTile = null;
          p.reject(new Error(msg.error || 'Failed processing tile inside worker.'));
        }
      });

      worker.addEventListener('error', (errEvent) => {
        if (handle.pendingInit && !forceBlob && window.location.protocol !== 'file:') {
          const p = handle.pendingInit;
          handle.pendingInit = null;
          workerPool.workers = workerPool.workers.filter((item) => item !== handle);
          try {
            worker.terminate();
          } catch (_e) {
            // Ignore
          }
          createAndInitWorker(hfId, preferWebGPU, forceWebGPU, onDownloadProgress, true).then(
            p.resolve,
            p.reject
          );
          return;
        }
        cleanupFail(new Error(errEvent?.message || 'Unexpected worker error.'));
      });

      worker.postMessage({
        type: 'init',
        hfId,
        preferWebGPU,
        forceWebGPU,
      });
    });
  }

  /**
   * Dispatch a single RGBA tile buffer via Transferable to an idle worker.
   */
  function runTileOnWorker(handle, jobId, tileIndex, width, height, buffer) {
    return new Promise((resolve, reject) => {
      if (state.cancelRequested) {
        reject(new Error('USER_CANCELLED'));
        return;
      }
      handle.pendingTile = { resolve, reject };
      handle.worker.postMessage(
        {
          type: 'tile',
          jobId,
          tileIndex,
          width,
          height,
          buffer,
        },
        [buffer]
      );
    });
  }

  /**
   * Two-phase pool initialization: Worker #0 downloads & tests WebGPU once,
   * then remaining WASM workers spin up in parallel directly from cache.
   */
  async function ensureWorkerPool(hfId, wantWebGPU, onDownloadProgress, onStatusText) {
    if (typeof window.Worker === 'undefined') {
      throw new Error('WEB_WORKERS_UNSUPPORTED');
    }

    const desiredCount = getTargetWorkerCount();
    if (
      workerPool.workers.length > 0 &&
      workerPool.hfId === hfId &&
      ((wantWebGPU && workerPool.deviceUsed === 'webgpu') ||
        (!wantWebGPU && workerPool.deviceUsed === 'wasm' && workerPool.workers.length === desiredCount))
    ) {
      return { status: 'ready', pool: workerPool, webgpuFallbackReason: null };
    }

    terminateWorkerPool();

    const firstRes = await createAndInitWorker(
      hfId,
      wantWebGPU,
      wantWebGPU,
      onDownloadProgress,
      false
    );
    if (state.cancelRequested) {
      terminateWorkerPool(new Error('USER_CANCELLED'));
      throw new Error('USER_CANCELLED');
    }

    if (firstRes.deviceUsed === 'webgpu') {
      workerPool.hfId = hfId;
      workerPool.deviceUsed = 'webgpu';
      workerPool.targetWorkers = 1;
      hardwareBadge.textContent = '⚡ Running on Local GPU (WebGPU — Worker)';
      return { status: 'ready', pool: workerPool, webgpuFallbackReason: null };
    }

    if (firstRes.deviceUsed === 'webgpu-failed') {
      const reason = firstRes.webgpuFallbackReason || 'Worker WebGPU init failed';
      terminateWorkerPool();
      return { status: 'webgpu-failed', pool: null, webgpuFallbackReason: reason };
    }

    if (desiredCount > 1) {
      onStatusText?.(`Warming up ${desiredCount} parallel CPU cores...`);
      const extraPromises = [];
      for (let i = 1; i < desiredCount; i += 1) {
        extraPromises.push(createAndInitWorker(hfId, false, false, null, false));
      }

      const settled = await Promise.allSettled(extraPromises);
      if (state.cancelRequested) {
        terminateWorkerPool(new Error('USER_CANCELLED'));
        throw new Error('USER_CANCELLED');
      }

      const succeededHandles = new Set([firstRes.handle]);
      for (const item of settled) {
        if (item.status === 'fulfilled') {
          succeededHandles.add(item.value.handle);
        }
      }
      workerPool.workers = workerPool.workers.filter((h) => {
        if (succeededHandles.has(h)) return true;
        try {
          h.worker.terminate();
        } catch (_e) {
          // Ignore
        }
        return false;
      });
    }

    workerPool.hfId = hfId;
    workerPool.deviceUsed = 'wasm';
    workerPool.targetWorkers = workerPool.workers.length;
    if (IS_IOS) {
      hardwareBadge.textContent = '📱 Running iPhone Safe Mode (Single-Core WASM q8)';
    } else {
      hardwareBadge.textContent = `🚀 Running on CPU (${workerPool.workers.length} Parallel Cores • SIMD)`;
    }
    return { status: 'ready', pool: workerPool, webgpuFallbackReason: firstRes.webgpuFallbackReason };
  }

  async function loadTransformersModule() {
    if (transformersModulePromise) return transformersModulePromise;

    transformersModulePromise = (async () => {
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

        const wasmCfg = mod.env.backends?.onnx?.wasm;
        if (wasmCfg) {
          wasmCfg.simd = true;
          wasmCfg.numThreads = 1;
        }
      }
      return mod;
    })().catch((err) => {
      transformersModulePromise = null;
      throw err;
    });

    return transformersModulePromise;
  }

  /**
   * Main-Thread WebGPU fallback when Worker WebGPU is blocked or unsupported,
   * complete with 64x64 RGB warmup verification before committing.
   */
  async function getMainThreadWebGPUPipeline(hfId, onDownloadProgress) {
    const cacheKey = `webgpu:${hfId}`;
    const mod = await loadTransformersModule();
    const { pipeline, RawImage } = mod;

    if (pipelineCache.has(cacheKey)) {
      const cached = pipelineCache.get(cacheKey);
      return { pipe: cached.pipe, RawImage, deviceUsed: 'webgpu' };
    }

    if (!navigator.gpu || typeof navigator.gpu.requestAdapter !== 'function') {
      throw new Error('WebGPU API unavailable on main thread.');
    }

    let adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) adapter = await navigator.gpu.requestAdapter();
    if (!adapter) {
      throw new Error('No WebGPU GPU adapter found.');
    }

    const progressCallback = (info) => {
      if (!info) return;
      if (info.status === 'progress' && typeof info.progress === 'number') {
        onDownloadProgress?.(Math.round(info.progress));
      }
    };

    let pipe = null;
    try {
      pipe = await pipeline('image-to-image', hfId, {
        device: 'webgpu',
        dtype: 'fp32',
        progress_callback: progressCallback,
      });
    } catch (_fp32Err) {
      pipe = await pipeline('image-to-image', hfId, {
        device: 'webgpu',
        progress_callback: progressCallback,
      });
    }

    // Verify 64x64 3-channel RGB inference executes on WebGPU without shader errors
    const dummyRgb = new Uint8ClampedArray(64 * 64 * 3);
    const warmupImg = new RawImage(dummyRgb, 64, 64, 3);
    await pipe(warmupImg);

    pipelineCache.set(cacheKey, { pipe, deviceUsed: 'webgpu' });
    return { pipe, RawImage, deviceUsed: 'webgpu' };
  }

  async function getNeuralPipeline(hfId, onDownloadProgress) {
    const mod = await loadTransformersModule();
    const { pipeline, RawImage } = mod;
    const cacheKey = `fallback:${hfId}`;

    if (pipelineCache.has(cacheKey)) {
      const cached = pipelineCache.get(cacheKey);
      return { pipe: cached.pipe, RawImage, deviceUsed: cached.deviceUsed };
    }

    const progressCallback = (info) => {
      if (!info) return;
      if (info.status === 'progress' && typeof info.progress === 'number') {
        onDownloadProgress(Math.round(info.progress));
      }
    };

    let pipe = null;
    let deviceUsed = 'wasm';

    if (state.hasWebGPU && !IS_IOS && computeDeviceSelect?.value !== 'cpu') {
      try {
        return await getMainThreadWebGPUPipeline(hfId, onDownloadProgress);
      } catch (_webgpuErr) {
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

    pipelineCache.set(cacheKey, { pipe, deviceUsed });
    return { pipe, RawImage, deviceUsed };
  }

  // ----------------- 5. Visibility & Dimension Helpers -----------------

  function setVisible(el, visible) {
    if (!el) return;
    el.hidden = !visible;
    el.classList.toggle('is-hidden', !visible);
  }

  function yieldToBrowser() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function showProgress(percent, label) {
    const pct = Math.max(0, Math.min(100, Math.round(percent)));
    setVisible(progressOverlay, true);
    progressPercent.textContent = `${pct}%`;
    progressFill.style.width = `${pct}%`;
    progressText.textContent = label;
  }

  function hideProgress() {
    setVisible(progressOverlay, false);
  }

  function setDownloadReadyState(isReady) {
    downloadBtn.disabled = !isReady;
    downloadBtn.classList.toggle('upscayl-btn-download--ready', isReady);
    if (!state.batchMode) {
      setVisible(topDownloadBtn, isReady);
    } else {
      setVisible(topDownloadBtn, false);
    }
  }

  function getTargetDimensions(origW, origH) {
    const baseScale = Number(scaleRange.value) || 4;
    const multiplier = doubleUpscaleToggle.checked ? baseScale * 2 : baseScale;
    const maxDimLimit = getMaxOutputDim();

    let targetW = Math.round(origW * multiplier);
    let targetH = Math.round(origH * multiplier);
    let wasCapped = false;

    const maxSide = Math.max(targetW, targetH);
    if (maxSide > maxDimLimit) {
      const ratio = maxDimLimit / maxSide;
      targetW = Math.round(targetW * ratio);
      targetH = Math.round(targetH * ratio);
      wasCapped = true;
    }

    return {
      width: Math.max(1, targetW),
      height: Math.max(1, targetH),
      multiplier,
      wasCapped,
    };
  }

  function getExtensionFromMime(mimeType) {
    if (mimeType === 'image/jpeg') return 'jpg';
    if (mimeType === 'image/webp') return 'webp';
    return 'png';
  }

  function buildOutputFilename(originalName, mimeType, multiplier) {
    const dotIdx = originalName.lastIndexOf('.');
    const baseName = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
    return `${baseName}-upscayl-${multiplier}x.${getExtensionFromMime(mimeType)}`;
  }

  function loadHtmlImage(srcUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Could not decode image'));
      img.src = srcUrl;
    });
  }

  function revokeSingleUrls() {
    if (state.single.originalUrl) {
      URL.revokeObjectURL(state.single.originalUrl);
      state.single.originalUrl = null;
    }
    if (state.single.resultUrl) {
      URL.revokeObjectURL(state.single.resultUrl);
      state.single.resultUrl = null;
    }
  }

  function updateSidebarDimensionsUI() {
    const baseScale = Number(scaleRange.value) || 4;
    const totalMul = doubleUpscaleToggle.checked ? baseScale * 2 : baseScale;
    scaleBadge.textContent = doubleUpscaleToggle.checked ? `(${baseScale}X × 2)` : `(${baseScale}X)`;
    formatSummaryNote.textContent = `Output format: ${getExtensionFromMime(formatSelect.value).toUpperCase()} (change in Settings)`;

    if (!state.batchMode && state.single.file) {
      const target = getTargetDimensions(state.single.origW, state.single.origH);
      setVisible(selectedFileMeta, true);
      selectedFileMeta.textContent = `${state.single.file.name} (${state.single.origW}×${state.single.origH})`;
      setVisible(targetDimsPreview, true);
      const capLabel = IS_IOS ? ' (2K iOS cap)' : IS_MOBILE ? ' (3K mobile cap)' : ' (4K cap)';
      targetDimsPreview.textContent = `${state.single.origW}×${state.single.origH} → ${target.width}×${target.height}${target.wasCapped ? capLabel : ''}`;
      viewportDimsBadge.textContent = state.single.resultBlob
        ? `${state.single.origW}×${state.single.origH} → ${state.single.outW}×${state.single.outH} (${formatBytes(state.single.resultBlob.size)})`
        : `${state.single.origW}×${state.single.origH} → ${target.width}×${target.height}`;
    } else if (state.batchMode && state.batchItems.length > 0) {
      setVisible(selectedFileMeta, true);
      selectedFileMeta.textContent = `${state.batchItems.length} image(s) queued (${totalMul}×)`;
      setVisible(targetDimsPreview, false);
    } else {
      setVisible(selectedFileMeta, false);
      setVisible(targetDimsPreview, false);
    }
  }

  // ----------------- 6. Overlapped Tiled AI Inference & Crisp Sharpening -----------------

  function rawImageToCanvas(rawImg) {
    if (typeof rawImg.toCanvas === 'function') {
      return rawImg.toCanvas();
    }

    const w = rawImg.width;
    const h = rawImg.height;
    const ch = rawImg.channels || 3;
    const src = rawImg.data;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    const imgData = ctx.createImageData(w, h);
    const dst = imgData.data;

    for (let i = 0, s = 0, d = 0; i < w * h; i += 1, s += ch, d += 4) {
      dst[d] = src[s];
      dst[d + 1] = ch > 1 ? src[s + 1] : src[s];
      dst[d + 2] = ch > 2 ? src[s + 2] : src[s];
      dst[d + 3] = ch === 4 ? src[s + 3] : 255;
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas;
  }

  async function runTiledNeuralUpscale(
    sourceCanvas,
    pipe,
    RawImage,
    nativeScale,
    deviceUsed,
    onTileProgress
  ) {
    const maxNeuralInput = IS_IOS
      ? 384
      : IS_MOBILE
        ? 512
        : deviceUsed === 'webgpu'
          ? 1024
          : 640;
    let neuralInputCanvas = sourceCanvas;
    const maxOrig = Math.max(sourceCanvas.width, sourceCanvas.height);

    if (maxOrig > maxNeuralInput) {
      const ratio = maxNeuralInput / maxOrig;
      neuralInputCanvas = document.createElement('canvas');
      neuralInputCanvas.width = Math.max(16, Math.round(sourceCanvas.width * ratio));
      neuralInputCanvas.height = Math.max(16, Math.round(sourceCanvas.height * ratio));
      const nCtx = neuralInputCanvas.getContext('2d');
      nCtx.imageSmoothingEnabled = true;
      nCtx.imageSmoothingQuality = 'high';
      nCtx.drawImage(sourceCanvas, 0, 0, neuralInputCanvas.width, neuralInputCanvas.height);
    }

    const inW = neuralInputCanvas.width;
    const inH = neuralInputCanvas.height;
    const tileSize = IS_IOS ? 64 : IS_MOBILE ? 96 : deviceUsed === 'webgpu' ? 192 : 144;
    const overlap = IS_IOS ? 6 : deviceUsed === 'webgpu' ? 12 : 8;

    const cols = Math.ceil(inW / tileSize);
    const rows = Math.ceil(inH / tileSize);
    const totalTiles = cols * rows;

    const outCanvas = document.createElement('canvas');
    outCanvas.width = inW * nativeScale;
    outCanvas.height = inH * nativeScale;
    const outCtx = outCanvas.getContext('2d');

    let doneTiles = 0;

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        if (state.cancelRequested) {
          if (neuralInputCanvas !== sourceCanvas) {
            neuralInputCanvas.width = 0;
            neuralInputCanvas.height = 0;
          }
          outCanvas.width = 0;
          outCanvas.height = 0;
          throw new Error('USER_CANCELLED');
        }

        const coreX = c * tileSize;
        const coreY = r * tileSize;
        const coreW = Math.min(tileSize, inW - coreX);
        const coreH = Math.min(tileSize, inH - coreY);

        const padX = Math.max(0, coreX - overlap);
        const padY = Math.max(0, coreY - overlap);
        const padRight = Math.min(inW, coreX + coreW + overlap);
        const padBottom = Math.min(inH, coreY + coreH + overlap);
        const padW = padRight - padX;
        const padH = padBottom - padY;

        const tileCanvas = document.createElement('canvas');
        tileCanvas.width = padW;
        tileCanvas.height = padH;
        tileCanvas
          .getContext('2d')
          .drawImage(neuralInputCanvas, padX, padY, padW, padH, 0, 0, padW, padH);

        let tileRaw =
          typeof RawImage.fromCanvas === 'function'
            ? RawImage.fromCanvas(tileCanvas)
            : await RawImage.fromURL(tileCanvas.toDataURL('image/png'));

        if (typeof tileRaw.rgb === 'function') {
          tileRaw = tileRaw.rgb();
        }

        tileCanvas.width = 0;
        tileCanvas.height = 0;

        const outRaw = await pipe(tileRaw);
        const outTileCanvas = rawImageToCanvas(outRaw);

        const cropX = (coreX - padX) * nativeScale;
        const cropY = (coreY - padY) * nativeScale;
        const cropW = coreW * nativeScale;
        const cropH = coreH * nativeScale;

        outCtx.drawImage(
          outTileCanvas,
          cropX,
          cropY,
          cropW,
          cropH,
          coreX * nativeScale,
          coreY * nativeScale,
          cropW,
          cropH
        );

        outTileCanvas.width = 0;
        outTileCanvas.height = 0;

        doneTiles += 1;
        onTileProgress(doneTiles, totalTiles);
        await yieldToBrowser();
      }
    }

    if (neuralInputCanvas !== sourceCanvas) {
      neuralInputCanvas.width = 0;
      neuralInputCanvas.height = 0;
    }

    return outCanvas;
  }

  /**
   * Process image tiles in parallel across all workers in the pool using a dynamic work-stealing queue.
   */
  async function runParallelWorkerTiledUpscale(
    sourceCanvas,
    pool,
    nativeScale,
    onTileProgress
  ) {
    const isMultiWorkerWasm = pool.deviceUsed === 'wasm' && pool.workers.length >= 4;
    const maxNeuralInput = IS_IOS
      ? 384
      : IS_MOBILE
        ? 512
        : pool.deviceUsed === 'webgpu'
          ? 1024
          : isMultiWorkerWasm
            ? 704
            : 640;

    let neuralInputCanvas = sourceCanvas;
    const maxOrig = Math.max(sourceCanvas.width, sourceCanvas.height);

    if (maxOrig > maxNeuralInput) {
      const ratio = maxNeuralInput / maxOrig;
      neuralInputCanvas = document.createElement('canvas');
      neuralInputCanvas.width = Math.max(16, Math.round(sourceCanvas.width * ratio));
      neuralInputCanvas.height = Math.max(16, Math.round(sourceCanvas.height * ratio));
      const nCtx = neuralInputCanvas.getContext('2d');
      nCtx.imageSmoothingEnabled = true;
      nCtx.imageSmoothingQuality = 'high';
      nCtx.drawImage(sourceCanvas, 0, 0, neuralInputCanvas.width, neuralInputCanvas.height);
    }

    const inW = neuralInputCanvas.width;
    const inH = neuralInputCanvas.height;
    const tileSize = IS_IOS ? 64 : IS_MOBILE ? 96 : pool.deviceUsed === 'webgpu' ? 192 : 144;
    const overlap = IS_IOS ? 6 : pool.deviceUsed === 'webgpu' ? 12 : 8;

    const cols = Math.ceil(inW / tileSize);
    const rows = Math.ceil(inH / tileSize);
    const tiles = [];

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const coreX = c * tileSize;
        const coreY = r * tileSize;
        const coreW = Math.min(tileSize, inW - coreX);
        const coreH = Math.min(tileSize, inH - coreY);

        const padX = Math.max(0, coreX - overlap);
        const padY = Math.max(0, coreY - overlap);
        const padRight = Math.min(inW, coreX + coreW + overlap);
        const padBottom = Math.min(inH, coreY + coreH + overlap);

        tiles.push({
          tileIndex: tiles.length,
          coreX,
          coreY,
          coreW,
          coreH,
          padX,
          padY,
          padW: padRight - padX,
          padH: padBottom - padY,
        });
      }
    }

    const totalTiles = tiles.length;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = inW * nativeScale;
    outCanvas.height = inH * nativeScale;
    const outCtx = outCanvas.getContext('2d');

    const inputCtx = neuralInputCanvas.getContext('2d');
    const jobId = workerPool.jobSeq++;
    let nextIdx = 0;
    let doneTiles = 0;

    const concurrency = Math.min(pool.workers.length, totalTiles);
    const runners = [];

    for (let slot = 0; slot < concurrency; slot += 1) {
      const handle = pool.workers[slot];
      runners.push(
        (async () => {
          const putCanvas = document.createElement('canvas');
          const putCtx = putCanvas.getContext('2d');

          while (nextIdx < totalTiles) {
            if (state.cancelRequested) {
              throw new Error('USER_CANCELLED');
            }
            const tile = tiles[nextIdx];
            nextIdx += 1;

            const srcImgData = inputCtx.getImageData(tile.padX, tile.padY, tile.padW, tile.padH);
            const tileResult = await runTileOnWorker(
              handle,
              jobId,
              tile.tileIndex,
              tile.padW,
              tile.padH,
              srcImgData.data.buffer
            );

            if (state.cancelRequested) {
              throw new Error('USER_CANCELLED');
            }

            if (putCanvas.width !== tileResult.width || putCanvas.height !== tileResult.height) {
              putCanvas.width = tileResult.width;
              putCanvas.height = tileResult.height;
            }
            const outImgData = new ImageData(
              new Uint8ClampedArray(tileResult.buffer),
              tileResult.width,
              tileResult.height
            );
            putCtx.putImageData(outImgData, 0, 0);

            const cropX = (tile.coreX - tile.padX) * nativeScale;
            const cropY = (tile.coreY - tile.padY) * nativeScale;
            const cropW = tile.coreW * nativeScale;
            const cropH = tile.coreH * nativeScale;

            outCtx.drawImage(
              putCanvas,
              cropX,
              cropY,
              cropW,
              cropH,
              tile.coreX * nativeScale,
              tile.coreY * nativeScale,
              cropW,
              cropH
            );

            doneTiles += 1;
            onTileProgress(doneTiles, totalTiles, pool.workers.length);
          }

          putCanvas.width = 0;
          putCanvas.height = 0;
        })()
      );
    }

    try {
      await Promise.all(runners);
    } catch (err) {
      outCanvas.width = 0;
      outCanvas.height = 0;
      throw err;
    } finally {
      if (neuralInputCanvas !== sourceCanvas) {
        neuralInputCanvas.width = 0;
        neuralInputCanvas.height = 0;
      }
    }

    return outCanvas;
  }

  async function resizeCanvasProgressive(sourceCanvas, targetW, targetH) {
    if (sourceCanvas.width === targetW && sourceCanvas.height === targetH) {
      return sourceCanvas;
    }

    let currentCanvas = sourceCanvas;
    let curW = sourceCanvas.width;
    let curH = sourceCanvas.height;

    while (curW < targetW || curH < targetH) {
      const nextW = curW < targetW ? Math.min(targetW, Math.round(curW * 1.45)) : targetW;
      const nextH = curH < targetH ? Math.min(targetH, Math.round(curH * 1.45)) : targetH;

      const stepCanvas = document.createElement('canvas');
      stepCanvas.width = nextW;
      stepCanvas.height = nextH;
      const ctx = stepCanvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(currentCanvas, 0, 0, nextW, nextH);

      if (currentCanvas !== sourceCanvas) {
        currentCanvas.width = 0;
        currentCanvas.height = 0;
      }
      currentCanvas = stepCanvas;
      curW = nextW;
      curH = nextH;
      await yieldToBrowser();
    }

    if (curW > targetW || curH > targetH) {
      const finalCanvas = document.createElement('canvas');
      finalCanvas.width = targetW;
      finalCanvas.height = targetH;
      const ctx = finalCanvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(currentCanvas, 0, 0, targetW, targetH);
      if (currentCanvas !== sourceCanvas) {
        currentCanvas.width = 0;
        currentCanvas.height = 0;
      }
      return finalCanvas;
    }

    return currentCanvas;
  }

  function slidingBoxBlur(input, width, height, radius) {
    const r = Math.max(1, Math.round(radius));
    const inv = 1 / (r * 2 + 1);
    const temp = new Float32Array(width * height);
    const out = new Float32Array(width * height);

    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sum = input[row] * (r + 1);
      for (let i = 1; i <= r; i += 1) sum += input[row + Math.min(width - 1, i)];
      temp[row] = sum * inv;
      for (let x = 1; x < width; x += 1) {
        sum += input[row + Math.min(width - 1, x + r)] - input[row + Math.max(0, x - r - 1)];
        temp[row + x] = sum * inv;
      }
    }

    for (let x = 0; x < width; x += 1) {
      let sum = temp[x] * (r + 1);
      for (let i = 1; i <= r; i += 1) sum += temp[Math.min(height - 1, i) * width + x];
      out[x] = sum * inv;
      for (let y = 1; y < height; y += 1) {
        sum +=
          temp[Math.min(height - 1, y + r) * width + x] -
          temp[Math.max(0, y - r - 1) * width + x];
        out[y * width + x] = sum * inv;
      }
    }

    return out;
  }

  function applyPolishSharpen(canvas, sharpenWeight, clarityWeight, scaleFactor) {
    const userFactor = (Number(polishRange.value) || 0) / 35;
    const effectiveSharp = sharpenWeight * Math.max(0.25, userFactor);
    const effectiveClarity = clarityWeight * Math.max(0.25, userFactor);
    if (effectiveSharp <= 0 && effectiveClarity <= 0) return;

    const ctx = canvas.getContext('2d');
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const { width, height, data } = imageData;
    const totalPixels = width * height;

    const rFine = Math.max(1, Math.min(4, Math.round(scaleFactor * 0.75)));
    const rMed = Math.max(4, Math.min(10, Math.round(scaleFactor * 2.4)));
    const amountFine = effectiveSharp * 1.45;

    const luma = new Float32Array(totalPixels);
    for (let i = 0, p = 0; i < totalPixels; i += 1, p += 4) {
      luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    let blurFine = slidingBoxBlur(luma, width, height, rFine);
    blurFine = slidingBoxBlur(blurFine, width, height, rFine);

    let blurMed = slidingBoxBlur(luma, width, height, rMed);
    blurMed = slidingBoxBlur(blurMed, width, height, rMed);

    for (let i = 0, p = 0; i < totalPixels; i += 1, p += 4) {
      if (data[p + 3] === 0) continue;
      const diffFine = luma[i] - blurFine[i];
      const diffMed = luma[i] - blurMed[i];
      let delta = 0;

      if (Math.abs(diffFine) > 3) delta += diffFine * amountFine;
      if (Math.abs(diffMed) > 5) delta += diffMed * effectiveClarity;

      if (delta > 56) delta = 56;
      else if (delta < -56) delta = -56;

      if (delta !== 0) {
        const r = data[p] + delta;
        const g = data[p + 1] + delta;
        const b = data[p + 2] + delta;
        data[p] = r < 0 ? 0 : r > 255 ? 255 : r;
        data[p + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
        data[p + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      }
    }

    ctx.putImageData(imageData, 0, 0);
  }

  function encodeCanvasToBlob(canvas, targetMime) {
    let exportCanvas = canvas;
    if (targetMime === 'image/jpeg') {
      exportCanvas = document.createElement('canvas');
      exportCanvas.width = canvas.width;
      exportCanvas.height = canvas.height;
      const ctx = exportCanvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, exportCanvas.width, exportCanvas.height);
      ctx.drawImage(canvas, 0, 0);
    }

    const quality =
      targetMime === 'image/jpeg' ? 0.95 : targetMime === 'image/webp' ? 0.94 : undefined;

    return new Promise((resolve, reject) => {
      exportCanvas.toBlob(
        (blob) => {
          if (exportCanvas !== canvas) {
            exportCanvas.width = 0;
            exportCanvas.height = 0;
          }
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode final output image'));
        },
        targetMime,
        quality
      );
    });
  }

  /**
   * Single-pass WebGL2 GPU shader upscaler combining Catmull-Rom bicubic sampling
   * with contrast-adaptive sharpening, cleaning up GL resources afterward.
   */
  function upscaleWithWebGL2Shader(sourceCanvas, targetW, targetH, sharpAmount) {
    const glCanvas = document.createElement('canvas');
    glCanvas.width = targetW;
    glCanvas.height = targetH;

    const gl = glCanvas.getContext('webgl2', {
      preserveDrawingBuffer: true,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) {
      glCanvas.width = 0;
      glCanvas.height = 0;
      return null;
    }

    const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE) || 0;
    if (maxTex < Math.max(targetW, targetH, sourceCanvas.width, sourceCanvas.height)) {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      glCanvas.width = 0;
      glCanvas.height = 0;
      return null;
    }

    const vsSource = `#version 300 es
      in vec2 aPos;
      out vec2 vUv;
      void main() {
        vUv = aPos * 0.5 + 0.5;
        gl_Position = vec4(aPos, 0.0, 1.0);
      }
    `;

    const fsSource = `#version 300 es
      precision highp float;
      uniform sampler2D uTex;
      uniform vec2 uSrcSize;
      uniform float uSharp;
      in vec2 vUv;
      out vec4 fragColor;

      vec4 sampleBicubic(vec2 uv) {
        vec2 texel = uv * uSrcSize - 0.5;
        vec2 f = fract(texel);
        vec2 base = floor(texel) + 0.5;
        vec4 col = vec4(0.0);
        float wSum = 0.0;
        for (int j = -1; j <= 2; j++) {
          float dy = float(j) - f.y;
          float wy = (abs(dy) < 1.0)
            ? (1.5 * pow(abs(dy), 3.0) - 2.5 * pow(abs(dy), 2.0) + 1.0)
            : (abs(dy) < 2.0)
              ? (-0.5 * pow(abs(dy), 3.0) + 2.5 * pow(abs(dy), 2.0) - 4.0 * abs(dy) + 2.0)
              : 0.0;
          for (int i = -1; i <= 2; i++) {
            float dx = float(i) - f.x;
            float wx = (abs(dx) < 1.0)
              ? (1.5 * pow(abs(dx), 3.0) - 2.5 * pow(abs(dx), 2.0) + 1.0)
              : (abs(dx) < 2.0)
                ? (-0.5 * pow(abs(dx), 3.0) + 2.5 * pow(abs(dx), 2.0) - 4.0 * abs(dx) + 2.0)
                : 0.0;
            float w = wx * wy;
            vec2 coord = clamp((base + vec2(float(i), float(j))) / uSrcSize, vec2(0.0), vec2(1.0));
            col += texture(uTex, coord) * w;
            wSum += w;
          }
        }
        return col / max(wSum, 0.0001);
      }

      void main() {
        vec4 center = sampleBicubic(vUv);
        vec2 px = 1.0 / uSrcSize;
        vec4 n = sampleBicubic(vUv + vec2(0.0, -px.y));
        vec4 s = sampleBicubic(vUv + vec2(0.0, px.y));
        vec4 e = sampleBicubic(vUv + vec2(px.x, 0.0));
        vec4 w = sampleBicubic(vUv + vec2(-px.x, 0.0));
        vec3 highPass = center.rgb * 4.0 - (n.rgb + s.rgb + e.rgb + w.rgb);
        vec3 sharpened = clamp(center.rgb + highPass * (uSharp * 0.28), 0.0, 1.0);
        fragColor = vec4(sharpened, center.a);
      }
    `;

    let vs = null;
    let fs = null;
    let prog = null;
    let tex = null;
    let buf = null;

    try {
      vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(vs, vsSource);
      gl.compileShader(vs);
      if (!gl.getShaderParameter(vs, gl.COMPILE_STATUS)) throw new Error('VS compile failed');

      fs = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(fs, fsSource);
      gl.compileShader(fs);
      if (!gl.getShaderParameter(fs, gl.COMPILE_STATUS)) throw new Error('FS compile failed');

      prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('Program link failed');

      gl.useProgram(prog);

      buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW
      );
      const aPosLoc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(aPosLoc);
      gl.vertexAttribPointer(aPosLoc, 2, gl.FLOAT, false, 0, 0);

      tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);

      gl.uniform2f(gl.getUniformLocation(prog, 'uSrcSize'), sourceCanvas.width, sourceCanvas.height);
      gl.uniform1f(gl.getUniformLocation(prog, 'uSharp'), sharpAmount);

      gl.viewport(0, 0, targetW, targetH);
      gl.drawArrays(gl.TRIANGLES, 0, 6);

      const out2d = document.createElement('canvas');
      out2d.width = targetW;
      out2d.height = targetH;
      out2d.getContext('2d').drawImage(glCanvas, 0, 0, targetW, targetH);
      return out2d;
    } catch (_glErr) {
      return null;
    } finally {
      if (tex) gl.deleteTexture(tex);
      if (buf) gl.deleteBuffer(buf);
      if (prog) gl.deleteProgram(prog);
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      glCanvas.width = 0;
      glCanvas.height = 0;
    }
  }

  async function upscaleImageCore(objectUrl, origW, origH, labelPrefix = '') {
    const modelCfg = MODELS[modelSelect.value] || MODELS['realworld-4x'];
    const target = getTargetDimensions(origW, origH);
    const targetMime = formatSelect.value;

    const img = await loadHtmlImage(objectUrl);
    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = origW;
    sourceCanvas.height = origH;
    sourceCanvas.getContext('2d').drawImage(img, 0, 0, origW, origH);

    let workCanvas = null;
    let usedNeural = false;

    const computeMode = computeDeviceSelect ? computeDeviceSelect.value : 'auto';
    const wantWebGPU =
      !IS_IOS &&
      (computeMode === 'webgpu' || (computeMode === 'auto' && state.hasWebGPU));

    if (modelCfg.hfId) {
      try {
        showProgress(5, `${labelPrefix}Preparing AI model (${modelCfg.label})...`);
        await yieldToBrowser();

        let neuralCanvas = null;
        let gpuFailReason = null;

        try {
          const dlHandler = (dlPct) => {
            showProgress(
              5 + Math.round(dlPct * 0.2),
              `${labelPrefix}Downloading AI model (cached locally): ${dlPct}%`
            );
          };
          const statusHandler = (statusMsg) => {
            showProgress(25, `${labelPrefix}${statusMsg}`);
          };

          let poolResult = await ensureWorkerPool(
            modelCfg.hfId,
            wantWebGPU,
            dlHandler,
            statusHandler
          );

          // If WebGPU inside Worker failed, attempt WebGPU on the main thread before falling back to CPU
          if (wantWebGPU && poolResult.status === 'webgpu-failed') {
            gpuFailReason = poolResult.webgpuFallbackReason;
            showProgress(22, `${labelPrefix}Trying GPU (WebGPU) directly on main thread...`);
            try {
              const gpuMain = await getMainThreadWebGPUPipeline(modelCfg.hfId, dlHandler);
              hardwareBadge.textContent = '⚡ Running on Local GPU (WebGPU — Main Thread)';
              showProgress(26, `${labelPrefix}Starting AI upscaling (WebGPU GPU)...`);
              neuralCanvas = await runTiledNeuralUpscale(
                sourceCanvas,
                gpuMain.pipe,
                gpuMain.RawImage,
                modelCfg.nativeScale,
                'webgpu',
                (done, total) => {
                  const pct = 26 + Math.round((done / total) * 58);
                  showProgress(pct, `${labelPrefix}Processing tile ${done} of ${total} (WebGPU GPU)...`);
                }
              );
            } catch (mainGpuErr) {
              gpuFailReason = mainGpuErr?.message || gpuFailReason || 'WebGPU unsupported for Swin2SR';
              console.warn('Main-Thread WebGPU fallback failed:', gpuFailReason);

              const shortReason = String(gpuFailReason).slice(0, 60);
              const fallbackCores = getTargetWorkerCount();
              hardwareBadge.title = String(gpuFailReason);
              hardwareBadge.textContent = `🚀 CPU Fallback (${fallbackCores} cores) — GPU failed: ${shortReason}`;

              if (computeMode === 'webgpu') {
                showToast('WebGPU is unavailable for Swin2SR on this GPU/driver; falling back to Multi-Core CPU.', 'info');
              }

              // Spin up multi-worker WASM pool cleanly
              poolResult = await ensureWorkerPool(modelCfg.hfId, false, dlHandler, statusHandler);
            }
          }

          if (!neuralCanvas && poolResult.pool) {
            const pool = poolResult.pool;
            const deviceLabel =
              pool.deviceUsed === 'webgpu'
                ? 'WebGPU GPU'
                : IS_IOS
                  ? 'iPhone Safe Mode'
                  : `${pool.workers.length} Parallel Cores`;
            showProgress(26, `${labelPrefix}Starting AI upscaling (${deviceLabel})...`);

            neuralCanvas = await runParallelWorkerTiledUpscale(
              sourceCanvas,
              pool,
              modelCfg.nativeScale,
              (done, total, workerCount) => {
                const pct = 26 + Math.round((done / total) * 58);
                const runtimeBadge =
                  pool.deviceUsed === 'webgpu'
                    ? 'WebGPU GPU'
                    : IS_IOS
                      ? 'iPhone Safe Mode'
                      : `${workerCount} Parallel Cores`;
                showProgress(
                  pct,
                  `${labelPrefix}Processing tile ${done} of ${total} (${runtimeBadge})...`
                );
              }
            );
          }
        } catch (workerErr) {
          if (workerErr && workerErr.message === 'USER_CANCELLED') throw workerErr;

          console.warn('Worker pool unavailable, using fallback pipeline:', workerErr);
          const { pipe, RawImage, deviceUsed } = await getNeuralPipeline(modelCfg.hfId, (dlPct) => {
            showProgress(
              5 + Math.round(dlPct * 0.2),
              `${labelPrefix}Downloading AI model (cached locally): ${dlPct}%`
            );
          });

          const deviceLabel = deviceUsed === 'webgpu' ? 'WebGPU GPU' : 'WASM • Single Core';
          showProgress(26, `${labelPrefix}Starting AI upscaling (${deviceLabel})...`);
          neuralCanvas = await runTiledNeuralUpscale(
            sourceCanvas,
            pipe,
            RawImage,
            modelCfg.nativeScale,
            deviceUsed,
            (done, total) => {
              const pct = 26 + Math.round((done / total) * 58);
              showProgress(pct, `${labelPrefix}Processing tile ${done} of ${total}...`);
            }
          );
        }

        // Release ONNX WASM heap on iPhone/iPad right away before final canvas resize/encode
        if (IS_IOS) {
          terminateWorkerPool();
          pipelineCache.clear();
          await yieldToBrowser();
        }

        showProgress(86, `${labelPrefix}Scaling to final size (${target.width}×${target.height})...`);
        workCanvas = await resizeCanvasProgressive(neuralCanvas, target.width, target.height);
        if (workCanvas !== neuralCanvas) {
          neuralCanvas.width = 0;
          neuralCanvas.height = 0;
        }
        usedNeural = true;
      } catch (err) {
        if (err && err.message === 'USER_CANCELLED') throw err;
        showToast('Could not run AI model right now; switched to Fast Local Processor.', 'info');
      }
    }

    if (!workCanvas) {
      const userFactor = (Number(polishRange.value) || 0) / 35;
      const effectiveSharp = modelCfg.postSharpen * Math.max(0.25, userFactor);
      showProgress(55, `${labelPrefix}Running Fast Local GPU/Canvas enhancement...`);
      await yieldToBrowser();

      if (computeMode !== 'cpu') {
        workCanvas = upscaleWithWebGL2Shader(
          sourceCanvas,
          target.width,
          target.height,
          effectiveSharp
        );
      }

      if (!workCanvas) {
        workCanvas = await resizeCanvasProgressive(sourceCanvas, target.width, target.height);
        const scaleFactor = Math.max(1, target.width / origW);
        applyPolishSharpen(workCanvas, modelCfg.postSharpen, modelCfg.clarity, scaleFactor);
      }
    } else {
      const postScale = Math.max(1, target.width / (origW * modelCfg.nativeScale));
      applyPolishSharpen(workCanvas, modelCfg.postSharpen, modelCfg.clarity, postScale);
    }

    sourceCanvas.width = 0;
    sourceCanvas.height = 0;

    showProgress(95, `${labelPrefix}Encoding final image...`);
    await yieldToBrowser();

    const blob = await encodeCanvasToBlob(workCanvas, targetMime);
    workCanvas.width = 0;
    workCanvas.height = 0;

    return {
      blob,
      width: target.width,
      height: target.height,
      multiplier: target.multiplier,
      mime: targetMime,
      usedNeural,
      modelLabel: usedNeural ? modelCfg.label : 'Fast Local HD',
    };
  }

  // ----------------- 7. Single & Batch Upscaling Actions -----------------

  async function runUpscaleAction() {
    if (state.isProcessing) return;

    switchSidebarTab('upscale');

    state.isProcessing = true;
    state.cancelRequested = false;
    upscaleBtn.disabled = true;
    setVisible(cancelBtn, true);
    setDownloadReadyState(false);

    try {
      if (!state.batchMode) {
        if (!state.single.file) return;

        const res = await upscaleImageCore(
          state.single.originalUrl,
          state.single.origW,
          state.single.origH
        );

        if (state.single.resultUrl) URL.revokeObjectURL(state.single.resultUrl);
        state.single.resultBlob = res.blob;
        state.single.resultUrl = URL.createObjectURL(res.blob);
        state.single.outW = res.width;
        state.single.outH = res.height;
        state.single.outMime = res.mime;

        compareStage.style.setProperty('--aspect-ratio', `${res.width} / ${res.height}`);
        setSplitPosition(50);
        setZoomLevel(1);

        beforeImage.src = state.single.originalUrl;
        afterImage.src = state.single.resultUrl;
        afterBadgeLabel.textContent = `After (${res.multiplier}X • ${res.modelLabel})`;

        setVisible(originalPreviewBox, false);
        setVisible(compareSection, true);
        setDownloadReadyState(true);
        updateSidebarDimensionsUI();

        if (autoDownloadToggle.checked) {
          await handleDownloadAction();
        }

        showToast('Upscale complete! Drag the slider to compare or click Save.', 'success');
      } else {
        const pending = state.batchItems.filter((item) => item.status !== 'done');
        const listToRun = pending.length > 0 ? pending : state.batchItems;
        if (listToRun.length === 0) return;

        for (let i = 0; i < listToRun.length; i += 1) {
          if (state.cancelRequested) throw new Error('USER_CANCELLED');
          const item = listToRun[i];
          item.status = 'processing';
          renderBatchGrid();

          const res = await upscaleImageCore(
            item.originalUrl,
            item.origW,
            item.origH,
            `[${i + 1}/${listToRun.length}] `
          );

          if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
          item.resultBlob = res.blob;
          item.resultUrl = URL.createObjectURL(res.blob);
          item.outW = res.width;
          item.outH = res.height;
          item.outMime = res.mime;
          item.multiplier = res.multiplier;
          item.status = 'done';
          renderBatchGrid();
        }

        setDownloadReadyState(true);
        if (autoDownloadToggle.checked) {
          await handleDownloadAction();
        }
        showToast('All batch images upscaled! Click "Download All as ZIP".', 'success');
      }
    } catch (err) {
      if (err && err.message === 'USER_CANCELLED') {
        showToast('Upscaling stopped.', 'info');
      } else {
        showToast('An error occurred while processing; try another image or Fast Local Processor.', 'warning');
      }
    } finally {
      hideProgress();
      state.isProcessing = false;
      state.cancelRequested = false;
      setVisible(cancelBtn, false);
      upscaleBtn.disabled = state.batchMode
        ? state.batchItems.length === 0
        : !state.single.file;
      if (!state.batchMode) {
        setDownloadReadyState(Boolean(state.single.resultBlob));
      } else {
        setDownloadReadyState(state.batchItems.some((it) => it.status === 'done'));
      }
    }
  }

  // ----------------- 8. File Selection, Clipboard Paste, Tabs, & Batch Grid -----------------

  async function handleFilesReceived(validFiles) {
    if (state.isProcessing) {
      showToast('Please wait for the current upscale to finish.', 'warning');
      return;
    }

    if (!state.batchMode) {
      const file = validFiles[0];
      if (!file) return;
      revokeSingleUrls();
      state.single.file = file;
      state.single.originalUrl = URL.createObjectURL(file);
      state.single.resultBlob = null;

      try {
        const img = await loadHtmlImage(state.single.originalUrl);
        state.single.origW = img.naturalWidth;
        state.single.origH = img.naturalHeight;

        originalPreviewImg.src = state.single.originalUrl;
        setVisible(originalPreviewBox, true);
        setVisible(compareSection, false);
        setVisible(dropZone, false);
        setVisible(batchViewport, false);
        setVisible(singleViewport, true);

        upscaleBtn.disabled = false;
        setDownloadReadyState(false);
        setZoomLevel(1);
        updateSidebarDimensionsUI();
      } catch (_err) {
        resetSingleMode();
        showToast('Could not open this image file.', 'warning');
      }
    } else {
      for (const file of validFiles) {
        const url = URL.createObjectURL(file);
        try {
          const img = await loadHtmlImage(url);
          state.batchItems.push({
            id: state.nextBatchId++,
            file,
            originalUrl: url,
            origW: img.naturalWidth,
            origH: img.naturalHeight,
            resultBlob: null,
            resultUrl: null,
            outW: 0,
            outH: 0,
            outMime: formatSelect.value,
            multiplier: 4,
            status: 'pending',
          });
        } catch (_err) {
          URL.revokeObjectURL(url);
        }
      }

      if (state.batchItems.length > 0) {
        setVisible(dropZone, false);
        setVisible(singleViewport, false);
        setVisible(batchViewport, true);
        upscaleBtn.disabled = false;
        renderBatchGrid();
        updateSidebarDimensionsUI();
      }
    }
  }

  function resetSingleMode() {
    revokeSingleUrls();
    state.single.file = null;
    state.single.origW = 0;
    state.single.origH = 0;
    state.single.resultBlob = null;
    setZoomLevel(1);

    setVisible(singleViewport, false);
    setVisible(compareSection, false);
    setVisible(dropZone, true);
    upscaleBtn.disabled = true;
    setDownloadReadyState(false);
    updateSidebarDimensionsUI();
  }

  function clearBatchMode() {
    for (const item of state.batchItems) {
      if (item.originalUrl) URL.revokeObjectURL(item.originalUrl);
      if (item.resultUrl) URL.revokeObjectURL(item.resultUrl);
    }
    state.batchItems = [];
    setVisible(batchViewport, false);
    setVisible(dropZone, true);
    upscaleBtn.disabled = true;
    setDownloadReadyState(false);
    batchGrid.innerHTML = '';
    batchSummary.innerHTML = '';
    updateSidebarDimensionsUI();
  }

  function renderBatchGrid() {
    const doneCount = state.batchItems.filter((it) => it.status === 'done').length;
    batchSummary.innerHTML = '';

    const countPill = document.createElement('span');
    countPill.className = 'summary-stats__pill';
    countPill.textContent = `Images: ${state.batchItems.length}`;
    batchSummary.appendChild(countPill);

    const donePill = document.createElement('span');
    donePill.className = 'summary-stats__pill';
    donePill.textContent = `Completed: ${doneCount}/${state.batchItems.length}`;
    batchSummary.appendChild(donePill);

    setDownloadReadyState(doneCount > 0 && !state.isProcessing);
    batchGrid.innerHTML = '';

    const fragment = document.createDocumentFragment();
    for (const item of state.batchItems) {
      const card = document.createElement('article');
      card.className = 'upscayl-batch-card';

      const img = document.createElement('img');
      img.className = 'upscayl-batch-card__img';
      img.alt = item.file.name;
      img.src = item.resultUrl || item.originalUrl;

      const body = document.createElement('div');
      body.className = 'upscayl-batch-card__body';

      const name = document.createElement('p');
      name.className = 'upscayl-batch-card__name';
      name.title = item.file.name;
      name.textContent = item.file.name;

      const status = document.createElement('span');
      status.className = `upscayl-batch-card__status ${
        item.status === 'done' ? 'upscayl-batch-card__status--done' : ''
      }`;
      if (item.status === 'done') {
        status.textContent = `Done (${item.outW}×${item.outH})`;
      } else if (item.status === 'processing') {
        status.textContent = 'Processing...';
      } else {
        status.textContent = `Ready (${item.origW}×${item.origH})`;
      }

      body.append(name, status);

      if (item.status === 'done' && item.resultUrl) {
        const dlBtn = document.createElement('button');
        dlBtn.type = 'button';
        dlBtn.className = 'upscayl-btn-slate upscayl-btn-download--ready';
        dlBtn.textContent = '⬇ Download';
        dlBtn.addEventListener('click', () => {
          triggerDownload(
            item.resultUrl,
            buildOutputFilename(item.file.name, item.outMime, item.multiplier)
          );
        });
        body.appendChild(dlBtn);
      }

      card.append(img, body);
      fragment.appendChild(card);
    }
    batchGrid.appendChild(fragment);
  }

  async function handleDownloadAction() {
    if (!state.batchMode) {
      if (!state.single.resultUrl || !state.single.file) return;
      const target = getTargetDimensions(state.single.origW, state.single.origH);
      triggerDownload(
        state.single.resultUrl,
        buildOutputFilename(state.single.file.name, state.single.outMime, target.multiplier)
      );
      return;
    }

    const doneItems = state.batchItems.filter((it) => it.status === 'done' && it.resultBlob);
    if (doneItems.length === 0) return;

    if (typeof window.JSZip === 'undefined') {
      showToast('Could not load JSZip; please download images individually from their cards.', 'warning');
      return;
    }

    const zip = new window.JSZip();
    const usedNames = new Map();

    for (const item of doneItems) {
      let name = buildOutputFilename(item.file.name, item.outMime, item.multiplier);
      if (usedNames.has(name)) {
        const count = usedNames.get(name) + 1;
        usedNames.set(name, count);
        const dotIdx = name.lastIndexOf('.');
        name = dotIdx > 0 ? `${name.slice(0, dotIdx)} (${count})${name.slice(dotIdx)}` : `${name} (${count})`;
      } else {
        usedNames.set(name, 1);
      }
      zip.file(name, item.resultBlob);
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' });
    const zipUrl = URL.createObjectURL(zipBlob);
    triggerDownload(zipUrl, 'editfileos-upscayl-batch.zip');
    setTimeout(() => URL.revokeObjectURL(zipUrl), 1000);
    showToast('ZIP archive downloaded successfully.', 'success');
  }

  function switchSidebarTab(tabName) {
    const isUpscale = tabName === 'upscale';
    tabUpscaleBtn.classList.toggle('upscayl-tab--active', isUpscale);
    tabSettingsBtn.classList.toggle('upscayl-tab--active', !isUpscale);
    tabUpscaleBtn.setAttribute('aria-selected', String(isUpscale));
    tabSettingsBtn.setAttribute('aria-selected', String(!isUpscale));
    setVisible(panelUpscale, isUpscale);
    setVisible(panelSettings, !isUpscale);
  }

  // ----------------- 9. Zoom Lens (1x / 2x / 4x) & Comparison Divider -----------------

  function setSplitPosition(percent) {
    const clamped = Math.max(0, Math.min(100, Number(percent)));
    compareStage.style.setProperty('--pos', `${clamped}%`);
    compareSlider.value = String(Math.round(clamped));
  }

  function setZoomLevel(level) {
    state.zoom = level;
    compareStage.style.setProperty('--zoom', String(level));
    compareStage.classList.toggle('is-zoomed', level > 1);

    if (level === 1) {
      state.originX = 50;
      state.originY = 50;
      compareStage.style.setProperty('--ox', '50%');
      compareStage.style.setProperty('--oy', '50%');
      compareHint.textContent =
        'Try 2× or 4× zoom and drag the divider across the image to compare restored fine details';
    } else {
      compareHint.textContent =
        'Drag the image to pan around details, and move the divider or slider to compare closely';
    }

    [
      [zoom1Btn, 1],
      [zoom2Btn, 2],
      [zoom4Btn, 4],
    ].forEach(([btn, z]) => {
      btn.classList.toggle('zoom-btn--active', z === level);
    });
  }

  let activeDragMode = null;
  let dragStartX = 0;
  let dragStartY = 0;
  let startOriginX = 50;
  let startOriginY = 50;

  compareDivider.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    activeDragMode = 'divider';
    compareDivider.setPointerCapture?.(event.pointerId);
  });

  compareHandle.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    activeDragMode = 'divider';
    compareDivider.setPointerCapture?.(event.pointerId);
  });

  compareStage.addEventListener('pointerdown', (event) => {
    if (event.target === compareDivider || event.target === compareHandle) return;
    if (state.zoom > 1) {
      activeDragMode = 'pan';
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      startOriginX = state.originX;
      startOriginY = state.originY;
      compareStage.classList.add('is-panning');
      compareStage.setPointerCapture?.(event.pointerId);
    } else {
      activeDragMode = 'divider';
      const rect = compareStage.getBoundingClientRect();
      setSplitPosition(((event.clientX - rect.left) / rect.width) * 100);
      compareStage.setPointerCapture?.(event.pointerId);
    }
  });

  window.addEventListener('pointermove', (event) => {
    if (!activeDragMode) return;
    const rect = compareStage.getBoundingClientRect();
    if (rect.width <= 0) return;

    if (activeDragMode === 'divider') {
      setSplitPosition(((event.clientX - rect.left) / rect.width) * 100);
    } else if (activeDragMode === 'pan' && rect.height > 0) {
      const dxPct = ((event.clientX - dragStartX) / rect.width) * (100 / (state.zoom - 1));
      const dyPct = ((event.clientY - dragStartY) / rect.height) * (100 / (state.zoom - 1));
      state.originX = Math.max(0, Math.min(100, startOriginX - dxPct));
      state.originY = Math.max(0, Math.min(100, startOriginY - dyPct));
      compareStage.style.setProperty('--ox', `${state.originX}%`);
      compareStage.style.setProperty('--oy', `${state.originY}%`);
    }
  });

  window.addEventListener('pointerup', () => {
    activeDragMode = null;
    compareStage.classList.remove('is-panning');
  });

  // ----------------- 10. Event Listeners & Paste Support -----------------

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: SUPPORTED_INPUT_TYPES,
    onFiles: handleFilesReceived,
    onInvalidFiles: () => {
      showToast('Unsupported file format. Please choose a JPG, PNG, or WebP image.', 'warning');
    },
  });

  // Clipboard image paste (Ctrl+V) like Upscayl
  window.addEventListener('paste', (event) => {
    const items = event.clipboardData?.items;
    if (!items) return;

    const pastedFiles = [];
    for (const entry of items) {
      if (entry.kind === 'file' && entry.type.startsWith('image/')) {
        const blobFile = entry.getAsFile();
        if (blobFile && SUPPORTED_INPUT_TYPES.includes(blobFile.type)) {
          pastedFiles.push(blobFile);
        }
      }
    }

    if (pastedFiles.length > 0) {
      event.preventDefault();
      handleFilesReceived(pastedFiles);
      showToast('Image pasted from clipboard!', 'info');
    }
  });

  tabUpscaleBtn.addEventListener('click', () => switchSidebarTab('upscale'));
  tabSettingsBtn.addEventListener('click', () => switchSidebarTab('settings'));

  collapseSidebarBtn.addEventListener('click', () => {
    const collapsed = studioContainer.classList.toggle('is-sidebar-collapsed');
    collapseSidebarBtn.textContent = collapsed ? '›' : '‹';
  });

  selectImageBtn.addEventListener('click', () => fileInput.click());

  batchModeToggle.addEventListener('change', () => {
    if (state.isProcessing) {
      batchModeToggle.checked = state.batchMode;
      showToast('Cannot switch mode while processing.', 'warning');
      return;
    }

    state.batchMode = batchModeToggle.checked;
    fileInput.multiple = state.batchMode;
    selectImageBtn.textContent = state.batchMode ? 'Select Images' : 'Select Image';
    downloadBtn.textContent = state.batchMode ? 'Download All as ZIP' : 'Save Enhanced Image';

    if (state.batchMode) {
      resetSingleMode();
    } else {
      clearBatchMode();
    }
  });

  scaleRange.addEventListener('input', updateSidebarDimensionsUI);
  doubleUpscaleToggle.addEventListener('change', updateSidebarDimensionsUI);
  formatSelect.addEventListener('change', updateSidebarDimensionsUI);
  polishRange.addEventListener('input', () => {
    polishValue.textContent = `${polishRange.value}%`;
  });

  if (computeDeviceSelect) {
    computeDeviceSelect.addEventListener('change', () => {
      if (!state.isProcessing) {
        terminateWorkerPool();
      }
      detectClientHardware();
    });
  }

  if (cpuPowerSelect) {
    cpuPowerSelect.addEventListener('change', () => {
      if (!state.isProcessing && workerPool.deviceUsed === 'wasm') {
        terminateWorkerPool();
      }
      detectClientHardware();
    });
  }

  upscaleBtn.addEventListener('click', runUpscaleAction);
  cancelBtn.addEventListener('click', () => {
    state.cancelRequested = true;
    terminateWorkerPool(new Error('USER_CANCELLED'));
  });
  overlayCancelBtn.addEventListener('click', () => {
    state.cancelRequested = true;
    terminateWorkerPool(new Error('USER_CANCELLED'));
  });
  downloadBtn.addEventListener('click', handleDownloadAction);
  topDownloadBtn.addEventListener('click', handleDownloadAction);
  resetBtn.addEventListener('click', resetSingleMode);
  clearBatchBtn.addEventListener('click', clearBatchMode);

  compareSlider.addEventListener('input', () => setSplitPosition(compareSlider.value));
  zoom1Btn.addEventListener('click', () => setZoomLevel(1));
  zoom2Btn.addEventListener('click', () => setZoomLevel(2));
  zoom4Btn.addEventListener('click', () => setZoomLevel(4));

  hideProgress();
  detectClientHardware();
  updateSidebarDimensionsUI();
});

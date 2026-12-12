'use strict';

/* ==========================================================================
   EditFileOS - أداة رفع جودة الصور إلى 4K (tools/upscale-image.js)
   تجمع بين محركين محليين 100% داخل المتصفح:
   1. محرك الذكاء الاصطناعي الحقيقي (TensorFlow.js + UpscalerJS ESRGAN-Medium)
   2. محرك التحسين متعدد النطاقات (Scale-Adaptive Multi-Scale Sharpen + Clarity + Vibrance)
   مع عدسة تقريب تفاعلية حتى 4× وشريط مقارنة قبل وبعد.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. الثوابت وإعدادات الأنماط -----------------
  const SUPPORTED_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_OUTPUT_DIM = 4096;
  const AI_MAX_INPUT_DIM = 1400; // حد عملي لسرعة المعالجة بالذكاء الاصطناعي في المتصفح

  const PRESETS = {
    balanced: {
      sharpness: 70,
      denoise: 20,
      clarity: 0.24,
      vibrance: 0.10,
      threshold: 3,
    },
    'ultra-sharp': {
      sharpness: 88,
      denoise: 12,
      clarity: 0.36,
      vibrance: 0.14,
      threshold: 2,
    },
    portrait: {
      sharpness: 52,
      denoise: 42,
      clarity: 0.14,
      vibrance: 0.04,
      threshold: 6,
    },
    'digital-art': {
      sharpness: 94,
      denoise: 30,
      clarity: 0.30,
      vibrance: 0.16,
      threshold: 2,
    },
  };

  // ----------------- 2. عناصر واجهة المستخدم (DOM) -----------------
  const engineSelect = document.getElementById('engineSelect');
  const engineNote = document.getElementById('engineNote');
  const scaleSelect = document.getElementById('scaleSelect');
  const presetSelect = document.getElementById('presetSelect');
  const formatSelect = document.getElementById('formatSelect');
  const sharpnessRange = document.getElementById('sharpnessRange');
  const sharpnessValue = document.getElementById('sharpnessValue');
  const denoiseRange = document.getElementById('denoiseRange');
  const denoiseValue = document.getElementById('denoiseValue');

  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');

  const workspaceArea = document.getElementById('workspaceArea');
  const dimensionsBar = document.getElementById('dimensionsBar');
  const upscaleBtn = document.getElementById('upscaleBtn');
  const downloadBtn = document.getElementById('downloadBtn');
  const resetBtn = document.getElementById('resetBtn');

  const progressBox = document.getElementById('progressBox');
  const progressText = document.getElementById('progressText');
  const progressFill = document.getElementById('progressFill');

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
  const zoom1Btn = document.getElementById('zoom1Btn');
  const zoom2Btn = document.getElementById('zoom2Btn');
  const zoom4Btn = document.getElementById('zoom4Btn');

  // ----------------- 3. حالة الأداة -----------------
  const state = {
    file: null,
    originalUrl: null,
    originalWidth: 0,
    originalHeight: 0,
    resultBlob: null,
    resultUrl: null,
    resultWidth: 0,
    resultHeight: 0,
    resultMime: 'image/png',
    isProcessing: false,
    zoom: 1,
    originX: 50,
    originY: 50,
  };

  // مرجع وحيد لتحميل نموذج الذكاء الاصطناعي مرة واحدة فقط خلال الجلسة
  let aiUpscalerPromise = null;

  // ----------------- 4. التحميل الكسول لمحرك الذكاء الاصطناعي (ESRGAN) -----------------

  /**
   * حقن ملف سكربت خارجي بشكل تسلسلي عند الحاجة فقط
   * @param {string} src
   * @returns {Promise<void>}
   */
  function loadExternalScript(src) {
    return new Promise((resolve, reject) => {
      const existing = document.querySelector(`script[data-dynamic-src="${src}"]`);
      if (existing) {
        if (existing.dataset.loaded === 'true') {
          resolve();
          return;
        }
        existing.addEventListener('load', () => resolve(), { once: true });
        existing.addEventListener('error', () => reject(new Error(`فشل تحميل ${src}`)), { once: true });
        return;
      }

      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.dataset.dynamicSrc = src;
      script.addEventListener('load', () => {
        script.dataset.loaded = 'true';
        resolve();
      });
      script.addEventListener('error', () => {
        script.remove();
        reject(new Error(`تعذر تحميل ${src}`));
      });
      document.head.appendChild(script);
    });
  }

  /**
   * تحميل وتجهيز نموذج ESRGAN-Medium 2x محلياً داخل المتصفح عبر TensorFlow.js + UpscalerJS
   * @returns {Promise<Object>}
   */
  async function getAiUpscaler() {
    if (aiUpscalerPromise) return aiUpscalerPromise;

    aiUpscalerPromise = (async () => {
      await loadExternalScript('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
      await loadExternalScript('https://cdn.jsdelivr.net/npm/@upscalerjs/esrgan-medium@latest/dist/umd/2x.min.js');
      await loadExternalScript('https://cdn.jsdelivr.net/npm/upscaler@latest/dist/browser/umd/upscaler.min.js');

      const model =
        window.ESRGANMedium2x ||
        window.esrganMedium2x ||
        window.DefaultUpscalerJSModel;

      if (typeof window.Upscaler !== 'function' || !model) {
        throw new Error('تعذر العثور على نموذج ESRGAN في المتصفح');
      }

      const instance = new window.Upscaler({ model });
      if (typeof instance.warmup === 'function') {
        try {
          await instance.warmup([{ patchSize: 64, padding: 4 }]);
        } catch (_err) {
          // تجاهل خطأ الإحماء الاختياري والاستمرار
        }
      }
      return instance;
    })().catch((err) => {
      aiUpscalerPromise = null;
      throw err;
    });

    return aiUpscalerPromise;
  }

  // ----------------- 5. دوال مساعدة للواجهة والملفات -----------------

  function yieldToBrowser() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  function updateProgress(percent, label) {
    progressBox.hidden = false;
    progressFill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
    progressText.textContent = label;
  }

  function calculateTargetDimensions(origW, origH, scaleMode) {
    const maxOrig = Math.max(origW, origH);
    let factor = 1;
    let label = '4K';

    if (scaleMode === '4k') {
      factor = maxOrig < 3840 ? 3840 / maxOrig : 1;
      label = '4K UHD';
    } else if (scaleMode === '2k') {
      factor = maxOrig < 2560 ? 2560 / maxOrig : 1;
      label = '2K QHD';
    } else if (scaleMode === '2x') {
      factor = 2;
      label = '2×';
    } else if (scaleMode === '4x') {
      factor = 4;
      label = '4×';
    }

    let targetW = Math.round(origW * factor);
    let targetH = Math.round(origH * factor);
    let wasCapped = false;

    const maxTarget = Math.max(targetW, targetH);
    if (maxTarget > MAX_OUTPUT_DIM) {
      const clampRatio = MAX_OUTPUT_DIM / maxTarget;
      targetW = Math.round(targetW * clampRatio);
      targetH = Math.round(targetH * clampRatio);
      wasCapped = true;
    }

    return {
      width: Math.max(1, targetW),
      height: Math.max(1, targetH),
      label,
      wasCapped,
      alreadyTarget: (scaleMode === '4k' || scaleMode === '2k') && factor === 1 && !wasCapped,
    };
  }

  function getExtensionFromMime(mimeType) {
    if (mimeType === 'image/jpeg') return 'jpg';
    if (mimeType === 'image/webp') return 'webp';
    return 'png';
  }

  function buildOutputFilename(originalName, targetMime, scaleLabel) {
    const dotIndex = originalName.lastIndexOf('.');
    const baseName = dotIndex > 0 ? originalName.slice(0, dotIndex) : originalName;
    const ext = getExtensionFromMime(targetMime);
    const suffix = scaleLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `${baseName}-${suffix || 'upscaled'}.${ext}`;
  }

  function renderDimensionsBar() {
    if (!state.file) return;

    const target = calculateTargetDimensions(
      state.originalWidth,
      state.originalHeight,
      scaleSelect.value
    );

    dimensionsBar.innerHTML = '';

    const namePill = document.createElement('span');
    namePill.className = 'summary-stats__pill';
    namePill.textContent = state.file.name;
    dimensionsBar.appendChild(namePill);

    const dimsPill = document.createElement('span');
    dimsPill.className = 'summary-stats__pill';
    dimsPill.dir = 'ltr';
    dimsPill.textContent = `${state.originalWidth}×${state.originalHeight} → ${target.width}×${target.height}`;
    dimensionsBar.appendChild(dimsPill);

    if (state.resultBlob) {
      const sizePill = document.createElement('span');
      sizePill.className = 'summary-stats__pill summary-stats__savings';
      sizePill.textContent = `جاهزة (${formatBytes(state.resultBlob.size)})`;
      dimensionsBar.appendChild(sizePill);
    } else {
      const origSizePill = document.createElement('span');
      origSizePill.className = 'summary-stats__pill';
      origSizePill.textContent = `الأصلي: ${formatBytes(state.file.size)}`;
      dimensionsBar.appendChild(origSizePill);
    }
  }

  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  function revokeAllUrls() {
    if (state.originalUrl) {
      URL.revokeObjectURL(state.originalUrl);
      state.originalUrl = null;
    }
    revokeResultUrl();
  }

  function resetWorkspace() {
    revokeAllUrls();
    state.file = null;
    state.originalWidth = 0;
    state.originalHeight = 0;
    state.resultBlob = null;
    state.resultWidth = 0;
    state.resultHeight = 0;
    state.isProcessing = false;
    setZoomLevel(1);

    workspaceArea.hidden = true;
    dropZone.hidden = false;
    downloadBtn.hidden = true;
    progressBox.hidden = true;
    compareSection.hidden = true;
    originalPreviewBox.hidden = false;
    originalPreviewImg.removeAttribute('src');
    beforeImage.removeAttribute('src');
    afterImage.removeAttribute('src');
    updateUpscaleButtonLabel(false);
    upscaleBtn.disabled = false;
  }

  function updateUpscaleButtonLabel(hasResult) {
    if (hasResult) {
      upscaleBtn.textContent = 'إعادة المعالجة بالإعدادات الجديدة';
      return;
    }
    upscaleBtn.textContent =
      engineSelect.value === 'ai-esrgan'
        ? 'رفع الجودة بالذكاء الاصطناعي'
        : 'رفع الجودة إلى 4K الآن';
  }

  function loadHtmlImage(srcUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('تعذر قراءة الصورة'));
      img.src = srcUrl;
    });
  }

  // ----------------- 6. خوارزميات التحسين متعدد النطاقات والتكبير -----------------

  /**
   * تقليل التشويش الحافظ للحواف قبل التكبير لتنظيف ضوضاء الضغط
   * @param {ImageData} imageData
   * @param {number} strengthPercent
   */
  function applyEdgePreservingDenoise(imageData, strengthPercent) {
    if (strengthPercent <= 0) return;

    const { width, height, data } = imageData;
    const src = new Uint8ClampedArray(data);
    const blend = (strengthPercent / 100) * 0.72;
    const colorThresholdSq = 28 * 28 + (strengthPercent / 100) * 900;

    for (let y = 1; y < height - 1; y += 1) {
      for (let x = 1; x < width - 1; x += 1) {
        const idx = (y * width + x) * 4;
        const r0 = src[idx];
        const g0 = src[idx + 1];
        const b0 = src[idx + 2];

        let sumR = r0;
        let sumG = g0;
        let sumB = b0;
        let weightSum = 1;

        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            if (dx === 0 && dy === 0) continue;
            const nIdx = ((y + dy) * width + (x + dx)) * 4;
            const nr = src[nIdx];
            const ng = src[nIdx + 1];
            const nb = src[nIdx + 2];

            const diffSq =
              (nr - r0) * (nr - r0) +
              (ng - g0) * (ng - g0) +
              (nb - b0) * (nb - b0);

            if (diffSq < colorThresholdSq) {
              const w = 1 - diffSq / colorThresholdSq;
              sumR += nr * w;
              sumG += ng * w;
              sumB += nb * w;
              weightSum += w;
            }
          }
        }

        data[idx] = r0 + (sumR / weightSum - r0) * blend;
        data[idx + 1] = g0 + (sumG / weightSum - g0) * blend;
        data[idx + 2] = b0 + (sumB / weightSum - b0) * blend;
      }
    }
  }

  /**
   * التكبير التدريجي متعدد الخطوات (≤ 1.45× لكل خطوة) للحصول على أنعم حواف ممكنة
   * @param {HTMLCanvasElement} sourceCanvas
   * @param {number} targetW
   * @param {number} targetH
   * @returns {Promise<HTMLCanvasElement>}
   */
  async function progressiveUpscaleCanvas(sourceCanvas, targetW, targetH) {
    let currentCanvas = sourceCanvas;
    let curW = sourceCanvas.width;
    let curH = sourceCanvas.height;

    while (curW < targetW || curH < targetH) {
      const nextW = curW < targetW ? Math.min(targetW, Math.round(curW * 1.45)) : targetW;
      const nextH = curH < targetH ? Math.min(targetH, Math.round(curH * 1.45)) : targetH;

      const stepCanvas = document.createElement('canvas');
      stepCanvas.width = nextW;
      stepCanvas.height = nextH;

      const stepCtx = stepCanvas.getContext('2d');
      stepCtx.imageSmoothingEnabled = true;
      stepCtx.imageSmoothingQuality = 'high';
      stepCtx.drawImage(currentCanvas, 0, 0, nextW, nextH);

      if (currentCanvas !== sourceCanvas) {
        currentCanvas.width = 0;
        currentCanvas.height = 0;
      }

      currentCanvas = stepCanvas;
      curW = nextW;
      curH = nextH;
      await yieldToBrowser();
    }

    if (currentCanvas === sourceCanvas) {
      const copyCanvas = document.createElement('canvas');
      copyCanvas.width = targetW;
      copyCanvas.height = targetH;
      copyCanvas.getContext('2d').drawImage(sourceCanvas, 0, 0, targetW, targetH);
      return copyCanvas;
    }

    return currentCanvas;
  }

  /**
   * تمويه نافذة منزلقة سريع O(W*H) لأي نصف قطر (Radius) لضبط نطاق الحدة مع حجم 4K
   * @param {Float32Array} input
   * @param {number} width
   * @param {number} height
   * @param {number} radius
   * @returns {Float32Array}
   */
  function slidingBoxBlur(input, width, height, radius) {
    const r = Math.max(1, Math.round(radius));
    const windowSize = r * 2 + 1;
    const inv = 1 / windowSize;
    const temp = new Float32Array(width * height);
    const out = new Float32Array(width * height);

    // تمرير أفقي بنطاق r
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      let sum = input[row] * (r + 1);
      for (let i = 1; i <= r; i += 1) {
        sum += input[row + Math.min(width - 1, i)];
      }
      temp[row] = sum * inv;

      for (let x = 1; x < width; x += 1) {
        const addIdx = Math.min(width - 1, x + r);
        const subIdx = Math.max(0, x - r - 1);
        sum += input[row + addIdx] - input[row + subIdx];
        temp[row + x] = sum * inv;
      }
    }

    // تمرير رأسي بنطاق r
    for (let x = 0; x < width; x += 1) {
      let sum = temp[x] * (r + 1);
      for (let i = 1; i <= r; i += 1) {
        sum += temp[Math.min(height - 1, i) * width + x];
      }
      out[x] = sum * inv;

      for (let y = 1; y < height; y += 1) {
        const addRow = Math.min(height - 1, y + r);
        const subRow = Math.max(0, y - r - 1);
        sum += temp[addRow * width + x] - temp[subRow * width + x];
        out[y * width + x] = sum * inv;
      }
    }

    return out;
  }

  /**
   * تحسين متعدد النطاقات متكيف مع نسبة التكبير (Multi-Scale Sharpen + Clarity + Vibrance)
   * يلتقط الحواف المكبّرة بدقة حتى عند التكبير إلى 4K دون تشويه الألوان
   * @param {ImageData} imageData
   * @param {number} sharpnessPercent
   * @param {number} scaleFactor
   * @param {Object} presetConfig
   * @param {number} strengthScale معامل شدة (1.0 للمحرك السريع، 0.55 بعد الذكاء الاصطناعي)
   */
  function applyMultiScaleEnhance(
    imageData,
    sharpnessPercent,
    scaleFactor,
    presetConfig,
    strengthScale = 1
  ) {
    const { width, height, data } = imageData;
    const totalPixels = width * height;

    const sharpRatio = (sharpnessPercent / 100) * strengthScale;
    const amountFine = sharpRatio * 1.95;
    const amountClarity =
      (presetConfig.clarity || 0.2) * (0.45 + 0.75 * (sharpnessPercent / 100)) * strengthScale;
    const vibrance = (presetConfig.vibrance || 0) * strengthScale;
    const threshold = presetConfig.threshold || 3;

    if (amountFine <= 0 && amountClarity <= 0 && vibrance <= 0) return;

    // حساب أنصاف الأقطار بما يتناسب مع مقدار التكبير
    const rFine = Math.max(1, Math.min(5, Math.round(scaleFactor * 0.9)));
    const rMed = Math.max(4, Math.min(12, Math.round(scaleFactor * 2.8)));

    const luma = new Float32Array(totalPixels);
    for (let i = 0, p = 0; i < totalPixels; i += 1, p += 4) {
      luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    // تمويهان سريعان لنطاق التفاصيل الدقيقة ونطاق التباين المحلي
    let blurFine = slidingBoxBlur(luma, width, height, rFine);
    blurFine = slidingBoxBlur(blurFine, width, height, rFine);

    let blurMed = slidingBoxBlur(luma, width, height, rMed);
    blurMed = slidingBoxBlur(blurMed, width, height, rMed);

    for (let i = 0, p = 0; i < totalPixels; i += 1, p += 4) {
      if (data[p + 3] === 0) continue;

      const diffFine = luma[i] - blurFine[i];
      const diffMed = luma[i] - blurMed[i];
      let delta = 0;

      if (Math.abs(diffFine) > threshold) {
        delta += diffFine * amountFine;
      }
      if (Math.abs(diffMed) > threshold * 1.5) {
        delta += diffMed * amountClarity;
      }

      // تقييد الفارق لمنع ظهور هالات بيضاء أو سوداء قاسية
      if (delta > 68) delta = 68;
      else if (delta < -68) delta = -68;

      let r = data[p] + delta;
      let g = data[p + 1] + delta;
      let b = data[p + 2] + delta;

      // تعزيز حيوية الألوان الخفيف للألوان الباهتة فقط (Vibrance)
      if (vibrance > 0) {
        const maxCh = r > g ? (r > b ? r : b) : g > b ? g : b;
        const minCh = r < g ? (r < b ? r : b) : g < b ? g : b;
        const sat = (maxCh - minCh) / 255;
        const avg = (r + g + b) / 3;
        const boost = vibrance * (1 - sat);
        r += (r - avg) * boost;
        g += (g - avg) * boost;
        b += (b - avg) * boost;
      }

      data[p] = r < 0 ? 0 : r > 255 ? 255 : r;
      data[p + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
      data[p + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
    }
  }

  function encodeFinalBlob(canvas, targetMime) {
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
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('تعذر حفظ الصورة النهائية'));
          }
        },
        targetMime,
        quality
      );
    });
  }

  // ----------------- 7. خط أنابيب المعالجة الهجين -----------------

  async function runUpscalePipeline() {
    if (!state.file || state.isProcessing) return;

    state.isProcessing = true;
    upscaleBtn.disabled = true;
    resetBtn.disabled = true;
    downloadBtn.hidden = true;

    try {
      const target = calculateTargetDimensions(
        state.originalWidth,
        state.originalHeight,
        scaleSelect.value
      );
      const presetConfig = PRESETS[presetSelect.value] || PRESETS.balanced;
      const sharpness = Number(sharpnessRange.value);
      const denoise = Number(denoiseRange.value);
      const targetMime = formatSelect.value;
      const useAiRequested = engineSelect.value === 'ai-esrgan';

      updateProgress(8, 'تجهيز الصورة الأصلية وتنظيف التشويش...');
      await yieldToBrowser();

      const img = await loadHtmlImage(state.originalUrl);
      const sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = state.originalWidth;
      sourceCanvas.height = state.originalHeight;
      const sourceCtx = sourceCanvas.getContext('2d');
      sourceCtx.drawImage(img, 0, 0, state.originalWidth, state.originalHeight);

      if (denoise > 0) {
        const srcData = sourceCtx.getImageData(0, 0, sourceCanvas.width, sourceCanvas.height);
        applyEdgePreservingDenoise(srcData, denoise);
        sourceCtx.putImageData(srcData, 0, 0);
      }

      let finalCanvas = null;
      let usedAi = false;

      // المحاولة بمحرك الذكاء الاصطناعي الحقيقي إذا كان مختاراً وكانت أبعاد الصورة مناسبة
      if (useAiRequested && Math.max(state.originalWidth, state.originalHeight) <= AI_MAX_INPUT_DIM) {
        try {
          updateProgress(14, 'جاري تحميل نموذج الذكاء الاصطناعي ESRGAN داخل متصفحك...');
          await yieldToBrowser();

          const upscaler = await getAiUpscaler();

          updateProgress(22, 'جاري إعادة بناء التفاصيل بالذكاء الاصطناعي (0%)...');
          const aiBase64 = await upscaler.upscale(sourceCanvas, {
            patchSize: 64,
            padding: 4,
            output: 'base64',
            progress: (rate) => {
              const pct = 22 + Math.round(rate * 54);
              updateProgress(
                pct,
                `جاري إعادة بناء التفاصيل بالذكاء الاصطناعي (${Math.round(rate * 100)}%)...`
              );
            },
          });

          const aiImg = await loadHtmlImage(aiBase64);
          const aiCanvas = document.createElement('canvas');
          aiCanvas.width = aiImg.naturalWidth;
          aiCanvas.height = aiImg.naturalHeight;
          aiCanvas.getContext('2d').drawImage(aiImg, 0, 0);

          updateProgress(80, `ضبط الدقة النهائية إلى ${target.width}×${target.height}...`);
          await yieldToBrowser();

          finalCanvas = await progressiveUpscaleCanvas(aiCanvas, target.width, target.height);
          aiCanvas.width = 0;
          aiCanvas.height = 0;

          // صقل خفيف للحدة بعد الذكاء الاصطناعي
          const upCtx = finalCanvas.getContext('2d');
          const imgData = upCtx.getImageData(0, 0, finalCanvas.width, finalCanvas.height);
          const postScale = Math.max(1, target.width / aiImg.naturalWidth);
          applyMultiScaleEnhance(imgData, sharpness, postScale, presetConfig, 0.55);
          upCtx.putImageData(imgData, 0, 0);

          usedAi = true;
        } catch (_aiErr) {
          showToast(
            'تعذر تشغيل محرك الذكاء الاصطناعي على هذا الجهاز/الاتصال؛ تم التحويل تلقائياً للمحرك السريع.',
            'info'
          );
        }
      } else if (useAiRequested) {
        showToast(
          'الصورة كبيرة أصلاً (> 1400px)، تم استخدام المحرك السريع للحفاظ على سرعة واستقرار المتصفح.',
          'info'
        );
      }

      // المسار السريع متعدد النطاقات (إما باختيار المستخدم أو كبديل تلقائي)
      if (!finalCanvas) {
        updateProgress(45, `جاري التكبير التدريجي إلى ${target.width}×${target.height}...`);
        await yieldToBrowser();

        finalCanvas = await progressiveUpscaleCanvas(sourceCanvas, target.width, target.height);

        updateProgress(75, 'جاري تطبيق تحسين الحدة متعدد النطاقات والوضوح...');
        await yieldToBrowser();

        const upCtx = finalCanvas.getContext('2d');
        const finalImageData = upCtx.getImageData(0, 0, finalCanvas.width, finalCanvas.height);
        const trueScale = Math.max(1, target.width / state.originalWidth);
        applyMultiScaleEnhance(finalImageData, sharpness, trueScale, presetConfig, 1.0);
        upCtx.putImageData(finalImageData, 0, 0);
      }

      sourceCanvas.width = 0;
      sourceCanvas.height = 0;

      updateProgress(93, 'تجهيز الملف النهائي للمعاينة والتحميل...');
      await yieldToBrowser();

      const blob = await encodeFinalBlob(finalCanvas, targetMime);
      finalCanvas.width = 0;
      finalCanvas.height = 0;

      revokeResultUrl();
      state.resultBlob = blob;
      state.resultUrl = URL.createObjectURL(blob);
      state.resultWidth = target.width;
      state.resultHeight = target.height;
      state.resultMime = targetMime;

      compareStage.style.setProperty('--aspect-ratio', `${target.width} / ${target.height}`);
      setSplitPosition(50);
      setZoomLevel(1);

      beforeImage.src = state.originalUrl;
      afterImage.src = state.resultUrl;
      afterBadgeLabel.textContent = usedAi
        ? `بعد (${target.label} • ESRGAN AI)`
        : `بعد (${target.label} محسّنة)`;

      originalPreviewBox.hidden = true;
      compareSection.hidden = false;
      downloadBtn.hidden = false;
      updateUpscaleButtonLabel(true);

      updateProgress(100, 'اكتملت المعالجة بنجاح!');
      renderDimensionsBar();
      showToast(
        usedAi
          ? 'تم رفع جودة الصورة بالذكاء الاصطناعي بنجاح! جرّب التقريب 2× أو 4× للمقارنة.'
          : 'تم تحسين الصورة وتكبيرها بنجاح! جرّب التقريب 2× أو 4× للمقارنة.',
        'success'
      );

      setTimeout(() => {
        if (!state.isProcessing) progressBox.hidden = true;
      }, 900);
    } catch (_error) {
      progressBox.hidden = true;
      showToast('حدث خطأ أثناء معالجة الصورة. جرّب صورة أصغر أو صيغة أخرى.', 'warning');
    } finally {
      state.isProcessing = false;
      upscaleBtn.disabled = false;
      resetBtn.disabled = false;
    }
  }

  async function handleFileSelected(validFiles) {
    const file = validFiles[0];
    if (!file) return;

    revokeAllUrls();
    state.file = file;
    state.originalUrl = URL.createObjectURL(file);
    state.resultBlob = null;

    try {
      const img = await loadHtmlImage(state.originalUrl);
      state.originalWidth = img.naturalWidth;
      state.originalHeight = img.naturalHeight;

      originalPreviewImg.src = state.originalUrl;
      originalPreviewBox.hidden = false;
      compareSection.hidden = true;
      downloadBtn.hidden = true;
      progressBox.hidden = true;
      setZoomLevel(1);
      updateUpscaleButtonLabel(false);

      dropZone.hidden = true;
      workspaceArea.hidden = false;
      renderDimensionsBar();
    } catch (_error) {
      resetWorkspace();
      showToast('تعذر فتح هذه الصورة، تأكد من أنها ملف صورة سليم.', 'warning');
    }
  }

  // ----------------- 8. عدسة التقريب (Zoom & Pan) ومؤشر المقارنة -----------------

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
        'جرّب التقريب إلى 2× أو 4× ثم حرّك الشريط أسفل الصورة لملاحظة فرق الوضوح';
    } else {
      compareHint.textContent =
        'اسحب الصورة للتجول بين التفاصيل، وحرّك الفاصل أو الشريط للمقارنة عن قرب';
    }

    [
      [zoom1Btn, 1],
      [zoom2Btn, 2],
      [zoom4Btn, 4],
    ].forEach(([btn, z]) => {
      btn.classList.toggle('zoom-btn--active', z === level);
    });
  }

  // سحب الخط الفاصل أو تحريك الصورة عند التكبير
  let activeDragMode = null; // 'divider' | 'pan'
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

    if (activeDragMode === 'divider') {
      const rect = compareStage.getBoundingClientRect();
      if (rect.width > 0) {
        setSplitPosition(((event.clientX - rect.left) / rect.width) * 100);
      }
    } else if (activeDragMode === 'pan') {
      const rect = compareStage.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const dxPct = ((event.clientX - dragStartX) / rect.width) * (100 / (state.zoom - 1));
        const dyPct = ((event.clientY - dragStartY) / rect.height) * (100 / (state.zoom - 1));
        state.originX = Math.max(0, Math.min(100, startOriginX - dxPct));
        state.originY = Math.max(0, Math.min(100, startOriginY - dyPct));
        compareStage.style.setProperty('--ox', `${state.originX}%`);
        compareStage.style.setProperty('--oy', `${state.originY}%`);
      }
    }
  });

  window.addEventListener('pointerup', () => {
    activeDragMode = null;
    compareStage.classList.remove('is-panning');
  });

  // ----------------- 9. ربط بقية الأحداث -----------------

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: SUPPORTED_INPUT_TYPES,
    onFiles: handleFileSelected,
    onInvalidFiles: () => {
      showToast('صيغة الملف غير مدعومة. يرجى اختيار صورة JPG أو PNG أو WebP.', 'warning');
    },
  });

  engineSelect.addEventListener('change', () => {
    const isAi = engineSelect.value === 'ai-esrgan';
    engineNote.textContent = isAi
      ? 'وضع الذكاء الاصطناعي يحمّل نموذج ESRGAN مرة واحدة داخل متصفحك لإعادة رسم الحواف والتفاصيل بجودة فائقة (يستغرق عادةً 10–30 ثانية حسب حجم الصورة).'
      : 'المحرك السريع يعمل فوراً بدون تحميل نماذج إضافية، مع تحسين حدة متعدد النطاقات متكيف مع دقة 4K.';
    updateUpscaleButtonLabel(Boolean(state.resultBlob));
  });

  sharpnessRange.addEventListener('input', () => {
    sharpnessValue.textContent = `${sharpnessRange.value}%`;
  });

  denoiseRange.addEventListener('input', () => {
    denoiseValue.textContent = `${denoiseRange.value}%`;
  });

  presetSelect.addEventListener('change', () => {
    const preset = PRESETS[presetSelect.value];
    if (!preset) return;
    sharpnessRange.value = String(preset.sharpness);
    sharpnessValue.textContent = `${preset.sharpness}%`;
    denoiseRange.value = String(preset.denoise);
    denoiseValue.textContent = `${preset.denoise}%`;
  });

  scaleSelect.addEventListener('change', renderDimensionsBar);

  compareSlider.addEventListener('input', () => {
    setSplitPosition(compareSlider.value);
  });

  zoom1Btn.addEventListener('click', () => setZoomLevel(1));
  zoom2Btn.addEventListener('click', () => setZoomLevel(2));
  zoom4Btn.addEventListener('click', () => setZoomLevel(4));

  upscaleBtn.addEventListener('click', runUpscalePipeline);

  downloadBtn.addEventListener('click', () => {
    if (!state.resultUrl || !state.file) return;
    const target = calculateTargetDimensions(
      state.originalWidth,
      state.originalHeight,
      scaleSelect.value
    );
    const filename = buildOutputFilename(state.file.name, state.resultMime, target.label);
    triggerDownload(state.resultUrl, filename);
  });

  resetBtn.addEventListener('click', resetWorkspace);
});

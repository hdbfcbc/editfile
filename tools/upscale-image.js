'use strict';

/* ==========================================================================
   أدواتي السريعة - أداة رفع جودة الصور إلى 4K (tools/upscale-image.js)
   تعمل بالكامل داخل متصفح المستخدم (Client-Side) عبر مراحل متقدمة:
   1. تقليل التشويش الحافظ للحواف قبل التكبير (Edge-Preserving Denoise)
   2. التكبير التدريجي متعدد المراحل (Progressive Multi-Pass Upscaling)
   3. إبراز حدة التفاصيل على قناة الإضاءة فقط (Luminance Unsharp Masking)
   4. معاينة مقارنة تفاعلية قبل وبعد + حفظ بصيغة PNG أو WebP أو JPG
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. الثوابت وإعدادات الأنماط -----------------
  const SUPPORTED_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const MAX_OUTPUT_DIM = 4096; // حد أمان لحماية ذاكرة المتصفح على الجوال والحاسوب

  const PRESETS = {
    balanced: {
      sharpness: 65,
      denoise: 25,
      clarity: 0.08,
      threshold: 4,
    },
    'ultra-sharp': {
      sharpness: 85,
      denoise: 15,
      clarity: 0.14,
      threshold: 2,
    },
    portrait: {
      sharpness: 48,
      denoise: 45,
      clarity: 0.04,
      threshold: 7,
    },
    'digital-art': {
      sharpness: 92,
      denoise: 35,
      clarity: 0.12,
      threshold: 2,
    },
  };

  // ----------------- 2. عناصر واجهة المستخدم (DOM) -----------------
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
  const compareSlider = document.getElementById('compareSlider');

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
  };

  // ----------------- 4. دوال مساعدة للواجهة والملفات -----------------

  /**
   * إتاحة فرصة للمتصفح لتحديث شريط التقدم بسلاسة بين مراحل المعالجة
   * @returns {Promise<void>}
   */
  function yieldToBrowser() {
    return new Promise((resolve) => requestAnimationFrame(() => resolve()));
  }

  /**
   * تحديث شريط التقدم ونص الحالة
   * @param {number} percent نسبة الإنجاز (0 - 100)
   * @param {string} label النص التوضيحي
   */
  function updateProgress(percent, label) {
    progressBox.hidden = false;
    progressFill.style.width = `${Math.min(100, Math.max(0, percent))}%`;
    progressText.textContent = label;
  }

  /**
   * حساب الأبعاد المستهدفة بدقة وتوازن مع حماية الحد الأقصى للذاكرة
   * @param {number} origW
   * @param {number} origH
   * @param {string} scaleMode '4k' | '2k' | '2x' | '4x'
   * @returns {{width: number, height: number, label: string, wasCapped: boolean, alreadyTarget: boolean}}
   */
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

  /**
   * تحديد الامتداد المناسب لصيغة الملف النهائية
   * @param {string} mimeType
   * @returns {string}
   */
  function getExtensionFromMime(mimeType) {
    if (mimeType === 'image/jpeg') return 'jpg';
    if (mimeType === 'image/webp') return 'webp';
    return 'png';
  }

  /**
   * بناء اسم الملف النهائي المحسّن
   * @param {string} originalName
   * @param {string} targetMime
   * @param {string} scaleLabel
   * @returns {string}
   */
  function buildOutputFilename(originalName, targetMime, scaleLabel) {
    const dotIndex = originalName.lastIndexOf('.');
    const baseName = dotIndex > 0 ? originalName.slice(0, dotIndex) : originalName;
    const ext = getExtensionFromMime(targetMime);
    const suffix = scaleLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `${baseName}-${suffix || 'upscaled'}.${ext}`;
  }

  /**
   * تحديث شريط المعلومات والأبعاد أعلى مساحة العمل
   */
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

  /**
   * تحرير روابط ObjectURL المؤقتة من الذاكرة
   */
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

  /**
   * إعادة تعيين الأداة بالكامل لاختيار صورة جديدة
   */
  function resetWorkspace() {
    revokeAllUrls();
    state.file = null;
    state.originalWidth = 0;
    state.originalHeight = 0;
    state.resultBlob = null;
    state.resultWidth = 0;
    state.resultHeight = 0;
    state.isProcessing = false;

    workspaceArea.hidden = true;
    dropZone.hidden = false;
    downloadBtn.hidden = true;
    progressBox.hidden = true;
    compareSection.hidden = true;
    originalPreviewBox.hidden = false;
    originalPreviewImg.removeAttribute('src');
    beforeImage.removeAttribute('src');
    afterImage.removeAttribute('src');
    upscaleBtn.textContent = 'رفع الجودة إلى 4K الآن';
    upscaleBtn.disabled = false;
  }

  // ----------------- 5. خوارزميات معالجة الصورة محلياً -----------------

  /**
   * تحميل ملف الصورة واستخراج أبعاده الطبيعية
   * @param {string} objectUrl
   * @returns {Promise<HTMLImageElement>}
   */
  function loadHtmlImage(objectUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('تعذر قراءة الصورة المختارة'));
      img.src = objectUrl;
    });
  }

  /**
   * تقليل التشويش على الصورة الأصلية مع الحفاظ على الحواف (Edge-Preserving Bilateral-like Filter)
   * يُطبق قبل التكبير لتنظيف شوائب الضغط دون طمس التفاصيل الرئيسية
   * @param {ImageData} imageData
   * @param {number} strengthPercent من 0 إلى 100
   */
  function applyEdgePreservingDenoise(imageData, strengthPercent) {
    if (strengthPercent <= 0) return;

    const { width, height, data } = imageData;
    const src = new Uint8ClampedArray(data);
    const blend = (strengthPercent / 100) * 0.72;
    // عتبة حساسية اختلاف اللون: كلما زاد الفارق اللوني قل الدمج لحماية الحواف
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

        const avgR = sumR / weightSum;
        const avgG = sumG / weightSum;
        const avgB = sumB / weightSum;

        data[idx] = r0 + (avgR - r0) * blend;
        data[idx + 1] = g0 + (avgG - g0) * blend;
        data[idx + 2] = b0 + (avgB - b0) * blend;
      }
    }
  }

  /**
   * التكبير التدريجي متعدد المراحل (حد أقصى 1.5× لكل خطوة)
   * يمنح حوافاً أنعم وأقل تدرجاً مقارنة بالتكبير المباشر دفعة واحدة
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
      const nextW = curW < targetW ? Math.min(targetW, Math.round(curW * 1.5)) : targetW;
      const nextH = curH < targetH ? Math.min(targetH, Math.round(curH * 1.5)) : targetH;

      const stepCanvas = document.createElement('canvas');
      stepCanvas.width = nextW;
      stepCanvas.height = nextH;

      const stepCtx = stepCanvas.getContext('2d');
      stepCtx.imageSmoothingEnabled = true;
      stepCtx.imageSmoothingQuality = 'high';
      stepCtx.drawImage(currentCanvas, 0, 0, nextW, nextH);

      // تحرير اللوح الوسيط السابق من الذاكرة فوراً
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
      // استنساخ اللوح إذا لم يتغير الحجم (مثلاً إذا كانت الصورة 4K مسبقاً)
      const copyCanvas = document.createElement('canvas');
      copyCanvas.width = targetW;
      copyCanvas.height = targetH;
      copyCanvas.getContext('2d').drawImage(sourceCanvas, 0, 0, targetW, targetH);
      return copyCanvas;
    }

    return currentCanvas;
  }

  /**
   * تمرير تمويه فصل سريع [1, 2, 1] / 4 على مصفوفة الإضاءة (أفقي + رأسي)
   * @param {Float32Array} input
   * @param {number} width
   * @param {number} height
   * @returns {Float32Array}
   */
  function separableBlur1D(input, width, height) {
    const temp = new Float32Array(width * height);
    const out = new Float32Array(width * height);

    // تمرير أفقي
    for (let y = 0; y < height; y += 1) {
      const rowOffset = y * width;
      temp[rowOffset] = input[rowOffset];
      temp[rowOffset + width - 1] = input[rowOffset + width - 1];
      for (let x = 1; x < width - 1; x += 1) {
        const i = rowOffset + x;
        temp[i] = (input[i - 1] + 2 * input[i] + input[i + 1]) * 0.25;
      }
    }

    // تمرير رأسي
    for (let x = 0; x < width; x += 1) {
      out[x] = temp[x];
      out[(height - 1) * width + x] = temp[(height - 1) * width + x];
    }
    for (let y = 1; y < height - 1; y += 1) {
      const rowOffset = y * width;
      for (let x = 0; x < width; x += 1) {
        const i = rowOffset + x;
        out[i] = (temp[i - width] + 2 * temp[i] + temp[i + width]) * 0.25;
      }
    }

    return out;
  }

  /**
   * تحسين حدة التفاصيل عبر قناة الإضاءة فقط (Luminance Unsharp Masking)
   * مع عتبة ذكية لمنع تضخيم الضوضاء وحماية الألوان من التشوه
   * @param {ImageData} imageData
   * @param {number} sharpnessPercent 0 - 100
   * @param {Object} presetConfig إعدادات النمط المختار
   */
  function applyLuminanceSharpen(imageData, sharpnessPercent, presetConfig) {
    const { width, height, data } = imageData;
    const totalPixels = width * height;
    const amount = (sharpnessPercent / 100) * 1.45;
    const clarity = presetConfig.clarity || 0;
    const threshold = presetConfig.threshold || 4;

    if (amount <= 0 && clarity <= 0) return;

    // 1. استخراج قناة الإضاءة Rec.709
    const luma = new Float32Array(totalPixels);
    for (let i = 0, p = 0; i < totalPixels; i += 1, p += 4) {
      luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    // 2. تمريران من التمويه للحصول على نصف قطر تفاصيل متوازن للصور عالية الدقة
    let blurred = separableBlur1D(luma, width, height);
    blurred = separableBlur1D(blurred, width, height);

    // 3. تطبيق الزيادة بالتساوي على القنوات الثلاث للحفاظ على دقة الألوان
    for (let i = 0, p = 0; i < totalPixels; i += 1, p += 4) {
      if (data[p + 3] === 0) continue;

      const diff = luma[i] - blurred[i];
      let delta = 0;

      if (Math.abs(diff) > threshold) {
        delta = diff * amount;
      }

      // تباين دقيق خفيف (Micro-Clarity)
      if (clarity > 0) {
        const normalized = luma[i] / 255;
        const sCurveShift = Math.sin(normalized * Math.PI * 2) * (-12 * clarity);
        delta += sCurveShift;
      }

      // تقييد الفارق لمنع الهالات الحادة حول الحواف
      if (delta > 48) delta = 48;
      else if (delta < -48) delta = -48;

      if (delta !== 0) {
        const r = data[p] + delta;
        const g = data[p + 1] + delta;
        const b = data[p + 2] + delta;

        data[p] = r < 0 ? 0 : r > 255 ? 255 : r;
        data[p + 1] = g < 0 ? 0 : g > 255 ? 255 : g;
        data[p + 2] = b < 0 ? 0 : b > 255 ? 255 : b;
      }
    }
  }

  /**
   * تحويل اللوح النهائي إلى Blob بالصيغة المختارة
   * @param {HTMLCanvasElement} canvas
   * @param {string} targetMime
   * @returns {Promise<Blob>}
   */
  function encodeFinalBlob(canvas, targetMime) {
    let exportCanvas = canvas;

    // تعبئة الخلفية الشفافة بالأبيض عند الحفظ بصيغة JPG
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

  // ----------------- 6. خط أنابيب المعالجة الكامل -----------------

  /**
   * تنفيذ مراحل رفع الجودة والمقارنة الفورية
   */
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

      // المرحلة 1: تجهيز الصورة الأصلية وتنظيف التشويش قبل التكبير
      updateProgress(15, 'المرحلة 1/4: تحليل الصورة وتنظيف التشويش...');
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

      // المرحلة 2: التكبير التدريجي متعدد المراحل
      updateProgress(45, `المرحلة 2/4: التكبير التدريجي إلى ${target.width}×${target.height}...`);
      await yieldToBrowser();

      const upscaledCanvas = await progressiveUpscaleCanvas(
        sourceCanvas,
        target.width,
        target.height
      );
      sourceCanvas.width = 0;
      sourceCanvas.height = 0;

      // المرحلة 3: تحسين الحدة والتفاصيل على قناة الإضاءة
      updateProgress(75, 'المرحلة 3/4: إبراز الحدة وتحسين وضوح التفاصيل...');
      await yieldToBrowser();

      const upCtx = upscaledCanvas.getContext('2d');
      const finalImageData = upCtx.getImageData(0, 0, upscaledCanvas.width, upscaledCanvas.height);
      applyLuminanceSharpen(finalImageData, sharpness, presetConfig);
      upCtx.putImageData(finalImageData, 0, 0);

      // المرحلة 4: ترميز الصورة النهائية وتحديث عارض المقارنة
      updateProgress(92, 'المرحلة 4/4: تجهيز الملف النهائي للمعاينة والتحميل...');
      await yieldToBrowser();

      const blob = await encodeFinalBlob(upscaledCanvas, targetMime);
      upscaledCanvas.width = 0;
      upscaledCanvas.height = 0;

      revokeResultUrl();
      state.resultBlob = blob;
      state.resultUrl = URL.createObjectURL(blob);
      state.resultWidth = target.width;
      state.resultHeight = target.height;
      state.resultMime = targetMime;

      // تحديث واجهة المقارنة قبل وبعد
      compareStage.style.setProperty('--aspect-ratio', `${target.width} / ${target.height}`);
      compareStage.style.setProperty('--pos', '50%');
      compareSlider.value = '50';

      beforeImage.src = state.originalUrl;
      afterImage.src = state.resultUrl;
      afterBadgeLabel.textContent = `بعد (${target.label} محسّنة)`;

      originalPreviewBox.hidden = true;
      compareSection.hidden = false;
      downloadBtn.hidden = false;
      upscaleBtn.textContent = 'إعادة المعالجة بالإعدادات الجديدة';

      updateProgress(100, 'اكتملت المعالجة بنجاح!');
      renderDimensionsBar();

      if (target.alreadyTarget) {
        showToast('الصورة بدقة عالية بالفعل — تم تحسين حدتها وتفاصيلها بنجاح.', 'success');
      } else if (target.wasCapped) {
        showToast(
          `تم رفع الجودة مع ضبط الضلع الأكبر عند ${MAX_OUTPUT_DIM} بكسل لحماية أداء المتصفح.`,
          'info'
        );
      } else {
        showToast('تم رفع جودة الصورة إلى الدقة المستهدفة بنجاح!', 'success');
      }

      setTimeout(() => {
        if (!state.isProcessing) {
          progressBox.hidden = true;
        }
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

  /**
   * استقبال صورة جديدة وتجهيز مساحة العمل
   * @param {File[]} validFiles
   */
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
      upscaleBtn.textContent = 'رفع الجودة إلى 4K الآن';

      dropZone.hidden = true;
      workspaceArea.hidden = false;
      renderDimensionsBar();
    } catch (_error) {
      resetWorkspace();
      showToast('تعذر فتح هذه الصورة، تأكد من أنها ملف صورة سليم.', 'warning');
    }
  }

  // ----------------- 7. ربط الأحداث -----------------

  // تفعيل منطقة السحب والإفلات المشتركة لصورة واحدة
  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: SUPPORTED_INPUT_TYPES,
    onFiles: handleFileSelected,
    onInvalidFiles: () => {
      showToast('صيغة الملف غير مدعومة. يرجى اختيار صورة JPG أو PNG أو WebP.', 'warning');
    },
  });

  // تحديث مؤشرات الحدة والتشويش مباشرة
  sharpnessRange.addEventListener('input', () => {
    sharpnessValue.textContent = `${sharpnessRange.value}%`;
  });

  denoiseRange.addEventListener('input', () => {
    denoiseValue.textContent = `${denoiseRange.value}%`;
  });

  // تطبيق القيم الافتراضية لنمط التحسين المختار تلقائياً
  presetSelect.addEventListener('change', () => {
    const preset = PRESETS[presetSelect.value];
    if (!preset) return;
    sharpnessRange.value = String(preset.sharpness);
    sharpnessValue.textContent = `${preset.sharpness}%`;
    denoiseRange.value = String(preset.denoise);
    denoiseValue.textContent = `${preset.denoise}%`;
  });

  // تحديث الأبعاد المتوقعة فور تغيير الدقة المستهدفة
  scaleSelect.addEventListener('change', renderDimensionsBar);

  // تحريك مؤشر المقارنة التفاعلية قبل وبعد
  compareSlider.addEventListener('input', () => {
    compareStage.style.setProperty('--pos', `${compareSlider.value}%`);
  });

  // أزرار المعالجة والتحميل وإعادة التعيين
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

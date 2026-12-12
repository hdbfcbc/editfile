'use strict';

/* ==========================================================================
   أدواتي السريعة - أداة ضغط وتصغير الصور (tools/compress-image.js)
   تعتمد على HTML5 Canvas للمعالجة المحلية بالكامل داخل المتصفح،
   وتستخدم الدوال المشتركة من js/shared.js ومكتبة JSZip لتصدير ملف ZIP.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. الثوابت وإعدادات الأداة -----------------
  const SUPPORTED_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const DEBOUNCE_DELAY_MS = 200;

  // ----------------- 2. عناصر واجهة المستخدم (DOM) -----------------
  const qualityRange = document.getElementById('qualityRange');
  const qualityValue = document.getElementById('qualityValue');
  const qualityHint = document.getElementById('qualityHint');
  const formatSelect = document.getElementById('formatSelect');
  const pngFormatNote = document.getElementById('pngFormatNote');

  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');

  const resultsHeader = document.getElementById('resultsHeader');
  const summaryStats = document.getElementById('summaryStats');
  const downloadAllBtn = document.getElementById('downloadAllBtn');
  const clearAllBtn = document.getElementById('clearAllBtn');
  const resultsGrid = document.getElementById('resultsGrid');

  // ----------------- 3. حالة الأداة -----------------
  /** @type {Array<Object>} قائمة الصور قيد المعالجة أو المكتملة */
  let imageItems = [];
  let nextItemId = 1;
  let recompressTimer = null;

  // ----------------- 4. دوال مساعدة خاصة بالأداة -----------------

  /**
   * إرجاع وصف مناسب لنسبة الجودة المختارة
   * @param {number} qualityPercent
   * @returns {string}
   */
  function getQualityDescription(qualityPercent) {
    if (qualityPercent >= 90) return 'جودة فائقة (حجم أكبر)';
    if (qualityPercent >= 75) return 'توازن مثالي بين الجودة والحجم';
    if (qualityPercent >= 50) return 'ضغط قوي ومناسب للويب';
    return 'أقصى تصغير للحجم';
  }

  /**
   * تحديد امتداد الملف الناتج بناءً على نوع MIME
   * @param {string} mimeType
   * @returns {string}
   */
  function getExtensionFromMime(mimeType) {
    switch (mimeType) {
      case 'image/jpeg':
        return 'jpg';
      case 'image/webp':
        return 'webp';
      case 'image/png':
      default:
        return 'png';
    }
  }

  /**
   * إنشاء اسم الملف المضغوط مع تحديث الامتداد عند تغيير الصيغة
   * @param {string} originalName
   * @param {string} targetMime
   * @returns {string}
   */
  function buildOutputFilename(originalName, targetMime) {
    const dotIndex = originalName.lastIndexOf('.');
    const baseName = dotIndex > 0 ? originalName.slice(0, dotIndex) : originalName;
    const ext = getExtensionFromMime(targetMime);
    return `${baseName}-compressed.${ext}`;
  }

  /**
   * إظهار أو إخفاء التلميح الإرشادي عند وجود صور PNG مع خيار "نفس الصيغة"
   */
  function updatePngHintVisibility() {
    const hasPng = imageItems.some((item) => item.file.type === 'image/png');
    pngFormatNote.hidden = !(hasPng && formatSelect.value === 'original');
  }

  /**
   * تحرير روابط الذاكرة المؤقتة (Object URL) لتفادي تسرب الذاكرة
   * @param {Object} item
   */
  function revokeItemUrl(item) {
    if (item.compressedUrl) {
      URL.revokeObjectURL(item.compressedUrl);
      item.compressedUrl = null;
    }
  }

  // ----------------- 5. المنطق الأساسي لضغط الصور على Canvas -----------------

  /**
   * تحميل ملف الصورة تمهيداً لرسمه على Canvas
   * @param {File} file
   * @returns {Promise<{source: ImageBitmap|HTMLImageElement, width: number, height: number, cleanup: Function}>}
   */
  async function loadImageForCanvas(file) {
    if (typeof createImageBitmap === 'function') {
      try {
        const bitmap = await createImageBitmap(file);
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => bitmap.close(),
        };
      } catch (_err) {
        // التراجع إلى تحميل HTMLImageElement عند عدم توفر أو فشل createImageBitmap
      }
    }

    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        resolve({
          source: img,
          width: img.naturalWidth,
          height: img.naturalHeight,
          cleanup: () => URL.revokeObjectURL(url),
        });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('تعذر قراءة ملف الصورة'));
      };
      img.src = url;
    });
  }

  /**
   * تحويل Canvas إلى Blob بشكل غير متزامن
   * @param {HTMLCanvasElement} canvas
   * @param {string} mimeType
   * @param {number} qualityRatio قيمة بين 0.1 و 1.0
   * @returns {Promise<Blob>}
   */
  function canvasToBlobAsync(canvas, mimeType, qualityRatio) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('تعذر توليد الصورة المضغوطة'));
          }
        },
        mimeType,
        qualityRatio
      );
    });
  }

  /**
   * ضغط صورة واحدة محلياً داخل المتصفح
   * @param {File} file
   * @param {number} qualityPercent
   * @param {string} formatSetting 'original' | 'image/jpeg' | 'image/webp'
   * @returns {Promise<{blob: Blob, mime: string, note: string}>}
   */
  async function compressSingleImage(file, qualityPercent, formatSetting) {
    const targetMime = formatSetting === 'original' ? file.type : formatSetting;
    const loaded = await loadImageForCanvas(file);

    try {
      const canvas = document.createElement('canvas');
      canvas.width = loaded.width;
      canvas.height = loaded.height;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('سياق الرسم غير متاح في المتصفح');
      }

      // تعبئة الخلفية بالأبيض عند التحويل إلى JPG حتى لا تظهر الشفافية باللون الأسود
      if (targetMime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      ctx.drawImage(loaded.source, 0, 0, canvas.width, canvas.height);

      const qualityRatio = Math.min(1, Math.max(0.1, qualityPercent / 100));
      const generatedBlob = await canvasToBlobAsync(canvas, targetMime, qualityRatio);

      // حماية ذكية: عند البقاء على نفس الصيغة دون توفير في الحجم نحتفظ بالملف الأصلي
      if (formatSetting === 'original' && generatedBlob.size >= file.size) {
        const noteText =
          file.type === 'image/png'
            ? 'PNG غير فاقدة للبيانات — جرّب التحويل إلى WebP لتصغير أكبر'
            : 'الصورة مضغوطة بالفعل بهذه الجودة';

        return {
          blob: file,
          mime: file.type,
          note: noteText,
        };
      }

      return {
        blob: generatedBlob,
        mime: targetMime,
        note: '',
      };
    } finally {
      loaded.cleanup();
    }
  }

  /**
   * معالجة عنصر صورة واحد وتحديث بياناته
   * @param {Object} item
   */
  async function processItem(item) {
    const qualityPercent = Number(qualityRange.value);
    const formatSetting = formatSelect.value;

    try {
      const result = await compressSingleImage(item.file, qualityPercent, formatSetting);
      revokeItemUrl(item);

      item.compressedBlob = result.blob;
      item.compressedUrl = URL.createObjectURL(result.blob);
      item.outputMime = result.mime;
      item.outputName = buildOutputFilename(item.file.name, result.mime);
      item.note = result.note;
      item.status = 'done';
    } catch (_error) {
      item.status = 'error';
      item.note = 'تعذر ضغط هذه الصورة، تأكد من سلامة الملف.';
    }
  }

  /**
   * إعادة ضغط جميع الصور الحالية عند تعديل شريط الجودة أو صيغة الحفظ
   */
  async function recompressAllItems() {
    if (imageItems.length === 0) return;
    await Promise.all(imageItems.map((item) => processItem(item)));
    updatePngHintVisibility();
    renderResults();
  }

  /**
   * استقبال الصور الصالحة من منطقة السحب والإفلات المشتركة وبدء ضغطها
   * @param {File[]} validFiles
   */
  async function handleValidFiles(validFiles) {
    const newItems = validFiles.map((file) => ({
      id: nextItemId++,
      file,
      compressedBlob: null,
      compressedUrl: null,
      outputMime: file.type,
      outputName: buildOutputFilename(file.name, file.type),
      note: '',
      status: 'processing',
    }));

    imageItems = [...imageItems, ...newItems];
    updatePngHintVisibility();
    renderResults();

    await Promise.all(newItems.map((item) => processItem(item)));
    renderResults();
  }

  // ----------------- 6. عرض البطاقات والإحصائيات -----------------

  /**
   * تحديث شريط الملخص الإجمالي وشبكة بطاقات الصور
   */
  function renderResults() {
    const hasItems = imageItems.length > 0;
    resultsHeader.hidden = !hasItems;
    resultsGrid.innerHTML = '';

    if (!hasItems) {
      summaryStats.innerHTML = '';
      return;
    }

    let totalOriginal = 0;
    let totalCompressed = 0;
    let readyCount = 0;

    for (const item of imageItems) {
      if (item.status === 'done' && item.compressedBlob) {
        totalOriginal += item.file.size;
        totalCompressed += item.compressedBlob.size;
        readyCount += 1;
      }
    }

    const totalSavedBytes = totalOriginal - totalCompressed;
    const totalSavedPercent =
      totalOriginal > 0 ? Math.round((totalSavedBytes / totalOriginal) * 100) : 0;

    summaryStats.innerHTML = '';

    const countPill = document.createElement('span');
    countPill.className = 'summary-stats__pill';
    countPill.textContent = `عدد الصور: ${imageItems.length}`;
    summaryStats.appendChild(countPill);

    if (readyCount > 0) {
      const sizePill = document.createElement('span');
      sizePill.className = 'summary-stats__pill';
      sizePill.textContent = `${formatBytes(totalOriginal)} ← ${formatBytes(totalCompressed)}`;
      summaryStats.appendChild(sizePill);

      if (totalSavedPercent > 0) {
        const savingsPill = document.createElement('span');
        savingsPill.className = 'summary-stats__pill summary-stats__savings';
        savingsPill.textContent = `إجمالي التوفير: ${totalSavedPercent}%`;
        summaryStats.appendChild(savingsPill);
      }
    }

    downloadAllBtn.disabled = readyCount === 0;

    const fragment = document.createDocumentFragment();
    for (const item of imageItems) {
      fragment.appendChild(createImageCard(item));
    }
    resultsGrid.appendChild(fragment);
  }

  /**
   * بناء بطاقة معاينة واحدة لصورة مضغوطة
   * @param {Object} item
   * @returns {HTMLElement}
   */
  function createImageCard(item) {
    const card = document.createElement('article');
    card.className = 'image-card';

    // حاوية المعاينة العلوية
    const preview = document.createElement('div');
    preview.className = 'image-card__preview';

    const img = document.createElement('img');
    img.className = 'image-card__img';
    img.alt = item.file.name;
    img.loading = 'lazy';
    if (item.compressedUrl) {
      img.src = item.compressedUrl;
    }

    const formatBadge = document.createElement('span');
    formatBadge.className = 'image-card__format';
    formatBadge.textContent = getExtensionFromMime(item.outputMime).toUpperCase();

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'image-card__remove';
    removeBtn.title = 'إزالة الصورة';
    removeBtn.setAttribute('aria-label', `إزالة ${item.file.name}`);
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => removeSingleItem(item.id));

    preview.append(img, formatBadge, removeBtn);

    // تفاصيل الحجم ونسبة التوفير
    const body = document.createElement('div');
    body.className = 'image-card__body';

    const nameHeading = document.createElement('h3');
    nameHeading.className = 'image-card__name';
    nameHeading.title = item.file.name;
    nameHeading.textContent = item.file.name;

    const statsBox = document.createElement('div');
    statsBox.className = 'image-card__stats';

    const originalRow = document.createElement('div');
    originalRow.className = 'stat-row';
    const originalLabel = document.createElement('span');
    originalLabel.className = 'stat-row__label';
    originalLabel.textContent = 'الحجم الأصلي:';
    const originalVal = document.createElement('span');
    originalVal.className = 'stat-row__value';
    originalVal.dir = 'ltr';
    originalVal.textContent = formatBytes(item.file.size);
    originalRow.append(originalLabel, originalVal);

    const compressedRow = document.createElement('div');
    compressedRow.className = 'stat-row';
    const compressedLabel = document.createElement('span');
    compressedLabel.className = 'stat-row__label';
    compressedLabel.textContent = 'بعد الضغط:';
    const compressedVal = document.createElement('span');
    compressedVal.className = 'stat-row__value';
    compressedVal.dir = 'ltr';

    if (item.status === 'processing') {
      compressedVal.textContent = 'جاري الضغط...';
    } else if (item.status === 'error') {
      compressedVal.textContent = 'تعذرت المعالجة';
    } else {
      compressedVal.textContent = formatBytes(item.compressedBlob.size);
    }
    compressedRow.append(compressedLabel, compressedVal);

    statsBox.append(originalRow, compressedRow);

    // شارة نسبة التوفير باللون الأخضر
    const savingsBadge = document.createElement('span');
    if (item.status === 'done' && item.compressedBlob) {
      const savedBytes = item.file.size - item.compressedBlob.size;
      const savedPercent = Math.round((savedBytes / item.file.size) * 100);

      if (savedPercent > 0) {
        savingsBadge.className = 'savings-badge savings-badge--positive';
        savingsBadge.textContent = `توفير ${savedPercent}% (${formatBytes(savedBytes)})`;
      } else if (savedPercent === 0) {
        savingsBadge.className = 'savings-badge savings-badge--neutral';
        savingsBadge.textContent = 'نفس الحجم الأصلي (0%)';
      } else {
        savingsBadge.className = 'savings-badge savings-badge--neutral';
        savingsBadge.textContent = `أكبر بـ ${Math.abs(savedPercent)}% بعد التحويل`;
      }
    } else {
      savingsBadge.className = 'savings-badge savings-badge--neutral';
      savingsBadge.textContent = item.status === 'processing' ? 'قيد المعالجة...' : 'حدث خطأ';
    }

    body.append(nameHeading, statsBox, savingsBadge);

    if (item.note) {
      const noteEl = document.createElement('p');
      noteEl.className = 'image-card__note';
      noteEl.textContent = item.note;
      body.appendChild(noteEl);
    }

    // زر التحميل الفردي
    const downloadBtn = document.createElement('button');
    downloadBtn.type = 'button';
    downloadBtn.className = 'image-card__download';
    downloadBtn.disabled = item.status !== 'done' || !item.compressedUrl;
    downloadBtn.innerHTML = `
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
        <polyline points="7 10 12 15 17 10"></polyline>
        <line x1="12" y1="15" x2="12" y2="3"></line>
      </svg>
      <span>تحميل الصورة</span>
    `;
    downloadBtn.addEventListener('click', () => triggerDownload(item.compressedUrl, item.outputName));

    body.appendChild(downloadBtn);
    card.append(preview, body);
    return card;
  }

  // ----------------- 7. الحذف وتصدير ZIP عبر JSZip -----------------

  /**
   * إزالة صورة محددة من القائمة
   * @param {number} itemId
   */
  function removeSingleItem(itemId) {
    const target = imageItems.find((item) => item.id === itemId);
    if (target) {
      revokeItemUrl(target);
    }
    imageItems = imageItems.filter((item) => item.id !== itemId);
    updatePngHintVisibility();
    renderResults();
  }

  /**
   * مسح جميع الصور وتحرير الذاكرة
   */
  function clearAllItems() {
    for (const item of imageItems) {
      revokeItemUrl(item);
    }
    imageItems = [];
    updatePngHintVisibility();
    renderResults();
  }

  /**
   * تجميع كل الصور المضغوطة وتحميلها كملف ZIP واحد باستخدام مكتبة JSZip
   */
  async function downloadAllAsZip() {
    const readyItems = imageItems.filter(
      (item) => item.status === 'done' && item.compressedBlob
    );
    if (readyItems.length === 0) return;

    if (typeof JSZip === 'undefined') {
      showToast(
        'تعذر تحميل مكتبة JSZip. تأكد من اتصالك بالإنترنت أو حمّل كل صورة على حدة.',
        'warning'
      );
      return;
    }

    const originalHtml = downloadAllBtn.innerHTML;
    downloadAllBtn.disabled = true;
    downloadAllBtn.textContent = 'جاري تجهيز ملف ZIP...';

    try {
      const zip = new JSZip();
      const usedNames = new Map();

      for (const item of readyItems) {
        let fileName = item.outputName;
        // منع تعارض أسماء الملفات داخل الأرشيف
        if (usedNames.has(fileName)) {
          const count = usedNames.get(fileName) + 1;
          usedNames.set(fileName, count);
          const dotIdx = fileName.lastIndexOf('.');
          fileName =
            dotIdx > 0
              ? `${fileName.slice(0, dotIdx)} (${count})${fileName.slice(dotIdx)}`
              : `${fileName} (${count})`;
        } else {
          usedNames.set(fileName, 1);
        }

        zip.file(fileName, item.compressedBlob);
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const zipUrl = URL.createObjectURL(zipBlob);
      triggerDownload(zipUrl, 'editfileos-compressed-images.zip');

      setTimeout(() => URL.revokeObjectURL(zipUrl), 1000);
      showToast('تم تجهيز وتحميل ملف ZIP بنجاح.', 'success');
    } catch (_error) {
      showToast('حدث خطأ أثناء إنشاء ملف ZIP. يرجى المحاولة مرة أخرى.', 'warning');
    } finally {
      downloadAllBtn.innerHTML = originalHtml;
      downloadAllBtn.disabled = false;
    }
  }

  // ----------------- 8. ربط الأحداث وتهيئة منطقة السحب والإفلات -----------------

  // تفعيل منطقة السحب والإفلات باستخدام الدالة المشتركة في js/shared.js
  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: SUPPORTED_INPUT_TYPES,
    onFiles: handleValidFiles,
    onInvalidFiles: (rejectedCount) => {
      showToast(
        `تم تجاهل ${rejectedCount} ملف غير مدعوم. الصيغ المدعومة هي JPG و PNG و WebP.`,
        'warning'
      );
    },
  });

  // تحديث شريط الجودة وإعادة الضغط بتأخير بسيط (Debounce)
  qualityRange.addEventListener('input', () => {
    const val = Number(qualityRange.value);
    qualityValue.textContent = `${val}%`;
    qualityHint.textContent = getQualityDescription(val);

    clearTimeout(recompressTimer);
    recompressTimer = setTimeout(() => {
      recompressAllItems();
    }, DEBOUNCE_DELAY_MS);
  });

  // إعادة الضغط مباشرة عند تغيير صيغة الحفظ
  formatSelect.addEventListener('change', () => {
    updatePngHintVisibility();
    recompressAllItems();
  });

  // أزرار التحميل الجماعي ومسح الكل
  downloadAllBtn.addEventListener('click', downloadAllAsZip);
  clearAllBtn.addEventListener('click', clearAllItems);
});

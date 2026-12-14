'use strict';

/* ==========================================================================
   EditFileOS - Image Compressor Tool (tools/compress-image.js)
   Uses HTML5 Canvas for 100% local in-browser image compression,
   shared helpers from js/shared.js, and JSZip for batch ZIP downloads.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. Constants & Settings -----------------
  const SUPPORTED_INPUT_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
  const DEBOUNCE_DELAY_MS = 200;

  // ----------------- 2. DOM Elements -----------------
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

  // ----------------- 3. Tool State -----------------
  /** @type {Array<Object>} List of queued or compressed images */
  let imageItems = [];
  let nextItemId = 1;
  let recompressTimer = null;

  // ----------------- 4. Helper Functions -----------------

  /**
   * Return a friendly label describing the selected quality percentage.
   * @param {number} qualityPercent
   * @returns {string}
   */
  function getQualityDescription(qualityPercent) {
    if (qualityPercent >= 90) return 'Ultra high quality (larger file)';
    if (qualityPercent >= 75) return 'Ideal balance of quality & size';
    if (qualityPercent >= 50) return 'Strong compression for web';
    return 'Maximum size reduction';
  }

  /**
   * Resolve file extension from output MIME type.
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
   * Build output filename with updated extension when format changes.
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
   * Toggle informational hint when PNG images are processed with "Keep Original Format".
   */
  function updatePngHintVisibility() {
    const hasPng = imageItems.some((item) => item.file.type === 'image/png');
    pngFormatNote.hidden = !(hasPng && formatSelect.value === 'original');
  }

  /**
   * Revoke temporary Blob Object URLs to prevent memory leaks.
   * @param {Object} item
   */
  function revokeItemUrl(item) {
    if (item.compressedUrl) {
      URL.revokeObjectURL(item.compressedUrl);
      item.compressedUrl = null;
    }
  }

  // ----------------- 5. Canvas Compression Core -----------------

  /**
   * Decode an image file into a drawable Canvas source.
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
        // Fallback to HTMLImageElement if createImageBitmap fails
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
        reject(new Error('Could not decode image file'));
      };
      img.src = url;
    });
  }

  /**
   * Encode an HTMLCanvasElement to a Blob asynchronously.
   * @param {HTMLCanvasElement} canvas
   * @param {string} mimeType
   * @param {number} qualityRatio Value between 0.1 and 1.0
   * @returns {Promise<Blob>}
   */
  function canvasToBlobAsync(canvas, mimeType, qualityRatio) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob);
          } else {
            reject(new Error('Could not generate compressed image'));
          }
        },
        mimeType,
        qualityRatio
      );
    });
  }

  /**
   * Compress a single image locally inside the browser.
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
        throw new Error('2D drawing context is unavailable');
      }

      // Fill background with white when exporting JPG to prevent black transparent regions
      if (targetMime === 'image/jpeg') {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      }

      ctx.drawImage(loaded.source, 0, 0, canvas.width, canvas.height);

      const qualityRatio = Math.min(1, Math.max(0.1, qualityPercent / 100));
      const generatedBlob = await canvasToBlobAsync(canvas, targetMime, qualityRatio);

      // Keep original file if keeping format did not reduce size
      if (formatSetting === 'original' && generatedBlob.size >= file.size) {
        const noteText =
          file.type === 'image/png'
            ? 'PNG is lossless — switch format to WebP for stronger savings'
            : 'Already well-optimized at this quality level';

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
   * Compress one item and update its state fields.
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
      item.note = 'Could not compress this image; ensure the file is valid.';
    }
  }

  /**
   * Re-compress all images when quality slider or output format changes.
   */
  async function recompressAllItems() {
    if (imageItems.length === 0) return;
    await Promise.all(imageItems.map((item) => processItem(item)));
    updatePngHintVisibility();
    renderResults();
  }

  /**
   * Handle accepted images from the drop zone and start compressing them.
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

  // ----------------- 6. Render Preview Cards & Summary -----------------

  /**
   * Render summary bar and preview grid.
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
    countPill.textContent = `Images: ${imageItems.length}`;
    summaryStats.appendChild(countPill);

    if (readyCount > 0) {
      const sizePill = document.createElement('span');
      sizePill.className = 'summary-stats__pill';
      sizePill.textContent = `${formatBytes(totalOriginal)} → ${formatBytes(totalCompressed)}`;
      summaryStats.appendChild(sizePill);

      if (totalSavedPercent > 0) {
        const savingsPill = document.createElement('span');
        savingsPill.className = 'summary-stats__pill summary-stats__savings';
        savingsPill.textContent = `Total Saved: ${totalSavedPercent}%`;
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
   * Build one compressed image result card.
   * @param {Object} item
   * @returns {HTMLElement}
   */
  function createImageCard(item) {
    const card = document.createElement('article');
    card.className = 'image-card';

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
    removeBtn.title = 'Remove Image';
    removeBtn.setAttribute('aria-label', `Remove ${item.file.name}`);
    removeBtn.textContent = '×';
    removeBtn.addEventListener('click', () => removeSingleItem(item.id));

    preview.append(img, formatBadge, removeBtn);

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
    originalLabel.textContent = 'Original size:';
    const originalVal = document.createElement('span');
    originalVal.className = 'stat-row__value';
    originalVal.dir = 'ltr';
    originalVal.textContent = formatBytes(item.file.size);
    originalRow.append(originalLabel, originalVal);

    const compressedRow = document.createElement('div');
    compressedRow.className = 'stat-row';
    const compressedLabel = document.createElement('span');
    compressedLabel.className = 'stat-row__label';
    compressedLabel.textContent = 'Compressed:';
    const compressedVal = document.createElement('span');
    compressedVal.className = 'stat-row__value';
    compressedVal.dir = 'ltr';

    if (item.status === 'processing') {
      compressedVal.textContent = 'Compressing...';
    } else if (item.status === 'error') {
      compressedVal.textContent = 'Failed';
    } else {
      compressedVal.textContent = formatBytes(item.compressedBlob.size);
    }
    compressedRow.append(compressedLabel, compressedVal);

    statsBox.append(originalRow, compressedRow);

    const savingsBadge = document.createElement('span');
    if (item.status === 'done' && item.compressedBlob) {
      const savedBytes = item.file.size - item.compressedBlob.size;
      const savedPercent = Math.round((savedBytes / item.file.size) * 100);

      if (savedPercent > 0) {
        savingsBadge.className = 'savings-badge savings-badge--positive';
        savingsBadge.textContent = `Saved ${savedPercent}% (${formatBytes(savedBytes)})`;
      } else if (savedPercent === 0) {
        savingsBadge.className = 'savings-badge savings-badge--neutral';
        savingsBadge.textContent = 'Same as original (0%)';
      } else {
        savingsBadge.className = 'savings-badge savings-badge--neutral';
        savingsBadge.textContent = `${Math.abs(savedPercent)}% larger after conversion`;
      }
    } else {
      savingsBadge.className = 'savings-badge savings-badge--neutral';
      savingsBadge.textContent = item.status === 'processing' ? 'Processing...' : 'Error';
    }

    body.append(nameHeading, statsBox, savingsBadge);

    if (item.note) {
      const noteEl = document.createElement('p');
      noteEl.className = 'image-card__note';
      noteEl.textContent = item.note;
      body.appendChild(noteEl);
    }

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
      <span>Download Image</span>
    `;
    downloadBtn.addEventListener('click', () => triggerDownload(item.compressedUrl, item.outputName));

    body.appendChild(downloadBtn);
    card.append(preview, body);
    return card;
  }

  // ----------------- 7. Remove & ZIP Export via JSZip -----------------

  function removeSingleItem(itemId) {
    const target = imageItems.find((item) => item.id === itemId);
    if (target) {
      revokeItemUrl(target);
    }
    imageItems = imageItems.filter((item) => item.id !== itemId);
    updatePngHintVisibility();
    renderResults();
  }

  function clearAllItems() {
    for (const item of imageItems) {
      revokeItemUrl(item);
    }
    imageItems = [];
    updatePngHintVisibility();
    renderResults();
  }

  async function downloadAllAsZip() {
    const readyItems = imageItems.filter(
      (item) => item.status === 'done' && item.compressedBlob
    );
    if (readyItems.length === 0) return;

    if (typeof JSZip === 'undefined') {
      showToast(
        'Could not load JSZip. Check your connection or download images individually.',
        'warning'
      );
      return;
    }

    const originalHtml = downloadAllBtn.innerHTML;
    downloadAllBtn.disabled = true;
    downloadAllBtn.textContent = 'Building ZIP archive...';

    try {
      const zip = new JSZip();
      const usedNames = new Map();

      for (const item of readyItems) {
        let fileName = item.outputName;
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
      showToast('ZIP archive created and downloaded successfully.', 'success');
    } catch (_error) {
      showToast('An error occurred while generating the ZIP file. Please retry.', 'warning');
    } finally {
      downloadAllBtn.innerHTML = originalHtml;
      downloadAllBtn.disabled = false;
    }
  }

  // ----------------- 8. Event Listeners -----------------

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: SUPPORTED_INPUT_TYPES,
    onFiles: handleValidFiles,
    onInvalidFiles: (rejectedCount) => {
      showToast(
        `Ignored ${rejectedCount} unsupported file(s). Supported formats are JPG, PNG, and WebP.`,
        'warning'
      );
    },
  });

  qualityRange.addEventListener('input', () => {
    const val = Number(qualityRange.value);
    qualityValue.textContent = `${val}%`;
    qualityHint.textContent = getQualityDescription(val);

    clearTimeout(recompressTimer);
    recompressTimer = setTimeout(() => {
      recompressAllItems();
    }, DEBOUNCE_DELAY_MS);
  });

  formatSelect.addEventListener('change', () => {
    updatePngHintVisibility();
    recompressAllItems();
  });

  downloadAllBtn.addEventListener('click', downloadAllAsZip);
  clearAllBtn.addEventListener('click', clearAllItems);
});

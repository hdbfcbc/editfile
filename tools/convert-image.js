/**
 * tools/convert-image.js
 * Client-side Resize & Format Conversion tool (JPG, PNG, WebP) powered by Canvas API and JSZip.
 */

(() => {
  'use strict';

  const {
    setupDropZone,
    formatBytes,
    triggerDownload,
    showToast,
  } = window.AppShared;

  // DOM elements
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const controlsPanel = document.getElementById('controlsPanel');
  const outputFormatSelect = document.getElementById('outputFormatSelect');
  const qualityRange = document.getElementById('qualityRange');
  const qualityValue = document.getElementById('qualityValue');
  const qualityHint = document.getElementById('qualityHint');
  const widthInput = document.getElementById('widthInput');
  const heightInput = document.getElementById('heightInput');
  const lockRatioBtn = document.getElementById('lockRatioBtn');
  const addMoreBtn = document.getElementById('addMoreBtn');
  const applyConvertBtn = document.getElementById('applyConvertBtn');
  const downloadZipBtn = document.getElementById('downloadZipBtn');
  const clearAllBtn = document.getElementById('clearAllBtn');
  const summaryBar = document.getElementById('summaryBar');
  const totalImagesCount = document.getElementById('totalImagesCount');
  const totalOriginalSize = document.getElementById('totalOriginalSize');
  const totalNewSize = document.getElementById('totalNewSize');
  const resultsGrid = document.getElementById('resultsGrid');

  // Tool state
  const state = {
    /** @type {Array<{id: string, file: File, img: HTMLImageElement, origW: number, origH: number, outBlob: Blob|null, outUrl: string|null, outW: number, outH: number, outName: string}>} */
    items: [],
    lockRatio: true,
    refAspect: 1,
    idSeq: 0,
    isProcessing: false,
  };

  function revokeItemOutUrl(item) {
    if (item.outUrl) {
      URL.revokeObjectURL(item.outUrl);
      item.outUrl = null;
    }
  }

  function clearAllItemUrls() {
    state.items.forEach(revokeItemOutUrl);
  }

  function getOutputExt(mimeType) {
    if (mimeType === 'image/jpeg') return 'jpg';
    if (mimeType === 'image/png') return 'png';
    return 'webp';
  }

  function updateQualityUI() {
    const isPng = outputFormatSelect.value === 'image/png';
    qualityRange.disabled = isPng;
    if (isPng) {
      qualityValue.textContent = '100% (PNG)';
      qualityHint.textContent = 'PNG is lossless';
    } else {
      qualityValue.textContent = `${qualityRange.value}%`;
      qualityHint.textContent = `${qualityRange.value}% (Recommended)`;
    }
  }

  /**
   * Load an image file to inspect its natural pixel dimensions.
   */
  function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const tempUrl = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(tempUrl);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(tempUrl);
        reject(new Error(`Could not decode image: ${file.name}`));
      };
      img.src = tempUrl;
    });
  }

  /**
   * Compute target dimensions per image while preserving aspect ratio in batch mode.
   */
  function computeTargetSize(origW, origH, requestedW, requestedH, lockRatio) {
    const hasW = Number.isFinite(requestedW) && requestedW > 0;
    const hasH = Number.isFinite(requestedH) && requestedH > 0;

    if (!hasW && !hasH) {
      return { width: origW, height: origH };
    }

    const aspect = origW / Math.max(1, origH);

    if (lockRatio) {
      if (hasW && !hasH) {
        return {
          width: Math.max(1, Math.round(requestedW)),
          height: Math.max(1, Math.round(requestedW / aspect)),
        };
      }
      if (!hasW && hasH) {
        return {
          width: Math.max(1, Math.round(requestedH * aspect)),
          height: Math.max(1, Math.round(requestedH)),
        };
      }
      if (state.items.length === 1) {
        return {
          width: Math.max(1, Math.round(requestedW)),
          height: Math.max(1, Math.round(requestedH)),
        };
      }
      // For multi-image batches with mixed orientations, use width & each image's own aspect
      return {
        width: Math.max(1, Math.round(requestedW)),
        height: Math.max(1, Math.round(requestedW / aspect)),
      };
    }

    return {
      width: hasW ? Math.max(1, Math.round(requestedW)) : origW,
      height: hasH ? Math.max(1, Math.round(requestedH)) : origH,
    };
  }

  /**
   * Resize and re-encode one image using Canvas API.
   */
  async function convertSingleItem(item, mimeType, quality, requestedW, requestedH) {
    const { width, height } = computeTargetSize(
      item.origW,
      item.origH,
      requestedW,
      requestedH,
      state.lockRatio
    );

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (mimeType === 'image/jpeg') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }

    ctx.drawImage(item.img, 0, 0, width, height);

    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Image conversion failed.'))),
        mimeType,
        mimeType === 'image/png' ? undefined : quality
      );
    });

    revokeItemOutUrl(item);
    const baseName = item.file.name.replace(/\.[^.]+$/, '') || 'image';
    const ext = getOutputExt(mimeType);

    item.outBlob = blob;
    item.outUrl = URL.createObjectURL(blob);
    item.outW = width;
    item.outH = height;
    item.outName = `${baseName}.${ext}`;
  }

  /**
   * Render converted image cards and total size statistics.
   */
  function renderResults() {
    resultsGrid.innerHTML = '';

    if (state.items.length === 0) {
      controlsPanel.hidden = true;
      summaryBar.hidden = true;
      dropZone.hidden = false;
      return;
    }

    dropZone.hidden = true;
    controlsPanel.hidden = false;
    summaryBar.hidden = false;

    let origSum = 0;
    let newSum = 0;
    let readyCount = 0;

    state.items.forEach((item) => {
      origSum += item.file.size;
      if (item.outBlob) {
        newSum += item.outBlob.size;
        readyCount += 1;
      }

      const card = document.createElement('article');
      card.className = 'image-card';

      const previewWrap = document.createElement('div');
      previewWrap.className = 'image-card__preview-wrap';

      const imgEl = document.createElement('img');
      imgEl.className = 'image-card__preview';
      imgEl.src = item.outUrl || '';
      imgEl.alt = item.outName || item.file.name;

      const formatBadge = document.createElement('span');
      formatBadge.className = 'image-card__format-badge';
      formatBadge.textContent = getOutputExt(outputFormatSelect.value).toUpperCase();

      previewWrap.appendChild(imgEl);
      previewWrap.appendChild(formatBadge);

      const body = document.createElement('div');
      body.className = 'image-card__body';

      const title = document.createElement('h3');
      title.className = 'image-card__name';
      title.textContent = item.outName || item.file.name;

      const dimsRow = document.createElement('div');
      dimsRow.className = 'image-card__stats';

      const dimsBadge = document.createElement('span');
      dimsBadge.className = 'dims-badge';
      dimsBadge.textContent = `${item.origW}×${item.origH} → ${item.outW}×${item.outH}`;

      const sizeText = document.createElement('span');
      sizeText.dir = 'ltr';
      sizeText.textContent = item.outBlob
        ? `${formatBytes(item.file.size)} → ${formatBytes(item.outBlob.size)}`
        : formatBytes(item.file.size);

      dimsRow.appendChild(dimsBadge);
      dimsRow.appendChild(sizeText);

      const actionsRow = document.createElement('div');
      actionsRow.style.display = 'flex';
      actionsRow.style.gap = '8px';

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'btn btn--secondary btn--full';
      dlBtn.textContent = 'Download Image';
      dlBtn.disabled = !item.outUrl;
      dlBtn.addEventListener('click', () => {
        if (item.outUrl) triggerDownload(item.outUrl, item.outName);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-btn icon-btn--danger';
      delBtn.title = 'Remove Image';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', () => {
        revokeItemOutUrl(item);
        state.items = state.items.filter((x) => x.id !== item.id);
        renderResults();
      });

      actionsRow.appendChild(dlBtn);
      actionsRow.appendChild(delBtn);

      body.appendChild(title);
      body.appendChild(dimsRow);
      body.appendChild(actionsRow);

      card.appendChild(previewWrap);
      card.appendChild(body);
      resultsGrid.appendChild(card);
    });

    totalImagesCount.textContent = String(state.items.length);
    totalOriginalSize.textContent = formatBytes(origSum);
    totalNewSize.textContent = formatBytes(newSum);
    downloadZipBtn.hidden = readyCount === 0;
  }

  /**
   * Process all loaded images with the current settings.
   */
  async function processAllItems() {
    if (state.items.length === 0 || state.isProcessing) return;

    state.isProcessing = true;
    applyConvertBtn.disabled = true;
    const prevLabel = applyConvertBtn.textContent;
    applyConvertBtn.textContent = 'Converting...';

    const mimeType = outputFormatSelect.value;
    const quality = Math.min(1, Math.max(0.1, Number(qualityRange.value) / 100));
    const reqW = widthInput.value.trim() ? Number(widthInput.value) : NaN;
    const reqH = heightInput.value.trim() ? Number(heightInput.value) : NaN;

    try {
      for (let i = 0; i < state.items.length; i += 1) {
        await convertSingleItem(state.items[i], mimeType, quality, reqW, reqH);
      }
      renderResults();
      showToast(`Converted ${state.items.length} image(s) with updated settings.`, 'success');
    } catch (error) {
      console.error('Convert images error:', error);
      showToast('An error occurred while converting one or more images.', 'warning');
    } finally {
      state.isProcessing = false;
      applyConvertBtn.disabled = false;
      applyConvertBtn.textContent = prevLabel;
    }
  }

  /**
   * Load uploaded images and trigger initial conversion.
   */
  async function handleFiles(files) {
    const valid = files.filter((f) => f.type.startsWith('image/'));
    if (valid.length === 0) {
      showToast('Please select valid image files (JPG, PNG, WebP).', 'warning');
      return;
    }

    const hadItems = state.items.length > 0;
    for (let i = 0; i < valid.length; i += 1) {
      try {
        const img = await loadImageElement(valid[i]);
        state.idSeq += 1;
        state.items.push({
          id: `conv-${state.idSeq}`,
          file: valid[i],
          img,
          origW: img.naturalWidth || img.width,
          origH: img.naturalHeight || img.height,
          outBlob: null,
          outUrl: null,
          outW: img.naturalWidth || img.width,
          outH: img.naturalHeight || img.height,
          outName: valid[i].name,
        });
      } catch (error) {
        console.error(error);
      }
    }

    if (!hadItems && state.items.length > 0) {
      const first = state.items[0];
      state.refAspect = first.origW / Math.max(1, first.origH);
    }

    await processAllItems();
  }

  // Aspect ratio lock & proportional input sync
  lockRatioBtn.addEventListener('click', () => {
    state.lockRatio = !state.lockRatio;
    lockRatioBtn.classList.toggle('lock-btn--active', state.lockRatio);
    lockRatioBtn.setAttribute('aria-pressed', String(state.lockRatio));
    lockRatioBtn.textContent = state.lockRatio ? '🔒 Locked' : '🔓 Unlocked';
  });

  widthInput.addEventListener('input', () => {
    if (!state.lockRatio || state.items.length === 0) return;
    const w = Number(widthInput.value);
    if (Number.isFinite(w) && w > 0) {
      heightInput.value = String(Math.max(1, Math.round(w / state.refAspect)));
    } else if (!widthInput.value.trim()) {
      heightInput.value = '';
    }
  });

  heightInput.addEventListener('input', () => {
    if (!state.lockRatio || state.items.length === 0) return;
    const h = Number(heightInput.value);
    if (Number.isFinite(h) && h > 0) {
      widthInput.value = String(Math.max(1, Math.round(h * state.refAspect)));
    } else if (!heightInput.value.trim()) {
      widthInput.value = '';
    }
  });

  outputFormatSelect.addEventListener('change', updateQualityUI);
  qualityRange.addEventListener('input', updateQualityUI);

  addMoreBtn.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  applyConvertBtn.addEventListener('click', processAllItems);

  downloadZipBtn.addEventListener('click', async () => {
    const ready = state.items.filter((it) => it.outBlob);
    if (ready.length === 0) return;
    if (typeof window.JSZip === 'undefined') {
      showToast('ZIP library is still loading; please wait a moment.', 'warning');
      return;
    }

    downloadZipBtn.disabled = true;
    const prevText = downloadZipBtn.textContent;
    downloadZipBtn.textContent = 'Building ZIP archive...';

    try {
      const zip = new window.JSZip();
      ready.forEach((it) => {
        zip.file(it.outName, it.outBlob);
      });
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const zipUrl = URL.createObjectURL(zipBlob);
      triggerDownload(zipUrl, 'editfileos-converted-images.zip');
      setTimeout(() => URL.revokeObjectURL(zipUrl), 1500);
      showToast('ZIP archive created and downloaded successfully.', 'success');
    } catch (error) {
      console.error('ZIP error:', error);
      showToast('Could not create ZIP archive.', 'warning');
    } finally {
      downloadZipBtn.disabled = false;
      downloadZipBtn.textContent = prevText;
    }
  });

  clearAllBtn.addEventListener('click', () => {
    clearAllItemUrls();
    state.items = [];
    widthInput.value = '';
    heightInput.value = '';
    fileInput.value = '';
    renderResults();
  });

  updateQualityUI();

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/bmp'],
    acceptedExtensions: ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'],
    onFiles: handleFiles,
    onInvalidFiles: () => {
      showToast('Please select valid image files only.', 'warning');
    },
  });
})();

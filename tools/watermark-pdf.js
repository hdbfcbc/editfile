/**
 * tools/watermark-pdf.js
 * Client-side PDF text watermark tool with live pdf.js page preview and high-DPI transparent PNG stamping via pdf-lib.
 */

(() => {
  'use strict';

  const {
    setupDropZone,
    parsePageRanges,
    configurePdfJsWorker,
    formatBytes,
    triggerDownload,
    showToast,
  } = window.AppShared;

  // DOM elements
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const watermarkWorkspace = document.getElementById('watermarkWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const specialCharNotice = document.getElementById('specialCharNotice');
  const watermarkText = document.getElementById('watermarkText');
  const presetConfidential = document.getElementById('presetConfidential');
  const presetDraft = document.getElementById('presetDraft');
  const presetClassroom = document.getElementById('presetClassroom');
  const presetSample = document.getElementById('presetSample');
  const presetDoNotCopy = document.getElementById('presetDoNotCopy');
  const fontSizeRange = document.getElementById('fontSizeRange');
  const fontSizeValue = document.getElementById('fontSizeValue');
  const opacityRange = document.getElementById('opacityRange');
  const opacityValue = document.getElementById('opacityValue');
  const positionSelect = document.getElementById('positionSelect');
  const angleSelect = document.getElementById('angleSelect');
  const colorSelect = document.getElementById('colorSelect');
  const pageScopeSelect = document.getElementById('pageScopeSelect');
  const customRangeWrap = document.getElementById('customRangeWrap');
  const customRangeInput = document.getElementById('customRangeInput');
  const rangeFeedback = document.getElementById('rangeFeedback');
  const applyWatermarkBtn = document.getElementById('applyWatermarkBtn');
  const previewPageIndicator = document.getElementById('previewPageIndicator');
  const prevPreviewPageBtn = document.getElementById('prevPreviewPageBtn');
  const nextPreviewPageBtn = document.getElementById('nextPreviewPageBtn');
  const previewCanvas = document.getElementById('previewCanvas');
  const watermarkResultBanner = document.getElementById('watermarkResultBanner');
  const watermarkResultInfo = document.getElementById('watermarkResultInfo');
  const downloadWatermarkBtn = document.getElementById('downloadWatermarkBtn');

  const state = {
    fileName: '',
    originalBytes: null,
    totalPages: 0,
    pdfJsDoc: null,
    previewPageNum: 1,
    basePreviewCanvas: null,
    basePreviewPageWidthPt: 595,
    basePreviewPageHeightPt: 842,
    isProcessing: false,
    resultUrl: null,
    resultFilename: '',
  };

  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  function hasSpecialOrNonAsciiChars(text) {
    return /[^\x20-\x7E]/.test(text) || /[<>{}\[\]\\|^~`]/.test(text);
  }

  function getWatermarkOptions() {
    return {
      text: watermarkText.value.trim(),
      fontSize: Math.max(16, Math.min(96, Number(fontSizeRange.value) || 48)),
      opacity: Math.max(0.05, Math.min(1, (Number(opacityRange.value) || 25) / 100)),
      position: positionSelect.value || 'center',
      angleDeg: Number(angleSelect.value) || 0,
      color: colorSelect.value || '#475569',
    };
  }

  /**
   * Resolve target 1-based page numbers according to #pageScopeSelect.
   */
  function resolveTargetPages() {
    if (!state.totalPages) return { valid: false, pages: [], error: '' };
    const scope = pageScopeSelect.value;

    if (scope === 'all') {
      return {
        valid: true,
        pages: Array.from({ length: state.totalPages }, (_, i) => i + 1),
        error: '',
      };
    }

    if (scope === 'first') {
      return { valid: true, pages: [1], error: '' };
    }

    return parsePageRanges(customRangeInput.value, state.totalPages);
  }

  /**
   * Draw watermark overlay onto a 2D canvas context scaled cleanly for either preview or PDF export.
   */
  function drawWatermarkOnContext(ctx, width, height, scaleFactor, opts) {
    if (!opts.text) return;

    const scaledFontSize = opts.fontSize * scaleFactor;
    const rad = (opts.angleDeg * Math.PI) / 180;

    ctx.save();
    ctx.globalAlpha = opts.opacity;
    ctx.fillStyle = opts.color;
    ctx.font = `700 ${scaledFontSize}px Inter, "Segoe UI", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (opts.position === 'tiled') {
      const textWidth = Math.max(80 * scaleFactor, ctx.measureText(opts.text).width);
      const stepX = textWidth + 90 * scaleFactor;
      const stepY = scaledFontSize * 3.2;

      for (let y = -height * 0.25; y <= height * 1.25; y += stepY) {
        const rowOffset = Math.round(y / stepY) % 2 === 0 ? 0 : stepX * 0.5;
        for (let x = -width * 0.25; x <= width * 1.25; x += stepX) {
          ctx.save();
          ctx.translate(x + rowOffset, y);
          ctx.rotate(rad);
          ctx.fillText(opts.text, 0, 0);
          ctx.restore();
        }
      }
    } else {
      const marginX = Math.max(48 * scaleFactor, width * 0.14);
      const marginY = Math.max(48 * scaleFactor, height * 0.1);
      let x = width / 2;
      let y = height / 2;

      if (opts.position === 'top-left') {
        x = marginX;
        y = marginY;
        ctx.textAlign = 'left';
      } else if (opts.position === 'top-right') {
        x = width - marginX;
        y = marginY;
        ctx.textAlign = 'right';
      } else if (opts.position === 'bottom-left') {
        x = marginX;
        y = height - marginY;
        ctx.textAlign = 'left';
      } else if (opts.position === 'bottom-right') {
        x = width - marginX;
        y = height - marginY;
        ctx.textAlign = 'right';
      }

      ctx.translate(x, y);
      ctx.rotate(rad);
      ctx.fillText(opts.text, 0, 0);
    }

    ctx.restore();
  }

  /**
   * Redraw #previewCanvas by combining cached base PDF page image + current watermark settings.
   */
  function compositePreviewCanvas() {
    if (!state.basePreviewCanvas) return;

    const opts = getWatermarkOptions();
    specialCharNotice.hidden = !hasSpecialOrNonAsciiChars(opts.text);

    const target = resolveTargetPages();
    const isCustom = pageScopeSelect.value === 'custom';

    if (isCustom) {
      if (target.valid) {
        rangeFeedback.className = 'range-feedback range-feedback--valid';
        rangeFeedback.textContent = `Watermark will be applied to ${target.pages.length} of ${state.totalPages} pages.`;
      } else {
        rangeFeedback.className = 'range-feedback range-feedback--error';
        rangeFeedback.textContent = target.error;
      }
    }

    const canExport = Boolean(opts.text) && target.valid && !state.isProcessing;
    applyWatermarkBtn.disabled = !canExport;

    previewCanvas.width = state.basePreviewCanvas.width;
    previewCanvas.height = state.basePreviewCanvas.height;

    const ctx = previewCanvas.getContext('2d');
    ctx.clearRect(0, 0, previewCanvas.width, previewCanvas.height);
    ctx.drawImage(state.basePreviewCanvas, 0, 0);

    const previewApplies = target.valid && target.pages.includes(state.previewPageNum);
    if (previewApplies && opts.text) {
      const scaleFactor = previewCanvas.width / Math.max(1, state.basePreviewPageWidthPt);
      drawWatermarkOnContext(ctx, previewCanvas.width, previewCanvas.height, scaleFactor, opts);
    }

    previewPageIndicator.textContent = `Preview: Page ${state.previewPageNum} of ${state.totalPages}${
      previewApplies ? '' : ' (not in selected range)'
    }`;
  }

  /**
   * Render a specific PDF page into offscreen basePreviewCanvas via pdf.js.
   */
  async function renderBasePreviewPage(pageNum) {
    if (!state.pdfJsDoc) return;

    const clamped = Math.max(1, Math.min(state.totalPages, pageNum));
    state.previewPageNum = clamped;

    prevPreviewPageBtn.disabled = clamped <= 1;
    nextPreviewPageBtn.disabled = clamped >= state.totalPages;

    try {
      const page = await state.pdfJsDoc.getPage(clamped);
      const unscaled = page.getViewport({ scale: 1 });
      state.basePreviewPageWidthPt = unscaled.width;
      state.basePreviewPageHeightPt = unscaled.height;

      const targetWidth = 640;
      const scale = Math.min(2, targetWidth / Math.max(1, unscaled.width));
      const viewport = page.getViewport({ scale });

      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.round(viewport.width));
      offscreen.height = Math.max(1, Math.round(viewport.height));

      const ctx = offscreen.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, offscreen.width, offscreen.height);

      await page.render({ canvasContext: ctx, viewport }).promise;
      state.basePreviewCanvas = offscreen;
      compositePreviewCanvas();
    } catch (error) {
      console.error('Preview render error:', error);
      showToast('Could not render preview for this page.', 'warning');
    }
  }

  /**
   * Build a transparent PNG watermark overlay matching the exact PDF page dimensions.
   */
  async function createWatermarkOverlayPngBytes(pageWidthPt, pageHeightPt, opts) {
    const dpiScale = 2;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(pageWidthPt * dpiScale));
    canvas.height = Math.max(1, Math.round(pageHeightPt * dpiScale));

    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    drawWatermarkOnContext(ctx, canvas.width, canvas.height, dpiScale, opts);

    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    const buffer = await blob.arrayBuffer();
    return new Uint8Array(buffer);
  }

  /**
   * Reset workspace state when choosing another PDF.
   */
  function resetWorkspace() {
    revokeResultUrl();
    state.fileName = '';
    state.originalBytes = null;
    state.totalPages = 0;
    state.pdfJsDoc = null;
    state.previewPageNum = 1;
    state.basePreviewCanvas = null;
    state.isProcessing = false;
    state.resultFilename = '';

    fileInput.value = '';
    watermarkResultBanner.hidden = true;
    watermarkWorkspace.hidden = true;
    applyWatermarkBtn.disabled = true;
    dropZone.hidden = false;
  }

  /**
   * Load selected PDF file locally and initialize live preview.
   */
  async function loadPdfFile(files) {
    const file = files[0];
    if (!file) return;

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      showToast('Please select a valid PDF (.pdf) file.', 'warning');
      return;
    }

    if (typeof window.PDFLib === 'undefined' || typeof window.pdfjsLib === 'undefined') {
      showToast('PDF engine is still loading; please try again in a moment.', 'warning');
      return;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const rawBytes = new Uint8Array(arrayBuffer);

      // Verify pdf-lib can load the file cleanly (catches encrypted/corrupted PDFs upfront)
      const checkDoc = await window.PDFLib.PDFDocument.load(rawBytes);
      const totalPages = checkDoc.getPageCount();
      if (totalPages === 0) {
        showToast('This PDF document has 0 pages.', 'warning');
        return;
      }

      configurePdfJsWorker();
      const pdfJsDoc = await window.pdfjsLib.getDocument({ data: rawBytes.slice() }).promise;

      revokeResultUrl();
      state.fileName = file.name;
      state.originalBytes = rawBytes;
      state.totalPages = totalPages;
      state.pdfJsDoc = pdfJsDoc;
      state.previewPageNum = 1;
      state.resultFilename = '';

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${totalPages} ${totalPages === 1 ? 'page' : 'pages'}`;

      watermarkResultBanner.hidden = true;
      dropZone.hidden = true;
      watermarkWorkspace.hidden = false;

      await renderBasePreviewPage(1);
    } catch (error) {
      console.error('Watermark PDF load error:', error);
      showToast(
        'Could not open this PDF file. It may be corrupted or protected with a password.',
        'warning'
      );
    }
  }

  /**
   * Stamp the watermark onto target PDF pages via pdf-lib and trigger instant download.
   */
  async function applyWatermarkAndDownload() {
    if (!state.originalBytes || state.isProcessing) return;

    const opts = getWatermarkOptions();
    if (!opts.text) {
      showToast('Please enter watermark text before exporting.', 'warning');
      return;
    }

    const target = resolveTargetPages();
    if (!target.valid || target.pages.length === 0) {
      showToast(target.error || 'Please specify valid target pages.', 'warning');
      return;
    }

    state.isProcessing = true;
    applyWatermarkBtn.disabled = true;
    const prevLabel = applyWatermarkBtn.textContent;
    applyWatermarkBtn.textContent = 'Applying watermark...';

    try {
      const pdfDoc = await window.PDFLib.PDFDocument.load(state.originalBytes);
      const pages = pdfDoc.getPages();
      const targetSet = new Set(target.pages);

      // Cache PNG overlays by rounded page dimensions so identical-sized pages reuse one embedded image
      const overlayCache = new Map();

      for (let i = 0; i < pages.length; i++) {
        const pageNum = i + 1;
        if (!targetSet.has(pageNum)) continue;

        const page = pages[i];
        const { width, height } = page.getSize();
        const sizeKey = `${Math.round(width)}x${Math.round(height)}`;

        let embeddedImg = overlayCache.get(sizeKey);
        if (!embeddedImg) {
          const pngBytes = await createWatermarkOverlayPngBytes(width, height, opts);
          embeddedImg = await pdfDoc.embedPng(pngBytes);
          overlayCache.set(sizeKey, embeddedImg);
        }

        page.drawImage(embeddedImg, {
          x: 0,
          y: 0,
          width,
          height,
        });
      }

      const outputBytes = await pdfDoc.save();
      const outputBlob = new Blob([outputBytes], { type: 'application/pdf' });
      const baseName = (state.fileName || 'document').replace(/\.pdf$/i, '') || 'document';
      const outputFilename = `${baseName}-watermarked.pdf`;

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(outputBlob);
      state.resultFilename = outputFilename;

      triggerDownload(state.resultUrl, state.resultFilename);
      watermarkResultInfo.textContent = `Applied watermark to ${target.pages.length} of ${
        state.totalPages
      } ${target.pages.length === 1 ? 'page' : 'pages'} • Saved as ${outputFilename} (${formatBytes(
        outputBlob.size
      )}).`;
      watermarkResultBanner.hidden = false;
      showToast('Watermark applied and PDF downloaded successfully!', 'success');
    } catch (error) {
      console.error('Watermark PDF export error:', error);
      showToast('An error occurred while applying the watermark to this PDF.', 'warning');
    } finally {
      state.isProcessing = false;
      applyWatermarkBtn.textContent = prevLabel;
      compositePreviewCanvas();
    }
  }

  // Event bindings
  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['application/pdf'],
    acceptedExtensions: ['.pdf'],
    onFiles: loadPdfFile,
    onInvalidFiles: () => {
      showToast('Only PDF (.pdf) files are supported.', 'warning');
    },
  });

  changeFileBtn.addEventListener('click', resetWorkspace);

  const onControlUpdate = () => {
    fontSizeValue.textContent = `${fontSizeRange.value} pt`;
    opacityValue.textContent = `${opacityRange.value}%`;
    watermarkResultBanner.hidden = true;
    compositePreviewCanvas();
  };

  watermarkText.addEventListener('input', onControlUpdate);
  fontSizeRange.addEventListener('input', onControlUpdate);
  opacityRange.addEventListener('input', onControlUpdate);
  positionSelect.addEventListener('change', onControlUpdate);
  angleSelect.addEventListener('change', onControlUpdate);
  colorSelect.addEventListener('change', onControlUpdate);
  customRangeInput.addEventListener('input', onControlUpdate);

  pageScopeSelect.addEventListener('change', () => {
    const isCustom = pageScopeSelect.value === 'custom';
    customRangeWrap.hidden = !isCustom;
    if (isCustom && !customRangeInput.value.trim() && state.totalPages > 0) {
      customRangeInput.value = `1-${Math.min(state.totalPages, 3)}`;
    }
    onControlUpdate();
  });

  function setPresetText(text) {
    watermarkText.value = text;
    onControlUpdate();
  }

  presetConfidential.addEventListener('click', () => setPresetText('CONFIDENTIAL'));
  presetDraft.addEventListener('click', () => setPresetText('DRAFT'));
  presetClassroom.addEventListener('click', () => setPresetText('CLASSROOM COPY'));
  presetSample.addEventListener('click', () => setPresetText('SAMPLE'));
  presetDoNotCopy.addEventListener('click', () => setPresetText('DO NOT COPY'));

  prevPreviewPageBtn.addEventListener('click', () => {
    if (state.previewPageNum > 1) {
      renderBasePreviewPage(state.previewPageNum - 1);
    }
  });

  nextPreviewPageBtn.addEventListener('click', () => {
    if (state.previewPageNum < state.totalPages) {
      renderBasePreviewPage(state.previewPageNum + 1);
    }
  });

  applyWatermarkBtn.addEventListener('click', applyWatermarkAndDownload);

  downloadWatermarkBtn.addEventListener('click', () => {
    if (state.resultUrl && state.resultFilename) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });

  window.addEventListener('beforeunload', revokeResultUrl);
})();

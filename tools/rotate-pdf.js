/**
 * tools/rotate-pdf.js
 * Client-side Rotate PDF Pages tool powered by pdf.js (preview) and pdf-lib (export).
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
  const rotateWorkspace = document.getElementById('rotateWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const rotateAllRightBtn = document.getElementById('rotateAllRightBtn');
  const rotateAllLeftBtn = document.getElementById('rotateAllLeftBtn');
  const rotateAll180Btn = document.getElementById('rotateAll180Btn');
  const resetRotationsBtn = document.getElementById('resetRotationsBtn');
  const rotateRangeInput = document.getElementById('rotateRangeInput');
  const applyAngleSelect = document.getElementById('applyAngleSelect');
  const applyRangeRotateBtn = document.getElementById('applyRangeRotateBtn');
  const rotateFeedback = document.getElementById('rotateFeedback');
  const modifiedPagesCount = document.getElementById('modifiedPagesCount');
  const saveRotatedBtn = document.getElementById('saveRotatedBtn');
  const pagesGrid = document.getElementById('pagesGrid');
  const rotateResultBanner = document.getElementById('rotateResultBanner');
  const rotateResultInfo = document.getElementById('rotateResultInfo');
  const downloadRotatedBtn = document.getElementById('downloadRotatedBtn');

  // Tool state
  const state = {
    originalBytes: null,
    fileName: '',
    totalPages: 0,
    addedRotations: [], // Added rotation angle per page (0, 90, 180, 270)
    renderToken: 0,
    resultUrl: null,
    resultFilename: '',
  };

  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  function isPdfFile(file) {
    if (!file) return false;
    return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  }

  /**
   * Normalize any angle to 0, 90, 180, or 270.
   */
  function normalizeAngle(deg) {
    return ((deg % 360) + 360) % 360;
  }

  /**
   * Refresh thumbnail rotation previews, modified count, and Save button state.
   */
  function syncRotationUI() {
    let modified = 0;
    const cards = pagesGrid.querySelectorAll('.page-thumb-card');

    cards.forEach((card) => {
      const idx = Number(card.dataset.index);
      const deg = state.addedRotations[idx] || 0;
      if (deg !== 0) modified += 1;

      card.classList.toggle('is-selected', deg !== 0);
      const canvas = card.querySelector('.page-thumb-card__canvas');
      if (canvas) {
        canvas.style.transform = `rotate(${deg}deg)`;
      }

      const rotBadge = card.querySelector('.page-thumb-card__rot-badge');
      if (rotBadge) {
        rotBadge.textContent = deg === 0 ? '0°' : `+${deg}°`;
      }
    });

    modifiedPagesCount.textContent = String(modified);
    saveRotatedBtn.disabled = modified === 0;
  }

  /**
   * Apply a delta rotation to a list of 1-based page numbers.
   */
  function rotatePageNumbers(pageNumbers, deltaDeg) {
    pageNumbers.forEach((pageNum) => {
      const idx = pageNum - 1;
      if (idx >= 0 && idx < state.totalPages) {
        state.addedRotations[idx] = normalizeAngle(state.addedRotations[idx] + deltaDeg);
      }
    });
    rotateResultBanner.hidden = true;
    syncRotationUI();
  }

  /**
   * Build one thumbnail card with quick left/right rotation buttons.
   */
  function createRotateCard(pageIndex, canvasEl) {
    const pageNum = pageIndex + 1;
    const card = document.createElement('article');
    card.className = 'page-thumb-card';
    card.dataset.index = String(pageIndex);

    const stage = document.createElement('div');
    stage.className = 'page-thumb-card__stage';

    if (canvasEl) {
      stage.appendChild(canvasEl);
    } else {
      const fallback = document.createElement('div');
      fallback.style.padding = '36px 12px';
      fallback.style.fontWeight = '700';
      fallback.style.color = '#64748b';
      fallback.textContent = `Page ${pageNum}`;
      stage.appendChild(fallback);
    }

    const badge = document.createElement('span');
    badge.className = 'page-thumb-card__badge';
    badge.textContent = `Page ${pageNum}`;

    const rotBadge = document.createElement('span');
    rotBadge.className = 'page-thumb-card__rot-badge';
    rotBadge.textContent = '0°';

    stage.appendChild(badge);
    stage.appendChild(rotBadge);

    const footer = document.createElement('div');
    footer.className = 'page-thumb-card__footer';

    const numLabel = document.createElement('span');
    numLabel.className = 'page-thumb-card__num';
    numLabel.textContent = `Page ${pageNum}`;

    const actions = document.createElement('div');
    actions.className = 'page-thumb-card__actions';

    const rotLeftBtn = document.createElement('button');
    rotLeftBtn.type = 'button';
    rotLeftBtn.className = 'icon-mini-btn';
    rotLeftBtn.title = 'Rotate 90° Left';
    rotLeftBtn.textContent = '↺';
    rotLeftBtn.addEventListener('click', () => {
      rotatePageNumbers([pageNum], 270);
    });

    const rotRightBtn = document.createElement('button');
    rotRightBtn.type = 'button';
    rotRightBtn.className = 'icon-mini-btn';
    rotRightBtn.title = 'Rotate 90° Right';
    rotRightBtn.textContent = '↻';
    rotRightBtn.addEventListener('click', () => {
      rotatePageNumbers([pageNum], 90);
    });

    actions.appendChild(rotLeftBtn);
    actions.appendChild(rotRightBtn);
    footer.appendChild(numLabel);
    footer.appendChild(actions);

    card.appendChild(stage);
    card.appendChild(footer);
    return card;
  }

  /**
   * Render thumbnail previews via pdf.js.
   */
  async function renderAllThumbnails(bytes, token) {
    pagesGrid.innerHTML = '';

    const hasPdfJs = typeof window.pdfjsLib !== 'undefined' && configurePdfJsWorker();
    if (!hasPdfJs) {
      for (let i = 0; i < state.totalPages; i += 1) {
        pagesGrid.appendChild(createRotateCard(i, null));
      }
      syncRotationUI();
      return;
    }

    try {
      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
      const pdfDoc = await loadingTask.promise;

      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
        if (token !== state.renderToken) return;

        const page = await pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale: 0.42 });
        const canvas = document.createElement('canvas');
        canvas.className = 'page-thumb-card__canvas';
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));

        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        if (token !== state.renderToken) return;
        pagesGrid.appendChild(createRotateCard(pageNum - 1, canvas));
      }
      syncRotationUI();
    } catch (error) {
      console.error('Thumbnail render error:', error);
      pagesGrid.innerHTML = '';
      for (let i = 0; i < state.totalPages; i += 1) {
        pagesGrid.appendChild(createRotateCard(i, null));
      }
      syncRotationUI();
    }
  }

  /**
   * Load selected PDF file and initialize rotation controls.
   */
  async function loadPdfFile(files) {
    const file = files[0];
    if (!isPdfFile(file)) {
      showToast('Please select a valid PDF file.', 'warning');
      return;
    }

    if (typeof window.PDFLib === 'undefined') {
      showToast('PDF library is still loading; please try again in a moment.', 'warning');
      return;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      const pdfDoc = await window.PDFLib.PDFDocument.load(bytes);
      const total = pdfDoc.getPageCount();

      revokeResultUrl();
      state.originalBytes = bytes;
      state.fileName = file.name;
      state.totalPages = total;
      state.addedRotations = new Array(total).fill(0);
      state.renderToken += 1;

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${total} pages`;
      rotateRangeInput.value = '';
      rotateFeedback.textContent = '';
      rotateResultBanner.hidden = true;

      dropZone.hidden = true;
      rotateWorkspace.hidden = false;

      syncRotationUI();
      await renderAllThumbnails(bytes, state.renderToken);
    } catch (error) {
      console.error('Error loading PDF:', error);
      showToast('Could not open PDF file. Ensure it is valid and not password-protected.', 'warning');
    }
  }

  /**
   * Apply page rotations in pdf-lib and trigger file download.
   */
  async function saveRotatedPdf() {
    if (!state.originalBytes) return;

    saveRotatedBtn.disabled = true;
    const prevLabel = saveRotatedBtn.textContent;
    saveRotatedBtn.textContent = 'Applying rotation...';

    try {
      const pdfDoc = await window.PDFLib.PDFDocument.load(state.originalBytes);
      let rotatedCount = 0;

      for (let i = 0; i < state.totalPages; i += 1) {
        const added = state.addedRotations[i] || 0;
        if (added !== 0) {
          const page = pdfDoc.getPage(i);
          const currentAngle = page.getRotation().angle || 0;
          page.setRotation(window.PDFLib.degrees(normalizeAngle(currentAngle + added)));
          rotatedCount += 1;
        }
      }

      const outBytes = await pdfDoc.save();
      const blob = new Blob([outBytes], { type: 'application/pdf' });

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(blob);
      const baseName = state.fileName.replace(/\.pdf$/i, '') || 'document';
      state.resultFilename = `${baseName}-rotated.pdf`;

      triggerDownload(state.resultUrl, state.resultFilename);

      rotateResultInfo.textContent = `Saved PDF successfully after rotating ${rotatedCount} page(s) (${formatBytes(blob.size)}).`;
      rotateResultBanner.hidden = false;
      showToast('Pages rotated and new PDF downloaded successfully.', 'success');
    } catch (error) {
      console.error('Error saving rotated PDF:', error);
      showToast('An error occurred while saving the rotated PDF.', 'warning');
    } finally {
      saveRotatedBtn.textContent = prevLabel;
      syncRotationUI();
    }
  }

  // Batch rotation controls
  rotateAllRightBtn.addEventListener('click', () => {
    const all = Array.from({ length: state.totalPages }, (_, i) => i + 1);
    rotatePageNumbers(all, 90);
  });

  rotateAllLeftBtn.addEventListener('click', () => {
    const all = Array.from({ length: state.totalPages }, (_, i) => i + 1);
    rotatePageNumbers(all, 270);
  });

  rotateAll180Btn.addEventListener('click', () => {
    const all = Array.from({ length: state.totalPages }, (_, i) => i + 1);
    rotatePageNumbers(all, 180);
  });

  resetRotationsBtn.addEventListener('click', () => {
    state.addedRotations.fill(0);
    rotateFeedback.textContent = 'Rotation angles have been reset.';
    rotateFeedback.className = 'range-feedback';
    rotateResultBanner.hidden = true;
    syncRotationUI();
  });

  // Apply rotation to a specific page range
  applyRangeRotateBtn.addEventListener('click', () => {
    const delta = Number(applyAngleSelect.value) || 90;
    const raw = rotateRangeInput.value.trim();

    if (!raw) {
      const all = Array.from({ length: state.totalPages }, (_, i) => i + 1);
      rotatePageNumbers(all, delta);
      rotateFeedback.textContent = `Applied +${delta}° to all pages.`;
      rotateFeedback.className = 'range-feedback range-feedback--valid';
      return;
    }

    const parsed = parsePageRanges(raw, state.totalPages);
    if (!parsed.valid) {
      rotateFeedback.textContent = parsed.error;
      rotateFeedback.className = 'range-feedback range-feedback--error';
      return;
    }

    rotatePageNumbers(parsed.pages, delta);
    rotateFeedback.textContent = `Applied +${delta}° to ${parsed.pages.length} selected page(s).`;
    rotateFeedback.className = 'range-feedback range-feedback--valid';
  });

  changeFileBtn.addEventListener('click', () => {
    state.renderToken += 1;
    revokeResultUrl();
    state.originalBytes = null;
    state.addedRotations = [];
    pagesGrid.innerHTML = '';
    fileInput.value = '';
    rotateWorkspace.hidden = true;
    dropZone.hidden = false;
  });

  saveRotatedBtn.addEventListener('click', saveRotatedPdf);

  downloadRotatedBtn.addEventListener('click', () => {
    if (state.resultUrl && state.resultFilename) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['application/pdf'],
    acceptedExtensions: ['.pdf'],
    onFiles: loadPdfFile,
    onInvalidFiles: () => {
      showToast('Only PDF files are supported.', 'warning');
    },
  });
})();

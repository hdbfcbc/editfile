/**
 * tools/remove-pages.js
 * Client-side Remove PDF Pages tool powered by pdf.js (thumbnails) and pdf-lib (export).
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

  // Core DOM elements
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const removeWorkspace = document.getElementById('removeWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const removeRangeInput = document.getElementById('removeRangeInput');
  const selectOddBtn = document.getElementById('selectOddBtn');
  const selectEvenBtn = document.getElementById('selectEvenBtn');
  const clearSelectionBtn = document.getElementById('clearSelectionBtn');
  const removeFeedback = document.getElementById('removeFeedback');
  const selectedDeleteCount = document.getElementById('selectedDeleteCount');
  const remainingPagesCount = document.getElementById('remainingPagesCount');
  const applyRemoveBtn = document.getElementById('applyRemoveBtn');
  const pagesGrid = document.getElementById('pagesGrid');
  const removeResultBanner = document.getElementById('removeResultBanner');
  const removeResultInfo = document.getElementById('removeResultInfo');
  const downloadRemovedBtn = document.getElementById('downloadRemovedBtn');

  // Tool state
  const state = {
    originalBytes: null,
    fileName: '',
    totalPages: 0,
    selectedToDelete: new Set(),
    renderToken: 0,
    resultUrl: null,
    resultFilename: '',
  };

  /**
   * Revoke any prior generated Blob URL to free memory.
   */
  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  /**
   * Check whether a file is a valid PDF.
   */
  function isPdfFile(file) {
    if (!file) return false;
    return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  }

  /**
   * Format a Set of 1-based page numbers into compact ranges (e.g. "1-3, 5").
   */
  function formatPagesAsRanges(pagesSet) {
    const sorted = Array.from(pagesSet).sort((a, b) => a - b);
    if (!sorted.length) return '';

    const parts = [];
    let start = sorted[0];
    let prev = sorted[0];

    for (let i = 1; i < sorted.length; i += 1) {
      const curr = sorted[i];
      if (curr === prev + 1) {
        prev = curr;
      } else {
        parts.push(start === prev ? `${start}` : `${start}-${prev}`);
        start = curr;
        prev = curr;
      }
    }
    parts.push(start === prev ? `${start}` : `${start}-${prev}`);
    return parts.join(', ');
  }

  /**
   * Sync thumbnail visual markers, counters, input field, and button state.
   */
  function syncSelectionUI(syncInputText = true) {
    const deleteCount = state.selectedToDelete.size;
    const keepCount = Math.max(0, state.totalPages - deleteCount);

    selectedDeleteCount.textContent = String(deleteCount);
    remainingPagesCount.textContent = String(keepCount);

    const cards = pagesGrid.querySelectorAll('.page-thumb-card');
    cards.forEach((card) => {
      const pageNum = Number(card.dataset.page);
      const isMarked = state.selectedToDelete.has(pageNum);
      card.classList.toggle('is-removed', isMarked);
      const badge = card.querySelector('.page-thumb-card__badge');
      if (badge) {
        badge.textContent = isMarked ? 'Delete' : `Page ${pageNum}`;
      }
    });

    if (syncInputText) {
      removeRangeInput.value = formatPagesAsRanges(state.selectedToDelete);
    }

    if (deleteCount === 0) {
      removeFeedback.textContent = 'Select at least one page to remove.';
      removeFeedback.className = 'range-feedback';
      applyRemoveBtn.disabled = true;
    } else if (keepCount === 0) {
      removeFeedback.textContent = 'You cannot delete every page; at least 1 page must remain.';
      removeFeedback.className = 'range-feedback range-feedback--error';
      applyRemoveBtn.disabled = true;
    } else {
      removeFeedback.textContent = `${deleteCount} page(s) will be deleted and ${keepCount} page(s) kept.`;
      removeFeedback.className = 'range-feedback range-feedback--valid';
      applyRemoveBtn.disabled = false;
    }
  }

  /**
   * Render thumbnail previews for all pages via pdf.js.
   */
  async function renderAllThumbnails(bytes, token) {
    pagesGrid.innerHTML = '';

    const hasPdfJs = typeof window.pdfjsLib !== 'undefined' && configurePdfJsWorker();
    if (!hasPdfJs) {
      for (let p = 1; p <= state.totalPages; p += 1) {
        const card = createPageCard(p, null);
        pagesGrid.appendChild(card);
      }
      syncSelectionUI(true);
      return;
    }

    try {
      // Pass a cloned buffer so pdf.js worker never detaches the original bytes used by pdf-lib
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
        const card = createPageCard(pageNum, canvas);
        pagesGrid.appendChild(card);
      }
      syncSelectionUI(false);
    } catch (error) {
      console.error('Thumbnail render error:', error);
      pagesGrid.innerHTML = '';
      for (let p = 1; p <= state.totalPages; p += 1) {
        pagesGrid.appendChild(createPageCard(p, null));
      }
      syncSelectionUI(false);
    }
  }

  /**
   * Create a clickable thumbnail card for toggling page deletion.
   */
  function createPageCard(pageNum, canvasEl) {
    const card = document.createElement('article');
    card.className = 'page-thumb-card';
    card.dataset.page = String(pageNum);
    card.setAttribute('role', 'button');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-label', `Toggle Page ${pageNum} for deletion`);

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
    badge.textContent = state.selectedToDelete.has(pageNum) ? 'Delete' : `Page ${pageNum}`;
    stage.appendChild(badge);

    const footer = document.createElement('div');
    footer.className = 'page-thumb-card__footer';

    const numLabel = document.createElement('span');
    numLabel.className = 'page-thumb-card__num';
    numLabel.textContent = `Page ${pageNum}`;

    const toggleHint = document.createElement('span');
    toggleHint.style.fontSize = '0.78rem';
    toggleHint.style.color = '#64748b';
    toggleHint.textContent = 'Click to mark';

    footer.appendChild(numLabel);
    footer.appendChild(toggleHint);

    card.appendChild(stage);
    card.appendChild(footer);

    const togglePage = () => {
      if (state.selectedToDelete.has(pageNum)) {
        state.selectedToDelete.delete(pageNum);
      } else {
        state.selectedToDelete.add(pageNum);
      }
      removeResultBanner.hidden = true;
      syncSelectionUI(true);
    };

    card.addEventListener('click', togglePage);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        togglePage();
      }
    });

    if (state.selectedToDelete.has(pageNum)) {
      card.classList.add('is-removed');
    }

    return card;
  }

  /**
   * Load selected PDF file and initialize the removal workspace.
   */
  async function loadPdfFile(files) {
    const file = files[0];
    if (!isPdfFile(file)) {
      showToast('Please select a valid PDF file only.', 'warning');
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

      if (total < 2) {
        showToast('This document has only 1 page, so pages cannot be deleted.', 'warning');
        return;
      }

      revokeResultUrl();
      state.originalBytes = bytes;
      state.fileName = file.name;
      state.totalPages = total;
      state.selectedToDelete.clear();
      state.renderToken += 1;

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${total} pages`;
      removeRangeInput.value = '';
      removeResultBanner.hidden = true;

      dropZone.hidden = true;
      removeWorkspace.hidden = false;

      syncSelectionUI(true);
      await renderAllThumbnails(bytes, state.renderToken);
    } catch (error) {
      console.error('Error loading PDF:', error);
      showToast('Could not read the PDF file. It may be corrupted or password-protected.', 'warning');
    }
  }

  /**
   * Build and download a cleaned PDF without the marked pages.
   */
  async function applyRemovePages() {
    if (!state.originalBytes || state.selectedToDelete.size === 0) return;

    const keptZeroIndices = [];
    for (let p = 1; p <= state.totalPages; p += 1) {
      if (!state.selectedToDelete.has(p)) {
        keptZeroIndices.push(p - 1);
      }
    }

    if (keptZeroIndices.length === 0) {
      showToast('Cannot delete all pages from the document.', 'warning');
      return;
    }

    applyRemoveBtn.disabled = true;
    const prevLabel = applyRemoveBtn.textContent;
    applyRemoveBtn.textContent = 'Building cleaned PDF...';

    try {
      const srcDoc = await window.PDFLib.PDFDocument.load(state.originalBytes);
      const destDoc = await window.PDFLib.PDFDocument.create();
      const copiedPages = await destDoc.copyPages(srcDoc, keptZeroIndices);
      copiedPages.forEach((page) => destDoc.addPage(page));

      const outBytes = await destDoc.save();
      const blob = new Blob([outBytes], { type: 'application/pdf' });

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(blob);
      const baseName = state.fileName.replace(/\.pdf$/i, '') || 'document';
      state.resultFilename = `${baseName}-cleaned.pdf`;

      triggerDownload(state.resultUrl, state.resultFilename);

      removeResultInfo.textContent = `Removed ${state.selectedToDelete.size} page(s) and kept ${keptZeroIndices.length} page(s) (${formatBytes(blob.size)}).`;
      removeResultBanner.hidden = false;
      showToast('Selected pages removed and PDF downloaded successfully.', 'success');
    } catch (error) {
      console.error('Error removing pages:', error);
      showToast('An error occurred while processing the PDF file.', 'warning');
    } finally {
      applyRemoveBtn.textContent = prevLabel;
      syncSelectionUI(false);
    }
  }

  // Range input listener
  removeRangeInput.addEventListener('input', () => {
    const raw = removeRangeInput.value.trim();
    removeResultBanner.hidden = true;

    if (!raw) {
      state.selectedToDelete.clear();
      syncSelectionUI(false);
      return;
    }

    const parsed = parsePageRanges(raw, state.totalPages);
    if (!parsed.valid) {
      removeFeedback.textContent = parsed.error;
      removeFeedback.className = 'range-feedback range-feedback--error';
      applyRemoveBtn.disabled = true;
      return;
    }

    state.selectedToDelete = new Set(parsed.pages);
    syncSelectionUI(false);
  });

  // Quick preset buttons
  selectOddBtn.addEventListener('click', () => {
    state.selectedToDelete.clear();
    for (let p = 1; p <= state.totalPages; p += 2) {
      state.selectedToDelete.add(p);
    }
    removeResultBanner.hidden = true;
    syncSelectionUI(true);
  });

  selectEvenBtn.addEventListener('click', () => {
    state.selectedToDelete.clear();
    for (let p = 2; p <= state.totalPages; p += 2) {
      state.selectedToDelete.add(p);
    }
    removeResultBanner.hidden = true;
    syncSelectionUI(true);
  });

  clearSelectionBtn.addEventListener('click', () => {
    state.selectedToDelete.clear();
    removeResultBanner.hidden = true;
    syncSelectionUI(true);
  });

  changeFileBtn.addEventListener('click', () => {
    state.renderToken += 1;
    revokeResultUrl();
    state.originalBytes = null;
    state.selectedToDelete.clear();
    pagesGrid.innerHTML = '';
    fileInput.value = '';
    removeWorkspace.hidden = true;
    dropZone.hidden = false;
  });

  applyRemoveBtn.addEventListener('click', applyRemovePages);

  downloadRemovedBtn.addEventListener('click', () => {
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

'use strict';

/* ==========================================================================
   EditFileOS - Split PDF Tool (tools/split-pdf.js)
   Uses pdf-lib for 100% client-side PDF splitting and page extraction,
   paired with shared utilities from js/shared.js.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const {
    setupDropZone,
    parsePageRanges,
    formatBytes,
    triggerDownload,
    showToast,
  } = window.AppShared;

  // ----------------- 1. DOM Elements -----------------
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');

  const splitWorkspace = document.getElementById('splitWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');

  const pageRangeInput = document.getElementById('pageRangeInput');
  const chipFirstHalf = document.getElementById('chipFirstHalf');
  const chipSecondHalf = document.getElementById('chipSecondHalf');
  const chipOdd = document.getElementById('chipOdd');
  const chipEven = document.getElementById('chipEven');
  const chipAll = document.getElementById('chipAll');
  const rangeFeedback = document.getElementById('rangeFeedback');
  const splitBtn = document.getElementById('splitBtn');

  const splitResultBanner = document.getElementById('splitResultBanner');
  const splitResultInfo = document.getElementById('splitResultInfo');
  const downloadSplitBtn = document.getElementById('downloadSplitBtn');

  // ----------------- 2. Tool State -----------------
  const state = {
    file: null,
    pdfDoc: null,
    totalPages: 0,
    resultUrl: null,
    resultFilename: '',
    isProcessing: false,
  };

  // ----------------- 3. Validation & Cleanup Helpers -----------------

  /**
   * Update live validation message and Extract button state as user types ranges.
   */
  function updateRangeValidationUI() {
    if (!state.pdfDoc) return;

    const parsed = parsePageRanges(pageRangeInput.value, state.totalPages);
    if (parsed.valid) {
      rangeFeedback.className = 'range-feedback range-feedback--valid';
      rangeFeedback.textContent = `${parsed.pages.length} of ${state.totalPages} pages will be extracted.`;
      splitBtn.disabled = state.isProcessing;
    } else {
      rangeFeedback.className = 'range-feedback range-feedback--error';
      rangeFeedback.textContent = parsed.error;
      splitBtn.disabled = true;
    }
  }

  /**
   * Release previously created Object URL.
   */
  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  /**
   * Reset workspace to choose a different PDF file.
   */
  function resetWorkspace() {
    revokeResultUrl();
    state.file = null;
    state.pdfDoc = null;
    state.totalPages = 0;
    state.resultFilename = '';
    state.isProcessing = false;

    splitWorkspace.hidden = true;
    splitResultBanner.hidden = true;
    dropZone.hidden = false;
    pageRangeInput.value = '';
    rangeFeedback.textContent = '';
    splitBtn.disabled = true;
  }

  // ----------------- 4. Load PDF Locally -----------------

  /**
   * Load selected PDF file and show total page count.
   * @param {File[]} validFiles
   */
  async function handlePdfSelected(validFiles) {
    const file = validFiles[0];
    if (!file) return;

    if (typeof window.PDFLib === 'undefined') {
      showToast('Could not load pdf-lib. Please check your internet connection and retry.', 'warning');
      return;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdfDoc = await window.PDFLib.PDFDocument.load(arrayBuffer);
      const totalPages = pdfDoc.getPageCount();

      if (totalPages < 1) {
        showToast('The selected PDF does not contain any valid pages.', 'warning');
        return;
      }

      revokeResultUrl();
      state.file = file;
      state.pdfDoc = pdfDoc;
      state.totalPages = totalPages;

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `Total pages: ${totalPages}`;

      // Suggest smart default range upon load
      pageRangeInput.value = totalPages > 1 ? `1-${Math.ceil(totalPages / 2)}` : '1';
      splitResultBanner.hidden = true;
      dropZone.hidden = true;
      splitWorkspace.hidden = false;

      updateRangeValidationUI();
    } catch (_error) {
      showToast('Could not read the PDF file. Ensure it is not corrupted or password-protected.', 'warning');
    }
  }

  // ----------------- 5. Extract Pages & Export New PDF -----------------

  /**
   * Copy selected pages into a new PDF document and trigger download.
   */
  async function extractSelectedPages() {
    if (!state.pdfDoc || state.isProcessing) return;

    const parsed = parsePageRanges(pageRangeInput.value, state.totalPages);
    if (!parsed.valid) {
      updateRangeValidationUI();
      return;
    }

    state.isProcessing = true;
    splitBtn.disabled = true;
    const originalBtnText = splitBtn.textContent;
    splitBtn.textContent = 'Extracting pages...';

    try {
      const newPdf = await window.PDFLib.PDFDocument.create();
      const zeroBasedIndices = parsed.pages.map((pageNum) => pageNum - 1);
      const copiedPages = await newPdf.copyPages(state.pdfDoc, zeroBasedIndices);

      for (const page of copiedPages) {
        newPdf.addPage(page);
      }

      const newPdfBytes = await newPdf.save();
      const blob = new Blob([newPdfBytes], { type: 'application/pdf' });

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(blob);

      const baseName = state.file.name.replace(/\.pdf$/i, '');
      state.resultFilename = `${baseName}-split.pdf`;

      splitResultInfo.textContent = `Extracted ${parsed.pages.length} page(s) successfully (${formatBytes(blob.size)}).`;
      splitResultBanner.hidden = false;

      triggerDownload(state.resultUrl, state.resultFilename);
      showToast('PDF split and ready for download!', 'success');
    } catch (_error) {
      showToast('An error occurred while creating the extracted PDF.', 'warning');
    } finally {
      state.isProcessing = false;
      splitBtn.textContent = originalBtnText;
      updateRangeValidationUI();
    }
  }

  // ----------------- 6. Quick Presets & Events -----------------

  function applyQuickRange(rangeString) {
    pageRangeInput.value = rangeString;
    updateRangeValidationUI();
  }

  chipFirstHalf.addEventListener('click', () => {
    if (!state.totalPages) return;
    const mid = Math.ceil(state.totalPages / 2);
    applyQuickRange(mid > 1 ? `1-${mid}` : '1');
  });

  chipSecondHalf.addEventListener('click', () => {
    if (!state.totalPages) return;
    const start = Math.floor(state.totalPages / 2) + 1;
    if (start > state.totalPages) {
      applyQuickRange('1');
    } else {
      applyQuickRange(start === state.totalPages ? String(start) : `${start}-${state.totalPages}`);
    }
  });

  chipOdd.addEventListener('click', () => {
    if (!state.totalPages) return;
    const odds = [];
    for (let p = 1; p <= state.totalPages; p += 2) odds.push(p);
    applyQuickRange(odds.join(', '));
  });

  chipEven.addEventListener('click', () => {
    if (!state.totalPages) return;
    const evens = [];
    for (let p = 2; p <= state.totalPages; p += 2) evens.push(p);
    if (evens.length === 0) {
      showToast('This document has only one page.', 'info');
      return;
    }
    applyQuickRange(evens.join(', '));
  });

  chipAll.addEventListener('click', () => {
    if (!state.totalPages) return;
    applyQuickRange(state.totalPages > 1 ? `1-${state.totalPages}` : '1');
  });

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['application/pdf'],
    acceptedExtensions: ['.pdf'],
    onFiles: handlePdfSelected,
    onInvalidFiles: () => {
      showToast('Please select a valid PDF file only.', 'warning');
    },
  });

  pageRangeInput.addEventListener('input', updateRangeValidationUI);
  splitBtn.addEventListener('click', extractSelectedPages);
  changeFileBtn.addEventListener('click', resetWorkspace);
  downloadSplitBtn.addEventListener('click', () => {
    if (state.resultUrl) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });
});

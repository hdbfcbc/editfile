/**
 * tools/extract-pdf-pages.js
 * Client-side Extract PDF Pages tool with synchronized range input, visual thumbnail selection,
 * pre-download summary preview, and single-PDF or separate-PDF ZIP export.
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
  const extractWorkspace = document.getElementById('extractWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const pageRangeInput = document.getElementById('pageRangeInput');
  const exportModeSelect = document.getElementById('exportModeSelect');
  const chipFirstHalf = document.getElementById('chipFirstHalf');
  const chipSecondHalf = document.getElementById('chipSecondHalf');
  const chipOdd = document.getElementById('chipOdd');
  const chipEven = document.getElementById('chipEven');
  const chipAll = document.getElementById('chipAll');
  const chipClear = document.getElementById('chipClear');
  const rangeFeedback = document.getElementById('rangeFeedback');
  const selectedSummary = document.getElementById('selectedSummary');
  const extractBtn = document.getElementById('extractBtn');
  const pagesGrid = document.getElementById('pagesGrid');
  const extractResultBanner = document.getElementById('extractResultBanner');
  const extractResultInfo = document.getElementById('extractResultInfo');
  const downloadExtractBtn = document.getElementById('downloadExtractBtn');

  const state = {
    fileName: '',
    originalBytes: null,
    pdfDoc: null,
    totalPages: 0,
    /** @type {number[]} */
    selectedPages: [],
    /** @type {Map<number, HTMLElement>} */
    cardMap: new Map(),
    renderToken: 0,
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

  /**
   * Format an array of 1-based page numbers into compact range notation (e.g., [1,2,3,5,8,9] -> "1-3, 5, 8-9").
   */
  function formatPagesToRanges(pages) {
    if (!pages || pages.length === 0) return '';
    const uniqueSorted = Array.from(new Set(pages)).sort((a, b) => a - b);
    const segments = [];
    let start = uniqueSorted[0];
    let prev = uniqueSorted[0];

    for (let i = 1; i < uniqueSorted.length; i++) {
      const current = uniqueSorted[i];
      if (current === prev + 1) {
        prev = current;
      } else {
        segments.push(start === prev ? `${start}` : `${start}-${prev}`);
        start = current;
        prev = current;
      }
    }
    segments.push(start === prev ? `${start}` : `${start}-${prev}`);
    return segments.join(', ');
  }

  /**
   * Synchronize thumbnail card highlight state with state.selectedPages.
   */
  function syncThumbnailSelectionUI() {
    const selectedSet = new Set(state.selectedPages);
    state.cardMap.forEach((card, pageNum) => {
      const isSelected = selectedSet.has(pageNum);
      card.classList.toggle('is-selected', isSelected);
      card.setAttribute('aria-pressed', String(isSelected));
    });
  }

  /**
   * Update live selection summary, button label, and disabled state.
   */
  function updateSelectionSummaryUI(isValid, errorMsg) {
    const count = state.selectedPages.length;
    const isSeparate = exportModeSelect.value === 'separate';

    if (isValid && count > 0) {
      rangeFeedback.className = 'range-feedback range-feedback--valid';
      rangeFeedback.textContent = `Ready to extract ${count} of ${state.totalPages} ${
        count === 1 ? 'page' : 'pages'
      }.`;

      const previewList =
        state.selectedPages.length <= 12
          ? state.selectedPages.join(', ')
          : `${state.selectedPages.slice(0, 10).join(', ')} ... +${state.selectedPages.length - 10} more`;

      selectedSummary.textContent = `${count} of ${state.totalPages} selected • Pages: ${previewList}`;
      extractBtn.textContent = isSeparate
        ? `Extract ${count} ${count === 1 ? 'Page' : 'Pages'} as ZIP`
        : `Extract ${count} ${count === 1 ? 'Page' : 'Pages'} & Download PDF`;
      extractBtn.disabled = state.isProcessing;
    } else {
      rangeFeedback.className = errorMsg ? 'range-feedback range-feedback--error' : 'range-feedback';
      rangeFeedback.textContent = errorMsg || 'Enter page ranges above or click thumbnails below to select pages.';
      selectedSummary.textContent = `0 of ${state.totalPages} pages selected`;
      extractBtn.textContent = isSeparate ? 'Extract & Download ZIP' : 'Extract & Download PDF';
      extractBtn.disabled = true;
    }

    syncThumbnailSelectionUI();
  }

  /**
   * Validate typed input in #pageRangeInput and update selected pages + thumbnails.
   */
  function handleRangeInputChange() {
    if (!state.pdfDoc) return;
    extractResultBanner.hidden = true;

    const raw = pageRangeInput.value.trim();
    if (!raw) {
      state.selectedPages = [];
      updateSelectionSummaryUI(false, '');
      return;
    }

    const parsed = parsePageRanges(raw, state.totalPages);
    if (parsed.valid) {
      state.selectedPages = parsed.pages;
      updateSelectionSummaryUI(true, '');
    } else {
      state.selectedPages = [];
      updateSelectionSummaryUI(false, parsed.error);
    }
  }

  /**
   * Programmatically set selected pages (from preset buttons or thumbnail clicks).
   */
  function applySelectedPages(pages) {
    extractResultBanner.hidden = true;
    state.selectedPages = pages.slice();
    pageRangeInput.value = formatPagesToRanges(state.selectedPages);
    updateSelectionSummaryUI(state.selectedPages.length > 0, '');
  }

  /**
   * Toggle a single page when its thumbnail card is clicked.
   */
  function togglePageSelection(pageNum) {
    if (state.isProcessing) return;
    const exists = state.selectedPages.includes(pageNum);
    const next = exists
      ? state.selectedPages.filter((p) => p !== pageNum)
      : state.selectedPages.concat(pageNum).sort((a, b) => a - b);
    applySelectedPages(next);
  }

  /**
   * Render interactive page thumbnails into #pagesGrid using pdf.js.
   */
  async function renderThumbnails(bytesCopy, token) {
    pagesGrid.innerHTML = '';
    state.cardMap.clear();

    // Build placeholder cards immediately so users can click pages right away
    for (let pageNum = 1; pageNum <= state.totalPages; pageNum++) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'page-thumb-card';
      card.setAttribute('aria-pressed', 'false');
      card.setAttribute('aria-label', `Toggle page ${pageNum}`);

      const badge = document.createElement('span');
      badge.className = 'page-thumb-card__badge';
      badge.textContent = `Page ${pageNum}`;

      const canvas = document.createElement('canvas');
      canvas.className = 'page-thumb-card__canvas';
      canvas.width = 160;
      canvas.height = 210;

      card.append(badge, canvas);
      card.addEventListener('click', () => togglePageSelection(pageNum));
      pagesGrid.appendChild(card);
      state.cardMap.set(pageNum, card);
    }

    syncThumbnailSelectionUI();

    if (typeof window.pdfjsLib === 'undefined') {
      return;
    }

    configurePdfJsWorker();

    try {
      const loadingTask = window.pdfjsLib.getDocument({ data: bytesCopy });
      const pdfJsDoc = await loadingTask.promise;

      for (let pageNum = 1; pageNum <= pdfJsDoc.numPages; pageNum++) {
        if (token !== state.renderToken) return;
        const card = state.cardMap.get(pageNum);
        if (!card) continue;
        const canvas = card.querySelector('canvas');
        if (!canvas) continue;

        try {
          const page = await pdfJsDoc.getPage(pageNum);
          const unscaled = page.getViewport({ scale: 1 });
          const targetWidth = 180;
          const scale = targetWidth / Math.max(1, unscaled.width);
          const viewport = page.getViewport({ scale });

          canvas.width = Math.max(1, Math.round(viewport.width));
          canvas.height = Math.max(1, Math.round(viewport.height));

          const ctx = canvas.getContext('2d');
          await page.render({ canvasContext: ctx, viewport }).promise;
        } catch (pageErr) {
          console.warn(`Thumbnail render skipped for page ${pageNum}:`, pageErr);
        }

        // Yield occasionally so large PDFs never freeze the browser
        if (pageNum % 6 === 0) {
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
      }
    } catch (err) {
      console.warn('pdf.js thumbnail preview fallback:', err);
    }
  }

  /**
   * Reset workspace state when switching to a different PDF file.
   */
  function resetWorkspace() {
    state.renderToken += 1;
    revokeResultUrl();
    state.fileName = '';
    state.originalBytes = null;
    state.pdfDoc = null;
    state.totalPages = 0;
    state.selectedPages = [];
    state.cardMap.clear();
    state.isProcessing = false;
    state.resultFilename = '';

    pagesGrid.innerHTML = '';
    pageRangeInput.value = '';
    rangeFeedback.textContent = '';
    rangeFeedback.className = 'range-feedback';
    selectedSummary.textContent = '0 pages selected';
    fileInput.value = '';
    extractBtn.disabled = true;
    extractResultBanner.hidden = true;
    extractWorkspace.hidden = true;
    dropZone.hidden = false;
  }

  /**
   * Load selected PDF file locally using pdf-lib and render visual thumbnails.
   */
  async function loadPdfFile(files) {
    const file = files[0];
    if (!file) return;

    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) {
      showToast('Please select a valid PDF (.pdf) file.', 'warning');
      return;
    }

    if (typeof window.PDFLib === 'undefined') {
      showToast('PDF engine is still loading; please try again in a moment.', 'warning');
      return;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const rawBytes = new Uint8Array(arrayBuffer);
      const pdfDoc = await window.PDFLib.PDFDocument.load(rawBytes);
      const totalPages = pdfDoc.getPageCount();

      if (totalPages === 0) {
        showToast('This PDF document contains 0 pages.', 'warning');
        return;
      }

      revokeResultUrl();
      state.renderToken += 1;
      const currentToken = state.renderToken;

      state.fileName = file.name;
      state.originalBytes = rawBytes;
      state.pdfDoc = pdfDoc;
      state.totalPages = totalPages;
      state.resultFilename = '';

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${totalPages} ${totalPages === 1 ? 'page' : 'pages'}`;

      dropZone.hidden = true;
      extractWorkspace.hidden = false;
      extractResultBanner.hidden = true;

      // Default sensible initial selection: page 1 (or 1-3 if multi-page)
      const defaultEnd = Math.min(totalPages, 3);
      const initialPages = Array.from({ length: defaultEnd }, (_, idx) => idx + 1);
      applySelectedPages(initialPages);

      // Render thumbnails asynchronously using a fresh copy so pdf.js worker never detaches originalBytes
      renderThumbnails(rawBytes.slice(), currentToken);
    } catch (error) {
      console.error('PDF load error:', error);
      showToast(
        'Could not open this PDF file. It may be corrupted or encrypted with a password.',
        'warning'
      );
    }
  }

  /**
   * Extract selected pages into a single PDF or a ZIP of individual PDFs and download immediately.
   */
  async function extractAndDownload() {
    if (!state.pdfDoc || state.selectedPages.length === 0 || state.isProcessing) return;

    const isSeparate = exportModeSelect.value === 'separate';
    if (isSeparate && typeof window.JSZip !== 'function') {
      showToast('ZIP archiver is still loading; please try again in a moment.', 'warning');
      return;
    }

    state.isProcessing = true;
    extractBtn.disabled = true;
    const prevLabel = extractBtn.textContent;
    extractBtn.textContent = 'Extracting pages...';

    try {
      const baseName = (state.fileName || 'document').replace(/\.pdf$/i, '') || 'document';
      const zeroBasedIndices = state.selectedPages.map((p) => p - 1);

      let outputBlob;
      let outputFilename;

      if (!isSeparate) {
        const newPdf = await window.PDFLib.PDFDocument.create();
        const copiedPages = await newPdf.copyPages(state.pdfDoc, zeroBasedIndices);
        copiedPages.forEach((page) => newPdf.addPage(page));

        const pdfBytes = await newPdf.save();
        outputBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        outputFilename = `${baseName}-extracted.pdf`;
      } else {
        const zip = new window.JSZip();
        for (let i = 0; i < zeroBasedIndices.length; i++) {
          const singlePdf = await window.PDFLib.PDFDocument.create();
          const [copiedPage] = await singlePdf.copyPages(state.pdfDoc, [zeroBasedIndices[i]]);
          singlePdf.addPage(copiedPage);
          const singleBytes = await singlePdf.save();
          const pageNum = state.selectedPages[i];
          zip.file(`${baseName}-page-${pageNum}.pdf`, singleBytes);
        }
        outputBlob = await zip.generateAsync({ type: 'blob' });
        outputFilename = `${baseName}-extracted-pages.zip`;
      }

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(outputBlob);
      state.resultFilename = outputFilename;

      triggerDownload(state.resultUrl, state.resultFilename);
      extractResultInfo.textContent = `Extracted ${state.selectedPages.length} of ${
        state.totalPages
      } ${state.selectedPages.length === 1 ? 'page' : 'pages'} into ${outputFilename} (${formatBytes(
        outputBlob.size
      )}).`;
      extractResultBanner.hidden = false;
      showToast('Pages extracted and downloaded successfully!', 'success');
    } catch (error) {
      console.error('PDF extract error:', error);
      showToast('An error occurred while extracting pages from this PDF.', 'warning');
    } finally {
      state.isProcessing = false;
      extractBtn.textContent = prevLabel;
      updateSelectionSummaryUI(state.selectedPages.length > 0, '');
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
  pageRangeInput.addEventListener('input', handleRangeInputChange);
  exportModeSelect.addEventListener('change', () => {
    extractResultBanner.hidden = true;
    updateSelectionSummaryUI(state.selectedPages.length > 0, '');
  });

  chipFirstHalf.addEventListener('click', () => {
    if (!state.totalPages) return;
    const mid = Math.ceil(state.totalPages / 2);
    applySelectedPages(Array.from({ length: mid }, (_, i) => i + 1));
  });

  chipSecondHalf.addEventListener('click', () => {
    if (!state.totalPages) return;
    const start = Math.floor(state.totalPages / 2) + 1;
    const pages = [];
    for (let p = start; p <= state.totalPages; p++) pages.push(p);
    applySelectedPages(pages);
  });

  chipOdd.addEventListener('click', () => {
    if (!state.totalPages) return;
    const pages = [];
    for (let p = 1; p <= state.totalPages; p += 2) pages.push(p);
    applySelectedPages(pages);
  });

  chipEven.addEventListener('click', () => {
    if (!state.totalPages) return;
    const pages = [];
    for (let p = 2; p <= state.totalPages; p += 2) pages.push(p);
    if (pages.length === 0) {
      showToast('This 1-page PDF has no even-numbered pages.', 'warning');
      return;
    }
    applySelectedPages(pages);
  });

  chipAll.addEventListener('click', () => {
    if (!state.totalPages) return;
    applySelectedPages(Array.from({ length: state.totalPages }, (_, i) => i + 1));
  });

  chipClear.addEventListener('click', () => {
    applySelectedPages([]);
  });

  extractBtn.addEventListener('click', extractAndDownload);

  downloadExtractBtn.addEventListener('click', () => {
    if (state.resultUrl && state.resultFilename) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });

  window.addEventListener('beforeunload', revokeResultUrl);
})();

/**
 * tools/pdf-to-images.js
 * Client-side PDF to Images converter (PNG / JPG) powered by pdf.js and JSZip.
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
  const pdfImagesWorkspace = document.getElementById('pdfImagesWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const imageFormatSelect = document.getElementById('imageFormatSelect');
  const scaleSelect = document.getElementById('scaleSelect');
  const pageRangeInput = document.getElementById('pageRangeInput');
  const rangeFeedback = document.getElementById('rangeFeedback');
  const convertBtn = document.getElementById('convertBtn');
  const downloadZipBtn = document.getElementById('downloadZipBtn');
  const progressBox = document.getElementById('progressBox');
  const progressBarFill = document.getElementById('progressBarFill');
  const progressText = document.getElementById('progressText');
  const cancelConvertBtn = document.getElementById('cancelConvertBtn');
  const resultsGrid = document.getElementById('resultsGrid');

  // Tool state
  const state = {
    originalBytes: null,
    fileName: '',
    totalPages: 0,
    isConverting: false,
    cancelRequested: false,
    /** @type {Array<{pageNum: number, filename: string, blob: Blob, url: string, width: number, height: number}>} */
    convertedImages: [],
  };

  function revokeConvertedUrls() {
    state.convertedImages.forEach((item) => {
      if (item.url) URL.revokeObjectURL(item.url);
    });
    state.convertedImages = [];
  }

  function isPdfFile(file) {
    if (!file) return false;
    return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
  }

  /**
   * Validate entered page range and return target 1-based page numbers.
   */
  function resolveTargetPages() {
    const raw = pageRangeInput.value.trim();
    if (!raw) {
      rangeFeedback.textContent = `All pages (${state.totalPages} pages) will be converted.`;
      rangeFeedback.className = 'range-feedback';
      return {
        valid: true,
        pages: Array.from({ length: state.totalPages }, (_, i) => i + 1),
      };
    }

    const parsed = parsePageRanges(raw, state.totalPages);
    if (!parsed.valid) {
      rangeFeedback.textContent = parsed.error;
      rangeFeedback.className = 'range-feedback range-feedback--error';
      return { valid: false, pages: [] };
    }

    rangeFeedback.textContent = `${parsed.pages.length} selected page(s) will be converted.`;
    rangeFeedback.className = 'range-feedback range-feedback--valid';
    return { valid: true, pages: parsed.pages };
  }

  /**
   * Append a rendered image result card with individual download button.
   */
  function appendImageResultCard(item) {
    const card = document.createElement('article');
    card.className = 'image-card';

    const thumbWrap = document.createElement('div');
    thumbWrap.className = 'image-card__preview-wrap';

    const img = document.createElement('img');
    img.className = 'image-card__preview';
    img.src = item.url;
    img.alt = `Page ${item.pageNum}`;

    const badge = document.createElement('span');
    badge.className = 'image-card__format-badge';
    badge.textContent = item.filename.endsWith('.jpg') ? 'JPG' : 'PNG';

    thumbWrap.appendChild(img);
    thumbWrap.appendChild(badge);

    const body = document.createElement('div');
    body.className = 'image-card__body';

    const title = document.createElement('h3');
    title.className = 'image-card__name';
    title.textContent = item.filename;

    const stats = document.createElement('div');
    stats.className = 'image-card__stats';

    const dimsSpan = document.createElement('span');
    dimsSpan.className = 'dims-badge';
    dimsSpan.textContent = `${item.width} × ${item.height}`;

    const sizeSpan = document.createElement('span');
    sizeSpan.textContent = formatBytes(item.blob.size);

    stats.appendChild(dimsSpan);
    stats.appendChild(sizeSpan);

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'btn btn--secondary btn--full';
    dlBtn.textContent = `Download Page ${item.pageNum}`;
    dlBtn.addEventListener('click', () => {
      triggerDownload(item.url, item.filename);
    });

    body.appendChild(title);
    body.appendChild(stats);
    body.appendChild(dlBtn);

    card.appendChild(thumbWrap);
    card.appendChild(body);
    resultsGrid.appendChild(card);
  }

  /**
   * Load uploaded PDF file and initialize controls.
   */
  async function loadPdfFile(files) {
    const file = files[0];
    if (!isPdfFile(file)) {
      showToast('Please select a valid PDF file.', 'warning');
      return;
    }

    if (typeof window.pdfjsLib === 'undefined' || !configurePdfJsWorker()) {
      showToast('PDF engine is still loading; please try again in a moment.', 'warning');
      return;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
      const pdfDoc = await loadingTask.promise;

      revokeConvertedUrls();
      resultsGrid.innerHTML = '';
      downloadZipBtn.hidden = true;
      progressBox.hidden = true;

      state.originalBytes = bytes;
      state.fileName = file.name;
      state.totalPages = pdfDoc.numPages;

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${pdfDoc.numPages} pages`;
      pageRangeInput.value = '';
      resolveTargetPages();

      dropZone.hidden = true;
      pdfImagesWorkspace.hidden = false;
    } catch (error) {
      console.error('Error loading PDF:', error);
      showToast('Could not read the PDF file. It may be corrupted or password-protected.', 'warning');
    }
  }

  /**
   * Render selected pages sequentially with white background backing and live progress.
   */
  async function convertPdfToImages() {
    if (!state.originalBytes || state.isConverting) return;

    const target = resolveTargetPages();
    if (!target.valid || target.pages.length === 0) {
      showToast('Please check your entered page numbers or ranges.', 'warning');
      return;
    }

    if (typeof window.pdfjsLib === 'undefined' || !configurePdfJsWorker()) {
      showToast('PDF rendering library is not ready yet.', 'warning');
      return;
    }

    revokeConvertedUrls();
    resultsGrid.innerHTML = '';
    downloadZipBtn.hidden = true;
    state.isConverting = true;
    state.cancelRequested = false;
    convertBtn.disabled = true;

    progressBox.hidden = false;
    progressBarFill.style.width = '0%';
    progressText.textContent = 'Preparing PDF pages...';

    const mimeType = imageFormatSelect.value;
    const ext = mimeType === 'image/jpeg' ? 'jpg' : 'png';
    const scale = Math.min(3, Math.max(1, Number(scaleSelect.value) || 2));
    const baseName = state.fileName.replace(/\.pdf$/i, '') || 'document';

    try {
      const loadingTask = window.pdfjsLib.getDocument({
        data: new Uint8Array(state.originalBytes.slice(0)),
      });
      const pdfDoc = await loadingTask.promise;
      const totalSelected = target.pages.length;

      for (let i = 0; i < totalSelected; i += 1) {
        if (state.cancelRequested) {
          progressText.textContent = `Conversion stopped after ${i} of ${totalSelected} page(s).`;
          showToast('Conversion stopped.', 'info');
          break;
        }

        const pageNum = target.pages[i];
        progressText.textContent = `Converting page ${pageNum} (${i + 1} of ${totalSelected})...`;

        const page = await pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));
        const ctx = canvas.getContext('2d');

        // Fill with white to prevent transparent PDFs from turning black in JPG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport }).promise;

        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob(
            (b) => (b ? resolve(b) : reject(new Error('Could not encode exported image.'))),
            mimeType,
            mimeType === 'image/jpeg' ? 0.92 : undefined
          );
        });

        const url = URL.createObjectURL(blob);
        const filename = `${baseName}-page-${String(pageNum).padStart(3, '0')}.${ext}`;
        const item = {
          pageNum,
          filename,
          blob,
          url,
          width: canvas.width,
          height: canvas.height,
        };

        state.convertedImages.push(item);
        appendImageResultCard(item);

        const pct = Math.round(((i + 1) / totalSelected) * 100);
        progressBarFill.style.width = `${pct}%`;
      }

      if (!state.cancelRequested && state.convertedImages.length > 0) {
        progressText.textContent = `Converted ${state.convertedImages.length} page(s) successfully!`;
        showToast(`Converted ${state.convertedImages.length} page(s) to images.`, 'success');
      }

      if (state.convertedImages.length > 0) {
        downloadZipBtn.hidden = false;
      }
    } catch (error) {
      console.error('PDF to Images conversion error:', error);
      showToast('An error occurred while converting PDF pages to images.', 'warning');
    } finally {
      state.isConverting = false;
      convertBtn.disabled = false;
    }
  }

  /**
   * Package all generated images into a ZIP archive and download it.
   */
  async function downloadAllAsZip() {
    if (state.convertedImages.length === 0) return;
    if (typeof window.JSZip === 'undefined') {
      showToast('ZIP library is still loading; please wait a moment.', 'warning');
      return;
    }

    downloadZipBtn.disabled = true;
    const prevText = downloadZipBtn.textContent;
    downloadZipBtn.textContent = 'Building ZIP archive...';

    try {
      const zip = new window.JSZip();
      state.convertedImages.forEach((item) => {
        zip.file(item.filename, item.blob);
      });

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const zipUrl = URL.createObjectURL(zipBlob);
      const baseName = state.fileName.replace(/\.pdf$/i, '') || 'pdf-images';
      triggerDownload(zipUrl, `${baseName}-images.zip`);
      setTimeout(() => URL.revokeObjectURL(zipUrl), 1500);
      showToast('ZIP archive created and downloaded successfully.', 'success');
    } catch (error) {
      console.error('ZIP creation error:', error);
      showToast('Could not create ZIP archive.', 'warning');
    } finally {
      downloadZipBtn.disabled = false;
      downloadZipBtn.textContent = prevText;
    }
  }

  pageRangeInput.addEventListener('input', () => {
    if (state.totalPages > 0) resolveTargetPages();
  });

  convertBtn.addEventListener('click', convertPdfToImages);
  downloadZipBtn.addEventListener('click', downloadAllAsZip);

  cancelConvertBtn.addEventListener('click', () => {
    if (state.isConverting) {
      state.cancelRequested = true;
    }
  });

  changeFileBtn.addEventListener('click', () => {
    state.cancelRequested = true;
    revokeConvertedUrls();
    state.originalBytes = null;
    state.totalPages = 0;
    resultsGrid.innerHTML = '';
    progressBox.hidden = true;
    downloadZipBtn.hidden = true;
    fileInput.value = '';
    pdfImagesWorkspace.hidden = true;
    dropZone.hidden = false;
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

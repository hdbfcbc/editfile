/**
 * tools/organize-pdf.js
 * Client-side Organize & Reorder PDF Pages tool using pdf.js and pdf-lib.
 */

(() => {
  'use strict';

  const {
    setupDropZone,
    configurePdfJsWorker,
    formatBytes,
    triggerDownload,
    showToast,
  } = window.AppShared;

  // DOM elements
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');
  const organizeWorkspace = document.getElementById('organizeWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const currentPagesCount = document.getElementById('currentPagesCount');
  const reverseOrderBtn = document.getElementById('reverseOrderBtn');
  const resetOrderBtn = document.getElementById('resetOrderBtn');
  const saveOrganizedBtn = document.getElementById('saveOrganizedBtn');
  const pagesGrid = document.getElementById('pagesGrid');
  const organizeResultBanner = document.getElementById('organizeResultBanner');
  const organizeResultInfo = document.getElementById('organizeResultInfo');
  const downloadOrganizedBtn = document.getElementById('downloadOrganizedBtn');

  // Tool state
  const state = {
    originalBytes: null,
    fileName: '',
    totalPages: 0,
    /** @type {Array<{id: string, originalIndex: number, rotation: number, thumbUrl: string}>} */
    pageItems: [],
    dragIndex: null,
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

  function normalizeAngle(deg) {
    return ((deg % 360) + 360) % 360;
  }

  /**
   * Move a page card from one index to another and re-render the grid.
   */
  function moveItem(fromIndex, toIndex) {
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= state.pageItems.length ||
      toIndex >= state.pageItems.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = state.pageItems.splice(fromIndex, 1);
    state.pageItems.splice(toIndex, 0, moved);
    organizeResultBanner.hidden = true;
    renderOrganizeGrid();
  }

  /**
   * Render all page thumbnail cards in their current state.pageItems order.
   */
  function renderOrganizeGrid() {
    pagesGrid.innerHTML = '';
    currentPagesCount.textContent = String(state.pageItems.length);
    saveOrganizedBtn.disabled = state.pageItems.length === 0;

    state.pageItems.forEach((item, index) => {
      const card = document.createElement('article');
      card.className = 'page-thumb-card';
      card.draggable = true;
      card.dataset.pos = String(index);

      const stage = document.createElement('div');
      stage.className = 'page-thumb-card__stage';

      if (item.thumbUrl) {
        const img = document.createElement('img');
        img.className = 'page-thumb-card__canvas';
        img.src = item.thumbUrl;
        img.alt = `Preview of original page ${item.originalIndex + 1}`;
        img.style.transform = `rotate(${item.rotation}deg)`;
        img.draggable = false;
        stage.appendChild(img);
      } else {
        const fallback = document.createElement('div');
        fallback.style.padding = '36px 12px';
        fallback.style.fontWeight = '700';
        fallback.style.color = '#64748b';
        fallback.textContent = `Page ${item.originalIndex + 1}`;
        stage.appendChild(fallback);
      }

      const badge = document.createElement('span');
      badge.className = 'page-thumb-card__badge';
      badge.textContent = `#${index + 1} (Orig ${item.originalIndex + 1})`;
      stage.appendChild(badge);

      if (item.rotation !== 0) {
        const rotBadge = document.createElement('span');
        rotBadge.className = 'page-thumb-card__rot-badge';
        rotBadge.textContent = `+${item.rotation}°`;
        stage.appendChild(rotBadge);
      }

      const footer = document.createElement('div');
      footer.className = 'page-thumb-card__footer';

      const numLabel = document.createElement('span');
      numLabel.className = 'page-thumb-card__num';
      numLabel.textContent = `Pos ${index + 1}`;

      const actions = document.createElement('div');
      actions.className = 'page-thumb-card__actions';

      // Move earlier (left in LTR)
      const prevBtn = document.createElement('button');
      prevBtn.type = 'button';
      prevBtn.className = 'icon-mini-btn';
      prevBtn.title = 'Move Earlier';
      prevBtn.textContent = '◀';
      prevBtn.disabled = index === 0;
      prevBtn.addEventListener('click', () => moveItem(index, index - 1));

      // Move later (right in LTR)
      const nextBtn = document.createElement('button');
      nextBtn.type = 'button';
      nextBtn.className = 'icon-mini-btn';
      nextBtn.title = 'Move Later';
      nextBtn.textContent = '▶';
      nextBtn.disabled = index === state.pageItems.length - 1;
      nextBtn.addEventListener('click', () => moveItem(index, index + 1));

      // Rotate 90 degrees clockwise
      const rotBtn = document.createElement('button');
      rotBtn.type = 'button';
      rotBtn.className = 'icon-mini-btn';
      rotBtn.title = 'Rotate 90° Right';
      rotBtn.textContent = '↻';
      rotBtn.addEventListener('click', () => {
        item.rotation = normalizeAngle(item.rotation + 90);
        organizeResultBanner.hidden = true;
        renderOrganizeGrid();
      });

      // Remove page from document
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-mini-btn icon-mini-btn--danger';
      delBtn.title = 'Delete This Page';
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', () => {
        if (state.pageItems.length <= 1) {
          showToast('At least 1 page must remain in the PDF.', 'warning');
          return;
        }
        state.pageItems.splice(index, 1);
        organizeResultBanner.hidden = true;
        renderOrganizeGrid();
      });

      actions.appendChild(prevBtn);
      actions.appendChild(nextBtn);
      actions.appendChild(rotBtn);
      actions.appendChild(delBtn);

      footer.appendChild(numLabel);
      footer.appendChild(actions);

      card.appendChild(stage);
      card.appendChild(footer);

      // Card drag & drop handlers
      card.addEventListener('dragstart', (event) => {
        state.dragIndex = index;
        card.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', String(index));
        }
      });

      card.addEventListener('dragover', (event) => {
        event.preventDefault();
        if (state.dragIndex !== null && state.dragIndex !== index) {
          card.classList.add('is-drop-target');
        }
      });

      card.addEventListener('dragleave', () => {
        card.classList.remove('is-drop-target');
      });

      card.addEventListener('drop', (event) => {
        event.preventDefault();
        card.classList.remove('is-drop-target');
        if (state.dragIndex !== null && state.dragIndex !== index) {
          moveItem(state.dragIndex, index);
        }
      });

      card.addEventListener('dragend', () => {
        state.dragIndex = null;
        pagesGrid.querySelectorAll('.page-thumb-card').forEach((el) => {
          el.classList.remove('is-dragging', 'is-drop-target');
        });
      });

      pagesGrid.appendChild(card);
    });
  }

  /**
   * Generate thumbnail DataURLs for fast drag-and-drop re-rendering.
   */
  async function generateThumbnails(bytes, token) {
    const hasPdfJs = typeof window.pdfjsLib !== 'undefined' && configurePdfJsWorker();
    if (!hasPdfJs) return;

    try {
      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
      const pdfDoc = await loadingTask.promise;

      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
        if (token !== state.renderToken) return;

        const page = await pdfDoc.getPage(pageNum);
        const viewport = page.getViewport({ scale: 0.4 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));

        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        if (token !== state.renderToken) return;
        const dataUrl = canvas.toDataURL('image/png');
        const target = state.pageItems.find((it) => it.originalIndex === pageNum - 1);
        if (target) {
          target.thumbUrl = dataUrl;
        }
        renderOrganizeGrid();
      }
    } catch (error) {
      console.error('Thumbnail generation error:', error);
    }
  }

  /**
   * Load selected PDF and populate sortable page items.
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

      revokeResultUrl();
      state.originalBytes = bytes;
      state.fileName = file.name;
      state.totalPages = total;
      state.renderToken += 1;
      state.pageItems = Array.from({ length: total }, (_, idx) => ({
        id: `page-${idx + 1}`,
        originalIndex: idx,
        rotation: 0,
        thumbUrl: '',
      }));

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${total} pages`;
      organizeResultBanner.hidden = true;

      dropZone.hidden = true;
      organizeWorkspace.hidden = false;

      renderOrganizeGrid();
      await generateThumbnails(bytes, state.renderToken);
    } catch (error) {
      console.error('Error loading PDF:', error);
      showToast('Could not open PDF file. It may be corrupted or password-protected.', 'warning');
    }
  }

  /**
   * Export new PDF preserving the updated order and per-page rotations.
   */
  async function saveOrganizedPdf() {
    if (!state.originalBytes || state.pageItems.length === 0) return;

    saveOrganizedBtn.disabled = true;
    const prevLabel = saveOrganizedBtn.textContent;
    saveOrganizedBtn.textContent = 'Building organized PDF...';

    try {
      const srcDoc = await window.PDFLib.PDFDocument.load(state.originalBytes);
      const destDoc = await window.PDFLib.PDFDocument.create();

      const indices = state.pageItems.map((it) => it.originalIndex);
      const copiedPages = await destDoc.copyPages(srcDoc, indices);

      copiedPages.forEach((page, i) => {
        const addedRot = state.pageItems[i].rotation || 0;
        if (addedRot !== 0) {
          const base = page.getRotation().angle || 0;
          page.setRotation(window.PDFLib.degrees(normalizeAngle(base + addedRot)));
        }
        destDoc.addPage(page);
      });

      const outBytes = await destDoc.save();
      const blob = new Blob([outBytes], { type: 'application/pdf' });

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(blob);
      const baseName = state.fileName.replace(/\.pdf$/i, '') || 'document';
      state.resultFilename = `${baseName}-organized.pdf`;

      triggerDownload(state.resultUrl, state.resultFilename);

      organizeResultInfo.textContent = `Saved organized PDF (${state.pageItems.length} pages, ${formatBytes(blob.size)}) successfully.`;
      organizeResultBanner.hidden = false;
      showToast('Pages organized and new PDF downloaded successfully.', 'success');
    } catch (error) {
      console.error('Error saving organized PDF:', error);
      showToast('An error occurred while saving the organized PDF.', 'warning');
    } finally {
      saveOrganizedBtn.textContent = prevLabel;
      saveOrganizedBtn.disabled = state.pageItems.length === 0;
    }
  }

  reverseOrderBtn.addEventListener('click', () => {
    state.pageItems.reverse();
    organizeResultBanner.hidden = true;
    renderOrganizeGrid();
  });

  resetOrderBtn.addEventListener('click', () => {
    const thumbMap = new Map(state.pageItems.map((it) => [it.originalIndex, it.thumbUrl]));
    const prevToken = state.renderToken;
    state.pageItems = Array.from({ length: state.totalPages }, (_, idx) => ({
      id: `page-${idx + 1}`,
      originalIndex: idx,
      rotation: 0,
      thumbUrl: thumbMap.get(idx) || '',
    }));
    organizeResultBanner.hidden = true;
    renderOrganizeGrid();

    if (state.pageItems.some((it) => !it.thumbUrl) && state.originalBytes) {
      generateThumbnails(state.originalBytes, prevToken);
    }
  });

  changeFileBtn.addEventListener('click', () => {
    state.renderToken += 1;
    revokeResultUrl();
    state.originalBytes = null;
    state.pageItems = [];
    pagesGrid.innerHTML = '';
    fileInput.value = '';
    organizeWorkspace.hidden = true;
    dropZone.hidden = false;
  });

  saveOrganizedBtn.addEventListener('click', saveOrganizedPdf);

  downloadOrganizedBtn.addEventListener('click', () => {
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

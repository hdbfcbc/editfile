'use strict';

/* ==========================================================================
   EditFileOS - Merge PDF Tool (tools/merge-pdf.js)
   Allows adding multiple PDF files, reordering via drag-and-drop or buttons,
   removing files, and merging into a single PDF locally using pdf-lib.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. DOM Elements -----------------
  const dropZone = document.getElementById('dropZone');
  const fileInput = document.getElementById('fileInput');

  const mergeWorkspace = document.getElementById('mergeWorkspace');
  const mergeSummary = document.getElementById('mergeSummary');
  const addMoreBtn = document.getElementById('addMoreBtn');
  const clearAllBtn = document.getElementById('clearAllBtn');
  const pdfList = document.getElementById('pdfList');

  const outputNameInput = document.getElementById('outputNameInput');
  const mergeBtn = document.getElementById('mergeBtn');

  const mergeResultBanner = document.getElementById('mergeResultBanner');
  const mergeResultInfo = document.getElementById('mergeResultInfo');
  const downloadMergedBtn = document.getElementById('downloadMergedBtn');

  // ----------------- 2. Tool State -----------------
  /** @type {Array<{id: number, file: File, bytes: ArrayBuffer, pageCount: number}>} */
  let pdfItems = [];
  let nextItemId = 1;
  let draggedItemId = null;
  let mergedResultUrl = null;
  let mergedFilename = 'merged-document.pdf';
  let isProcessing = false;

  // ----------------- 3. State & UI Helpers -----------------

  /**
   * Release previously generated merged Object URL to avoid memory leaks.
   */
  function revokeMergedUrl() {
    if (mergedResultUrl) {
      URL.revokeObjectURL(mergedResultUrl);
      mergedResultUrl = null;
    }
  }

  /**
   * Move a list item from one index to another and refresh the list.
   * @param {number} fromIndex
   * @param {number} toIndex
   */
  function moveItem(fromIndex, toIndex) {
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= pdfItems.length ||
      toIndex >= pdfItems.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = pdfItems.splice(fromIndex, 1);
    pdfItems.splice(toIndex, 0, moved);
    mergeResultBanner.hidden = true;
    renderPdfList();
  }

  /**
   * Remove a specific PDF file from the merge queue.
   * @param {number} itemId
   */
  function removeItem(itemId) {
    pdfItems = pdfItems.filter((item) => item.id !== itemId);
    mergeResultBanner.hidden = true;
    renderPdfList();
  }

  /**
   * Clear all PDF files and restore the drop zone.
   */
  function clearAllItems() {
    revokeMergedUrl();
    pdfItems = [];
    mergeResultBanner.hidden = true;
    renderPdfList();
  }

  /**
   * Render summary pills and the sortable list of PDF files.
   */
  function renderPdfList() {
    const hasItems = pdfItems.length > 0;
    mergeWorkspace.hidden = !hasItems;
    pdfList.innerHTML = '';

    if (!hasItems) {
      mergeSummary.innerHTML = '';
      mergeBtn.disabled = true;
      return;
    }

    const totalPages = pdfItems.reduce((sum, item) => sum + item.pageCount, 0);
    const totalBytes = pdfItems.reduce((sum, item) => sum + item.file.size, 0);

    mergeSummary.innerHTML = '';

    const filesPill = document.createElement('span');
    filesPill.className = 'summary-stats__pill';
    filesPill.textContent = `Files: ${pdfItems.length}`;

    const pagesPill = document.createElement('span');
    pagesPill.className = 'summary-stats__pill summary-stats__savings';
    pagesPill.textContent = `Total pages: ${totalPages}`;

    const sizePill = document.createElement('span');
    sizePill.className = 'summary-stats__pill';
    sizePill.dir = 'ltr';
    sizePill.textContent = formatBytes(totalBytes);

    mergeSummary.append(filesPill, pagesPill, sizePill);

    // Require at least 2 PDFs to merge
    mergeBtn.disabled = pdfItems.length < 2 || isProcessing;

    const fragment = document.createDocumentFragment();
    pdfItems.forEach((item, index) => {
      fragment.appendChild(createPdfListItem(item, index));
    });
    pdfList.appendChild(fragment);
  }

  /**
   * Build a draggable PDF list row with Up/Down and Delete buttons.
   * @param {Object} item
   * @param {number} index
   * @returns {HTMLLIElement}
   */
  function createPdfListItem(item, index) {
    const li = document.createElement('li');
    li.className = 'pdf-item';
    li.draggable = true;
    li.dataset.itemId = String(item.id);

    const main = document.createElement('div');
    main.className = 'pdf-item__main';

    const handle = document.createElement('span');
    handle.className = 'pdf-item__handle';
    handle.title = 'Drag to reorder';
    handle.setAttribute('aria-hidden', 'true');
    handle.textContent = '⋮⋮';

    const orderBadge = document.createElement('span');
    orderBadge.className = 'pdf-item__order';
    orderBadge.textContent = String(index + 1);

    const info = document.createElement('div');
    info.className = 'pdf-item__info';

    const nameEl = document.createElement('p');
    nameEl.className = 'pdf-item__name';
    nameEl.title = item.file.name;
    nameEl.textContent = item.file.name;

    const metaEl = document.createElement('span');
    metaEl.className = 'pdf-item__meta';
    metaEl.textContent = `${item.pageCount} ${item.pageCount === 1 ? 'page' : 'pages'} • ${formatBytes(item.file.size)}`;

    info.append(nameEl, metaEl);
    main.append(handle, orderBadge, info);

    const actions = document.createElement('div');
    actions.className = 'pdf-item__actions';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'icon-btn';
    upBtn.title = 'Move Up';
    upBtn.setAttribute('aria-label', `Move ${item.file.name} up`);
    upBtn.textContent = '▲';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => moveItem(index, index - 1));

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'icon-btn';
    downBtn.title = 'Move Down';
    downBtn.setAttribute('aria-label', `Move ${item.file.name} down`);
    downBtn.textContent = '▼';
    downBtn.disabled = index === pdfItems.length - 1;
    downBtn.addEventListener('click', () => moveItem(index, index + 1));

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'icon-btn icon-btn--danger';
    deleteBtn.title = 'Remove File';
    deleteBtn.setAttribute('aria-label', `Remove ${item.file.name}`);
    deleteBtn.textContent = '×';
    deleteBtn.addEventListener('click', () => removeItem(item.id));

    actions.append(upBtn, downBtn, deleteBtn);
    li.append(main, actions);

    // Drag and drop events for reordering rows
    li.addEventListener('dragstart', (event) => {
      draggedItemId = item.id;
      li.classList.add('is-dragging');
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(item.id));
      }
    });

    li.addEventListener('dragover', (event) => {
      event.preventDefault();
      if (draggedItemId !== null && draggedItemId !== item.id) {
        li.classList.add('is-drop-target');
      }
    });

    li.addEventListener('dragleave', () => {
      li.classList.remove('is-drop-target');
    });

    li.addEventListener('drop', (event) => {
      event.preventDefault();
      li.classList.remove('is-drop-target');
      if (draggedItemId === null || draggedItemId === item.id) return;

      const fromIdx = pdfItems.findIndex((entry) => entry.id === draggedItemId);
      const toIdx = pdfItems.findIndex((entry) => entry.id === item.id);
      moveItem(fromIdx, toIdx);
    });

    li.addEventListener('dragend', () => {
      draggedItemId = null;
      li.classList.remove('is-dragging');
      pdfList.querySelectorAll('.is-drop-target').forEach((el) => el.classList.remove('is-drop-target'));
    });

    return li;
  }

  // ----------------- 4. Load & Merge PDFs via pdf-lib -----------------

  /**
   * Read and validate incoming PDF files and append them to the queue.
   * @param {File[]} validFiles
   */
  async function handlePdfFilesAdded(validFiles) {
    if (typeof window.PDFLib === 'undefined') {
      showToast('Could not load pdf-lib. Please check your internet connection and retry.', 'warning');
      return;
    }

    let failedCount = 0;

    for (const file of validFiles) {
      try {
        const bytes = await file.arrayBuffer();
        const doc = await window.PDFLib.PDFDocument.load(bytes);
        const pageCount = doc.getPageCount();

        if (pageCount > 0) {
          pdfItems.push({
            id: nextItemId++,
            file,
            bytes,
            pageCount,
          });
        } else {
          failedCount += 1;
        }
      } catch (_error) {
        failedCount += 1;
      }
    }

    if (failedCount > 0) {
      showToast(
        `Could not read ${failedCount} PDF file(s) (possibly corrupted or password-protected).`,
        'warning'
      );
    }

    mergeResultBanner.hidden = true;
    renderPdfList();
  }

  /**
   * Merge all queued PDF files in their current order and download the result.
   */
  async function mergePdfFiles() {
    if (isProcessing) return;

    if (pdfItems.length < 2) {
      showToast('Please add at least 2 PDF files to merge.', 'warning');
      return;
    }

    if (typeof window.PDFLib === 'undefined') {
      showToast('Could not load pdf-lib. Please check your internet connection.', 'warning');
      return;
    }

    isProcessing = true;
    mergeBtn.disabled = true;
    const originalText = mergeBtn.textContent;
    mergeBtn.textContent = 'Merging PDF files...';

    try {
      const mergedPdf = await window.PDFLib.PDFDocument.create();

      for (const item of pdfItems) {
        const srcDoc = await window.PDFLib.PDFDocument.load(item.bytes);
        const copiedPages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
        for (const page of copiedPages) {
          mergedPdf.addPage(page);
        }
      }

      const mergedBytes = await mergedPdf.save();
      const blob = new Blob([mergedBytes], { type: 'application/pdf' });

      revokeMergedUrl();
      mergedResultUrl = URL.createObjectURL(blob);

      const rawName = (outputNameInput.value || 'merged-document')
        .trim()
        .replace(/[\\/:*?"<>|]/g, '-');
      mergedFilename = /\.pdf$/i.test(rawName) ? rawName : `${rawName || 'merged-document'}.pdf`;

      const totalPages = mergedPdf.getPageCount();
      mergeResultInfo.textContent = `Merged ${pdfItems.length} files (${totalPages} pages) successfully — ${formatBytes(blob.size)}`;
      mergeResultBanner.hidden = false;

      triggerDownload(mergedResultUrl, mergedFilename);
      showToast('PDF files merged successfully!', 'success');
    } catch (_error) {
      showToast('An error occurred while merging PDF files. Please verify your files.', 'warning');
    } finally {
      isProcessing = false;
      mergeBtn.textContent = originalText;
      mergeBtn.disabled = pdfItems.length < 2;
    }
  }

  // ----------------- 5. Event Listeners & Drop Zone Setup -----------------

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['application/pdf'],
    acceptedExtensions: ['.pdf'],
    onFiles: handlePdfFilesAdded,
    onInvalidFiles: (rejectedCount) => {
      showToast(`Ignored ${rejectedCount} unsupported file(s). Only PDF files are allowed.`, 'warning');
    },
  });

  addMoreBtn.addEventListener('click', () => fileInput.click());
  clearAllBtn.addEventListener('click', clearAllItems);
  mergeBtn.addEventListener('click', mergePdfFiles);
  downloadMergedBtn.addEventListener('click', () => {
    if (mergedResultUrl) {
      triggerDownload(mergedResultUrl, mergedFilename);
    }
  });
});

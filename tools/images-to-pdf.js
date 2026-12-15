/**
 * tools/images-to-pdf.js
 * Client-side Images to PDF converter powered by pdf-lib.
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
  const imagesWorkspace = document.getElementById('imagesWorkspace');
  const pageSizeSelect = document.getElementById('pageSizeSelect');
  const marginSelect = document.getElementById('marginSelect');
  const imagesCount = document.getElementById('imagesCount');
  const addMoreImagesBtn = document.getElementById('addMoreImagesBtn');
  const clearImagesBtn = document.getElementById('clearImagesBtn');
  const imagesQueue = document.getElementById('imagesQueue');
  const createPdfBtn = document.getElementById('createPdfBtn');
  const pdfResultBanner = document.getElementById('pdfResultBanner');
  const pdfResultInfo = document.getElementById('pdfResultInfo');
  const downloadPdfBtn = document.getElementById('downloadPdfBtn');

  // Standard PDF dimensions in points (72 DPI)
  const PAGE_SIZES = {
    'a4-portrait': [595.28, 841.89],
    'a4-landscape': [841.89, 595.28],
    letter: [612, 792],
  };

  // Tool state
  const state = {
    /** @type {Array<{id: string, file: File, previewUrl: string}>} */
    items: [],
    dragIndex: null,
    idSeq: 0,
    resultUrl: null,
    resultFilename: 'editfileos-images.pdf',
  };

  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  function clearPreviewUrls() {
    state.items.forEach((item) => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    });
  }

  function isSupportedImage(file) {
    if (!file) return false;
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    const name = file.name.toLowerCase();
    return (
      allowedTypes.includes(file.type) ||
      name.endsWith('.jpg') ||
      name.endsWith('.jpeg') ||
      name.endsWith('.png') ||
      name.endsWith('.webp')
    );
  }

  /**
   * Reorder an item in the image list and re-render.
   */
  function moveItem(fromIndex, toIndex) {
    if (
      fromIndex < 0 ||
      toIndex < 0 ||
      fromIndex >= state.items.length ||
      toIndex >= state.items.length ||
      fromIndex === toIndex
    ) {
      return;
    }
    const [moved] = state.items.splice(fromIndex, 1);
    state.items.splice(toIndex, 0, moved);
    pdfResultBanner.hidden = true;
    renderQueue();
  }

  /**
   * Render sortable image rows with drag-and-drop and Up/Down controls.
   */
  function renderQueue() {
    imagesQueue.innerHTML = '';
    imagesCount.textContent = String(state.items.length);
    createPdfBtn.disabled = state.items.length === 0;

    if (state.items.length === 0) {
      imagesWorkspace.hidden = true;
      dropZone.hidden = false;
      return;
    }

    dropZone.hidden = true;
    imagesWorkspace.hidden = false;

    state.items.forEach((item, index) => {
      const li = document.createElement('li');
      li.className = 'pdf-item';
      li.draggable = true;

      const infoWrap = document.createElement('div');
      infoWrap.className = 'pdf-item__info';

      const orderBadge = document.createElement('span');
      orderBadge.className = 'pdf-item__order';
      orderBadge.textContent = String(index + 1);

      const thumb = document.createElement('img');
      thumb.className = 'pdf-item__thumb';
      thumb.src = item.previewUrl;
      thumb.alt = item.file.name;
      thumb.draggable = false;

      const textBox = document.createElement('div');
      textBox.style.minWidth = '0';

      const nameEl = document.createElement('p');
      nameEl.className = 'pdf-item__name';
      nameEl.textContent = item.file.name;

      const metaEl = document.createElement('p');
      metaEl.className = 'pdf-item__meta';
      metaEl.textContent = formatBytes(item.file.size);

      textBox.appendChild(nameEl);
      textBox.appendChild(metaEl);

      infoWrap.appendChild(orderBadge);
      infoWrap.appendChild(thumb);
      infoWrap.appendChild(textBox);

      const actions = document.createElement('div');
      actions.className = 'pdf-item__actions';

      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'icon-btn';
      upBtn.title = 'Move Up';
      upBtn.textContent = '↑';
      upBtn.disabled = index === 0;
      upBtn.addEventListener('click', () => moveItem(index, index - 1));

      const downBtn = document.createElement('button');
      downBtn.type = 'button';
      downBtn.className = 'icon-btn';
      downBtn.title = 'Move Down';
      downBtn.textContent = '↓';
      downBtn.disabled = index === state.items.length - 1;
      downBtn.addEventListener('click', () => moveItem(index, index + 1));

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'icon-btn icon-btn--danger';
      removeBtn.title = 'Remove Image';
      removeBtn.textContent = '✕';
      removeBtn.addEventListener('click', () => {
        if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        state.items.splice(index, 1);
        pdfResultBanner.hidden = true;
        renderQueue();
      });

      actions.appendChild(upBtn);
      actions.appendChild(downBtn);
      actions.appendChild(removeBtn);

      li.appendChild(infoWrap);
      li.appendChild(actions);

      // Drag and drop events
      li.addEventListener('dragstart', (event) => {
        state.dragIndex = index;
        li.classList.add('is-dragging');
        if (event.dataTransfer) {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', String(index));
        }
      });

      li.addEventListener('dragover', (event) => {
        event.preventDefault();
        if (state.dragIndex !== null && state.dragIndex !== index) {
          li.classList.add('is-drop-target');
        }
      });

      li.addEventListener('dragleave', () => {
        li.classList.remove('is-drop-target');
      });

      li.addEventListener('drop', (event) => {
        event.preventDefault();
        li.classList.remove('is-drop-target');
        if (state.dragIndex !== null && state.dragIndex !== index) {
          moveItem(state.dragIndex, index);
        }
      });

      li.addEventListener('dragend', () => {
        state.dragIndex = null;
        imagesQueue.querySelectorAll('.pdf-item').forEach((row) => {
          row.classList.remove('is-dragging', 'is-drop-target');
        });
      });

      imagesQueue.appendChild(li);
    });
  }

  /**
   * Convert WebP or non-standard image bytes into PNG bytes via Canvas for pdf-lib embedding.
   */
  async function convertImageFileToPngBytes(file) {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image.'));
        el.src = objectUrl;
      });

      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);

      const pngBlob = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (blob) => (blob ? resolve(blob) : reject(new Error('PNG conversion failed.'))),
          'image/png'
        );
      });

      return new Uint8Array(await pngBlob.arrayBuffer());
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  /**
   * Embed JPG, PNG, or WebP images reliably into a pdf-lib document.
   */
  async function embedImage(pdfDoc, file) {
    const ext = file.name.toLowerCase();
    const isJpeg = file.type === 'image/jpeg' || ext.endsWith('.jpg') || ext.endsWith('.jpeg');
    const isPng = file.type === 'image/png' || ext.endsWith('.png');

    if (isJpeg) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return await pdfDoc.embedJpg(bytes);
      } catch (_) {
        const pngBytes = await convertImageFileToPngBytes(file);
        return await pdfDoc.embedPng(pngBytes);
      }
    }

    if (isPng) {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        return await pdfDoc.embedPng(bytes);
      } catch (_) {
        const pngBytes = await convertImageFileToPngBytes(file);
        return await pdfDoc.embedPng(pngBytes);
      }
    }

    const pngBytes = await convertImageFileToPngBytes(file);
    return await pdfDoc.embedPng(pngBytes);
  }

  /**
   * Add chosen images to the queue.
   */
  function addImages(files) {
    const valid = files.filter(isSupportedImage);
    const rejected = files.length - valid.length;

    if (rejected > 0) {
      showToast(`Ignored ${rejected} unsupported file(s). Only JPG, PNG, and WebP are accepted.`, 'warning');
    }

    if (valid.length === 0) return;

    valid.forEach((file) => {
      state.idSeq += 1;
      state.items.push({
        id: `img-${state.idSeq}`,
        file,
        previewUrl: URL.createObjectURL(file),
      });
    });

    pdfResultBanner.hidden = true;
    renderQueue();
  }

  /**
   * Build the final PDF document from queued images and download it.
   */
  async function createPdfFromImages() {
    if (state.items.length === 0) return;
    if (typeof window.PDFLib === 'undefined') {
      showToast('PDF library is still loading; please try again in a moment.', 'warning');
      return;
    }

    createPdfBtn.disabled = true;
    const prevLabel = createPdfBtn.textContent;
    createPdfBtn.textContent = 'Building PDF file...';

    try {
      const pdfDoc = await window.PDFLib.PDFDocument.create();
      const sizeKey = pageSizeSelect.value;
      const margin = Math.max(0, Number(marginSelect.value) || 0);

      for (let i = 0; i < state.items.length; i += 1) {
        const item = state.items[i];
        const embeddedImg = await embedImage(pdfDoc, item.file);
        const imgW = embeddedImg.width;
        const imgH = embeddedImg.height;

        if (sizeKey === 'fit') {
          const pageW = imgW + margin * 2;
          const pageH = imgH + margin * 2;
          const page = pdfDoc.addPage([pageW, pageH]);
          page.drawImage(embeddedImg, {
            x: margin,
            y: margin,
            width: imgW,
            height: imgH,
          });
        } else {
          const [pageW, pageH] = PAGE_SIZES[sizeKey] || PAGE_SIZES['a4-portrait'];
          const page = pdfDoc.addPage([pageW, pageH]);
          const availW = Math.max(10, pageW - margin * 2);
          const availH = Math.max(10, pageH - margin * 2);
          const scale = Math.min(availW / imgW, availH / imgH);
          const drawW = imgW * scale;
          const drawH = imgH * scale;
          const x = (pageW - drawW) / 2;
          const y = (pageH - drawH) / 2;

          page.drawImage(embeddedImg, {
            x,
            y,
            width: drawW,
            height: drawH,
          });
        }
      }

      const outBytes = await pdfDoc.save();
      const blob = new Blob([outBytes], { type: 'application/pdf' });

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(blob);
      state.resultFilename = 'editfileos-images.pdf';

      triggerDownload(state.resultUrl, state.resultFilename);

      pdfResultInfo.textContent = `Combined ${state.items.length} image(s) into a single PDF (${formatBytes(blob.size)}) successfully.`;
      pdfResultBanner.hidden = false;
      showToast('PDF created and downloaded successfully.', 'success');
    } catch (error) {
      console.error('Error creating PDF from images:', error);
      showToast('An error occurred while converting images to PDF. Please verify your images.', 'warning');
    } finally {
      createPdfBtn.textContent = prevLabel;
      createPdfBtn.disabled = state.items.length === 0;
    }
  }

  addMoreImagesBtn.addEventListener('click', () => {
    fileInput.value = '';
    fileInput.click();
  });

  clearImagesBtn.addEventListener('click', () => {
    clearPreviewUrls();
    revokeResultUrl();
    state.items = [];
    fileInput.value = '';
    pdfResultBanner.hidden = true;
    renderQueue();
  });

  createPdfBtn.addEventListener('click', createPdfFromImages);

  downloadPdfBtn.addEventListener('click', () => {
    if (state.resultUrl && state.resultFilename) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['image/jpeg', 'image/png', 'image/webp'],
    acceptedExtensions: ['.jpg', '.jpeg', '.png', '.webp'],
    onFiles: addImages,
    onInvalidFiles: () => {
      showToast('Only JPG, PNG, and WebP images are supported.', 'warning');
    },
  });
})();

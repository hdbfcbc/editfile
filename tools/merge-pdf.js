'use strict';

/* ==========================================================================
   أدواتي السريعة - أداة دمج ملفات PDF (tools/merge-pdf.js)
   تتيح إضافة عدة ملفات PDF، إعادة ترتيبها بالسحب أو الأزرار، حذف أي ملف،
   ثم دمجها في ملف PDF واحد محلياً داخل المتصفح عبر مكتبة pdf-lib.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. عناصر واجهة المستخدم (DOM) -----------------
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

  // ----------------- 2. حالة الأداة -----------------
  /** @type {Array<{id: number, file: File, bytes: ArrayBuffer, pageCount: number}>} */
  let pdfItems = [];
  let nextItemId = 1;
  let draggedItemId = null;
  let mergedResultUrl = null;
  let mergedFilename = 'merged-document.pdf';
  let isProcessing = false;

  // ----------------- 3. دوال مساعدة لإدارة الحالة والواجهة -----------------

  /**
   * تحرير رابط الملف المدمج السابق من الذاكرة
   */
  function revokeMergedUrl() {
    if (mergedResultUrl) {
      URL.revokeObjectURL(mergedResultUrl);
      mergedResultUrl = null;
    }
  }

  /**
   * تحريك عنصر في القائمة من فهرس إلى آخر وتحديث العرض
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
   * حذف ملف محدد من قائمة الدمج
   * @param {number} itemId
   */
  function removeItem(itemId) {
    pdfItems = pdfItems.filter((item) => item.id !== itemId);
    mergeResultBanner.hidden = true;
    renderPdfList();
  }

  /**
   * مسح جميع الملفات وإرجاع منطقة الرفع
   */
  function clearAllItems() {
    revokeMergedUrl();
    pdfItems = [];
    mergeResultBanner.hidden = true;
    renderPdfList();
  }

  /**
   * عرض شريط الملخص الإجمالي وقائمة الملفات القابلة لإعادة الترتيب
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
    filesPill.textContent = `الملفات: ${pdfItems.length}`;

    const pagesPill = document.createElement('span');
    pagesPill.className = 'summary-stats__pill summary-stats__savings';
    pagesPill.textContent = `إجمالي الصفحات: ${totalPages}`;

    const sizePill = document.createElement('span');
    sizePill.className = 'summary-stats__pill';
    sizePill.dir = 'ltr';
    sizePill.textContent = formatBytes(totalBytes);

    mergeSummary.append(filesPill, pagesPill, sizePill);

    // يتطلب الدمج وجود ملفين على الأقل
    mergeBtn.disabled = pdfItems.length < 2 || isProcessing;

    const fragment = document.createDocumentFragment();
    pdfItems.forEach((item, index) => {
      fragment.appendChild(createPdfListItem(item, index));
    });
    pdfList.appendChild(fragment);
  }

  /**
   * إنشاء صف عنصر PDF واحد مع دعم السحب والإفلات وأزرار الترتيب والحذف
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
    handle.title = 'اسحب لتغيير الترتيب';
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
    metaEl.textContent = `${item.pageCount} صفحة • ${formatBytes(item.file.size)}`;

    info.append(nameEl, metaEl);
    main.append(handle, orderBadge, info);

    // أزرار التحريك للأعلى والأسفل والحذف
    const actions = document.createElement('div');
    actions.className = 'pdf-item__actions';

    const upBtn = document.createElement('button');
    upBtn.type = 'button';
    upBtn.className = 'icon-btn';
    upBtn.title = 'تحريك للأعلى';
    upBtn.setAttribute('aria-label', `تحريك ${item.file.name} للأعلى`);
    upBtn.textContent = '▲';
    upBtn.disabled = index === 0;
    upBtn.addEventListener('click', () => moveItem(index, index - 1));

    const downBtn = document.createElement('button');
    downBtn.type = 'button';
    downBtn.className = 'icon-btn';
    downBtn.title = 'تحريك للأسفل';
    downBtn.setAttribute('aria-label', `تحريك ${item.file.name} للأسفل`);
    downBtn.textContent = '▼';
    downBtn.disabled = index === pdfItems.length - 1;
    downBtn.addEventListener('click', () => moveItem(index, index + 1));

    const deleteBtn = document.createElement('button');
    deleteBtn.type = 'button';
    deleteBtn.className = 'icon-btn icon-btn--danger';
    deleteBtn.title = 'حذف الملف';
    deleteBtn.setAttribute('aria-label', `حذف ${item.file.name}`);
    deleteBtn.textContent = '×';
    deleteBtn.addEventListener('click', () => removeItem(item.id));

    actions.append(upBtn, downBtn, deleteBtn);
    li.append(main, actions);

    // أحداث السحب والإفلات لإعادة ترتيب الصفوف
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

  // ----------------- 4. استقبال ملفات PDF ودمجها عبر pdf-lib -----------------

  /**
   * قراءة ملفات PDF المضافة والتحقق من سلامتها ثم إضافتها للقائمة
   * @param {File[]} validFiles
   */
  async function handlePdfFilesAdded(validFiles) {
    if (typeof window.PDFLib === 'undefined') {
      showToast('تعذر تحميل مكتبة pdf-lib. تأكد من اتصالك بالإنترنت ثم أعد المحاولة.', 'warning');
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
        `تعذر قراءة ${failedCount} ملف PDF (قد يكون تالفاً أو محمياً بكلمة مرور).`,
        'warning'
      );
    }

    mergeResultBanner.hidden = true;
    renderPdfList();
  }

  /**
   * دمج جميع ملفات PDF بالترتيب الحالي وتوليد ملف PDF موحد للتحميل
   */
  async function mergePdfFiles() {
    if (isProcessing) return;

    if (pdfItems.length < 2) {
      showToast('يرجى إضافة ملفين PDF على الأقل لإتمام عملية الدمج.', 'warning');
      return;
    }

    if (typeof window.PDFLib === 'undefined') {
      showToast('تعذر تحميل مكتبة pdf-lib. تأكد من اتصالك بالإنترنت.', 'warning');
      return;
    }

    isProcessing = true;
    mergeBtn.disabled = true;
    const originalText = mergeBtn.textContent;
    mergeBtn.textContent = 'جاري دمج الملفات...';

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
      mergeResultInfo.textContent = `تم دمج ${pdfItems.length} ملفات (${totalPages} صفحة) بنجاح — ${formatBytes(blob.size)}`;
      mergeResultBanner.hidden = false;

      triggerDownload(mergedResultUrl, mergedFilename);
      showToast('تم دمج ملفات PDF بنجاح!', 'success');
    } catch (_error) {
      showToast('حدث خطأ أثناء دمج ملفات PDF. تأكد من سلامة الملفات.', 'warning');
    } finally {
      isProcessing = false;
      mergeBtn.textContent = originalText;
      mergeBtn.disabled = pdfItems.length < 2;
    }
  }

  // ----------------- 5. ربط الأحداث وتهيئة السحب والإفلات -----------------

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['application/pdf'],
    acceptedExtensions: ['.pdf'],
    onFiles: handlePdfFilesAdded,
    onInvalidFiles: (rejectedCount) => {
      showToast(`تم تجاهل ${rejectedCount} ملف غير مدعوم. يرجى اختيار ملفات PDF فقط.`, 'warning');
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

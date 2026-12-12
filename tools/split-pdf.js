'use strict';

/* ==========================================================================
   أدواتي السريعة - أداة تقسيم ملفات PDF (tools/split-pdf.js)
   تعتمد على مكتبة pdf-lib للمعالجة المحلية 100% داخل متصفح المستخدم،
   وتستخدم الدوال المشتركة من js/shared.js.
   ========================================================================== */

document.addEventListener('DOMContentLoaded', () => {
  const { setupDropZone, formatBytes, triggerDownload, showToast } = window.AppShared;

  // ----------------- 1. عناصر واجهة المستخدم (DOM) -----------------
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

  // ----------------- 2. حالة الأداة -----------------
  const state = {
    file: null,
    pdfDoc: null,
    totalPages: 0,
    resultUrl: null,
    resultFilename: '',
    isProcessing: false,
  };

  // ----------------- 3. دوال مساعدة لتحليل النطاقات وتجهيز الملفات -----------------

  /**
   * تحويل الأرقام العربية الشرقية (٠-٩) والفاصلة العربية (،) إلى صيغة قياسية
   * @param {string} text
   * @returns {string}
   */
  function normalizeRangeString(text) {
    const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
    return String(text || '')
      .replace(/[٠-٩]/g, (d) => String(arabicDigits.indexOf(d)))
      .replace(/،/g, ',')
      .replace(/[–—]/g, '-')
      .trim();
  }

  /**
   * تحليل نص النطاقات (مثل "1-3, 5") والتحقق من صحته مقارنة بإجمالي صفحات الملف
   * @param {string} rawInput
   * @param {number} totalPages
   * @returns {{valid: boolean, pages: number[], error: string}}
   */
  function parsePageRanges(rawInput, totalPages) {
    const cleaned = normalizeRangeString(rawInput);
    if (!cleaned) {
      return { valid: false, pages: [], error: 'يرجى كتابة أرقام الصفحات أو النطاقات المطلوبة.' };
    }

    const parts = cleaned
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      return { valid: false, pages: [], error: 'صيغة النطاق غير صالحة.' };
    }

    const selectedSet = new Set();

    for (const part of parts) {
      if (/^\d+$/.test(part)) {
        const pageNum = Number(part);
        if (pageNum < 1 || pageNum > totalPages) {
          return {
            valid: false,
            pages: [],
            error: `رقم الصفحة (${pageNum}) خارج النطاق المتاح (1 إلى ${totalPages}).`,
          };
        }
        selectedSet.add(pageNum);
      } else if (/^\d+\s*-\s*\d+$/.test(part)) {
        const [startStr, endStr] = part.split('-').map((s) => s.trim());
        const start = Number(startStr);
        const end = Number(endStr);

        if (start < 1 || end > totalPages || start > end) {
          return {
            valid: false,
            pages: [],
            error: `النطاق (${start}-${end}) غير صالح؛ يجب أن يكون بين 1 و ${totalPages}.`,
          };
        }

        for (let p = start; p <= end; p += 1) {
          selectedSet.add(p);
        }
      } else {
        return {
          valid: false,
          pages: [],
          error: `الصيغة "${part}" غير مفهومة. استخدم أرقاماً ونطاقات مثل: 1-3, 5`,
        };
      }
    }

    const pages = Array.from(selectedSet);
    return { valid: true, pages, error: '' };
  }

  /**
   * تحديث رسالة التحقق الفورية وحالة زر الاستخراج عند كتابة النطاق
   */
  function updateRangeValidationUI() {
    if (!state.pdfDoc) return;

    const parsed = parsePageRanges(pageRangeInput.value, state.totalPages);
    if (parsed.valid) {
      rangeFeedback.className = 'range-feedback range-feedback--valid';
      rangeFeedback.textContent = `سيتم استخراج ${parsed.pages.length} صفحة من أصل ${state.totalPages}.`;
      splitBtn.disabled = state.isProcessing;
    } else {
      rangeFeedback.className = 'range-feedback range-feedback--error';
      rangeFeedback.textContent = parsed.error;
      splitBtn.disabled = true;
    }
  }

  /**
   * تحرير رابط التحميل المؤقت السابق
   */
  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  /**
   * إعادة تعيين مساحة العمل لاختيار ملف PDF جديد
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

  // ----------------- 4. تحميل وقراءة ملف PDF محلياً -----------------

  /**
   * قراءة ملف PDF المرفوع وعرض عدد صفحاته الإجمالي
   * @param {File[]} validFiles
   */
  async function handlePdfSelected(validFiles) {
    const file = validFiles[0];
    if (!file) return;

    if (typeof window.PDFLib === 'undefined') {
      showToast('تعذر تحميل مكتبة pdf-lib. تأكد من اتصالك بالإنترنت ثم أعد المحاولة.', 'warning');
      return;
    }

    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdfDoc = await window.PDFLib.PDFDocument.load(arrayBuffer);
      const totalPages = pdfDoc.getPageCount();

      if (totalPages < 1) {
        showToast('ملف PDF المختار لا يحتوي على صفحات صالحة.', 'warning');
        return;
      }

      revokeResultUrl();
      state.file = file;
      state.pdfDoc = pdfDoc;
      state.totalPages = totalPages;

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `إجمالي الصفحات: ${totalPages}`;

      // تعيين نطاق افتراضي ذكي عند فتح الملف
      pageRangeInput.value = totalPages > 1 ? `1-${Math.ceil(totalPages / 2)}` : '1';
      splitResultBanner.hidden = true;
      dropZone.hidden = true;
      splitWorkspace.hidden = false;

      updateRangeValidationUI();
    } catch (_error) {
      showToast('تعذر قراءة ملف PDF. تأكد من أنه غير تالف أو محمي بكلمة مرور.', 'warning');
    }
  }

  // ----------------- 5. استخراج الصفحات وإنشاء ملف PDF جديد -----------------

  /**
   * استخراج الصفحات المحددة وتوليد ملف PDF جديد للتحميل الفوري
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
    splitBtn.textContent = 'جاري استخراج الصفحات...';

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

      splitResultInfo.textContent = `تم استخراج ${parsed.pages.length} صفحة بنجاح (${formatBytes(blob.size)}).`;
      splitResultBanner.hidden = false;

      triggerDownload(state.resultUrl, state.resultFilename);
      showToast('تم تقسيم ملف PDF وتجهيزه للتحميل بنجاح!', 'success');
    } catch (_error) {
      showToast('حدث خطأ أثناء إنشاء ملف PDF الجديد.', 'warning');
    } finally {
      state.isProcessing = false;
      splitBtn.textContent = originalBtnText;
      updateRangeValidationUI();
    }
  }

  // ----------------- 6. أزرار الاختيار السريع وربط الأحداث -----------------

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
      showToast('هذا الملف يحتوي على صفحة واحدة فقط.', 'info');
      return;
    }
    applyQuickRange(evens.join(', '));
  });

  chipAll.addEventListener('click', () => {
    if (!state.totalPages) return;
    applyQuickRange(state.totalPages > 1 ? `1-${state.totalPages}` : '1');
  });

  // تفعيل منطقة السحب والإفلات المشتركة لملفات PDF
  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: ['application/pdf'],
    acceptedExtensions: ['.pdf'],
    onFiles: handlePdfSelected,
    onInvalidFiles: () => {
      showToast('يرجى اختيار ملف بصيغة PDF فقط.', 'warning');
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

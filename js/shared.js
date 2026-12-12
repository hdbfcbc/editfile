'use strict';

/* ==========================================================================
   أدواتي السريعة - الملف المشترك (js/shared.js)
   يوفر هذا الملف وظائف مشتركة لجميع صفحات الموقع:
   1. كتالوج الأدوات الموحد (8 أدوات PDF + 5 أدوات صور وتحويل)
   2. توليد شريط التنقل العلوي بالقوائم المنسدلة والفوتر متعدد الأعمدة
   3. إدارة قوائم الجوال، القوائم المنسدلة، وتبويبات التصفية في الصفحة الرئيسية
   4. دالة مشتركة لتهيئة السحب والإفلات (Drag & Drop)
   5. دوال مساعدة مشتركة (parsePageRanges، configurePdfJsWorker، formatBytes، triggerDownload، showToast)
   ========================================================================== */

(function (global) {
  let windowDragGuardAttached = false;

  // ----------------- 1. كتالوج الأدوات الموحد -----------------

  /** @type {ReadonlyArray<{id: string, title: string, path: string, available: boolean}>} */
  const PDF_TOOLS = Object.freeze([
    { id: 'merge-pdf', title: 'دمج ملفات PDF', path: 'tools/merge-pdf.html', available: true },
    { id: 'split-pdf', title: 'تقسيم ملفات PDF', path: 'tools/split-pdf.html', available: true },
    { id: 'remove-pages', title: 'حذف صفحات PDF', path: 'tools/remove-pages.html', available: false },
    { id: 'rotate-pdf', title: 'تدوير صفحات PDF', path: 'tools/rotate-pdf.html', available: false },
    { id: 'organize-pdf', title: 'تنظيم صفحات PDF', path: 'tools/organize-pdf.html', available: false },
    { id: 'page-numbers', title: 'ترقيم صفحات PDF', path: 'tools/page-numbers.html', available: false },
    { id: 'watermark-pdf', title: 'علامة مائية على PDF', path: 'tools/watermark-pdf.html', available: false },
    { id: 'pdf-to-text', title: 'استخراج النص من PDF', path: 'tools/pdf-to-text.html', available: false },
  ]);

  /** @type {ReadonlyArray<{id: string, title: string, path: string, available: boolean}>} */
  const IMAGE_TOOLS = Object.freeze([
    { id: 'compress-image', title: 'ضغط وتصغير الصور', path: 'tools/compress-image.html', available: true },
    { id: 'upscale-image', title: 'رفع جودة الصور 4K', path: 'tools/upscale-image.html', available: true },
    { id: 'convert-image', title: 'تغيير الأبعاد وتحويل الصيغ', path: 'tools/convert-image.html', available: false },
    { id: 'images-to-pdf', title: 'تحويل الصور إلى PDF', path: 'tools/images-to-pdf.html', available: false },
    { id: 'pdf-to-images', title: 'تحويل PDF إلى صور', path: 'tools/pdf-to-images.html', available: false },
  ]);

  /**
   * الحصول على المسار الأساسي النسبي للصفحة الحالية
   * ("" في الصفحة الرئيسية و "../" في صفحات مجلد tools/)
   * لضمان عمل الموقع بسلاسة سواء على خادم ويب أو بفتحه مباشرة عبر file://
   * @returns {string}
   */
  function getBasePath() {
    return document.body?.dataset?.basePath || '';
  }

  /**
   * الحصول على معرّف الصفحة الحالية لتحديد الرابط النشط في الشريط العلوي
   * @returns {string}
   */
  function getCurrentPage() {
    return document.body?.dataset?.page || '';
  }

  /**
   * بناء عناصر القائمة المنسدلة لقسم معين من الأدوات
   * @param {ReadonlyArray<{id: string, title: string, path: string}>} tools
   * @param {string} basePath
   * @param {string} currentPage
   * @returns {string}
   */
  function buildDropdownItemsHtml(tools, basePath, currentPage) {
    return tools
      .map((tool) => {
        if (!tool.available) {
          return `
            <button
              type="button"
              class="nav-dropdown__item nav-dropdown__item--soon"
              data-coming-soon="أداة ${tool.title} قيد التطوير وستتوفر قريباً على EditFileOS!"
            >
              <span>${tool.title}</span>
              <span class="badge-soon">قريباً</span>
            </button>
          `;
        }
        const isActive = currentPage === tool.id;
        return `
          <a
            href="${basePath}${tool.path}"
            class="nav-dropdown__item ${isActive ? 'nav-dropdown__item--active' : ''}"
            ${isActive ? 'aria-current="page"' : ''}
          >
            ${tool.title}
          </a>
        `;
      })
      .join('');
  }

  // ----------------- 2. توليد الشريط العلوي والفوتر -----------------

  /**
   * توليد الشريط العلوي الموحد بالقوائم المنسدلة وحقنه داخل عنصر الرأس
   * @param {string} selector
   */
  function renderHeader(selector = '#site-header') {
    const headerEl = document.querySelector(selector);
    if (!headerEl) return;

    const basePath = getBasePath();
    const currentPage = getCurrentPage();
    const isPdfActive = PDF_TOOLS.some((tool) => tool.id === currentPage);
    const isImageActive = IMAGE_TOOLS.some((tool) => tool.id === currentPage);

    headerEl.className = 'navbar';
    headerEl.innerHTML = `
      <div class="container navbar__inner">
        <a href="${basePath}index.html" class="brand" aria-label="EditFileOS - الصفحة الرئيسية">
          <span class="brand__icon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
            </svg>
          </span>
          <span class="brand__text">EditFileOS</span>
        </a>

        <button
          type="button"
          id="mobileNavToggle"
          class="navbar__toggle"
          aria-expanded="false"
          aria-controls="mainNav"
          aria-label="فتح أو إغلاق قائمة التنقل"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="3" y1="6" x2="21" y2="6"></line>
            <line x1="3" y1="12" x2="21" y2="12"></line>
            <line x1="3" y1="18" x2="21" y2="18"></line>
          </svg>
        </button>

        <nav id="mainNav" class="nav" aria-label="التنقل الرئيسي">
          <a
            href="${basePath}index.html"
            class="nav__link ${currentPage === 'home' ? 'nav__link--active' : ''}"
            ${currentPage === 'home' ? 'aria-current="page"' : ''}
          >
            كل الأدوات
          </a>

          <!-- القائمة المنسدلة لأدوات PDF -->
          <div class="nav-dropdown" data-dropdown="pdf">
            <button
              type="button"
              class="nav__link nav-dropdown__trigger ${isPdfActive ? 'nav__link--active' : ''}"
              aria-expanded="false"
              aria-haspopup="true"
            >
              <span>أدوات PDF</span>
              <svg class="nav-dropdown__caret" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <div class="nav-dropdown__menu" role="menu" aria-label="أدوات PDF">
              ${buildDropdownItemsHtml(PDF_TOOLS, basePath, currentPage)}
            </div>
          </div>

          <!-- القائمة المنسدلة لأدوات الصور والتحويل -->
          <div class="nav-dropdown" data-dropdown="image">
            <button
              type="button"
              class="nav__link nav-dropdown__trigger ${isImageActive ? 'nav__link--active' : ''}"
              aria-expanded="false"
              aria-haspopup="true"
            >
              <span>أدوات الصور والتحويل</span>
              <svg class="nav-dropdown__caret" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <div class="nav-dropdown__menu" role="menu" aria-label="أدوات الصور والتحويل">
              ${buildDropdownItemsHtml(IMAGE_TOOLS, basePath, currentPage)}
            </div>
          </div>

          <a href="${basePath}index.html#faq" class="nav__link">
            الأسئلة الشائعة
          </a>
        </nav>
      </div>
    `;
  }

  /**
   * توليد الفوتر الموحد متعدد الأعمدة وحقنه داخل عنصر التذييل
   * @param {string} selector
   */
  function renderFooter(selector = '#site-footer') {
    const footerEl = document.querySelector(selector);
    if (!footerEl) return;

    const basePath = getBasePath();
    const year = new Date().getFullYear();

    const pdfLinksHtml = PDF_TOOLS.filter((tool) => tool.available)
      .map((tool) => `<a href="${basePath}${tool.path}">${tool.title}</a>`)
      .join('');

    const imageLinksHtml = IMAGE_TOOLS.filter((tool) => tool.available)
      .map((tool) => `<a href="${basePath}${tool.path}">${tool.title}</a>`)
      .join('');

    footerEl.className = 'footer';
    footerEl.innerHTML = `
      <div class="container footer__grid">
        <div class="footer__info">
          <p class="footer__brand">
            © ${year} <strong>EditFileOS</strong> — منصة أدوات ويب متكاملة تعمل بالكامل داخل متصفحك.
          </p>
          <p class="footer__privacy">
            المعالجة محلية 100% داخل متصفحك — لا يتم رفع أي ملفات لسيرفر خارجي.
          </p>
          <div class="footer__links footer__links--compact">
            <a href="${basePath}index.html">كل الأدوات</a>
            <a href="${basePath}index.html#faq">الأسئلة الشائعة</a>
          </div>
        </div>

        <nav class="footer__col" aria-label="روابط أدوات PDF">
          <h3 class="footer__col-title">أدوات PDF</h3>
          <div class="footer__links footer__links--col">
            ${pdfLinksHtml}
          </div>
        </nav>

        <nav class="footer__col" aria-label="روابط أدوات الصور والتحويل">
          <h3 class="footer__col-title">أدوات الصور والتحويل</h3>
          <div class="footer__links footer__links--col">
            ${imageLinksHtml}
          </div>
        </nav>
      </div>
    `;
  }

  // ----------------- 3. الإشعارات والسحب والإفلات -----------------

  /**
   * إظهار رسالة إشعار مؤقتة للمستخدم (Toast)
   * @param {string} message نص الرسالة
   * @param {'info'|'success'|'warning'} type نوع التنبيه
   */
  function showToast(message, type = 'info') {
    let container = document.getElementById('toastContainer');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toastContainer';
      container.className = 'toast-container';
      container.setAttribute('aria-live', 'polite');
      container.setAttribute('aria-atomic', 'true');
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast toast--${type}`;
    toast.textContent = message;
    container.appendChild(toast);

    setTimeout(() => {
      toast.remove();
    }, 3600);
  }

  /**
   * تهيئة منطقة السحب والإفلات واختيار الملفات بشكل مشترك وقابل لإعادة الاستخدام
   * @param {Object} options
   * @param {HTMLElement} options.dropZone عنصر منطقة السحب والإفلات
   * @param {HTMLInputElement} options.fileInput حقل إدخال الملفات المخفي
   * @param {string[]} [options.acceptedTypes] أنواع MIME المسموحة
   * @param {string[]} [options.acceptedExtensions] امتدادات الملفات المسموحة احتياطياً (مثل ['.pdf'])
   * @param {Function} options.onFiles دالة تُستدعى عند وجود ملفات صالحة
   * @param {Function} [options.onInvalidFiles] دالة تُستدعى عند رفض ملفات غير مدعومة
   */
  function setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes = [],
    acceptedExtensions = [],
    onFiles,
    onInvalidFiles,
  }) {
    if (!dropZone || !fileInput) return;

    // منع المتصفح من فتح الملفات في تبويب جديد عند إفلاتها خارج المنطقة المخصصة
    if (!windowDragGuardAttached) {
      window.addEventListener('dragover', (event) => event.preventDefault());
      window.addEventListener('drop', (event) => event.preventDefault());
      windowDragGuardAttached = true;
    }

    /**
     * التحقق من قبول الملف حسب نوع MIME أو امتداده (مفيد لملفات PDF على ويندوز)
     * @param {File} file
     * @returns {boolean}
     */
    function isFileAccepted(file) {
      const hasTypes = acceptedTypes && acceptedTypes.length > 0;
      const hasExts = acceptedExtensions && acceptedExtensions.length > 0;
      if (!hasTypes && !hasExts) return true;

      if (hasTypes && file.type && acceptedTypes.includes(file.type)) {
        return true;
      }
      if (hasExts) {
        const lowerName = (file.name || '').toLowerCase();
        return acceptedExtensions.some((ext) => lowerName.endsWith(ext.toLowerCase()));
      }
      return false;
    }

    /**
     * فلترة الملفات المحددة حسب الأنواع المدعومة وتمريرها للدالة المستقبِلة
     * @param {FileList|File[]} rawFiles
     */
    function processIncomingFiles(rawFiles) {
      const files = Array.from(rawFiles || []);
      if (files.length === 0) return;

      const validFiles = [];
      let invalidCount = 0;

      for (const file of files) {
        if (isFileAccepted(file)) {
          validFiles.push(file);
        } else {
          invalidCount += 1;
        }
      }

      if (invalidCount > 0 && typeof onInvalidFiles === 'function') {
        onInvalidFiles(invalidCount);
      }

      if (validFiles.length > 0 && typeof onFiles === 'function') {
        onFiles(validFiles);
      }
    }

    // النقر أو الضغط على لوحة المفاتيح لفتح مستعرض الملفات
    dropZone.addEventListener('click', () => fileInput.click());
    dropZone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInput.click();
      }
    });

    // اختيار الملفات عبر المتصفح
    fileInput.addEventListener('change', (event) => {
      processIncomingFiles(event.target.files);
      // تفريغ القيمة لإتاحة إعادة اختيار نفس الملف مرة أخرى
      fileInput.value = '';
    });

    // أحداث السحب والإفلات
    dropZone.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropZone.classList.add('is-dragover');
    });

    dropZone.addEventListener('dragleave', (event) => {
      if (!dropZone.contains(event.relatedTarget)) {
        dropZone.classList.remove('is-dragover');
      }
    });

    dropZone.addEventListener('drop', (event) => {
      event.preventDefault();
      dropZone.classList.remove('is-dragover');
      if (event.dataTransfer && event.dataTransfer.files) {
        processIncomingFiles(event.dataTransfer.files);
      }
    });
  }

  // ----------------- 4. دوال مساعدة إضافية للأدوات -----------------

  /**
   * تحليل نطاقات الصفحات (مثل "1-3, 5") مع دعم الأرقام والفاصلة العربية
   * وإرجاع مصفوفة أرقام صفحات فريدة ومرتبة حسب الإدخال (1-indexed)
   * @param {string} rawInput
   * @param {number} totalPages
   * @returns {{valid: boolean, pages: number[], error: string}}
   */
  function parsePageRanges(rawInput, totalPages) {
    const arabicDigits = '٠١٢٣٤٥٦٧٨٩';
    const cleaned = String(rawInput || '')
      .replace(/[٠-٩]/g, (d) => String(arabicDigits.indexOf(d)))
      .replace(/،/g, ',')
      .replace(/[–—]/g, '-')
      .trim();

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

    return { valid: true, pages: Array.from(selectedSet), error: '' };
  }

  /**
   * ضبط مسار العامل (Worker) لمكتبة pdf.js عبر CDN عند توفرها في الصفحة
   * @returns {boolean} true إذا كانت المكتبة محملة ومضبوطة بنجاح
   */
  function configurePdfJsWorker() {
    if (typeof global.pdfjsLib === 'undefined') {
      return false;
    }
    global.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    return true;
  }

  /**
   * تنسيق حجم الملف بالبايت إلى صيغة مقروءة (B / KB / MB)
   * @param {number} bytes
   * @returns {string}
   */
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    const kb = bytes / 1024;
    if (kb < 1024) return `${kb.toFixed(1)} KB`;
    return `${(kb / 1024).toFixed(2)} MB`;
  }

  /**
   * تنزيل ملف مباشر من رابط Blob أو ObjectURL
   * @param {string} url
   * @param {string} filename
   */
  function triggerDownload(url, filename) {
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  // ----------------- 5. التهيئة العامة وربط الأحداث -----------------

  /**
   * إغلاق جميع القوائم المنسدلة المفتوحة في الشريط العلوي
   * @param {HTMLElement|null} exceptDropdown
   */
  function closeAllDropdowns(exceptDropdown = null) {
    document.querySelectorAll('.nav-dropdown.is-open').forEach((dropdown) => {
      if (dropdown === exceptDropdown) return;
      dropdown.classList.remove('is-open');
      const btn = dropdown.querySelector('.nav-dropdown__trigger');
      if (btn) btn.setAttribute('aria-expanded', 'false');
    });
  }

  /**
   * تهيئة تبويبات التصفية في الصفحة الرئيسية (الكل / PDF / الصور)
   */
  function initCategoryFilterTabs() {
    const filterButtons = document.querySelectorAll('.filter-tab[data-filter]');
    const toolCards = document.querySelectorAll('.tool-tile[data-category]');
    if (filterButtons.length === 0 || toolCards.length === 0) return;

    filterButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const selectedFilter = btn.dataset.filter || 'all';

        filterButtons.forEach((item) => {
          const isActive = item === btn;
          item.classList.toggle('filter-tab--active', isActive);
          item.setAttribute('aria-pressed', String(isActive));
        });

        toolCards.forEach((card) => {
          const matches =
            selectedFilter === 'all' || card.dataset.category === selectedFilter;
          card.classList.toggle('is-hidden', !matches);
        });
      });
    });
  }

  /**
   * تهيئة التخطيط العام، قائمة الجوال، القوائم المنسدلة، وتبويبات الصفحة الرئيسية
   */
  function initLayout() {
    renderHeader('#site-header');
    renderFooter('#site-footer');
    initCategoryFilterTabs();

    // تفعيل قائمة الجوال
    const toggleBtn = document.getElementById('mobileNavToggle');
    const mainNav = document.getElementById('mainNav');
    if (toggleBtn && mainNav) {
      toggleBtn.addEventListener('click', () => {
        const isOpen = mainNav.classList.toggle('is-open');
        toggleBtn.setAttribute('aria-expanded', String(isOpen));
        if (!isOpen) closeAllDropdowns();
      });
    }

    // تفعيل القوائم المنسدلة في الشريط العلوي
    document.querySelectorAll('.nav-dropdown').forEach((dropdown) => {
      const trigger = dropdown.querySelector('.nav-dropdown__trigger');
      if (!trigger) return;

      trigger.addEventListener('click', (event) => {
        event.stopPropagation();
        const willOpen = !dropdown.classList.contains('is-open');
        closeAllDropdowns(willOpen ? dropdown : null);
        dropdown.classList.toggle('is-open', willOpen);
        trigger.setAttribute('aria-expanded', String(willOpen));
      });
    });

    // إغلاق القوائم المنسدلة عند النقر خارجها أو الضغط على Escape
    document.addEventListener('click', (event) => {
      if (!event.target.closest('.nav-dropdown')) {
        closeAllDropdowns();
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        closeAllDropdowns();
      }
    });

    // دعم احتياطي لأي أزرار مستقبلية تحمل data-coming-soon
    document.addEventListener('click', (event) => {
      const target = event.target.closest('[data-coming-soon]');
      if (!target) return;
      event.preventDefault();
      const message =
        target.getAttribute('data-coming-soon') ||
        'هذه الأداة قيد التطوير وستتوفر قريباً!';
      showToast(message, 'info');
    });
  }

  document.addEventListener('DOMContentLoaded', initLayout);

  // تصدير الواجهة المشتركة على النطاق العام
  global.AppShared = {
    PDF_TOOLS,
    IMAGE_TOOLS,
    renderHeader,
    renderFooter,
    showToast,
    setupDropZone,
    parsePageRanges,
    configurePdfJsWorker,
    formatBytes,
    triggerDownload,
  };
})(window);

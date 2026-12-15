'use strict';

/* ==========================================================================
   EditFileOS - Shared Utilities & Layout (js/shared.js)
   Provides shared layout & helpers across all pages:
   1. Unified tool catalog (1 primary PDF Studio app + 5 PDF quick tools + 4 Image & Conversion tools)
   2. Navbar dropdown menus and multi-column footer injection
   3. Mobile navigation, dropdown controls, and homepage category filters
   4. Reusable Drag & Drop uploader setupDropZone
   5. Common helpers (parsePageRanges, configurePdfJsWorker, formatBytes, triggerDownload, showToast)
   ========================================================================== */

(function (global) {
  let windowDragGuardAttached = false;

  // ----------------- 1. Unified Tool Catalog -----------------

  /** Flagship primary workspace app (rendered separately from the quick tools lists). */
  const PRIMARY_APP = Object.freeze({
    id: 'pdf-studio',
    title: 'PDF Studio & Reader',
    shortTitle: 'PDF Studio',
    path: 'tools/pdf-studio.html',
    available: true,
  });

  /** @type {ReadonlyArray<{id: string, title: string, path: string, available: boolean}>} */
  const PDF_TOOLS = Object.freeze([
    { id: 'merge-pdf', title: 'Merge PDF', path: 'tools/merge-pdf.html', available: true },
    { id: 'extract-pdf-pages', title: 'Extract PDF Pages', path: 'tools/extract-pdf-pages.html', available: true },
    { id: 'organize-pdf', title: 'Organize PDF', path: 'tools/organize-pdf.html', available: true },
    { id: 'watermark-pdf', title: 'Watermark PDF', path: 'tools/watermark-pdf.html', available: true },
    { id: 'protect-pdf', title: 'Protect PDF', path: 'tools/protect-pdf.html', available: true },
  ]);

  /** @type {ReadonlyArray<{id: string, title: string, path: string, available: boolean}>} */
  const IMAGE_TOOLS = Object.freeze([
    { id: 'compress-image', title: 'Compress Images', path: 'tools/compress-image.html', available: true },
    { id: 'convert-image', title: 'Resize & Convert Images', path: 'tools/convert-image.html', available: true },
    { id: 'images-to-pdf', title: 'Images to PDF', path: 'tools/images-to-pdf.html', available: true },
    { id: 'pdf-to-images', title: 'PDF to Images', path: 'tools/pdf-to-images.html', available: true },
  ]);

  /**
   * Resolve relative base path for the current page
   * ("" on the homepage and "../" inside tools/)
   * so links work seamlessly on live hosts or local file:// opens.
   * @returns {string}
   */
  function getBasePath() {
    return document.body?.dataset?.basePath || '';
  }

  /**
   * Read current page identifier from body[data-page] to highlight active nav items.
   * @returns {string}
   */
  function getCurrentPage() {
    return document.body?.dataset?.page || '';
  }

  /**
   * Build HTML markup for dropdown menu items in the navbar.
   * @param {ReadonlyArray<{id: string, title: string, path: string, available: boolean}>} tools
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
              data-coming-soon="${tool.title} is currently under development and will be available soon on EditFileOS!"
            >
              <span>${tool.title}</span>
              <span class="badge-soon">Soon</span>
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

  // ----------------- 2. Unified Navbar & Footer Generation -----------------

  /**
   * Render the unified header with dropdown navigation into #site-header.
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
        <a href="${basePath}index.html" class="brand" aria-label="EditFileOS - Home">
          <span class="brand__icon">
            <img
              src="${basePath}assets/logo-icon.png"
              alt="EditFileOS logo"
              class="brand__logo-img"
              width="40"
              height="40"
            >
          </span>
          <span class="brand__text">EditFile<span class="brand__accent">OS</span></span>
        </a>

        <button
          type="button"
          id="mobileNavToggle"
          class="navbar__toggle"
          aria-expanded="false"
          aria-controls="mainNav"
          aria-label="Toggle navigation menu"
        >
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <line x1="3" y1="6" x2="21" y2="6"></line>
            <line x1="3" y1="12" x2="21" y2="12"></line>
            <line x1="3" y1="18" x2="21" y2="18"></line>
          </svg>
        </button>

        <nav id="mainNav" class="nav" aria-label="Main navigation">
          <a
            href="${basePath}index.html"
            class="nav__link ${currentPage === 'home' ? 'nav__link--active' : ''}"
            ${currentPage === 'home' ? 'aria-current="page"' : ''}
          >
            All Tools
          </a>

          <!-- Flagship Primary App -->
          <a
            href="${basePath}${PRIMARY_APP.path}"
            class="nav__link nav__link--app ${currentPage === PRIMARY_APP.id ? 'nav__link--active' : ''}"
            ${currentPage === PRIMARY_APP.id ? 'aria-current="page"' : ''}
          >
            ${PRIMARY_APP.shortTitle}
          </a>

          <!-- PDF Tools Dropdown -->
          <div class="nav-dropdown" data-dropdown="pdf">
            <button
              type="button"
              class="nav__link nav-dropdown__trigger ${isPdfActive ? 'nav__link--active' : ''}"
              aria-expanded="false"
              aria-haspopup="true"
            >
              <span>PDF Tools</span>
              <svg class="nav-dropdown__caret" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <div class="nav-dropdown__menu" role="menu" aria-label="PDF Tools">
              ${buildDropdownItemsHtml(PDF_TOOLS, basePath, currentPage)}
            </div>
          </div>

          <!-- Image & Conversion Tools Dropdown -->
          <div class="nav-dropdown" data-dropdown="image">
            <button
              type="button"
              class="nav__link nav-dropdown__trigger ${isImageActive ? 'nav__link--active' : ''}"
              aria-expanded="false"
              aria-haspopup="true"
            >
              <span>Image & Conversion Tools</span>
              <svg class="nav-dropdown__caret" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                <polyline points="6 9 12 15 18 9"></polyline>
              </svg>
            </button>
            <div class="nav-dropdown__menu" role="menu" aria-label="Image and Conversion Tools">
              ${buildDropdownItemsHtml(IMAGE_TOOLS, basePath, currentPage)}
            </div>
          </div>

          <a href="${basePath}index.html#faq" class="nav__link">
            FAQ
          </a>
        </nav>
      </div>
    `;
  }

  /**
   * Render the multi-column site footer into #site-footer.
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
            © ${year} <strong>EditFileOS</strong> — Complete client-side web toolkit running right inside your browser.
          </p>
          <p class="footer__privacy">
            100% local processing inside your browser — no files are ever uploaded to an external server.
          </p>
          <div class="footer__links footer__links--compact">
            <a href="${basePath}index.html">All Tools</a>
            <a href="${basePath}${PRIMARY_APP.path}">${PRIMARY_APP.title}</a>
            <a href="${basePath}index.html#faq">FAQ</a>
          </div>
        </div>

        <nav class="footer__col" aria-label="PDF Tools Links">
          <h3 class="footer__col-title">PDF Tools</h3>
          <div class="footer__links footer__links--col">
            ${pdfLinksHtml}
          </div>
        </nav>

        <nav class="footer__col" aria-label="Image and Conversion Tools Links">
          <h3 class="footer__col-title">Image & Conversion Tools</h3>
          <div class="footer__links footer__links--col">
            ${imageLinksHtml}
          </div>
        </nav>
      </div>
    `;
  }

  // ----------------- 3. Toast Notifications & Drag-and-Drop -----------------

  /**
   * Show a temporary toast notification to the user.
   * @param {string} message
   * @param {'info'|'success'|'warning'} type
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
   * Initialize a reusable Drag & Drop + file-picker zone.
   * @param {Object} options
   * @param {HTMLElement} options.dropZone
   * @param {HTMLInputElement} options.fileInput
   * @param {string[]} [options.acceptedTypes]
   * @param {string[]} [options.acceptedExtensions]
   * @param {Function} options.onFiles
   * @param {Function} [options.onInvalidFiles]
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

    // Prevent browser from opening dropped files in a new tab outside the drop zone
    if (!windowDragGuardAttached) {
      window.addEventListener('dragover', (event) => event.preventDefault());
      window.addEventListener('drop', (event) => event.preventDefault());
      windowDragGuardAttached = true;
    }

    /**
     * Check MIME type or fallback extension (useful for PDF files on Windows).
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
     * Filter incoming files and dispatch valid files to the callback.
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

    // Trigger file dialog on click or keyboard activation
    dropZone.addEventListener('click', (event) => {
      if (event.target === fileInput) return;
      fileInput.click();
    });
    dropZone.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        fileInput.click();
      }
    });

    // Handle file input selection
    fileInput.addEventListener('change', (event) => {
      processIncomingFiles(event.target.files);
      // Reset input value so selecting the same file again still fires change
      fileInput.value = '';
    });

    // Drag & Drop handlers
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

  // ----------------- 4. Additional Tool Helpers -----------------

  /**
   * Parse page numbers and ranges (e.g. "1-3, 5") and return unique 1-based page indices.
   * @param {string} rawInput
   * @param {number} totalPages
   * @returns {{valid: boolean, pages: number[], error: string}}
   */
  function parsePageRanges(rawInput, totalPages) {
    const cleaned = String(rawInput || '')
      .replace(/[–—]/g, '-')
      .trim();

    if (!cleaned) {
      return { valid: false, pages: [], error: 'Please enter the desired page numbers or ranges.' };
    }

    const parts = cleaned
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      return { valid: false, pages: [], error: 'Invalid page range format.' };
    }

    const selectedSet = new Set();

    for (const part of parts) {
      if (/^\d+$/.test(part)) {
        const pageNum = Number(part);
        if (pageNum < 1 || pageNum > totalPages) {
          return {
            valid: false,
            pages: [],
            error: `Page number (${pageNum}) is outside the available range (1 to ${totalPages}).`,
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
            error: `Range (${start}-${end}) is invalid; values must stay between 1 and ${totalPages}.`,
          };
        }

        for (let p = start; p <= end; p += 1) {
          selectedSet.add(p);
        }
      } else {
        return {
          valid: false,
          pages: [],
          error: `Unrecognized syntax "${part}". Use numbers and ranges like: 1-3, 5`,
        };
      }
    }

    return { valid: true, pages: Array.from(selectedSet), error: '' };
  }

  /**
   * Configure the pdf.js worker path from CDN when available on the page.
   * @returns {boolean}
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
   * Format byte sizes into readable labels (B / KB / MB).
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
   * Trigger a direct browser file download from a Blob/ObjectURL.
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

  // ----------------- 5. Global Layout Initialization & Events -----------------

  /**
   * Close all open header dropdown menus.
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
   * Initialize category filter tabs on the homepage (All / PDF / Image).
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
   * Initialize header, footer, mobile navigation, dropdowns, and homepage filters.
   */
  function initLayout() {
    const basePath = getBasePath();
    if (!document.querySelector('link[rel="icon"]')) {
      const iconLink = document.createElement('link');
      iconLink.rel = 'icon';
      iconLink.type = 'image/png';
      iconLink.href = `${basePath}assets/logo-icon.png`;
      document.head.appendChild(iconLink);
    }

    renderHeader('#site-header');
    renderFooter('#site-footer');
    initCategoryFilterTabs();

    // Mobile menu toggle
    const toggleBtn = document.getElementById('mobileNavToggle');
    const mainNav = document.getElementById('mainNav');
    if (toggleBtn && mainNav) {
      toggleBtn.addEventListener('click', () => {
        const isOpen = mainNav.classList.toggle('is-open');
        toggleBtn.setAttribute('aria-expanded', String(isOpen));
        if (!isOpen) closeAllDropdowns();
      });
    }

    // Header dropdown triggers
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

    // Close dropdowns when clicking outside or pressing Escape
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

    // Fallback handler for any future coming-soon triggers
    document.addEventListener('click', (event) => {
      const target = event.target.closest('[data-coming-soon]');
      if (!target) return;
      event.preventDefault();
      const message =
        target.getAttribute('data-coming-soon') ||
        'This tool is currently under development and will be available soon!';
      showToast(message, 'info');
    });
  }

  document.addEventListener('DOMContentLoaded', initLayout);

  // Export shared helpers onto window.AppShared
  global.AppShared = {
    PRIMARY_APP,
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

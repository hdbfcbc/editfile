'use strict';

/* ==========================================================================
   EditFileOS - PDF Studio & Reader (tools/pdf-studio.js)
   Flagship 100% client-side PDF workspace:
   - Multi-document tabs with per-document annotations, history, page & zoom
   - PDF.js high-DPI rendering, thumbnails, and selectable text layer
   - Vector ink engine (pen, highlighter, stroke/area eraser) + palm rejection
   - IndexedDB auto-save (files stored once, annotations saved incrementally)
   - pdf-lib export, page extraction, and page-to-PNG quick actions
   ========================================================================== */

(function () {
  // ----------------- Constants -----------------
  const DB_NAME = 'EditFileOS_PDFStudio';
  const DB_VERSION = 4;
  const STORE_FILES = 'files'; // key: docId -> ArrayBuffer (written once)
  const STORE_DOCS = 'docs'; // keyPath: id -> metadata + annotations (open tabs)
  const STORE_RECENT = 'recent'; // keyPath: id -> recent card metadata + cached thumbnail
  const STORE_FOLDERS = 'folders'; // keyPath: id -> { id, name, color, createdAt }
  const STORE_WORKSPACE = 'workspace'; // key: 'state' -> { order, activeId }
  const STORE_LEGACY = 'sessions'; // v1 single-session store (migrated on load)
  const WORKSPACE_KEY = 'state';

  const MAX_DOCS = 8;
  const MAX_RECENT = 20;
  const MIN_ZOOM = 1.0;
  const MAX_ZOOM = 10.0;
  const ZOOM_FACTOR = 1.18;
  const MAX_CANVAS_DIM = 3600;
  const MAX_CANVAS_PIXELS = 9000000;
  const MAX_HISTORY = 100;
  const HIGHLIGHTER_OPACITY = 0.35;
  const SAVE_DELAY_MS = 600;

  // ----------------- State -----------------
  /** @type {Map<string, DocRecord>} */
  const docs = new Map();

  /** @type {Map<string, RecentRecord>} */
  const recentMap = new Map();

  /** @type {Map<string, {id: string, name: string, color: string, parentId: string|null, createdAt: number}>} */
  const foldersMap = new Map();

  const expandedFolders = new Set();
  const multiSelectedDocs = new Set();
  const multiSelectedFolders = new Set();

  const workspace = {
    order: [], // tab order of document ids
    activeId: null,
    showingRecent: true,
    homeSection: 'recent', // 'recent' | 'starred' | 'files' | 'notes' | 'folder:<id>'
    selectedRecentId: null,
    selectedFolderId: null,
    selectMode: false,
    selectedFolderColor: '#2563eb',
    editingFolderId: null,
    newFolderParentId: null,
    renamingDocId: null,
    searchQuery: '',
    sortBy: 'date', // 'date' | 'name' | 'size'
    viewMode: 'grid', // 'grid' | 'list'
    selectedNoteTemplate: 'ruled',
    selectedNoteTone: 'white',
    selectedPageTemplate: 'ruled',
    selectedPageTone: 'white',
  };

  const view = {
    pdfDoc: null,
    pageInfos: new Map(), // pageNum -> { wrapper, pdfCanvas, textLayer, inkCanvas, baseWidth, baseHeight, renderedScale, rendering }
    renderGeneration: 0,
    switchToken: 0,
    observer: null,
    thumbObserver: null,
    programmaticScrollUntil: 0,
  };

  const settings = {
    tool: 'select', // 'select' | 'pen' | 'text' | 'shape' | 'highlighter' | 'eraser'
    penStyle: 'fountain', // 'fountain' | 'ballpoint'
    shapeType: 'arrow', // 'arrow' | 'rect' | 'ellipse'
    eraserMode: 'object', // 'object' | 'area'
    stylusOnly: false,
    sidebarOpen: true,
    focusMode: false,
    darkMode: false,
    sidebarBeforeFocus: true,
    penColor: '#111827',
    penWidth: 4,
    shapeColor: '#dc2626',
    shapeWidth: 3,
    textColor: '#111827',
    textSize: 16,
    textBold: false,
    highlighterColor: '#eab308',
    highlighterWidth: 18,
    eraserWidth: 16,
  };

  const shownToolTips = new Set();

  const pdfFindState = {
    open: false,
    query: '',
    matches: [], // [{ pageNum }]
    activeIndex: -1,
    docId: null,
    pageTexts: new Map(), // pageNum -> normalized lowercase text
    searchToken: 0,
  };

  const textEditState = {
    activePageNum: null,
    activeId: null,
    lastPageNum: null,
    lastId: null,
  };

  const saveState = {
    timer: null,
    dirtyDocs: new Set(),
    storageOk: true,
  };

  const busy = {
    exporting: false,
  };

  const pointerState = {
    active: false,
    pointerId: null,
    mode: null, // 'draw' | 'erase' | 'pan'
    pageNum: null,
    stroke: null,
    erasedInDrag: false,
    beforeSnapshot: null,
    panStartX: 0,
    panStartY: 0,
    panScrollLeft: 0,
    panScrollTop: 0,
  };

  // Two-finger pinch-to-zoom state (tablet & touch screens)
  const pinchState = {
    active: false,
    startDist: 0,
    startZoom: 1,
    lastZoom: 1,
    startMidX: 0,
    startMidY: 0,
    lastMidX: 0,
    lastMidY: 0,
    contentX: 0,
    contentY: 0,
  };

  /**
   * @typedef {Object} DocRecord
   * @property {string} id
   * @property {string} fileName
   * @property {number} fileSize
   * @property {number} numPages
   * @property {Object<number, Array>} annotations
   * @property {number} currentPage
   * @property {number} zoom (0 = not yet computed)
   * @property {number} openedAt
   * @property {number} updatedAt
   * @property {Uint8Array|null} bytes (memory only)
   * @property {Array} undoStack (memory only)
   * @property {Array} redoStack (memory only)
   */

  // ----------------- DOM -----------------
  const dom = {};

  function cacheDom() {
    const ids = [
      'studioApp', 'studioFileInput', 'homeTabBtn', 'recentCountBadge', 'docTabs', 'newTabBtn',
      'quickToolsMenu', 'quickToolsBtn', 'quickToolsPanel', 'quickToolLinks',
      'studioToolbar', 'toggleSidebarBtn', 'docMeta', 'docInfo', 'saveStatus',
      'prevPageBtn', 'nextPageBtn', 'pageNumInput', 'pageCountLabel', 'bookmarkCurrentPageBtn', 'addPageBtn',
      'zoomOutBtn', 'zoomInBtn', 'zoomPercent', 'fitWidthBtn', 'fitPageBtn', 'searchPdfBtn', 'themeToggleBtn', 'focusModeBtn',
      'undoBtn', 'redoBtn', 'clearPageBtn', 'exportPdfBtn', 'exportPdfLabel',
      'studioSidebar', 'sidebarPageCount', 'sidebarBookmarkCount', 'closeSidebarBtn',
      'sidebarToolsPane', 'sidebarPagesPane', 'sidebarBookmarksPane', 'sidebarAddPageBtn', 'thumbnailList',
      'bookmarkAddForm', 'bookmarkCurrentPageLabel', 'bookmarkNameInput', 'bookmarkSaveBtn', 'bookmarkList', 'bookmarkEmpty',
      'studioViewport', 'homeView', 'homeRail', 'railBrowseBtn',
      'railRecentCount', 'railStarredCount', 'railFilesCount', 'railNotesCount',
      'newFolderRailBtn', 'railFoldersList',
      'quickOpenPdfBtn', 'quickNewNoteBtn', 'quickNewFolderBtn',
      'homeSectionTitle', 'homeSectionHint', 'recentGrid', 'recentEmpty',
      'homeBreadcrumbs', 'folderUpBtn', 'breadcrumbTrail',
      'homeSearchInput', 'homeSortSelect', 'viewGridBtn', 'viewListBtn', 'toggleSelectModeBtn',
      'bulkActionBar', 'bulkCountLabel', 'bulkSelectAllBtn', 'bulkMoveBtn', 'bulkShareBtn', 'bulkDeleteBtn', 'bulkCancelBtn',
      'bulkMoveDialog', 'bulkMoveForm', 'bulkMoveDesc', 'bulkMoveSelect', 'bulkMoveCancelBtn', 'bulkMoveConfirmBtn',
      'studioDropZone', 'emptyStateTitle', 'emptyStateDesc', 'emptyStateBtn', 'trySamplePdfBtn',
      'homeGridFooter', 'clearRecentBtn',
      'homeInspector', 'closeInspectorBtn', 'inspectorThumbWrap', 'inspectorName',
      'inspectorDate', 'inspectorPages', 'inspectorSize', 'inspectorStatus',
      'inspectorFolderSelect',
      'inspectorOpenBtn', 'inspectorRenameBtn', 'inspectorStarBtn', 'inspectorStarLabel', 'inspectorRemoveBtn',
      'pagesContainer', 'pdfFindBar', 'pdfFindInput', 'pdfFindCount', 'pdfFindPrevBtn', 'pdfFindNextBtn', 'pdfFindCloseBtn',
      'focusExitBar', 'focusPageBadge', 'exitFocusBtn',
      'toolPalette', 'dockDragHandle', 'dockPositionBtn', 'togglePaletteBtn', 'paletteBody', 'dockOptionsGroup',
      'dockMorePopover', 'moreToolsBtn', 'dockSizeChip', 'dockStylusDot',
      'penSubOptions', 'eraserSubOptions', 'textSubOptions', 'shapeSubOptions', 'shapeQuickBar', 'colorSection', 'sizeSection',
      'customColorInput', 'strokeWidthSlider', 'strokeWidthValue', 'strokePreviewDot',
      'stylusOnlyBtn', 'stylusBadge',
      'explorerContextMenu',
      'renameDialog', 'renameForm', 'renameInput', 'renameError', 'renameCancelBtn', 'renameConfirmBtn',
      'folderDialog', 'folderDialogTitle', 'folderForm', 'folderNameInput', 'folderError', 'folderCancelBtn', 'folderConfirmBtn',
      'newNoteDialog', 'newNoteForm', 'newNoteTitleInput', 'newNotePageCount', 'newNoteCancelBtn', 'newNoteConfirmBtn',
      'addPageDialog', 'addPageForm', 'addPagePosition', 'addPageCancelBtn', 'addPageConfirmBtn',
      'extractDialog', 'extractForm', 'extractRangeInput', 'extractTotalPages',
      'extractError', 'extractIncludeInk', 'extractCancelBtn', 'extractConfirmBtn',
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });
    dom.fileInput = dom.studioFileInput;
    dom.viewport = dom.studioViewport;
    dom.sidebar = dom.studioSidebar;
    dom.dropZone = dom.studioDropZone;
  }

  // ----------------- Generic Helpers -----------------
  function toast(msg, type = 'info') {
    if (window.AppShared && typeof window.AppShared.showToast === 'function') {
      window.AppShared.showToast(msg, type);
    }
  }

  function formatBytes(bytes) {
    if (window.AppShared && typeof window.AppShared.formatBytes === 'function') {
      return window.AppShared.formatBytes(bytes);
    }
    return `${Math.round((bytes || 0) / 1024)} KB`;
  }

  function downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    if (window.AppShared && typeof window.AppShared.triggerDownload === 'function') {
      window.AppShared.triggerDownload(url, fileName);
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  function sanitizeHexColor(val, fallback = '#2563eb') {
    return typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim()) ? val.trim() : fallback;
  }

  function clamp(val, min, max) {
    return Math.max(min, Math.min(max, val));
  }

  function generateId(prefix = 's') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function cloneStrokes(strokes) {
    return strokes ? JSON.parse(JSON.stringify(strokes)) : [];
  }

  function baseName(fileName) {
    return (fileName || 'document').replace(/\.pdf$/i, '') || 'document';
  }

  function isPdfFile(file) {
    return Boolean(file) && (file.type === 'application/pdf' || /\.pdf$/i.test(file.name || ''));
  }

  function getDpr() {
    const cap = window.innerWidth <= 768 ? 1.75 : 2;
    return Math.min(window.devicePixelRatio || 1, cap);
  }

  /**
   * Compute a safe backing-canvas DPR so ultra-high zoom (up to 800%) stays crisp
   * without allocating massive GPU buffers that freeze or crash browsers.
   */
  function getSafeCanvasDpr(cssWidth, cssHeight) {
    const baseDpr = getDpr();
    const maxDim = Math.max(1, cssWidth, cssHeight);
    const maxPixelsDpr = Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, cssWidth * cssHeight));
    return Math.max(0.25, Math.min(baseDpr, MAX_CANVAS_DIM / maxDim, maxPixelsDpr));
  }

  function activeDoc() {
    return workspace.activeId ? docs.get(workspace.activeId) || null : null;
  }

  function getZoom() {
    const rec = activeDoc();
    return rec && rec.zoom ? rec.zoom : 1;
  }

  function getPageStrokes(pageNum, rec = activeDoc()) {
    if (!rec) return [];
    if (!rec.annotations[pageNum]) {
      rec.annotations[pageNum] = [];
    }
    return rec.annotations[pageNum];
  }

  function docHasInk(rec) {
    return Object.values(rec.annotations || {}).some((list) => Array.isArray(list) && list.length > 0);
  }

  // ----------------- Smart On-Demand CDN Library Loader (with SRI) -----------------
  const LIB_CONFIG = Object.freeze({
    pdfjs: {
      url: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
      integrity: 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e',
    },
    pdflib: {
      url: 'https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js',
      integrity: 'sha384-weMABwrltA6jWR8DDe9Jp5blk+tZQh7ugpCsF3JwSA53WZM9/14PjS5LAJNHNjAI',
    },
    jszip: {
      url: 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js',
      integrity: 'sha384-+mbV2IY1Zk/X1p/nWllGySJSUN8uMs+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG',
    },
  });
  const libPromises = new Map();

  function loadScriptOnce(entry) {
    const url = typeof entry === 'string' ? entry : entry.url;
    const integrity = typeof entry === 'object' ? entry.integrity : '';
    if (libPromises.has(url)) return libPromises.get(url);
    const promise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = url;
      s.async = true;
      if (integrity) {
        s.integrity = integrity;
        s.crossOrigin = 'anonymous';
        s.referrerPolicy = 'no-referrer';
      }
      s.onload = () => resolve(true);
      s.onerror = () => {
        libPromises.delete(url);
        reject(new Error(`Failed to load ${url}`));
      };
      document.head.appendChild(s);
    });
    libPromises.set(url, promise);
    return promise;
  }

  async function ensurePdfJs() {
    if (typeof window.pdfjsLib === 'undefined') {
      try {
        await loadScriptOnce(LIB_CONFIG.pdfjs);
      } catch (_err) {
        toast('PDF.js failed to load. Please check your connection and try again.', 'warning');
        return false;
      }
    }
    if (typeof window.pdfjsLib === 'undefined') {
      toast('PDF.js failed to load. Please check your connection and refresh.', 'warning');
      return false;
    }
    if (window.AppShared && typeof window.AppShared.configurePdfJsWorker === 'function') {
      window.AppShared.configurePdfJsWorker();
    }
    return true;
  }

  async function ensureJsZip() {
    if (typeof window.JSZip !== 'undefined') return true;
    try {
      await loadScriptOnce(LIB_CONFIG.jszip);
      return typeof window.JSZip !== 'undefined';
    } catch (_err) {
      return false;
    }
  }

  // ----------------- IndexedDB Layer -----------------
  let dbPromise = null;

  function getDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) {
        reject(new Error('IndexedDB not supported'));
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_FILES)) db.createObjectStore(STORE_FILES);
        if (!db.objectStoreNames.contains(STORE_DOCS)) db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_RECENT)) db.createObjectStore(STORE_RECENT, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_FOLDERS)) db.createObjectStore(STORE_FOLDERS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(STORE_WORKSPACE)) db.createObjectStore(STORE_WORKSPACE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
    return dbPromise;
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
    });
  }

  function toArrayBuffer(uint8) {
    return uint8.buffer.slice(uint8.byteOffset, uint8.byteOffset + uint8.byteLength);
  }

  function serializeDoc(rec) {
    return {
      id: rec.id,
      fileName: rec.fileName,
      fileSize: rec.fileSize,
      numPages: rec.numPages,
      annotations: rec.annotations,
      bookmarks: rec.bookmarks || {},
      currentPage: rec.currentPage,
      zoom: rec.zoom,
      openedAt: rec.openedAt,
      updatedAt: rec.updatedAt,
      thumbnail: rec.thumbnail || '',
      starred: Boolean(rec.starred),
      isNote: Boolean(rec.isNote),
      noteTemplate: rec.noteTemplate || 'ruled',
      noteTone: rec.noteTone || 'white',
      folderId: rec.folderId || null,
    };
  }

  function serializeRecent(rec) {
    const existing = recentMap.get(rec.id);
    return {
      id: rec.id,
      fileName: rec.fileName,
      fileSize: rec.fileSize,
      numPages: rec.numPages,
      thumbnail: rec.thumbnail || (existing ? existing.thumbnail : ''),
      lastOpenedAt: rec.updatedAt || rec.openedAt || Date.now(),
      hasAnnotations: docHasInk(rec),
      annotations: rec.annotations || {},
      bookmarks: rec.bookmarks || (existing ? existing.bookmarks || {} : {}),
      currentPage: rec.currentPage || 1,
      zoom: rec.zoom || 0,
      starred: typeof rec.starred === 'boolean' ? rec.starred : Boolean(existing && existing.starred),
      isNote: typeof rec.isNote === 'boolean' ? rec.isNote : Boolean(existing && existing.isNote),
      noteTemplate: rec.noteTemplate || (existing ? existing.noteTemplate : 'ruled'),
      noteTone: rec.noteTone || (existing ? existing.noteTone : 'white'),
      folderId: rec.folderId !== undefined ? rec.folderId : (existing ? existing.folderId || null : null),
    };
  }

  /** Render page 1 of a PDF.js document to a compact JPEG data URL for Recent cards. */
  async function generateFirstPageThumbnail(pdfDoc) {
    try {
      const page = await pdfDoc.getPage(1);
      const baseVp = page.getViewport({ scale: 1 });
      const targetWidth = 320;
      const scale = clamp(targetWidth / Math.max(1, baseVp.width), 0.2, 1.5);
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      return canvas.toDataURL('image/jpeg', 0.78);
    } catch (err) {
      console.debug('Recent thumbnail generation skipped:', err);
      return '';
    }
  }

  function formatRelativeDate(timestamp) {
    if (!timestamp) return '';
    const d = new Date(timestamp);
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfTarget = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((startOfToday - startOfTarget) / 86400000);
    if (diffDays <= 0) return 'Today';
    if (diffDays === 1) return 'Yesterday';
    const opts = d.getFullYear() === now.getFullYear()
      ? { month: 'short', day: 'numeric' }
      : { month: 'short', day: 'numeric', year: 'numeric' };
    return d.toLocaleDateString('en-US', opts);
  }

  async function persistNewDoc(rec) {
    const recentEntry = serializeRecent(rec);
    recentMap.set(rec.id, recentEntry);
    const db = await getDb();
    const tx = db.transaction([STORE_FILES, STORE_DOCS, STORE_RECENT], 'readwrite');
    tx.objectStore(STORE_FILES).put(toArrayBuffer(rec.bytes), rec.id);
    tx.objectStore(STORE_DOCS).put(serializeDoc(rec));
    tx.objectStore(STORE_RECENT).put(recentEntry);
    await txDone(tx);
    await pruneRecentLimit();
    renderRecentGrid();
  }

  async function persistDocsAndWorkspace(recs) {
    const db = await getDb();
    const tx = db.transaction([STORE_DOCS, STORE_RECENT, STORE_WORKSPACE], 'readwrite');
    const docStore = tx.objectStore(STORE_DOCS);
    const recentStore = tx.objectStore(STORE_RECENT);
    recs.forEach((rec) => {
      docStore.put(serializeDoc(rec));
      const existingRecent = recentMap.get(rec.id);
      const updatedRecent = {
        ...serializeRecent(rec),
        thumbnail: rec.thumbnail || (existingRecent ? existingRecent.thumbnail : ''),
      };
      recentMap.set(rec.id, updatedRecent);
      recentStore.put(updatedRecent);
    });
    tx.objectStore(STORE_WORKSPACE).put(
      { order: workspace.order.slice(), activeId: workspace.activeId },
      WORKSPACE_KEY
    );
    await txDone(tx);
  }

  async function removeOpenDocFromDb(id, rec = null) {
    try {
      const db = await getDb();
      const tx = db.transaction([STORE_DOCS, STORE_RECENT], 'readwrite');
      tx.objectStore(STORE_DOCS).delete(id);
      if (rec) {
        const existingRecent = recentMap.get(id);
        const recentEntry = {
          ...serializeRecent(rec),
          thumbnail: rec.thumbnail || (existingRecent ? existingRecent.thumbnail : ''),
        };
        recentMap.set(id, recentEntry);
        tx.objectStore(STORE_RECENT).put(recentEntry);
      }
      await txDone(tx);
      renderFoldersRail();
      renderRecentGrid();
    } catch (err) {
      console.warn('IndexedDB doc close update failed:', err);
    }
  }

  async function removeRecentFromDb(id) {
    recentMap.delete(id);
    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const stores = docs.has(id) ? [STORE_RECENT] : [STORE_RECENT, STORE_FILES];
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(STORE_RECENT).delete(id);
        if (!docs.has(id)) {
          tx.objectStore(STORE_FILES).delete(id);
        }
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB recent delete failed:', err);
      }
    }
    if (workspace.selectedRecentId === id) {
      closeInspector();
    }
    renderRecentGrid();
  }

  async function toggleStarRecent(id) {
    const item = recentMap.get(id);
    if (!item) return;
    item.starred = !item.starred;
    const openRec = docs.get(id);
    if (openRec) openRec.starred = item.starred;

    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const stores = openRec ? [STORE_RECENT, STORE_DOCS] : [STORE_RECENT];
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(STORE_RECENT).put(item);
        if (openRec) tx.objectStore(STORE_DOCS).put(serializeDoc(openRec));
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB star update failed:', err);
      }
    }

    renderRecentGrid();
    if (workspace.selectedRecentId === id) {
      renderInspector();
    }
    toast(item.starred ? `Starred "${item.fileName}".` : `Removed star from "${item.fileName}".`, 'info');
  }

  // ----------------- Folders & Windows-Explorer File Management -----------------
  function getActiveFolderId() {
    return workspace.homeSection && workspace.homeSection.startsWith('folder:')
      ? workspace.homeSection.slice(7)
      : null;
  }

  /** Returns true if targetId is folderId itself or a descendant of folderId (prevents cycles). */
  function isDescendantFolder(targetId, folderId) {
    let curr = targetId;
    let guard = 0;
    while (curr && guard < 50) {
      if (curr === folderId) return true;
      const f = foldersMap.get(curr);
      curr = f ? f.parentId || null : null;
      guard += 1;
    }
    return false;
  }

  /** Build ancestor path [rootFolder, ..., folder] for breadcrumbs. */
  function getFolderPath(folderId) {
    const chain = [];
    let curr = folderId;
    let guard = 0;
    while (curr && guard < 50) {
      const f = foldersMap.get(curr);
      if (!f) break;
      chain.unshift(f);
      curr = f.parentId || null;
      guard += 1;
    }
    return chain;
  }

  /** Count direct + nested files inside a folder for badges. */
  function countFolderItems(folderId) {
    const subIds = new Set([folderId]);
    let added = true;
    while (added) {
      added = false;
      foldersMap.forEach((f) => {
        if (f.parentId && subIds.has(f.parentId) && !subIds.has(f.id)) {
          subIds.add(f.id);
          added = true;
        }
      });
    }
    let count = 0;
    recentMap.forEach((item) => {
      if (item.folderId && subIds.has(item.folderId)) count += 1;
    });
    return count;
  }

  function openNewFolderDialog(parentId = getActiveFolderId()) {
    workspace.editingFolderId = null;
    workspace.newFolderParentId = parentId && foldersMap.has(parentId) ? parentId : null;
    const parent = workspace.newFolderParentId ? foldersMap.get(workspace.newFolderParentId) : null;
    dom.folderDialogTitle.textContent = parent ? `New Subfolder in "${parent.name}"` : 'Create New Folder';
    dom.folderConfirmBtn.textContent = 'Create Folder';
    dom.folderNameInput.value = '';
    dom.folderError.hidden = true;
    workspace.selectedFolderColor = '#2563eb';
    document.querySelectorAll('.folder-color-dot[data-folder-color]').forEach((dot) => {
      dot.classList.toggle('is-active', dot.dataset.folderColor === workspace.selectedFolderColor);
    });

    if (typeof dom.folderDialog.showModal === 'function') {
      dom.folderDialog.showModal();
      dom.folderNameInput.focus();
    } else {
      const name = window.prompt('Enter new folder name:');
      if (name && name.trim()) saveFolderDialog(name.trim(), workspace.selectedFolderColor);
    }
  }

  function openEditFolderDialog(folderId) {
    const folder = foldersMap.get(folderId);
    if (!folder) return;
    workspace.editingFolderId = folder.id;
    workspace.newFolderParentId = folder.parentId || null;
    dom.folderDialogTitle.textContent = 'Rename / Edit Folder';
    dom.folderConfirmBtn.textContent = 'Save Changes';
    dom.folderNameInput.value = folder.name;
    dom.folderError.hidden = true;
    workspace.selectedFolderColor = folder.color || '#2563eb';
    document.querySelectorAll('.folder-color-dot[data-folder-color]').forEach((dot) => {
      dot.classList.toggle('is-active', dot.dataset.folderColor === workspace.selectedFolderColor);
    });

    if (typeof dom.folderDialog.showModal === 'function') {
      dom.folderDialog.showModal();
      dom.folderNameInput.select();
    } else {
      const name = window.prompt('Rename folder:', folder.name);
      if (name && name.trim()) saveFolderDialog(name.trim(), workspace.selectedFolderColor);
    }
  }

  async function saveFolderDialog(name, color = '#2563eb') {
    const trimmed = String(name || '').trim();
    if (!trimmed) {
      dom.folderError.textContent = 'Please enter a folder name.';
      dom.folderError.hidden = false;
      return false;
    }

    const targetParentId = workspace.newFolderParentId || null;
    // Prevent duplicate folder names inside the same parent directory
    const duplicate = Array.from(foldersMap.values()).find(
      (f) =>
        f.id !== workspace.editingFolderId &&
        (f.parentId || null) === targetParentId &&
        f.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (duplicate) {
      dom.folderError.textContent = `A folder named "${trimmed}" already exists here.`;
      dom.folderError.hidden = false;
      return false;
    }

    if (workspace.editingFolderId) {
      const existing = foldersMap.get(workspace.editingFolderId);
      if (!existing) return false;
      existing.name = trimmed;
      existing.color = color || existing.color || '#2563eb';
      if (saveState.storageOk) {
        try {
          const db = await getDb();
          const tx = db.transaction(STORE_FOLDERS, 'readwrite');
          tx.objectStore(STORE_FOLDERS).put(existing);
          await txDone(tx);
        } catch (err) {
          console.warn('IndexedDB rename folder failed:', err);
        }
      }
      renderFoldersRail();
      renderRecentGrid();
      if (workspace.selectedRecentId) renderInspector();
      toast(`Renamed folder to "${existing.name}".`, 'success');
      return true;
    }

    const folder = {
      id: generateId('fld'),
      name: trimmed,
      color: color || '#2563eb',
      parentId: targetParentId,
      createdAt: Date.now(),
    };
    foldersMap.set(folder.id, folder);
    if (targetParentId) expandedFolders.add(targetParentId);

    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const tx = db.transaction(STORE_FOLDERS, 'readwrite');
        tx.objectStore(STORE_FOLDERS).put(folder);
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB create folder failed:', err);
      }
    }

    renderFoldersRail();
    if (workspace.selectedRecentId) renderInspector();
    if (workspace.homeSection === 'recent' || workspace.homeSection === 'starred' || workspace.homeSection === 'notes') {
      setHomeSection(targetParentId ? `folder:${targetParentId}` : 'files');
    } else {
      renderRecentGrid();
    }
    toast(`Created folder "${folder.name}".`, 'success');
    return true;
  }

  async function moveFolderToParent(folderId, newParentId) {
    const folder = foldersMap.get(folderId);
    if (!folder) return;
    const targetParent = newParentId && foldersMap.has(newParentId) ? newParentId : null;
    if ((folder.parentId || null) === targetParent) return;
    if (targetParent && isDescendantFolder(targetParent, folderId)) {
      toast('Cannot move a folder inside itself or its own subfolder.', 'warning');
      return;
    }

    folder.parentId = targetParent;
    if (targetParent) expandedFolders.add(targetParent);

    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const tx = db.transaction(STORE_FOLDERS, 'readwrite');
        tx.objectStore(STORE_FOLDERS).put(folder);
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB move folder failed:', err);
      }
    }

    renderFoldersRail();
    renderRecentGrid();
    const destName = targetParent ? foldersMap.get(targetParent).name : 'Files';
    toast(`Moved folder "${folder.name}" to "${destName}".`, 'info');
  }

  async function deleteFolder(folderId) {
    const folder = foldersMap.get(folderId);
    if (!folder) return;
    const parentId = folder.parentId || null;
    const destLabel = parentId && foldersMap.has(parentId) ? foldersMap.get(parentId).name : 'Files';
    const ok = window.confirm(
      `Delete folder "${folder.name}"?\n\nAny PDFs and subfolders inside it will NOT be deleted — they will move safely up to "${destLabel}".`
    );
    if (!ok) return;

    foldersMap.delete(folderId);

    const updatedFolders = [];
    const updatedRecent = [];
    const updatedDocs = [];
    foldersMap.forEach((f) => {
      if (f.parentId === folderId) {
        f.parentId = parentId;
        updatedFolders.push(f);
      }
    });
    recentMap.forEach((item) => {
      if (item.folderId === folderId) {
        item.folderId = parentId;
        updatedRecent.push(item);
      }
    });
    docs.forEach((rec) => {
      if (rec.folderId === folderId) {
        rec.folderId = parentId;
        updatedDocs.push(rec);
      }
    });

    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const tx = db.transaction([STORE_FOLDERS, STORE_RECENT, STORE_DOCS], 'readwrite');
        const fStore = tx.objectStore(STORE_FOLDERS);
        const rStore = tx.objectStore(STORE_RECENT);
        const dStore = tx.objectStore(STORE_DOCS);
        fStore.delete(folderId);
        updatedFolders.forEach((f) => fStore.put(f));
        updatedRecent.forEach((item) => rStore.put(item));
        updatedDocs.forEach((rec) => dStore.put(serializeDoc(rec)));
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB delete folder failed:', err);
      }
    }

    if (workspace.selectedFolderId === folderId) workspace.selectedFolderId = null;
    if (workspace.homeSection === `folder:${folderId}`) {
      setHomeSection(parentId ? `folder:${parentId}` : 'files');
    } else {
      renderFoldersRail();
      renderRecentGrid();
    }
    toast(`Deleted folder "${folder.name}".`, 'info');
  }

  function openRenameDocDialog(docId) {
    const item = recentMap.get(docId);
    if (!item) return;
    workspace.renamingDocId = docId;
    dom.renameInput.value = item.fileName;
    dom.renameError.hidden = true;
    if (typeof dom.renameDialog.showModal === 'function') {
      dom.renameDialog.showModal();
      dom.renameInput.focus();
      const dotIdx = item.fileName.toLowerCase().lastIndexOf('.pdf');
      if (dotIdx > 0) dom.renameInput.setSelectionRange(0, dotIdx);
      else dom.renameInput.select();
    } else {
      const next = window.prompt('Rename file:', item.fileName);
      if (next && next.trim()) renameDoc(docId, next.trim());
    }
  }

  async function renameDoc(docId, rawName) {
    const item = recentMap.get(docId);
    if (!item) return false;
    let trimmed = String(rawName || '').trim();
    if (!trimmed) {
      dom.renameError.textContent = 'Please enter a file name.';
      dom.renameError.hidden = false;
      return false;
    }
    if (!/\.pdf$/i.test(trimmed)) {
      trimmed += '.pdf';
    }

    item.fileName = trimmed;
    const openRec = docs.get(docId);
    if (openRec) openRec.fileName = trimmed;

    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const stores = openRec ? [STORE_RECENT, STORE_DOCS] : [STORE_RECENT];
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(STORE_RECENT).put(item);
        if (openRec) tx.objectStore(STORE_DOCS).put(serializeDoc(openRec));
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB rename doc failed:', err);
      }
    }

    renderTabs();
    renderRecentGrid();
    if (workspace.selectedRecentId === docId) renderInspector();
    if (!workspace.showingRecent && workspace.activeId === docId) {
      document.title = `${trimmed} — PDF Studio | EditFileOS`;
    }
    toast(`Renamed to "${trimmed}".`, 'success');
    return true;
  }

  async function moveDocToFolder(docId, folderId) {
    const item = recentMap.get(docId);
    if (!item) return;
    const targetFolderId = folderId && foldersMap.has(folderId) ? folderId : null;
    if ((item.folderId || null) === targetFolderId) return;

    item.folderId = targetFolderId;
    const openRec = docs.get(docId);
    if (openRec) openRec.folderId = targetFolderId;

    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const stores = openRec ? [STORE_RECENT, STORE_DOCS] : [STORE_RECENT];
        const tx = db.transaction(stores, 'readwrite');
        tx.objectStore(STORE_RECENT).put(item);
        if (openRec) tx.objectStore(STORE_DOCS).put(serializeDoc(openRec));
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB move folder failed:', err);
      }
    }

    renderFoldersRail();
    renderRecentGrid();
    if (workspace.selectedRecentId === docId) renderInspector();
    const folderName = targetFolderId ? foldersMap.get(targetFolderId).name : null;
    toast(folderName ? `Moved "${item.fileName}" to "${folderName}".` : `Moved "${item.fileName}" to Files root.`, 'info');
  }

  /** Attach drag-and-drop drop-target handlers for moving files OR folders into a destination folder (null = Files root). */
  function attachFolderDropTarget(el, targetFolderId) {
    el.addEventListener('dragover', (e) => {
      if (!e.dataTransfer) return;
      const types = e.dataTransfer.types;
      if (types.includes('text/x-pdfstudio-doc') || types.includes('text/x-pdfstudio-folder')) {
        e.preventDefault();
        el.classList.add('is-drop-target');
      }
    });
    el.addEventListener('dragleave', () => el.classList.remove('is-drop-target'));
    el.addEventListener('drop', (e) => {
      el.classList.remove('is-drop-target');
      if (!e.dataTransfer) return;
      const docId = e.dataTransfer.getData('text/x-pdfstudio-doc');
      const draggedFolderId = e.dataTransfer.getData('text/x-pdfstudio-folder');
      if (docId) {
        e.preventDefault();
        e.stopPropagation();
        moveDocToFolder(docId, targetFolderId);
      } else if (draggedFolderId) {
        e.preventDefault();
        e.stopPropagation();
        moveFolderToParent(draggedFolderId, targetFolderId);
      }
    });
  }

  function renderFoldersRail() {
    if (!dom.railFoldersList) return;
    dom.railFoldersList.innerHTML = '';

    const allFolders = Array.from(foldersMap.values()).sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    if (allFolders.length === 0) {
      const hint = document.createElement('p');
      hint.className = 'home-rail__empty-folders';
      hint.textContent = 'No folders yet';
      dom.railFoldersList.appendChild(hint);
      return;
    }

    const byParent = new Map();
    allFolders.forEach((f) => {
      const pid = f.parentId && foldersMap.has(f.parentId) ? f.parentId : null;
      if (!byParent.has(pid)) byParent.set(pid, []);
      byParent.get(pid).push(f);
    });

    const fragment = document.createDocumentFragment();

    function appendLevel(parentId, depth) {
      const children = byParent.get(parentId) || [];
      children.forEach((folder) => {
        const subChildren = byParent.get(folder.id) || [];
        const hasChildren = subChildren.length > 0;
        const isExpanded = expandedFolders.has(folder.id);
        const sectionKey = `folder:${folder.id}`;
        const isActive = workspace.homeSection === sectionKey;
        const count = countFolderItems(folder.id);

        const row = document.createElement('div');
        row.className = `home-rail__folder-row${isActive ? ' is-active' : ''}`;
        row.setAttribute('role', 'listitem');
        row.dataset.folderId = folder.id;
        row.style.setProperty('--depth', String(Math.min(depth, 4)));
        row.draggable = true;
        row.addEventListener('dragstart', (e) => {
          if (e.dataTransfer) {
            e.dataTransfer.setData('text/x-pdfstudio-folder', folder.id);
            e.dataTransfer.effectAllowed = 'move';
          }
        });
        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          showContextMenu(e.clientX, e.clientY, 'folder', folder.id);
        });
        attachFolderDropTarget(row, folder.id);

        if (hasChildren) {
          const caret = document.createElement('button');
          caret.type = 'button';
          caret.className = `home-rail__caret${isExpanded ? ' is-open' : ''}`;
          caret.setAttribute('aria-label', isExpanded ? 'Collapse folder' : 'Expand folder');
          caret.innerHTML =
            '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"></polyline></svg>';
          caret.addEventListener('click', (e) => {
            e.stopPropagation();
            if (expandedFolders.has(folder.id)) expandedFolders.delete(folder.id);
            else expandedFolders.add(folder.id);
            renderFoldersRail();
          });
          row.appendChild(caret);
        }

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `home-rail__item home-rail__folder-btn${isActive ? ' is-active' : ''}${hasChildren ? ' has-caret' : ''}`;
        btn.dataset.section = sectionKey;
        btn.title = folder.name;
        const safeColor = sanitizeHexColor(folder.color, '#2563eb');
        btn.innerHTML =
          `<svg width="15" height="15" viewBox="0 0 24 24" fill="${safeColor}" stroke="${safeColor}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;

        const label = document.createElement('span');
        label.className = 'home-rail__folder-name';
        label.setAttribute('dir', 'auto');
        label.textContent = folder.name;

        const badge = document.createElement('span');
        badge.className = 'home-rail__count';
        badge.textContent = String(count);
        badge.hidden = count === 0;

        btn.append(label, badge);
        btn.addEventListener('click', () => {
          if (hasChildren) expandedFolders.add(folder.id);
          setHomeSection(sectionKey);
        });

        const moreBtn = document.createElement('button');
        moreBtn.type = 'button';
        moreBtn.className = 'home-rail__folder-more';
        moreBtn.title = `Options for "${folder.name}"`;
        moreBtn.setAttribute('aria-label', `Options for folder ${folder.name}`);
        moreBtn.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="12" cy="19" r="2"></circle></svg>';
        moreBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          const r = moreBtn.getBoundingClientRect();
          showContextMenu(r.right + 4, r.top, 'folder', folder.id);
        });

        row.append(btn, moreBtn);
        fragment.appendChild(row);

        if (hasChildren && isExpanded) {
          appendLevel(folder.id, depth + 1);
        }
      });
    }

    appendLevel(null, 0);
    dom.railFoldersList.appendChild(fragment);
  }

  // ----------------- Multi-Select (Move / Delete / Share) -----------------
  function getMultiSelectCount() {
    return multiSelectedDocs.size + multiSelectedFolders.size;
  }

  function updateBulkBar() {
    const count = getMultiSelectCount();
    const active = workspace.selectMode || count > 0;
    if (dom.homeView) dom.homeView.classList.toggle('is-select-mode', active);
    if (dom.toggleSelectModeBtn) {
      dom.toggleSelectModeBtn.classList.toggle('is-active', active);
      dom.toggleSelectModeBtn.setAttribute('aria-pressed', String(active));
    }
    if (dom.bulkActionBar) dom.bulkActionBar.hidden = !active;
    if (dom.bulkCountLabel) dom.bulkCountLabel.textContent = `${count} selected`;
    if (dom.bulkMoveBtn) dom.bulkMoveBtn.disabled = count === 0;
    if (dom.bulkShareBtn) dom.bulkShareBtn.disabled = count === 0;
    if (dom.bulkDeleteBtn) dom.bulkDeleteBtn.disabled = count === 0;

    if (dom.recentGrid) {
      dom.recentGrid.querySelectorAll('.recent-card').forEach((el) => {
        el.classList.toggle('is-checked', multiSelectedDocs.has(el.dataset.docId));
      });
      dom.recentGrid.querySelectorAll('.folder-card').forEach((el) => {
        el.classList.toggle('is-checked', multiSelectedFolders.has(el.dataset.folderId));
      });
    }
  }

  function clearMultiSelection(exitMode = true) {
    multiSelectedDocs.clear();
    multiSelectedFolders.clear();
    if (exitMode) workspace.selectMode = false;
    updateBulkBar();
  }

  function toggleMultiSelectItem(type, id) {
    if (type === 'doc') {
      if (multiSelectedDocs.has(id)) multiSelectedDocs.delete(id);
      else multiSelectedDocs.add(id);
    } else if (type === 'folder') {
      if (multiSelectedFolders.has(id)) multiSelectedFolders.delete(id);
      else multiSelectedFolders.add(id);
    }
    if (getMultiSelectCount() > 0) {
      workspace.selectMode = true;
      closeInspector();
    }
    updateBulkBar();
  }

  function selectAllVisibleItems() {
    if (!dom.recentGrid) return;
    const docCards = Array.from(dom.recentGrid.querySelectorAll('.recent-card'));
    const folderCards = Array.from(dom.recentGrid.querySelectorAll('.folder-card'));
    const allSelected =
      docCards.every((el) => multiSelectedDocs.has(el.dataset.docId)) &&
      folderCards.every((el) => multiSelectedFolders.has(el.dataset.folderId)) &&
      docCards.length + folderCards.length > 0;

    if (allSelected) {
      multiSelectedDocs.clear();
      multiSelectedFolders.clear();
    } else {
      docCards.forEach((el) => multiSelectedDocs.add(el.dataset.docId));
      folderCards.forEach((el) => multiSelectedFolders.add(el.dataset.folderId));
      workspace.selectMode = true;
      closeInspector();
    }
    updateBulkBar();
  }

  function openBulkMoveDialog() {
    const count = getMultiSelectCount();
    if (count === 0) return;
    dom.bulkMoveDesc.textContent = `Choose the destination folder for ${count} selected ${count === 1 ? 'item' : 'items'}.`;
    dom.bulkMoveSelect.innerHTML = '<option value="">Files (Root)</option>';

    const list = Array.from(foldersMap.values())
      .filter((f) => {
        // Exclude any selected folder or its descendants to prevent cycles
        for (const selId of multiSelectedFolders) {
          if (isDescendantFolder(f.id, selId)) return false;
        }
        return true;
      })
      .map((f) => ({ id: f.id, path: getFolderPath(f.id).map((p) => p.name).join(' / ') }))
      .sort((a, b) => a.path.localeCompare(b.path));

    list.forEach((entry) => {
      const opt = document.createElement('option');
      opt.value = entry.id;
      opt.textContent = entry.path;
      dom.bulkMoveSelect.appendChild(opt);
    });

    if (typeof dom.bulkMoveDialog.showModal === 'function') {
      dom.bulkMoveDialog.showModal();
    } else {
      bulkMoveSelected(dom.bulkMoveSelect.value || null);
    }
  }

  async function bulkMoveSelected(destFolderId) {
    const targetId = destFolderId && foldersMap.has(destFolderId) ? destFolderId : null;
    const docIds = Array.from(multiSelectedDocs);
    const folderIds = Array.from(multiSelectedFolders);

    for (const fid of folderIds) {
      await moveFolderToParent(fid, targetId);
    }
    for (const did of docIds) {
      await moveDocToFolder(did, targetId);
    }

    const total = docIds.length + folderIds.length;
    const destName = targetId ? foldersMap.get(targetId).name : 'Files (Root)';
    clearMultiSelection(true);
    toast(`Moved ${total} ${total === 1 ? 'item' : 'items'} to "${destName}".`, 'success');
  }

  async function bulkDeleteSelected() {
    const docIds = Array.from(multiSelectedDocs);
    const folderIds = Array.from(multiSelectedFolders);
    const total = docIds.length + folderIds.length;
    if (total === 0) return;

    const ok = window.confirm(
      `Remove ${total} selected ${total === 1 ? 'item' : 'items'}?\n\n` +
      (docIds.length > 0 ? `• ${docIds.length} PDF ${docIds.length === 1 ? 'file' : 'files'} will be removed from Recent.\n` : '') +
      (folderIds.length > 0 ? `• ${folderIds.length} ${folderIds.length === 1 ? 'folder' : 'folders'} will be deleted (any unselected PDFs inside will move up safely).` : '')
    );
    if (!ok) return;

    for (const did of docIds) {
      await removeRecentFromDb(did);
    }
    for (const fid of folderIds) {
      const folder = foldersMap.get(fid);
      if (!folder) continue;
      const parentId = folder.parentId || null;
      foldersMap.delete(fid);
      const updatedFolders = [];
      const updatedRecent = [];
      const updatedDocs = [];
      foldersMap.forEach((f) => {
        if (f.parentId === fid) { f.parentId = parentId; updatedFolders.push(f); }
      });
      recentMap.forEach((item) => {
        if (item.folderId === fid) { item.folderId = parentId; updatedRecent.push(item); }
      });
      docs.forEach((rec) => {
        if (rec.folderId === fid) { rec.folderId = parentId; updatedDocs.push(rec); }
      });
      if (saveState.storageOk) {
        try {
          const db = await getDb();
          const tx = db.transaction([STORE_FOLDERS, STORE_RECENT, STORE_DOCS], 'readwrite');
          tx.objectStore(STORE_FOLDERS).delete(fid);
          updatedFolders.forEach((f) => tx.objectStore(STORE_FOLDERS).put(f));
          updatedRecent.forEach((it) => tx.objectStore(STORE_RECENT).put(it));
          updatedDocs.forEach((r) => tx.objectStore(STORE_DOCS).put(serializeDoc(r)));
          await txDone(tx);
        } catch (err) {
          console.warn('Bulk folder delete failed:', err);
        }
      }
      if (workspace.homeSection === `folder:${fid}`) {
        workspace.homeSection = parentId ? `folder:${parentId}` : 'files';
      }
    }

    clearMultiSelection(true);
    renderFoldersRail();
    renderRecentGrid();
    toast(`Removed ${total} ${total === 1 ? 'item' : 'items'}.`, 'info');
  }

  /** Collect all selected PDFs (plus PDFs inside selected folders) and share via Web Share API or ZIP download. */
  async function bulkShareSelected() {
    const collectedIds = new Set(multiSelectedDocs);

    // Include PDFs inside any selected folders (and their subfolders)
    if (multiSelectedFolders.size > 0) {
      const folderSet = new Set(multiSelectedFolders);
      let added = true;
      while (added) {
        added = false;
        foldersMap.forEach((f) => {
          if (f.parentId && folderSet.has(f.parentId) && !folderSet.has(f.id)) {
            folderSet.add(f.id);
            added = true;
          }
        });
      }
      recentMap.forEach((item) => {
        if (item.folderId && folderSet.has(item.folderId)) collectedIds.add(item.id);
      });
    }

    if (collectedIds.size === 0) {
      toast('No PDF files found inside the selected items to share.', 'warning');
      return;
    }

    dom.bulkShareBtn.disabled = true;
    try {
      const filesToShare = [];
      for (const id of collectedIds) {
        const meta = recentMap.get(id) || docs.get(id);
        if (!meta) continue;
        let bytes = docs.has(id) && docs.get(id).bytes ? docs.get(id).bytes : await loadFileBytes(id);
        if (!bytes) continue;
        filesToShare.push(new File([bytes], meta.fileName || 'document.pdf', { type: 'application/pdf' }));
      }

      if (filesToShare.length === 0) {
        toast('Could not read the selected PDF files from local storage.', 'warning');
        return;
      }

      // 1. Try native Web Share API (works great on Android/MatePad/iOS/Windows Share Sheet)
      if (typeof navigator.share === 'function' && typeof navigator.canShare === 'function' && navigator.canShare({ files: filesToShare })) {
        try {
          await navigator.share({
            files: filesToShare,
            title: filesToShare.length === 1 ? filesToShare[0].name : `${filesToShare.length} PDF files from EditFileOS`,
          });
          toast(`Shared ${filesToShare.length} ${filesToShare.length === 1 ? 'file' : 'files'}.`, 'success');
          return;
        } catch (shareErr) {
          if (shareErr && shareErr.name === 'AbortError') return; // user cancelled share sheet
        }
      }

      // 2. Fallback: Single PDF downloads directly; multiple PDFs bundle into a clean ZIP locally
      if (filesToShare.length === 1) {
        downloadBlob(filesToShare[0], filesToShare[0].name);
        toast(`Downloaded "${filesToShare[0].name}" for sharing.`, 'success');
      } else if (await ensureJsZip()) {
        const zip = new window.JSZip();
        const usedNames = new Set();
        filesToShare.forEach((file) => {
          let name = file.name;
          let idx = 2;
          while (usedNames.has(name.toLowerCase())) {
            name = `${baseName(file.name)} (${idx}).pdf`;
            idx += 1;
          }
          usedNames.add(name.toLowerCase());
          zip.file(name, file);
        });
        const zipBlob = await zip.generateAsync({ type: 'blob' });
        downloadBlob(zipBlob, `EditFileOS-Files-${filesToShare.length}.zip`);
        toast(`Bundled ${filesToShare.length} PDFs into a ZIP for sharing.`, 'success');
      } else {
        filesToShare.forEach((f) => downloadBlob(f, f.name));
        toast(`Downloaded ${filesToShare.length} PDF files.`, 'success');
      }
    } finally {
      dom.bulkShareBtn.disabled = getMultiSelectCount() === 0;
    }
  }

  // ----------------- Windows-Style Context Menu -----------------
  function hideContextMenu() {
    if (dom.explorerContextMenu) dom.explorerContextMenu.hidden = true;
  }

  function showContextMenu(x, y, type, targetId = null) {
    if (!dom.explorerContextMenu) return;
    const menu = dom.explorerContextMenu;
    menu.innerHTML = '';

    const addItem = (label, onClick, { danger = false, dividerBefore = false } = {}) => {
      if (dividerBefore) {
        const sep = document.createElement('div');
        sep.className = 'explorer-ctx__sep';
        menu.appendChild(sep);
      }
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `explorer-ctx__item${danger ? ' is-danger' : ''}`;
      btn.setAttribute('role', 'menuitem');
      btn.textContent = label;
      btn.addEventListener('click', () => {
        hideContextMenu();
        onClick();
      });
      menu.appendChild(btn);
    };

    if (type === 'folder' && targetId && foldersMap.has(targetId)) {
      const folder = foldersMap.get(targetId);
      addItem('Open folder', () => {
        expandedFolders.add(folder.id);
        setHomeSection(`folder:${folder.id}`);
      });
      addItem('New subfolder…', () => openNewFolderDialog(folder.id));
      addItem('Rename / Change color… (F2)', () => openEditFolderDialog(folder.id), { dividerBefore: true });
      if (folder.parentId) {
        addItem('Move to Files (Root)', () => moveFolderToParent(folder.id, null));
      }
      addItem('Delete folder', () => deleteFolder(folder.id), { danger: true, dividerBefore: true });
    } else if (type === 'doc' && targetId && recentMap.has(targetId)) {
      const item = recentMap.get(targetId);
      addItem('Open in Studio', () => reopenRecentDoc(item.id));
      addItem('Rename… (F2)', () => openRenameDocDialog(item.id), { dividerBefore: true });
      addItem(item.starred ? 'Remove star' : 'Star / Pin', () => toggleStarRecent(item.id));
      if (item.folderId) {
        addItem('Move out of folder', () => moveDocToFolder(item.id, null));
      }
      addItem('Remove from Recent', () => removeRecentFromDb(item.id), { danger: true, dividerBefore: true });
    } else {
      addItem('New Folder…', () => openNewFolderDialog(getActiveFolderId()));
      addItem('Open PDF from Device…', () => dom.fileInput.click(), { dividerBefore: true });
      addItem('New Study Note…', () => openNewNoteDialog());
    }

    menu.hidden = false;
    const rect = menu.getBoundingClientRect();
    const left = clamp(x, 8, window.innerWidth - rect.width - 8);
    const top = clamp(y, 8, window.innerHeight - rect.height - 8);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function openNewNoteDialog() {
    const now = new Date();
    const stamp = `${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }).replace(':', '-')}`;
    dom.newNoteTitleInput.value = `Study Note (${stamp})`;
    dom.newNotePageCount.value = '1';

    document.querySelectorAll('.page-tpl-card[data-note-tpl]').forEach((card) => {
      const active = card.dataset.noteTpl === workspace.selectedNoteTemplate;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('.paper-tone-btn[data-note-tone]').forEach((btn) => {
      const active = btn.dataset.noteTone === workspace.selectedNoteTone;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    if (typeof dom.newNoteDialog.showModal === 'function') {
      dom.newNoteDialog.showModal();
      dom.newNoteTitleInput.select();
    } else {
      createBlankNotePdf({
        title: dom.newNoteTitleInput.value,
        template: workspace.selectedNoteTemplate,
        tone: workspace.selectedNoteTone,
        pageCount: 1,
      });
    }
  }

  /** Create a fresh A4 study/note PDF locally via pdf-lib with chosen paper template & tone. */
  async function createBlankNotePdf(options = {}) {
    if (!(await ensurePdfLib()) || !(await ensurePdfJs())) return;
    if (docs.size >= MAX_DOCS) {
      toast(`You can keep up to ${MAX_DOCS} documents open. Close a tab to create a new note.`, 'warning');
      return;
    }

    const template = options.template || workspace.selectedNoteTemplate || 'ruled';
    const tone = options.tone || workspace.selectedNoteTone || 'white';
    const pageCount = clamp(parseInt(options.pageCount, 10) || 1, 1, 20);
    const now = new Date();
    const fallbackTitle = `Study Note (${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${now.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }).replace(':', '-')})`;
    let rawTitle = String(options.title || '').trim() || fallbackTitle;
    if (!/\.pdf$/i.test(rawTitle)) rawTitle += '.pdf';

    try {
      const { PDFDocument, rgb } = window.PDFLib;
      const pdfDoc = await PDFDocument.create();

      for (let i = 0; i < pageCount; i += 1) {
        const page = pdfDoc.addPage([595.28, 841.89]); // A4 portrait
        drawPageTemplate(page, template, tone, rgb);
      }

      const bytes = await pdfDoc.save();
      const uint8 = new Uint8Array(bytes);
      const fileName = rawTitle;

      let thumbnail = '';
      try {
        const probe = await window.pdfjsLib.getDocument({ data: uint8.slice() }).promise;
        thumbnail = await generateFirstPageThumbnail(probe);
        probe.destroy();
      } catch (thumbErr) {
        console.debug('Blank note thumbnail skipped:', thumbErr);
      }

      const rec = createDocRecord({
        fileName,
        bytes: uint8,
        numPages: pageCount,
        thumbnail,
        isNote: true,
        noteTemplate: template,
        noteTone: tone,
        folderId: getActiveFolderId(),
      });

      docs.set(rec.id, rec);
      workspace.order.push(rec.id);
      if (saveState.storageOk) {
        await persistNewDoc(rec);
      } else {
        recentMap.set(rec.id, serializeRecent(rec));
        renderFoldersRail();
        renderRecentGrid();
      }

      workspace.showingRecent = false;
      renderTabs();
      await activateDoc(rec.id);
      setActiveTool('pen');
      // On dark paper, auto-switch pen from black to crisp white so ink is immediately visible
      if (tone === 'dark' && settings.penColor.toLowerCase() === '#111827') {
        setActiveColor('#f8fafc');
      }
      scheduleSave();
      toast(`Created "${fileName}" (${pageCount} ${pageCount === 1 ? 'page' : 'pages'}).`, 'success');
    } catch (err) {
      console.error('Failed to create blank note PDF:', err);
      toast('Could not create a blank note PDF.', 'warning');
    }
  }

  async function pruneRecentLimit() {
    if (recentMap.size <= MAX_RECENT) return;
    const sorted = Array.from(recentMap.values()).sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
    const toRemove = sorted.slice(MAX_RECENT);
    for (const item of toRemove) {
      if (!docs.has(item.id)) {
        await removeRecentFromDb(item.id);
      }
    }
  }

  async function clearAllRecent() {
    if (recentMap.size === 0) return;
    const ok = window.confirm('Clear all recent PDFs from local browser storage?\n\nCurrently open tabs will stay open.');
    if (!ok) return;

    const idsToDeleteFiles = [];
    recentMap.forEach((_item, id) => {
      if (!docs.has(id)) idsToDeleteFiles.push(id);
    });
    recentMap.clear();

    if (saveState.storageOk) {
      try {
        const db = await getDb();
        const tx = db.transaction([STORE_RECENT, STORE_FILES], 'readwrite');
        tx.objectStore(STORE_RECENT).clear();
        const fileStore = tx.objectStore(STORE_FILES);
        idsToDeleteFiles.forEach((id) => fileStore.delete(id));
        await txDone(tx);
      } catch (err) {
        console.warn('IndexedDB clear recent failed:', err);
      }
    }

    if (workspace.selectedRecentId && !recentMap.has(workspace.selectedRecentId)) {
      closeInspector();
    }
    renderRecentGrid();
    toast('Cleared recent files history.', 'info');
  }

  async function loadFileBytes(id) {
    try {
      const db = await getDb();
      const tx = db.transaction(STORE_FILES, 'readonly');
      const buf = await reqToPromise(tx.objectStore(STORE_FILES).get(id));
      return buf ? new Uint8Array(buf) : null;
    } catch (err) {
      console.warn('IndexedDB file load failed:', err);
      return null;
    }
  }

  /** Migrate the v1 single-session store into the multi-document stores. */
  async function migrateLegacySession(db) {
    if (!db.objectStoreNames.contains(STORE_LEGACY)) return null;
    try {
      const readTx = db.transaction(STORE_LEGACY, 'readonly');
      const legacy = await reqToPromise(readTx.objectStore(STORE_LEGACY).get('current'));
      if (!legacy || !legacy.pdfBytes) return null;

      const rec = createDocRecord({
        fileName: legacy.fileName || 'document.pdf',
        bytes: new Uint8Array(legacy.pdfBytes),
        annotations: legacy.annotations || {},
        currentPage: legacy.currentPage || 1,
        zoom: legacy.zoom || 0,
      });
      await persistNewDoc(rec);

      const delTx = db.transaction(STORE_LEGACY, 'readwrite');
      delTx.objectStore(STORE_LEGACY).delete('current');
      await txDone(delTx);
      return rec;
    } catch (err) {
      console.warn('Legacy session migration skipped:', err);
      return null;
    }
  }

  async function restoreWorkspaceFromDb() {
    let db;
    try {
      db = await getDb();
    } catch (err) {
      console.warn('IndexedDB unavailable:', err);
      saveState.storageOk = false;
      return;
    }

    try {
      const tx = db.transaction([STORE_DOCS, STORE_RECENT, STORE_FOLDERS, STORE_WORKSPACE], 'readonly');
      const [allDocs, allRecent, allFolders, wsState] = await Promise.all([
        reqToPromise(tx.objectStore(STORE_DOCS).getAll()),
        reqToPromise(tx.objectStore(STORE_RECENT).getAll()),
        reqToPromise(tx.objectStore(STORE_FOLDERS).getAll()),
        reqToPromise(tx.objectStore(STORE_WORKSPACE).get(WORKSPACE_KEY)),
      ]);

      (allFolders || []).forEach((folder) => {
        if (folder && folder.id) foldersMap.set(folder.id, folder);
      });

      (allRecent || []).forEach((item) => {
        if (item && item.id) recentMap.set(item.id, item);
      });

      const metaById = new Map((allDocs || []).map((meta) => [meta.id, meta]));
      const order = wsState && Array.isArray(wsState.order) ? wsState.order : [];
      // Keep saved tab order, then append any orphaned docs
      const finalOrder = order.filter((id) => metaById.has(id));
      metaById.forEach((_meta, id) => {
        if (!finalOrder.includes(id)) finalOrder.push(id);
      });

      finalOrder.forEach((id) => {
        const meta = metaById.get(id);
        const rec = {
          ...meta,
          annotations: meta.annotations || {},
          bookmarks: meta.bookmarks || {},
          thumbnail: meta.thumbnail || (recentMap.get(id) ? recentMap.get(id).thumbnail : ''),
          bytes: null,
          undoStack: [],
          redoStack: [],
        };
        docs.set(id, rec);
        if (!recentMap.has(id)) {
          recentMap.set(id, serializeRecent(rec));
        }
      });
      workspace.order = finalOrder;

      const migrated = await migrateLegacySession(db);
      if (migrated) {
        docs.set(migrated.id, migrated);
        workspace.order.push(migrated.id);
      }

      // First-time visitor onboarding: seed a lightweight 3-page Sample PDF card
      seedFirstTimeSampleIfNeeded();

      renderFoldersRail();
      renderRecentGrid();

      let activeId = wsState && wsState.activeId;
      if (migrated) activeId = migrated.id;
      if (!activeId || !docs.has(activeId)) activeId = workspace.order[0] || null;

      if (activeId) {
        renderTabs();
        await activateDoc(activeId, { restored: true });
      } else {
        showRecentHub();
      }
    } catch (err) {
      console.warn('Workspace restore failed:', err);
    }
  }

  // ----------------- Auto-Save Scheduling -----------------
  function setSaveStatus(label, mode = 'saved') {
    if (!dom.saveStatus) return;
    dom.saveStatus.textContent = label;
    dom.saveStatus.classList.toggle('is-saving', mode === 'saving');
    dom.saveStatus.classList.toggle('is-error', mode === 'error');
  }

  function markDirty(rec = activeDoc()) {
    if (!rec) return;
    rec.updatedAt = Date.now();
    saveState.dirtyDocs.add(rec.id);
    scheduleSave();
  }

  function scheduleSave() {
    if (!saveState.storageOk) return;
    setSaveStatus('Saving…', 'saving');
    clearTimeout(saveState.timer);
    saveState.timer = setTimeout(flushSave, SAVE_DELAY_MS);
  }

  async function flushSave() {
    clearTimeout(saveState.timer);
    saveState.timer = null;
    if (!saveState.storageOk) return;
    const recs = Array.from(saveState.dirtyDocs)
      .map((id) => docs.get(id))
      .filter(Boolean);
    saveState.dirtyDocs.clear();
    try {
      await persistDocsAndWorkspace(recs);
      setSaveStatus('Saved locally', 'saved');
    } catch (err) {
      console.warn('IndexedDB save failed:', err);
      setSaveStatus('Not saved', 'error');
    }
  }

  // ----------------- Document Lifecycle -----------------
  function createDocRecord({ id = null, fileName, bytes, annotations = {}, bookmarks = {}, currentPage = 1, zoom = 0, numPages = 0, thumbnail = '', starred = false, isNote = false, noteTemplate = 'ruled', noteTone = 'white', folderId = null }) {
    const now = Date.now();
    return {
      id: id || generateId('doc'),
      fileName: fileName || 'document.pdf',
      fileSize: bytes ? bytes.byteLength : 0,
      numPages,
      annotations,
      bookmarks: bookmarks || {},
      currentPage,
      zoom,
      thumbnail,
      starred: Boolean(starred),
      isNote: Boolean(isNote),
      noteTemplate: noteTemplate || 'ruled',
      noteTone: noteTone || 'white',
      folderId: folderId || null,
      openedAt: now,
      updatedAt: now,
      bytes,
      undoStack: [],
      redoStack: [],
    };
  }

  async function openFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;
    if (!(await ensurePdfJs())) return;

    const pdfs = files.filter(isPdfFile);
    if (pdfs.length < files.length) {
      toast(`${files.length - pdfs.length} file(s) skipped — only PDF files can be opened in Studio.`, 'warning');
    }

    let targetId = null;
    let openedCount = 0;

    for (const file of pdfs) {
      const duplicate = Array.from(docs.values()).find(
        (d) => d.fileName === file.name && d.fileSize === file.size
      );
      if (duplicate) {
        targetId = duplicate.id;
        continue;
      }
      if (docs.size >= MAX_DOCS) {
        toast(`You can keep up to ${MAX_DOCS} documents open. Close a tab to open more.`, 'warning');
        break;
      }

      // If this exact file is already in Recent history, reuse its ID & saved annotations
      const matchingRecent = Array.from(recentMap.values()).find(
        (r) => r.fileName === file.name && r.fileSize === file.size
      );

      const bytes = new Uint8Array(await file.arrayBuffer());

      // Validate the file, read its page count, and capture its first-page thumbnail
      let numPages = 0;
      let thumbnail = matchingRecent ? matchingRecent.thumbnail || '' : '';
      try {
        const probe = await window.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
        numPages = probe.numPages;
        if (!thumbnail) {
          thumbnail = await generateFirstPageThumbnail(probe);
        }
        probe.destroy();
      } catch (err) {
        console.error('Invalid PDF:', err);
        toast(`"${file.name}" could not be opened. It may be corrupted or password-protected.`, 'warning');
        continue;
      }

      const rec = createDocRecord({
        id: matchingRecent ? matchingRecent.id : null,
        fileName: file.name,
        bytes,
        numPages,
        thumbnail,
        starred: matchingRecent ? Boolean(matchingRecent.starred) : false,
        isNote: matchingRecent ? Boolean(matchingRecent.isNote) : false,
        folderId: matchingRecent ? matchingRecent.folderId || null : getActiveFolderId(),
        annotations: matchingRecent ? cloneStrokesObj(matchingRecent.annotations) : {},
        currentPage: matchingRecent ? matchingRecent.currentPage || 1 : 1,
        zoom: matchingRecent ? matchingRecent.zoom || 0 : 0,
      });
      docs.set(rec.id, rec);
      workspace.order.push(rec.id);
      targetId = rec.id;
      openedCount += 1;

      if (saveState.storageOk) {
        try {
          await persistNewDoc(rec);
        } catch (err) {
          console.warn('Could not store PDF locally:', err);
          toast('Local storage is full — this document will not be restored after a refresh.', 'warning');
        }
      } else {
        recentMap.set(rec.id, serializeRecent(rec));
        renderFoldersRail();
      renderRecentGrid();
      }
    }

    if (targetId) {
      workspace.showingRecent = false;
      renderTabs();
      await activateDoc(targetId);
      scheduleSave();
      if (openedCount > 1) {
        toast(`Opened ${openedCount} documents in tabs.`, 'success');
      } else if (openedCount === 1) {
        const rec = docs.get(targetId);
        toast(`Opened "${rec.fileName}" (${rec.numPages} ${rec.numPages === 1 ? 'page' : 'pages'}).`, 'success');
      }
    }
  }

  function cloneStrokesObj(annotations) {
    return annotations ? JSON.parse(JSON.stringify(annotations)) : {};
  }

  async function reopenRecentDoc(id) {
    if (docs.has(id)) {
      workspace.showingRecent = false;
      const rec = docs.get(id);
      if (workspace.activeId === id && view.pdfDoc) {
        showWorkspace(rec);
        setSidebarOpen(window.innerWidth > 960 ? settings.sidebarOpen : false);
        renderTabs();
        return;
      }
      await activateDoc(id);
      return;
    }

    if (docs.size >= MAX_DOCS) {
      toast(`You can keep up to ${MAX_DOCS} documents open. Close a tab to open more.`, 'warning');
      return;
    }

    const recent = recentMap.get(id);
    if (!recent) return;

    let bytes = await loadFileBytes(id);
    if (!bytes && recent.isSample) {
      bytes = await loadSamplePdfBytes();
      if (bytes) {
        recent.fileSize = bytes.byteLength;
      }
    }
    if (!bytes) {
      toast(`"${recent.fileName}" is no longer cached in local storage and was removed from Recent.`, 'warning');
      await removeRecentFromDb(id);
      return;
    }

    const rec = createDocRecord({
      id: recent.id,
      fileName: recent.fileName,
      bytes,
      numPages: recent.numPages || 0,
      thumbnail: recent.thumbnail || '',
      starred: Boolean(recent.starred),
      isNote: Boolean(recent.isNote),
      folderId: recent.folderId || null,
      annotations: cloneStrokesObj(recent.annotations),
      bookmarks: recent.bookmarks ? JSON.parse(JSON.stringify(recent.bookmarks)) : {},
      currentPage: recent.currentPage || 1,
      zoom: recent.zoom || 0,
    });

    docs.set(rec.id, rec);
    workspace.order.push(rec.id);
    if (recent.isSample) {
      await persistNewDoc(rec);
    }
    workspace.showingRecent = false;
    markDirty(rec);
    renderTabs();
    await activateDoc(rec.id);
  }

  function teardownView() {
    if (view.observer) {
      view.observer.disconnect();
      view.observer = null;
    }
    if (view.thumbObserver) {
      view.thumbObserver.disconnect();
      view.thumbObserver = null;
    }
    view.renderGeneration += 1;
    if (view.pdfDoc) {
      try {
        view.pdfDoc.destroy();
      } catch (err) {
        // ignore
      }
      view.pdfDoc = null;
    }
    view.pageInfos.clear();
    resetPointerState();
    dom.pagesContainer.innerHTML = '';
    dom.thumbnailList.innerHTML = '';
  }

  async function activateDoc(id, { restored = false } = {}) {
    const rec = docs.get(id);
    if (!rec) return;

    // Returning from Recent hub to an already-loaded active document
    if (workspace.activeId === id && view.pdfDoc) {
      if (workspace.showingRecent) {
        workspace.showingRecent = false;
        showWorkspace(rec);
        setSidebarOpen(window.innerWidth > 960 ? settings.sidebarOpen : false);
        renderTabs();
      }
      return;
    }
    if (!(await ensurePdfJs())) return;

    const token = ++view.switchToken;
    await flushSave();
    teardownView();
    workspace.showingRecent = false;
    workspace.activeId = id;
    renderTabs();
    setControlsEnabled(false);

    if (!rec.bytes) {
      rec.bytes = await loadFileBytes(id);
      if (token !== view.switchToken) return;
      if (!rec.bytes) {
        toast(`"${rec.fileName}" is no longer available in local storage and was closed.`, 'warning');
        await closeDoc(id, { skipConfirm: true, removeFromRecent: true });
        return;
      }
    }

    let pdfDoc;
    try {
      pdfDoc = await window.pdfjsLib.getDocument({ data: rec.bytes.slice() }).promise;
    } catch (err) {
      console.error('Failed to open PDF:', err);
      toast(`"${rec.fileName}" could not be opened.`, 'warning');
      await closeDoc(id, { skipConfirm: true, removeFromRecent: true });
      return;
    }
    if (token !== view.switchToken) {
      pdfDoc.destroy();
      return;
    }

    view.pdfDoc = pdfDoc;
    rec.numPages = pdfDoc.numPages;
    rec.currentPage = clamp(rec.currentPage || 1, 1, rec.numPages);
    rec.updatedAt = Date.now();

    // Backfill thumbnail for upgraded v2/v1 documents if missing
    if (!rec.thumbnail) {
      rec.thumbnail = await generateFirstPageThumbnail(pdfDoc);
      if (token !== view.switchToken) return;
      saveState.dirtyDocs.add(rec.id);
    }

    if (!rec.zoom) {
      const firstPage = await pdfDoc.getPage(1);
      const baseVp = firstPage.getViewport({ scale: 1 });
      const sidebarAllowance = window.innerWidth > 960 ? 260 : 32;
      const availableWidth = Math.max(300, dom.viewport.clientWidth - sidebarAllowance - 48);
      rec.zoom = clamp(Number((availableWidth / baseVp.width).toFixed(2)), 0.6, 1.4);
    }
    rec.zoom = clamp(rec.zoom, MIN_ZOOM, MAX_ZOOM);

    showWorkspace(rec);
    setSidebarOpen(window.innerWidth > 960 ? settings.sidebarOpen : false);

    const gen = view.renderGeneration;
    await buildPagePlaceholders(rec, gen);
    if (token !== view.switchToken || gen !== view.renderGeneration) return;

    buildThumbnails(rec, gen);
    setupIntersectionObserver(gen);
    scrollToPage(rec.currentPage, 'auto');

    setControlsEnabled(true);
    updateNavButtons();
    updateHistoryButtons();
    renderBookmarks();
    renderTabs();
    renderRecentGrid();
    setSaveStatus(saveState.storageOk ? 'Saved locally' : 'Not saved', saveState.storageOk ? 'saved' : 'error');
    if (restored) {
      toast(`Restored ${docs.size === 1 ? `"${rec.fileName}"` : `${docs.size} documents`} from local storage.`, 'info');
    }
    saveState.dirtyDocs.add(rec.id);
    scheduleSave();
  }

  async function closeDoc(id, { removeFromRecent = false } = {}) {
    const rec = docs.get(id);
    if (!rec) return;

    const idx = workspace.order.indexOf(id);
    if (idx !== -1) workspace.order.splice(idx, 1);
    docs.delete(id);
    saveState.dirtyDocs.delete(id);

    if (removeFromRecent) {
      await removeRecentFromDb(id);
      if (saveState.storageOk) {
        try {
          const db = await getDb();
          const tx = db.transaction(STORE_DOCS, 'readwrite');
          tx.objectStore(STORE_DOCS).delete(id);
          await txDone(tx);
        } catch (err) {
          console.warn('IndexedDB doc delete failed:', err);
        }
      }
    } else {
      await removeOpenDocFromDb(id, rec);
    }

    if (workspace.activeId === id) {
      workspace.activeId = null;
      const nextId = workspace.order[Math.min(Math.max(idx, 0), workspace.order.length - 1)];
      if (nextId && !workspace.showingRecent) {
        await activateDoc(nextId);
      } else if (!nextId) {
        view.switchToken += 1;
        teardownView();
        showRecentHub();
      }
    }

    renderTabs();
    renderRecentGrid();
    scheduleSave();
  }

  // ----------------- Workspace UI State -----------------
  function setControlsEnabled(enabled) {
    [
      dom.toggleSidebarBtn,
      dom.pageNumInput,
      dom.bookmarkCurrentPageBtn,
      dom.addPageBtn,
      dom.sidebarAddPageBtn,
      dom.zoomOutBtn,
      dom.zoomInBtn,
      dom.fitWidthBtn,
      dom.fitPageBtn,
      dom.searchPdfBtn,
      dom.focusModeBtn,
      dom.clearPageBtn,
      dom.exportPdfBtn,
    ].forEach((el) => {
      if (el) el.disabled = !enabled;
    });
    const docOnlyActions = new Set(['add-page', 'delete-page', 'extract', 'page-png', 'download-original']);
    if (dom.quickToolsPanel) {
      dom.quickToolsPanel.querySelectorAll('.studio-menu__item[data-action]').forEach((btn) => {
        if (docOnlyActions.has(btn.dataset.action)) {
          btn.disabled = !enabled;
        }
      });
    }
    if (!enabled) {
      dom.prevPageBtn.disabled = true;
      dom.nextPageBtn.disabled = true;
      dom.undoBtn.disabled = true;
      dom.redoBtn.disabled = true;
    }
  }

  function showWorkspace(rec) {
    workspace.showingRecent = false;
    dom.studioToolbar.hidden = false;
    dom.homeView.hidden = true;
    dom.pagesContainer.hidden = false;
    dom.toolPalette.hidden = false;
    if (dom.toolPalette.classList.contains('studio-dock--top')) {
      requestAnimationFrame(() => {
        dom.toolPalette.style.top = `${getDockTopOffset()}px`;
      });
    }
    dom.docMeta.hidden = false;
    dom.docInfo.textContent = `${rec.numPages} ${rec.numPages === 1 ? 'page' : 'pages'} · ${formatBytes(rec.fileSize)}`;
    dom.pageCountLabel.textContent = String(rec.numPages);
    dom.sidebarPageCount.textContent = String(rec.numPages);
    dom.pageNumInput.max = String(rec.numPages);
    dom.pageNumInput.value = String(rec.currentPage);
    dom.zoomPercent.textContent = `${Math.round(rec.zoom * 100)}%`;
    document.title = `${rec.fileName} — PDF Studio | EditFileOS`;
    updateRecentTabState();
  }

  function showRecentHub() {
    if (settings.focusMode) setFocusMode(false);
    if (pdfFindState.open) closeFindBar();
    workspace.showingRecent = true;
    dom.studioToolbar.hidden = true;
    dom.pagesContainer.hidden = true;
    dom.toolPalette.hidden = true;
    dom.sidebar.classList.add('is-collapsed');
    dom.homeView.hidden = false;
    setMorePopoverOpen(false);
    renderRecentGrid();
    renderTabs();
    updateRecentTabState();
    document.title = 'PDF Studio & Reader — Home & Recent Files | EditFileOS';
  }

  function updateRecentTabState() {
    if (dom.homeTabBtn) {
      dom.homeTabBtn.classList.toggle('is-active', workspace.showingRecent);
      dom.homeTabBtn.setAttribute('aria-selected', String(workspace.showingRecent));
    }
    if (dom.recentCountBadge) {
      dom.recentCountBadge.textContent = String(recentMap.size);
      dom.recentCountBadge.hidden = recentMap.size === 0;
    }

    // Update left rail counts
    const all = Array.from(recentMap.values());
    const starredCount = all.filter((i) => i.starred).length;
    const notesCount = all.filter((i) => i.isNote).length;
    const setBadge = (el, n) => {
      if (!el) return;
      el.textContent = String(n);
      el.hidden = n === 0;
    };
    setBadge(dom.railRecentCount, all.length);
    setBadge(dom.railStarredCount, starredCount);
    setBadge(dom.railFilesCount, all.length);
    setBadge(dom.railNotesCount, notesCount);
  }

  function setHomeSection(section) {
    workspace.homeSection = section;
    if (dom.homeRail) {
      dom.homeRail.querySelectorAll('.home-rail__item[data-section]').forEach((btn) => {
        const active = btn.dataset.section === section;
        btn.classList.toggle('is-active', active);
        if (active) btn.setAttribute('aria-current', 'page');
        else btn.removeAttribute('aria-current');
      });
    }
    renderFoldersRail();
    renderRecentGrid();
  }

  function selectRecentItem(id) {
    if (!recentMap.has(id)) {
      closeInspector();
      return;
    }
    workspace.selectedFolderId = null;
    workspace.selectedRecentId = id;
    dom.recentGrid.querySelectorAll('.recent-card, .folder-card').forEach((el) => {
      el.classList.toggle('is-selected', el.dataset.docId === id);
    });
    renderInspector();
  }

  function selectFolderCard(folderId) {
    closeInspector();
    workspace.selectedFolderId = folderId;
    dom.recentGrid.querySelectorAll('.folder-card').forEach((el) => {
      el.classList.toggle('is-selected', el.dataset.folderId === folderId);
    });
  }

  function closeInspector() {
    workspace.selectedRecentId = null;
    if (dom.homeInspector) dom.homeInspector.hidden = true;
    if (dom.recentGrid) {
      dom.recentGrid.querySelectorAll('.recent-card.is-selected').forEach((el) => el.classList.remove('is-selected'));
    }
  }

  function renderBreadcrumbs() {
    const activeFid = getActiveFolderId();
    if (!activeFid || !foldersMap.has(activeFid)) {
      dom.homeBreadcrumbs.hidden = true;
      return;
    }
    dom.homeBreadcrumbs.hidden = false;
    dom.breadcrumbTrail.innerHTML = '';

    const rootBtn = document.createElement('button');
    rootBtn.type = 'button';
    rootBtn.className = 'home-crumb';
    rootBtn.textContent = 'Files';
    rootBtn.addEventListener('click', () => setHomeSection('files'));
    attachFolderDropTarget(rootBtn, null);
    dom.breadcrumbTrail.appendChild(rootBtn);

    const chain = getFolderPath(activeFid);
    chain.forEach((folder, idx) => {
      const sep = document.createElement('span');
      sep.className = 'home-crumb-sep';
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '›';
      dom.breadcrumbTrail.appendChild(sep);

      const isLast = idx === chain.length - 1;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `home-crumb${isLast ? ' is-current' : ''}`;
      btn.setAttribute('dir', 'auto');
      btn.textContent = folder.name;
      if (!isLast) {
        btn.addEventListener('click', () => setHomeSection(`folder:${folder.id}`));
        attachFolderDropTarget(btn, folder.id);
      }
      dom.breadcrumbTrail.appendChild(btn);
    });
  }

  function renderInspector() {
    const id = workspace.selectedRecentId;
    const item = id ? recentMap.get(id) : null;
    if (!item || !dom.homeInspector) {
      closeInspector();
      return;
    }

    dom.homeInspector.hidden = false;
    dom.inspectorThumbWrap.innerHTML = '';
    if (item.thumbnail) {
      const img = document.createElement('img');
      img.src = item.thumbnail;
      img.alt = '';
      img.className = 'home-inspector__img';
      dom.inspectorThumbWrap.appendChild(img);
    } else {
      const ph = document.createElement('div');
      ph.className = 'recent-card__placeholder';
      ph.textContent = 'PDF';
      dom.inspectorThumbWrap.appendChild(ph);
    }

    dom.inspectorName.textContent = item.fileName;
    dom.inspectorName.title = item.fileName;
    dom.inspectorDate.textContent = formatRelativeDate(item.lastOpenedAt);
    dom.inspectorPages.textContent = item.numPages ? `${item.numPages} ${item.numPages === 1 ? 'page' : 'pages'}` : '—';
    dom.inspectorSize.textContent = formatBytes(item.fileSize);

    const flags = [];
    if (docs.has(item.id)) flags.push('Open in tab');
    if (item.isNote) flags.push('Study Note');
    if (item.hasAnnotations) flags.push('Annotated');
    flags.push('Local IndexedDB');
    dom.inspectorStatus.textContent = flags.join(' · ');

    dom.inspectorStarBtn.classList.toggle('is-starred', Boolean(item.starred));
    dom.inspectorStarLabel.textContent = item.starred ? 'Starred' : 'Star / Pin';

    // Populate folder dropdown in Inspector with full nested paths
    if (dom.inspectorFolderSelect) {
      dom.inspectorFolderSelect.innerHTML = '<option value="">Files (Root / Unfiled)</option>';
      const list = Array.from(foldersMap.values())
        .map((folder) => ({
          id: folder.id,
          path: getFolderPath(folder.id).map((f) => f.name).join(' / '),
        }))
        .sort((a, b) => a.path.localeCompare(b.path));
      list.forEach((entry) => {
        const opt = document.createElement('option');
        opt.value = entry.id;
        opt.textContent = entry.path;
        dom.inspectorFolderSelect.appendChild(opt);
      });
      dom.inspectorFolderSelect.value = item.folderId && foldersMap.has(item.folderId) ? item.folderId : '';
    }
  }

  function renderRecentGrid() {
    if (!dom.recentGrid) return;
    const all = Array.from(recentMap.values());
    const section = workspace.homeSection || 'recent';
    const q = (workspace.searchQuery || '').trim().toLowerCase();
    let items = [];
    let childFolders = [];

    renderBreadcrumbs();

    if (section.startsWith('folder:')) {
      const fid = section.slice(7);
      const folder = foldersMap.get(fid);
      childFolders = Array.from(foldersMap.values()).filter((f) => f.parentId === fid);
      items = all.filter((i) => i.folderId === fid);
      dom.homeSectionTitle.textContent = folder ? folder.name : 'Folder';
      dom.emptyStateTitle.textContent = folder ? `"${folder.name}" is empty` : 'Folder is empty';
      dom.emptyStateDesc.textContent = 'Right-click to create a subfolder, drag PDFs or folders here, or drop a new PDF from your device.';
      dom.emptyStateBtn.textContent = 'Add PDF to Folder';
    } else if (section === 'starred') {
      items = all.filter((i) => i.starred);
      dom.homeSectionTitle.textContent = 'Starred';
      dom.emptyStateTitle.textContent = 'No starred files yet';
      dom.emptyStateDesc.textContent = 'Click the star icon on any recent PDF or in the file details drawer to pin it here.';
      dom.emptyStateBtn.textContent = 'Browse Device';
    } else if (section === 'files') {
      if (q) {
        childFolders = Array.from(foldersMap.values());
        items = all.slice();
      } else {
        childFolders = Array.from(foldersMap.values()).filter((f) => !f.parentId || !foldersMap.has(f.parentId));
        items = all.filter((i) => !i.folderId || !foldersMap.has(i.folderId));
      }
      dom.homeSectionTitle.textContent = 'Files';
      dom.emptyStateTitle.textContent = 'No local files or folders yet';
      dom.emptyStateDesc.textContent = 'Create folders to organize your PDFs like Windows Explorer, or drop PDF files here.';
      dom.emptyStateBtn.textContent = 'Browse Device';
    } else if (section === 'notes') {
      items = all.filter((i) => i.isNote);
      dom.homeSectionTitle.textContent = 'Notes';
      dom.emptyStateTitle.textContent = 'No study notes yet';
      dom.emptyStateDesc.textContent = 'Click "New Blank Note" above or in + Create to start a ruled A4 notebook page for stylus writing.';
      dom.emptyStateBtn.textContent = 'Open a PDF instead';
    } else {
      items = all.slice();
      dom.homeSectionTitle.textContent = 'Recent';
      dom.emptyStateTitle.textContent = 'Drop PDF files here, or click to browse';
      dom.emptyStateDesc.textContent = 'Your recently opened PDFs and local study notes will appear here — 100% private in your browser.';
      dom.emptyStateBtn.textContent = 'Browse Device';
    }

    // Apply search filter
    if (q) {
      childFolders = childFolders.filter((f) => (f.name || '').toLowerCase().includes(q));
      items = items.filter((i) => (i.fileName || '').toLowerCase().includes(q));
    }

    // Sort folders alphabetically & sort files by selected sort mode
    childFolders.sort((a, b) => (a.name || '').localeCompare(b.name || ''));
    if (workspace.sortBy === 'name') {
      items.sort((a, b) => (a.fileName || '').localeCompare(b.fileName || ''));
    } else if (workspace.sortBy === 'size') {
      items.sort((a, b) => (b.fileSize || 0) - (a.fileSize || 0));
    } else {
      items.sort((a, b) => (b.lastOpenedAt || 0) - (a.lastOpenedAt || 0));
    }

    const totalVisible = childFolders.length + items.length;
    updateRecentTabState();
    dom.homeGridFooter.hidden = section !== 'recent' || all.length === 0;
    dom.recentEmpty.hidden = totalVisible > 0;
    dom.recentGrid.hidden = totalVisible === 0;
    dom.recentGrid.classList.toggle('is-list-view', workspace.viewMode === 'list');
    dom.recentGrid.innerHTML = '';

    if (workspace.selectedRecentId && !items.some((i) => i.id === workspace.selectedRecentId)) {
      closeInspector();
    }

    const fragment = document.createDocumentFragment();

    // 1. Render Windows-Explorer Folder Cards first
    childFolders.forEach((folder) => {
      const isSelected = workspace.selectedFolderId === folder.id;
      const isChecked = multiSelectedFolders.has(folder.id);
      const itemCount = countFolderItems(folder.id);
      const subCount = Array.from(foldersMap.values()).filter((f) => f.parentId === folder.id).length;

      const fCard = document.createElement('article');
      fCard.className = `folder-card${isSelected ? ' is-selected' : ''}${isChecked ? ' is-checked' : ''}`;
      fCard.setAttribute('role', 'listitem');
      fCard.dataset.folderId = folder.id;
      fCard.draggable = true;
      fCard.addEventListener('dragstart', (e) => {
        if (e.dataTransfer) {
          e.dataTransfer.setData('text/x-pdfstudio-folder', folder.id);
          e.dataTransfer.effectAllowed = 'move';
        }
        fCard.classList.add('is-dragging');
      });
      fCard.addEventListener('dragend', () => fCard.classList.remove('is-dragging'));
      fCard.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectFolderCard(folder.id);
        showContextMenu(e.clientX, e.clientY, 'folder', folder.id);
      });
      attachFolderDropTarget(fCard, folder.id);

      const fCheck = document.createElement('button');
      fCheck.type = 'button';
      fCheck.className = 'item-check';
      fCheck.title = `Select folder "${folder.name}"`;
      fCheck.setAttribute('aria-label', `Select folder ${folder.name}`);
      fCheck.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
      fCheck.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleMultiSelectItem('folder', folder.id);
      });

      const fBtn = document.createElement('button');
      fBtn.type = 'button';
      fBtn.className = 'folder-card__btn';
      fBtn.title = `${folder.name}\nDouble-click to open · Right-click for options`;
      fBtn.addEventListener('click', (e) => {
        if (workspace.selectMode || e.ctrlKey || e.metaKey) {
          toggleMultiSelectItem('folder', folder.id);
        } else {
          selectFolderCard(folder.id);
        }
      });
      fBtn.addEventListener('dblclick', () => {
        if (workspace.selectMode) return;
        expandedFolders.add(folder.id);
        setHomeSection(`folder:${folder.id}`);
      });

      const fIcon = document.createElement('div');
      fIcon.className = 'folder-card__icon';
      const safeFolderColor = sanitizeHexColor(folder.color, '#2563eb');
      fIcon.innerHTML = `<svg width="44" height="44" viewBox="0 0 24 24" fill="${safeFolderColor}" stroke="${safeFolderColor}" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>`;

      const fBody = document.createElement('div');
      fBody.className = 'folder-card__body';

      const fName = document.createElement('span');
      fName.className = 'folder-card__name';
      fName.setAttribute('dir', 'auto');
      fName.textContent = folder.name;

      const fMeta = document.createElement('span');
      fMeta.className = 'folder-card__meta';
      const parts = [];
      if (subCount > 0) parts.push(`${subCount} ${subCount === 1 ? 'folder' : 'folders'}`);
      parts.push(`${itemCount} ${itemCount === 1 ? 'PDF' : 'PDFs'}`);
      fMeta.textContent = parts.join(' · ');

      fBody.append(fName, fMeta);
      fBtn.append(fIcon, fBody);

      const fMore = document.createElement('button');
      fMore.type = 'button';
      fMore.className = 'folder-card__menu-btn';
      fMore.title = 'Folder options';
      fMore.setAttribute('aria-label', `Options for folder ${folder.name}`);
      fMore.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="12" cy="5" r="2"></circle><circle cx="12" cy="12" r="2"></circle><circle cx="12" cy="19" r="2"></circle></svg>';
      fMore.addEventListener('click', (e) => {
        e.stopPropagation();
        const r = fMore.getBoundingClientRect();
        showContextMenu(r.left, r.bottom + 4, 'folder', folder.id);
      });

      fCard.append(fCheck, fBtn, fMore);
      fragment.appendChild(fCard);
    });

    // 2. Render PDF File Cards
    items.forEach((item) => {
      const isOpen = docs.has(item.id);
      const isSelected = workspace.selectedRecentId === item.id;
      const isChecked = multiSelectedDocs.has(item.id);
      const card = document.createElement('article');
      card.className = `recent-card${isOpen ? ' is-open' : ''}${isSelected ? ' is-selected' : ''}${isChecked ? ' is-checked' : ''}`;
      card.setAttribute('role', 'listitem');
      card.dataset.docId = item.id;
      card.draggable = true;
      card.addEventListener('dragstart', (e) => {
        if (e.dataTransfer) {
          e.dataTransfer.setData('text/x-pdfstudio-doc', item.id);
          e.dataTransfer.effectAllowed = 'move';
        }
        card.classList.add('is-dragging');
      });
      card.addEventListener('dragend', () => card.classList.remove('is-dragging'));
      card.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        selectRecentItem(item.id);
        showContextMenu(e.clientX, e.clientY, 'doc', item.id);
      });

      const docCheck = document.createElement('button');
      docCheck.type = 'button';
      docCheck.className = 'item-check';
      docCheck.title = `Select "${item.fileName}"`;
      docCheck.setAttribute('aria-label', `Select ${item.fileName}`);
      docCheck.innerHTML = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';
      docCheck.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleMultiSelectItem('doc', item.id);
      });

      // Single-click selects card + opens Inspector (or toggles multi-select); double-click opens full PDF Studio
      const openArea = document.createElement('button');
      openArea.type = 'button';
      openArea.className = 'recent-card__open';
      openArea.title = `${item.fileName}\nClick for details · Double-click to open`;
      openArea.addEventListener('click', (e) => {
        if (workspace.selectMode || e.ctrlKey || e.metaKey) {
          toggleMultiSelectItem('doc', item.id);
        } else {
          selectRecentItem(item.id);
        }
      });
      openArea.addEventListener('dblclick', () => {
        if (workspace.selectMode) return;
        reopenRecentDoc(item.id);
      });

      const thumbWrap = document.createElement('div');
      thumbWrap.className = 'recent-card__thumb';

      if (item.thumbnail) {
        const img = document.createElement('img');
        img.src = item.thumbnail;
        img.alt = '';
        img.loading = 'lazy';
        img.className = 'recent-card__img';
        thumbWrap.appendChild(img);
      } else {
        const placeholder = document.createElement('div');
        placeholder.className = 'recent-card__placeholder';
        placeholder.textContent = 'PDF';
        thumbWrap.appendChild(placeholder);
      }

      if (item.hasAnnotations || isOpen || item.isNote) {
        const badges = document.createElement('div');
        badges.className = 'recent-card__badges';
        if (isOpen) {
          const openBadge = document.createElement('span');
          openBadge.className = 'recent-card__badge recent-card__badge--open';
          openBadge.textContent = 'Open';
          badges.appendChild(openBadge);
        }
        if (item.isNote) {
          const noteBadge = document.createElement('span');
          noteBadge.className = 'recent-card__badge recent-card__badge--note';
          noteBadge.textContent = 'Note';
          badges.appendChild(noteBadge);
        }
        if (item.hasAnnotations) {
          const inkBadge = document.createElement('span');
          inkBadge.className = 'recent-card__badge recent-card__badge--ink';
          inkBadge.textContent = 'Annotated';
          badges.appendChild(inkBadge);
        }
        thumbWrap.appendChild(badges);
      }

      const body = document.createElement('div');
      body.className = 'recent-card__body';

      const nameEl = document.createElement('span');
      nameEl.className = 'recent-card__name';
      nameEl.setAttribute('dir', 'auto');
      nameEl.textContent = item.fileName;
      nameEl.title = item.fileName;

      const metaEl = document.createElement('div');
      metaEl.className = 'recent-card__meta';
      const dateSpan = document.createElement('span');
      dateSpan.className = 'recent-card__date';
      dateSpan.textContent = formatRelativeDate(item.lastOpenedAt);
      const infoSpan = document.createElement('span');
      infoSpan.className = 'recent-card__size';
      const pagesTxt = item.numPages ? `${item.numPages}p · ` : '';
      infoSpan.textContent = `${pagesTxt}${formatBytes(item.fileSize)}`;
      metaEl.append(dateSpan, infoSpan);

      const folder = item.folderId ? foldersMap.get(item.folderId) : null;
      if (folder && !section.startsWith('folder:')) {
        const folderTag = document.createElement('span');
        folderTag.className = 'recent-card__folder-tag';
        folderTag.setAttribute('dir', 'auto');
        folderTag.style.setProperty('--fcolor', folder.color || '#2563eb');
        folderTag.textContent = folder.name;
        body.appendChild(folderTag);
      }

      body.append(nameEl, metaEl);
      openArea.append(thumbWrap, body);

      // Quick star button on card
      const starBtn = document.createElement('button');
      starBtn.type = 'button';
      starBtn.className = `recent-card__star${item.starred ? ' is-starred' : ''}`;
      starBtn.title = item.starred ? 'Remove star' : 'Star / Pin';
      starBtn.setAttribute('aria-label', item.starred ? `Unstar ${item.fileName}` : `Star ${item.fileName}`);
      starBtn.innerHTML =
        '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
      starBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleStarRecent(item.id);
      });

      card.append(docCheck, openArea, starBtn);
      fragment.appendChild(card);
    });

    dom.recentGrid.appendChild(fragment);
    updateBulkBar();
    if (workspace.selectedRecentId && recentMap.has(workspace.selectedRecentId)) {
      renderInspector();
    }
  }

  function renderTabs() {
    dom.docTabs.innerHTML = '';
    workspace.order.forEach((id) => {
      const rec = docs.get(id);
      if (!rec) return;
      const isActive = !workspace.showingRecent && id === workspace.activeId;

      const tab = document.createElement('div');
      tab.className = `studio-tab${isActive ? ' is-active' : ''}`;
      tab.dataset.docId = id;

      const main = document.createElement('button');
      main.type = 'button';
      main.className = 'studio-tab__main';
      main.setAttribute('role', 'tab');
      main.setAttribute('aria-selected', String(isActive));
      const info = rec.numPages ? `${rec.numPages} pages · ` : '';
      main.title = `${rec.fileName}\n${info}${formatBytes(rec.fileSize)}`;

      const icon = document.createElement('span');
      icon.className = 'studio-tab__icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = 'PDF';

      const label = document.createElement('span');
      label.className = 'studio-tab__label';
      label.setAttribute('dir', 'auto');
      label.textContent = rec.fileName;

      main.appendChild(icon);
      main.appendChild(label);
      if (docHasInk(rec)) {
        const dot = document.createElement('span');
        dot.className = 'studio-tab__ink';
        dot.title = 'Has annotations';
        main.appendChild(dot);
      }
      main.addEventListener('click', () => activateDoc(id));
      main.addEventListener('auxclick', (e) => {
        if (e.button === 1) {
          e.preventDefault();
          closeDoc(id);
        }
      });

      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'studio-tab__close';
      close.title = `Close ${rec.fileName}`;
      close.setAttribute('aria-label', `Close ${rec.fileName}`);
      close.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
      close.addEventListener('click', (e) => {
        e.stopPropagation();
        closeDoc(id);
      });

      tab.appendChild(main);
      tab.appendChild(close);
      dom.docTabs.appendChild(tab);

      if (isActive) {
        requestAnimationFrame(() => tab.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      }
    });
  }

  function refreshActiveTabInkDot() {
    const rec = activeDoc();
    if (!rec) return;
    const tabMain = dom.docTabs.querySelector(`.studio-tab[data-doc-id="${rec.id}"] .studio-tab__main`);
    if (!tabMain) return;
    const existing = tabMain.querySelector('.studio-tab__ink');
    const hasInk = docHasInk(rec);
    if (hasInk && !existing) {
      const dot = document.createElement('span');
      dot.className = 'studio-tab__ink';
      dot.title = 'Has annotations';
      tabMain.appendChild(dot);
    } else if (!hasInk && existing) {
      existing.remove();
    }
  }

  // ----------------- History (Undo / Redo, per document) -----------------
  function pushHistory(pageNum, beforeStrokes, afterStrokes) {
    const rec = activeDoc();
    if (!rec) return;
    rec.undoStack.push({ pageNum, before: cloneStrokes(beforeStrokes), after: cloneStrokes(afterStrokes) });
    if (rec.undoStack.length > MAX_HISTORY) rec.undoStack.shift();
    rec.redoStack.length = 0;
    afterAnnotationChange();
  }

  function afterAnnotationChange() {
    updateHistoryButtons();
    refreshActiveTabInkDot();
    markDirty();
  }

  function updateHistoryButtons() {
    const rec = activeDoc();
    const ready = Boolean(rec && view.pdfDoc);
    dom.undoBtn.disabled = !ready || rec.undoStack.length === 0;
    dom.redoBtn.disabled = !ready || rec.redoStack.length === 0;
  }

  function performUndo() {
    const rec = activeDoc();
    if (!rec || rec.undoStack.length === 0) return;
    const entry = rec.undoStack.pop();
    rec.redoStack.push(entry);
    rec.annotations[entry.pageNum] = cloneStrokes(entry.before);
    redrawInkCanvas(entry.pageNum);
    afterAnnotationChange();
  }

  function performRedo() {
    const rec = activeDoc();
    if (!rec || rec.redoStack.length === 0) return;
    const entry = rec.redoStack.pop();
    rec.undoStack.push(entry);
    rec.annotations[entry.pageNum] = cloneStrokes(entry.after);
    redrawInkCanvas(entry.pageNum);
    afterAnnotationChange();
  }

  function clearCurrentPage() {
    const rec = activeDoc();
    if (!rec) return;
    const pageNum = rec.currentPage;
    const existing = getPageStrokes(pageNum);
    if (existing.length === 0) {
      toast(`Page ${pageNum} has no annotations to clear.`, 'info');
      return;
    }
    const before = cloneStrokes(existing);
    rec.annotations[pageNum] = [];
    pushHistory(pageNum, before, []);
    redrawInkCanvas(pageNum);
    toast(`Cleared annotations on page ${pageNum}. Press Ctrl+Z to undo.`, 'info');
  }

  // ----------------- Page Rendering -----------------
  async function buildPagePlaceholders(rec, gen) {
    dom.pagesContainer.innerHTML = '';
    const fragment = document.createDocumentFragment();

    for (let pageNum = 1; pageNum <= rec.numPages; pageNum += 1) {
      const page = await view.pdfDoc.getPage(pageNum);
      if (gen !== view.renderGeneration) return;
      const baseVp = page.getViewport({ scale: 1 });

      const wrapper = document.createElement('div');
      wrapper.className = 'studio-page-wrapper';
      wrapper.dataset.page = String(pageNum);
      wrapper.style.width = `${Math.round(baseVp.width * rec.zoom)}px`;
      wrapper.style.height = `${Math.round(baseVp.height * rec.zoom)}px`;

      const pdfCanvas = document.createElement('canvas');
      pdfCanvas.className = 'studio-pdf-canvas';

      const hdPdfCanvas = document.createElement('canvas');
      hdPdfCanvas.className = 'studio-hd-tile';
      hdPdfCanvas.hidden = true;

      const textLayer = document.createElement('div');
      textLayer.className = 'studio-text-layer textLayer';

      const inkCanvas = document.createElement('canvas');
      inkCanvas.className = 'studio-ink-canvas';
      inkCanvas.dataset.page = String(pageNum);
      attachInkEvents(inkCanvas, pageNum);

      const hdInkCanvas = document.createElement('canvas');
      hdInkCanvas.className = 'studio-hd-ink-tile';
      hdInkCanvas.hidden = true;

      const textAnnotationsLayer = document.createElement('div');
      textAnnotationsLayer.className = 'studio-text-annotations';
      textAnnotationsLayer.dataset.page = String(pageNum);

      const badge = document.createElement('span');
      badge.className = 'studio-page-badge';
      badge.textContent = `${pageNum} / ${rec.numPages}`;

      wrapper.append(pdfCanvas, hdPdfCanvas, textLayer, inkCanvas, hdInkCanvas, textAnnotationsLayer, badge);
      fragment.appendChild(wrapper);

      view.pageInfos.set(pageNum, {
        wrapper,
        pdfCanvas,
        hdPdfCanvas,
        textLayer,
        inkCanvas,
        hdInkCanvas,
        textAnnotationsLayer,
        baseWidth: baseVp.width,
        baseHeight: baseVp.height,
        renderedScale: 0,
        rendering: false,
        hdTileRect: null,
        hdRenderTask: null,
      });
    }

    dom.pagesContainer.appendChild(fragment);
  }

  let viewportScrollRaf = 0;
  let viewportScrollBound = false;

  function detectVisibleCurrentPage() {
    const rec = activeDoc();
    if (!rec || !view.pdfDoc || view.pageInfos.size === 0) return;
    if (Date.now() < view.programmaticScrollUntil) return;

    const scrollTop = dom.viewport.scrollTop;
    const vpHeight = dom.viewport.clientHeight || 600;
    const focusY = scrollTop + vpHeight * 0.42;

    let bestPage = rec.currentPage;
    let bestDist = Infinity;

    view.pageInfos.forEach((info, pageNum) => {
      const top = info.wrapper.offsetTop;
      const height = info.wrapper.offsetHeight;
      const bottom = top + height;
      if (focusY >= top && focusY <= bottom) {
        bestPage = pageNum;
        bestDist = -1;
      } else if (bestDist >= 0) {
        const center = top + height / 2;
        const dist = Math.abs(center - focusY);
        if (dist < bestDist) {
          bestDist = dist;
          bestPage = pageNum;
        }
      }
    });

    if (bestPage !== rec.currentPage) {
      setCurrentPage(bestPage, false);
    }
  }

  function setupIntersectionObserver(gen) {
    if (view.observer) view.observer.disconnect();

    // IntersectionObserver with 250px buffer is strictly for pre-rendering nearby pages
    view.observer = new IntersectionObserver(
      (entries) => {
        if (gen !== view.renderGeneration) return;
        const rec = activeDoc();
        if (!rec) return;

        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const pageNum = Number(entry.target.dataset.page);
          renderPageIfNeeded(pageNum, gen);
          if (pageNum + 1 <= rec.numPages) renderPageIfNeeded(pageNum + 1, gen);
        });
      },
      { root: dom.viewport, rootMargin: '250px 0px', threshold: 0.01 }
    );

    view.pageInfos.forEach((info) => view.observer.observe(info.wrapper));

    // Accurate current-page tracking + Flexcil HD tile refresh on scroll
    if (!viewportScrollBound && dom.viewport) {
      viewportScrollBound = true;
      dom.viewport.addEventListener(
        'scroll',
        () => {
          if (viewportScrollRaf) return;
          viewportScrollRaf = requestAnimationFrame(() => {
            viewportScrollRaf = 0;
            detectVisibleCurrentPage();
            scheduleHdTileRefresh();
          });
        },
        { passive: true }
      );
    }
  }

  async function renderPageIfNeeded(pageNum, gen = view.renderGeneration) {
    const info = view.pageInfos.get(pageNum);
    const zoom = getZoom();
    if (!info || !view.pdfDoc || gen !== view.renderGeneration) return;
    if (info.rendering || Math.abs(info.renderedScale - zoom) < 0.001) return;

    info.rendering = true;
    try {
      const page = await view.pdfDoc.getPage(pageNum);
      if (gen !== view.renderGeneration) return;

      const dpr = getDpr();
      const cssWidth = Math.round(info.baseWidth * zoom);
      const cssHeight = Math.round(info.baseHeight * zoom);
      const safeDpr = getSafeCanvasDpr(cssWidth, cssHeight);
      const viewport = page.getViewport({ scale: zoom });

      info.wrapper.style.width = `${cssWidth}px`;
      info.wrapper.style.height = `${cssHeight}px`;

      // Render into an offscreen canvas first, then swap — avoids blank flashes while zooming
      const offscreen = document.createElement('canvas');
      offscreen.width = Math.max(1, Math.round(cssWidth * safeDpr));
      offscreen.height = Math.max(1, Math.round(cssHeight * safeDpr));
      const offCtx = offscreen.getContext('2d', { alpha: false });
      offCtx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
      offCtx.fillStyle = '#ffffff';
      offCtx.fillRect(0, 0, cssWidth, cssHeight);
      await page.render({ canvasContext: offCtx, viewport }).promise;
      if (gen !== view.renderGeneration) return;

      info.pdfCanvas.width = offscreen.width;
      info.pdfCanvas.height = offscreen.height;
      info.pdfCanvas.getContext('2d', { alpha: false }).drawImage(offscreen, 0, 0);

      // Selectable text layer
      info.textLayer.innerHTML = '';
      info.textLayer.style.setProperty('--scale-factor', String(zoom));
      try {
        const textContent = await page.getTextContent();
        if (gen !== view.renderGeneration) return;
        if (typeof window.pdfjsLib.renderTextLayer === 'function') {
          await window.pdfjsLib.renderTextLayer({
            textContentSource: textContent,
            container: info.textLayer,
            viewport,
            textDivs: [],
          }).promise;
        }
      } catch (textErr) {
        console.debug('Text layer skipped:', textErr);
      }

      resizeInkCanvas(pageNum);
      redrawInkCanvas(pageNum);
      if (pdfFindState.open && pdfFindState.query) {
        highlightPageSearchMatches(pageNum);
      }
      info.renderedScale = zoom;
      if (needsHdTile(info, zoom)) {
        renderHdTileForPage(pageNum, gen);
      } else {
        clearHdTile(info);
      }
    } catch (err) {
      if (gen === view.renderGeneration) console.error(`Error rendering page ${pageNum}:`, err);
      info.renderedScale = zoom; // avoid retry loops on broken pages
    } finally {
      info.rendering = false;
    }

    // If zoom changed while this page was rendering, re-render at the latest zoom
    if (gen === view.renderGeneration && Math.abs(getZoom() - info.renderedScale) > 0.001) {
      const rect = info.wrapper.getBoundingClientRect();
      const vpRect = dom.viewport.getBoundingClientRect();
      if (rect.bottom > vpRect.top - 300 && rect.top < vpRect.bottom + 300) {
        renderPageIfNeeded(pageNum, gen);
      }
    }
  }

  function resizeInkCanvas(pageNum) {
    const info = view.pageInfos.get(pageNum);
    if (!info) return;
    const zoom = getZoom();
    const cssWidth = Math.round(info.baseWidth * zoom);
    const cssHeight = Math.round(info.baseHeight * zoom);
    const safeDpr = getSafeCanvasDpr(cssWidth, cssHeight);
    info.inkCanvas.width = Math.max(1, Math.round(cssWidth * safeDpr));
    info.inkCanvas.height = Math.max(1, Math.round(cssHeight * safeDpr));
  }

  // ----------------- Flexcil-Style Ultra-HD Viewport Tile Engine -----------------
  function needsHdTile(info, zoom = getZoom()) {
    const cssWidth = Math.round(info.baseWidth * zoom);
    const cssHeight = Math.round(info.baseHeight * zoom);
    return getSafeCanvasDpr(cssWidth, cssHeight) < getDpr() - 0.05;
  }

  function clearHdTile(info) {
    if (!info) return;
    if (info.hdRenderTask && typeof info.hdRenderTask.cancel === 'function') {
      try { info.hdRenderTask.cancel(); } catch (_err) { /* ignore */ }
    }
    info.hdRenderTask = null;
    info.hdTileRect = null;
    if (info.hdPdfCanvas) {
      info.hdPdfCanvas.hidden = true;
      info.hdPdfCanvas.width = 0;
      info.hdPdfCanvas.height = 0;
    }
    if (info.hdInkCanvas) {
      info.hdInkCanvas.hidden = true;
      info.hdInkCanvas.width = 0;
      info.hdInkCanvas.height = 0;
    }
  }

  function redrawHdInkTile(pageNum, activeStroke = null) {
    const info = view.pageInfos.get(pageNum);
    if (!info || !info.hdInkCanvas || !info.hdTileRect || info.hdInkCanvas.hidden) return;
    const { x: tileX, y: tileY, w: tileW, h: tileH, dpr } = info.hdTileRect;
    const zoom = getZoom();
    const cssWidth = Math.round(info.baseWidth * zoom);
    const cssHeight = Math.round(info.baseHeight * zoom);
    const targetW = Math.max(1, Math.round(tileW * dpr));
    const targetH = Math.max(1, Math.round(tileH * dpr));
    if (info.hdInkCanvas.width !== targetW || info.hdInkCanvas.height !== targetH) {
      info.hdInkCanvas.width = targetW;
      info.hdInkCanvas.height = targetH;
    }
    const ctx = info.hdInkCanvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, -tileX * dpr, -tileY * dpr);
    ctx.clearRect(tileX, tileY, tileW, tileH);
    const strokes = getPageStrokes(pageNum);
    drawStrokeList(ctx, activeStroke ? [...strokes, activeStroke] : strokes, cssWidth, cssHeight, zoom, false);
  }

  async function renderHdTileForPage(pageNum, gen = view.renderGeneration) {
    const info = view.pageInfos.get(pageNum);
    const zoom = getZoom();
    if (!info || !view.pdfDoc || gen !== view.renderGeneration) return;
    if (!needsHdTile(info, zoom)) {
      clearHdTile(info);
      return;
    }

    const vpRect = dom.viewport.getBoundingClientRect();
    const pageRect = info.wrapper.getBoundingClientRect();
    const cssWidth = Math.round(info.baseWidth * zoom);
    const cssHeight = Math.round(info.baseHeight * zoom);

    // Compute visible slice of this page inside the viewport (+100px margin)
    const margin = 100;
    const visLeft = Math.max(0, Math.floor(vpRect.left - pageRect.left - margin));
    const visTop = Math.max(0, Math.floor(vpRect.top - pageRect.top - margin));
    const visRight = Math.min(cssWidth, Math.ceil(vpRect.right - pageRect.left + margin));
    const visBottom = Math.min(cssHeight, Math.ceil(vpRect.bottom - pageRect.top + margin));
    const tileW = visRight - visLeft;
    const tileH = visBottom - visTop;

    if (tileW <= 4 || tileH <= 4) {
      clearHdTile(info);
      return;
    }

    const dpr = getDpr();
    const prev = info.hdTileRect;
    if (
      prev &&
      Math.abs(prev.zoom - zoom) < 0.002 &&
      Math.abs(prev.x - visLeft) < 30 &&
      Math.abs(prev.y - visTop) < 30 &&
      Math.abs(prev.w - tileW) < 30 &&
      Math.abs(prev.h - tileH) < 30
    ) {
      return; // Existing HD tile already covers this visible slice crisply
    }

    if (info.hdRenderTask && typeof info.hdRenderTask.cancel === 'function') {
      try { info.hdRenderTask.cancel(); } catch (_err) { /* ignore */ }
    }

    try {
      const page = await view.pdfDoc.getPage(pageNum);
      if (gen !== view.renderGeneration || Math.abs(getZoom() - zoom) > 0.002) return;

      const viewport = page.getViewport({ scale: zoom });
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(tileW * dpr));
      off.height = Math.max(1, Math.round(tileH * dpr));
      const offCtx = off.getContext('2d', { alpha: false });
      offCtx.fillStyle = '#ffffff';
      offCtx.fillRect(0, 0, off.width, off.height);

      const renderTask = page.render({
        canvasContext: offCtx,
        viewport,
        transform: [dpr, 0, 0, dpr, -visLeft * dpr, -visTop * dpr],
      });
      info.hdRenderTask = renderTask;
      await renderTask.promise;
      if (gen !== view.renderGeneration || Math.abs(getZoom() - zoom) > 0.002) return;

      info.hdPdfCanvas.width = off.width;
      info.hdPdfCanvas.height = off.height;
      info.hdPdfCanvas.style.left = `${visLeft}px`;
      info.hdPdfCanvas.style.top = `${visTop}px`;
      info.hdPdfCanvas.style.width = `${tileW}px`;
      info.hdPdfCanvas.style.height = `${tileH}px`;
      info.hdPdfCanvas.getContext('2d', { alpha: false }).drawImage(off, 0, 0);
      info.hdPdfCanvas.hidden = false;

      info.hdInkCanvas.style.left = `${visLeft}px`;
      info.hdInkCanvas.style.top = `${visTop}px`;
      info.hdInkCanvas.style.width = `${tileW}px`;
      info.hdInkCanvas.style.height = `${tileH}px`;
      info.hdInkCanvas.hidden = false;

      info.hdTileRect = { x: visLeft, y: visTop, w: tileW, h: tileH, dpr, zoom };
      redrawHdInkTile(pageNum);
    } catch (err) {
      if (err && err.name !== 'RenderingCancelledException') {
        console.debug('HD tile render skipped:', err);
      }
    } finally {
      info.hdRenderTask = null;
    }
  }

  let hdTileTimer = null;
  function scheduleHdTileRefresh() {
    const rec = activeDoc();
    if (!rec || !view.pdfDoc) return;
    const zoom = getZoom();
    const curInfo = view.pageInfos.get(rec.currentPage);
    if (!curInfo || !needsHdTile(curInfo, zoom)) return;

    clearTimeout(hdTileTimer);
    const gen = view.renderGeneration;
    hdTileTimer = setTimeout(() => {
      if (gen !== view.renderGeneration) return;
      const active = activeDoc();
      if (!active) return;
      const cp = active.currentPage;
      renderHdTileForPage(cp, gen);
      if (cp + 1 <= active.numPages) renderHdTileForPage(cp + 1, gen);
      if (cp > 1) renderHdTileForPage(cp - 1, gen);
    }, 85);
  }

  async function buildThumbnails(rec, gen) {
    dom.thumbnailList.innerHTML = '';

    for (let pageNum = 1; pageNum <= rec.numPages; pageNum += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `studio-thumb-item${pageNum === rec.currentPage ? ' is-active' : ''}`;
      btn.dataset.page = String(pageNum);
      btn.setAttribute('role', 'listitem');
      btn.setAttribute('aria-label', `Go to page ${pageNum}`);

      const canvas = document.createElement('canvas');
      canvas.className = 'studio-thumb-canvas';
      canvas.width = 140;
      canvas.height = 180;

      const label = document.createElement('span');
      label.className = 'studio-thumb-label';
      label.textContent = String(pageNum);

      const starBtn = document.createElement('span');
      starBtn.className = 'studio-thumb-star';
      starBtn.setAttribute('role', 'button');
      starBtn.setAttribute('tabindex', '-1');
      starBtn.title = `Star & name page ${pageNum}`;
      starBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';
      starBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        scrollToPage(pageNum, 'smooth');
        openBookmarkForPage(pageNum);
      });

      const bName = document.createElement('span');
      bName.className = 'studio-thumb-bname';
      bName.dir = 'auto';
      bName.hidden = true;

      btn.append(starBtn, canvas, label, bName);
      btn.addEventListener('click', () => {
        scrollToPage(pageNum, 'auto', { fromThumb: true });
        if (window.innerWidth <= 960) setSidebarOpen(false);
      });
      dom.thumbnailList.appendChild(btn);
    }

    syncThumbnailBookmarkBadges();

    // Lazy-render only visible thumbnails so large PDFs (100+ pages) never block page selection
    if (view.thumbObserver) {
      view.thumbObserver.disconnect();
      view.thumbObserver = null;
    }
    const renderedThumbs = new Set();
    const renderThumb = async (pageNum, canvasEl) => {
      if (renderedThumbs.has(pageNum) || gen !== view.renderGeneration || !view.pdfDoc) return;
      renderedThumbs.add(pageNum);
      try {
        const page = await view.pdfDoc.getPage(pageNum);
        if (gen !== view.renderGeneration) return;
        const baseVp = page.getViewport({ scale: 1 });
        const vp = page.getViewport({ scale: 140 / baseVp.width });
        canvasEl.width = Math.round(vp.width);
        canvasEl.height = Math.round(vp.height);
        const ctx = canvasEl.getContext('2d', { alpha: false });
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvasEl.width, canvasEl.height);
        await page.render({ canvasContext: ctx, viewport: vp }).promise;
      } catch (err) {
        if (gen === view.renderGeneration) console.debug('Thumbnail render error:', err);
      }
    };

    view.thumbObserver = new IntersectionObserver(
      (entries) => {
        if (gen !== view.renderGeneration) return;
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const p = Number(entry.target.dataset.page);
          const canvasEl = entry.target.querySelector('canvas');
          if (canvasEl) renderThumb(p, canvasEl);
          if (view.thumbObserver) view.thumbObserver.unobserve(entry.target);
        });
      },
      { root: dom.thumbnailList, rootMargin: '250px 0px', threshold: 0.01 }
    );

    dom.thumbnailList.querySelectorAll('.studio-thumb-item').forEach((item) => {
      view.thumbObserver.observe(item);
    });
  }

  // ----------------- Navigation & Zoom -----------------
  function setCurrentPage(pageNum, shouldScroll = false, { scrollThumb = true } = {}) {
    const rec = activeDoc();
    if (!rec || !view.pdfDoc) return;
    const prevPage = rec.currentPage;
    const target = clamp(Math.round(pageNum), 1, rec.numPages);
    const changed = target !== prevPage;
    rec.currentPage = target;
    dom.pageNumInput.value = String(target);
    if (dom.focusPageBadge) dom.focusPageBadge.textContent = `${target} / ${rec.numPages}`;
    updateNavButtons();

    dom.thumbnailList.querySelectorAll('.studio-thumb-item').forEach((item) => {
      const isActive = Number(item.dataset.page) === target;
      item.classList.toggle('is-active', isActive);
      if (isActive && changed && scrollThumb) item.scrollIntoView({ block: 'nearest' });
    });

    syncBookmarkFormAndToolbar();
    scheduleEvictDistantPages(target);

    if (shouldScroll) {
      const jumpBehavior = Math.abs(target - prevPage) <= 1 ? 'smooth' : 'auto';
      scrollToPage(target, jumpBehavior);
    }
    if (changed) markDirty(rec);
  }

  let evictTimer = null;
  function scheduleEvictDistantPages(centerPage) {
    const rec = activeDoc();
    if (!rec || rec.numPages <= 14) return;
    clearTimeout(evictTimer);
    evictTimer = setTimeout(() => {
      const keepRadius = window.innerWidth <= 768 ? 4 : 6;
      view.pageInfos.forEach((info, pageNum) => {
        if (Math.abs(pageNum - centerPage) <= keepRadius) return;
        if (info.rendering || info.renderedScale === 0) return;
        // Free GPU/RAM canvas buffers for off-screen pages while preserving wrapper dimensions
        clearHdTile(info);
        info.pdfCanvas.width = 0;
        info.pdfCanvas.height = 0;
        info.inkCanvas.width = 0;
        info.inkCanvas.height = 0;
        info.textLayer.innerHTML = '';
        info.renderedScale = 0;
      });
    }, 650);
  }

  function scrollToPage(pageNum, behavior = 'auto', { fromThumb = false } = {}) {
    const info = view.pageInfos.get(pageNum);
    const rec = activeDoc();
    if (!info || !rec) return;

    const useSmooth = behavior === 'smooth' && Math.abs(pageNum - rec.currentPage) <= 1;
    view.programmaticScrollUntil = Date.now() + (useSmooth ? 350 : 180);

    const topPad = dom.studioApp && dom.studioApp.dataset.dockMode === 'top' ? 60 : 18;
    const targetTop = Math.max(0, info.wrapper.offsetTop - topPad);
    dom.viewport.scrollTo({ top: targetTop, behavior: useSmooth ? 'smooth' : 'auto' });

    if (rec.currentPage !== pageNum) {
      setCurrentPage(pageNum, false, { scrollThumb: !fromThumb });
    }
    // Prioritize rendering the selected page immediately
    const gen = view.renderGeneration;
    renderPageIfNeeded(pageNum, gen);
    if (pageNum + 1 <= rec.numPages) renderPageIfNeeded(pageNum + 1, gen);
  }

  function updateNavButtons() {
    const rec = activeDoc();
    const ready = Boolean(rec && view.pdfDoc);
    dom.prevPageBtn.disabled = !ready || rec.currentPage <= 1;
    dom.nextPageBtn.disabled = !ready || rec.currentPage >= rec.numPages;
  }

  let zoomRenderTimer = null;

  function setZoom(newZoom, { clientX = null, clientY = null } = {}) {
    const rec = activeDoc();
    if (!rec || !view.pdfDoc) return;
    const prevZoom = rec.zoom || 1;
    const clamped = clamp(Number(newZoom.toFixed(3)), MIN_ZOOM, MAX_ZOOM);
    if (Math.abs(clamped - prevZoom) < 0.002) return;

    const cp = rec.currentPage;
    const focusInfo = view.pageInfos.get(cp);
    const vpRect = dom.viewport.getBoundingClientRect();
    const useCursorAnchor = Number.isFinite(clientX) && Number.isFinite(clientY);
    const anchorOffsetX = useCursorAnchor ? clientX - vpRect.left : vpRect.width / 2;
    const anchorOffsetY = useCursorAnchor ? clientY - vpRect.top : vpRect.height / 2;
    const contentAnchorX = dom.viewport.scrollLeft + anchorOffsetX;
    const contentAnchorY = dom.viewport.scrollTop + anchorOffsetY;

    let offsetRatio = 0;
    if (!useCursorAnchor && focusInfo) {
      const top = focusInfo.wrapper.offsetTop;
      offsetRatio = (dom.viewport.scrollTop - top) / Math.max(1, focusInfo.wrapper.offsetHeight);
    }

    rec.zoom = clamped;
    dom.zoomPercent.textContent = `${Math.round(rec.zoom * 100)}%`;

    // Fast O(N) CSS size update; hide stale HD tiles immediately and only redraw nearby ink
    view.pageInfos.forEach((info, pageNum) => {
      clearHdTile(info);
      info.wrapper.style.width = `${Math.round(info.baseWidth * rec.zoom)}px`;
      info.wrapper.style.height = `${Math.round(info.baseHeight * rec.zoom)}px`;
      info.renderedScale = 0;
      if (Math.abs(pageNum - cp) <= 1) {
        resizeInkCanvas(pageNum);
        redrawInkCanvas(pageNum);
      }
    });

    view.programmaticScrollUntil = Date.now() + 200;
    if (useCursorAnchor) {
      const ratio = clamped / prevZoom;
      dom.viewport.scrollLeft = Math.max(0, contentAnchorX * ratio - anchorOffsetX);
      dom.viewport.scrollTop = Math.max(0, contentAnchorY * ratio - anchorOffsetY);
    } else if (focusInfo) {
      dom.viewport.scrollTop = focusInfo.wrapper.offsetTop + offsetRatio * focusInfo.wrapper.offsetHeight;
    }

    // Debounce crisp high-DPI re-rendering so continuous wheel/pinch/+/- zooming feels 60fps
    const gen = view.renderGeneration;
    clearTimeout(zoomRenderTimer);
    zoomRenderTimer = setTimeout(() => {
      if (gen !== view.renderGeneration) return;
      const active = activeDoc();
      if (!active) return;
      const cur = active.currentPage;
      renderPageIfNeeded(cur, gen);
      if (cur + 1 <= active.numPages) renderPageIfNeeded(cur + 1, gen);
      if (cur > 1) renderPageIfNeeded(cur - 1, gen);
    }, 100);

    markDirty(rec);
  }

  function fitToWidth() {
    const info = view.pageInfos.get(activeDoc() ? activeDoc().currentPage : 1);
    if (!info) return;
    setZoom(Math.max(280, dom.viewport.clientWidth - 64) / info.baseWidth);
  }

  function fitToPage() {
    const info = view.pageInfos.get(activeDoc() ? activeDoc().currentPage : 1);
    if (!info) return;
    const availW = Math.max(280, dom.viewport.clientWidth - 64);
    const availH = Math.max(280, dom.viewport.clientHeight - 60);
    setZoom(Math.min(availW / info.baseWidth, availH / info.baseHeight));
  }

  function setSidebarOpen(open) {
    if (window.innerWidth > 960) settings.sidebarOpen = Boolean(open);
    dom.sidebar.classList.toggle('is-collapsed', !open);
    dom.toggleSidebarBtn.setAttribute('aria-expanded', String(Boolean(open)));
  }

  // ----------------- Sidebar Tabs & Named Page Bookmarks -----------------
  function setSidebarTab(tabName) {
    const valid = tabName === 'tools' || tabName === 'bookmarks' ? tabName : 'pages';
    document.querySelectorAll('.studio-sidebar__tab[data-sidebar-tab]').forEach((btn) => {
      const active = btn.dataset.sidebarTab === valid;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    if (dom.sidebarToolsPane) dom.sidebarToolsPane.hidden = valid !== 'tools';
    if (dom.sidebarPagesPane) dom.sidebarPagesPane.hidden = valid !== 'pages';
    if (dom.sidebarBookmarksPane) dom.sidebarBookmarksPane.hidden = valid !== 'bookmarks';
    if (valid === 'bookmarks') {
      syncBookmarkFormAndToolbar();
    }
  }

  function getDocBookmarks(rec = activeDoc()) {
    if (!rec) return {};
    if (!rec.bookmarks || typeof rec.bookmarks !== 'object') rec.bookmarks = {};
    return rec.bookmarks;
  }

  function openBookmarkForPage(pageNum) {
    const rec = activeDoc();
    if (!rec) return;
    setCurrentPage(pageNum, false);
    setSidebarOpen(true);
    setSidebarTab('bookmarks');
    syncBookmarkFormAndToolbar();
    if (dom.bookmarkNameInput) {
      dom.bookmarkNameInput.focus();
      dom.bookmarkNameInput.select();
    }
  }

  function savePageBookmark(pageNum, rawTitle) {
    const rec = activeDoc();
    if (!rec) return;
    const bookmarks = getDocBookmarks(rec);
    const title = String(rawTitle || '').trim() || `Page ${pageNum}`;
    const existing = bookmarks[pageNum];
    bookmarks[pageNum] = {
      title,
      createdAt: existing ? existing.createdAt : Date.now(),
    };
    markDirty(rec);
    renderBookmarks();
    toast(`Starred Page ${pageNum}: "${title}"`, 'success');
  }

  function removePageBookmark(pageNum) {
    const rec = activeDoc();
    if (!rec) return;
    const bookmarks = getDocBookmarks(rec);
    if (!bookmarks[pageNum]) return;
    delete bookmarks[pageNum];
    markDirty(rec);
    renderBookmarks();
    toast(`Removed star from Page ${pageNum}.`, 'info');
  }

  function syncBookmarkFormAndToolbar() {
    const rec = activeDoc();
    const pageNum = rec ? rec.currentPage : 1;
    const bookmarks = getDocBookmarks(rec);
    const currentBm = rec ? bookmarks[pageNum] : null;

    if (dom.bookmarkCurrentPageBtn) {
      dom.bookmarkCurrentPageBtn.classList.toggle('is-starred', Boolean(currentBm));
      dom.bookmarkCurrentPageBtn.setAttribute('aria-pressed', String(Boolean(currentBm)));
      dom.bookmarkCurrentPageBtn.title = currentBm
        ? `Starred: ${currentBm.title} (click to edit)`
        : `Star & name Page ${pageNum}`;
    }
    if (dom.bookmarkCurrentPageLabel) {
      dom.bookmarkCurrentPageLabel.textContent = `Page ${pageNum}`;
    }
    if (dom.bookmarkNameInput && document.activeElement !== dom.bookmarkNameInput) {
      dom.bookmarkNameInput.value = currentBm ? currentBm.title : '';
    }
    if (dom.bookmarkList) {
      dom.bookmarkList.querySelectorAll('.bookmark-card').forEach((card) => {
        card.classList.toggle('is-active', Number(card.dataset.page) === pageNum);
      });
    }
  }

  function syncThumbnailBookmarkBadges() {
    const rec = activeDoc();
    const bookmarks = getDocBookmarks(rec);
    if (!dom.thumbnailList) return;
    dom.thumbnailList.querySelectorAll('.studio-thumb-item').forEach((item) => {
      const p = Number(item.dataset.page);
      const bm = bookmarks[p];
      const starEl = item.querySelector('.studio-thumb-star');
      const nameEl = item.querySelector('.studio-thumb-bname');
      if (starEl) {
        starEl.classList.toggle('is-starred', Boolean(bm));
        starEl.title = bm ? `Starred: ${bm.title}` : `Star & name page ${p}`;
      }
      if (nameEl) {
        if (bm && bm.title) {
          nameEl.textContent = bm.title;
          nameEl.hidden = false;
        } else {
          nameEl.textContent = '';
          nameEl.hidden = true;
        }
      }
    });
  }

  function renderBookmarks() {
    const rec = activeDoc();
    const bookmarks = getDocBookmarks(rec);
    const entries = Object.keys(bookmarks)
      .map((k) => ({ pageNum: Number(k), ...bookmarks[k] }))
      .filter((e) => Number.isFinite(e.pageNum) && e.pageNum >= 1)
      .sort((a, b) => a.pageNum - b.pageNum);

    if (dom.sidebarBookmarkCount) {
      dom.sidebarBookmarkCount.textContent = String(entries.length);
      dom.sidebarBookmarkCount.hidden = entries.length === 0;
    }

    if (dom.bookmarkList) {
      dom.bookmarkList.innerHTML = '';
      entries.forEach((entry) => {
        const card = document.createElement('div');
        card.className = `bookmark-card${rec && rec.currentPage === entry.pageNum ? ' is-active' : ''}`;
        card.dataset.page = String(entry.pageNum);
        card.setAttribute('role', 'listitem');

        const star = document.createElement('span');
        star.className = 'bookmark-card__star';
        star.innerHTML =
          '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>';

        const body = document.createElement('div');
        body.className = 'bookmark-card__body';

        const titleEl = document.createElement('span');
        titleEl.className = 'bookmark-card__title';
        titleEl.dir = 'auto';
        titleEl.textContent = entry.title || `Page ${entry.pageNum}`;

        const pageEl = document.createElement('span');
        pageEl.className = 'bookmark-card__page';
        pageEl.textContent = `Page ${entry.pageNum}`;

        body.append(titleEl, pageEl);

        const actions = document.createElement('div');
        actions.className = 'bookmark-card__actions';

        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'bookmark-card__btn';
        editBtn.title = 'Rename starred page';
        editBtn.setAttribute('aria-label', `Rename page ${entry.pageNum}`);
        editBtn.innerHTML =
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>';
        editBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          scrollToPage(entry.pageNum, 'smooth');
          openBookmarkForPage(entry.pageNum);
        });

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'bookmark-card__btn bookmark-card__btn--del';
        delBtn.title = 'Remove star';
        delBtn.setAttribute('aria-label', `Remove star from page ${entry.pageNum}`);
        delBtn.innerHTML =
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';
        delBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          removePageBookmark(entry.pageNum);
        });

        actions.append(editBtn, delBtn);
        card.append(star, body, actions);

        card.addEventListener('click', () => {
          scrollToPage(entry.pageNum, 'smooth');
          if (window.innerWidth <= 960) setSidebarOpen(false);
        });

        dom.bookmarkList.appendChild(card);
      });
    }

    if (dom.bookmarkEmpty) {
      dom.bookmarkEmpty.hidden = entries.length > 0;
    }

    syncBookmarkFormAndToolbar();
    syncThumbnailBookmarkBadges();
  }

  // ----------------- Ink Rendering Engine -----------------
  function pressureMultiplier(pressure) {
    if (!Number.isFinite(pressure) || pressure <= 0) return 0.75;
    return 0.45 + clamp(pressure, 0.05, 1.0) * 1.1;
  }

  /**
   * Draw one vector stroke. Points are normalized [0..1] to the page; widths are in PDF points.
   */
  function drawStrokeOnContext(ctx, stroke, widthPx, heightPx, scaleFactor) {
    const pts = stroke.points;
    if (!pts || pts.length === 0) return;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = stroke.color;
    ctx.fillStyle = stroke.color;
    if (stroke.tool === 'highlighter') {
      ctx.globalAlpha = stroke.opacity || HIGHLIGHTER_OPACITY;
      ctx.globalCompositeOperation = 'multiply';
    } else {
      ctx.globalAlpha = stroke.opacity || 1;
      ctx.globalCompositeOperation = 'source-over';
    }

    const baseLineWidth = Math.max(0.75, stroke.width * scaleFactor);
    const isFountain = stroke.tool === 'pen' && stroke.penStyle === 'fountain';

    if (pts.length === 1) {
      const p0 = pts[0];
      const radius = (baseLineWidth * (isFountain ? pressureMultiplier(p0.p) : 1)) / 2;
      ctx.beginPath();
      ctx.arc(p0.x * widthPx, p0.y * heightPx, Math.max(0.6, radius), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    if (isFountain) {
      for (let i = 1; i < pts.length; i += 1) {
        const prev = pts[i - 1];
        const curr = pts[i];
        const prev2 = i > 1 ? pts[i - 2] : prev;
        ctx.lineWidth = Math.max(0.75, baseLineWidth * pressureMultiplier(((prev.p || 0.5) + (curr.p || 0.5)) / 2));
        ctx.beginPath();
        ctx.moveTo(((prev2.x + prev.x) / 2) * widthPx, ((prev2.y + prev.y) / 2) * heightPx);
        ctx.quadraticCurveTo(
          prev.x * widthPx,
          prev.y * heightPx,
          ((prev.x + curr.x) / 2) * widthPx,
          ((prev.y + curr.y) / 2) * heightPx
        );
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    ctx.lineWidth = baseLineWidth;
    ctx.beginPath();
    ctx.moveTo(pts[0].x * widthPx, pts[0].y * heightPx);
    for (let i = 1; i < pts.length - 1; i += 1) {
      ctx.quadraticCurveTo(
        pts[i].x * widthPx,
        pts[i].y * heightPx,
        ((pts[i].x + pts[i + 1].x) / 2) * widthPx,
        ((pts[i].y + pts[i + 1].y) / 2) * heightPx
      );
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last.x * widthPx, last.y * heightPx);
    ctx.stroke();
    ctx.restore();
  }

  const RTL_CHAR_RE = /[\u0590-\u05FF\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

  /**
   * Draw one keyboard text annotation onto a Canvas 2D context (for PDF/PNG export).
   */
  function drawTextAnnotationOnContext(ctx, item, widthPx, heightPx, scaleFactor) {
    const rawText = String(item.text || '');
    if (!rawText.trim()) return;

    const fontSize = Math.max(8, (item.fontSize || 16) * scaleFactor);
    const lineHeight = fontSize * 1.35;
    const x = (item.x || 0) * widthPx + 6 * scaleFactor;
    const y = (item.y || 0) * heightPx + 2 * scaleFactor;
    const lines = rawText.split(/\r?\n/);

    ctx.save();
    ctx.font = `${item.bold ? '700' : '500'} ${fontSize}px 'Inter', 'Segoe UI', Tahoma, Arial, sans-serif`;
    ctx.fillStyle = item.color || '#111827';
    ctx.textBaseline = 'top';
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    // Measure max line width so RTL lines align cleanly within the same text box
    let maxLineW = 0;
    lines.forEach((line) => {
      const m = ctx.measureText(line);
      if (m.width > maxLineW) maxLineW = m.width;
    });

    lines.forEach((line, idx) => {
      const isRtl = RTL_CHAR_RE.test(line);
      ctx.direction = isRtl ? 'rtl' : 'ltr';
      ctx.textAlign = isRtl ? 'right' : 'left';
      const drawX = isRtl ? x + maxLineW : x;
      ctx.fillText(line, drawX, y + idx * lineHeight);
    });

    ctx.restore();
  }

  /**
   * Draw one vector shape (arrow, line, rect, ellipse, triangle, star) using normalized [0..1] endpoints.
   */
  function drawShapeOnContext(ctx, shape, widthPx, heightPx, scaleFactor) {
    const x1 = (shape.x1 || 0) * widthPx;
    const y1 = (shape.y1 || 0) * heightPx;
    const x2 = (shape.x2 || 0) * widthPx;
    const y2 = (shape.y2 || 0) * heightPx;
    const lw = Math.max(1.2, (shape.width || 3) * scaleFactor);

    ctx.save();
    ctx.strokeStyle = shape.color || '#dc2626';
    ctx.fillStyle = shape.color || '#dc2626';
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';

    if (shape.shapeType === 'rect') {
      const rx = Math.min(x1, x2);
      const ry = Math.min(y1, y2);
      const rw = Math.abs(x2 - x1);
      const rh = Math.abs(y2 - y1);
      ctx.strokeRect(rx, ry, rw, rh);
    } else if (shape.shapeType === 'ellipse') {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const rx = Math.max(1, Math.abs(x2 - x1) / 2);
      const ry = Math.max(1, Math.abs(y2 - y1) / 2);
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
      ctx.stroke();
    } else if (shape.shapeType === 'line') {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    } else if (shape.shapeType === 'triangle') {
      const minX = Math.min(x1, x2);
      const maxX = Math.max(x1, x2);
      const minY = Math.min(y1, y2);
      const maxY = Math.max(y1, y2);
      const midX = (minX + maxX) / 2;
      ctx.beginPath();
      ctx.moveTo(midX, minY);
      ctx.lineTo(maxX, maxY);
      ctx.lineTo(minX, maxY);
      ctx.closePath();
      ctx.stroke();
    } else if (shape.shapeType === 'star') {
      const cx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2;
      const outerRx = Math.max(2, Math.abs(x2 - x1) / 2);
      const outerRy = Math.max(2, Math.abs(y2 - y1) / 2);
      const innerRx = outerRx * 0.42;
      const innerRy = outerRy * 0.42;
      ctx.beginPath();
      for (let i = 0; i < 10; i += 1) {
        const angle = -Math.PI / 2 + (i * Math.PI) / 5;
        const rx = i % 2 === 0 ? outerRx : innerRx;
        const ry = i % 2 === 0 ? outerRy : innerRy;
        const px = cx + Math.cos(angle) * rx;
        const py = cy + Math.sin(angle) * ry;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    } else {
      // Arrow
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();

      const angle = Math.atan2(y2 - y1, x2 - x1);
      const headLen = Math.max(10 * scaleFactor, lw * 4.2);
      ctx.beginPath();
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(x2, y2);
      ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Highlighters first (beneath), then pen ink & shapes on top, and optionally text (for export). */
  function drawStrokeList(ctx, strokes, widthPx, heightPx, scaleFactor, includeText = false) {
    strokes.forEach((s) => {
      if (s.tool === 'highlighter') drawStrokeOnContext(ctx, s, widthPx, heightPx, scaleFactor);
    });
    strokes.forEach((s) => {
      if (s.tool === 'shape') {
        drawShapeOnContext(ctx, s, widthPx, heightPx, scaleFactor);
      } else if (s.tool !== 'highlighter' && s.tool !== 'text') {
        drawStrokeOnContext(ctx, s, widthPx, heightPx, scaleFactor);
      }
    });
    if (includeText) {
      strokes.forEach((s) => {
        if (s.tool === 'text') drawTextAnnotationOnContext(ctx, s, widthPx, heightPx, scaleFactor);
      });
    }
  }

  function redrawInkCanvas(pageNum, activeStroke = null) {
    const info = view.pageInfos.get(pageNum);
    if (!info) return;
    const zoom = getZoom();
    const cssWidth = Math.round(info.baseWidth * zoom);
    const cssHeight = Math.round(info.baseHeight * zoom);
    const safeDpr = getSafeCanvasDpr(cssWidth, cssHeight);
    const ctx = info.inkCanvas.getContext('2d');
    ctx.setTransform(safeDpr, 0, 0, safeDpr, 0, 0);
    ctx.clearRect(0, 0, cssWidth, cssHeight);
    const strokes = getPageStrokes(pageNum);
    drawStrokeList(ctx, activeStroke ? [...strokes, activeStroke] : strokes, cssWidth, cssHeight, zoom, false);
    if (info.hdTileRect && !info.hdInkCanvas.hidden) {
      redrawHdInkTile(pageNum, activeStroke);
    }
    if (!activeStroke) {
      renderPageTextAnnotations(pageNum);
    }
  }

  // ----------------- Keyboard Text Annotations Layer -----------------
  function createTextAnnotationAt(pageNum, nx, ny) {
    const rec = activeDoc();
    if (!rec) return;
    const strokes = getPageStrokes(pageNum);
    const before = cloneStrokes(strokes);
    const item = {
      id: generateId('txt'),
      tool: 'text',
      x: clamp(nx, 0.01, 0.9),
      y: clamp(ny, 0.01, 0.94),
      text: '',
      color: settings.textColor,
      fontSize: settings.textSize,
      bold: settings.textBold,
      _isNew: true,
      _beforeCreate: before,
    };
    strokes.push(item);
    textEditState.activePageNum = pageNum;
    textEditState.activeId = item.id;
    textEditState.lastPageNum = pageNum;
    textEditState.lastId = item.id;
    renderPageTextAnnotations(pageNum, item.id);
  }

  function applyLiveTextStyle() {
    const pageNum = textEditState.activePageNum || textEditState.lastPageNum;
    const id = textEditState.activeId || textEditState.lastId;
    if (!pageNum || !id) return;
    const rec = activeDoc();
    if (!rec) return;
    const strokes = getPageStrokes(pageNum);
    const item = strokes.find((s) => s.tool === 'text' && s.id === id);
    if (!item) return;

    const changed =
      item.color !== settings.textColor ||
      item.fontSize !== settings.textSize ||
      Boolean(item.bold) !== Boolean(settings.textBold);
    if (!changed) return;

    const before = cloneStrokes(strokes);
    item.color = settings.textColor;
    item.fontSize = settings.textSize;
    item.bold = settings.textBold;

    const info = view.pageInfos.get(pageNum);
    const box = info?.textAnnotationsLayer?.querySelector(`.studio-text-box[data-id="${id}"]`);
    const editor = box?.querySelector('.studio-text-box__editor');
    if (editor) {
      editor.style.color = item.color;
      editor.style.fontSize = `${Math.round(item.fontSize * getZoom() * 10) / 10}px`;
      editor.style.fontWeight = item.bold ? '700' : '500';
    }

    if (!item._isNew) {
      pushHistory(pageNum, before, strokes);
    }
  }

  function renderPageTextAnnotations(pageNum, focusId = null) {
    const info = view.pageInfos.get(pageNum);
    if (!info || !info.textAnnotationsLayer) return;
    const layer = info.textAnnotationsLayer;
    const zoom = getZoom();
    const strokes = getPageStrokes(pageNum);
    const textItems = strokes.filter((s) => s.tool === 'text');

    layer.innerHTML = '';

    textItems.forEach((item) => {
      const box = document.createElement('div');
      box.className = 'studio-text-box';
      box.dataset.id = item.id;
      box.style.left = `${(item.x || 0) * 100}%`;
      box.style.top = `${(item.y || 0) * 100}%`;

      // Floating mini controls (Drag handle + Delete)
      const controls = document.createElement('div');
      controls.className = 'studio-text-box__controls';

      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'studio-text-box__handle';
      handle.title = 'Drag to move text';
      handle.setAttribute('aria-label', 'Drag to move text');
      handle.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 9 2 12 5 15"></polyline><polyline points="9 5 12 2 15 5"></polyline><polyline points="15 19 12 22 9 19"></polyline><polyline points="19 9 22 12 19 15"></polyline><line x1="2" y1="12" x2="22" y2="12"></line><line x1="12" y1="2" x2="12" y2="22"></line></svg>';

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'studio-text-box__del';
      delBtn.title = 'Delete text';
      delBtn.setAttribute('aria-label', 'Delete text');
      delBtn.innerHTML =
        '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>';

      controls.append(handle, delBtn);

      const editor = document.createElement('div');
      editor.className = 'studio-text-box__editor';
      editor.contentEditable = 'true';
      editor.dir = 'auto';
      editor.spellcheck = false;
      editor.dataset.placeholder = 'Type here…';
      editor.textContent = item.text || '';
      editor.style.color = item.color || '#111827';
      editor.style.fontSize = `${Math.round((item.fontSize || 16) * zoom * 10) / 10}px`;
      editor.style.fontWeight = item.bold ? '700' : '500';

      let editBeforeSnapshot = null;
      let originalText = item.text || '';

      editor.addEventListener('pointerdown', (e) => {
        e.stopPropagation();
      });

      editor.addEventListener('focus', () => {
        box.classList.add('is-editing');
        setCurrentPage(pageNum, false);
        textEditState.activePageNum = pageNum;
        textEditState.activeId = item.id;
        textEditState.lastPageNum = pageNum;
        textEditState.lastId = item.id;
        originalText = item.text || '';
        editBeforeSnapshot = item._isNew && item._beforeCreate
          ? item._beforeCreate
          : cloneStrokes(getPageStrokes(pageNum));
      });

      editor.addEventListener('input', () => {
        item.text = editor.innerText.replace(/\r\n/g, '\n');
      });

      editor.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          editor.blur();
        }
      });

      editor.addEventListener('blur', () => {
        box.classList.remove('is-editing');
        if (textEditState.activeId === item.id) {
          textEditState.activePageNum = null;
          textEditState.activeId = null;
        }
        const rec = activeDoc();
        if (!rec) return;
        const list = getPageStrokes(pageNum);
        const idx = list.findIndex((s) => s.id === item.id);
        if (idx === -1) return;

        const cleanText = (editor.innerText || '').replace(/\r\n/g, '\n').replace(/\n$/, '');
        const wasNew = Boolean(item._isNew);
        const beforeSnap = editBeforeSnapshot || item._beforeCreate || cloneStrokes(list);
        delete item._isNew;
        delete item._beforeCreate;

        if (!cleanText.trim()) {
          list.splice(idx, 1);
          box.remove();
          if (!wasNew) {
            pushHistory(pageNum, beforeSnap, list);
          }
          return;
        }

        item.text = cleanText;
        if (wasNew || cleanText !== originalText) {
          pushHistory(pageNum, beforeSnap, list);
        }
      });

      // Prevent blur before delete click fires
      delBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
      });

      delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const rec = activeDoc();
        if (!rec) return;
        const list = getPageStrokes(pageNum);
        const idx = list.findIndex((s) => s.id === item.id);
        if (idx === -1) return;
        const wasNew = Boolean(item._isNew);
        const before = cloneStrokes(list);
        list.splice(idx, 1);
        if (!wasNew) {
          pushHistory(pageNum, before, list);
        }
        if (textEditState.lastId === item.id) {
          textEditState.lastPageNum = null;
          textEditState.lastId = null;
        }
        renderPageTextAnnotations(pageNum);
      });

      // Smooth drag-to-move via handle
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = info.wrapper.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const startX = e.clientX;
        const startY = e.clientY;
        const origX = item.x || 0;
        const origY = item.y || 0;
        const before = cloneStrokes(getPageStrokes(pageNum));
        let moved = false;

        box.classList.add('is-dragging');
        handle.setPointerCapture(e.pointerId);

        const onMove = (ev) => {
          const dx = (ev.clientX - startX) / rect.width;
          const dy = (ev.clientY - startY) / rect.height;
          if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) moved = true;
          item.x = clamp(origX + dx, 0.005, 0.94);
          item.y = clamp(origY + dy, 0.005, 0.95);
          box.style.left = `${item.x * 100}%`;
          box.style.top = `${item.y * 100}%`;
        };

        const onUp = (ev) => {
          box.classList.remove('is-dragging');
          if (handle.hasPointerCapture(ev.pointerId)) handle.releasePointerCapture(ev.pointerId);
          handle.removeEventListener('pointermove', onMove);
          handle.removeEventListener('pointerup', onUp);
          handle.removeEventListener('pointercancel', onUp);
          if (moved) {
            pushHistory(pageNum, before, getPageStrokes(pageNum));
          }
        };

        handle.addEventListener('pointermove', onMove);
        handle.addEventListener('pointerup', onUp);
        handle.addEventListener('pointercancel', onUp);
      });

      // Smooth 4-corner proportional resize (like an image box)
      const sizeBadge = document.createElement('span');
      sizeBadge.className = 'studio-text-box__size-badge';
      sizeBadge.hidden = true;

      const corners = ['nw', 'ne', 'sw', 'se'];
      const resizeHandles = corners.map((corner) => {
        const rh = document.createElement('button');
        rh.type = 'button';
        rh.className = `studio-text-box__resize studio-text-box__resize--${corner}`;
        rh.dataset.corner = corner;
        rh.title = 'Drag corner to resize text';
        rh.setAttribute('aria-label', `Resize text (${corner})`);

        rh.addEventListener('pointerdown', (e) => {
          e.preventDefault();
          e.stopPropagation();
          const pageRect = info.wrapper.getBoundingClientRect();
          const boxRect = box.getBoundingClientRect();
          if (!pageRect.width || !pageRect.height) return;

          const startX = e.clientX;
          const startY = e.clientY;
          const startFontSize = item.fontSize || 16;
          const startBoxW = Math.max(40, boxRect.width);
          const startBoxH = Math.max(24, boxRect.height);
          const startNormX = item.x || 0;
          const startNormY = item.y || 0;
          const currentZoom = getZoom();
          const before = cloneStrokes(getPageStrokes(pageNum));
          let resized = false;

          box.classList.add('is-resizing');
          sizeBadge.textContent = `${Math.round(startFontSize)}px`;
          sizeBadge.hidden = false;
          rh.setPointerCapture(e.pointerId);

          const onMove = (ev) => {
            const dx = ev.clientX - startX;
            const dy = ev.clientY - startY;

            // Positive signed delta means dragging outward (larger), negative means inward (smaller)
            const dirX = corner === 'ne' || corner === 'se' ? 1 : -1;
            const dirY = corner === 'sw' || corner === 'se' ? 1 : -1;
            const scaleFromX = (startBoxW + dx * dirX) / startBoxW;
            const scaleFromY = (startBoxH + dy * dirY) / startBoxH;
            // Combine horizontal & vertical drag smoothly so diagonal dragging feels natural like an image box
            const rawScale = (scaleFromX + scaleFromY) / 2;
            const nextFontSize = clamp(Math.round(startFontSize * rawScale), 8, 96);

            if (nextFontSize !== item.fontSize) {
              resized = true;
              item.fontSize = nextFontSize;
              editor.style.fontSize = `${Math.round(nextFontSize * currentZoom * 10) / 10}px`;
              sizeBadge.textContent = `${nextFontSize}px`;

              // Keep opposite corner anchored when resizing from top or left edges
              const ratio = nextFontSize / startFontSize;
              if (corner === 'nw' || corner === 'sw') {
                const deltaW = (startBoxW * (ratio - 1)) / pageRect.width;
                item.x = clamp(startNormX - deltaW, 0.005, 0.92);
                box.style.left = `${item.x * 100}%`;
              }
              if (corner === 'nw' || corner === 'ne') {
                const deltaH = (startBoxH * (ratio - 1)) / pageRect.height;
                item.y = clamp(startNormY - deltaH, 0.005, 0.94);
                box.style.top = `${item.y * 100}%`;
              }
            }
          };

          const onUp = (ev) => {
            box.classList.remove('is-resizing');
            sizeBadge.hidden = true;
            if (rh.hasPointerCapture(ev.pointerId)) rh.releasePointerCapture(ev.pointerId);
            rh.removeEventListener('pointermove', onMove);
            rh.removeEventListener('pointerup', onUp);
            rh.removeEventListener('pointercancel', onUp);
            if (resized) {
              settings.textSize = clamp(item.fontSize, 8, 96);
              textEditState.lastPageNum = pageNum;
              textEditState.lastId = item.id;
              syncDockControls();
              if (!item._isNew) {
                pushHistory(pageNum, before, getPageStrokes(pageNum));
              }
            }
          };

          rh.addEventListener('pointermove', onMove);
          rh.addEventListener('pointerup', onUp);
          rh.addEventListener('pointercancel', onUp);
        });

        return rh;
      });

      box.append(controls, editor, sizeBadge, ...resizeHandles);
      layer.appendChild(box);

      if (focusId && item.id === focusId) {
        requestAnimationFrame(() => {
          editor.focus();
        });
      }
    });
  }

  // ----------------- Eraser Geometry -----------------
  function distToSegmentSq(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    if (dx === 0 && dy === 0) {
      return (px - x1) ** 2 + (py - y1) ** 2;
    }
    const t = clamp(((px - x1) * dx + (py - y1) * dy) / (dx * dx + dy * dy), 0, 1);
    return (px - (x1 + t * dx)) ** 2 + (py - (y1 + t * dy)) ** 2;
  }

  function applyEraserAtPoint(pageNum, nx, ny) {
    const rec = activeDoc();
    const info = view.pageInfos.get(pageNum);
    if (!rec || !info) return false;
    const strokes = getPageStrokes(pageNum);
    if (strokes.length === 0) return false;

    const zoom = getZoom();
    const cssWidth = info.baseWidth * zoom;
    const cssHeight = info.baseHeight * zoom;
    const px = nx * cssWidth;
    const py = ny * cssHeight;
    const eraserRadius = Math.max(8, (settings.eraserWidth * zoom) / 2);
    let changed = false;

    function hitTextAnnotation(item) {
      const tx = (item.x || 0) * cssWidth;
      const ty = (item.y || 0) * cssHeight;
      const lines = String(item.text || '').split(/\r?\n/);
      const fs = (item.fontSize || 16) * zoom;
      const maxChars = Math.max(2, ...lines.map((l) => l.length));
      const estW = Math.max(40, maxChars * fs * 0.62 + 16);
      const estH = Math.max(24, lines.length * fs * 1.35 + 10);
      return (
        px >= tx - eraserRadius &&
        px <= tx + estW + eraserRadius &&
        py >= ty - eraserRadius &&
        py <= ty + estH + eraserRadius
      );
    }

    function hitShapeAnnotation(shape) {
      const sx1 = (shape.x1 || 0) * cssWidth;
      const sy1 = (shape.y1 || 0) * cssHeight;
      const sx2 = (shape.x2 || 0) * cssWidth;
      const sy2 = (shape.y2 || 0) * cssHeight;
      const pad = eraserRadius + ((shape.width || 3) * zoom) / 2 + 4;
      if (shape.shapeType === 'arrow' || shape.shapeType === 'line') {
        return distToSegmentSq(px, py, sx1, sy1, sx2, sy2) <= pad * pad;
      }
      const minX = Math.min(sx1, sx2);
      const maxX = Math.max(sx1, sx2);
      const minY = Math.min(sy1, sy2);
      const maxY = Math.max(sy1, sy2);
      const nearOuter = px >= minX - pad && px <= maxX + pad && py >= minY - pad && py <= maxY + pad;
      const insideInner = px > minX + pad && px < maxX - pad && py > minY + pad && py < maxY - pad;
      return nearOuter && !insideInner;
    }

    if (settings.eraserMode === 'object') {
      const remaining = strokes.filter((stroke) => {
        if (stroke.tool === 'text') {
          const hit = hitTextAnnotation(stroke);
          if (hit) changed = true;
          return !hit;
        }
        if (stroke.tool === 'shape') {
          const hit = hitShapeAnnotation(stroke);
          if (hit) changed = true;
          return !hit;
        }
        const hitDistSq = (eraserRadius + (stroke.width * zoom) / 2) ** 2;
        const pts = stroke.points;
        if (!pts || pts.length === 0) return true;
        if (pts.length === 1) {
          const hit = (px - pts[0].x * cssWidth) ** 2 + (py - pts[0].y * cssHeight) ** 2 <= hitDistSq;
          if (hit) changed = true;
          return !hit;
        }
        for (let i = 1; i < pts.length; i += 1) {
          const dSq = distToSegmentSq(
            px, py,
            pts[i - 1].x * cssWidth, pts[i - 1].y * cssHeight,
            pts[i].x * cssWidth, pts[i].y * cssHeight
          );
          if (dSq <= hitDistSq) {
            changed = true;
            return false;
          }
        }
        return true;
      });
      if (changed) rec.annotations[pageNum] = remaining;
    } else {
      const nextStrokes = [];
      strokes.forEach((stroke) => {
        if (stroke.tool === 'text') {
          if (hitTextAnnotation(stroke)) {
            changed = true;
          } else {
            nextStrokes.push(stroke);
          }
          return;
        }
        if (stroke.tool === 'shape') {
          if (hitShapeAnnotation(stroke)) {
            changed = true;
          } else {
            nextStrokes.push(stroke);
          }
          return;
        }
        const hitDistSq = (eraserRadius + (stroke.width * zoom) / 3) ** 2;
        let segment = [];
        let touched = false;
        (stroke.points || []).forEach((pt) => {
          const inside = (px - pt.x * cssWidth) ** 2 + (py - pt.y * cssHeight) ** 2 <= hitDistSq;
          if (inside) {
            touched = true;
            if (segment.length >= 2) nextStrokes.push({ ...stroke, id: generateId(), points: segment });
            segment = [];
          } else {
            segment.push(pt);
          }
        });
        if (!touched) {
          nextStrokes.push(stroke);
        } else {
          changed = true;
          if (segment.length >= 2) nextStrokes.push({ ...stroke, id: generateId(), points: segment });
        }
      });
      if (changed) rec.annotations[pageNum] = nextStrokes;
    }

    if (changed) redrawInkCanvas(pageNum);
    return changed;
  }

  // ----------------- Pointer Events & Palm Rejection -----------------
  function getNormalizedPoint(e, canvas) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: clamp((e.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((e.clientY - rect.top) / rect.height, 0, 1),
      p: e.pointerType === 'pen' && e.pressure > 0 ? e.pressure : 0.5,
    };
  }

  function resetPointerState() {
    pointerState.active = false;
    pointerState.pointerId = null;
    pointerState.mode = null;
    pointerState.pageNum = null;
    pointerState.stroke = null;
    pointerState.beforeSnapshot = null;
    pointerState.erasedInDrag = false;
    if (dom.viewport) dom.viewport.classList.remove('is-panning');
  }

  function getActiveColor() {
    if (settings.tool === 'highlighter') return settings.highlighterColor;
    if (settings.tool === 'text') return settings.textColor;
    if (settings.tool === 'shape') return settings.shapeColor;
    return settings.penColor;
  }

  function getActiveWidth() {
    if (settings.tool === 'highlighter') return settings.highlighterWidth;
    if (settings.tool === 'eraser') return settings.eraserWidth;
    if (settings.tool === 'text') return settings.textSize;
    if (settings.tool === 'shape') return settings.shapeWidth;
    return settings.penWidth;
  }

  function attachInkEvents(canvas, pageNum) {
    canvas.addEventListener('pointerdown', (e) => {
      if (settings.tool === 'select' || pointerState.active || pinchState.active) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;

      // Keyboard Text Tool: click anywhere on the page to place an editable text box
      if (settings.tool === 'text') {
        e.preventDefault();
        setCurrentPage(pageNum, false);
        const pt = getNormalizedPoint(e, canvas);
        createTextAnnotationAt(pageNum, pt.x, pt.y);
        return;
      }

      // Palm rejection: with Stylus Only ON, finger touch pans the document instead of drawing
      if (settings.stylusOnly && e.pointerType === 'touch') {
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        pointerState.active = true;
        pointerState.pointerId = e.pointerId;
        pointerState.mode = 'pan';
        pointerState.panStartX = e.clientX;
        pointerState.panStartY = e.clientY;
        pointerState.panScrollLeft = dom.viewport.scrollLeft;
        pointerState.panScrollTop = dom.viewport.scrollTop;
        dom.viewport.classList.add('is-panning');
        return;
      }

      e.preventDefault();
      canvas.setPointerCapture(e.pointerId);
      setCurrentPage(pageNum, false);

      const pt = getNormalizedPoint(e, canvas);
      pointerState.active = true;
      pointerState.pointerId = e.pointerId;
      pointerState.pageNum = pageNum;
      pointerState.beforeSnapshot = cloneStrokes(getPageStrokes(pageNum));

      if (settings.tool === 'eraser') {
        pointerState.mode = 'erase';
        pointerState.erasedInDrag = applyEraserAtPoint(pageNum, pt.x, pt.y);
      } else if (settings.tool === 'shape') {
        pointerState.mode = 'shape';
        pointerState.stroke = {
          id: generateId('shp'),
          tool: 'shape',
          shapeType: settings.shapeType,
          color: getActiveColor(),
          width: getActiveWidth(),
          x1: pt.x,
          y1: pt.y,
          x2: pt.x,
          y2: pt.y,
        };
        redrawInkCanvas(pageNum, pointerState.stroke);
      } else {
        pointerState.mode = 'draw';
        pointerState.stroke = {
          id: generateId(),
          tool: settings.tool,
          penStyle: settings.tool === 'pen' ? settings.penStyle : 'ballpoint',
          color: getActiveColor(),
          width: getActiveWidth(),
          opacity: settings.tool === 'highlighter' ? HIGHLIGHTER_OPACITY : 1,
          points: [pt],
        };
        redrawInkCanvas(pageNum, pointerState.stroke);
      }
    });

    canvas.addEventListener('pointermove', (e) => {
      if (!pointerState.active || pointerState.pointerId !== e.pointerId) return;
      e.preventDefault();

      if (pointerState.mode === 'pan') {
        dom.viewport.scrollLeft = pointerState.panScrollLeft - (e.clientX - pointerState.panStartX);
        dom.viewport.scrollTop = pointerState.panScrollTop - (e.clientY - pointerState.panStartY);
        return;
      }

      const coalesced = typeof e.getCoalescedEvents === 'function' ? e.getCoalescedEvents() : [];
      const list = coalesced.length > 0 ? coalesced : [e];

      if (pointerState.mode === 'erase') {
        list.forEach((ev) => {
          const pt = getNormalizedPoint(ev, canvas);
          if (applyEraserAtPoint(pageNum, pt.x, pt.y)) pointerState.erasedInDrag = true;
        });
      } else if (pointerState.mode === 'shape' && pointerState.stroke) {
        const pt = getNormalizedPoint(e, canvas);
        pointerState.stroke.x2 = pt.x;
        pointerState.stroke.y2 = pt.y;
        redrawInkCanvas(pageNum, pointerState.stroke);
      } else if (pointerState.mode === 'draw' && pointerState.stroke) {
        const pts = pointerState.stroke.points;
        list.forEach((ev) => {
          const pt = getNormalizedPoint(ev, canvas);
          const prev = pts[pts.length - 1];
          if ((pt.x - prev.x) ** 2 + (pt.y - prev.y) ** 2 >= 0.0000012) pts.push(pt);
        });
        redrawInkCanvas(pageNum, pointerState.stroke);
      }
    });

    const finishPointer = (e) => {
      if (!pointerState.active || pointerState.pointerId !== e.pointerId) return;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);

      if ((pointerState.mode === 'draw' || pointerState.mode === 'shape') && pointerState.stroke) {
        if (pointerState.mode === 'shape') {
          const dx = Math.abs(pointerState.stroke.x2 - pointerState.stroke.x1);
          const dy = Math.abs(pointerState.stroke.y2 - pointerState.stroke.y1);
          if (dx < 0.004 && dy < 0.004) {
            redrawInkCanvas(pageNum);
            resetPointerState();
            return;
          }
        }
        const strokes = getPageStrokes(pageNum);
        strokes.push(pointerState.stroke);
        pushHistory(pageNum, pointerState.beforeSnapshot, strokes);
        redrawInkCanvas(pageNum);
      } else if (pointerState.mode === 'erase' && pointerState.erasedInDrag) {
        pushHistory(pageNum, pointerState.beforeSnapshot, getPageStrokes(pageNum));
      }
      resetPointerState();
    };

    canvas.addEventListener('pointerup', finishPointer);
    canvas.addEventListener('pointercancel', finishPointer);
  }

  // ----------------- Annotation Dock -----------------
  function setActiveTool(toolName) {
    settings.tool = toolName;
    dom.studioApp.dataset.activeTool = toolName;

    document.querySelectorAll('.studio-tool-btn[data-tool]').forEach((btn) => {
      const active = btn.dataset.tool === toolName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    dom.penSubOptions.hidden = toolName !== 'pen';
    dom.eraserSubOptions.hidden = toolName !== 'eraser';
    if (dom.textSubOptions) dom.textSubOptions.hidden = toolName !== 'text';
    if (dom.shapeSubOptions) dom.shapeSubOptions.hidden = toolName !== 'shape';
    if (dom.shapeQuickBar) dom.shapeQuickBar.hidden = toolName !== 'shape';
    dom.dockOptionsGroup.hidden = toolName !== 'pen' && toolName !== 'eraser' && toolName !== 'text' && toolName !== 'shape';
    dom.colorSection.classList.toggle('is-dimmed', toolName === 'eraser');

    // Subtle one-time contextual tips when first discovering Text or Shapes
    if (view.pdfDoc && !shownToolTips.has(toolName)) {
      if (toolName === 'text') {
        shownToolTips.add('text');
        toast('Tip: Click anywhere to type, then drag any corner to resize.', 'info');
      } else if (toolName === 'shape') {
        shownToolTips.add('shape');
        toast('Tip: Drag to draw an Arrow, Box, or Circle (switch shape in More).', 'info');
      }
    }

    // Update size presets & slider bounds for text vs ink tools
    const isText = toolName === 'text';
    dom.strokeWidthSlider.min = isText ? '8' : '1';
    dom.strokeWidthSlider.max = isText ? '96' : '36';
    const presets = isText
      ? [
          { size: 12, label: 'Small', title: 'Small (12px)' },
          { size: 16, label: 'Med', title: 'Medium (16px)' },
          { size: 22, label: 'Large', title: 'Large (22px)' },
          { size: 30, label: 'Title', title: 'Title (30px)' },
        ]
      : [
          { size: 2, label: 'Fine', title: 'Fine (2px)' },
          { size: 4, label: 'Med', title: 'Medium (4px)' },
          { size: 8, label: 'Thick', title: 'Thick (8px)' },
          { size: 18, label: 'Marker', title: 'Marker (18px)' },
        ];
    document.querySelectorAll('.studio-size-preset[data-size]').forEach((btn, idx) => {
      const p = presets[idx];
      if (!p) return;
      btn.dataset.size = String(p.size);
      btn.textContent = p.label;
      btn.title = p.title;
    });

    syncDockControls();
  }

  function syncDockControls() {
    const color = getActiveColor();
    const width = getActiveWidth();

    dom.strokeWidthSlider.value = String(width);
    dom.strokeWidthValue.textContent = `${width}px`;
    if (dom.dockSizeChip) dom.dockSizeChip.textContent = `${width}px`;
    dom.customColorInput.value = color;

    const dotSize = clamp(settings.tool === 'text' ? Math.round(width * 0.55) : width, 2, 24);
    dom.strokePreviewDot.style.width = `${dotSize}px`;
    dom.strokePreviewDot.style.height = `${dotSize}px`;
    dom.strokePreviewDot.style.backgroundColor = settings.tool === 'eraser' ? '#94a3b8' : color;
    dom.strokePreviewDot.style.opacity = settings.tool === 'highlighter' ? String(HIGHLIGHTER_OPACITY + 0.25) : '1';

    document.querySelectorAll('.studio-swatch[data-color]').forEach((swatch) => {
      swatch.classList.toggle('is-active', swatch.dataset.color.toLowerCase() === color.toLowerCase());
    });
    document.querySelectorAll('.studio-size-preset[data-size]').forEach((btn) => {
      btn.classList.toggle('is-active', Number(btn.dataset.size) === Number(width));
    });
    document.querySelectorAll('.studio-sub-btn[data-text-weight]').forEach((btn) => {
      btn.classList.toggle('is-active', (btn.dataset.textWeight === 'bold') === Boolean(settings.textBold));
    });
    document.querySelectorAll('[data-shape-type]').forEach((btn) => {
      const active = btn.dataset.shapeType === settings.shapeType;
      btn.classList.toggle('is-active', active);
      if (btn.hasAttribute('aria-pressed')) btn.setAttribute('aria-pressed', String(active));
    });
  }

  function setActiveColor(hex) {
    if (settings.tool === 'highlighter') {
      settings.highlighterColor = hex;
    } else if (settings.tool === 'text') {
      settings.textColor = hex;
      applyLiveTextStyle();
    } else if (settings.tool === 'shape') {
      settings.shapeColor = hex;
    } else {
      settings.penColor = hex;
      if (settings.tool === 'select' || settings.tool === 'eraser') {
        setActiveTool('pen');
        return;
      }
    }
    syncDockControls();
  }

  function setActiveWidth(px) {
    if (settings.tool === 'text') {
      settings.textSize = clamp(Number(px) || 16, 8, 96);
      applyLiveTextStyle();
    } else {
      const val = clamp(Number(px) || 4, 1, 36);
      if (settings.tool === 'highlighter') settings.highlighterWidth = val;
      else if (settings.tool === 'eraser') settings.eraserWidth = val;
      else if (settings.tool === 'shape') settings.shapeWidth = val;
      else settings.penWidth = val;
    }
    syncDockControls();
  }

  function toggleStylusOnly() {
    settings.stylusOnly = !settings.stylusOnly;
    dom.stylusOnlyBtn.classList.toggle('is-active', settings.stylusOnly);
    dom.stylusOnlyBtn.setAttribute('aria-pressed', String(settings.stylusOnly));
    dom.stylusBadge.textContent = settings.stylusOnly ? 'ON' : 'OFF';
    if (dom.dockStylusDot) dom.dockStylusDot.hidden = !settings.stylusOnly;
    if (dom.moreToolsBtn) dom.moreToolsBtn.classList.toggle('has-stylus', settings.stylusOnly);
    toast(
      settings.stylusOnly
        ? 'Stylus Only ON: your pen draws, finger touch scrolls.'
        : 'Stylus Only OFF: touch, mouse, and pen can all draw.',
      'info'
    );
  }

  function setMorePopoverOpen(open) {
    if (!dom.dockMorePopover || !dom.moreToolsBtn) return;
    dom.dockMorePopover.hidden = !open;
    dom.moreToolsBtn.setAttribute('aria-expanded', String(open));
    dom.moreToolsBtn.classList.toggle('is-open', open);
  }

  // ----------------- Draggable & Top/Bottom Dock Positioning -----------------
  const DOCK_POS_STORAGE_KEY = 'EditFileOS_dockPosition';

  function getDockTopOffset() {
    if (settings.focusMode) return 10;
    if (dom.studioToolbar) {
      const rect = dom.studioToolbar.getBoundingClientRect();
      if (rect.bottom > 0) return Math.round(rect.bottom + 4);
    }
    return 92;
  }

  // ----------------- Dark / Eye-Care Reading Mode -----------------
  const DARK_MODE_STORAGE_KEY = 'EditFileOS_darkMode';

  function setDarkMode(enabled, persist = true) {
    settings.darkMode = Boolean(enabled);
    if (dom.studioApp) dom.studioApp.classList.toggle('is-dark-mode', settings.darkMode);
    if (dom.themeToggleBtn) {
      dom.themeToggleBtn.setAttribute('aria-pressed', String(settings.darkMode));
      dom.themeToggleBtn.title = settings.darkMode
        ? 'Switch to Light Mode'
        : 'Dark / Eye-Care Reading Mode';
    }
    if (persist) {
      try {
        localStorage.setItem(DARK_MODE_STORAGE_KEY, settings.darkMode ? '1' : '0');
      } catch (_err) {
        // Ignore storage errors
      }
    }
  }

  function initDarkMode() {
    let saved = false;
    try {
      saved = localStorage.getItem(DARK_MODE_STORAGE_KEY) === '1';
    } catch (_err) {
      saved = false;
    }
    setDarkMode(saved, false);
  }

  // ----------------- Search Inside PDF (Ctrl+F) -----------------
  function normalizeSearchText(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/[\u064B-\u065F\u0670\u0640]/g, '') // Strip Arabic diacritics & tatweel
      .replace(/[أإآ]/g, 'ا')
      .replace(/ة/g, 'ه')
      .replace(/ى/g, 'ي')
      .replace(/\s+/g, ' ');
  }

  function clearAllSearchHighlights() {
    view.pageInfos.forEach((info) => {
      if (!info.textLayer) return;
      info.textLayer.querySelectorAll('.is-find-match, .is-find-active').forEach((el) => {
        el.classList.remove('is-find-match', 'is-find-active');
      });
    });
  }

  function highlightPageSearchMatches(pageNum) {
    const info = view.pageInfos.get(pageNum);
    if (!info || !info.textLayer) return;
    info.textLayer.querySelectorAll('.is-find-match, .is-find-active').forEach((el) => {
      el.classList.remove('is-find-match', 'is-find-active');
    });
    const normQuery = normalizeSearchText(pdfFindState.query).trim();
    if (!normQuery) return;

    const activeMatch = pdfFindState.matches[pdfFindState.activeIndex];
    const isActivePage = activeMatch && activeMatch.pageNum === pageNum;
    let firstHighlighted = null;

    info.textLayer.querySelectorAll('span').forEach((span) => {
      const normSpan = normalizeSearchText(span.textContent || '');
      if (!normSpan) return;
      if (normSpan.includes(normQuery) || (normQuery.length >= 3 && normQuery.split(' ').some((w) => w.length >= 2 && normSpan.includes(w)))) {
        span.classList.add('is-find-match');
        if (!firstHighlighted) firstHighlighted = span;
      }
    });

    if (isActivePage && firstHighlighted) {
      firstHighlighted.classList.add('is-find-active');
    }
  }

  function updateFindBarUi() {
    const total = pdfFindState.matches.length;
    const hasQuery = Boolean(pdfFindState.query.trim());
    if (dom.pdfFindCount) {
      if (!hasQuery) {
        dom.pdfFindCount.textContent = '';
        dom.pdfFindCount.classList.remove('is-empty');
      } else if (total === 0) {
        dom.pdfFindCount.textContent = '0 matches';
        dom.pdfFindCount.classList.add('is-empty');
      } else {
        dom.pdfFindCount.textContent = `${pdfFindState.activeIndex + 1} / ${total}`;
        dom.pdfFindCount.classList.remove('is-empty');
      }
    }
    if (dom.pdfFindPrevBtn) dom.pdfFindPrevBtn.disabled = total <= 1;
    if (dom.pdfFindNextBtn) dom.pdfFindNextBtn.disabled = total <= 1;
  }

  function openFindBar() {
    if (!activeDoc() || !view.pdfDoc || workspace.showingRecent) return;
    pdfFindState.open = true;
    if (dom.pdfFindBar) dom.pdfFindBar.hidden = false;
    if (dom.searchPdfBtn) dom.searchPdfBtn.setAttribute('aria-pressed', 'true');
    if (dom.pdfFindInput) {
      dom.pdfFindInput.focus();
      dom.pdfFindInput.select();
    }
  }

  function closeFindBar() {
    pdfFindState.open = false;
    pdfFindState.query = '';
    pdfFindState.matches = [];
    pdfFindState.activeIndex = -1;
    clearAllSearchHighlights();
    if (dom.pdfFindBar) dom.pdfFindBar.hidden = true;
    if (dom.searchPdfBtn) dom.searchPdfBtn.setAttribute('aria-pressed', 'false');
    if (dom.pdfFindInput) dom.pdfFindInput.value = '';
    updateFindBarUi();
  }

  async function runPdfSearch(rawQuery) {
    const rec = activeDoc();
    if (!rec || !view.pdfDoc) return;
    const query = String(rawQuery || '').trim();
    pdfFindState.query = query;
    const token = ++pdfFindState.searchToken;

    clearAllSearchHighlights();
    if (!query) {
      pdfFindState.matches = [];
      pdfFindState.activeIndex = -1;
      updateFindBarUi();
      return;
    }

    if (pdfFindState.docId !== rec.id) {
      pdfFindState.docId = rec.id;
      pdfFindState.pageTexts.clear();
    }

    const normQuery = normalizeSearchText(query);
    if (dom.pdfFindCount) {
      dom.pdfFindCount.textContent = 'Searching…';
      dom.pdfFindCount.classList.remove('is-empty');
    }

    const matches = [];
    for (let p = 1; p <= rec.numPages; p += 1) {
      if (token !== pdfFindState.searchToken) return;
      let pageText = pdfFindState.pageTexts.get(p);
      if (pageText === undefined) {
        try {
          const page = await view.pdfDoc.getPage(p);
          if (token !== pdfFindState.searchToken) return;
          const tc = await page.getTextContent();
          pageText = normalizeSearchText((tc.items || []).map((it) => it.str || '').join(' '));
          pdfFindState.pageTexts.set(p, pageText);
        } catch (_err) {
          pageText = '';
        }
      }
      if (pageText && pageText.includes(normQuery)) {
        matches.push({ pageNum: p });
      }
    }

    if (token !== pdfFindState.searchToken) return;
    pdfFindState.matches = matches;
    pdfFindState.activeIndex = matches.length > 0 ? 0 : -1;
    updateFindBarUi();

    if (matches.length > 0) {
      goToFindMatch(0);
    }
  }

  function goToFindMatch(index) {
    const total = pdfFindState.matches.length;
    if (total === 0) return;
    pdfFindState.activeIndex = ((index % total) + total) % total;
    const match = pdfFindState.matches[pdfFindState.activeIndex];
    updateFindBarUi();
    scrollToPage(match.pageNum, 'auto');
    setTimeout(() => {
      highlightPageSearchMatches(match.pageNum);
    }, 120);
  }

  function setFocusMode(enabled) {
    const next = Boolean(enabled) && Boolean(activeDoc()) && !workspace.showingRecent;
    if (next === settings.focusMode) return;
    settings.focusMode = next;

    if (dom.studioApp) dom.studioApp.classList.toggle('is-focus-mode', next);
    if (dom.focusModeBtn) dom.focusModeBtn.setAttribute('aria-pressed', String(next));
    if (dom.focusExitBar) dom.focusExitBar.hidden = !next;

    const rec = activeDoc();
    if (next && rec && dom.focusPageBadge) {
      dom.focusPageBadge.textContent = `${rec.currentPage} / ${rec.numPages}`;
    }

    if (next) {
      settings.sidebarBeforeFocus = !dom.sidebar.classList.contains('is-collapsed');
      setSidebarOpen(false);
    } else if (window.innerWidth > 960 && settings.sidebarBeforeFocus) {
      setSidebarOpen(true);
    }

    if (dom.toolPalette && dom.toolPalette.classList.contains('studio-dock--top')) {
      requestAnimationFrame(() => {
        dom.toolPalette.style.top = `${getDockTopOffset()}px`;
      });
    }
  }

  function applyDockPosition(pos, persist = false) {
    if (!dom.toolPalette) return;
    const dock = dom.toolPalette;
    const mode = pos && pos.mode ? pos.mode : 'top';

    dock.classList.remove('studio-dock--top', 'studio-dock--bottom', 'studio-dock--floating', 'is-popover-below');
    dock.style.top = '';
    dock.style.bottom = '';
    dock.style.left = '';

    if (mode === 'top') {
      dock.classList.add('studio-dock--top', 'is-popover-below');
      dock.style.top = `${getDockTopOffset()}px`;
      if (dom.studioApp) dom.studioApp.dataset.dockMode = 'top';
      if (dom.dockPositionBtn) {
        dom.dockPositionBtn.title = 'Move toolbar to bottom';
        dom.dockPositionBtn.setAttribute('aria-label', 'Move toolbar to bottom');
      }
    } else if (mode === 'floating' && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
      const w = dock.offsetWidth || 560;
      const h = dock.offsetHeight || 44;
      const minTop = Math.max(56, getDockTopOffset() - 4);
      const x = clamp(pos.x, 10, Math.max(10, window.innerWidth - w - 10));
      const y = clamp(pos.y, minTop, Math.max(minTop, window.innerHeight - h - 10));
      dock.classList.add('studio-dock--floating');
      if (y < window.innerHeight * 0.45) dock.classList.add('is-popover-below');
      dock.style.left = `${Math.round(x)}px`;
      dock.style.top = `${Math.round(y)}px`;
      if (dom.studioApp) dom.studioApp.dataset.dockMode = 'floating';
      if (dom.dockPositionBtn) {
        dom.dockPositionBtn.title = 'Attach toolbar to top of page';
        dom.dockPositionBtn.setAttribute('aria-label', 'Attach toolbar to top of page');
      }
    } else {
      dock.classList.add('studio-dock--bottom');
      if (dom.studioApp) dom.studioApp.dataset.dockMode = 'bottom';
      if (dom.dockPositionBtn) {
        dom.dockPositionBtn.title = 'Attach toolbar to top of page';
        dom.dockPositionBtn.setAttribute('aria-label', 'Attach toolbar to top of page');
      }
    }

    if (persist) {
      try {
        localStorage.setItem(DOCK_POS_STORAGE_KEY, JSON.stringify(pos));
      } catch (_err) {
        // Ignore storage errors in private browsing
      }
    }
  }

  function initDockPositioning() {
    if (!dom.toolPalette) return;

    // Restore saved position (defaults to top-docked right below the toolbar)
    let saved = { mode: 'top' };
    try {
      const raw = localStorage.getItem(DOCK_POS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (parsed.mode === 'top' || parsed.mode === 'bottom' || parsed.mode === 'floating')) {
          saved = parsed;
        }
      }
    } catch (_err) {
      saved = { mode: 'top' };
    }
    applyDockPosition(saved, false);

    // 1-click toggle between Top & Bottom
    if (dom.dockPositionBtn) {
      dom.dockPositionBtn.addEventListener('click', () => {
        const isTop = dom.toolPalette.classList.contains('studio-dock--top');
        applyDockPosition({ mode: isTop ? 'bottom' : 'top' }, true);
      });
    }

    // Free dragging via grip handle (with automatic snap near top/bottom edges)
    if (dom.dockDragHandle) {
      dom.dockDragHandle.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        e.preventDefault();
        const dock = dom.toolPalette;
        const rect = dock.getBoundingClientRect();
        const offsetX = e.clientX - rect.left;
        const offsetY = e.clientY - rect.top;

        dock.classList.remove('studio-dock--top', 'studio-dock--bottom');
        dock.classList.add('studio-dock--floating', 'is-dragging');
        dock.style.left = `${Math.round(rect.left)}px`;
        dock.style.top = `${Math.round(rect.top)}px`;
        dock.style.bottom = 'auto';
        dom.dockDragHandle.setPointerCapture(e.pointerId);

        let lastX = rect.left;
        let lastY = rect.top;

        const onMove = (ev) => {
          const w = dock.offsetWidth || rect.width;
          const h = dock.offsetHeight || rect.height;
          const minTop = Math.max(56, getDockTopOffset() - 4);
          lastX = clamp(ev.clientX - offsetX, 10, Math.max(10, window.innerWidth - w - 10));
          lastY = clamp(ev.clientY - offsetY, minTop, Math.max(minTop, window.innerHeight - h - 10));
          dock.style.left = `${Math.round(lastX)}px`;
          dock.style.top = `${Math.round(lastY)}px`;
          dock.classList.toggle('is-popover-below', lastY < window.innerHeight * 0.45);
        };

        const onUp = (ev) => {
          dock.classList.remove('is-dragging');
          if (dom.dockDragHandle.hasPointerCapture(ev.pointerId)) {
            dom.dockDragHandle.releasePointerCapture(ev.pointerId);
          }
          dom.dockDragHandle.removeEventListener('pointermove', onMove);
          dom.dockDragHandle.removeEventListener('pointerup', onUp);
          dom.dockDragHandle.removeEventListener('pointercancel', onUp);

          const topSnap = getDockTopOffset() + 28;
          const bottomSnap = window.innerHeight - (dock.offsetHeight || 44) - 42;
          if (lastY <= topSnap) {
            applyDockPosition({ mode: 'top' }, true);
          } else if (lastY >= bottomSnap) {
            applyDockPosition({ mode: 'bottom' }, true);
          } else {
            applyDockPosition({ mode: 'floating', x: lastX, y: lastY }, true);
          }
        };

        dom.dockDragHandle.addEventListener('pointermove', onMove);
        dom.dockDragHandle.addEventListener('pointerup', onUp);
        dom.dockDragHandle.addEventListener('pointercancel', onUp);
      });
    }

    window.addEventListener('resize', () => {
      if (!dom.toolPalette || dom.toolPalette.hidden) return;
      if (dom.toolPalette.classList.contains('studio-dock--top')) {
        dom.toolPalette.style.top = `${getDockTopOffset()}px`;
      } else if (dom.toolPalette.classList.contains('studio-dock--floating')) {
        const rect = dom.toolPalette.getBoundingClientRect();
        applyDockPosition({ mode: 'floating', x: rect.left, y: rect.top }, false);
      }
    });
  }

  // ----------------- pdf-lib Export & Quick Actions -----------------
  async function buildAnnotatedPdfDoc(rec) {
    const { PDFDocument, degrees } = window.PDFLib;
    const pdfDoc = await PDFDocument.load(rec.bytes, { ignoreEncryption: true });
    const pages = pdfDoc.getPages();

    for (let pageNum = 1; pageNum <= pages.length; pageNum += 1) {
      const strokes = rec.annotations[pageNum];
      if (!strokes || strokes.length === 0) continue;

      const pdfPage = pages[pageNum - 1];
      const pageWidth = pdfPage.getWidth();
      const pageHeight = pdfPage.getHeight();
      const rotation = ((pdfPage.getRotation().angle % 360) + 360) % 360;
      const info = view.pageInfos.get(pageNum);
      const swap = rotation === 90 || rotation === 270;
      const viewW = info ? info.baseWidth : swap ? pageHeight : pageWidth;
      const viewH = info ? info.baseHeight : swap ? pageWidth : pageHeight;

      const exportScale = 2.5;
      const off = document.createElement('canvas');
      off.width = Math.round(viewW * exportScale);
      off.height = Math.round(viewH * exportScale);
      const offCtx = off.getContext('2d');
      offCtx.setTransform(exportScale, 0, 0, exportScale, 0, 0);
      drawStrokeList(offCtx, strokes, viewW, viewH, 1, true);

      const pngBlob = await new Promise((resolve) => off.toBlob(resolve, 'image/png'));
      const pngImage = await pdfDoc.embedPng(await pngBlob.arrayBuffer());

      // Map the displayed (rotated) overlay back onto the unrotated page space
      if (rotation === 90) {
        pdfPage.drawImage(pngImage, { x: pageWidth, y: 0, width: pageHeight, height: pageWidth, rotate: degrees(90) });
      } else if (rotation === 180) {
        pdfPage.drawImage(pngImage, { x: pageWidth, y: pageHeight, width: pageWidth, height: pageHeight, rotate: degrees(180) });
      } else if (rotation === 270) {
        pdfPage.drawImage(pngImage, { x: 0, y: pageHeight, width: pageHeight, height: pageWidth, rotate: degrees(270) });
      } else {
        pdfPage.drawImage(pngImage, { x: 0, y: 0, width: pageWidth, height: pageHeight });
      }
    }
    return pdfDoc;
  }

  async function ensurePdfLib() {
    if (typeof window.PDFLib === 'undefined') {
      try {
        await loadScriptOnce(LIB_CONFIG.pdflib);
      } catch (_err) {
        toast('pdf-lib failed to load. Please check your connection and try again.', 'warning');
        return false;
      }
    }
    if (typeof window.PDFLib === 'undefined') {
      toast('pdf-lib failed to load. Please refresh and try again.', 'warning');
      return false;
    }
    return true;
  }

  async function exportAnnotatedPdf() {
    const rec = activeDoc();
    if (!rec || !rec.bytes || busy.exporting || !(await ensurePdfLib())) return;

    busy.exporting = true;
    dom.exportPdfBtn.disabled = true;
    dom.exportPdfLabel.textContent = 'Exporting…';
    try {
      const pdfDoc = await buildAnnotatedPdfDoc(rec);
      const outBytes = await pdfDoc.save();
      const outName = `${baseName(rec.fileName)}-annotated.pdf`;
      downloadBlob(new Blob([outBytes], { type: 'application/pdf' }), outName);
      toast(`Exported "${outName}".`, 'success');
    } catch (err) {
      console.error('Export failed:', err);
      toast('Could not export this PDF. If it is encrypted, unlock it first.', 'warning');
    } finally {
      busy.exporting = false;
      dom.exportPdfBtn.disabled = !activeDoc();
      dom.exportPdfLabel.textContent = 'Export PDF';
    }
  }

  function openExtractDialog() {
    const rec = activeDoc();
    if (!rec) return;
    dom.extractTotalPages.textContent = String(rec.numPages);
    dom.extractRangeInput.value = String(rec.currentPage);
    dom.extractError.hidden = true;
    dom.extractIncludeInk.checked = docHasInk(rec);
    if (typeof dom.extractDialog.showModal === 'function') {
      dom.extractDialog.showModal();
      dom.extractRangeInput.select();
    } else {
      const value = window.prompt(`Pages to extract (1-${rec.numPages}), e.g. 1-3, 5:`, String(rec.currentPage));
      if (value !== null) runExtract(value, true);
    }
  }

  async function runExtract(rangeText, includeInk) {
    const rec = activeDoc();
    if (!rec || !(await ensurePdfLib())) return false;

    const parsed = window.AppShared.parsePageRanges(rangeText, rec.numPages);
    if (!parsed.valid) {
      dom.extractError.textContent = parsed.error;
      dom.extractError.hidden = false;
      if (!dom.extractDialog.open) toast(parsed.error, 'warning');
      return false;
    }

    dom.extractConfirmBtn.disabled = true;
    dom.extractConfirmBtn.textContent = 'Extracting…';
    try {
      const { PDFDocument } = window.PDFLib;
      const source = includeInk
        ? await buildAnnotatedPdfDoc(rec)
        : await PDFDocument.load(rec.bytes, { ignoreEncryption: true });
      const out = await PDFDocument.create();
      const copied = await out.copyPages(source, parsed.pages.map((p) => p - 1));
      copied.forEach((page) => out.addPage(page));
      const outBytes = await out.save();
      const label = parsed.pages.length === 1 ? `page-${parsed.pages[0]}` : `${parsed.pages.length}-pages`;
      const outName = `${baseName(rec.fileName)}-${label}.pdf`;
      downloadBlob(new Blob([outBytes], { type: 'application/pdf' }), outName);
      toast(`Extracted ${parsed.pages.length} ${parsed.pages.length === 1 ? 'page' : 'pages'} to "${outName}".`, 'success');
      return true;
    } catch (err) {
      console.error('Extract failed:', err);
      toast('Could not extract pages from this PDF.', 'warning');
      return false;
    } finally {
      dom.extractConfirmBtn.disabled = false;
      dom.extractConfirmBtn.textContent = 'Extract & Download';
    }
  }

  async function saveCurrentPageAsPng() {
    const rec = activeDoc();
    if (!rec || !view.pdfDoc) return;
    const pageNum = rec.currentPage;
    try {
      const page = await view.pdfDoc.getPage(pageNum);
      const scale = 2;
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(vp.width);
      canvas.height = Math.round(vp.height);
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      drawStrokeList(ctx, getPageStrokes(pageNum, rec), vp.width, vp.height, scale, true);

      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      const outName = `${baseName(rec.fileName)}-page-${pageNum}.png`;
      downloadBlob(blob, outName);
      toast(`Saved page ${pageNum} as "${outName}".`, 'success');
    } catch (err) {
      console.error('PNG export failed:', err);
      toast('Could not save this page as an image.', 'warning');
    }
  }

  function downloadOriginal() {
    const rec = activeDoc();
    if (!rec || !rec.bytes) return;
    downloadBlob(new Blob([rec.bytes], { type: 'application/pdf' }), rec.fileName);
  }

  // ----------------- First-Time Visitor 3-Page Sample PDF -----------------
  const SAMPLE_DOC_ID = 'sample-guide-pdf-v2';
  const SAMPLE_SEEDED_KEY = 'EditFileOS_sampleSeeded_v2';

  function seedFirstTimeSampleIfNeeded() {
    if (docs.size > 0 || recentMap.size > 0) return;
    try {
      if (localStorage.getItem(SAMPLE_SEEDED_KEY)) return;
      localStorage.setItem(SAMPLE_SEEDED_KEY, '1');
    } catch (_err) {
      // Continue even if localStorage is restricted
    }
    const now = Date.now();
    recentMap.set(SAMPLE_DOC_ID, {
      id: SAMPLE_DOC_ID,
      fileName: 'Welcome to PDF Studio.pdf',
      fileSize: 16816,
      numPages: 3,
      thumbnail: '',
      lastOpenedAt: now,
      hasAnnotations: false,
      annotations: {},
      bookmarks: {
        1: { title: 'Welcome Guide', createdAt: now },
        2: { title: 'Practice Page', createdAt: now },
      },
      currentPage: 1,
      zoom: 0,
      starred: false,
      isNote: false,
      isSample: true,
      folderId: null,
    });
  }

  async function loadSamplePdfBytes() {
    const basePath = document.body.dataset.basePath || '';
    try {
      const resp = await fetch(`${basePath}assets/sample-guide.pdf`);
      if (resp.ok) {
        const buf = await resp.arrayBuffer();
        if (buf && buf.byteLength > 100) return new Uint8Array(buf);
      }
    } catch (_err) {
      // Fallback below for file:// opens where fetch is blocked
    }
    // Seamless fallback (e.g. file:// opens where fetch is blocked): build the exact same rich 3-page guide via pdf-lib
    if (!(await ensurePdfLib())) return null;
    try {
      const { PDFDocument, StandardFonts, rgb } = window.PDFLib;
      const pdfDoc = await PDFDocument.create();
      const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
      const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

      // ----- Page 1: Welcome Cover & Feature Overview -----
      const p1 = pdfDoc.addPage([595, 842]);
      p1.drawRectangle({ x: 0, y: 690, width: 595, height: 152, color: rgb(0.059, 0.090, 0.165) });
      p1.drawRectangle({ x: 48, y: 704, width: 72, height: 4, color: rgb(0.145, 0.388, 0.922) });
      p1.drawText('Welcome to PDF Studio', { x: 48, y: 785, size: 28, font: bold, color: rgb(1, 1, 1) });
      p1.drawText('by EditFileOS  -  100% Private In-Browser PDF Workspace', { x: 48, y: 756, size: 13, font, color: rgb(0.796, 0.835, 0.882) });
      p1.drawText('Sample Interactive Guide (3 Pages)  |  Feel free to write, highlight & test!', { x: 48, y: 722, size: 11, font, color: rgb(0.580, 0.639, 0.722) });

      p1.drawText('What You Can Do Right Here', { x: 48, y: 646, size: 16, font: bold, color: rgb(0.059, 0.090, 0.165) });
      p1.drawLine({ start: { x: 48, y: 636 }, end: { x: 547, y: 636 }, thickness: 1, color: rgb(0.886, 0.910, 0.941) });

      const cards = [
        ['1. Write & Draw Naturally (Pen - P)', 'Use mouse, touch, or stylus with pressure-sensitive ink and palm rejection.', rgb(0.937, 0.965, 1.0), rgb(0.145, 0.388, 0.922)],
        ['2. Type Anywhere on the Page (Text - T)', 'Click anywhere to type in English or Arabic, drag to move, and resize from corners.', rgb(0.945, 0.961, 0.976), rgb(0.059, 0.090, 0.165)],
        ['3. Highlight Key Passages (Highlight - H)', 'Mark important text cleanly with translucent highlighter colors.', rgb(0.996, 0.976, 0.855), rgb(0.851, 0.467, 0.024)],
        ['4. Star & Name Important Pages', 'Open the Starred tab on the left to bookmark and name pages for fast recall.', rgb(0.925, 0.992, 0.961), rgb(0.020, 0.588, 0.412)],
        ['5. Focus Mode & Export PDF', 'Press F for distraction-free reading. Export saves all your notes inside the PDF.', rgb(0.996, 0.949, 0.949), rgb(0.863, 0.149, 0.149)],
      ];
      let cy = 562;
      cards.forEach(([title, desc, bg, accent]) => {
        p1.drawRectangle({ x: 48, y: cy, width: 499, height: 60, color: bg });
        p1.drawRectangle({ x: 48, y: cy, width: 5, height: 60, color: accent });
        p1.drawText(title, { x: 66, y: cy + 36, size: 12.5, font: bold, color: rgb(0.059, 0.090, 0.165) });
        p1.drawText(desc, { x: 66, y: cy + 16, size: 10.5, font, color: rgb(0.278, 0.333, 0.412) });
        cy -= 74;
      });

      p1.drawRectangle({ x: 48, y: 86, width: 499, height: 54, color: rgb(0.937, 0.980, 0.953), borderColor: rgb(0.655, 0.953, 0.816), borderWidth: 1 });
      p1.drawText('100% Local Privacy Guarantee', { x: 64, y: 117, size: 11.5, font: bold, color: rgb(0.024, 0.478, 0.329) });
      p1.drawText('Your files never leave your device. Everything runs locally and auto-saves in your browser.', { x: 64, y: 99, size: 10, font, color: rgb(0.200, 0.350, 0.290) });
      p1.drawText('PDF Studio by EditFileOS  -  Sample Document', { x: 48, y: 42, size: 9.5, font, color: rgb(0.580, 0.639, 0.722) });
      p1.drawText('Page 1 of 3', { x: 500, y: 42, size: 9.5, font, color: rgb(0.580, 0.639, 0.722) });

      // ----- Page 2: Interactive Practice & Note-Taking Sheet -----
      const p2 = pdfDoc.addPage([595, 842]);
      p2.drawRectangle({ x: 0, y: 770, width: 595, height: 72, color: rgb(0.969, 0.976, 0.988) });
      p2.drawLine({ start: { x: 0, y: 770 }, end: { x: 595, y: 770 }, thickness: 1, color: rgb(0.886, 0.910, 0.941) });
      p2.drawText('Practice Page  -  Try the Tools!', { x: 48, y: 804, size: 18, font: bold, color: rgb(0.059, 0.090, 0.165) });
      p2.drawText('Test highlighting, typing with the keyboard, and handwriting right on this page.', { x: 48, y: 785, size: 10.5, font, color: rgb(0.392, 0.455, 0.545) });

      p2.drawText('Try Highlighter (H) on this paragraph:', { x: 48, y: 734, size: 12.5, font: bold, color: rgb(0.145, 0.388, 0.922) });
      p2.drawRectangle({ x: 48, y: 646, width: 499, height: 76, color: rgb(0.984, 0.988, 0.996), borderColor: rgb(0.886, 0.910, 0.941), borderWidth: 0.8 });
      p2.drawText('Active reading improves memory retention by up to 40%. When you highlight key concepts', { x: 62, y: 699, size: 11, font, color: rgb(0.118, 0.161, 0.231) });
      p2.drawText('and write short summaries in your own words, your brain builds stronger connections.', { x: 62, y: 681, size: 11, font, color: rgb(0.118, 0.161, 0.231) });
      p2.drawText('Try highlighting this sentence, then star this page from the toolbar above!', { x: 62, y: 663, size: 11, font, color: rgb(0.118, 0.161, 0.231) });

      p2.drawText('Try Keyboard Text Tool (T) inside this box:', { x: 48, y: 608, size: 12.5, font: bold, color: rgb(0.020, 0.588, 0.412) });
      p2.drawRectangle({ x: 48, y: 496, width: 499, height: 100, borderColor: rgb(0.655, 0.820, 0.980), borderWidth: 1.2 });
      p2.drawText('Click anywhere in this box with the Text (T) tool to type a note, then drag any corner to resize it...', { x: 62, y: 574, size: 10, font, color: rgb(0.580, 0.639, 0.722) });

      p2.drawText('Try Handwriting / Pen Tool (P) on these lines:', { x: 48, y: 458, size: 12.5, font: bold, color: rgb(0.851, 0.467, 0.024) });
      for (let i = 0; i < 12; i += 1) {
        const ly = 432 - i * 28;
        p2.drawLine({ start: { x: 48, y: ly }, end: { x: 547, y: ly }, thickness: 0.7, color: rgb(0.840, 0.875, 0.925) });
      }
      p2.drawText('PDF Studio by EditFileOS  -  Sample Document', { x: 48, y: 42, size: 9.5, font, color: rgb(0.580, 0.639, 0.722) });
      p2.drawText('Page 2 of 3', { x: 500, y: 42, size: 9.5, font, color: rgb(0.580, 0.639, 0.722) });

      // ----- Page 3: Quick Shortcuts & Free Sketch Pad -----
      const p3 = pdfDoc.addPage([595, 842]);
      p3.drawRectangle({ x: 0, y: 770, width: 595, height: 72, color: rgb(0.969, 0.976, 0.988) });
      p3.drawLine({ start: { x: 0, y: 770 }, end: { x: 595, y: 770 }, thickness: 1, color: rgb(0.886, 0.910, 0.941) });
      p3.drawText('Quick Shortcuts & Sketch Space', { x: 48, y: 804, size: 18, font: bold, color: rgb(0.059, 0.090, 0.165) });
      p3.drawText('Speed up your study workflow with one-key shortcuts.', { x: 48, y: 785, size: 10.5, font, color: rgb(0.392, 0.455, 0.545) });

      const shortcuts = [
        ['V', 'Select text & pan'],
        ['P', 'Pen tool (Fountain / Ballpoint)'],
        ['T', 'Keyboard Text tool (resizable)'],
        ['H', 'Highlighter tool'],
        ['E', 'Eraser (Stroke / Area)'],
        ['F', 'Focus Mode (hide all toolbars)'],
        ['Ctrl + Z / Y', 'Undo / Redo annotations'],
        ['+ / -', 'Zoom in / Zoom out'],
      ];
      let sy = 716;
      shortcuts.forEach(([key, desc]) => {
        p3.drawRectangle({ x: 48, y: sy - 6, width: 94, height: 24, color: rgb(0.937, 0.965, 1.0), borderColor: rgb(0.749, 0.859, 0.996), borderWidth: 0.8 });
        p3.drawText(key, { x: 58, y: sy + 2, size: 10.5, font: bold, color: rgb(0.145, 0.388, 0.922) });
        p3.drawText(desc, { x: 158, y: sy + 2, size: 11, font, color: rgb(0.118, 0.161, 0.231) });
        p3.drawLine({ start: { x: 48, y: sy - 12 }, end: { x: 547, y: sy - 12 }, thickness: 0.6, color: rgb(0.925, 0.941, 0.961) });
        sy -= 34;
      });

      p3.drawText('Free Sketch & Notes Area', { x: 48, y: 412, size: 12.5, font: bold, color: rgb(0.059, 0.090, 0.165) });
      p3.drawRectangle({ x: 48, y: 96, width: 499, height: 304, borderColor: rgb(0.800, 0.840, 0.890), borderWidth: 1 });
      for (let gx = 72; gx < 536; gx += 28) {
        for (let gy = 118; gy < 390; gy += 28) {
          p3.drawRectangle({ x: gx, y: gy, width: 1.4, height: 1.4, color: rgb(0.780, 0.820, 0.870) });
        }
      }
      p3.drawText('PDF Studio by EditFileOS  -  Sample Document', { x: 48, y: 42, size: 9.5, font, color: rgb(0.580, 0.639, 0.722) });
      p3.drawText('Page 3 of 3', { x: 500, y: 42, size: 9.5, font, color: rgb(0.580, 0.639, 0.722) });

      return new Uint8Array(await pdfDoc.save());
    } catch (err) {
      console.error('Sample PDF fallback failed:', err);
      return null;
    }
  }

  async function openSamplePdf() {
    if (docs.has(SAMPLE_DOC_ID)) {
      await reopenRecentDoc(SAMPLE_DOC_ID);
      return;
    }
    if (!recentMap.has(SAMPLE_DOC_ID)) {
      const now = Date.now();
      recentMap.set(SAMPLE_DOC_ID, {
        id: SAMPLE_DOC_ID,
        fileName: 'Welcome to PDF Studio.pdf',
        fileSize: 16816,
        numPages: 3,
        thumbnail: '',
        lastOpenedAt: now,
        hasAnnotations: false,
        annotations: {},
        bookmarks: {
          1: { title: 'Welcome Guide', createdAt: now },
          2: { title: 'Practice Page', createdAt: now },
        },
        currentPage: 1,
        zoom: 0,
        starred: false,
        isNote: false,
        isSample: true,
        folderId: null,
      });
    }
    await reopenRecentDoc(SAMPLE_DOC_ID);
  }

  // ----------------- Quick Tools Menu -----------------
  function buildQuickToolLinks() {
    const shared = window.AppShared;
    if (!shared || !dom.quickToolLinks) return;
    const basePath = document.body.dataset.basePath || '';
    const tools = [...(shared.PDF_TOOLS || []), ...(shared.IMAGE_TOOLS || [])].filter(
      (tool) => tool.available && tool.id !== 'pdf-studio'
    );
    dom.quickToolLinks.innerHTML = '';
    tools.forEach((tool) => {
      const link = document.createElement('a');
      link.href = `${basePath}${tool.path}`;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.className = 'studio-menu__link';
      link.setAttribute('role', 'menuitem');
      link.textContent = tool.title;
      dom.quickToolLinks.appendChild(link);
    });
  }

  function setQuickToolsOpen(open) {
    if (!dom.quickToolsPanel || !dom.quickToolsBtn || !dom.quickToolsMenu) return;
    dom.quickToolsPanel.hidden = !open;
    dom.quickToolsBtn.setAttribute('aria-expanded', String(open));
    dom.quickToolsMenu.classList.toggle('is-open', open);
  }

  /** Draw one of the 6 core paper templates + background tone onto a pdf-lib page. */
  function drawPageTemplate(page, template, tone, rgb) {
    const { width, height } = page.getSize();
    const isDark = tone === 'dark';
    const isCream = tone === 'cream';

    // Background fill for Cream or Dark paper
    if (isDark) {
      page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(0.118, 0.161, 0.231) }); // #1e293b
    } else if (isCream) {
      page.drawRectangle({ x: 0, y: 0, width, height, color: rgb(0.992, 0.973, 0.925) }); // #fdf8ec
    }

    const lineColor = isDark
      ? rgb(0.24, 0.31, 0.42)
      : isCream
      ? rgb(0.87, 0.83, 0.74)
      : rgb(0.86, 0.9, 0.95);
    const strongLine = isDark
      ? rgb(0.36, 0.44, 0.56)
      : isCream
      ? rgb(0.76, 0.7, 0.6)
      : rgb(0.72, 0.78, 0.87);
    const marginColor = isDark
      ? rgb(0.55, 0.3, 0.34)
      : rgb(0.94, 0.72, 0.72);
    const dotColor = isDark
      ? rgb(0.34, 0.42, 0.54)
      : isCream
      ? rgb(0.76, 0.71, 0.62)
      : rgb(0.74, 0.79, 0.86);

    if (template === 'ruled' || template === 'wide-ruled') {
      const gap = template === 'wide-ruled' ? 36 : 26;
      for (let y = height - 80; y >= 52; y -= gap) {
        page.drawLine({ start: { x: 40, y }, end: { x: width - 40, y }, thickness: 0.6, color: lineColor });
      }
      page.drawLine({ start: { x: 66, y: height - 50 }, end: { x: 66, y: 40 }, thickness: 0.75, color: marginColor });
    } else if (template === 'grid') {
      const step = 24;
      for (let x = 36; x <= width - 36; x += step) {
        page.drawLine({ start: { x, y: 36 }, end: { x, y: height - 36 }, thickness: 0.5, color: lineColor });
      }
      for (let y = 36; y <= height - 36; y += step) {
        page.drawLine({ start: { x: 36, y }, end: { x: width - 36, y }, thickness: 0.5, color: lineColor });
      }
    } else if (template === 'dotted') {
      const step = 22;
      for (let x = 42; x <= width - 42; x += step) {
        for (let y = 46; y <= height - 46; y += step) {
          page.drawCircle({ x, y, size: 1.05, color: dotColor });
        }
      }
    } else if (template === 'cornell') {
      const topY = height - 96;
      const bottomY = 148;
      const cueX = Math.round(width * 0.28);
      // Outer header + summary + cue dividers
      page.drawLine({ start: { x: 36, y: topY }, end: { x: width - 36, y: topY }, thickness: 1.1, color: strongLine });
      page.drawLine({ start: { x: 36, y: bottomY }, end: { x: width - 36, y: bottomY }, thickness: 1.1, color: strongLine });
      page.drawLine({ start: { x: cueX, y: topY }, end: { x: cueX, y: bottomY }, thickness: 1.0, color: marginColor });
      // Ruled lines inside Notes area (right of cue column)
      for (let y = topY - 26; y >= bottomY + 14; y -= 26) {
        page.drawLine({ start: { x: cueX + 8, y }, end: { x: width - 36, y }, thickness: 0.55, color: lineColor });
      }
      // Ruled lines inside Summary area (bottom)
      for (let y = bottomY - 26; y >= 48; y -= 26) {
        page.drawLine({ start: { x: 36, y }, end: { x: width - 36, y }, thickness: 0.55, color: lineColor });
      }
    }
  }

  async function persistUpdatedDocBytes(rec) {
    if (!saveState.storageOk || !rec || !rec.bytes) return;
    try {
      const db = await getDb();
      const tx = db.transaction([STORE_FILES, STORE_DOCS, STORE_RECENT], 'readwrite');
      tx.objectStore(STORE_FILES).put(toArrayBuffer(rec.bytes), rec.id);
      tx.objectStore(STORE_DOCS).put(serializeDoc(rec));
      const updatedRecent = serializeRecent(rec);
      recentMap.set(rec.id, updatedRecent);
      tx.objectStore(STORE_RECENT).put(updatedRecent);
      await txDone(tx);
    } catch (err) {
      console.warn('IndexedDB updated bytes save failed:', err);
    }
  }

  async function reloadActiveDocumentAfterEdit(rec, targetPage) {
    if (!(await ensurePdfJs())) return;
    teardownView();
    const pdfDoc = await window.pdfjsLib.getDocument({ data: rec.bytes.slice() }).promise;
    view.pdfDoc = pdfDoc;
    rec.numPages = pdfDoc.numPages;
    rec.currentPage = clamp(targetPage, 1, rec.numPages);
    showWorkspace(rec);
    const gen = view.renderGeneration;
    await buildPagePlaceholders(rec, gen);
    if (gen !== view.renderGeneration) return;
    buildThumbnails(rec, gen);
    setupIntersectionObserver(gen);
    scrollToPage(rec.currentPage, 'auto');
    setControlsEnabled(true);
    updateNavButtons();
    updateHistoryButtons();
    renderBookmarks();
    renderTabs();
    renderRecentGrid();
  }

  function openAddPageDialog() {
    const rec = activeDoc();
    if (!rec) return;
    workspace.selectedPageTemplate = rec.isNote ? (rec.noteTemplate || 'ruled') : 'blank';
    workspace.selectedPageTone = rec.isNote ? (rec.noteTone || 'white') : 'white';
    document.querySelectorAll('.page-tpl-card[data-page-tpl]').forEach((card) => {
      const active = card.dataset.pageTpl === workspace.selectedPageTemplate;
      card.classList.toggle('is-active', active);
      card.setAttribute('aria-pressed', String(active));
    });
    document.querySelectorAll('.paper-tone-btn[data-page-tone]').forEach((btn) => {
      const active = btn.dataset.pageTone === workspace.selectedPageTone;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });
    if (dom.addPagePosition) dom.addPagePosition.value = 'after';
    if (typeof dom.addPageDialog.showModal === 'function') {
      dom.addPageDialog.showModal();
    } else {
      insertNewPage(workspace.selectedPageTemplate, workspace.selectedPageTone, 'after');
    }
  }

  async function insertNewPage(template = 'ruled', tone = 'white', position = 'after') {
    const rec = activeDoc();
    if (!rec || !rec.bytes || !(await ensurePdfLib())) return;

    dom.addPageConfirmBtn.disabled = true;
    dom.addPageConfirmBtn.textContent = 'Adding…';
    try {
      const { PDFDocument, rgb } = window.PDFLib;
      const pdfDoc = await PDFDocument.load(rec.bytes, { ignoreEncryption: true });
      const pages = pdfDoc.getPages();
      const refPage = pages[clamp(rec.currentPage - 1, 0, Math.max(0, pages.length - 1))];
      const pageSize = refPage ? [refPage.getWidth(), refPage.getHeight()] : [595.28, 841.89];

      const insertIndex = position === 'end' ? pages.length : clamp(rec.currentPage, 0, pages.length);
      const insertAt1Based = insertIndex + 1;
      const newPage = pdfDoc.insertPage(insertIndex, pageSize);
      drawPageTemplate(newPage, template, tone, rgb);

      const newBytes = new Uint8Array(await pdfDoc.save());

      // Shift annotation & bookmark keys >= insertAt1Based up by +1
      const shiftedAnnotations = {};
      Object.keys(rec.annotations || {}).forEach((k) => {
        const p = Number(k);
        shiftedAnnotations[p >= insertAt1Based ? p + 1 : p] = rec.annotations[k];
      });
      rec.annotations = shiftedAnnotations;
      const shiftedBookmarks = {};
      Object.keys(rec.bookmarks || {}).forEach((k) => {
        const p = Number(k);
        shiftedBookmarks[p >= insertAt1Based ? p + 1 : p] = rec.bookmarks[k];
      });
      rec.bookmarks = shiftedBookmarks;
      rec.undoStack.forEach((e) => { if (e.pageNum >= insertAt1Based) e.pageNum += 1; });
      rec.redoStack.forEach((e) => { if (e.pageNum >= insertAt1Based) e.pageNum += 1; });

      rec.bytes = newBytes;
      rec.fileSize = newBytes.byteLength;
      rec.numPages = pages.length + 1;
      rec.updatedAt = Date.now();

      await persistUpdatedDocBytes(rec);
      await reloadActiveDocumentAfterEdit(rec, insertAt1Based);
      toast(`Added new ${template} page (Page ${insertAt1Based}).`, 'success');
    } catch (err) {
      console.error('Insert page failed:', err);
      toast('Could not add a page to this PDF.', 'warning');
    } finally {
      dom.addPageConfirmBtn.disabled = false;
      dom.addPageConfirmBtn.textContent = 'Add Page';
    }
  }

  async function deleteCurrentPage() {
    const rec = activeDoc();
    if (!rec || !rec.bytes || !(await ensurePdfLib())) return;
    if (rec.numPages <= 1) {
      toast('Cannot delete the only remaining page in a document.', 'warning');
      return;
    }

    const delPage = rec.currentPage;
    const ok = window.confirm(`Delete page ${delPage} of ${rec.numPages} from "${rec.fileName}"?`);
    if (!ok) return;

    try {
      const { PDFDocument } = window.PDFLib;
      const pdfDoc = await PDFDocument.load(rec.bytes, { ignoreEncryption: true });
      pdfDoc.removePage(delPage - 1);
      const newBytes = new Uint8Array(await pdfDoc.save());

      // Shift annotation & bookmark keys > delPage down by -1 and drop delPage
      const shiftedAnnotations = {};
      Object.keys(rec.annotations || {}).forEach((k) => {
        const p = Number(k);
        if (p < delPage) shiftedAnnotations[p] = rec.annotations[k];
        else if (p > delPage) shiftedAnnotations[p - 1] = rec.annotations[k];
      });
      rec.annotations = shiftedAnnotations;
      const shiftedBookmarks = {};
      Object.keys(rec.bookmarks || {}).forEach((k) => {
        const p = Number(k);
        if (p < delPage) shiftedBookmarks[p] = rec.bookmarks[k];
        else if (p > delPage) shiftedBookmarks[p - 1] = rec.bookmarks[k];
      });
      rec.bookmarks = shiftedBookmarks;
      rec.undoStack = rec.undoStack
        .filter((e) => e.pageNum !== delPage)
        .map((e) => (e.pageNum > delPage ? { ...e, pageNum: e.pageNum - 1 } : e));
      rec.redoStack = rec.redoStack
        .filter((e) => e.pageNum !== delPage)
        .map((e) => (e.pageNum > delPage ? { ...e, pageNum: e.pageNum - 1 } : e));

      rec.bytes = newBytes;
      rec.fileSize = newBytes.byteLength;
      rec.numPages -= 1;
      rec.updatedAt = Date.now();

      if (delPage === 1 && (await ensurePdfJs())) {
        try {
          const probe = await window.pdfjsLib.getDocument({ data: newBytes.slice() }).promise;
          rec.thumbnail = await generateFirstPageThumbnail(probe);
          probe.destroy();
        } catch (thumbErr) {
          console.debug('Thumbnail refresh skipped:', thumbErr);
        }
      }

      await persistUpdatedDocBytes(rec);
      await reloadActiveDocumentAfterEdit(rec, clamp(delPage, 1, rec.numPages));
      toast(`Deleted page ${delPage}.`, 'info');
    } catch (err) {
      console.error('Delete page failed:', err);
      toast('Could not delete this page.', 'warning');
    }
  }

  function handleQuickAction(action) {
    setQuickToolsOpen(false);
    if (action === 'browse-device') dom.fileInput.click();
    else if (action === 'new-note') openNewNoteDialog();
    else if (action === 'new-folder') openNewFolderDialog();
    else if (action === 'add-page') openAddPageDialog();
    else if (action === 'delete-page') deleteCurrentPage();
    else if (action === 'extract') openExtractDialog();
    else if (action === 'page-png') saveCurrentPageAsPng();
    else if (action === 'download-original') downloadOriginal();
  }

  // ----------------- Event Binding -----------------
  function bindEvents() {
    // File opening & Home / Recent workspace triggers
    const openPicker = () => dom.fileInput.click();
    dom.newTabBtn.addEventListener('click', openPicker);
    dom.railBrowseBtn.addEventListener('click', openPicker);
    dom.quickOpenPdfBtn.addEventListener('click', openPicker);
    if (dom.trySamplePdfBtn) {
      dom.trySamplePdfBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openSamplePdf();
      });
    }
    dom.quickNewNoteBtn.addEventListener('click', openNewNoteDialog);

    // New Study Note dialog events
    dom.newNoteCancelBtn.addEventListener('click', () => dom.newNoteDialog.close());
    document.querySelectorAll('.page-tpl-card[data-note-tpl]').forEach((card) => {
      card.addEventListener('click', () => {
        workspace.selectedNoteTemplate = card.dataset.noteTpl;
        document.querySelectorAll('.page-tpl-card[data-note-tpl]').forEach((el) => {
          const active = el === card;
          el.classList.toggle('is-active', active);
          el.setAttribute('aria-pressed', String(active));
        });
      });
    });
    document.querySelectorAll('.paper-tone-btn[data-note-tone]').forEach((btn) => {
      btn.addEventListener('click', () => {
        workspace.selectedNoteTone = btn.dataset.noteTone;
        document.querySelectorAll('.paper-tone-btn[data-note-tone]').forEach((el) => {
          const active = el === btn;
          el.classList.toggle('is-active', active);
          el.setAttribute('aria-pressed', String(active));
        });
      });
    });
    dom.newNoteForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      dom.newNoteDialog.close();
      await createBlankNotePdf({
        title: dom.newNoteTitleInput.value,
        template: workspace.selectedNoteTemplate,
        tone: workspace.selectedNoteTone,
        pageCount: Number(dom.newNotePageCount.value) || 1,
      });
    });
    dom.quickNewFolderBtn.addEventListener('click', () => openNewFolderDialog(getActiveFolderId()));
    dom.newFolderRailBtn.addEventListener('click', () => openNewFolderDialog(getActiveFolderId()));
    dom.clearRecentBtn.addEventListener('click', clearAllRecent);

    // Up one folder button
    dom.folderUpBtn.addEventListener('click', () => {
      const fid = getActiveFolderId();
      const folder = fid ? foldersMap.get(fid) : null;
      setHomeSection(folder && folder.parentId && foldersMap.has(folder.parentId) ? `folder:${folder.parentId}` : 'files');
    });

    // Explorer Search, Sort, Grid/List View Toggle
    dom.homeSearchInput.addEventListener('input', () => {
      workspace.searchQuery = dom.homeSearchInput.value;
      renderRecentGrid();
    });
    dom.homeSortSelect.addEventListener('change', () => {
      workspace.sortBy = dom.homeSortSelect.value;
      renderRecentGrid();
    });
    const setViewMode = (mode) => {
      workspace.viewMode = mode;
      dom.viewGridBtn.classList.toggle('is-active', mode === 'grid');
      dom.viewGridBtn.setAttribute('aria-pressed', String(mode === 'grid'));
      dom.viewListBtn.classList.toggle('is-active', mode === 'list');
      dom.viewListBtn.setAttribute('aria-pressed', String(mode === 'list'));
      renderRecentGrid();
    };
    dom.viewGridBtn.addEventListener('click', () => setViewMode('grid'));
    dom.viewListBtn.addEventListener('click', () => setViewMode('list'));

    // Multi-Select Mode & Bulk Action Bar events
    dom.toggleSelectModeBtn.addEventListener('click', () => {
      if (workspace.selectMode || getMultiSelectCount() > 0) {
        clearMultiSelection(true);
      } else {
        workspace.selectMode = true;
        closeInspector();
        updateBulkBar();
      }
    });
    dom.bulkSelectAllBtn.addEventListener('click', selectAllVisibleItems);
    dom.bulkMoveBtn.addEventListener('click', openBulkMoveDialog);
    dom.bulkShareBtn.addEventListener('click', bulkShareSelected);
    dom.bulkDeleteBtn.addEventListener('click', bulkDeleteSelected);
    dom.bulkCancelBtn.addEventListener('click', () => clearMultiSelection(true));
    dom.bulkMoveCancelBtn.addEventListener('click', () => dom.bulkMoveDialog.close());
    dom.bulkMoveForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      dom.bulkMoveDialog.close();
      await bulkMoveSelected(dom.bulkMoveSelect.value || null);
    });

    // New / Edit Folder dialog events
    dom.folderCancelBtn.addEventListener('click', () => dom.folderDialog.close());
    dom.folderNameInput.addEventListener('input', () => {
      dom.folderError.hidden = true;
    });
    document.querySelectorAll('.folder-color-dot[data-folder-color]').forEach((dot) => {
      dot.addEventListener('click', () => {
        workspace.selectedFolderColor = dot.dataset.folderColor;
        document.querySelectorAll('.folder-color-dot[data-folder-color]').forEach((el) => {
          el.classList.toggle('is-active', el === dot);
        });
      });
    });
    dom.folderForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = await saveFolderDialog(dom.folderNameInput.value, workspace.selectedFolderColor);
      if (ok) dom.folderDialog.close();
    });

    // Rename File dialog events
    dom.renameCancelBtn.addEventListener('click', () => dom.renameDialog.close());
    dom.renameInput.addEventListener('input', () => {
      dom.renameError.hidden = true;
    });
    dom.renameForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (workspace.renamingDocId) {
        const ok = await renameDoc(workspace.renamingDocId, dom.renameInput.value);
        if (ok) dom.renameDialog.close();
      }
    });

    // Inspector folder assignment & Rename
    dom.inspectorFolderSelect.addEventListener('change', () => {
      if (workspace.selectedRecentId) {
        moveDocToFolder(workspace.selectedRecentId, dom.inspectorFolderSelect.value || null);
      }
    });
    dom.inspectorRenameBtn.addEventListener('click', () => {
      if (workspace.selectedRecentId) openRenameDocDialog(workspace.selectedRecentId);
    });

    // Context menu dismiss & background right-click
    document.addEventListener('click', (e) => {
      if (dom.explorerContextMenu && !dom.explorerContextMenu.hidden && !dom.explorerContextMenu.contains(e.target)) {
        hideContextMenu();
      }
    });
    dom.homeView.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.recent-card, .folder-card, .home-rail__folder-row, input, select')) return;
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, 'bg', null);
    });

    // Allow dropping files or folders onto "Files" rail item to move them to root
    const filesRailBtn = dom.homeRail.querySelector('.home-rail__item[data-section="files"]');
    if (filesRailBtn) attachFolderDropTarget(filesRailBtn, null);

    dom.homeTabBtn.addEventListener('click', () => {
      if (workspace.showingRecent) {
        const rec = activeDoc();
        if (rec && view.pdfDoc) {
          showWorkspace(rec);
          setSidebarOpen(window.innerWidth > 960 ? settings.sidebarOpen : false);
          renderTabs();
        }
      } else {
        showRecentHub();
      }
    });

    // Left Navigation Rail sections
    dom.homeRail.querySelectorAll('.home-rail__item[data-section]').forEach((btn) => {
      btn.addEventListener('click', () => setHomeSection(btn.dataset.section));
    });

    // Right-Side Inspector Drawer actions
    dom.closeInspectorBtn.addEventListener('click', closeInspector);
    dom.inspectorOpenBtn.addEventListener('click', () => {
      if (workspace.selectedRecentId) reopenRecentDoc(workspace.selectedRecentId);
    });
    dom.inspectorStarBtn.addEventListener('click', () => {
      if (workspace.selectedRecentId) toggleStarRecent(workspace.selectedRecentId);
    });
    dom.inspectorRemoveBtn.addEventListener('click', () => {
      if (workspace.selectedRecentId) removeRecentFromDb(workspace.selectedRecentId);
    });

    if (window.AppShared && typeof window.AppShared.setupDropZone === 'function') {
      window.AppShared.setupDropZone({
        dropZone: dom.dropZone,
        fileInput: dom.fileInput,
        acceptedTypes: ['application/pdf'],
        acceptedExtensions: ['.pdf'],
        onFiles: (files) => openFiles(files),
        onInvalidFiles: (count) => toast(`${count} file(s) skipped — only PDF files are supported.`, 'warning'),
      });
    } else {
      dom.dropZone.addEventListener('click', openPicker);
      dom.fileInput.addEventListener('change', () => {
        openFiles(dom.fileInput.files);
        dom.fileInput.value = '';
      });
    }

    // Drop PDFs anywhere in the app to open them as new tabs
    dom.studioApp.addEventListener('dragover', (e) => {
      if (e.dataTransfer && (e.dataTransfer.types.includes('text/x-pdfstudio-doc') || e.dataTransfer.types.includes('text/x-pdfstudio-folder'))) return;
      e.preventDefault();
      dom.studioApp.classList.add('is-dragover');
    });
    dom.studioApp.addEventListener('dragleave', (e) => {
      if (!dom.studioApp.contains(e.relatedTarget)) dom.studioApp.classList.remove('is-dragover');
    });
    dom.studioApp.addEventListener('drop', (e) => {
      e.preventDefault();
      dom.studioApp.classList.remove('is-dragover');
      if (e.target.closest && e.target.closest('#studioDropZone')) return; // handled by drop zone
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        openFiles(e.dataTransfer.files);
      }
    });

    // Toolbar
    dom.toggleSidebarBtn.addEventListener('click', () => {
      setSidebarOpen(dom.sidebar.classList.contains('is-collapsed'));
    });
    dom.prevPageBtn.addEventListener('click', () => {
      const rec = activeDoc();
      if (rec) setCurrentPage(rec.currentPage - 1, true);
    });
    dom.nextPageBtn.addEventListener('click', () => {
      const rec = activeDoc();
      if (rec) setCurrentPage(rec.currentPage + 1, true);
    });
    dom.pageNumInput.addEventListener('change', () => {
      const val = parseInt(dom.pageNumInput.value, 10);
      if (Number.isFinite(val)) setCurrentPage(val, true);
    });
    dom.pageNumInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') dom.pageNumInput.blur();
    });

    // Add Page button & dialog triggers
    dom.addPageBtn.addEventListener('click', openAddPageDialog);
    dom.sidebarAddPageBtn.addEventListener('click', openAddPageDialog);
    if (dom.closeSidebarBtn) {
      dom.closeSidebarBtn.addEventListener('click', () => setSidebarOpen(false));
    }
    document.querySelectorAll('.studio-sidebar__tab[data-sidebar-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setSidebarTab(btn.dataset.sidebarTab));
    });
    document.querySelectorAll('.sidebar-tool-row[data-sidebar-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const action = btn.dataset.sidebarAction;
        if (action === 'export-pdf') exportAnnotatedPdf();
        else if (action === 'add-page') openAddPageDialog();
        else if (action === 'extract') openExtractDialog();
        else if (action === 'page-png') saveCurrentPageAsPng();
        else if (action === 'delete-page') deleteCurrentPage();
      });
    });
    if (dom.bookmarkCurrentPageBtn) {
      dom.bookmarkCurrentPageBtn.addEventListener('click', () => {
        const rec = activeDoc();
        if (!rec) return;
        openBookmarkForPage(rec.currentPage);
      });
    }
    if (dom.bookmarkAddForm) {
      dom.bookmarkAddForm.addEventListener('submit', (e) => {
        e.preventDefault();
        const rec = activeDoc();
        if (!rec) return;
        savePageBookmark(rec.currentPage, dom.bookmarkNameInput ? dom.bookmarkNameInput.value : '');
      });
    }
    dom.addPageCancelBtn.addEventListener('click', () => dom.addPageDialog.close());
    document.querySelectorAll('.page-tpl-card[data-page-tpl]').forEach((card) => {
      card.addEventListener('click', () => {
        workspace.selectedPageTemplate = card.dataset.pageTpl;
        document.querySelectorAll('.page-tpl-card[data-page-tpl]').forEach((el) => {
          const active = el === card;
          el.classList.toggle('is-active', active);
          el.setAttribute('aria-pressed', String(active));
        });
      });
    });
    document.querySelectorAll('.paper-tone-btn[data-page-tone]').forEach((btn) => {
      btn.addEventListener('click', () => {
        workspace.selectedPageTone = btn.dataset.pageTone;
        document.querySelectorAll('.paper-tone-btn[data-page-tone]').forEach((el) => {
          const active = el === btn;
          el.classList.toggle('is-active', active);
          el.setAttribute('aria-pressed', String(active));
        });
      });
    });
    dom.addPageForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      await insertNewPage(workspace.selectedPageTemplate, workspace.selectedPageTone, dom.addPagePosition.value);
      dom.addPageDialog.close();
    });

    dom.zoomInBtn.addEventListener('click', () => setZoom(getZoom() * ZOOM_FACTOR));
    dom.zoomOutBtn.addEventListener('click', () => setZoom(getZoom() / ZOOM_FACTOR));
    if (dom.zoomPercent) {
      dom.zoomPercent.style.cursor = 'pointer';
      dom.zoomPercent.title = 'Click to reset to 100% zoom';
      dom.zoomPercent.addEventListener('click', () => setZoom(1));
    }
    dom.fitWidthBtn.addEventListener('click', fitToWidth);
    dom.fitPageBtn.addEventListener('click', fitToPage);
    if (dom.focusModeBtn) {
      dom.focusModeBtn.addEventListener('click', () => setFocusMode(!settings.focusMode));
    }
    if (dom.exitFocusBtn) {
      dom.exitFocusBtn.addEventListener('click', () => setFocusMode(false));
    }
    if (dom.themeToggleBtn) {
      dom.themeToggleBtn.addEventListener('click', () => setDarkMode(!settings.darkMode));
    }
    if (dom.searchPdfBtn) {
      dom.searchPdfBtn.addEventListener('click', () => {
        if (pdfFindState.open) closeFindBar();
        else openFindBar();
      });
    }
    if (dom.pdfFindInput) {
      let findDebounce = null;
      dom.pdfFindInput.addEventListener('input', () => {
        clearTimeout(findDebounce);
        findDebounce = setTimeout(() => runPdfSearch(dom.pdfFindInput.value), 180);
      });
      dom.pdfFindInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (pdfFindState.matches.length > 0) {
            goToFindMatch(pdfFindState.activeIndex + (e.shiftKey ? -1 : 1));
          } else {
            runPdfSearch(dom.pdfFindInput.value);
          }
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeFindBar();
        }
      });
    }
    if (dom.pdfFindPrevBtn) {
      dom.pdfFindPrevBtn.addEventListener('click', () => goToFindMatch(pdfFindState.activeIndex - 1));
    }
    if (dom.pdfFindNextBtn) {
      dom.pdfFindNextBtn.addEventListener('click', () => goToFindMatch(pdfFindState.activeIndex + 1));
    }
    if (dom.pdfFindCloseBtn) {
      dom.pdfFindCloseBtn.addEventListener('click', closeFindBar);
    }

    dom.undoBtn.addEventListener('click', performUndo);
    dom.redoBtn.addEventListener('click', performRedo);
    dom.clearPageBtn.addEventListener('click', clearCurrentPage);
    dom.exportPdfBtn.addEventListener('click', exportAnnotatedPdf);

    dom.viewport.addEventListener(
      'wheel',
      (e) => {
        if (!view.pdfDoc || !(e.ctrlKey || e.metaKey)) return;
        e.preventDefault();
        // Smooth proportional cursor-anchored zoom (works smoothly for both mouse wheel & trackpad pinch)
        const delta = clamp(e.deltaY, -120, 120);
        const factor = Math.exp(-delta * 0.0028);
        setZoom(getZoom() * factor, { clientX: e.clientX, clientY: e.clientY });
      },
      { passive: false }
    );

    // Hand Panning in Select (Hand) tool — drag left/right/up/down smoothly on the PDF page
    let handPan = null;
    dom.viewport.addEventListener('pointerdown', (e) => {
      if (settings.tool !== 'select' || workspace.showingRecent || !view.pdfDoc) return;
      if (e.pointerType === 'touch') return; // Touch devices already pan natively with momentum
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      if (e.target.closest('.studio-text-box, button, input, a, #pdfFindBar, #focusExitBar')) return;
      // Avoid hijacking clicks on the native scrollbar track
      const vpRect = dom.viewport.getBoundingClientRect();
      if (e.clientX > vpRect.left + dom.viewport.clientWidth || e.clientY > vpRect.top + dom.viewport.clientHeight) return;

      e.preventDefault();
      handPan = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        scrollLeft: dom.viewport.scrollLeft,
        scrollTop: dom.viewport.scrollTop,
      };
      dom.viewport.classList.add('is-panning');
      dom.viewport.setPointerCapture(e.pointerId);
    });

    dom.viewport.addEventListener('pointermove', (e) => {
      if (!handPan || handPan.pointerId !== e.pointerId) return;
      e.preventDefault();
      dom.viewport.scrollLeft = handPan.scrollLeft - (e.clientX - handPan.startX);
      dom.viewport.scrollTop = handPan.scrollTop - (e.clientY - handPan.startY);
    });

    const endHandPan = (e) => {
      if (!handPan || handPan.pointerId !== e.pointerId) return;
      if (dom.viewport.hasPointerCapture(e.pointerId)) dom.viewport.releasePointerCapture(e.pointerId);
      dom.viewport.classList.remove('is-panning');
      handPan = null;
    };
    dom.viewport.addEventListener('pointerup', endHandPan);
    dom.viewport.addEventListener('pointercancel', endHandPan);

    // Two-finger Pinch-to-Zoom for tablets & touchscreens (smooth 60fps GPU preview + crisp HiDPI commit)
    const getTouchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    dom.viewport.addEventListener(
      'touchstart',
      (e) => {
        if (workspace.showingRecent || !view.pdfDoc || e.touches.length !== 2) return;

        // Cancel any accidental single-finger stroke that started right before the 2nd finger landed
        if (pointerState.active) {
          const prevPage = pointerState.pageNum;
          const wasDrawing = pointerState.mode === 'draw';
          resetPointerState();
          if (wasDrawing && prevPage) redrawInkCanvas(prevPage);
        }

        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = getTouchDist(t1, t2);
        if (dist < 10) return;

        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;
        const vpRect = dom.viewport.getBoundingClientRect();
        const containerRect = dom.pagesContainer.getBoundingClientRect();

        pinchState.active = true;
        pinchState.startDist = dist;
        pinchState.startZoom = getZoom();
        pinchState.lastZoom = pinchState.startZoom;
        pinchState.startMidX = midX;
        pinchState.startMidY = midY;
        pinchState.lastMidX = midX;
        pinchState.lastMidY = midY;
        pinchState.contentX = dom.viewport.scrollLeft + (midX - vpRect.left);
        pinchState.contentY = dom.viewport.scrollTop + (midY - vpRect.top);

        const originX = midX - containerRect.left;
        const originY = midY - containerRect.top;
        dom.pagesContainer.style.transformOrigin = `${originX}px ${originY}px`;
        dom.pagesContainer.style.willChange = 'transform';
      },
      { passive: true }
    );

    dom.viewport.addEventListener(
      'touchmove',
      (e) => {
        if (!pinchState.active || e.touches.length !== 2) return;
        e.preventDefault();

        const t1 = e.touches[0];
        const t2 = e.touches[1];
        const dist = getTouchDist(t1, t2);
        const midX = (t1.clientX + t2.clientX) / 2;
        const midY = (t1.clientY + t2.clientY) / 2;

        const targetZoom = clamp(pinchState.startZoom * (dist / pinchState.startDist), MIN_ZOOM, MAX_ZOOM);
        const liveScale = targetZoom / pinchState.startZoom;
        const dx = midX - pinchState.startMidX;
        const dy = midY - pinchState.startMidY;

        pinchState.lastZoom = targetZoom;
        pinchState.lastMidX = midX;
        pinchState.lastMidY = midY;

        dom.pagesContainer.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${liveScale})`;
        dom.zoomPercent.textContent = `${Math.round(targetZoom * 100)}%`;
      },
      { passive: false }
    );

    const endPinchZoom = (e) => {
      if (!pinchState.active || (e.touches && e.touches.length >= 2)) return;
      pinchState.active = false;

      dom.pagesContainer.style.transform = '';
      dom.pagesContainer.style.transformOrigin = '';
      dom.pagesContainer.style.willChange = '';

      const finalZoom = clamp(Number(pinchState.lastZoom.toFixed(2)), MIN_ZOOM, MAX_ZOOM);
      const scaleRatio = finalZoom / pinchState.startZoom;
      const vpRect = dom.viewport.getBoundingClientRect();

      if (Math.abs(finalZoom - getZoom()) >= 0.01) {
        setZoom(finalZoom);
      } else {
        dom.zoomPercent.textContent = `${Math.round(getZoom() * 100)}%`;
      }

      // Keep the focal point between fingers anchored at the exact same spot
      dom.viewport.scrollLeft = Math.max(0, pinchState.contentX * scaleRatio - (pinchState.lastMidX - vpRect.left));
      dom.viewport.scrollTop = Math.max(0, pinchState.contentY * scaleRatio - (pinchState.lastMidY - vpRect.top));
    };

    dom.viewport.addEventListener('touchend', endPinchZoom, { passive: true });
    dom.viewport.addEventListener('touchcancel', endPinchZoom, { passive: true });

    // Quick Tools menu
    if (dom.quickToolsBtn && dom.quickToolsPanel && dom.quickToolsMenu) {
      dom.quickToolsBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        setQuickToolsOpen(dom.quickToolsPanel.hidden);
      });
      dom.quickToolsPanel.addEventListener('click', (e) => {
        const item = e.target.closest('.studio-menu__item[data-action]');
        if (item && !item.disabled) handleQuickAction(item.dataset.action);
        else if (e.target.closest('.studio-menu__link')) setQuickToolsOpen(false);
      });
      document.addEventListener('click', (e) => {
        if (!dom.quickToolsPanel.hidden && !dom.quickToolsMenu.contains(e.target)) setQuickToolsOpen(false);
      });
    }

    // Extract dialog
    dom.extractCancelBtn.addEventListener('click', () => dom.extractDialog.close());
    dom.extractRangeInput.addEventListener('input', () => {
      dom.extractError.hidden = true;
    });
    dom.extractForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const ok = await runExtract(dom.extractRangeInput.value, dom.extractIncludeInk.checked);
      if (ok) dom.extractDialog.close();
    });

    // Dock
    dom.togglePaletteBtn.addEventListener('click', () => {
      const minimized = dom.toolPalette.classList.toggle('is-minimized');
      dom.togglePaletteBtn.setAttribute('aria-expanded', String(!minimized));
      if (minimized) setMorePopoverOpen(false);
    });
    dom.moreToolsBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setMorePopoverOpen(dom.dockMorePopover.hidden);
    });
    document.addEventListener('click', (e) => {
      if (dom.dockMorePopover && !dom.dockMorePopover.hidden && !dom.toolPalette.contains(e.target)) {
        setMorePopoverOpen(false);
      }
    });
    document.querySelectorAll('.studio-tool-btn[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => setActiveTool(btn.dataset.tool));
    });
    document.querySelectorAll('.studio-sub-btn[data-pen-style]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.penStyle = btn.dataset.penStyle;
        document.querySelectorAll('.studio-sub-btn[data-pen-style]').forEach((el) => el.classList.toggle('is-active', el === btn));
      });
    });
    document.querySelectorAll('.studio-sub-btn[data-eraser-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.eraserMode = btn.dataset.eraserMode;
        document.querySelectorAll('.studio-sub-btn[data-eraser-mode]').forEach((el) => el.classList.toggle('is-active', el === btn));
      });
    });
    document.querySelectorAll('.studio-sub-btn[data-text-weight]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.textBold = btn.dataset.textWeight === 'bold';
        applyLiveTextStyle();
        syncDockControls();
      });
    });
    document.querySelectorAll('[data-shape-type]').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.shapeType = btn.dataset.shapeType;
        syncDockControls();
      });
    });
    document.querySelectorAll('.studio-swatch[data-color]').forEach((swatch) => {
      swatch.addEventListener('click', () => setActiveColor(swatch.dataset.color));
    });
    dom.customColorInput.addEventListener('input', () => setActiveColor(dom.customColorInput.value));
    document.querySelectorAll('.studio-size-preset[data-size]').forEach((btn) => {
      btn.addEventListener('click', () => setActiveWidth(Number(btn.dataset.size)));
    });
    dom.strokeWidthSlider.addEventListener('input', () => setActiveWidth(Number(dom.strokeWidthSlider.value)));
    dom.stylusOnlyBtn.addEventListener('click', toggleStylusOnly);

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
      const isMod = e.ctrlKey || e.metaKey;
      const key = (e.key || '').toLowerCase();

      if (key === 'escape') {
        setQuickToolsOpen(false);
        setMorePopoverOpen(false);
        hideContextMenu();
        if (pdfFindState.open) {
          closeFindBar();
          return;
        }
        if (settings.focusMode) {
          setFocusMode(false);
          return;
        }
        if (workspace.selectMode || getMultiSelectCount() > 0) {
          clearMultiSelection(true);
        } else if (workspace.showingRecent && workspace.selectedRecentId) {
          closeInspector();
        }
        return;
      }
      if (isMod && key === 'o') {
        e.preventDefault();
        openPicker();
        return;
      }
      if (isMod && key === 'f' && !workspace.showingRecent && view.pdfDoc) {
        e.preventDefault();
        openFindBar();
        return;
      }
      if (workspace.showingRecent) {
        const tag = document.activeElement ? document.activeElement.tagName : '';
        const inField = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
        if (isMod && key === 'a' && !inField) {
          e.preventDefault();
          selectAllVisibleItems();
          return;
        }
        if (key === 'f2' && !inField) {
          e.preventDefault();
          if (workspace.selectedRecentId) openRenameDocDialog(workspace.selectedRecentId);
          else if (workspace.selectedFolderId) openEditFolderDialog(workspace.selectedFolderId);
          return;
        }
        if (key === 'enter' && !inField && tag !== 'BUTTON' && tag !== 'A') {
          if (workspace.selectedRecentId) reopenRecentDoc(workspace.selectedRecentId);
          else if (workspace.selectedFolderId) {
            expandedFolders.add(workspace.selectedFolderId);
            setHomeSection(`folder:${workspace.selectedFolderId}`);
          }
        }
        return;
      }
      if (!view.pdfDoc) return;

      const activeEl = document.activeElement;
      const tag = activeEl ? activeEl.tagName : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || (activeEl && activeEl.isContentEditable) || (dom.extractDialog && dom.extractDialog.open)) return;

      if (isMod && key === 'z' && !e.shiftKey) {
        e.preventDefault();
        performUndo();
      } else if ((isMod && key === 'y') || (isMod && key === 'z' && e.shiftKey)) {
        e.preventDefault();
        performRedo();
      } else if (!isMod && !e.altKey) {
        if (key === 'p') setActiveTool('pen');
        else if (key === 't') setActiveTool('text');
        else if (key === 's') setActiveTool('shape');
        else if (key === 'h') setActiveTool('highlighter');
        else if (key === 'e') setActiveTool('eraser');
        else if (key === 'v') setActiveTool('select');
        else if (key === 'f') setFocusMode(!settings.focusMode);
        else if (key === '+' || key === '=') setZoom(getZoom() * ZOOM_FACTOR);
        else if (key === '-') setZoom(getZoom() / ZOOM_FACTOR);
        else if (key === '0') setZoom(1);
      }
    });

    // Flush pending saves when the tab is hidden or closed
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden' && saveState.timer) flushSave();
    });
    window.addEventListener('pagehide', () => {
      if (saveState.timer) flushSave();
    });
  }

  // ----------------- Init -----------------
  async function init() {
    cacheDom();
    buildQuickToolLinks();
    setActiveTool('select');
    initDockPositioning();
    initDarkMode();
    setControlsEnabled(false);
    bindEvents();
    await restoreWorkspaceFromDb();
    if (!activeDoc()) showRecentHub();
  }

  document.addEventListener('DOMContentLoaded', init);
})();

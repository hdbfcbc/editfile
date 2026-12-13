/**
 * tools/pdf-to-excel.js
 * Client-side PDF to Excel / CSV converter using pdf.js coordinate clustering and SheetJS export.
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
  const pdfExcelWorkspace = document.getElementById('pdfExcelWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const exportFormatSelect = document.getElementById('exportFormatSelect');
  const sheetModeSelect = document.getElementById('sheetModeSelect');
  const pageRangeInput = document.getElementById('pageRangeInput');
  const rangeFeedback = document.getElementById('rangeFeedback');
  const extractBtn = document.getElementById('extractBtn');
  const downloadSpreadsheetBtn = document.getElementById('downloadSpreadsheetBtn');
  const tablePreviewMeta = document.getElementById('tablePreviewMeta');
  const previewTable = document.getElementById('previewTable');
  const pdfExcelResultBanner = document.getElementById('pdfExcelResultBanner');
  const pdfExcelResultInfo = document.getElementById('pdfExcelResultInfo');
  const downloadAgainBtn = document.getElementById('downloadAgainBtn');

  const MAX_PREVIEW_ROWS = 100;

  // Tool state
  const state = {
    originalBytes: null,
    fileName: '',
    totalPages: 0,
    /** @type {Array<{pageNum: number, rows: string[][]}>} */
    extractedPages: [],
    combinedRows: [],
    maxCols: 0,
    isExtracting: false,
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

  /**
   * Resolve selected 1-based page numbers from optional input field.
   */
  function resolveTargetPages() {
    const raw = pageRangeInput.value.trim();
    if (!raw) {
      rangeFeedback.textContent = `Extracting from all ${state.totalPages} page(s).`;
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

    rangeFeedback.textContent = `Targeting ${parsed.pages.length} selected page(s).`;
    rangeFeedback.className = 'range-feedback range-feedback--valid';
    return { valid: true, pages: parsed.pages };
  }

  /**
   * Extract table-like rows and column-aligned cells from a pdf.js page textContent.
   */
  function extractPageTableRows(textItems) {
    const tokens = [];
    for (const item of textItems || []) {
      const str = String(item.str || '');
      if (!str.trim()) continue;
      const tr = item.transform || [10, 0, 0, 10, 0, 0];
      const x = tr[4] || 0;
      const y = tr[5] || 0;
      const h = Math.max(6, Math.abs(tr[3]) || Math.abs(tr[0]) || 10);
      const w = Math.max(0, item.width || 0);
      tokens.push({ str, x, y, w, h });
    }

    if (tokens.length === 0) return [];

    // Sort top-to-bottom (descending PDF Y), then left-to-right (ascending X)
    tokens.sort((a, b) => {
      const dy = b.y - a.y;
      if (Math.abs(dy) > Math.max(3, Math.min(a.h, b.h) * 0.45)) {
        return dy;
      }
      return a.x - b.x;
    });

    // Cluster into visual lines
    const lines = [];
    for (const tok of tokens) {
      const lastLine = lines[lines.length - 1];
      if (!lastLine) {
        lines.push({ y: tok.y, h: tok.h, items: [tok] });
        continue;
      }
      const lineTol = Math.max(3.5, Math.min(lastLine.h, tok.h) * 0.48);
      if (Math.abs(lastLine.y - tok.y) <= lineTol) {
        lastLine.items.push(tok);
      } else {
        lines.push({ y: tok.y, h: tok.h, items: [tok] });
      }
    }

    // Group close horizontal spans into cell segments per row
    const rowSegmentsList = [];
    const anchorXs = [];

    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      const segments = [];

      for (const tok of line.items) {
        const cleanText = tok.str.replace(/\s+/g, ' ').trim();
        if (!cleanText) continue;

        const prev = segments[segments.length - 1];
        if (!prev) {
          segments.push({ xStart: tok.x, xEnd: tok.x + tok.w, text: cleanText });
          continue;
        }

        const gap = tok.x - prev.xEnd;
        const mergeGap = Math.max(4.5, tok.h * 0.65);
        if (gap <= mergeGap) {
          prev.text = gap < 1.2 ? `${prev.text}${cleanText}` : `${prev.text} ${cleanText}`;
          prev.xEnd = Math.max(prev.xEnd, tok.x + tok.w);
        } else {
          segments.push({ xStart: tok.x, xEnd: tok.x + tok.w, text: cleanText });
        }
      }

      if (segments.length > 0) {
        rowSegmentsList.push(segments);
        segments.forEach((seg) => anchorXs.push(seg.xStart));
      }
    }

    if (rowSegmentsList.length === 0) return [];

    // Discover aligned page columns by clustering segment start X coordinates
    anchorXs.sort((a, b) => a - b);
    const colAnchors = [];
    const colClusterTol = 18;

    for (const xVal of anchorXs) {
      if (colAnchors.length === 0) {
        colAnchors.push(xVal);
      } else {
        const lastAnchor = colAnchors[colAnchors.length - 1];
        if (xVal - lastAnchor <= colClusterTol) {
          colAnchors[colAnchors.length - 1] = (lastAnchor + xVal) * 0.5;
        } else {
          colAnchors.push(xVal);
        }
      }
    }

    const colCount = colAnchors.length;
    const rows = rowSegmentsList.map((segments) => {
      const rowArr = new Array(colCount).fill('');
      for (const seg of segments) {
        let bestCol = 0;
        let bestDist = Infinity;
        for (let c = 0; c < colCount; c += 1) {
          const dist = Math.abs(seg.xStart - colAnchors[c]);
          if (dist < bestDist) {
            bestDist = dist;
            bestCol = c;
          }
        }
        // Keep distinct adjacent cells instead of merging separate columns unexpectedly
        while (rowArr[bestCol] !== '' && bestCol + 1 < colCount) {
          bestCol += 1;
        }
        rowArr[bestCol] = rowArr[bestCol] ? `${rowArr[bestCol]} ${seg.text}` : seg.text;
      }
      return rowArr;
    });

    return rows;
  }

  /**
   * Render combined extracted rows into the live preview table.
   */
  function renderPreviewTable() {
    previewTable.innerHTML = '';

    if (state.combinedRows.length === 0 || state.maxCols === 0) {
      tablePreviewMeta.textContent = 'No selectable tabular text found (document may be scanned).';
      downloadSpreadsheetBtn.disabled = true;
      return;
    }

    const headRow = state.combinedRows[0];
    const bodyRows = state.combinedRows.slice(1);
    const previewBody = bodyRows.slice(0, MAX_PREVIEW_ROWS);

    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    headRow.forEach((cellVal, idx) => {
      const th = document.createElement('th');
      th.textContent = cellVal || `Column ${idx + 1}`;
      th.title = th.textContent;
      headTr.appendChild(th);
    });
    thead.appendChild(headTr);

    const tbody = document.createElement('tbody');
    previewBody.forEach((row) => {
      const tr = document.createElement('tr');
      for (let c = 0; c < state.maxCols; c += 1) {
        const td = document.createElement('td');
        const text = row[c] || '';
        td.textContent = text;
        td.title = text;
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });

    previewTable.append(thead, tbody);

    const truncNote =
      bodyRows.length > MAX_PREVIEW_ROWS
        ? ` (previewing first ${MAX_PREVIEW_ROWS} of ${bodyRows.length} rows)`
        : '';
    tablePreviewMeta.textContent = `Extracted ${state.combinedRows.length} rows • ${state.maxCols} columns across ${state.extractedPages.length} page(s)${truncNote}`;
    downloadSpreadsheetBtn.disabled = false;
  }

  /**
   * Extract tables across all selected PDF pages using pdf.js.
   */
  async function extractTablesFromPdf() {
    if (!state.originalBytes || state.isExtracting) return;

    const target = resolveTargetPages();
    if (!target.valid || target.pages.length === 0) {
      showToast('Please verify the entered page numbers or ranges.', 'warning');
      return;
    }

    if (typeof window.pdfjsLib === 'undefined' || !configurePdfJsWorker()) {
      showToast('PDF engine is still loading; please try again in a moment.', 'warning');
      return;
    }

    state.isExtracting = true;
    extractBtn.disabled = true;
    downloadSpreadsheetBtn.disabled = true;
    tablePreviewMeta.textContent = 'Extracting text and table columns...';
    pdfExcelResultBanner.hidden = true;

    try {
      const loadingTask = window.pdfjsLib.getDocument({
        data: new Uint8Array(state.originalBytes.slice(0)),
      });
      const pdfDoc = await loadingTask.promise;

      const pagesOut = [];
      let allRows = [];
      let globalMaxCols = 0;

      for (const pageNum of target.pages) {
        const page = await pdfDoc.getPage(pageNum);
        const textContent = await page.getTextContent();
        const rows = extractPageTableRows(textContent.items);
        if (rows.length > 0) {
          pagesOut.push({ pageNum, rows });
          rows.forEach((r) => {
            if (r.length > globalMaxCols) globalMaxCols = r.length;
          });
          allRows = allRows.concat(rows);
        }
      }

      // Normalize combined rows uniformly across pages
      const normalizedAll = allRows.map((row) => {
        const copy = row.slice(0, globalMaxCols);
        while (copy.length < globalMaxCols) copy.push('');
        return copy;
      });

      state.extractedPages = pagesOut;
      state.combinedRows = normalizedAll;
      state.maxCols = globalMaxCols;

      renderPreviewTable();

      if (normalizedAll.length === 0) {
        showToast(
          'No selectable text found. Scanned image PDFs require OCR before spreadsheet export.',
          'warning'
        );
      }
    } catch (error) {
      console.error('PDF to Excel extraction error:', error);
      showToast('An error occurred while reading tables from this PDF.', 'warning');
    } finally {
      state.isExtracting = false;
      extractBtn.disabled = false;
    }
  }

  /**
   * Load uploaded PDF and extract initial preview automatically.
   */
  async function loadPdfFile(files) {
    const file = files[0];
    if (!isPdfFile(file)) {
      showToast('Please select a valid PDF file only.', 'warning');
      return;
    }

    if (typeof window.pdfjsLib === 'undefined' || !configurePdfJsWorker()) {
      showToast('PDF engine is still loading; please try again in a moment.', 'warning');
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const loadingTask = window.pdfjsLib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
      const pdfDoc = await loadingTask.promise;

      revokeResultUrl();
      state.originalBytes = bytes;
      state.fileName = file.name;
      state.totalPages = pdfDoc.numPages;

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${pdfDoc.numPages} pages`;
      pageRangeInput.value = '';
      pdfExcelResultBanner.hidden = true;

      dropZone.hidden = true;
      pdfExcelWorkspace.hidden = false;

      await extractTablesFromPdf();
    } catch (error) {
      console.error('PDF load error:', error);
      showToast('Could not open this PDF. It may be corrupted or password-protected.', 'warning');
    }
  }

  /**
   * Export extracted tables to .xlsx or .csv via SheetJS and trigger download.
   */
  function downloadSpreadsheet() {
    if (state.combinedRows.length === 0) return;

    if (typeof window.XLSX === 'undefined') {
      showToast('Spreadsheet exporter is still loading; please wait a moment.', 'warning');
      return;
    }

    const fmt = exportFormatSelect.value === 'csv' ? 'csv' : 'xlsx';
    const baseName = state.fileName.replace(/\.pdf$/i, '') || 'extracted-tables';
    const layoutMode = sheetModeSelect.value;

    try {
      let blob;

      if (fmt === 'csv') {
        const ws = window.XLSX.utils.aoa_to_sheet(state.combinedRows);
        const csvString = window.XLSX.utils.sheet_to_csv(ws);
        blob = new Blob(['\uFEFF' + csvString], { type: 'text/csv;charset=utf-8;' });
      } else {
        const wb = window.XLSX.utils.book_new();
        if (layoutMode === 'per-page' && state.extractedPages.length > 0) {
          state.extractedPages.forEach((pg) => {
            const ws = window.XLSX.utils.aoa_to_sheet(pg.rows);
            window.XLSX.utils.book_append_sheet(wb, ws, `Page_${pg.pageNum}`);
          });
        } else {
          const ws = window.XLSX.utils.aoa_to_sheet(state.combinedRows);
          window.XLSX.utils.book_append_sheet(wb, ws, 'Extracted_Data');
        }
        const xlsxArray = window.XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
        blob = new Blob([xlsxArray], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
      }

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(blob);
      state.resultFilename = `${baseName}.${fmt}`;

      triggerDownload(state.resultUrl, state.resultFilename);

      pdfExcelResultInfo.textContent = `Exported ${state.combinedRows.length} rows as ${fmt.toUpperCase()} (${formatBytes(blob.size)}) successfully.`;
      pdfExcelResultBanner.hidden = false;
      showToast(`Exported and downloaded ${state.resultFilename} successfully!`, 'success');
    } catch (error) {
      console.error('Spreadsheet export error:', error);
      showToast('An error occurred while exporting the spreadsheet.', 'warning');
    }
  }

  exportFormatSelect.addEventListener('change', () => {
    sheetModeSelect.disabled = exportFormatSelect.value === 'csv';
    pdfExcelResultBanner.hidden = true;
  });

  pageRangeInput.addEventListener('input', () => {
    if (state.totalPages > 0) resolveTargetPages();
  });

  extractBtn.addEventListener('click', extractTablesFromPdf);
  downloadSpreadsheetBtn.addEventListener('click', downloadSpreadsheet);
  downloadAgainBtn.addEventListener('click', () => {
    if (state.resultUrl && state.resultFilename) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });

  changeFileBtn.addEventListener('click', () => {
    revokeResultUrl();
    state.originalBytes = null;
    state.extractedPages = [];
    state.combinedRows = [];
    previewTable.innerHTML = '';
    fileInput.value = '';
    pdfExcelResultBanner.hidden = true;
    pdfExcelWorkspace.hidden = true;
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

/**
 * tools/excel-to-pdf.js
 * Client-side Excel (.xlsx/.xls) and CSV to PDF table converter powered by SheetJS and jsPDF + AutoTable.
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
  const excelWorkspace = document.getElementById('excelWorkspace');
  const spreadsheetFileName = document.getElementById('spreadsheetFileName');
  const spreadsheetFileSize = document.getElementById('spreadsheetFileSize');
  const spreadsheetSheetCount = document.getElementById('spreadsheetSheetCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const sheetSelect = document.getElementById('sheetSelect');
  const orientationSelect = document.getElementById('orientationSelect');
  const fontSizeSelect = document.getElementById('fontSizeSelect');
  const paperSizeSelect = document.getElementById('paperSizeSelect');
  const tablePreviewMeta = document.getElementById('tablePreviewMeta');
  const previewTable = document.getElementById('previewTable');
  const exportPdfBtn = document.getElementById('exportPdfBtn');
  const excelResultBanner = document.getElementById('excelResultBanner');
  const excelResultInfo = document.getElementById('excelResultInfo');
  const downloadExcelPdfBtn = document.getElementById('downloadExcelPdfBtn');

  const MAX_PREVIEW_ROWS = 100;

  // Tool state
  const state = {
    workbook: null,
    fileName: '',
    activeRows: [],
    maxCols: 0,
    resultUrl: null,
    resultFilename: '',
  };

  function revokeResultUrl() {
    if (state.resultUrl) {
      URL.revokeObjectURL(state.resultUrl);
      state.resultUrl = null;
    }
  }

  function isSpreadsheetFile(file) {
    if (!file) return false;
    const lower = file.name.toLowerCase();
    return lower.endsWith('.xlsx') || lower.endsWith('.xls') || lower.endsWith('.csv');
  }

  /**
   * Normalize raw 2D sheet rows by trimming trailing empty rows and padding columns uniformly.
   */
  function normalizeSheetRows(rawRows) {
    const cleaned = (rawRows || []).map((row) =>
      Array.isArray(row)
        ? row.map((cell) => (cell === null || cell === undefined ? '' : String(cell)))
        : []
    );

    // Drop completely empty trailing rows
    while (
      cleaned.length > 0 &&
      cleaned[cleaned.length - 1].every((cell) => cell.trim() === '')
    ) {
      cleaned.pop();
    }

    let maxCols = 0;
    for (const row of cleaned) {
      if (row.length > maxCols) maxCols = row.length;
    }

    if (maxCols === 0 || cleaned.length === 0) {
      return { rows: [], maxCols: 0 };
    }

    const normalized = cleaned.map((row) => {
      const padded = row.slice(0, maxCols);
      while (padded.length < maxCols) padded.push('');
      return padded;
    });

    return { rows: normalized, maxCols };
  }

  /**
   * Parse and render the currently chosen worksheet inside #previewTable.
   */
  function loadActiveSheetPreview() {
    previewTable.innerHTML = '';
    excelResultBanner.hidden = true;

    if (!state.workbook || !sheetSelect.value) {
      state.activeRows = [];
      state.maxCols = 0;
      exportPdfBtn.disabled = true;
      return;
    }

    const sheet = state.workbook.Sheets[sheetSelect.value];
    const rawRows = window.XLSX.utils.sheet_to_json(sheet, {
      header: 1,
      defval: '',
      blankrows: false,
    });

    const { rows, maxCols } = normalizeSheetRows(rawRows);
    state.activeRows = rows;
    state.maxCols = maxCols;

    if (rows.length === 0 || maxCols === 0) {
      tablePreviewMeta.textContent = 'Selected worksheet is empty (0 rows).';
      exportPdfBtn.disabled = true;
      return;
    }

    const headerRow = rows[0];
    const bodyRows = rows.slice(1);
    const previewBody = bodyRows.slice(0, MAX_PREVIEW_ROWS);

    const thead = document.createElement('thead');
    const headTr = document.createElement('tr');
    headerRow.forEach((cellText, colIdx) => {
      const th = document.createElement('th');
      th.textContent = cellText || `Column ${colIdx + 1}`;
      th.title = th.textContent;
      headTr.appendChild(th);
    });
    thead.appendChild(headTr);

    const tbody = document.createElement('tbody');
    previewBody.forEach((row) => {
      const tr = document.createElement('tr');
      row.forEach((cellText) => {
        const td = document.createElement('td');
        td.textContent = cellText;
        td.title = cellText;
        tr.appendChild(td);
      });
      tbody.appendChild(tr);
    });

    previewTable.append(thead, tbody);

    const totalCountNote =
      bodyRows.length > MAX_PREVIEW_ROWS
        ? ` (showing first ${MAX_PREVIEW_ROWS} of ${bodyRows.length} data rows)`
        : '';
    tablePreviewMeta.textContent = `Rows: ${rows.length} • Columns: ${maxCols}${totalCountNote}`;
    exportPdfBtn.disabled = false;
  }

  /**
   * Load selected Excel or CSV file locally using SheetJS.
   */
  async function loadSpreadsheetFile(files) {
    const file = files[0];
    if (!isSpreadsheetFile(file)) {
      showToast('Please select a valid .xlsx, .xls, or .csv file.', 'warning');
      return;
    }

    if (typeof window.XLSX === 'undefined') {
      showToast('Spreadsheet engine is still loading; please try again in a moment.', 'warning');
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let workbook;

      if (file.name.toLowerCase().endsWith('.csv')) {
        const text = new TextDecoder('utf-8').decode(bytes);
        workbook = window.XLSX.read(text, { type: 'string' });
      } else {
        workbook = window.XLSX.read(bytes, { type: 'array' });
      }

      if (!workbook.SheetNames || workbook.SheetNames.length === 0) {
        showToast('No readable worksheets were found in this file.', 'warning');
        return;
      }

      revokeResultUrl();
      state.workbook = workbook;
      state.fileName = file.name;

      spreadsheetFileName.textContent = file.name;
      spreadsheetFileSize.textContent = formatBytes(file.size);
      spreadsheetSheetCount.textContent = `${workbook.SheetNames.length} ${
        workbook.SheetNames.length === 1 ? 'sheet' : 'sheets'
      }`;

      sheetSelect.innerHTML = '';
      workbook.SheetNames.forEach((name) => {
        const opt = document.createElement('option');
        opt.value = name;
        opt.textContent = name;
        sheetSelect.appendChild(opt);
      });

      dropZone.hidden = true;
      excelWorkspace.hidden = false;
      loadActiveSheetPreview();
    } catch (error) {
      console.error('Spreadsheet load error:', error);
      showToast('Could not parse this spreadsheet file. Please verify it is valid.', 'warning');
    }
  }

  /**
   * Generate and download a clean paginated PDF table using jsPDF + AutoTable.
   */
  function exportSheetToPdf() {
    if (state.activeRows.length === 0) return;

    if (!window.jspdf || typeof window.jspdf.jsPDF !== 'function') {
      showToast('PDF generator is still loading; please try again in a moment.', 'warning');
      return;
    }

    exportPdfBtn.disabled = true;
    const prevText = exportPdfBtn.textContent;
    exportPdfBtn.textContent = 'Generating PDF...';

    try {
      const orientation = orientationSelect.value === 'portrait' ? 'portrait' : 'landscape';
      const fontSize = Math.max(7, Math.min(14, Number(fontSizeSelect.value) || 9));
      const format = paperSizeSelect.value === 'letter' ? 'letter' : 'a4';

      const { jsPDF } = window.jspdf;
      const doc = new jsPDF({ orientation, unit: 'pt', format });

      if (typeof doc.autoTable !== 'function') {
        throw new Error('AutoTable plugin failed to initialize.');
      }

      const headRow = state.activeRows[0].map((val, idx) => val || `Column ${idx + 1}`);
      const bodyRows = state.activeRows.slice(1);
      const sheetTitle = sheetSelect.value || 'Spreadsheet';
      const fileTitle = state.fileName.replace(/\.(xlsx|xls|csv)$/i, '') || 'spreadsheet';

      doc.autoTable({
        head: [headRow],
        body: bodyRows,
        startY: 46,
        margin: { top: 46, right: 28, bottom: 36, left: 28 },
        theme: 'grid',
        styles: {
          fontSize,
          cellPadding: 5,
          overflow: 'linebreak',
          textColor: [17, 24, 39],
          lineColor: [226, 232, 240],
          lineWidth: 0.6,
        },
        headStyles: {
          fillColor: [229, 50, 45],
          textColor: [255, 255, 255],
          fontStyle: 'bold',
          fontSize,
        },
        alternateRowStyles: {
          fillColor: [248, 250, 252],
        },
        didDrawPage: (data) => {
          const pageWidth = doc.internal.pageSize.getWidth();
          const pageHeight = doc.internal.pageSize.getHeight();

          doc.setFontSize(10);
          doc.setTextColor(55, 65, 81);
          doc.text(`${fileTitle} — ${sheetTitle}`, 28, 28);

          doc.setFontSize(8.5);
          doc.setTextColor(107, 114, 128);
          doc.text(`Page ${data.pageNumber}`, pageWidth - 28, pageHeight - 16, {
            align: 'right',
          });
        },
      });

      const pdfBlob = doc.output('blob');
      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(pdfBlob);
      state.resultFilename = `${fileTitle}.pdf`;

      triggerDownload(state.resultUrl, state.resultFilename);

      excelResultInfo.textContent = `Converted "${sheetTitle}" (${state.activeRows.length} rows) to PDF (${formatBytes(pdfBlob.size)}) successfully.`;
      excelResultBanner.hidden = false;
      showToast('Spreadsheet converted and downloaded as PDF!', 'success');
    } catch (error) {
      console.error('Excel to PDF error:', error);
      showToast('An error occurred while building the PDF file.', 'warning');
    } finally {
      exportPdfBtn.textContent = prevText;
      exportPdfBtn.disabled = state.activeRows.length === 0;
    }
  }

  sheetSelect.addEventListener('change', loadActiveSheetPreview);
  exportPdfBtn.addEventListener('click', exportSheetToPdf);

  downloadExcelPdfBtn.addEventListener('click', () => {
    if (state.resultUrl && state.resultFilename) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });

  changeFileBtn.addEventListener('click', () => {
    revokeResultUrl();
    state.workbook = null;
    state.fileName = '';
    state.activeRows = [];
    previewTable.innerHTML = '';
    sheetSelect.innerHTML = '';
    fileInput.value = '';
    excelResultBanner.hidden = true;
    excelWorkspace.hidden = true;
    dropZone.hidden = false;
  });

  setupDropZone({
    dropZone,
    fileInput,
    acceptedTypes: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
      'text/csv',
    ],
    acceptedExtensions: ['.xlsx', '.xls', '.csv'],
    onFiles: loadSpreadsheetFile,
    onInvalidFiles: () => {
      showToast('Only .xlsx, .xls, and .csv files are supported.', 'warning');
    },
  });
})();

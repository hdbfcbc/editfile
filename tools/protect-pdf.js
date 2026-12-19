/**
 * tools/protect-pdf.js
 * Client-side AES-256 PDF password protection using @cantoo/pdf-lib loaded dynamically via CDN ESM.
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
  const protectWorkspace = document.getElementById('protectWorkspace');
  const pdfFileName = document.getElementById('pdfFileName');
  const pdfFileSize = document.getElementById('pdfFileSize');
  const pdfPageCount = document.getElementById('pdfPageCount');
  const changeFileBtn = document.getElementById('changeFileBtn');
  const userPasswordInput = document.getElementById('userPasswordInput');
  const togglePasswordBtn = document.getElementById('togglePasswordBtn');
  const strengthBarFill = document.getElementById('strengthBarFill');
  const strengthLabel = document.getElementById('strengthLabel');
  const confirmPasswordInput = document.getElementById('confirmPasswordInput');
  const ownerPasswordInput = document.getElementById('ownerPasswordInput');
  const allowPrintingCheck = document.getElementById('allowPrintingCheck');
  const allowCopyingCheck = document.getElementById('allowCopyingCheck');
  const allowModifyingCheck = document.getElementById('allowModifyingCheck');
  const passwordFeedback = document.getElementById('passwordFeedback');
  const protectBtn = document.getElementById('protectBtn');
  const protectResultBanner = document.getElementById('protectResultBanner');
  const protectResultInfo = document.getElementById('protectResultInfo');
  const downloadProtectedBtn = document.getElementById('downloadProtectedBtn');

  let pdfLibModulePromise = null;

  // Tool state
  const state = {
    originalBytes: null,
    fileName: '',
    totalPages: 0,
    isEncrypting: false,
    resultUrl: null,
    resultFilename: '',
  };

  /**
   * Load @cantoo/pdf-lib dynamically via ESM CDN with fallback mirror.
   */
  async function loadEncryptedPdfLib() {
    if (pdfLibModulePromise) return pdfLibModulePromise;

    pdfLibModulePromise = (async () => {
      try {
        return await import('https://cdn.jsdelivr.net/npm/@cantoo/pdf-lib@2.11.1/+esm');
      } catch (_err1) {
        return await import('https://unpkg.com/@cantoo/pdf-lib@2.11.1?module');
      }
    })().catch((err) => {
      pdfLibModulePromise = null;
      throw err;
    });

    return pdfLibModulePromise;
  }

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
   * Evaluate password strength visually without enforcing rigid blocking rules.
   */
  function updateStrengthMeter(pw) {
    if (!pw) {
      strengthBarFill.style.width = '0%';
      strengthBarFill.className = 'strength-bar__fill';
      strengthLabel.textContent = 'Empty';
      return;
    }

    let score = 0;
    if (pw.length >= 6) score += 1;
    if (pw.length >= 10) score += 1;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) score += 1;
    if (/\d/.test(pw)) score += 1;
    if (/[^A-Za-z0-9]/.test(pw)) score += 1;

    if (score <= 1) {
      strengthBarFill.style.width = '25%';
      strengthBarFill.className = 'strength-bar__fill is-weak';
      strengthLabel.textContent = 'Weak';
    } else if (score === 2) {
      strengthBarFill.style.width = '50%';
      strengthBarFill.className = 'strength-bar__fill is-fair';
      strengthLabel.textContent = 'Fair';
    } else if (score === 3) {
      strengthBarFill.style.width = '75%';
      strengthBarFill.className = 'strength-bar__fill is-good';
      strengthLabel.textContent = 'Good';
    } else {
      strengthBarFill.style.width = '100%';
      strengthBarFill.className = 'strength-bar__fill is-strong';
      strengthLabel.textContent = 'Strong';
    }
  }

  /**
   * Validate open & confirm passwords and update Encrypt button readiness.
   */
  function validatePasswordForm() {
    const pw = userPasswordInput.value;
    const confirmPw = confirmPasswordInput.value;
    updateStrengthMeter(pw);

    if (!state.originalBytes) {
      protectBtn.disabled = true;
      return false;
    }

    if (!pw) {
      passwordFeedback.textContent = 'Enter a document open password to enable encryption.';
      passwordFeedback.className = 'range-feedback';
      protectBtn.disabled = true;
      return false;
    }

    if (!confirmPw) {
      passwordFeedback.textContent = 'Please confirm your password.';
      passwordFeedback.className = 'range-feedback';
      protectBtn.disabled = true;
      return false;
    }

    if (pw !== confirmPw) {
      passwordFeedback.textContent = 'Passwords do not match.';
      passwordFeedback.className = 'range-feedback range-feedback--error';
      protectBtn.disabled = true;
      return false;
    }

    passwordFeedback.textContent = 'Passwords match. Ready for AES-256 encryption.';
    passwordFeedback.className = 'range-feedback range-feedback--valid';
    protectBtn.disabled = state.isEncrypting;
    return true;
  }

  /**
   * Load uploaded PDF and verify it can be parsed cleanly before encrypting.
   */
  async function loadPdfFile(files) {
    const file = files[0];
    if (!isPdfFile(file)) {
      showToast('Please select a valid PDF file only.', 'warning');
      return;
    }

    try {
      const { PDFDocument } = await loadEncryptedPdfLib();
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      const pdfDoc = await PDFDocument.load(bytes);
      const total = pdfDoc.getPageCount();

      revokeResultUrl();
      state.originalBytes = bytes;
      state.fileName = file.name;
      state.totalPages = total;

      pdfFileName.textContent = file.name;
      pdfFileSize.textContent = formatBytes(file.size);
      pdfPageCount.textContent = `${total} ${total === 1 ? 'page' : 'pages'}`;
      userPasswordInput.value = '';
      confirmPasswordInput.value = '';
      ownerPasswordInput.value = '';
      protectResultBanner.hidden = true;

      dropZone.hidden = true;
      protectWorkspace.hidden = false;

      validatePasswordForm();
    } catch (error) {
      console.error('Protect PDF load error:', error);
      showToast(
        'Could not open this PDF. It may already be password-protected or corrupted.',
        'warning'
      );
    }
  }

  /**
   * Encrypt the loaded PDF using AES-256 and trigger immediate download.
   */
  async function encryptAndDownloadPdf() {
    if (!state.originalBytes || state.isEncrypting) return;
    if (!validatePasswordForm()) return;

    state.isEncrypting = true;
    protectBtn.disabled = true;
    const prevLabel = protectBtn.textContent;
    protectBtn.textContent = 'Encrypting PDF (AES-256)...';

    try {
      const { PDFDocument } = await loadEncryptedPdfLib();
      const pdfDoc = await PDFDocument.load(state.originalBytes);

      const userPassword = userPasswordInput.value;
      const ownerPassword = ownerPasswordInput.value || userPassword;

      await pdfDoc.encrypt({
        userPassword,
        ownerPassword,
        permissions: {
          printing: allowPrintingCheck.checked ? 'highResolution' : false,
          copying: allowCopyingCheck.checked,
          modifying: allowModifyingCheck.checked,
        },
      });

      const encryptedBytes = await pdfDoc.save({ useObjectStreams: false });
      const blob = new Blob([encryptedBytes], { type: 'application/pdf' });

      revokeResultUrl();
      state.resultUrl = URL.createObjectURL(blob);
      const baseName = state.fileName.replace(/\.pdf$/i, '') || 'document';
      state.resultFilename = `${baseName}-protected.pdf`;

      triggerDownload(state.resultUrl, state.resultFilename);

      protectResultInfo.textContent = `Protected PDF created with AES-256 encryption (${formatBytes(blob.size)}) successfully.`;
      protectResultBanner.hidden = false;
      showToast('PDF encrypted and downloaded successfully!', 'success');
    } catch (error) {
      console.error('Encrypt PDF error:', error);
      showToast('An error occurred while encrypting this PDF.', 'warning');
    } finally {
      state.isEncrypting = false;
      protectBtn.textContent = prevLabel;
      validatePasswordForm();
    }
  }

  togglePasswordBtn.addEventListener('click', () => {
    const isHidden = userPasswordInput.type === 'password';
    userPasswordInput.type = isHidden ? 'text' : 'password';
    confirmPasswordInput.type = isHidden ? 'text' : 'password';
    ownerPasswordInput.type = isHidden ? 'text' : 'password';
    togglePasswordBtn.textContent = isHidden ? 'Hide' : 'Show';
  });

  userPasswordInput.addEventListener('input', () => {
    protectResultBanner.hidden = true;
    validatePasswordForm();
  });

  confirmPasswordInput.addEventListener('input', () => {
    protectResultBanner.hidden = true;
    validatePasswordForm();
  });

  protectBtn.addEventListener('click', encryptAndDownloadPdf);

  downloadProtectedBtn.addEventListener('click', () => {
    if (state.resultUrl && state.resultFilename) {
      triggerDownload(state.resultUrl, state.resultFilename);
    }
  });

  changeFileBtn.addEventListener('click', () => {
    revokeResultUrl();
    state.originalBytes = null;
    state.totalPages = 0;
    userPasswordInput.value = '';
    confirmPasswordInput.value = '';
    ownerPasswordInput.value = '';
    fileInput.value = '';
    protectResultBanner.hidden = true;
    protectWorkspace.hidden = true;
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

  // Pre-warm encryption library quietly in the background
  loadEncryptedPdfLib().catch(() => {});
})();

/**
 * RadarShare Zero-Click Lossless Preview Engine
 *
 * Renders received Blobs directly from memory with zero compression:
 * - Images: full-res <img> with smooth wheel/button zoom and click-drag pan
 * - PDFs: PDF.js high-DPI <canvas> rendering from ArrayBuffer (with <iframe> fallback)
 * - Video / Audio: native HTML5 media players with automatic cleanup on close
 * - Text / Code / JSON / Markdown (< 2 MB): safe monospace <pre><code> preview
 * - Binary / Other: sleek integrity & metadata file card
 */

const PDFJS_SRC =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORKER_SRC =
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) {
      resolve();
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error(`Failed to load ${src}`));
    document.head.appendChild(s);
  });
}

const MAX_TEXT_PREVIEW_BYTES = 2 * 1024 * 1024; // 2 MB

const TEXT_EXTENSIONS = new Set([
  'txt', 'md', 'markdown', 'json', 'csv', 'tsv', 'js', 'mjs', 'cjs',
  'ts', 'tsx', 'jsx', 'html', 'htm', 'css', 'scss', 'less', 'xml',
  'yaml', 'yml', 'toml', 'ini', 'conf', 'cfg', 'log', 'sh', 'bash',
  'zsh', 'ps1', 'py', 'rb', 'rs', 'go', 'java', 'c', 'cpp', 'h',
  'hpp', 'cs', 'php', 'sql', 'env', 'gitignore', 'dockerfile',
]);

const TEXT_MIME_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/javascript',
  'application/x-javascript',
  'application/typescript',
  'application/xml',
  'application/xhtml+xml',
  'application/x-yaml',
  'application/yaml',
  'application/toml',
  'application/csv',
]);

const IMAGE_EXTENSIONS = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'svg', 'gif', 'avif', 'bmp', 'ico', 'tiff', 'tif',
]);

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'webm', 'ogg', 'ogv', 'mov', 'm4v',
]);

const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'ogg', 'oga', 'webm', 'm4a', 'aac', 'flac', 'opus',
]);

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  const formatted = exp === 0 ? String(bytes) : value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2);
  return `${formatted} ${units[exp]}`;
}

function getExtension(fileName) {
  if (!fileName || typeof fileName !== 'string') return '';
  const base = fileName.split(/[\\/]/).pop() || '';
  const idx = base.lastIndexOf('.');
  if (idx <= 0 || idx === base.length - 1) return '';
  return base.slice(idx + 1).toLowerCase();
}

function shortenHash(hash) {
  if (!hash || typeof hash !== 'string') return '';
  const clean = hash.trim();
  if (clean.length <= 16) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-8)}`;
}

function injectDefaultStyles() {
  if (typeof document === 'undefined') return;
  if (document.getElementById('radarshare-preview-engine-styles')) return;

  const style = document.createElement('style');
  style.id = 'radarshare-preview-engine-styles';
  style.textContent = `
    .pe-zoom-group {
      display: inline-flex;
      align-items: center;
      gap: 0.375rem;
    }
    .pe-zoom-btn {
      background: var(--surface-2, #18181b);
      color: var(--text, #fafafa);
      border: 1px solid var(--border, #27272a);
      border-radius: 6px;
      padding: 0.25rem 0.6rem;
      font-size: 0.8125rem;
      font-weight: 600;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .pe-zoom-btn:hover {
      background: var(--surface-hover, #27272a);
      border-color: var(--border-strong, #3f3f46);
    }
    .pe-zoom-label {
      min-width: 3.25rem;
      text-align: center;
      font-size: 0.8125rem;
      font-variant-numeric: tabular-nums;
      color: var(--text-secondary, #a1a1aa);
    }
    .pe-image-viewport {
      width: 100%;
      height: 100%;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      position: relative;
      user-select: none;
      touch-action: none;
    }
    .pe-image {
      max-width: 100%;
      max-height: 100%;
      object-fit: contain;
      transform-origin: center center;
      will-change: transform;
      cursor: grab;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.25);
      border-radius: 6px;
    }
    .pe-image.is-dragging {
      cursor: grabbing;
    }
    .pe-pdf-container {
      width: 100%;
      height: 100%;
      overflow: auto;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 1rem;
      padding: 1rem;
      box-sizing: border-box;
    }
    .pe-pdf-page {
      display: block;
      background: #ffffff;
      box-shadow: 0 6px 24px rgba(0, 0, 0, 0.2);
      border-radius: 4px;
      max-width: none;
    }
    .pe-pdf-status {
      font-size: 0.875rem;
      color: var(--text-secondary, #a1a1aa);
      padding: 0.5rem 0;
    }
    .pe-pdf-fallback {
      width: 100%;
      height: 100%;
      min-height: 70vh;
      border: none;
      border-radius: 6px;
      background: #ffffff;
    }
    .pe-video {
      max-width: 100%;
      max-height: 100%;
      border-radius: 8px;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.3);
      background: #000;
      outline: none;
    }
    .pe-audio-card,
    .pe-binary-card {
      width: min(460px, 92%);
      padding: 1.75rem;
      border-radius: 14px;
      background: var(--surface, #111113);
      border: 1px solid var(--border, #27272a);
      box-shadow: var(--shadow-lg, 0 16px 40px rgba(0, 0, 0, 0.25));
      display: flex;
      flex-direction: column;
      align-items: center;
      text-align: center;
      gap: 0.9rem;
      color: var(--text, #fafafa);
    }
    .pe-card-icon {
      width: 56px;
      height: 56px;
      border-radius: 14px;
      background: var(--accent-soft, rgba(37, 99, 235, 0.12));
      border: 1px solid var(--accent-border, rgba(37, 99, 235, 0.28));
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 1.4rem;
      font-weight: 700;
      color: var(--accent, #2563eb);
      letter-spacing: 0.04em;
    }
    .pe-card-title {
      font-size: 1.05rem;
      font-weight: 600;
      word-break: break-word;
      margin: 0;
    }
    .pe-card-meta {
      font-size: 0.8125rem;
      color: var(--text-secondary, #a1a1aa);
      display: flex;
      flex-direction: column;
      gap: 0.25rem;
    }
    .pe-audio-player {
      width: 100%;
      margin-top: 0.5rem;
    }
    .pe-hash-pill {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      padding: 0.25rem 0.65rem;
      border-radius: 999px;
      background: var(--green-soft, rgba(22, 163, 74, 0.12));
      border: 1px solid var(--green-border, rgba(22, 163, 74, 0.32));
      color: var(--green, #16a34a);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.75rem;
    }
    .pe-card-prompt {
      font-size: 0.875rem;
      color: var(--text-secondary, #a1a1aa);
      margin: 0.25rem 0 0;
    }
    .pe-card-save-btn {
      margin-top: 0.25rem;
      padding: 0.55rem 1.2rem;
      border-radius: 8px;
      border: none;
      background: var(--accent, #2563eb);
      color: var(--accent-text, #ffffff);
      font-weight: 600;
      font-size: 0.875rem;
      cursor: pointer;
    }
    .pe-card-save-btn:hover {
      opacity: 0.92;
    }
    .pe-code-wrap {
      width: 100%;
      height: 100%;
      display: flex;
      flex-direction: column;
      background: var(--surface, #111113);
      border: 1px solid var(--border, #27272a);
      border-radius: 10px;
      overflow: hidden;
      text-align: left;
    }
    .pe-code-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 0.5rem 0.9rem;
      background: var(--surface-2, #18181b);
      border-bottom: 1px solid var(--border, #27272a);
      font-size: 0.75rem;
      color: var(--text-secondary, #a1a1aa);
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    }
    .pe-code-pre {
      margin: 0;
      padding: 1rem 1.15rem;
      overflow: auto;
      flex: 1;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.84rem;
      line-height: 1.55;
      color: var(--text, #fafafa);
      tab-size: 2;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .pe-verified-badge {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      color: var(--green, #16a34a);
      font-weight: 600;
    }
  `;
  document.head.appendChild(style);
}

export class PreviewEngine {
  /**
   * @param {Object} elements
   * @param {HTMLElement} elements.modalEl
   * @param {HTMLElement} elements.stageEl
   * @param {HTMLElement} [elements.filenameEl]
   * @param {HTMLElement} [elements.filesizeEl]
   * @param {HTMLElement} [elements.sha256El]
   * @param {HTMLElement} [elements.senderEl]
   * @param {HTMLElement} [elements.saveBtnEl]
   * @param {HTMLElement} [elements.closeBtnEl]
   * @param {HTMLElement} [elements.zoomControlsEl]
   */
  constructor({
    modalEl,
    stageEl,
    filenameEl,
    filesizeEl,
    sha256El,
    senderEl,
    saveBtnEl,
    closeBtnEl,
    zoomControlsEl,
  }) {
    this.modalEl = modalEl;
    this.stageEl = stageEl;
    this.filenameEl = filenameEl || null;
    this.filesizeEl = filesizeEl || null;
    this.sha256El = sha256El || null;
    this.senderEl = senderEl || null;
    this.saveBtnEl = saveBtnEl || null;
    this.closeBtnEl = closeBtnEl || null;
    this.zoomControlsEl = zoomControlsEl || null;

    this.objectUrls = new Set();
    this.currentBlob = null;
    this.currentFileName = '';
    this.currentMimeType = '';
    this.currentSha256 = '';

    this._renderToken = 0;
    this._zoomState = {
      scale: 1,
      tx: 0,
      ty: 0,
      minScale: 0.25,
      maxScale: 8,
    };
    this._stageCleanupFns = [];

    injectDefaultStyles();
    this._bindEvents();
  }

  _bindEvents() {
    if (this.closeBtnEl) {
      this._onCloseClick = () => this.close();
      this.closeBtnEl.addEventListener('click', this._onCloseClick);
    }

    if (this.saveBtnEl) {
      this._onSaveClick = () => this.saveCurrentFile();
      this.saveBtnEl.addEventListener('click', this._onSaveClick);
    }

    this._onKeyDown = (event) => {
      if (event.key === 'Escape' && this.isOpen()) {
        event.preventDefault();
        this.close();
      }
    };
    document.addEventListener('keydown', this._onKeyDown);
  }

  isOpen() {
    if (!this.modalEl) return false;
    return !this.modalEl.hasAttribute('hidden') || this.modalEl.classList.contains('is-open');
  }

  _createObjectUrl(blob) {
    const url = URL.createObjectURL(blob);
    this.objectUrls.add(url);
    return url;
  }

  _revokeAllObjectUrls() {
    for (const url of this.objectUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore already-revoked URLs
      }
    }
    this.objectUrls.clear();
  }

  _cleanupStage() {
    this._renderToken += 1;

    while (this._stageCleanupFns.length > 0) {
      const fn = this._stageCleanupFns.pop();
      try {
        fn();
      } catch {
        // Ignore cleanup errors
      }
    }

    if (this.stageEl) {
      const mediaEls = this.stageEl.querySelectorAll('video, audio');
      mediaEls.forEach((media) => {
        try {
          media.pause();
          media.removeAttribute('src');
          media.load();
        } catch {
          // Ignore media teardown errors
        }
      });
      this.stageEl.innerHTML = '';
    }

    this._revokeAllObjectUrls();
    this._setZoomControlsVisible(false);
  }

  /**
   * Close the preview modal and release all Blob URLs and media resources.
   */
  close() {
    this._cleanupStage();

    this.currentBlob = null;
    this.currentFileName = '';
    this.currentMimeType = '';
    this.currentSha256 = '';

    if (this.modalEl) {
      this.modalEl.classList.remove('is-open');
      this.modalEl.setAttribute('hidden', '');
      this.modalEl.setAttribute('aria-hidden', 'true');
    }
  }

  /**
   * Trigger a lossless download of the current Blob via a temporary <a download>.
   */
  saveCurrentFile() {
    if (!this.currentBlob) return;
    const url = URL.createObjectURL(this.currentBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = this.currentFileName || 'radarshare-file';
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore
      }
    }, 1000);
  }

  /**
   * Immediately open the modal and render a lossless preview of the received Blob.
   */
  async openPreview({ blob, fileName, fileSize, mimeType, sha256, senderName }) {
    if (!blob) return;

    // Clean up any previous preview first
    this._cleanupStage();

    this.currentBlob = blob;
    this.currentFileName = fileName || 'Untitled';
    this.currentMimeType = mimeType || blob.type || 'application/octet-stream';
    this.currentSha256 = sha256 || '';

    const exactBytes = Number.isFinite(fileSize) ? fileSize : blob.size;

    // Zero-click auto-preview: immediately reveal modal
    if (this.modalEl) {
      this.modalEl.removeAttribute('hidden');
      this.modalEl.setAttribute('aria-hidden', 'false');
      this.modalEl.classList.add('is-open');
    }

    // Populate metadata elements
    if (this.filenameEl) {
      this.filenameEl.textContent = this.currentFileName;
      this.filenameEl.title = this.currentFileName;
    }

    if (this.filesizeEl) {
      this.filesizeEl.textContent = `${formatBytes(exactBytes)} (${exactBytes.toLocaleString()} bytes)`;
    }

    if (this.sha256El) {
      this.sha256El.innerHTML = '';
      if (this.currentSha256) {
        this.sha256El.title = this.currentSha256;
        const hashText = document.createTextNode(`${shortenHash(this.currentSha256)} `);
        const badge = document.createElement('span');
        badge.className = 'pe-verified-badge';
        badge.textContent = '✓ Verified';
        this.sha256El.appendChild(hashText);
        this.sha256El.appendChild(badge);
      } else {
        this.sha256El.removeAttribute('title');
        this.sha256El.textContent = '—';
      }
    }

    if (this.senderEl) {
      this.senderEl.textContent = senderName ? `From ${senderName}` : 'Unknown sender';
    }

    const kind = this._detectFileCategory(this.currentMimeType, this.currentFileName, exactBytes);
    const renderToken = this._renderToken;

    switch (kind) {
      case 'image':
        this._renderImage(blob);
        break;
      case 'pdf':
        await this._renderPdf(blob, renderToken);
        break;
      case 'video':
        this._renderVideo(blob);
        break;
      case 'audio':
        this._renderAudio(blob, exactBytes);
        break;
      case 'text':
        await this._renderText(blob, exactBytes, renderToken);
        break;
      default:
        this._renderBinaryCard(exactBytes);
        break;
    }
  }

  _detectFileCategory(mimeType, fileName, byteSize) {
    const mime = (mimeType || '').toLowerCase().split(';')[0].trim();
    const ext = getExtension(fileName);

    if (mime.startsWith('image/') || IMAGE_EXTENSIONS.has(ext)) {
      return 'image';
    }
    if (mime === 'application/pdf' || ext === 'pdf') {
      return 'pdf';
    }
    if (mime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext)) {
      return 'video';
    }
    if (mime.startsWith('audio/') || AUDIO_EXTENSIONS.has(ext)) {
      return 'audio';
    }
    if (
      byteSize <= MAX_TEXT_PREVIEW_BYTES &&
      (mime.startsWith('text/') || TEXT_MIME_TYPES.has(mime) || TEXT_EXTENSIONS.has(ext))
    ) {
      return 'text';
    }
    return 'binary';
  }

  _setZoomControlsVisible(visible) {
    if (!this.zoomControlsEl) return;
    if (visible) {
      this.zoomControlsEl.removeAttribute('hidden');
      this.zoomControlsEl.style.display = '';
    } else {
      this.zoomControlsEl.setAttribute('hidden', '');
      this.zoomControlsEl.style.display = 'none';
    }
  }

  _setupZoomControls({ onZoomIn, onZoomOut, onReset, initialScale = 1 }) {
    if (!this.zoomControlsEl) return null;

    this._setZoomControlsVisible(true);

    // Check if host HTML already provides buttons inside zoomControlsEl
    let inBtn = this.zoomControlsEl.querySelector('[data-zoom="in"], .zoom-in');
    let outBtn = this.zoomControlsEl.querySelector('[data-zoom="out"], .zoom-out');
    let resetBtn = this.zoomControlsEl.querySelector('[data-zoom="reset"], .zoom-reset');
    let labelEl = this.zoomControlsEl.querySelector('[data-zoom="label"], .zoom-label');

    if (!inBtn && !outBtn && !resetBtn) {
      this.zoomControlsEl.innerHTML = '';
      const group = document.createElement('div');
      group.className = 'pe-zoom-group';

      outBtn = document.createElement('button');
      outBtn.type = 'button';
      outBtn.className = 'pe-zoom-btn';
      outBtn.dataset.zoom = 'out';
      outBtn.textContent = '−';
      outBtn.title = 'Zoom out';

      labelEl = document.createElement('span');
      labelEl.className = 'pe-zoom-label';
      labelEl.dataset.zoom = 'label';

      inBtn = document.createElement('button');
      inBtn.type = 'button';
      inBtn.className = 'pe-zoom-btn';
      inBtn.dataset.zoom = 'in';
      inBtn.textContent = '+';
      inBtn.title = 'Zoom in';

      resetBtn = document.createElement('button');
      resetBtn.type = 'button';
      resetBtn.className = 'pe-zoom-btn';
      resetBtn.dataset.zoom = 'reset';
      resetBtn.textContent = 'Reset';
      resetBtn.title = 'Reset zoom';

      group.append(outBtn, labelEl, inBtn, resetBtn);
      this.zoomControlsEl.appendChild(group);
    }

    const updateLabel = (scale) => {
      if (labelEl) {
        labelEl.textContent = `${Math.round(scale * 100)}%`;
      }
    };
    updateLabel(initialScale);

    const handleIn = () => onZoomIn();
    const handleOut = () => onZoomOut();
    const handleReset = () => onReset();

    if (inBtn) inBtn.addEventListener('click', handleIn);
    if (outBtn) outBtn.addEventListener('click', handleOut);
    if (resetBtn) resetBtn.addEventListener('click', handleReset);

    this._stageCleanupFns.push(() => {
      if (inBtn) inBtn.removeEventListener('click', handleIn);
      if (outBtn) outBtn.removeEventListener('click', handleOut);
      if (resetBtn) resetBtn.removeEventListener('click', handleReset);
    });

    return { updateLabel };
  }

  _renderImage(blob) {
    if (!this.stageEl) return;

    const url = this._createObjectUrl(blob);
    const viewport = document.createElement('div');
    viewport.className = 'pe-image-viewport';

    const img = document.createElement('img');
    img.className = 'pe-image';
    img.src = url;
    img.alt = this.currentFileName;
    img.draggable = false;

    viewport.appendChild(img);
    this.stageEl.appendChild(viewport);

    const state = {
      scale: 1,
      tx: 0,
      ty: 0,
      minScale: 0.25,
      maxScale: 8,
      dragging: false,
      startX: 0,
      startY: 0,
      originTx: 0,
      originTy: 0,
    };

    let zoomUi = null;

    const applyTransform = () => {
      img.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
      if (zoomUi) zoomUi.updateLabel(state.scale);
    };

    const setScale = (nextScale) => {
      state.scale = Math.min(state.maxScale, Math.max(state.minScale, nextScale));
      if (state.scale <= 1) {
        state.tx = 0;
        state.ty = 0;
      }
      applyTransform();
    };

    const resetTransform = () => {
      state.scale = 1;
      state.tx = 0;
      state.ty = 0;
      applyTransform();
    };

    zoomUi = this._setupZoomControls({
      initialScale: 1,
      onZoomIn: () => setScale(state.scale * 1.25),
      onZoomOut: () => setScale(state.scale / 1.25),
      onReset: resetTransform,
    });

    const onWheel = (event) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
      setScale(state.scale * factor);
    };

    const onPointerDown = (event) => {
      if (event.button !== 0) return;
      state.dragging = true;
      state.startX = event.clientX;
      state.startY = event.clientY;
      state.originTx = state.tx;
      state.originTy = state.ty;
      img.classList.add('is-dragging');
      try {
        viewport.setPointerCapture(event.pointerId);
      } catch {
        // Ignore if pointer capture is unavailable
      }
    };

    const onPointerMove = (event) => {
      if (!state.dragging) return;
      state.tx = state.originTx + (event.clientX - state.startX);
      state.ty = state.originTy + (event.clientY - state.startY);
      applyTransform();
    };

    const onPointerUp = (event) => {
      if (!state.dragging) return;
      state.dragging = false;
      img.classList.remove('is-dragging');
      try {
        viewport.releasePointerCapture(event.pointerId);
      } catch {
        // Ignore
      }
    };

    const onDoubleClick = () => {
      if (state.scale > 1.05) {
        resetTransform();
      } else {
        setScale(2);
      }
    };

    viewport.addEventListener('wheel', onWheel, { passive: false });
    viewport.addEventListener('pointerdown', onPointerDown);
    viewport.addEventListener('pointermove', onPointerMove);
    viewport.addEventListener('pointerup', onPointerUp);
    viewport.addEventListener('pointercancel', onPointerUp);
    viewport.addEventListener('dblclick', onDoubleClick);

    this._stageCleanupFns.push(() => {
      viewport.removeEventListener('wheel', onWheel);
      viewport.removeEventListener('pointerdown', onPointerDown);
      viewport.removeEventListener('pointermove', onPointerMove);
      viewport.removeEventListener('pointerup', onPointerUp);
      viewport.removeEventListener('pointercancel', onPointerUp);
      viewport.removeEventListener('dblclick', onDoubleClick);
    });
  }

  async _renderPdf(blob, renderToken) {
    if (!this.stageEl) return;

    if (typeof window !== 'undefined' && !window.pdfjsLib) {
      const loadingNotice = document.createElement('div');
      loadingNotice.className = 'pe-pdf-status';
      loadingNotice.textContent = 'Loading PDF viewer…';
      this.stageEl.appendChild(loadingNotice);
      try {
        await loadScriptOnce(PDFJS_SRC);
      } catch {
        // Fall back to iframe below
      }
      loadingNotice.remove();
      if (renderToken !== this._renderToken) return;
    }

    const pdfjsLib = typeof window !== 'undefined' ? window.pdfjsLib : null;

    if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') {
      this._renderPdfFallback(blob);
      return;
    }

    try {
      if (pdfjsLib.GlobalWorkerOptions) {
        pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_SRC;
      }

      const arrayBuffer = await blob.arrayBuffer();
      if (renderToken !== this._renderToken) return;

      const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
      const pdfDoc = await loadingTask.promise;
      if (renderToken !== this._renderToken) {
        pdfDoc.destroy?.();
        return;
      }

      this._stageCleanupFns.push(() => {
        try {
          pdfDoc.destroy?.();
        } catch {
          // Ignore
        }
      });

      const container = document.createElement('div');
      container.className = 'pe-pdf-container';
      this.stageEl.appendChild(container);

      let pdfScale = 1.0;
      let pageRenderGeneration = 0;

      const renderAllPages = async (scale) => {
        const gen = ++pageRenderGeneration;
        container.innerHTML = '';

        const statusEl = document.createElement('div');
        statusEl.className = 'pe-pdf-status';
        statusEl.textContent = `Rendering ${pdfDoc.numPages} page${pdfDoc.numPages === 1 ? '' : 's'}…`;
        container.appendChild(statusEl);

        const dpr = Math.max(window.devicePixelRatio || 1, 2);

        for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum += 1) {
          if (renderToken !== this._renderToken || gen !== pageRenderGeneration) return;

          const page = await pdfDoc.getPage(pageNum);
          if (renderToken !== this._renderToken || gen !== pageRenderGeneration) return;

          // Fit-to-stage width at 1.0x, scaled by user zoom, preserving exact aspect ratio
          const baseViewport = page.getViewport({ scale: 1 });
          const containerWidth = Math.max((container.clientWidth || 820) - 32, 320);
          const fitScale = Math.min(containerWidth / baseViewport.width, 2.0);
          const cssScale = fitScale * scale;
          const viewport = page.getViewport({ scale: cssScale * dpr });

          const canvas = document.createElement('canvas');
          canvas.className = 'pe-pdf-page';
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
          canvas.style.height = 'auto';

          container.appendChild(canvas);

          const ctx = canvas.getContext('2d');
          await page.render({ canvasContext: ctx, viewport }).promise;
        }

        if (statusEl.parentNode === container) {
          statusEl.remove();
        }
      };

      let zoomUi = null;
      const updatePdfZoom = (nextScale) => {
        pdfScale = Math.min(3.5, Math.max(0.5, nextScale));
        if (zoomUi) zoomUi.updateLabel(pdfScale);
        renderAllPages(pdfScale);
      };

      zoomUi = this._setupZoomControls({
        initialScale: pdfScale,
        onZoomIn: () => updatePdfZoom(pdfScale + 0.25),
        onZoomOut: () => updatePdfZoom(pdfScale - 0.25),
        onReset: () => updatePdfZoom(1.0),
      });

      await renderAllPages(pdfScale);
    } catch {
      if (renderToken !== this._renderToken) return;
      this.stageEl.innerHTML = '';
      this._setZoomControlsVisible(false);
      this._renderPdfFallback(blob);
    }
  }

  _renderPdfFallback(blob) {
    if (!this.stageEl) return;
    const url = this._createObjectUrl(blob);
    const iframe = document.createElement('iframe');
    iframe.className = 'pe-pdf-fallback';
    iframe.src = url;
    iframe.title = this.currentFileName;
    this.stageEl.appendChild(iframe);
  }

  _renderVideo(blob) {
    if (!this.stageEl) return;
    const url = this._createObjectUrl(blob);
    const video = document.createElement('video');
    video.className = 'pe-video';
    video.controls = true;
    video.autoplay = true;
    video.playsInline = true;
    video.src = url;
    this.stageEl.appendChild(video);
  }

  _renderAudio(blob, exactBytes) {
    if (!this.stageEl) return;
    const url = this._createObjectUrl(blob);
    const ext = getExtension(this.currentFileName).toUpperCase() || 'AUDIO';

    const card = document.createElement('div');
    card.className = 'pe-audio-card';

    const icon = document.createElement('div');
    icon.className = 'pe-card-icon';
    icon.textContent = '♪';

    const title = document.createElement('h3');
    title.className = 'pe-card-title';
    title.textContent = this.currentFileName;

    const meta = document.createElement('div');
    meta.className = 'pe-card-meta';
    meta.textContent = `${ext} • ${formatBytes(exactBytes)} • ${this.currentMimeType}`;

    const audio = document.createElement('audio');
    audio.className = 'pe-audio-player';
    audio.controls = true;
    audio.autoplay = true;
    audio.src = url;

    card.append(icon, title, meta, audio);
    this.stageEl.appendChild(card);
  }

  async _renderText(blob, exactBytes, renderToken) {
    if (!this.stageEl) return;

    const text = await blob.text();
    if (renderToken !== this._renderToken) return;

    const ext = getExtension(this.currentFileName).toUpperCase() || 'TEXT';
    const lineCount = text.length === 0 ? 0 : text.split(/\r\n|\r|\n/).length;

    const wrap = document.createElement('div');
    wrap.className = 'pe-code-wrap';

    const header = document.createElement('div');
    header.className = 'pe-code-header';

    const leftMeta = document.createElement('span');
    leftMeta.textContent = `${ext} • ${lineCount.toLocaleString()} lines`;

    const rightMeta = document.createElement('span');
    rightMeta.textContent = `${formatBytes(exactBytes)}`;

    header.append(leftMeta, rightMeta);

    const pre = document.createElement('pre');
    pre.className = 'pe-code-pre';

    const code = document.createElement('code');
    code.textContent = text;
    pre.appendChild(code);

    wrap.append(header, pre);
    this.stageEl.appendChild(wrap);
  }

  _renderBinaryCard(exactBytes) {
    if (!this.stageEl) return;

    const ext = getExtension(this.currentFileName).toUpperCase() || 'BIN';

    const card = document.createElement('div');
    card.className = 'pe-binary-card';

    const badge = document.createElement('div');
    badge.className = 'pe-card-icon';
    badge.textContent = ext.slice(0, 5);

    const title = document.createElement('h3');
    title.className = 'pe-card-title';
    title.textContent = this.currentFileName;

    const meta = document.createElement('div');
    meta.className = 'pe-card-meta';

    const sizeLine = document.createElement('span');
    sizeLine.textContent = `${formatBytes(exactBytes)} (${exactBytes.toLocaleString()} bytes)`;

    const mimeLine = document.createElement('span');
    mimeLine.textContent = `MIME: ${this.currentMimeType}`;

    meta.append(sizeLine, mimeLine);
    card.append(badge, title, meta);

    if (this.currentSha256) {
      const hashPill = document.createElement('div');
      hashPill.className = 'pe-hash-pill';
      hashPill.title = this.currentSha256;
      hashPill.textContent = `SHA-256: ${shortenHash(this.currentSha256)} ✓`;
      card.appendChild(hashPill);
    }

    const prompt = document.createElement('p');
    prompt.className = 'pe-card-prompt';
    prompt.textContent = 'Preview unavailable for this binary format. Use "Save to Device" to open locally.';

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'pe-card-save-btn';
    saveBtn.textContent = 'Save to Device';
    const onCardSave = () => this.saveCurrentFile();
    saveBtn.addEventListener('click', onCardSave);
    this._stageCleanupFns.push(() => saveBtn.removeEventListener('click', onCardSave));

    card.append(prompt, saveBtn);
    this.stageEl.appendChild(card);
  }
}

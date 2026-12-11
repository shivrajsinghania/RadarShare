/**
 * RadarShare — Air-Gapped Optical Light-Beam Fallback
 *
 * Transfers files over an air gap by encoding them into indexed, CRC32-verified
 * QR code frames looped on screen (Sender) and scanned via camera using native
 * BarcodeDetector with automatic jsQR fallback (Receiver).
 */

const PACKET_PREFIX = 'RS';
const DEFAULT_FPS = 8;
const DEFAULT_CHUNK_SIZE = 220;
const QUIET_ZONE_MODULES = 4;
const QRCODE_CDN = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';
const JSQR_CDN = 'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.min.js';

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

// Precompute IEEE 802.3 CRC32 lookup table
const CRC32_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[i] = c >>> 0;
    }
    return table;
})();

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function computeCrc32Hex(str) {
    const bytes = textEncoder.encode(str);
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return ((crc ^ 0xffffffff) >>> 0).toString(16).padStart(8, '0');
}

function uint8ToBase64(bytes) {
    const CHUNK = 0x8000;
    const parts = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
        const slice = bytes.subarray(i, i + CHUNK);
        parts.push(String.fromCharCode.apply(null, slice));
    }
    return btoa(parts.join(''));
}

function base64ToUint8(b64) {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

async function computeSha256Hex(bytes) {
    if (!globalThis.crypto?.subtle) {
        return '';
    }
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    const arr = new Uint8Array(digest);
    let hex = '';
    for (let i = 0; i < arr.length; i++) {
        hex += arr[i].toString(16).padStart(2, '0');
    }
    return hex;
}

function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const val = bytes / Math.pow(1024, idx);
    return `${val < 10 && idx > 0 ? val.toFixed(1) : Math.round(val)} ${units[idx]}`;
}

function generateTransferId() {
    return Math.random().toString(36).slice(2, 8).toUpperCase();
}

export class OpticalBeam {
    constructor({ elements = {}, onFileReconstructed, onToast } = {}) {
        this.el = elements;
        this.onFileReconstructed = typeof onFileReconstructed === 'function' ? onFileReconstructed : () => {};
        this.onToast = typeof onToast === 'function' ? onToast : () => {};

        // Sender state
        this.senderFile = null;
        this.senderBase64 = '';
        this.packets = [];
        this.transferId = '';
        this.fps = Number(this.el.fpsSlider?.value) || DEFAULT_FPS;
        this.chunkSize = Number(this.el.chunkSlider?.value) || DEFAULT_CHUNK_SIZE;
        this.isSending = false;
        this._sendRafId = null;
        this._sendFrameIdx = 0;
        this._lastFrameTime = 0;

        // Receiver state
        this.isScanning = false;
        this._stream = null;
        this._scanRafId = null;
        this._detecting = false;
        this._barcodeDetector = null;
        this._reconstructing = false;

        this.rxTransferId = null;
        this.rxHeader = null;
        this.rxTotal = 0;
        this.rxChunks = new Map();
        this._gridTiles = [];

        // Preserve initial unit formatting if present in DOM
        this._fpsHasUnit = /fps/i.test(this.el.fpsValue?.textContent || '');
        this._chunkHasUnit = /char|byte|b/i.test(this.el.chunkValue?.textContent || '');

        this._initBarcodeDetector();
        this._bindEvents();
        this._syncSliderLabels();
        this._updateSenderButtons();
        this._updateCameraButtons();
        this._initialized = true;
    }

    init() {
        // Already initialized in constructor; kept for explicit lifecycle calls
        return this;
    }

    _initBarcodeDetector() {
        if ('BarcodeDetector' in window) {
            try {
                this._barcodeDetector = new window.BarcodeDetector({ formats: ['qr_code'] });
            } catch {
                this._barcodeDetector = null;
            }
        }
    }

    _bindEvents() {
        // Mode switching
        this.el.modeSendBtn?.addEventListener('click', () => this.setMode('send'));
        this.el.modeRecvBtn?.addEventListener('click', () => this.setMode('recv'));

        // File selection & drag-and-drop
        this.el.dropBtn?.addEventListener('click', () => this.el.fileInput?.click());
        this.el.fileInput?.addEventListener('change', (e) => {
            const file = e.target?.files?.[0];
            if (file) {
                this.setSenderFile(file);
            }
        });

        if (this.el.dropBtn) {
            this.el.dropBtn.addEventListener('dragover', (e) => {
                e.preventDefault();
                this.el.dropBtn.classList.add('drag-over');
            });
            this.el.dropBtn.addEventListener('dragleave', () => {
                this.el.dropBtn.classList.remove('drag-over');
            });
            this.el.dropBtn.addEventListener('drop', (e) => {
                e.preventDefault();
                this.el.dropBtn.classList.remove('drag-over');
                const file = e.dataTransfer?.files?.[0];
                if (file) {
                    this.setSenderFile(file);
                }
            });
        }

        // Sliders
        this.el.fpsSlider?.addEventListener('input', (e) => {
            this.fps = Math.max(1, Number(e.target.value) || DEFAULT_FPS);
            this._syncSliderLabels();
            if (this.isSending && this.el.sendStatus) {
                const total = this.packets.length;
                const current = ((this._sendFrameIdx - 1 + total) % total) + 1;
                this.el.sendStatus.textContent = `Packet ${current} / ${total} • Looping at ${this.fps} FPS`;
            }
        });

        this.el.chunkSlider?.addEventListener('input', (e) => {
            this.chunkSize = Math.max(40, Number(e.target.value) || DEFAULT_CHUNK_SIZE);
            this._syncSliderLabels();
            if (this.senderFile) {
                this._rebuildSenderPackets();
            }
        });

        // Sender controls
        this.el.startBtn?.addEventListener('click', () => this.startSending());
        this.el.stopBtn?.addEventListener('click', () => this.stopSending());

        // Receiver controls
        this.el.camStartBtn?.addEventListener('click', () => this.startCamera());
        this.el.camStopBtn?.addEventListener('click', () => this.stopCamera());
    }

    _syncSliderLabels() {
        if (this.el.fpsValue) {
            this.el.fpsValue.textContent = this._fpsHasUnit ? `${this.fps} FPS` : `${this.fps}`;
        }
        if (this.el.chunkValue) {
            this.el.chunkValue.textContent = this._chunkHasUnit ? `${this.chunkSize} chars` : `${this.chunkSize}`;
        }
    }

    setMode(mode) {
        const isSend = mode === 'send';
        if (isSend) {
            this.stopCamera();
        } else {
            this.stopSending();
        }

        this.el.senderView?.classList.toggle('hidden', !isSend);
        this.el.receiverView?.classList.toggle('hidden', isSend);
        this.el.modeSendBtn?.classList.toggle('active', isSend);
        this.el.modeRecvBtn?.classList.toggle('active', !isSend);
        this.el.modeSendBtn?.setAttribute('aria-pressed', String(isSend));
        this.el.modeRecvBtn?.setAttribute('aria-pressed', String(!isSend));
    }

    async setSenderFile(file) {
        if (!file) return;

        this.stopSending();
        this.senderFile = file;

        if (file.size > 256 * 1024) {
            this.onToast(
                `Large file (${formatBytes(file.size)}) selected for optical beam — transfer may take several minutes.`,
                'warning'
            );
        }

        try {
            const buffer = await file.arrayBuffer();
            const bytes = new Uint8Array(buffer);
            this.senderBase64 = uint8ToBase64(bytes);
            this.transferId = generateTransferId();
            this._rebuildSenderPackets();
        } catch (err) {
            this.onToast(`Failed to read file: ${err.message}`, 'error');
        }
    }

    _rebuildSenderPackets() {
        if (!this.senderFile) return;

        const b64 = this.senderBase64;
        const chunks = [];
        if (b64.length === 0) {
            chunks.push('');
        } else {
            for (let i = 0; i < b64.length; i += this.chunkSize) {
                chunks.push(b64.slice(i, i + this.chunkSize));
            }
        }

        const total = chunks.length;
        const tid = this.transferId || generateTransferId();
        const meta = {
            t: tid,
            n: this.senderFile.name,
            m: this.senderFile.type || 'application/octet-stream',
            s: this.senderFile.size,
            c: total
        };

        const metaJsonBytes = textEncoder.encode(JSON.stringify(meta));
        const b64Meta = uint8ToBase64(metaJsonBytes);
        const headerCore = `${tid}|H|${total}|${b64Meta}`;
        const headerCrc = computeCrc32Hex(headerCore);
        const headerPacket = `${PACKET_PREFIX}|${tid}|H|${total}|${headerCrc}|${b64Meta}`;

        const packetList = [headerPacket];
        for (let i = 0; i < total; i++) {
            const chunk = chunks[i];
            const core = `${tid}|${i}|${total}|${chunk}`;
            const crc = computeCrc32Hex(core);
            packetList.push(`${PACKET_PREFIX}|${tid}|${i}|${total}|${crc}|${chunk}`);
        }

        this.packets = packetList;
        this._sendFrameIdx = 0;

        if (this.el.fileInfo) {
            this.el.fileInfo.textContent = `${this.senderFile.name} (${formatBytes(this.senderFile.size)}) • ${total} data packets + 1 header`;
        }

        this._updateSenderButtons();

        // Render initial header frame as a preview
        if (this.packets.length > 0) {
            this._renderQrToCanvas(this.packets[0]);
            if (this.el.sendStatus && !this.isSending) {
                this.el.sendStatus.textContent = `Ready • ${this.packets.length} QR frames (${total} data + header)`;
            }
        }
    }

    async _renderQrToCanvas(text) {
        const canvas = this.el.canvas;
        if (!canvas) return;

        if (typeof window.qrcode !== 'function') {
            try {
                await loadScriptOnce(QRCODE_CDN);
            } catch {
                this.onToast('QR encoder could not be loaded offline.', 'error');
                return;
            }
        }

        if (typeof window.qrcode !== 'function') return;

        try {
            const qr = window.qrcode(0, 'L');
            qr.addData(text);
            qr.make();

            if (!canvas.width || !canvas.height) {
                canvas.width = 320;
                canvas.height = 320;
            }

            const ctx = canvas.getContext('2d');
            if (!ctx) return;

            ctx.imageSmoothingEnabled = false;
            const size = Math.min(canvas.width, canvas.height);

            // Crisp pure-white background
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            const moduleCount = qr.getModuleCount();
            const totalModules = moduleCount + QUIET_ZONE_MODULES * 2;
            const cellSize = Math.max(1, Math.floor(size / totalModules));
            const qrPixelSize = cellSize * totalModules;
            const offsetX = Math.floor((canvas.width - qrPixelSize) / 2);
            const offsetY = Math.floor((canvas.height - qrPixelSize) / 2);

            ctx.fillStyle = '#000000';
            for (let row = 0; row < moduleCount; row++) {
                for (let col = 0; col < moduleCount; col++) {
                    if (qr.isDark(row, col)) {
                        ctx.fillRect(
                            offsetX + (col + QUIET_ZONE_MODULES) * cellSize,
                            offsetY + (row + QUIET_ZONE_MODULES) * cellSize,
                            cellSize,
                            cellSize
                        );
                    }
                }
            }
        } catch (err) {
            this.onToast(`QR render error: ${err.message}`, 'error');
            this.stopSending();
        }
    }

    async startSending() {
        if (!this.packets.length) {
            this.onToast('Select a file first before starting the optical beam.', 'warning');
            return;
        }
        if (this.isSending) return;

        if (typeof window.qrcode !== 'function') {
            try {
                if (this.el.sendStatus) this.el.sendStatus.textContent = 'Loading QR encoder…';
                await loadScriptOnce(QRCODE_CDN);
            } catch (err) {
                this.onToast('Could not load QR encoder offline.', 'error');
                return;
            }
        }

        this.isSending = true;
        this._lastFrameTime = 0;
        this._updateSenderButtons();

        const tick = (now) => {
            if (!this.isSending) return;

            const intervalMs = 1000 / Math.max(1, this.fps);
            if (!this._lastFrameTime || now - this._lastFrameTime >= intervalMs) {
                this._lastFrameTime = now;
                const total = this.packets.length;
                const idx = this._sendFrameIdx % total;
                this._renderQrToCanvas(this.packets[idx]);

                if (this.el.sendStatus) {
                    this.el.sendStatus.textContent = `Packet ${idx + 1} / ${total} • Looping at ${this.fps} FPS`;
                }
                this._sendFrameIdx = (idx + 1) % total;
            }

            this._sendRafId = requestAnimationFrame(tick);
        };

        this._sendRafId = requestAnimationFrame(tick);
    }

    stopSending() {
        this.isSending = false;
        if (this._sendRafId !== null) {
            cancelAnimationFrame(this._sendRafId);
            this._sendRafId = null;
        }
        this._updateSenderButtons();
        if (this.el.sendStatus && this.packets.length) {
            this.el.sendStatus.textContent = `Paused • ${this.packets.length} QR frames ready`;
        }
    }

    _updateSenderButtons() {
        if (this.el.startBtn) {
            this.el.startBtn.disabled = this.isSending || this.packets.length === 0;
        }
        if (this.el.stopBtn) {
            this.el.stopBtn.disabled = !this.isSending;
        }
    }

    // ==================== RECEIVER MODE ====================

    async startCamera() {
        if (this.isScanning) return;

        if (!navigator.mediaDevices?.getUserMedia) {
            this.onToast('Camera access is not supported in this browser.', 'error');
            return;
        }

        if (!this._barcodeDetector && typeof window.jsQR !== 'function') {
            try {
                if (this.el.recvStatus) this.el.recvStatus.textContent = 'Loading QR scanner…';
                await loadScriptOnce(JSQR_CDN);
            } catch {
                // Handled below
            }
        }

        if (!this._barcodeDetector && typeof window.jsQR !== 'function') {
            this.onToast('No QR decoder available (BarcodeDetector unsupported and jsQR missing).', 'error');
            return;
        }

        try {
            this._resetReceiverState();
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: 'environment',
                    width: { ideal: 1280 },
                    height: { ideal: 720 }
                },
                audio: false
            });

            this._stream = stream;
            if (this.el.video) {
                this.el.video.srcObject = stream;
                this.el.video.playsInline = true;
                this.el.video.muted = true;
                await this.el.video.play();
            }

            this.isScanning = true;
            this._updateCameraButtons();
            if (this.el.recvStatus) {
                this.el.recvStatus.textContent = 'Scanning for optical beam…';
            }

            const scanLoop = () => {
                if (!this.isScanning) return;
                this._scanVideoFrame();
                this._scanRafId = requestAnimationFrame(scanLoop);
            };
            this._scanRafId = requestAnimationFrame(scanLoop);
        } catch (err) {
            this.stopCamera();
            this.onToast(`Camera error: ${err.message}`, 'error');
        }
    }

    stopCamera() {
        this.isScanning = false;
        this._detecting = false;

        if (this._scanRafId !== null) {
            cancelAnimationFrame(this._scanRafId);
            this._scanRafId = null;
        }

        if (this._stream) {
            for (const track of this._stream.getTracks()) {
                track.stop();
            }
            this._stream = null;
        }

        if (this.el.video) {
            this.el.video.srcObject = null;
        }

        this._updateCameraButtons();
    }

    _updateCameraButtons() {
        if (this.el.camStartBtn) {
            this.el.camStartBtn.disabled = this.isScanning;
        }
        if (this.el.camStopBtn) {
            this.el.camStopBtn.disabled = !this.isScanning;
        }
    }

    _scanVideoFrame() {
        const video = this.el.video;
        if (!video || video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
            return;
        }

        if (this._barcodeDetector) {
            if (this._detecting) return;
            this._detecting = true;
            this._barcodeDetector
                .detect(video)
                .then((codes) => {
                    if (!this.isScanning) return;
                    for (const code of codes) {
                        if (code.rawValue) {
                            this._handleScannedText(code.rawValue);
                        }
                    }
                })
                .catch(() => {
                    // Fallback to jsQR if BarcodeDetector fails at runtime
                    this._barcodeDetector = null;
                    this._scanWithJsQR(video);
                })
                .finally(() => {
                    this._detecting = false;
                });
            return;
        }

        this._scanWithJsQR(video);
    }

    _scanWithJsQR(video) {
        if (typeof window.jsQR !== 'function') return;

        const canvas = this.el.scanCanvas;
        if (!canvas) return;

        const width = video.videoWidth;
        const height = video.videoHeight;
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }

        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return;

        ctx.drawImage(video, 0, 0, width, height);
        const imageData = ctx.getImageData(0, 0, width, height);
        const result = window.jsQR(imageData.data, width, height);
        if (result?.data) {
            this._handleScannedText(result.data);
        }
    }

    _resetReceiverState() {
        this.rxTransferId = null;
        this.rxHeader = null;
        this.rxTotal = 0;
        this.rxChunks.clear();
        this._gridTiles = [];
        this._reconstructing = false;
        if (this.el.packetGrid) {
            this.el.packetGrid.innerHTML = '';
        }
    }

    _handleScannedText(raw) {
        if (this._reconstructing || typeof raw !== 'string') return;
        if (!raw.startsWith(`${PACKET_PREFIX}|`)) return;

        const parts = raw.split('|');
        if (parts.length !== 6) return;

        const [, tid, idxOrH, totalStr, crcHex, payload] = parts;
        const total = Number.parseInt(totalStr, 10);
        if (!tid || !Number.isInteger(total) || total <= 0) return;

        // Verify CRC32 checksum before accepting packet
        const expectedCrc = computeCrc32Hex(`${tid}|${idxOrH}|${totalStr}|${payload}`);
        if (crcHex.toLowerCase() !== expectedCrc) {
            return;
        }

        // Initialize or switch transfer session if transferId changed
        if (this.rxTransferId !== tid) {
            this.rxTransferId = tid;
            this.rxHeader = null;
            this.rxTotal = total;
            this.rxChunks.clear();
            this._buildPacketGrid(total);
        } else if (this.rxTotal !== total) {
            this.rxTotal = total;
            this._buildPacketGrid(total);
        }

        if (idxOrH === 'H') {
            if (!this.rxHeader) {
                try {
                    const metaBytes = base64ToUint8(payload);
                    const meta = JSON.parse(textDecoder.decode(metaBytes));
                    if (meta && typeof meta.n === 'string' && Number.isInteger(meta.c)) {
                        this.rxHeader = meta;
                    }
                } catch {
                    return;
                }
            }
        } else {
            const idx = Number.parseInt(idxOrH, 10);
            if (!Number.isInteger(idx) || idx < 0 || idx >= total) return;

            if (!this.rxChunks.has(idx)) {
                this.rxChunks.set(idx, payload);
                this._markGridTileCaptured(idx);
            }
        }

        this._updateReceiverStatus();

        // Check if header + all data packets 0..total-1 are captured
        if (this.rxHeader && this.rxChunks.size === this.rxTotal) {
            this._reconstructFile();
        }
    }

    _buildPacketGrid(total) {
        const grid = this.el.packetGrid;
        if (!grid) return;

        grid.innerHTML = '';
        this._gridTiles = new Array(total);
        const frag = document.createDocumentFragment();

        for (let i = 0; i < total; i++) {
            const tile = document.createElement('div');
            tile.className = 'w-3 h-3 rounded-sm bg-slate-800 border border-slate-700 transition-colors';
            tile.style.backgroundColor = '#1e293b';
            tile.dataset.packetIndex = String(i);
            tile.dataset.captured = 'false';
            tile.title = `Packet ${i + 1} / ${total}`;
            this._gridTiles[i] = tile;
            frag.appendChild(tile);
        }

        grid.appendChild(frag);
    }

    _markGridTileCaptured(idx) {
        const tile = this._gridTiles[idx];
        if (!tile) return;
        tile.className = 'w-3 h-3 rounded-sm bg-emerald-500 border border-emerald-400 transition-colors';
        tile.style.backgroundColor = '#10b981';
        tile.dataset.captured = 'true';
    }

    _updateReceiverStatus() {
        if (!this.el.recvStatus) return;
        const captured = this.rxChunks.size;
        const total = this.rxTotal;
        const headerNote = this.rxHeader ? '' : ' • awaiting header';
        this.el.recvStatus.textContent = `${captured} / ${total} packets captured${headerNote}`;
    }

    async _reconstructFile() {
        if (this._reconstructing) return;
        this._reconstructing = true;
        this.stopCamera();

        try {
            const parts = new Array(this.rxTotal);
            for (let i = 0; i < this.rxTotal; i++) {
                const chunk = this.rxChunks.get(i);
                if (chunk === undefined) {
                    throw new Error(`Missing packet ${i}`);
                }
                parts[i] = chunk;
            }

            const fullBase64 = parts.join('');
            const bytes = base64ToUint8(fullBase64);
            const fileName = this.rxHeader.n || 'optical-transfer.bin';
            const mimeType = this.rxHeader.m || 'application/octet-stream';
            const fileSize = typeof this.rxHeader.s === 'number' ? this.rxHeader.s : bytes.byteLength;
            const blob = new Blob([bytes], { type: mimeType });
            const sha256 = await computeSha256Hex(bytes);

            if (this.el.recvStatus) {
                this.el.recvStatus.textContent = `${this.rxTotal} / ${this.rxTotal} packets captured • Reconstructed ${fileName}`;
            }

            this.onToast(`Received "${fileName}" via Optical Light-Beam!`, 'success');
            this.onFileReconstructed({
                blob,
                fileName,
                fileSize,
                mimeType,
                sha256,
                senderName: 'Optical Light-Beam'
            });
        } catch (err) {
            this._reconstructing = false;
            this.onToast(`File reconstruction failed: ${err.message}`, 'error');
        }
    }

    stopAll() {
        this.stopSending();
        this.stopCamera();
    }
}

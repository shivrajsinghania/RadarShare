/**
 * RadarShare — Main Application Orchestrator
 * Clean 2-column UI, Offline LAN Turbo (main.py), Zero-QR Auto-Discovery (IPv4 + /24),
 * 1-Click Send, Instant Cancel Transfer, Disconnect Device, Light & Dark Modes.
 */

import {
  WebRTCMesh,
  detectDeviceName,
  detectLanTurbo,
  detectAutoRoomCodes,
  sanitizeRoomSlug,
} from './webrtc-mesh.js';
import { PreviewEngine } from './preview-engine.js';
import { TelemetryDashboard, formatBytes } from './telemetry.js';
import { OpticalBeam } from './optical-beam.js';

const STORAGE_KEYS = {
  DEVICE_NAME: 'radarshare.deviceName',
  THEME: 'radarshare.theme',
  PAIRED_ROOM: 'radarshare.pairedRoom',
  LAST_AUTO_ROOM: 'radarshare.lastAutoRoom',
};

const SHARE_DB_NAME = 'radarshare-share-db';
const SHARE_STORE_NAME = 'shared-files';
const QRCODE_CDN = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.min.js';

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------

const el = {
  installBtn: document.getElementById('install-btn'),
  themeToggleBtn: document.getElementById('theme-toggle-btn'),
  metaThemeColor: document.getElementById('meta-theme-color'),
  deviceNameInput: document.getElementById('device-name-input'),
  pairQrBtn: document.getElementById('pair-qr-btn'),
  emptyQrBtn: document.getElementById('empty-qr-btn'),
  roomPillBtn: document.getElementById('room-pill-btn'),
  roomPillPrefix: document.getElementById('room-pill-prefix'),
  roomCodeInput: document.getElementById('room-code-input'),
  joinRoomBtn: document.getElementById('join-room-btn'),
  pairedResetRow: document.getElementById('paired-reset-row'),
  resetPairedRoomBtn: document.getElementById('reset-paired-room-btn'),
  copyRoomLinkBtn: document.getElementById('copy-room-link-btn'),
  openTestTabBtn: document.getElementById('open-test-tab-btn'),
  emptyRoomLabel: document.getElementById('empty-room-label'),
  emptyHelpText: document.getElementById('empty-help-text'),
  offlineSdpBtn: document.getElementById('offline-sdp-btn'),
  statusPill: document.getElementById('connection-status-pill'),

  lanTurboBanner: document.getElementById('lan-turbo-banner'),
  lanUrlText: document.getElementById('lan-url-text'),
  copyLanUrlBtn: document.getElementById('copy-lan-url-btn'),

  tabRadar: document.getElementById('tab-radar'),
  tabOptical: document.getElementById('tab-optical'),
  panelRadar: document.getElementById('panel-radar'),
  panelOptical: document.getElementById('panel-optical'),

  dropZone: document.getElementById('drop-zone'),
  fileInput: document.getElementById('file-input'),
  pickFilesBtn: document.getElementById('pick-files-btn'),
  queuedFileBar: document.getElementById('queued-file-bar'),
  queuedFileInfo: document.getElementById('queued-file-info'),
  queuedFileList: document.getElementById('queued-file-list'),
  addMoreFilesBtn: document.getElementById('add-more-files-btn'),
  clearFileBtn: document.getElementById('clear-file-btn'),
  broadcastBtn: document.getElementById('broadcast-btn'),

  receivedSection: document.getElementById('received-section'),
  receivedCount: document.getElementById('received-count'),
  receivedList: document.getElementById('received-list'),
  receivedSaveAllBtn: document.getElementById('received-save-all-btn'),
  receivedClearBtn: document.getElementById('received-clear-btn'),

  radarList: document.getElementById('radar-list'),
  radarEmptyState: document.getElementById('radar-empty-state'),
  selectAllPeersBtn: document.getElementById('select-all-peers-btn'),
  peerCount: document.getElementById('peer-count'),

  telemetrySection: document.getElementById('telemetry-section'),
  telemetrySummary: document.getElementById('telemetry-summary'),
  telemetryGrid: document.getElementById('telemetry-grid'),
  telemetryClearBtn: document.getElementById('telemetry-clear-btn'),

  pairModal: document.getElementById('pair-modal'),
  pairCloseBtn: document.getElementById('pair-close-btn'),
  pairQrCanvas: document.getElementById('pair-qr-canvas'),
  pairLinkInput: document.getElementById('pair-link-input'),
  pairCopyBtn: document.getElementById('pair-copy-btn'),

  sdpModal: document.getElementById('sdp-modal'),
  sdpCloseBtn: document.getElementById('sdp-close-btn'),
  sdpCreateOfferBtn: document.getElementById('sdp-create-offer-btn'),
  sdpOfferOutput: document.getElementById('sdp-offer-output'),
  sdpCopyOfferBtn: document.getElementById('sdp-copy-offer-btn'),
  sdpRemoteInput: document.getElementById('sdp-remote-input'),
  sdpAcceptRemoteBtn: document.getElementById('sdp-accept-remote-btn'),
  sdpAnswerOutput: document.getElementById('sdp-answer-output'),
  sdpCopyAnswerBtn: document.getElementById('sdp-copy-answer-btn'),
  sdpStatusText: document.getElementById('sdp-status-text'),

  previewModal: document.getElementById('preview-modal'),
  previewStage: document.getElementById('preview-stage'),
  previewFilename: document.getElementById('preview-filename'),
  previewFilesize: document.getElementById('preview-filesize'),
  previewSha256: document.getElementById('preview-sha256'),
  previewSenderName: document.getElementById('preview-sender-name'),
  previewSaveBtn: document.getElementById('preview-save-btn'),
  previewCloseBtn: document.getElementById('preview-close-btn'),
  previewZoomControls: document.getElementById('preview-zoom-controls'),

  optical: {
    modeSendBtn: document.getElementById('optical-mode-send'),
    modeRecvBtn: document.getElementById('optical-mode-receive'),
    senderView: document.getElementById('optical-sender-view'),
    receiverView: document.getElementById('optical-receiver-view'),
    fileInput: document.getElementById('optical-file-input'),
    dropBtn: document.getElementById('optical-drop-btn'),
    fileInfo: document.getElementById('optical-file-info'),
    canvas: document.getElementById('optical-canvas'),
    fpsSlider: document.getElementById('optical-fps-slider'),
    fpsValue: document.getElementById('optical-fps-value'),
    chunkSlider: document.getElementById('optical-chunk-slider'),
    chunkValue: document.getElementById('optical-chunk-value'),
    startBtn: document.getElementById('optical-start-btn'),
    stopBtn: document.getElementById('optical-stop-btn'),
    sendStatus: document.getElementById('optical-send-status'),
    video: document.getElementById('optical-video'),
    scanCanvas: document.getElementById('optical-scan-canvas'),
    camStartBtn: document.getElementById('optical-cam-start-btn'),
    camStopBtn: document.getElementById('optical-cam-stop-btn'),
    packetGrid: document.getElementById('optical-packet-grid'),
    recvStatus: document.getElementById('optical-recv-status'),
  },

  toastContainer: document.getElementById('toast-container'),
};

// ---------------------------------------------------------------------------
// App State
// ---------------------------------------------------------------------------

const state = {
  queuedFiles: [],
  receivedFiles: [],
  selectedPeerIds: new Set(),
  knownPeerIds: new Set(),
  activeTelemetryKeys: new Set(),
  deferredInstallPrompt: null,
  isBroadcasting: false,
  currentRoom: 'NEARBY',
  pairedRoom: '',
  lanTurboInfo: null,
  directTargetPeerId: null,
};

// ---------------------------------------------------------------------------
// Theme Management
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem(STORAGE_KEYS.THEME, next);
  } catch {}
  if (el.metaThemeColor) {
    el.metaThemeColor.setAttribute('content', next === 'dark' ? '#090e1a' : '#f4f7fc');
  }
  if (el.themeToggleBtn) {
    el.themeToggleBtn.title = next === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode';
    el.themeToggleBtn.setAttribute('aria-pressed', String(next === 'dark'));
  }
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') || 'light';
  applyTheme(current === 'dark' ? 'light' : 'dark');
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function showToast(message, type = 'info') {
  if (!el.toastContainer) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-leaving');
    setTimeout(() => toast.remove(), 220);
  }, 3000);
}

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

function getRoomShareUrl() {
  if (state.lanTurboInfo?.lanUrl) {
    return state.lanTurboInfo.lanUrl;
  }
  return `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(state.currentRoom)}`;
}

async function copyText(text, label) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} copied`, 'success');
  } catch {
    showToast(`Could not copy ${label}`, 'error');
  }
}

function syncRoomUi() {
  if (state.lanTurboInfo) {
    if (el.roomPillPrefix) el.roomPillPrefix.textContent = 'Offline';
    if (el.emptyRoomLabel) el.emptyRoomLabel.textContent = 'LAN TURBO';
    if (el.lanTurboBanner) el.lanTurboBanner.hidden = false;
    if (el.lanUrlText) el.lanUrlText.textContent = state.lanTurboInfo.lanUrl;
    if (el.emptyHelpText) {
      el.emptyHelpText.innerHTML = `Open <strong>${state.lanTurboInfo.lanUrl}</strong> on your phone on the same Wi-Fi or Hotspot — zero internet needed!`;
    }
  } else {
    if (el.roomPillPrefix) {
      el.roomPillPrefix.textContent = state.pairedRoom ? 'Saved Room' : 'Auto Wi-Fi';
    }
    if (el.emptyRoomLabel) el.emptyRoomLabel.textContent = state.currentRoom;
  }
  if (el.roomCodeInput) el.roomCodeInput.value = state.currentRoom;
  if (el.pairLinkInput) el.pairLinkInput.value = getRoomShareUrl();
  if (el.pairedResetRow) el.pairedResetRow.hidden = !state.pairedRoom;
}

// ---------------------------------------------------------------------------
// Core Modules
// ---------------------------------------------------------------------------

const previewEngine = new PreviewEngine({
  modalEl: el.previewModal,
  stageEl: el.previewStage,
  filenameEl: el.previewFilename,
  filesizeEl: el.previewFilesize,
  sha256El: el.previewSha256,
  senderEl: el.previewSenderName,
  saveBtnEl: el.previewSaveBtn,
  closeBtnEl: el.previewCloseBtn,
  zoomControlsEl: el.previewZoomControls,
});

const telemetry = new TelemetryDashboard({
  gridEl: el.telemetryGrid,
  summaryEl: el.telemetrySummary,
  onCancelTransfer: (transferId) => {
    mesh.cancelTransfer(transferId);
  },
});

const mesh = new WebRTCMesh({
  deviceName: localStorage.getItem(STORAGE_KEYS.DEVICE_NAME) || detectDeviceName(),
  roomCode: 'NEARBY',
  onPeersChanged: renderPeers,
  onTransferProgress: handleTransferProgress,
  onTransferCanceled: handleTransferCanceled,
  onFileReceived: handleFileReceived,
  onStatusChange: handleMeshStatus,
  onPeerRouteInfo: (peerId, routeType) => {
    telemetry.updateRouteForPeer(peerId, routeType);
    renderPeers(mesh.getPeers());
  },
});

const opticalBeam = new OpticalBeam({
  elements: el.optical,
  onFileReassembled: (received) => {
    handleFileReceived({
      transferId: `optical-${Date.now()}`,
      peerId: 'optical-beam',
      senderName: 'Offline QR Beam',
      fileName: received.fileName,
      fileSize: received.fileSize,
      mimeType: received.mimeType,
      sha256: received.sha256,
      verified: received.verified,
      blob: received.blob,
    });
    showToast(`Received ${received.fileName} via QR Beam`, 'success');
  },
});

// ---------------------------------------------------------------------------
// Device Cards Rendering (With 1-Click Send & Disconnect)
// ---------------------------------------------------------------------------

function deviceIconSvg(name = '') {
  const lower = name.toLowerCase();
  if (lower.includes('phone') || lower.includes('iphone') || lower.includes('android')) {
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="2" width="12" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`;
  }
  if (lower.includes('ipad') || lower.includes('tablet')) {
    return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="2" width="16" height="20" rx="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`;
  }
  return `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`;
}

function getPeerBadgeInfo(peer) {
  if (!peer.open) {
    return { text: 'Connecting…', cls: 'connecting' };
  }
  if (peer.routeType === 'lan-turbo') {
    return { text: 'LAN Turbo • Offline Fast', cls: 'fast' };
  }
  if (peer.routeType === 'lan' || peer.routeType === 'p2p') {
    return { text: 'Direct Wi-Fi • Fast', cls: 'fast' };
  }
  if (peer.routeType === 'relay') {
    return { text: 'Cloud Relay', cls: 'relay' };
  }
  return { text: 'Connected', cls: 'fast' };
}

function renderPeers(peers) {
  if (!el.radarList) return;
  const activeIds = new Set(peers.map((p) => p.peerId));

  // Auto-select newly discovered ready peers
  for (const p of peers) {
    if (!state.knownPeerIds.has(p.peerId)) {
      state.knownPeerIds.add(p.peerId);
      state.selectedPeerIds.add(p.peerId);
    }
  }
  for (const id of [...state.selectedPeerIds]) {
    if (!activeIds.has(id)) state.selectedPeerIds.delete(id);
  }
  for (const id of [...state.knownPeerIds]) {
    if (!activeIds.has(id)) state.knownPeerIds.delete(id);
  }

  el.peerCount.textContent = String(peers.length);
  el.radarEmptyState.hidden = peers.length > 0;
  if (el.selectAllPeersBtn) {
    el.selectAllPeersBtn.hidden = peers.length < 2;
  }

  el.radarList.innerHTML = '';

  for (const peer of peers) {
    const isSelected = state.selectedPeerIds.has(peer.peerId);
    const badge = getPeerBadgeInfo(peer);

    const card = document.createElement('div');
    card.className = `device-card${isSelected ? ' selected' : ''}`;
    card.dataset.peerId = peer.peerId;

    card.innerHTML = `
      <div class="device-card-top">
        <div class="device-id-group">
          <div class="device-avatar">${deviceIconSvg(peer.deviceName)}</div>
          <div class="device-meta">
            <div class="device-name"></div>
            <div class="device-status-row">
              <span class="conn-badge ${badge.cls}">${badge.text}</span>
            </div>
          </div>
        </div>
        <input type="checkbox" class="device-select-check" aria-label="Select ${peer.deviceName}" ${isSelected ? 'checked' : ''} />
      </div>
      <div class="device-card-actions">
        <button type="button" class="btn btn-primary btn-sm btn-send-device" ${peer.open ? '' : 'disabled'}>
          ${state.queuedFiles.length > 0 ? `Send ${state.queuedFiles.length} File${state.queuedFiles.length > 1 ? 's' : ''}` : 'Send Files'}
        </button>
        ${peer.open && peer.routeType === 'relay' ? '<button type="button" class="btn btn-outline btn-sm btn-upgrade-direct" title="Try switching to Direct Wi-Fi">Try Direct</button>' : ''}
        ${!peer.open ? '<button type="button" class="btn btn-outline btn-sm btn-retry-peer">Retry</button>' : ''}
        <button type="button" class="btn btn-danger-outline btn-sm btn-disconnect-peer">Disconnect</button>
      </div>
    `;

    card.querySelector('.device-name').textContent = peer.deviceName;

    const checkbox = card.querySelector('.device-select-check');
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) state.selectedPeerIds.add(peer.peerId);
      else state.selectedPeerIds.delete(peer.peerId);
      card.classList.toggle('selected', checkbox.checked);
      updateBroadcastButton();
    });

    const sendBtn = card.querySelector('.btn-send-device');
    sendBtn.addEventListener('click', () => {
      if (!peer.open) return;
      if (state.queuedFiles.length > 0) {
        sendFilesToPeers(state.queuedFiles, [peer.peerId]);
      } else {
        state.directTargetPeerId = peer.peerId;
        el.fileInput.click();
      }
    });

    card.querySelector('.btn-upgrade-direct')?.addEventListener('click', () => {
      mesh.retryPeerConnection(peer.peerId);
      showToast(`Trying direct Wi-Fi with ${peer.deviceName}…`, 'info');
    });

    card.querySelector('.btn-retry-peer')?.addEventListener('click', () => {
      mesh.retryPeerConnection(peer.peerId);
    });

    card.querySelector('.btn-disconnect-peer').addEventListener('click', () => {
      mesh.disconnectPeer(peer.peerId);
      showToast(`Disconnected from ${peer.deviceName}`, 'info');
    });

    // Drag-and-drop directly onto a device card
    card.addEventListener('dragover', (e) => {
      e.preventDefault();
      card.classList.add('drag-hover');
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-hover'));
    card.addEventListener('drop', (e) => {
      e.preventDefault();
      card.classList.remove('drag-hover');
      const dropped = Array.from(e.dataTransfer?.files || []);
      if (!dropped.length) return;
      if (!peer.open) {
        queueFiles(dropped);
        showToast(`${peer.deviceName} is still connecting — files queued`, 'info');
        return;
      }
      sendFilesToPeers(dropped, [peer.peerId]);
    });

    el.radarList.appendChild(card);
  }

  updateBroadcastButton();
}

function handleMeshStatus({ state: st, message }) {
  if (!el.statusPill) return;
  el.statusPill.className = `status-pill status-${st}`;
  el.statusPill.textContent = message;
}

// ---------------------------------------------------------------------------
// File Queue & Transfers
// ---------------------------------------------------------------------------

function queueFiles(files, append = false) {
  const incoming = Array.from(files || []).filter(Boolean);
  if (!incoming.length) return;
  state.queuedFiles = append ? [...state.queuedFiles, ...incoming] : incoming;
  renderQueuedFiles();
  renderPeers(mesh.getPeers());
}

function renderQueuedFiles() {
  const files = state.queuedFiles;
  if (!files.length) {
    el.queuedFileBar.hidden = true;
    updateBroadcastButton();
    return;
  }

  el.queuedFileBar.hidden = false;
  const totalBytes = files.reduce((acc, f) => acc + f.size, 0);
  el.queuedFileInfo.textContent = `${files.length} file${files.length > 1 ? 's' : ''} (${formatBytes(totalBytes)})`;

  el.queuedFileList.innerHTML = '';
  files.forEach((f, idx) => {
    const row = document.createElement('div');
    row.className = 'queued-item';
    row.innerHTML = `
      <span class="queued-item-name"></span>
      <span class="queued-item-meta">
        <span>${formatBytes(f.size)}</span>
        <button type="button" class="queued-remove-btn" aria-label="Remove file">✕</button>
      </span>
    `;
    row.querySelector('.queued-item-name').textContent = f.name;
    row.querySelector('.queued-remove-btn').addEventListener('click', () => {
      state.queuedFiles.splice(idx, 1);
      renderQueuedFiles();
      renderPeers(mesh.getPeers());
    });
    el.queuedFileList.appendChild(row);
  });

  updateBroadcastButton();
}

function updateBroadcastButton() {
  if (!el.broadcastBtn) return;
  const readySelected = mesh
    .getPeers()
    .filter((p) => p.open && state.selectedPeerIds.has(p.peerId));

  if (state.isBroadcasting) {
    el.broadcastBtn.disabled = true;
    el.broadcastBtn.textContent = 'Sending…';
    return;
  }

  if (!state.queuedFiles.length) {
    el.broadcastBtn.disabled = true;
    el.broadcastBtn.textContent = 'Choose files to send';
    return;
  }

  if (!readySelected.length) {
    el.broadcastBtn.disabled = true;
    el.broadcastBtn.textContent = 'Waiting for a connected device…';
    return;
  }

  el.broadcastBtn.disabled = false;
  const targetLabel =
    readySelected.length === 1
      ? readySelected[0].deviceName
      : `${readySelected.length} devices`;
  el.broadcastBtn.textContent = `Send to ${targetLabel}`;
}

function handleTransferProgress(info) {
  const key = `${info.transferId}:${info.peerId}`;
  el.telemetrySection.hidden = false;

  if (!state.activeTelemetryKeys.has(key)) {
    state.activeTelemetryKeys.add(key);
    const peer = mesh.getPeers().find((p) => p.peerId === info.peerId);
    telemetry.startTransfer({
      transferId: info.transferId,
      peerId: info.peerId,
      deviceName: peer?.deviceName || 'Nearby Device',
      fileName: info.fileName,
      totalBytes: info.totalBytes,
      direction: info.direction,
      routeType: info.routeType || peer?.routeType || 'unknown',
    });
  }

  telemetry.updateProgress({
    transferId: info.transferId,
    peerId: info.peerId,
    bytesTransferred: info.bytesTransferred,
    totalBytes: info.totalBytes,
    routeType: info.routeType,
  });
}

function handleTransferCanceled({ transferId, peerId, byRemote }) {
  state.activeTelemetryKeys.delete(`${transferId}:${peerId}`);
  telemetry.cancelTransferCard({ transferId, peerId, byRemote });
  showToast(byRemote ? 'Transfer canceled by other device' : 'Transfer canceled', 'info');
}

function handleFileReceived(fileRecord) {
  const key = `${fileRecord.transferId}:${fileRecord.peerId}`;
  state.activeTelemetryKeys.delete(key);
  telemetry.completeTransfer({
    transferId: fileRecord.transferId,
    peerId: fileRecord.peerId,
    totalBytes: fileRecord.fileSize,
  });

  state.receivedFiles.unshift(fileRecord);
  renderReceivedFiles();
  showToast(`Received ${fileRecord.fileName}`, 'success');
}

function saveBlobToDisk(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'radarshare-file';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function renderReceivedFiles() {
  const list = state.receivedFiles;
  el.receivedSection.hidden = list.length === 0;
  el.receivedCount.textContent = String(list.length);
  el.receivedList.innerHTML = '';

  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'received-item';
    row.innerHTML = `
      <div class="received-info">
        <div class="received-name"></div>
        <div class="received-sub"></div>
      </div>
      <div class="received-actions">
        <button type="button" class="btn btn-soft btn-xs btn-preview">Preview</button>
        <button type="button" class="btn btn-primary btn-xs btn-save">Save</button>
      </div>
    `;
    row.querySelector('.received-name').textContent = item.fileName;
    row.querySelector('.received-sub').textContent = `${formatBytes(item.fileSize)} • From ${item.senderName}`;
    row.querySelector('.btn-preview').addEventListener('click', () => previewEngine.open(item));
    row.querySelector('.btn-save').addEventListener('click', () => saveBlobToDisk(item.blob, item.fileName));
    el.receivedList.appendChild(row);
  }
}

async function sendFilesToPeers(files, targetPeerIds) {
  if (!files?.length || !targetPeerIds?.length) return;
  if (state.isBroadcasting) {
    showToast('A transfer is already running — wait or click Cancel first', 'info');
    return;
  }

  state.isBroadcasting = true;
  updateBroadcastButton();

  try {
    let sentCount = 0;
    for (const file of files) {
      const results = await mesh.broadcastFile(file, targetPeerIds);
      let fileOk = false;
      for (const res of results) {
        if (res.status === 'fulfilled') {
          const { transferId, peerId } = res.value;
          state.activeTelemetryKeys.delete(`${transferId}:${peerId}`);
          telemetry.completeTransfer({ transferId, peerId, totalBytes: file.size });
          fileOk = true;
        } else if (res.reason?.message !== 'Transfer canceled') {
          showToast(res.reason?.message || `Failed to send ${file.name}`, 'error');
        }
      }
      if (fileOk) sentCount++;
    }
    if (sentCount > 0) {
      showToast(`Sent ${sentCount} file${sentCount > 1 ? 's' : ''}`, 'success');
    }
  } catch (err) {
    if (err?.message !== 'Transfer canceled') {
      showToast(err?.message || 'Send failed', 'error');
    }
  } finally {
    state.isBroadcasting = false;
    updateBroadcastButton();
  }
}

async function handleBroadcast() {
  const readyPeerIds = mesh
    .getPeers()
    .filter((p) => p.open && state.selectedPeerIds.has(p.peerId))
    .map((p) => p.peerId);
  await sendFilesToPeers(state.queuedFiles, readyPeerIds);
}

// ---------------------------------------------------------------------------
// QR / Room Modal & Offline SDP Modal
// ---------------------------------------------------------------------------

async function openPairModal() {
  if (!el.pairModal) return;
  el.pairModal.hidden = false;
  syncRoomUi();
  await renderPairQr(getRoomShareUrl());
}

function closePairModal() {
  if (el.pairModal) el.pairModal.hidden = true;
}

async function renderPairQr(url) {
  const canvas = el.pairQrCanvas;
  if (!canvas) return;

  try {
    if (typeof window.qrcode !== 'function') {
      await loadScriptOnce(QRCODE_CDN);
    }
    const qr = window.qrcode(0, 'M');
    qr.addData(url);
    qr.make();

    const ctx = canvas.getContext('2d');
    const size = canvas.width;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);

    const count = qr.getModuleCount();
    const quiet = 2;
    const cell = Math.floor(size / (count + quiet * 2));
    const offset = Math.floor((size - cell * (count + quiet * 2)) / 2);

    ctx.fillStyle = '#0f172a';
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          ctx.fillRect(offset + (c + quiet) * cell, offset + (r + quiet) * cell, cell, cell);
        }
      }
    }
  } catch {}
}

function openSdpModal() {
  el.sdpModal.hidden = false;
}

function closeSdpModal() {
  el.sdpModal.hidden = true;
}

function wireModals() {
  el.pairQrBtn?.addEventListener('click', openPairModal);
  el.emptyQrBtn?.addEventListener('click', openPairModal);
  el.roomPillBtn?.addEventListener('click', openPairModal);
  el.pairCloseBtn?.addEventListener('click', closePairModal);
  el.pairModal?.addEventListener('click', (e) => {
    if (e.target === el.pairModal) closePairModal();
  });
  el.pairCopyBtn?.addEventListener('click', () => copyText(getRoomShareUrl(), 'Link'));

  el.offlineSdpBtn?.addEventListener('click', () => {
    closePairModal();
    openSdpModal();
  });
  el.sdpCloseBtn?.addEventListener('click', closeSdpModal);
  el.sdpModal?.addEventListener('click', (e) => {
    if (e.target === el.sdpModal) closeSdpModal();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (el.pairModal && !el.pairModal.hidden) closePairModal();
      if (el.sdpModal && !el.sdpModal.hidden) closeSdpModal();
    }
  });

  el.sdpCreateOfferBtn?.addEventListener('click', async () => {
    try {
      el.sdpStatusText.textContent = 'Generating offer…';
      el.sdpOfferOutput.value = await mesh.createDirectOffer();
      el.sdpStatusText.textContent = 'Offer ready. Copy it to the other device.';
    } catch (err) {
      el.sdpStatusText.textContent = `Error: ${err.message}`;
    }
  });

  el.sdpCopyOfferBtn?.addEventListener('click', () => copyText(el.sdpOfferOutput.value, 'Offer'));

  el.sdpAcceptRemoteBtn?.addEventListener('click', async () => {
    const raw = el.sdpRemoteInput.value.trim();
    if (!raw) return;
    try {
      const decoded = JSON.parse(atob(raw));
      if (decoded?.sdp?.type === 'offer') {
        el.sdpAnswerOutput.value = await mesh.acceptDirectOfferAndCreateAnswer(raw);
        el.sdpStatusText.textContent = 'Answer ready. Copy it back to Device A.';
      } else if (decoded?.sdp?.type === 'answer') {
        await mesh.acceptDirectAnswer(raw);
        el.sdpStatusText.textContent = 'Connected!';
        showToast('Devices connected directly!', 'success');
        closeSdpModal();
      } else {
        throw new Error('Invalid pairing code');
      }
    } catch (err) {
      el.sdpStatusText.textContent = `Error: ${err.message}`;
    }
  });

  el.sdpCopyAnswerBtn?.addEventListener('click', () => copyText(el.sdpAnswerOutput.value, 'Answer'));
}

// ---------------------------------------------------------------------------
// Tab Navigation, Share Target, PWA
// ---------------------------------------------------------------------------

function switchTab(tab) {
  const isRadar = tab === 'radar';
  el.tabRadar.classList.toggle('active', isRadar);
  el.tabRadar.setAttribute('aria-selected', String(isRadar));
  el.tabOptical.classList.toggle('active', !isRadar);
  el.tabOptical.setAttribute('aria-selected', String(!isRadar));

  el.panelRadar.hidden = !isRadar;
  el.panelRadar.classList.toggle('active', isRadar);
  el.panelOptical.hidden = isRadar;
  el.panelOptical.classList.toggle('active', !isRadar);

  if (isRadar) opticalBeam.stopAll();
}

function openShareDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(SHARE_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function consumeSharedFilesIfPresent() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('shared') !== '1') return;
  try {
    const db = await openShareDB();
    const records = await new Promise((resolve, reject) => {
      const tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      const store = tx.objectStore(SHARE_STORE_NAME);
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const items = getAllReq.result || [];
        store.clear();
        resolve(items);
      };
      getAllReq.onerror = () => reject(getAllReq.error);
      tx.oncomplete = () => db.close();
    });

    const files = [];
    for (const record of records) {
      if (Array.isArray(record.files)) {
        for (const f of record.files) {
          files.push(
            new File([f.buffer], f.name, {
              type: f.type || 'application/octet-stream',
              lastModified: f.lastModified || Date.now(),
            })
          );
        }
      }
      if (!files.length && (record.text || record.url || record.title)) {
        const body = [record.title, record.text, record.url].filter(Boolean).join('\n\n');
        files.push(new File([body], 'shared-note.txt', { type: 'text/plain' }));
      }
    }

    if (files.length) {
      queueFiles(files);
      showToast(`Loaded ${files.length} shared file${files.length > 1 ? 's' : ''}`, 'success');
    }
    window.history.replaceState({}, document.title, window.location.pathname);
  } catch {}
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const host = window.location.hostname;
  const isLocal = host === 'localhost' || host === '127.0.0.1' || /^192\.168\.|^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (isLocal) {
    navigator.serviceWorker.getRegistrations().then((regs) => {
      regs.forEach((r) => r.unregister());
    }).catch(() => {});
    if ('caches' in window) {
      caches.keys().then((keys) => keys.forEach((k) => caches.delete(k))).catch(() => {});
    }
    return;
  }
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!reloaded) {
      reloaded = true;
      window.location.reload();
    }
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).catch(() => {});
  });
}

function wireInstallButton() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    if (el.installBtn) el.installBtn.hidden = false;
  });

  el.installBtn?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    el.installBtn.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    if (el.installBtn) el.installBtn.hidden = true;
  });
}

// ---------------------------------------------------------------------------
// Room Switching & Events
// ---------------------------------------------------------------------------

async function switchRoom(nextRoom, rememberAsPaired = true) {
  const code = sanitizeRoomSlug(nextRoom);
  state.currentRoom = code;
  if (rememberAsPaired) {
    state.pairedRoom = code;
    try { localStorage.setItem(STORAGE_KEYS.PAIRED_ROOM, code); } catch {}
  }
  syncRoomUi();
  await mesh.setRoomCode(code, true);
  if (el.pairModal && !el.pairModal.hidden) {
    await renderPairQr(getRoomShareUrl());
  }
}

async function resetPairedRoom() {
  state.pairedRoom = '';
  try { localStorage.removeItem(STORAGE_KEYS.PAIRED_ROOM); } catch {}
  const { primary, extras } = await detectAutoRoomCodes();
  state.currentRoom = primary;
  syncRoomUi();
  await mesh.setRoomCode(primary, false);
  for (const r of extras) mesh.addRoom(r);
  if (el.pairModal && !el.pairModal.hidden) {
    await renderPairQr(getRoomShareUrl());
  }
  showToast('Switched back to Auto Wi-Fi discovery', 'info');
}

function wireEvents() {
  el.themeToggleBtn?.addEventListener('click', toggleTheme);
  el.tabRadar.addEventListener('click', () => switchTab('radar'));
  el.tabOptical.addEventListener('click', () => switchTab('optical'));

  el.copyLanUrlBtn?.addEventListener('click', () => {
    if (state.lanTurboInfo?.lanUrl) copyText(state.lanTurboInfo.lanUrl, 'Phone URL');
  });

  el.deviceNameInput.addEventListener('change', () => {
    const name = el.deviceNameInput.value.trim() || detectDeviceName();
    el.deviceNameInput.value = name;
    localStorage.setItem(STORAGE_KEYS.DEVICE_NAME, name);
    mesh.setDeviceName(name);
    showToast(`Renamed to "${name}"`, 'info');
  });

  el.joinRoomBtn?.addEventListener('click', async () => {
    await switchRoom(el.roomCodeInput?.value, true);
    showToast(`Joined room ${state.currentRoom}`, 'success');
    closePairModal();
  });

  el.roomCodeInput?.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      await switchRoom(el.roomCodeInput?.value, true);
      showToast(`Joined room ${state.currentRoom}`, 'success');
      closePairModal();
    }
  });

  el.resetPairedRoomBtn?.addEventListener('click', resetPairedRoom);
  el.copyRoomLinkBtn?.addEventListener('click', () => copyText(getRoomShareUrl(), 'Link'));
  el.openTestTabBtn?.addEventListener('click', () => window.open(getRoomShareUrl(), '_blank', 'noopener'));

  let appendNextPick = false;
  el.pickFilesBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    state.directTargetPeerId = null;
    appendNextPick = false;
    el.fileInput.click();
  });

  el.dropZone?.addEventListener('click', () => {
    state.directTargetPeerId = null;
    appendNextPick = false;
    el.fileInput.click();
  });

  el.addMoreFilesBtn?.addEventListener('click', () => {
    state.directTargetPeerId = null;
    appendNextPick = true;
    el.fileInput.click();
  });

  el.fileInput?.addEventListener('change', () => {
    const picked = Array.from(el.fileInput.files || []);
    el.fileInput.value = '';
    if (!picked.length) return;

    if (state.directTargetPeerId) {
      const targetId = state.directTargetPeerId;
      state.directTargetPeerId = null;
      sendFilesToPeers(picked, [targetId]);
      return;
    }
    queueFiles(picked, appendNextPick);
    appendNextPick = false;
  });

  el.clearFileBtn?.addEventListener('click', () => {
    state.queuedFiles = [];
    renderQueuedFiles();
    renderPeers(mesh.getPeers());
  });

  el.broadcastBtn?.addEventListener('click', handleBroadcast);

  el.dropZone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.dropZone.classList.add('drag-active');
  });
  el.dropZone?.addEventListener('dragleave', () => el.dropZone.classList.remove('drag-active'));
  el.dropZone?.addEventListener('drop', (e) => {
    e.preventDefault();
    el.dropZone.classList.remove('drag-active');
    const dropped = Array.from(e.dataTransfer?.files || []);
    if (dropped.length) queueFiles(dropped, state.queuedFiles.length > 0);
  });

  el.selectAllPeersBtn?.addEventListener('click', () => {
    const peers = mesh.getPeers();
    const allSelected = peers.every((p) => state.selectedPeerIds.has(p.peerId));
    if (allSelected) state.selectedPeerIds.clear();
    else peers.forEach((p) => state.selectedPeerIds.add(p.peerId));
    renderPeers(peers);
  });

  el.telemetryClearBtn?.addEventListener('click', () => {
    telemetry.clearCompleted();
    if (!telemetry.hasCards()) el.telemetrySection.hidden = true;
  });

  el.receivedSaveAllBtn?.addEventListener('click', () => {
    state.receivedFiles.forEach((item, i) => {
      setTimeout(() => saveBlobToDisk(item.blob, item.fileName), i * 180);
    });
  });

  el.receivedClearBtn?.addEventListener('click', () => {
    state.receivedFiles = [];
    renderReceivedFiles();
  });

  window.addEventListener('beforeunload', () => mesh.destroy());
}

// ---------------------------------------------------------------------------
// Fast Boot (LAN Turbo + Dual IPv4/Subnet Auto-Discovery)
// ---------------------------------------------------------------------------

async function boot() {
  const savedTheme =
    localStorage.getItem(STORAGE_KEYS.THEME) ||
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  applyTheme(savedTheme);

  el.deviceNameInput.value = mesh.deviceName;
  wireEvents();
  wireModals();
  wireInstallButton();
  registerServiceWorker();
  await consumeSharedFilesIfPresent();

  // Check if served by main.py's Offline LAN Turbo Server
  const lanInfo = await detectLanTurbo();
  if (lanInfo) {
    state.lanTurboInfo = lanInfo;
    mesh.setLanTurboInfo(lanInfo);
  }

  // Resolve initial room immediately (URL ?room= > Saved Paired Room > Last Auto Room)
  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  let savedPaired = '';
  let lastAuto = '';
  try {
    savedPaired = localStorage.getItem(STORAGE_KEYS.PAIRED_ROOM) || '';
    lastAuto = localStorage.getItem(STORAGE_KEYS.LAST_AUTO_ROOM) || '';
  } catch {}

  if (urlRoom) {
    const clean = sanitizeRoomSlug(urlRoom);
    state.currentRoom = clean;
    state.pairedRoom = clean;
    try { localStorage.setItem(STORAGE_KEYS.PAIRED_ROOM, clean); } catch {}
    window.history.replaceState({}, document.title, window.location.pathname);
  } else if (savedPaired) {
    state.currentRoom = sanitizeRoomSlug(savedPaired);
    state.pairedRoom = state.currentRoom;
  } else if (lastAuto) {
    state.currentRoom = sanitizeRoomSlug(lastAuto);
  }

  mesh.roomCode = state.currentRoom;
  syncRoomUi();
  await mesh.start();

  // Background Zero-QR Auto-Discovery (Always active — works even between localhost & vercel!)
  detectAutoRoomCodes().then(({ primary, extras }) => {
    if (!primary || primary === 'NEARBY') return;
    try { localStorage.setItem(STORAGE_KEYS.LAST_AUTO_ROOM, primary); } catch {}

    if (state.pairedRoom || state.lanTurboInfo) {
      mesh.addRoom(primary);
      for (const r of extras) mesh.addRoom(r);
    } else if (primary !== state.currentRoom) {
      state.currentRoom = primary;
      syncRoomUi();
      mesh.setRoomCode(primary, true).then(() => {
        for (const r of extras) mesh.addRoom(r);
      });
    } else {
      for (const r of extras) mesh.addRoom(r);
    }
  });
}

boot();

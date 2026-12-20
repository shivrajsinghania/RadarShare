/**
 * RadarShare — Main Application Orchestrator
 * Instant (<1s) Dual-Room Discovery (Wi-Fi Auto-Room + Remembered Paired Room),
 * 1-Click Send on Device Bubbles, Drag-and-Drop Anywhere, Light & Dark Themes.
 */

import { WebRTCMesh, detectDeviceName, detectAutoRoomCode, sanitizeRoomSlug } from './webrtc-mesh.js';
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
  offlineSdpBtn: document.getElementById('offline-sdp-btn'),
  statusPill: document.getElementById('connection-status-pill'),

  tabRadar: document.getElementById('tab-radar'),
  tabOptical: document.getElementById('tab-optical'),
  panelRadar: document.getElementById('panel-radar'),
  panelOptical: document.getElementById('panel-optical'),

  dropZone: document.getElementById('drop-zone'),
  fileInput: document.getElementById('file-input'),
  radarHeaderBar: document.getElementById('radar-header-bar'),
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
  directTargetPeerId: null, // Set when user clicks a specific device bubble to pick & send immediately
};

// ---------------------------------------------------------------------------
// Theme Management (Light & Dark)
// ---------------------------------------------------------------------------

function applyTheme(theme) {
  const next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', next);
  try {
    localStorage.setItem(STORAGE_KEYS.THEME, next);
  } catch {}
  if (el.metaThemeColor) {
    el.metaThemeColor.setAttribute('content', next === 'dark' ? '#070b14' : '#f4f7fc');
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
  }, 3200);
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
  if (el.emptyRoomLabel) el.emptyRoomLabel.textContent = state.currentRoom;
  if (el.roomCodeInput) el.roomCodeInput.value = state.currentRoom;
  if (el.pairLinkInput) el.pairLinkInput.value = getRoomShareUrl();
  if (el.roomPillPrefix) {
    el.roomPillPrefix.textContent = state.pairedRoom ? 'Paired' : 'Wi‑Fi Room';
  }
  if (el.pairedResetRow) {
    el.pairedResetRow.hidden = !state.pairedRoom;
  }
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
});

const opticalBeam = new OpticalBeam({
  elements: el.optical,
  onFileReconstructed: ({ blob, fileName, fileSize, mimeType, sha256, senderName }) => {
    addReceivedFile({
      blob,
      fileName,
      fileSize,
      mimeType,
      sha256,
      verified: true,
      senderName: senderName || 'Optical QR Beam',
    });
    showToast(`Received ${fileName} via Offline QR`, 'success');
  },
  onToast: (msg, type) => showToast(msg, type),
});

// Determine initial room INSTANTLY (0ms wait — never block boot on ipify!)
const initialDeviceName =
  localStorage.getItem(STORAGE_KEYS.DEVICE_NAME) || detectDeviceName();
const urlRoomRaw = new URLSearchParams(window.location.search).get('room');
const savedPairedRoom = localStorage.getItem(STORAGE_KEYS.PAIRED_ROOM) || '';
const cachedAutoRoom = localStorage.getItem(STORAGE_KEYS.LAST_AUTO_ROOM) || '';

if (urlRoomRaw) {
  const cleanUrlRoom = sanitizeRoomSlug(urlRoomRaw);
  state.currentRoom = cleanUrlRoom;
  // Remember this room automatically so the user NEVER has to scan QR again!
  state.pairedRoom = cleanUrlRoom;
  try {
    localStorage.setItem(STORAGE_KEYS.PAIRED_ROOM, cleanUrlRoom);
  } catch {}
} else if (savedPairedRoom) {
  state.pairedRoom = sanitizeRoomSlug(savedPairedRoom);
  state.currentRoom = state.pairedRoom;
} else if (cachedAutoRoom) {
  state.currentRoom = sanitizeRoomSlug(cachedAutoRoom);
} else {
  state.currentRoom = 'NEARBY';
}

el.deviceNameInput.value = initialDeviceName;
syncRoomUi();

const extraInitialRooms = [];
if (cachedAutoRoom && cachedAutoRoom !== state.currentRoom) {
  extraInitialRooms.push(cachedAutoRoom);
}

const mesh = new WebRTCMesh({
  deviceName: initialDeviceName,
  roomCode: state.currentRoom,
  extraRooms: extraInitialRooms,
  onPeersChanged: (peers) => renderPeers(peers),
  onStatusChange: (status, message) => updateConnectionStatus(status, message),
  onPeerRouteInfo: (peerId, routeType) => {
    telemetry.setPeerRoute(peerId, routeType);
    renderPeers(mesh.getPeers());
  },
  onTransferProgress: ({ transferId, peerId, fileName, bytesTransferred, totalBytes, direction, routeType }) => {
    if (el.telemetrySection) el.telemetrySection.hidden = false;

    const key = `${transferId}:${peerId}`;
    if (!state.activeTelemetryKeys.has(key)) {
      state.activeTelemetryKeys.add(key);
      const peer = mesh.getPeers().find((p) => p.peerId === peerId);
      const incoming = mesh.incomingTransfers?.get(transferId);
      const resolvedName =
        fileName ||
        incoming?.fileName ||
        state.queuedFiles.find((f) => f.size === totalBytes)?.name ||
        'File Transfer';

      telemetry.startTransfer({
        transferId,
        peerId,
        peerName: peer?.deviceName || 'Nearby Device',
        fileName: resolvedName,
        totalBytes,
        direction,
        routeType,
      });
    } else {
      telemetry.updateProgress({
        transferId,
        peerId,
        bytesTransferred,
        totalBytes,
        routeType,
      });
    }
  },
  onFileReceived: ({ blob, fileName, fileSize, mimeType, sha256, verified, senderName, transferId, peerId }) => {
    if (el.telemetrySection) el.telemetrySection.hidden = false;
    const key = `${transferId}:${peerId}`;
    state.activeTelemetryKeys.delete(key);
    telemetry.completeTransfer({ transferId, peerId, totalBytes: fileSize });

    addReceivedFile({
      blob,
      fileName,
      fileSize,
      mimeType,
      sha256,
      verified,
      senderName,
    });

    if (verified === false) {
      showToast(`Checksum mismatch on ${fileName}`, 'error');
    } else {
      showToast(`Received ${fileName} from ${senderName}`, 'success');
    }
  },
});

// ---------------------------------------------------------------------------
// Connection Status
// ---------------------------------------------------------------------------

function updateConnectionStatus(status, message) {
  if (!el.statusPill) return;
  const label = el.statusPill.querySelector('.status-label');
  if (label) label.textContent = message || status;
  el.statusPill.classList.remove('status-connecting', 'status-ready', 'status-offline');
  if (status === 'ready') {
    el.statusPill.classList.add('status-ready');
  } else if (status === 'offline-ready') {
    el.statusPill.classList.add('status-offline');
  } else {
    el.statusPill.classList.add('status-connecting');
  }
}

// ---------------------------------------------------------------------------
// Radar Device Bubbles Rendering (Click to Send + Drop on Device)
// ---------------------------------------------------------------------------

function getDeviceGlyph(name = '') {
  const lower = name.toLowerCase();
  if (lower.includes('iphone') || lower.includes('android') || lower.includes('phone')) return '📱';
  if (lower.includes('ipad') || lower.includes('tablet')) return '📲';
  if (lower.includes('mac')) return '💻';
  return '🖥️';
}

function renderPeers(peers) {
  const activeIds = new Set(peers.map((p) => p.peerId));

  for (const id of activeIds) {
    if (!state.knownPeerIds.has(id)) {
      state.knownPeerIds.add(id);
      state.selectedPeerIds.add(id);
    }
  }
  for (const id of [...state.knownPeerIds]) {
    if (!activeIds.has(id)) {
      state.knownPeerIds.delete(id);
      state.selectedPeerIds.delete(id);
    }
  }

  if (el.peerCount) el.peerCount.textContent = String(peers.length);
  if (el.radarEmptyState) el.radarEmptyState.hidden = peers.length > 0;
  if (el.radarHeaderBar) el.radarHeaderBar.hidden = peers.length === 0;
  if (el.selectAllPeersBtn) el.selectAllPeersBtn.hidden = peers.length < 2;

  el.radarList.innerHTML = '';

  peers.forEach((peer) => {
    const isSelected = state.selectedPeerIds.has(peer.peerId);
    const isReady = peer.open;

    const node = document.createElement('button');
    node.type = 'button';
    node.className = `peer-node${isReady ? ' is-ready' : ''}${isSelected ? ' selected' : ''}`;
    node.setAttribute('role', 'listitem');
    node.title = isReady
      ? `Click or drop files to send to ${peer.deviceName}`
      : `Connecting to ${peer.deviceName}…`;

    const statusText = isReady
      ? (peer.routeType === 'lan' ? 'Same Wi‑Fi' : 'Connected')
      : 'Connecting…';

    node.innerHTML = `
      <div class="peer-node-avatar" aria-hidden="true">
        <span>${getDeviceGlyph(peer.deviceName)}</span>
        <span class="peer-node-dot"></span>
      </div>
      <div class="peer-node-name"></div>
      <div class="peer-node-sub">${statusText}</div>
      <div class="peer-node-action">${isReady ? 'Click to Send' : 'Tap to Retry'}</div>
    `;
    node.querySelector('.peer-node-name').textContent = peer.deviceName || 'Nearby Device';

    // Click device bubble -> if ready, immediately pick files & send to this device!
    // If files are already queued, send queued files to this device.
    node.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!isReady) {
        mesh.retryPeerConnection(peer.peerId);
        showToast(`Retrying ${peer.deviceName}…`, 'info');
        return;
      }

      if (state.queuedFiles.length > 0) {
        sendFilesToPeers(state.queuedFiles, [peer.peerId]);
      } else {
        state.directTargetPeerId = peer.peerId;
        el.fileInput.click();
      }
    });

    // Drop directly onto a specific device bubble -> send immediately to it!
    node.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      node.classList.add('drag-target');
    });
    node.addEventListener('dragleave', () => {
      node.classList.remove('drag-target');
    });
    node.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      node.classList.remove('drag-target');
      el.dropZone?.classList.remove('drag-over');
      const dropped = Array.from(e.dataTransfer?.files || []).filter((f) => f && f.size >= 0);
      if (!dropped.length) return;
      if (isReady) {
        sendFilesToPeers(dropped, [peer.peerId]);
      } else {
        queueFiles(dropped, false);
        showToast(`${peer.deviceName} is still connecting — files queued`, 'info');
      }
    });

    el.radarList.appendChild(node);
  });

  updateSelectAllButton(peers);
  updateBroadcastButton();
}

function updateSelectAllButton(peers) {
  if (!el.selectAllPeersBtn || peers.length < 2) return;
  const allSelected = peers.every((p) => state.selectedPeerIds.has(p.peerId));
  el.selectAllPeersBtn.textContent = allSelected ? 'Deselect All' : 'Select All';
}

function updateBroadcastButton() {
  if (!el.broadcastBtn) return;
  const peers = mesh.getPeers();
  const readySelected = peers.filter(
    (p) => p.open && state.selectedPeerIds.has(p.peerId)
  );
  const hasFiles = state.queuedFiles.length > 0;

  if (state.isBroadcasting) {
    el.broadcastBtn.disabled = true;
    el.broadcastBtn.textContent = 'Sending…';
  } else if (!hasFiles) {
    el.broadcastBtn.disabled = true;
    el.broadcastBtn.textContent = 'Send';
  } else if (readySelected.length === 1) {
    el.broadcastBtn.disabled = false;
    el.broadcastBtn.textContent = `Send to ${readySelected[0].deviceName}`;
  } else if (readySelected.length > 1) {
    el.broadcastBtn.disabled = false;
    el.broadcastBtn.textContent = `Send to ${readySelected.length} Devices`;
  } else if (peers.length > 0) {
    el.broadcastBtn.disabled = true;
    el.broadcastBtn.textContent = 'Connecting…';
  } else {
    el.broadcastBtn.disabled = true;
    el.broadcastBtn.textContent = 'Waiting for device…';
  }
}

// ---------------------------------------------------------------------------
// Received Files Inbox
// ---------------------------------------------------------------------------

function addReceivedFile(entry) {
  state.receivedFiles.unshift({
    ...entry,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
  });
  renderReceivedFiles();
}

function downloadBlob(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || 'download';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function renderReceivedFiles() {
  if (!el.receivedSection || !el.receivedList) return;
  el.receivedSection.hidden = state.receivedFiles.length === 0;
  if (el.receivedCount) el.receivedCount.textContent = String(state.receivedFiles.length);
  if (el.receivedSaveAllBtn) el.receivedSaveAllBtn.hidden = state.receivedFiles.length < 2;
  el.receivedList.innerHTML = '';

  for (const item of state.receivedFiles) {
    const card = document.createElement('div');
    card.className = 'received-card';

    const meta = document.createElement('div');
    meta.className = 'received-meta';

    const nameEl = document.createElement('div');
    nameEl.className = 'received-name';
    nameEl.textContent = item.fileName || 'Received File';

    const subEl = document.createElement('div');
    subEl.className = 'received-sub';
    const verifiedTag = item.verified === false ? ' • Checksum mismatch' : ' • Full Quality';
    subEl.textContent = `${formatBytes(item.fileSize)} • From ${item.senderName || 'Peer'}${verifiedTag}`;

    meta.appendChild(nameEl);
    meta.appendChild(subEl);

    const actions = document.createElement('div');
    actions.className = 'received-actions';

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'btn btn-primary btn-xs';
    previewBtn.textContent = 'Preview';
    previewBtn.addEventListener('click', () => {
      previewEngine.openPreview({
        blob: item.blob,
        fileName: item.fileName,
        fileSize: item.fileSize,
        mimeType: item.mimeType,
        sha256: item.sha256,
        senderName: item.senderName,
      });
    });

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.className = 'btn btn-secondary btn-xs';
    saveBtn.textContent = 'Save';
    saveBtn.addEventListener('click', () => downloadBlob(item.blob, item.fileName));

    actions.appendChild(previewBtn);
    actions.appendChild(saveBtn);

    card.appendChild(meta);
    card.appendChild(actions);
    el.receivedList.appendChild(card);
  }
}

// ---------------------------------------------------------------------------
// File Queue & Instant Send
// ---------------------------------------------------------------------------

function renderQueuedFiles() {
  const files = state.queuedFiles;
  if (!files.length) {
    el.queuedFileBar.hidden = true;
    el.queuedFileInfo.textContent = 'No file selected';
    if (el.queuedFileList) el.queuedFileList.innerHTML = '';
    updateBroadcastButton();
    return;
  }

  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  el.queuedFileInfo.textContent =
    files.length === 1
      ? `${files[0].name} (${formatBytes(files[0].size)})`
      : `${files.length} files (${formatBytes(totalBytes)})`;

  if (el.queuedFileList) {
    el.queuedFileList.innerHTML = '';
    files.forEach((file, idx) => {
      const row = document.createElement('div');
      row.className = 'queued-file-item';

      const name = document.createElement('span');
      name.className = 'queued-file-item-name';
      name.textContent = file.name;
      name.title = file.name;

      const size = document.createElement('span');
      size.className = 'queued-file-item-size';
      size.textContent = formatBytes(file.size);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'queued-remove-btn';
      removeBtn.setAttribute('aria-label', `Remove ${file.name}`);
      removeBtn.textContent = '×';
      removeBtn.addEventListener('click', () => {
        state.queuedFiles.splice(idx, 1);
        renderQueuedFiles();
      });

      row.append(name, size, removeBtn);
      el.queuedFileList.appendChild(row);
    });
  }

  el.queuedFileBar.hidden = false;
  updateBroadcastButton();
}

function queueFiles(fileList, append = false) {
  const incoming = Array.from(fileList || []).filter((f) => f && f.size >= 0);
  if (!incoming.length) return;

  state.queuedFiles = append ? [...state.queuedFiles, ...incoming] : incoming;
  el.fileInput.value = '';
  renderQueuedFiles();
}

function clearQueuedFiles() {
  state.queuedFiles = [];
  el.fileInput.value = '';
  renderQueuedFiles();
}

async function sendFilesToPeers(files, targetPeerIds) {
  if (state.isBroadcasting || !files.length) return;
  if (!targetPeerIds.length) {
    showToast('Wait for a device to connect first.', 'info');
    return;
  }

  state.isBroadcasting = true;
  if (el.telemetrySection) el.telemetrySection.hidden = false;
  updateBroadcastButton();

  let sentCount = 0;
  try {
    for (const file of files) {
      const results = await mesh.broadcastFile(file, targetPeerIds);
      let fileOk = false;
      for (const res of results) {
        if (res.status === 'fulfilled') {
          const { transferId, peerId } = res.value;
          state.activeTelemetryKeys.delete(`${transferId}:${peerId}`);
          telemetry.completeTransfer({ transferId, peerId, totalBytes: file.size });
          fileOk = true;
        } else {
          showToast(`Transfer failed for ${file.name}`, 'error');
        }
      }
      if (fileOk) sentCount++;
    }
    if (sentCount > 0) {
      showToast(`Sent ${sentCount} file${sentCount > 1 ? 's' : ''}`, 'success');
    }
  } catch (err) {
    showToast(err?.message || 'Send failed', 'error');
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
// Pair Phone Once Modal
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
  } catch {
    // Offline fallback: link input still visible
  }
}

// ---------------------------------------------------------------------------
// Direct Offline SDP Modal
// ---------------------------------------------------------------------------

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

  el.offlineSdpBtn?.addEventListener('click', openSdpModal);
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

  el.sdpCopyOfferBtn?.addEventListener('click', () =>
    copyText(el.sdpOfferOutput.value, 'Offer')
  );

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
        showToast('Devices paired directly!', 'success');
        closeSdpModal();
      } else {
        throw new Error('Invalid pairing code');
      }
    } catch (err) {
      el.sdpStatusText.textContent = `Error: ${err.message}`;
    }
  });

  el.sdpCopyAnswerBtn?.addEventListener('click', () =>
    copyText(el.sdpAnswerOutput.value, 'Answer')
  );
}

// ---------------------------------------------------------------------------
// Tab Navigation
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

// ---------------------------------------------------------------------------
// Web Share Target Consumption
// ---------------------------------------------------------------------------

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
  } catch (err) {
    console.warn('[RadarShare] Share read failed:', err);
  }
}

// ---------------------------------------------------------------------------
// PWA Install & Service Worker
// ---------------------------------------------------------------------------

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .catch((err) => console.warn('[SW] Registration failed:', err));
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
// Room Switching & Persistent Pairing
// ---------------------------------------------------------------------------

async function switchRoom(nextRoom, rememberAsPaired = true) {
  const code = sanitizeRoomSlug(nextRoom);
  state.currentRoom = code;
  if (rememberAsPaired) {
    state.pairedRoom = code;
    try {
      localStorage.setItem(STORAGE_KEYS.PAIRED_ROOM, code);
    } catch {}
  }
  syncRoomUi();
  await mesh.setRoomCode(code, true);
  if (el.pairModal && !el.pairModal.hidden) {
    await renderPairQr(getRoomShareUrl());
  }
}

async function resetPairedRoom() {
  state.pairedRoom = '';
  try {
    localStorage.removeItem(STORAGE_KEYS.PAIRED_ROOM);
  } catch {}
  const autoRoom = await detectAutoRoomCode();
  state.currentRoom = autoRoom;
  syncRoomUi();
  await mesh.setRoomCode(autoRoom, false);
  if (el.pairModal && !el.pairModal.hidden) {
    await renderPairQr(getRoomShareUrl());
  }
  showToast('Switched back to Wi‑Fi auto-discovery', 'info');
}

// ---------------------------------------------------------------------------
// Events & Fast Boot
// ---------------------------------------------------------------------------

function wireEvents() {
  el.themeToggleBtn?.addEventListener('click', toggleTheme);
  el.tabRadar.addEventListener('click', () => switchTab('radar'));
  el.tabOptical.addEventListener('click', () => switchTab('optical'));

  el.deviceNameInput.addEventListener('change', () => {
    const name = el.deviceNameInput.value.trim() || detectDeviceName();
    el.deviceNameInput.value = name;
    localStorage.setItem(STORAGE_KEYS.DEVICE_NAME, name);
    mesh.setDeviceName(name);
    showToast(`Renamed to "${name}"`, 'info');
  });

  el.joinRoomBtn?.addEventListener('click', async () => {
    await switchRoom(el.roomCodeInput?.value, true);
    showToast(`Saved room ${state.currentRoom} — auto-connects next time`, 'success');
  });

  el.roomCodeInput?.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') {
      await switchRoom(el.roomCodeInput?.value, true);
      showToast(`Saved room ${state.currentRoom} — auto-connects next time`, 'success');
    }
  });

  el.resetPairedRoomBtn?.addEventListener('click', resetPairedRoom);
  el.copyRoomLinkBtn?.addEventListener('click', () => copyText(getRoomShareUrl(), 'Room link'));

  el.openTestTabBtn?.addEventListener('click', () => {
    window.open(getRoomShareUrl(), '_blank', 'noopener');
  });

  let appendNextPick = false;
  el.pickFilesBtn?.addEventListener('click', () => {
    state.directTargetPeerId = null;
    appendNextPick = false;
    el.fileInput.click();
  });

  el.addMoreFilesBtn?.addEventListener('click', () => {
    state.directTargetPeerId = null;
    appendNextPick = true;
    el.fileInput.click();
  });

  el.fileInput.addEventListener('change', () => {
    const picked = Array.from(el.fileInput.files || []).filter((f) => f && f.size >= 0);
    el.fileInput.value = '';
    if (!picked.length) {
      state.directTargetPeerId = null;
      return;
    }

    if (state.directTargetPeerId) {
      const targetId = state.directTargetPeerId;
      state.directTargetPeerId = null;
      sendFilesToPeers(picked, [targetId]);
      return;
    }

    queueFiles(picked, appendNextPick);
    appendNextPick = false;
  });

  // Drag & drop anywhere on the radar stage
  el.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.dropZone.classList.add('drag-over');
  });
  el.dropZone.addEventListener('dragleave', (e) => {
    if (!el.dropZone.contains(e.relatedTarget)) {
      el.dropZone.classList.remove('drag-over');
    }
  });
  el.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.dropZone.classList.remove('drag-over');
    const dropped = Array.from(e.dataTransfer?.files || []).filter((f) => f && f.size >= 0);
    if (!dropped.length) return;

    const readyPeers = mesh.getPeers().filter((p) => p.open);
    if (readyPeers.length === 1 && state.queuedFiles.length === 0) {
      sendFilesToPeers(dropped, [readyPeers[0].peerId]);
    } else {
      queueFiles(dropped, state.queuedFiles.length > 0);
    }
  });

  el.clearFileBtn.addEventListener('click', clearQueuedFiles);
  el.broadcastBtn.addEventListener('click', handleBroadcast);

  el.receivedSaveAllBtn?.addEventListener('click', () => {
    state.receivedFiles.forEach((item, idx) => {
      setTimeout(() => downloadBlob(item.blob, item.fileName), idx * 150);
    });
  });

  el.receivedClearBtn?.addEventListener('click', () => {
    state.receivedFiles = [];
    renderReceivedFiles();
  });

  el.telemetryClearBtn?.addEventListener('click', () => {
    telemetry.clearCompleted();
    if (telemetry.transfers.size === 0 && el.telemetrySection) {
      el.telemetrySection.hidden = true;
    }
  });

  el.selectAllPeersBtn?.addEventListener('click', () => {
    const peers = mesh.getPeers();
    const allSelected = peers.every((p) => state.selectedPeerIds.has(p.peerId));
    if (allSelected) state.selectedPeerIds.clear();
    else peers.forEach((p) => state.selectedPeerIds.add(p.peerId));
    renderPeers(peers);
  });

  wireModals();
  wireInstallButton();

  window.addEventListener('beforeunload', () => {
    mesh.destroy();
  });
}

async function boot() {
  const initialTheme = document.documentElement.getAttribute('data-theme') || 'light';
  applyTheme(initialTheme);

  registerServiceWorker();
  wireEvents();
  opticalBeam.init?.();
  consumeSharedFilesIfPresent();

  // Start signaling IMMEDIATELY (0ms delay!)
  mesh.start();

  // Detect Wi-Fi public IP room in the background (never blocks startup!)
  detectAutoRoomCode().then((autoRoom) => {
    if (!autoRoom || autoRoom === 'NEARBY') return;
    try {
      localStorage.setItem(STORAGE_KEYS.LAST_AUTO_ROOM, autoRoom);
    } catch {}

    if (state.pairedRoom) {
      // Keep paired room primary AND also listen on Wi-Fi room simultaneously!
      mesh.addRoom(autoRoom);
    } else if (autoRoom !== state.currentRoom) {
      state.currentRoom = autoRoom;
      syncRoomUi();
      mesh.setRoomCode(autoRoom, false);
    }
  });
}

boot();

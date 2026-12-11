/**
 * RadarShare — Main Application Orchestrator
 * Wires WebRTCMesh, PreviewEngine, TelemetryDashboard, OpticalBeam,
 * PWA Install/SW, and Web Share Target IndexedDB consumption.
 */

import { WebRTCMesh, detectDeviceName } from './webrtc-mesh.js';
import { PreviewEngine } from './preview-engine.js';
import { TelemetryDashboard, formatBytes } from './telemetry.js';
import { OpticalBeam } from './optical-beam.js';

const STORAGE_KEYS = {
  DEVICE_NAME: 'radarshare.deviceName',
  ROOM_CODE: 'radarshare.roomCode',
};

const SHARE_DB_NAME = 'radarshare-share-db';
const SHARE_STORE_NAME = 'shared-files';

// ---------------------------------------------------------------------------
// DOM References
// ---------------------------------------------------------------------------

const el = {
  // Install banner
  installBanner: document.getElementById('install-banner'),
  installBtn: document.getElementById('install-btn'),
  installDismissBtn: document.getElementById('install-dismiss-btn'),

  // Header
  deviceNameInput: document.getElementById('device-name-input'),
  roomCodeInput: document.getElementById('room-code-input'),
  joinRoomBtn: document.getElementById('join-room-btn'),
  copyRoomLinkBtn: document.getElementById('copy-room-link-btn'),
  emptyRoomLabel: document.getElementById('empty-room-label'),
  offlineSdpBtn: document.getElementById('offline-sdp-btn'),
  statusPill: document.getElementById('connection-status-pill'),

  // Navigation
  tabRadar: document.getElementById('tab-radar'),
  tabOptical: document.getElementById('tab-optical'),
  panelRadar: document.getElementById('panel-radar'),
  panelOptical: document.getElementById('panel-optical'),

  // Radar & Drop Zone
  dropZone: document.getElementById('drop-zone'),
  fileInput: document.getElementById('file-input'),
  queuedFileBar: document.getElementById('queued-file-bar'),
  queuedFileInfo: document.getElementById('queued-file-info'),
  clearFileBtn: document.getElementById('clear-file-btn'),
  broadcastBtn: document.getElementById('broadcast-btn'),
  receivedSection: document.getElementById('received-section'),
  receivedList: document.getElementById('received-list'),
  receivedClearBtn: document.getElementById('received-clear-btn'),
  radarList: document.getElementById('radar-list'),
  radarEmptyState: document.getElementById('radar-empty-state'),
  selectAllPeersBtn: document.getElementById('select-all-peers-btn'),
  peerCount: document.getElementById('peer-count'),

  // Telemetry
  telemetrySummary: document.getElementById('telemetry-summary'),
  telemetryGrid: document.getElementById('telemetry-grid'),

  // Direct SDP Modal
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

  // Preview Modal
  previewModal: document.getElementById('preview-modal'),
  previewStage: document.getElementById('preview-stage'),
  previewFilename: document.getElementById('preview-filename'),
  previewFilesize: document.getElementById('preview-filesize'),
  previewSha256: document.getElementById('preview-sha256'),
  previewSenderName: document.getElementById('preview-sender-name'),
  previewSaveBtn: document.getElementById('preview-save-btn'),
  previewCloseBtn: document.getElementById('preview-close-btn'),
  previewZoomControls: document.getElementById('preview-zoom-controls'),

  // Optical Beam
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
};

// ---------------------------------------------------------------------------
// Toast Helper
// ---------------------------------------------------------------------------

function showToast(message, type = 'info') {
  if (!el.toastContainer) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  el.toastContainer.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('toast-leaving');
    setTimeout(() => toast.remove(), 260);
  }, 3600);
}

// ---------------------------------------------------------------------------
// Core Module Initialization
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
      senderName: senderName || 'Optical Light-Beam',
    });
    showToast(`Optical beam received: ${fileName}`, 'success');
  },
  onToast: (msg, type) => showToast(msg, type),
});

const initialDeviceName =
  localStorage.getItem(STORAGE_KEYS.DEVICE_NAME) || detectDeviceName();
const urlRoom = new URLSearchParams(window.location.search).get('room');
const initialRoomCode =
  urlRoom || localStorage.getItem(STORAGE_KEYS.ROOM_CODE) || 'RADAR-101';

el.deviceNameInput.value = initialDeviceName;
el.roomCodeInput.value = initialRoomCode;
if (el.emptyRoomLabel) el.emptyRoomLabel.textContent = initialRoomCode;

const mesh = new WebRTCMesh({
  deviceName: initialDeviceName,
  roomCode: initialRoomCode,
  onPeersChanged: (peers) => renderPeers(peers),
  onStatusChange: (status, message) => updateConnectionStatus(status, message),
  onPeerRouteInfo: (peerId, routeType) => {
    telemetry.setPeerRoute(peerId, routeType);
    renderPeers(mesh.getPeers());
  },
  onTransferProgress: ({ transferId, peerId, bytesTransferred, totalBytes, direction, routeType }) => {
    const key = `${transferId}:${peerId}`;
    if (!state.activeTelemetryKeys.has(key)) {
      state.activeTelemetryKeys.add(key);
      const peer = mesh.getPeers().find((p) => p.peerId === peerId);
      const incoming = mesh.incomingTransfers?.get(transferId);
      const fileName =
        incoming?.fileName ||
        state.queuedFiles.find((f) => f.size === totalBytes)?.name ||
        'Incoming File';

      telemetry.startTransfer({
        transferId,
        peerId,
        peerName: peer?.deviceName || 'Nearby Device',
        fileName,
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
      showToast(`Warning: SHA-256 mismatch on ${fileName}`, 'error');
    } else {
      showToast(`Received ${fileName} from ${senderName}`, 'success');
    }
  },
});

// ---------------------------------------------------------------------------
// Connection Status Pill
// ---------------------------------------------------------------------------

function updateConnectionStatus(status, message) {
  if (!el.statusPill) return;
  const label = el.statusPill.querySelector('.status-label');
  if (label) {
    label.textContent = message || status;
  }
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
// Nearby Peers Radar Rendering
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

  // Auto-select newly discovered peers; prune disconnected ones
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

  el.peerCount.textContent = String(peers.length);
  el.radarEmptyState.hidden = peers.length > 0;
  el.radarList.innerHTML = '';

  peers.forEach((peer) => {
    const isSelected = state.selectedPeerIds.has(peer.peerId);
    const card = document.createElement('button');
    card.type = 'button';
    card.className = `peer-card${isSelected ? ' selected' : ''}`;
    card.setAttribute('role', 'listitem');
    card.setAttribute('aria-pressed', String(isSelected));

    const routeLabel =
      peer.routeType === 'lan'
        ? 'LOCAL LAN'
        : peer.routeType === 'wan'
        ? 'P2P WAN'
        : 'P2P READY';
    const routeClass = peer.routeType === 'lan' ? 'badge-lan' : 'badge-p2p';

    card.innerHTML = `
      <div class="peer-avatar" aria-hidden="true">${getDeviceGlyph(peer.deviceName)}</div>
      <div class="peer-info">
        <div class="peer-name"></div>
        <div class="peer-meta">
          <span class="peer-badge ${routeClass}">${routeLabel}</span>
          <span class="peer-transport">${peer.transport === 'direct-sdp' ? 'Direct SDP' : 'WebRTC Mesh'}</span>
        </div>
      </div>
      <div class="peer-check" aria-hidden="true">${isSelected ? '✓' : ''}</div>
    `;
    card.querySelector('.peer-name').textContent = peer.deviceName || 'Nearby Device';

    card.addEventListener('click', () => {
      if (state.selectedPeerIds.has(peer.peerId)) {
        state.selectedPeerIds.delete(peer.peerId);
      } else {
        state.selectedPeerIds.add(peer.peerId);
      }
      renderPeers(mesh.getPeers());
      updateBroadcastButton();
    });

    el.radarList.appendChild(card);
  });

  updateSelectAllButton(peers);
  updateBroadcastButton();
}

function updateSelectAllButton(peers) {
  if (!el.selectAllPeersBtn) return;
  if (peers.length === 0) {
    el.selectAllPeersBtn.disabled = true;
    el.selectAllPeersBtn.textContent = 'Select All';
    return;
  }
  el.selectAllPeersBtn.disabled = false;
  const allSelected = peers.every((p) => state.selectedPeerIds.has(p.peerId));
  el.selectAllPeersBtn.textContent = allSelected ? 'Deselect All' : 'Select All';
}

function updateBroadcastButton() {
  if (!el.broadcastBtn) return;
  const hasFiles = state.queuedFiles.length > 0;
  const targetCount = state.selectedPeerIds.size;
  el.broadcastBtn.disabled = state.isBroadcasting || !hasFiles || targetCount === 0;
  el.broadcastBtn.textContent = state.isBroadcasting
    ? 'Broadcasting…'
    : targetCount > 0
    ? `Send to ${targetCount} Device${targetCount > 1 ? 's' : ''}`
    : 'Select a Device';
}

function addReceivedFile(entry) {
  state.receivedFiles.unshift({
    ...entry,
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    receivedAt: new Date(),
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
    const verifiedTag = item.verified === false ? ' • ⚠ Checksum mismatch' : ' • ✓ Lossless';
    subEl.textContent = `${formatBytes(item.fileSize)} • From ${item.senderName || 'Peer'}${verifiedTag}`;

    meta.appendChild(nameEl);
    meta.appendChild(subEl);

    const actions = document.createElement('div');
    actions.className = 'received-actions';

    const previewBtn = document.createElement('button');
    previewBtn.type = 'button';
    previewBtn.className = 'btn btn-primary btn-sm';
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
    saveBtn.className = 'btn btn-secondary btn-sm';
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
// File Queue & 1-to-Many Broadcast
// ---------------------------------------------------------------------------

function queueFiles(fileList) {
  const incoming = Array.from(fileList || []).filter((f) => f && f.size >= 0);
  if (!incoming.length) return;

  state.queuedFiles = incoming;
  const totalBytes = incoming.reduce((sum, f) => sum + f.size, 0);
  const summary =
    incoming.length === 1
      ? `${incoming[0].name} (${formatBytes(incoming[0].size)})`
      : `${incoming.length} files queued (${formatBytes(totalBytes)})`;

  el.queuedFileInfo.textContent = summary;
  el.queuedFileBar.hidden = false;

  // Also pass single file to Optical Beam sender convenience
  if (incoming.length === 1) {
    opticalBeam.setSenderFile(incoming[0]);
  }

  updateBroadcastButton();
}

function clearQueuedFiles() {
  state.queuedFiles = [];
  el.fileInput.value = '';
  el.queuedFileBar.hidden = true;
  el.queuedFileInfo.textContent = 'No file selected';
  updateBroadcastButton();
}

async function handleBroadcast() {
  if (state.isBroadcasting || !state.queuedFiles.length) return;
  const targetPeerIds = [...state.selectedPeerIds];
  if (!targetPeerIds.length) {
    showToast('Select at least one nearby device first.', 'info');
    return;
  }

  state.isBroadcasting = true;
  updateBroadcastButton();

  try {
    for (const file of state.queuedFiles) {
      const results = await mesh.broadcastFile(file, targetPeerIds);
      for (const res of results) {
        if (res.status === 'fulfilled') {
          const { transferId, peerId } = res.value;
          state.activeTelemetryKeys.delete(`${transferId}:${peerId}`);
          telemetry.completeTransfer({ transferId, peerId, totalBytes: file.size });
        } else {
          showToast(`Failed sending ${file.name} to a peer`, 'error');
        }
      }
    }
    showToast(`Broadcast complete (${state.queuedFiles.length} file${state.queuedFiles.length > 1 ? 's' : ''})`, 'success');
  } catch (err) {
    showToast(err?.message || 'Broadcast failed', 'error');
  } finally {
    state.isBroadcasting = false;
    updateBroadcastButton();
  }
}

// ---------------------------------------------------------------------------
// Direct Offline SDP Modal Wiring
// ---------------------------------------------------------------------------

function openSdpModal() {
  el.sdpModal.hidden = false;
  el.sdpModal.classList.add('is-open');
}

function closeSdpModal() {
  el.sdpModal.classList.remove('is-open');
  el.sdpModal.hidden = true;
}

async function copyText(text, label) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${label} copied to clipboard`, 'success');
  } catch {
    showToast(`Could not copy ${label}`, 'error');
  }
}

function wireSdpModal() {
  el.offlineSdpBtn.addEventListener('click', openSdpModal);
  el.sdpCloseBtn.addEventListener('click', closeSdpModal);
  el.sdpModal.addEventListener('click', (e) => {
    if (e.target === el.sdpModal) closeSdpModal();
  });

  el.sdpCreateOfferBtn.addEventListener('click', async () => {
    try {
      el.sdpStatusText.textContent = 'Gathering local ICE candidates…';
      const offer = await mesh.createDirectOffer();
      el.sdpOfferOutput.value = offer;
      el.sdpStatusText.textContent = 'Offer ready! Copy and send it to the other device.';
    } catch (err) {
      el.sdpStatusText.textContent = `Offer failed: ${err.message}`;
    }
  });

  el.sdpCopyOfferBtn.addEventListener('click', () =>
    copyText(el.sdpOfferOutput.value, 'Offer SDP')
  );

  el.sdpAcceptRemoteBtn.addEventListener('click', async () => {
    const raw = el.sdpRemoteInput.value.trim();
    if (!raw) return;

    try {
      el.sdpStatusText.textContent = 'Processing remote SDP…';
      // Peek to see if offer or answer
      const decoded = JSON.parse(atob(raw));
      if (decoded?.sdp?.type === 'offer') {
        const answer = await mesh.acceptDirectOfferAndCreateAnswer(raw);
        el.sdpAnswerOutput.value = answer;
        el.sdpStatusText.textContent = 'Answer generated! Copy and send it back to the initiator.';
      } else if (decoded?.sdp?.type === 'answer') {
        await mesh.acceptDirectAnswer(raw);
        el.sdpStatusText.textContent = 'Direct P2P connection established!';
        showToast('Direct Offline P2P connected!', 'success');
        closeSdpModal();
      } else {
        throw new Error('Unrecognized SDP payload');
      }
    } catch (err) {
      el.sdpStatusText.textContent = `SDP error: ${err.message}`;
    }
  });

  el.sdpCopyAnswerBtn.addEventListener('click', () =>
    copyText(el.sdpAnswerOutput.value, 'Answer SDP')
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

  if (isRadar) {
    opticalBeam.stopAll();
  }
}

// ---------------------------------------------------------------------------
// Web Share Target Consumption (IndexedDB populated by sw.js)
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
        files.push(
          new File([body], 'shared-note.txt', {
            type: 'text/plain',
            lastModified: Date.now(),
          })
        );
      }
    }

    if (files.length) {
      queueFiles(files);
      showToast(`Loaded ${files.length} file${files.length > 1 ? 's' : ''} from OS Share Sheet`, 'success');
    }

    // Clean URL without reloading
    const cleanUrl = window.location.pathname;
    window.history.replaceState({}, document.title, cleanUrl);
  } catch (err) {
    console.warn('[RadarShare] Could not read shared payload:', err);
  }
}

// ---------------------------------------------------------------------------
// PWA Install Banner & Service Worker
// ---------------------------------------------------------------------------

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('./sw.js', { scope: './' })
      .catch((err) => console.warn('[SW] Registration failed:', err));
  });
}

function wireInstallBanner() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    el.installBanner.hidden = false;
  });

  el.installBtn.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    el.installBanner.hidden = true;
  });

  el.installDismissBtn.addEventListener('click', () => {
    el.installBanner.hidden = true;
  });

  window.addEventListener('appinstalled', () => {
    state.deferredInstallPrompt = null;
    el.installBanner.hidden = true;
    showToast('RadarShare installed!', 'success');
  });
}

// ---------------------------------------------------------------------------
// Event Wiring & Startup
// ---------------------------------------------------------------------------

function wireEvents() {
  // Tabs
  el.tabRadar.addEventListener('click', () => switchTab('radar'));
  el.tabOptical.addEventListener('click', () => switchTab('optical'));

  // Device Name & Room Code
  el.deviceNameInput.addEventListener('change', () => {
    const name = el.deviceNameInput.value.trim() || detectDeviceName();
    el.deviceNameInput.value = name;
    localStorage.setItem(STORAGE_KEYS.DEVICE_NAME, name);
    mesh.setDeviceName(name);
    showToast(`Device renamed to "${name}"`, 'info');
  });

  const handleJoinRoom = async () => {
    const code = (el.roomCodeInput.value.trim() || 'RADAR-101').toUpperCase();
    el.roomCodeInput.value = code;
    if (el.emptyRoomLabel) el.emptyRoomLabel.textContent = code;
    localStorage.setItem(STORAGE_KEYS.ROOM_CODE, code);
    await mesh.setRoomCode(code);
    showToast(`Joined room ${code}`, 'info');
  };

  el.joinRoomBtn.addEventListener('click', handleJoinRoom);
  el.roomCodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleJoinRoom();
  });

  el.copyRoomLinkBtn?.addEventListener('click', () => {
    const code = (el.roomCodeInput.value.trim() || 'RADAR-101').toUpperCase();
    const shareUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`;
    copyText(shareUrl, 'Room link');
  });

  // Drop Zone & File Picker
  el.dropZone.addEventListener('click', () => el.fileInput.click());
  el.dropZone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.fileInput.click();
    }
  });
  el.fileInput.addEventListener('change', () => queueFiles(el.fileInput.files));

  el.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.dropZone.classList.add('drag-over');
  });
  el.dropZone.addEventListener('dragleave', () => {
    el.dropZone.classList.remove('drag-over');
  });
  el.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    el.dropZone.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) {
      queueFiles(e.dataTransfer.files);
    }
  });

  el.clearFileBtn.addEventListener('click', clearQueuedFiles);
  el.broadcastBtn.addEventListener('click', handleBroadcast);

  el.receivedClearBtn?.addEventListener('click', () => {
    state.receivedFiles = [];
    renderReceivedFiles();
  });

  el.selectAllPeersBtn.addEventListener('click', () => {
    const peers = mesh.getPeers();
    const allSelected = peers.every((p) => state.selectedPeerIds.has(p.peerId));
    if (allSelected) {
      state.selectedPeerIds.clear();
    } else {
      peers.forEach((p) => state.selectedPeerIds.add(p.peerId));
    }
    renderPeers(peers);
  });

  wireSdpModal();
  wireInstallBanner();
}

async function boot() {
  registerServiceWorker();
  wireEvents();
  opticalBeam.init();
  await consumeSharedFilesIfPresent();
  await mesh.start();
}

boot();

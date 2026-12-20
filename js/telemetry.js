/**
 * RadarShare — Clean Transfer Progress & Speed Tracker
 * Live speed, ETA, human-readable connection badges, and 1-click Cancel button.
 */

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx++;
  }
  return `${val.toFixed(val >= 100 ? 1 : 2)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 B/s';
  return `${formatBytes(bytesPerSec)}/s`;
}

export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '—';
  if (seconds < 1) return '< 1s';
  if (seconds < 60) return `${Math.ceil(seconds)}s left`;
  const m = Math.floor(seconds / 60);
  const s = Math.ceil(seconds % 60);
  return `${m}m ${s}s left`;
}

export class TelemetryDashboard {
  constructor({ gridEl, summaryEl, onCancelTransfer } = {}) {
    this.gridEl = gridEl;
    this.summaryEl = summaryEl;
    this.onCancelTransfer = onCancelTransfer || (() => {});
    this.cards = new Map(); // key = `${transferId}:${peerId}`
    this.totalBytesMoved = 0;
  }

  _key(transferId, peerId) {
    return `${transferId}:${peerId}`;
  }

  startTransfer({
    transferId,
    peerId,
    deviceName,
    fileName,
    totalBytes,
    direction = 'send',
    routeType = 'unknown',
  }) {
    const key = this._key(transferId, peerId);
    if (this.cards.has(key)) return;

    const now = performance.now();
    const cardEl = document.createElement('div');
    cardEl.className = 'telemetry-card';
    cardEl.dataset.key = key;

    cardEl.innerHTML = `
      <div class="telemetry-card-head">
        <div class="telemetry-peer-info">
          <span class="telemetry-peer-name"></span>
          <span class="telemetry-dir-badge"></span>
        </div>
        <div class="telemetry-head-actions">
          <span class="route-pill"></span>
          <button type="button" class="btn-cancel-transfer" title="Stop this transfer">Cancel</button>
        </div>
      </div>
      <div class="telemetry-file-row">
        <span class="telemetry-file-name"></span>
        <span class="telemetry-file-size"></span>
      </div>
      <div class="telemetry-bar-track">
        <div class="telemetry-bar-fill"></div>
      </div>
      <div class="telemetry-metrics">
        <span class="metric-bytes">0 B / ${formatBytes(totalBytes)}</span>
        <div class="metric-right">
          <span class="metric-speed">Starting…</span>
          <span class="metric-eta"></span>
        </div>
      </div>
    `;

    cardEl.querySelector('.telemetry-peer-name').textContent = deviceName || 'Nearby Device';

    const dirBadge = cardEl.querySelector('.telemetry-dir-badge');
    dirBadge.textContent = direction === 'receive' ? 'Receiving' : 'Sending';
    dirBadge.classList.add(direction === 'receive' ? 'dir-recv' : 'dir-send');

    cardEl.querySelector('.telemetry-file-name').textContent = fileName;
    cardEl.querySelector('.telemetry-file-size').textContent = formatBytes(totalBytes);

    const cancelBtn = cardEl.querySelector('.btn-cancel-transfer');
    cancelBtn.addEventListener('click', () => {
      this.onCancelTransfer(transferId);
    });

    const routePill = cardEl.querySelector('.route-pill');
    this._applyRoutePill(routePill, routeType);

    if (this.gridEl) {
      this.gridEl.prepend(cardEl);
    }

    this.cards.set(key, {
      transferId,
      peerId,
      deviceName,
      fileName,
      totalBytes,
      direction,
      routeType,
      bytesTransferred: 0,
      lastBytes: 0,
      startedAt: now,
      lastTickAt: now,
      smoothedSpeed: 0,
      done: false,
      canceled: false,
      el: cardEl,
      barFillEl: cardEl.querySelector('.telemetry-bar-fill'),
      bytesEl: cardEl.querySelector('.metric-bytes'),
      speedEl: cardEl.querySelector('.metric-speed'),
      etaEl: cardEl.querySelector('.metric-eta'),
      routePillEl: routePill,
      cancelBtnEl: cancelBtn,
    });

    this._renderSummary();
  }

  updateProgress({ transferId, peerId, bytesTransferred, totalBytes, routeType }) {
    const key = this._key(transferId, peerId);
    const card = this.cards.get(key);
    if (!card || card.done || card.canceled) return;

    const now = performance.now();
    const dtSec = (now - card.lastTickAt) / 1000;
    const deltaBytes = Math.max(0, bytesTransferred - card.lastBytes);

    if (routeType && routeType !== card.routeType) {
      card.routeType = routeType;
      this._applyRoutePill(card.routePillEl, routeType);
    }

    if (dtSec >= 0.14 || bytesTransferred >= totalBytes) {
      const instantSpeed = dtSec > 0 ? deltaBytes / dtSec : 0;
      card.smoothedSpeed =
        card.smoothedSpeed > 0 ? card.smoothedSpeed * 0.65 + instantSpeed * 0.35 : instantSpeed;

      card.lastTickAt = now;
      card.lastBytes = bytesTransferred;
      card.bytesTransferred = bytesTransferred;
      card.totalBytes = totalBytes || card.totalBytes;

      const pct = card.totalBytes > 0 ? Math.min(100, (bytesTransferred / card.totalBytes) * 100) : 100;
      card.barFillEl.style.width = `${pct.toFixed(1)}%`;
      card.bytesEl.textContent = `${formatBytes(bytesTransferred)} / ${formatBytes(card.totalBytes)} (${pct.toFixed(0)}%)`;
      card.speedEl.textContent = formatSpeed(card.smoothedSpeed);

      const remaining = Math.max(0, card.totalBytes - bytesTransferred);
      const etaSec = card.smoothedSpeed > 0 ? remaining / card.smoothedSpeed : -1;
      card.etaEl.textContent = etaSec >= 0 ? formatEta(etaSec) : '';

      this._renderSummary();
    }
  }

  updateRouteForPeer(peerId, routeType) {
    for (const card of this.cards.values()) {
      if (card.peerId === peerId && !card.done && !card.canceled) {
        card.routeType = routeType;
        this._applyRoutePill(card.routePillEl, routeType);
      }
    }
  }

  completeTransfer({ transferId, peerId, totalBytes }) {
    const key = this._key(transferId, peerId);
    const card = this.cards.get(key);
    if (!card || card.done || card.canceled) return;

    card.done = true;
    const finalBytes = totalBytes ?? card.totalBytes;
    const elapsedSec = Math.max(0.05, (performance.now() - card.startedAt) / 1000);
    const avgSpeed = finalBytes / elapsedSec;

    card.bytesTransferred = finalBytes;
    card.smoothedSpeed = 0;
    this.totalBytesMoved += finalBytes;

    card.el.classList.add('telemetry-done');
    card.barFillEl.style.width = '100%';
    card.bytesEl.textContent = `${formatBytes(finalBytes)} • Done`;
    card.speedEl.textContent = `Avg ${formatSpeed(avgSpeed)}`;
    card.etaEl.textContent = `in ${elapsedSec.toFixed(1)}s`;
    if (card.cancelBtnEl) card.cancelBtnEl.hidden = true;

    this._renderSummary();
  }

  cancelTransferCard({ transferId, peerId, byRemote = false }) {
    for (const card of this.cards.values()) {
      if (card.transferId === transferId && (!peerId || card.peerId === peerId)) {
        if (card.done || card.canceled) continue;
        card.canceled = true;
        card.smoothedSpeed = 0;
        card.el.classList.add('telemetry-canceled');
        card.speedEl.textContent = byRemote ? 'Canceled by other device' : 'Canceled';
        card.etaEl.textContent = '';
        if (card.cancelBtnEl) card.cancelBtnEl.hidden = true;
      }
    }
    this._renderSummary();
  }

  clearCompleted() {
    for (const [key, card] of this.cards.entries()) {
      if (card.done || card.canceled) {
        card.el.remove();
        this.cards.delete(key);
      }
    }
    this._renderSummary();
  }

  hasCards() {
    return this.cards.size > 0;
  }

  _applyRoutePill(el, routeType) {
    if (!el) return;
    el.classList.remove('route-lan', 'route-p2p', 'route-relay', 'route-unknown');
    if (routeType === 'lan-turbo') {
      el.classList.add('route-lan');
      el.textContent = 'LAN Turbo • Offline';
    } else if (routeType === 'lan') {
      el.classList.add('route-lan');
      el.textContent = 'Direct Wi-Fi';
    } else if (routeType === 'p2p') {
      el.classList.add('route-p2p');
      el.textContent = 'Direct P2P';
    } else if (routeType === 'relay') {
      el.classList.add('route-relay');
      el.textContent = 'Cloud Relay';
    } else {
      el.classList.add('route-unknown');
      el.textContent = 'Connecting…';
    }
  }

  _renderSummary() {
    if (!this.summaryEl) return;
    let activeCount = 0;
    let aggregateSpeed = 0;
    let activeBytes = 0;

    for (const card of this.cards.values()) {
      if (!card.done && !card.canceled) {
        activeCount++;
        aggregateSpeed += card.smoothedSpeed;
        activeBytes += card.bytesTransferred;
      }
    }

    const totalMoved = this.totalBytesMoved + activeBytes;
    this.summaryEl.innerHTML = `
      <div class="summary-stat">
        <span class="summary-label">Active</span>
        <strong class="summary-value">${activeCount}</strong>
      </div>
      <div class="summary-stat">
        <span class="summary-label">Speed</span>
        <strong class="summary-value">${formatSpeed(aggregateSpeed)}</strong>
      </div>
      <div class="summary-stat">
        <span class="summary-label">Transferred</span>
        <strong class="summary-value">${formatBytes(totalMoved)}</strong>
      </div>
    `;
  }
}

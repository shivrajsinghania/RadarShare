/**
 * Real-Time Speed, Size & Data Telemetry Dashboard for RadarShare.
 * Tracks concurrent per-device transfers and renders live speed, ETA,
 * route type (LAN vs WAN), and aggregate throughput telemetry.
 */

const SAMPLE_WINDOW_MS = 250;
const STYLE_ELEMENT_ID = 'radarshare-telemetry-styles';

/**
 * Format a byte count into a human-readable binary unit string (B, KB, MB, GB, TB).
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(
    Math.floor(Math.log(bytes) / Math.log(1024)),
    units.length - 1
  );
  if (exponent === 0) {
    return `${Math.round(bytes)} B`;
  }
  const value = bytes / Math.pow(1024, exponent);
  return `${value.toFixed(2)} ${units[exponent]}`;
}

/**
 * Format a transfer rate in bytes/sec into a human-readable speed string (e.g. MB/s, KB/s).
 * @param {number} bytesPerSec
 * @returns {string}
 */
export function formatSpeed(bytesPerSec) {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) {
    return '0.00 KB/s';
  }
  if (bytesPerSec < 1024) {
    return `${Math.round(bytesPerSec)} B/s`;
  }
  return `${formatBytes(bytesPerSec)}/s`;
}

/**
 * Format remaining seconds into a concise ETA string.
 * @param {number|null} seconds
 * @returns {string}
 */
function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return 'Calculating...';
  }
  if (seconds < 60) {
    return `~${seconds.toFixed(1)}s left`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (mins < 60) {
    return `~${mins}m ${secs}s left`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `~${hours}h ${remMins}m left`;
}

/**
 * Format elapsed milliseconds into a readable duration string.
 * @param {number} ms
 * @returns {string}
 */
function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) {
    return '0.00s';
  }
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  const secs = ms / 1000;
  if (secs < 60) {
    return `${secs.toFixed(2)}s`;
  }
  const mins = Math.floor(secs / 60);
  const remSecs = (secs % 60).toFixed(1);
  return `${mins}m ${remSecs}s`;
}

/**
 * Format exact byte count with locale thousands separators.
 * @param {number} bytes
 * @returns {string}
 */
function formatExactBytes(bytes) {
  const safe = Number.isFinite(bytes) && bytes >= 0 ? Math.round(bytes) : 0;
  return `${safe.toLocaleString('en-US')} B`;
}

/**
 * Return pill metadata for a given routeType.
 * @param {'lan'|'wan'|'unknown'} routeType
 */
function getRoutePillInfo(routeType) {
  switch (routeType) {
    case 'lan':
      return {
        label: 'DIRECT LOCAL LAN • 0 MB INTERNET USED',
        className: 'telemetry-pill--lan',
      };
    case 'relay':
      return {
        label: 'INSTANT RELAY • CONNECTED',
        className: 'telemetry-pill--wan',
      };
    case 'wan':
      return {
        label: 'P2P RELAY / INTERNET',
        className: 'telemetry-pill--wan',
      };
    default:
      return {
        label: 'P2P DIRECT',
        className: 'telemetry-pill--unknown',
      };
  }
}

/**
 * Inject default scoped styles once into document.head so telemetry cards
 * and summary bar render cleanly even without external CSS rules.
 */
function ensureStylesInjected() {
  if (typeof document === 'undefined') return;
  if (document.getElementById(STYLE_ELEMENT_ID)) return;

  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .telemetry-summary-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 12px;
      border-radius: 8px;
      background: var(--surface-2, #18181b);
      border: 1px solid var(--border, #27272a);
      color: var(--text, #fafafa);
      font-variant-numeric: tabular-nums;
    }
    .telemetry-summary-metrics {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 16px;
    }
    .telemetry-summary-item {
      display: flex;
      flex-direction: column;
      gap: 1px;
    }
    .telemetry-summary-label {
      font-size: 10.5px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted, #71717a);
    }
    .telemetry-summary-value {
      font-size: 13px;
      font-weight: 600;
      color: var(--text, #fafafa);
    }
    .telemetry-card {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding: 13px 15px;
      border-radius: 10px;
      background: var(--surface-2, #18181b);
      border: 1px solid var(--border, #27272a);
      color: var(--text, #fafafa);
      font-variant-numeric: tabular-nums;
      transition: border-color 0.2s ease, background-color 0.2s ease;
    }
    .telemetry-card--completed {
      border-color: var(--green-border, rgba(22, 163, 74, 0.35));
      background: var(--green-soft, rgba(22, 163, 74, 0.08));
    }
    .telemetry-card--error {
      border-color: var(--red-border, rgba(239, 68, 68, 0.4));
      background: var(--red-soft, rgba(239, 68, 68, 0.08));
    }
    .telemetry-card-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .telemetry-peer-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .telemetry-peer-name {
      font-weight: 600;
      font-size: 13.5px;
      color: var(--text, #fafafa);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .telemetry-direction-badge {
      font-size: 10.5px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 9999px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
    }
    .telemetry-direction--send {
      background: var(--accent-soft, rgba(37, 99, 235, 0.12));
      color: var(--accent, #2563eb);
      border: 1px solid var(--accent-border, rgba(37, 99, 235, 0.28));
    }
    .telemetry-direction--receive {
      background: var(--green-soft, rgba(22, 163, 74, 0.12));
      color: var(--green, #16a34a);
      border: 1px solid var(--green-border, rgba(22, 163, 74, 0.3));
    }
    .telemetry-pill {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.04em;
      padding: 2px 8px;
      border-radius: 9999px;
      white-space: nowrap;
    }
    .telemetry-pill--lan {
      background: var(--green-soft, rgba(22, 163, 74, 0.12));
      color: var(--green, #16a34a);
      border: 1px solid var(--green-border, rgba(22, 163, 74, 0.32));
    }
    .telemetry-pill--wan {
      background: var(--amber-soft, rgba(217, 119, 6, 0.12));
      color: var(--amber, #d97706);
      border: 1px solid var(--amber-border, rgba(217, 119, 6, 0.32));
    }
    .telemetry-pill--unknown {
      background: var(--surface, #111113);
      color: var(--text-secondary, #a1a1aa);
      border: 1px solid var(--border, #27272a);
    }
    .telemetry-file-info {
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .telemetry-file-name {
      font-size: 13px;
      font-weight: 500;
      color: var(--text, #fafafa);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .telemetry-file-size {
      font-size: 11.5px;
      color: var(--text-secondary, #a1a1aa);
    }
    .telemetry-progress-track {
      width: 100%;
      height: 7px;
      border-radius: 9999px;
      background: var(--border, #27272a);
      overflow: hidden;
    }
    .telemetry-progress-fill {
      height: 100%;
      width: 0%;
      border-radius: 9999px;
      background: linear-gradient(90deg, var(--accent, #2563eb), var(--green, #16a34a));
      transition: width 120ms linear;
    }
    .telemetry-card--completed .telemetry-progress-fill {
      background: var(--green, #16a34a);
    }
    .telemetry-card--error .telemetry-progress-fill {
      background: var(--red, #ef4444);
    }
    .telemetry-stats-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 12px;
      color: var(--text-secondary, #a1a1aa);
      flex-wrap: wrap;
    }
    .telemetry-speed-eta {
      display: flex;
      align-items: center;
      gap: 10px;
      font-weight: 600;
      color: var(--text, #fafafa);
    }
    .telemetry-eta {
      font-weight: 400;
      color: var(--text-secondary, #a1a1aa);
    }
    .telemetry-error-text {
      color: var(--red, #ef4444);
      font-weight: 500;
    }
  `;
  document.head.appendChild(style);
}

/**
 * Dashboard managing per-device transfer telemetry cards and aggregate summary.
 */
export class TelemetryDashboard {
  /**
   * @param {{ gridEl: HTMLElement | null, summaryEl: HTMLElement | null }} options
   */
  constructor({ gridEl = null, summaryEl = null } = {}) {
    this.gridEl = gridEl;
    this.summaryEl = summaryEl;
    /** @type {Map<string, object>} */
    this.transfers = new Map();
    this._lastSummaryUpdate = 0;

    ensureStylesInjected();
    this._renderSummary();
  }

  /**
   * Build composite Map key for a transfer + peer pair.
   * @param {string} transferId
   * @param {string} peerId
   * @returns {string}
   */
  _key(transferId, peerId) {
    return `${transferId}:${peerId}`;
  }

  /**
   * Start tracking a new per-device transfer and render its telemetry card.
   * @param {{
   *   transferId: string,
   *   peerId: string,
   *   peerName?: string,
   *   fileName?: string,
   *   totalBytes?: number,
   *   direction?: 'send'|'receive',
   *   routeType?: 'lan'|'wan'|'unknown'
   * }} params
   */
  startTransfer({
    transferId,
    peerId,
    peerName = 'Unknown Device',
    fileName = 'Untitled File',
    totalBytes = 0,
    direction = 'send',
    routeType = 'unknown',
  }) {
    const key = this._key(transferId, peerId);
    const existing = this.transfers.get(key);
    if (existing?.elements?.cardEl?.parentNode) {
      existing.elements.cardEl.parentNode.removeChild(existing.elements.cardEl);
    }

    const now = performance.now();
    const safeTotal = Number.isFinite(totalBytes) && totalBytes > 0 ? totalBytes : 0;

    const entry = {
      key,
      transferId,
      peerId,
      peerName,
      fileName,
      totalBytes: safeTotal,
      bytesTransferred: 0,
      direction: direction === 'receive' ? 'receive' : 'send',
      routeType: routeType || 'unknown',
      status: 'active',
      startTime: now,
      lastSampleTime: now,
      lastSampleBytes: 0,
      currentSpeed: 0,
      etaSeconds: null,
      error: null,
      elements: null,
    };

    entry.elements = this._createCardElements(entry);
    this.transfers.set(key, entry);

    if (this.gridEl) {
      this.gridEl.appendChild(entry.elements.cardEl);
    }

    this._renderSummary();
  }

  /**
   * Update live progress for a transfer, sampling speed and ETA every 250ms.
   * @param {{
   *   transferId: string,
   *   peerId: string,
   *   bytesTransferred: number,
   *   totalBytes?: number,
   *   routeType?: 'lan'|'wan'|'unknown'
   * }} params
   */
  updateProgress({ transferId, peerId, bytesTransferred, totalBytes, routeType }) {
    const key = this._key(transferId, peerId);
    const entry = this.transfers.get(key);
    if (!entry || entry.status !== 'active') return;

    if (Number.isFinite(totalBytes) && totalBytes > 0) {
      entry.totalBytes = totalBytes;
      entry.elements.fileSizeEl.textContent = `${formatBytes(entry.totalBytes)} (${formatExactBytes(entry.totalBytes)})`;
    }

    if (routeType && routeType !== entry.routeType) {
      entry.routeType = routeType;
      this._updateCardRoutePill(entry);
    }

    const safeBytes = Number.isFinite(bytesTransferred) && bytesTransferred >= 0
      ? bytesTransferred
      : entry.bytesTransferred;
    entry.bytesTransferred = entry.totalBytes > 0
      ? Math.min(safeBytes, entry.totalBytes)
      : safeBytes;

    // Smoothly update progress bar width and byte counter immediately
    const pct = entry.totalBytes > 0
      ? Math.min(100, (entry.bytesTransferred / entry.totalBytes) * 100)
      : 0;
    entry.elements.progressFillEl.style.width = `${pct.toFixed(2)}%`;
    entry.elements.transferredEl.textContent =
      `${formatBytes(entry.bytesTransferred)} / ${formatBytes(entry.totalBytes)}`;

    // Sample speed & ETA on a 250ms window for smooth, readable numbers
    const now = performance.now();
    const elapsedWindow = now - entry.lastSampleTime;
    if (elapsedWindow >= SAMPLE_WINDOW_MS) {
      const deltaBytes = Math.max(0, entry.bytesTransferred - entry.lastSampleBytes);
      const instantSpeed = (deltaBytes / elapsedWindow) * 1000;
      entry.currentSpeed = entry.currentSpeed > 0
        ? entry.currentSpeed * 0.35 + instantSpeed * 0.65
        : instantSpeed;

      entry.lastSampleTime = now;
      entry.lastSampleBytes = entry.bytesTransferred;

      const remainingBytes = Math.max(0, entry.totalBytes - entry.bytesTransferred);
      entry.etaSeconds = entry.currentSpeed > 0
        ? remainingBytes / entry.currentSpeed
        : null;

      entry.elements.speedEl.textContent = formatSpeed(entry.currentSpeed);
      entry.elements.etaEl.textContent = formatEta(entry.etaSeconds);
    }

    if (now - this._lastSummaryUpdate >= SAMPLE_WINDOW_MS) {
      this._lastSummaryUpdate = now;
      this._renderSummary();
    }
  }

  /**
   * Mark a transfer as completed (100%), displaying average speed and elapsed time.
   * @param {{ transferId: string, peerId: string, totalBytes?: number }} params
   */
  completeTransfer({ transferId, peerId, totalBytes }) {
    const key = this._key(transferId, peerId);
    const entry = this.transfers.get(key);
    if (!entry) return;

    if (Number.isFinite(totalBytes) && totalBytes > 0) {
      entry.totalBytes = totalBytes;
      entry.elements.fileSizeEl.textContent = `${formatBytes(entry.totalBytes)} (${formatExactBytes(entry.totalBytes)})`;
    }

    entry.status = 'completed';
    entry.bytesTransferred = entry.totalBytes;
    entry.currentSpeed = 0;
    entry.etaSeconds = 0;

    const elapsedMs = Math.max(1, performance.now() - entry.startTime);
    const avgSpeed = (entry.totalBytes / elapsedMs) * 1000;

    entry.elements.cardEl.classList.remove('telemetry-card--error');
    entry.elements.cardEl.classList.add('telemetry-card--completed');
    entry.elements.progressFillEl.style.width = '100%';
    entry.elements.transferredEl.textContent =
      `${formatBytes(entry.totalBytes)} / ${formatBytes(entry.totalBytes)}`;
    entry.elements.speedEl.textContent = `Avg ${formatSpeed(avgSpeed)}`;
    entry.elements.etaEl.textContent = `Done in ${formatDuration(elapsedMs)}`;

    this._renderSummary();
  }

  /**
   * Mark a transfer with an error state.
   * @param {{ transferId: string, peerId: string, error?: string|Error }} params
   */
  failTransfer({ transferId, peerId, error = 'Transfer failed' }) {
    const key = this._key(transferId, peerId);
    const entry = this.transfers.get(key);
    if (!entry) return;

    entry.status = 'error';
    entry.currentSpeed = 0;
    entry.etaSeconds = null;
    entry.error = error instanceof Error ? error.message : String(error || 'Transfer failed');

    entry.elements.cardEl.classList.remove('telemetry-card--completed');
    entry.elements.cardEl.classList.add('telemetry-card--error');
    entry.elements.speedEl.textContent = 'Failed';
    entry.elements.speedEl.classList.add('telemetry-error-text');
    entry.elements.etaEl.textContent = entry.error;

    this._renderSummary();
  }

  /**
   * Update route badge on all cards associated with a given peerId.
   * @param {string} peerId
   * @param {'lan'|'wan'|'unknown'} routeType
   */
  setPeerRoute(peerId, routeType) {
    for (const entry of this.transfers.values()) {
      if (entry.peerId === peerId) {
        entry.routeType = routeType || 'unknown';
        this._updateCardRoutePill(entry);
      }
    }
  }

  /**
   * Remove all completed transfers from the dashboard and DOM.
   */
  clearCompleted() {
    for (const [key, entry] of this.transfers.entries()) {
      if (entry.status === 'completed') {
        if (entry.elements?.cardEl?.parentNode) {
          entry.elements.cardEl.parentNode.removeChild(entry.elements.cardEl);
        }
        this.transfers.delete(key);
      }
    }
    this._renderSummary();
  }

  /**
   * Create DOM elements for a transfer card.
   * @param {object} entry
   */
  _createCardElements(entry) {
    const cardEl = document.createElement('div');
    cardEl.className = 'telemetry-card';
    cardEl.dataset.transferKey = entry.key;

    // Header: device name + direction badge + route pill
    const headerEl = document.createElement('div');
    headerEl.className = 'telemetry-card-header';

    const peerGroupEl = document.createElement('div');
    peerGroupEl.className = 'telemetry-peer-group';

    const peerNameEl = document.createElement('span');
    peerNameEl.className = 'telemetry-peer-name';
    peerNameEl.textContent = entry.peerName;

    const dirBadgeEl = document.createElement('span');
    dirBadgeEl.className = `telemetry-direction-badge telemetry-direction--${entry.direction}`;
    dirBadgeEl.textContent = entry.direction === 'receive' ? 'Receiving' : 'Sending';

    peerGroupEl.appendChild(peerNameEl);
    peerGroupEl.appendChild(dirBadgeEl);

    const pillEl = document.createElement('span');
    const pillInfo = getRoutePillInfo(entry.routeType);
    pillEl.className = `telemetry-pill ${pillInfo.className}`;
    pillEl.textContent = pillInfo.label;

    headerEl.appendChild(peerGroupEl);
    headerEl.appendChild(pillEl);

    // File name & exact original file size
    const fileInfoEl = document.createElement('div');
    fileInfoEl.className = 'telemetry-file-info';

    const fileNameEl = document.createElement('div');
    fileNameEl.className = 'telemetry-file-name';
    fileNameEl.textContent = entry.fileName;

    const fileSizeEl = document.createElement('div');
    fileSizeEl.className = 'telemetry-file-size';
    fileSizeEl.textContent = `${formatBytes(entry.totalBytes)} (${formatExactBytes(entry.totalBytes)})`;

    fileInfoEl.appendChild(fileNameEl);
    fileInfoEl.appendChild(fileSizeEl);

    // Smooth animated progress bar
    const progressTrackEl = document.createElement('div');
    progressTrackEl.className = 'telemetry-progress-track';

    const progressFillEl = document.createElement('div');
    progressFillEl.className = 'telemetry-progress-fill';
    progressFillEl.style.width = '0%';
    progressTrackEl.appendChild(progressFillEl);

    // Bottom stats row: live transferred bytes, speed & ETA
    const statsRowEl = document.createElement('div');
    statsRowEl.className = 'telemetry-stats-row';

    const transferredEl = document.createElement('span');
    transferredEl.textContent = `0 B / ${formatBytes(entry.totalBytes)}`;

    const speedEtaEl = document.createElement('div');
    speedEtaEl.className = 'telemetry-speed-eta';

    const speedEl = document.createElement('span');
    speedEl.textContent = '0.00 KB/s';

    const etaEl = document.createElement('span');
    etaEl.className = 'telemetry-eta';
    etaEl.textContent = 'Calculating...';

    speedEtaEl.appendChild(speedEl);
    speedEtaEl.appendChild(etaEl);

    statsRowEl.appendChild(transferredEl);
    statsRowEl.appendChild(speedEtaEl);

    cardEl.appendChild(headerEl);
    cardEl.appendChild(fileInfoEl);
    cardEl.appendChild(progressTrackEl);
    cardEl.appendChild(statsRowEl);

    return {
      cardEl,
      pillEl,
      fileSizeEl,
      progressFillEl,
      transferredEl,
      speedEl,
      etaEl,
    };
  }

  /**
   * Update the route status pill on an existing card.
   * @param {object} entry
   */
  _updateCardRoutePill(entry) {
    if (!entry?.elements?.pillEl) return;
    const pillInfo = getRoutePillInfo(entry.routeType);
    entry.elements.pillEl.className = `telemetry-pill ${pillInfo.className}`;
    entry.elements.pillEl.textContent = pillInfo.label;
  }

  /**
   * Recompute and render the aggregate summary bar.
   */
  _renderSummary() {
    if (!this.summaryEl) return;

    let activeCount = 0;
    let aggregateSpeed = 0;
    let totalBytesMoved = 0;

    for (const entry of this.transfers.values()) {
      totalBytesMoved += entry.bytesTransferred;
      if (entry.status === 'active') {
        activeCount += 1;
        aggregateSpeed += entry.currentSpeed;
      }
    }

    this.summaryEl.innerHTML = '';

    const barEl = document.createElement('div');
    barEl.className = 'telemetry-summary-bar';

    const metricsEl = document.createElement('div');
    metricsEl.className = 'telemetry-summary-metrics';

    const items = [
      { label: 'Active Transfers', value: String(activeCount) },
      { label: 'Aggregate Speed', value: formatSpeed(aggregateSpeed) },
      { label: 'Total Data Moved', value: formatBytes(totalBytesMoved) },
    ];

    for (const item of items) {
      const itemEl = document.createElement('div');
      itemEl.className = 'telemetry-summary-item';

      const labelEl = document.createElement('span');
      labelEl.className = 'telemetry-summary-label';
      labelEl.textContent = item.label;

      const valueEl = document.createElement('span');
      valueEl.className = 'telemetry-summary-value';
      valueEl.textContent = item.value;

      itemEl.appendChild(labelEl);
      itemEl.appendChild(valueEl);
      metricsEl.appendChild(itemEl);
    }

    barEl.appendChild(metricsEl);
    this.summaryEl.appendChild(barEl);
  }
}

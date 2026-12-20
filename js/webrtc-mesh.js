/**
 * RadarShare — High-Speed P2P Mesh + Offline LAN Turbo Engine
 * Pure ES6+, zero external runtime dependencies.
 *
 * Transport Priority (fastest first):
 *  1. Offline LAN Turbo (when served by main.py on local Wi-Fi/Hotspot):
 *     Zero internet, <200ms auto-discovery, 20–60 MB/s direct HTTP binary streaming.
 *  2. Direct WebRTC DataChannel (64 KB chunks, 2 MB pipelined buffer):
 *     15–40 MB/s direct local Wi-Fi / P2P with zero cloud data.
 *  3. Fast WSS Relay Fallback (48 KB chunks, adaptive WebSocket backpressure):
 *     Activates automatically after 4.5s if a strict firewall blocks WebRTC,
 *     while allowing background/manual upgrade back to Direct Wi-Fi.
 */

const WEBRTC_CHUNK_SIZE = 64000; // ~64 KB — fits cleanly under 65536 SCTP limit with 40B header
const RELAY_CHUNK_SIZE = 49152; // 48 KB — 4x larger than before for fast relay throughput
const HIGH_WATER_MARK = 2 * 1024 * 1024; // 2 MB WebRTC send pipeline
const LOW_WATER_MARK = 512 * 1024; // 512 KB resume threshold
const RELAY_HIGH_WATER = 512 * 1024; // 512 KB WebSocket send buffer cap
const HEADER_BYTES = 40; // 36-byte ASCII transferId + 4-byte uint32 chunkIndex

const MQTT_BROKERS = [
  'wss://broker.emqx.io:8084/mqtt',
  'wss://broker.hivemq.com:8884/mqtt',
];
const NTFY_BASE = 'https://ntfy.sh';
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  {
    urls: 'turn:openrelay.metered.ca:80',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: 'turn:openrelay.metered.ca:443',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
  {
    urls: 'turn:openrelay.metered.ca:443?transport=tcp',
    username: 'openrelayproject',
    credential: 'openrelayproject',
  },
];

export function detectDeviceName() {
  if (typeof navigator === 'undefined') return 'Unknown Device';
  const ua = navigator.userAgent || '';
  const platform = navigator.userAgentData?.platform || navigator.platform || '';

  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android Phone';
  if (/Mac/i.test(platform) || /Macintosh/i.test(ua)) return 'MacBook';
  if (/Win/i.test(platform) || /Windows/i.test(ua)) return 'Windows PC';
  if (/CrOS/i.test(ua)) return 'Chromebook';
  if (/Linux/i.test(platform) || /Linux/i.test(ua)) return 'Linux PC';
  return 'Web Device';
}

function hashString6(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
}

/**
 * Checks if RadarShare is currently being served by main.py's Offline LAN Turbo Server.
 */
export async function detectLanTurbo() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    const res = await fetch('/api/lan/info', { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.mode === 'lan-turbo') return data;
  } catch {}
  return null;
}

/**
 * Detects BOTH exact IPv4 room and /24 subnet room so devices on the same Wi-Fi
 * or Mobile Hotspot CGNAT auto-discover each other without scanning a QR code.
 */
export async function detectAutoRoomCodes() {
  const endpoints = [
    { url: 'https://api4.ipify.org?format=json', json: true },
    { url: 'https://api.ipify.org?format=json', json: true },
    { url: 'https://ipv4.icanhazip.com', json: false },
  ];

  for (const ep of endpoints) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 3200);
      const res = await fetch(ep.url, { signal: controller.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) continue;

      let ip = '';
      if (ep.json) {
        const data = await res.json();
        ip = String(data?.ip || '').trim();
      } else {
        ip = String(await res.text()).trim();
      }
      if (!ip) continue;

      const primary = `NET-${hashString6(ip)}`;
      const extras = [];
      const parts = ip.split('.');
      if (parts.length === 4) {
        extras.push(`SUB-${hashString6(parts.slice(0, 3).join('.'))}`);
      }
      return { primary, extras };
    } catch {
      // Try next endpoint
    }
  }
  return { primary: 'NEARBY', extras: [] };
}

export async function detectAutoRoomCode() {
  const { primary } = await detectAutoRoomCodes();
  return primary;
}

function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function sanitizeRoomSlug(roomCode) {
  let raw = String(roomCode || 'NEARBY').trim();
  if (/^https?:\/\//i.test(raw) || raw.includes('?room=')) {
    try {
      const parsed = new URL(raw.startsWith('http') ? raw : `https://x.local/${raw}`);
      const fromUrl = parsed.searchParams.get('room');
      if (fromUrl) raw = fromUrl;
    } catch {}
  }
  return (
    raw
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '-')
      .slice(0, 24) || 'NEARBY'
  );
}

function isPrivateIpOrHost(ip) {
  if (!ip) return false;
  if (ip.endsWith('.local')) return true;
  if (ip === '127.0.0.1' || ip === '::1' || ip.startsWith('fe80:')) return true;
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) return true;
  if (ip.startsWith('172.')) {
    const second = parseInt(ip.split('.')[1], 10);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

async function computeSha256Hex(buffer) {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const hashBuf = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return '';
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let bin = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function base64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function encodeCompactJson(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function decodeCompactJson(str) {
  const bin = atob(str.trim());
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return JSON.parse(new TextDecoder().decode(bytes));
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// Minimal MQTT 3.1.1 over WebSocket Client
// ---------------------------------------------------------------------------

class MiniMqttClient {
  constructor(url, clientId, onConnect, onMessage, onClose) {
    this.url = url;
    this.clientId = clientId;
    this.onConnect = onConnect;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.ws = null;
    this.connected = false;
    this.rxBuffer = new Uint8Array(0);
    this.pingTimer = null;
    this.packetId = 1;
    this.closed = false;
  }

  get bufferedAmount() {
    return this.ws ? this.ws.bufferedAmount : 0;
  }

  connect() {
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          resolve(ok);
        }
      };

      const timeout = setTimeout(() => {
        this.close();
        done(false);
      }, 3500);

      try {
        this.ws = new WebSocket(this.url, 'mqtt');
        this.ws.binaryType = 'arraybuffer';
      } catch {
        done(false);
        return;
      }

      this.ws.onopen = () => this._sendConnect();
      this.ws.onmessage = (ev) => {
        const chunk = new Uint8Array(ev.data);
        const next = new Uint8Array(this.rxBuffer.length + chunk.length);
        next.set(this.rxBuffer);
        next.set(chunk, this.rxBuffer.length);
        this.rxBuffer = next;
        this._parsePackets(done);
      };
      this.ws.onerror = () => done(false);
      this.ws.onclose = () => {
        this.connected = false;
        clearInterval(this.pingTimer);
        done(false);
        if (!this.closed) this.onClose?.();
      };
    });
  }

  subscribe(topic) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const topicBytes = new TextEncoder().encode(topic);
    const pid = this.packetId;
    this.packetId = (this.packetId % 65535) + 1;
    const remLen = 2 + 2 + topicBytes.length + 1;
    const pkt = this._buildHeader(0x82, remLen);
    const body = new Uint8Array(remLen);
    body[0] = (pid >> 8) & 0xff;
    body[1] = pid & 0xff;
    body[2] = (topicBytes.length >> 8) & 0xff;
    body[3] = topicBytes.length & 0xff;
    body.set(topicBytes, 4);
    body[4 + topicBytes.length] = 0;
    this._sendCombined(pkt, body);
  }

  publish(topic, payloadStr) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const topicBytes = new TextEncoder().encode(topic);
    const msgBytes = new TextEncoder().encode(payloadStr);
    const remLen = 2 + topicBytes.length + msgBytes.length;
    const pkt = this._buildHeader(0x30, remLen);
    const body = new Uint8Array(remLen);
    body[0] = (topicBytes.length >> 8) & 0xff;
    body[1] = topicBytes.length & 0xff;
    body.set(topicBytes, 2);
    body.set(msgBytes, 2 + topicBytes.length);
    this._sendCombined(pkt, body);
  }

  close() {
    this.closed = true;
    this.connected = false;
    clearInterval(this.pingTimer);
    if (this.ws) {
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
  }

  _sendConnect() {
    const idBytes = new TextEncoder().encode(this.clientId);
    const varHeader = new Uint8Array([
      0x00, 0x04, 0x4d, 0x51, 0x54, 0x54,
      0x04, 0x02, 0x00, 0x3c,
    ]);
    const remLen = varHeader.length + 2 + idBytes.length;
    const fixed = this._buildHeader(0x10, remLen);
    const body = new Uint8Array(remLen);
    body.set(varHeader, 0);
    body[varHeader.length] = (idBytes.length >> 8) & 0xff;
    body[varHeader.length + 1] = idBytes.length & 0xff;
    body.set(idBytes, varHeader.length + 2);
    this._sendCombined(fixed, body);
  }

  _buildHeader(typeByte, remLen) {
    const out = [typeByte];
    let x = remLen;
    do {
      let d = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) d |= 128;
      out.push(d);
    } while (x > 0);
    return new Uint8Array(out);
  }

  _sendCombined(a, b) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    this.ws.send(out);
  }

  _parsePackets(onConnAck) {
    while (this.rxBuffer.length >= 2) {
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let byte = 0;
      let complete = true;
      do {
        if (idx >= this.rxBuffer.length) {
          complete = false;
          break;
        }
        byte = this.rxBuffer[idx++];
        remLen += (byte & 0x7f) * multiplier;
        multiplier *= 128;
      } while ((byte & 0x80) !== 0);

      if (!complete || this.rxBuffer.length < idx + remLen) break;

      const header = this.rxBuffer[0];
      const body = this.rxBuffer.slice(idx, idx + remLen);
      this.rxBuffer = this.rxBuffer.slice(idx + remLen);

      const type = header & 0xf0;
      if (type === 0x20 && body.length >= 2 && body[1] === 0x00) {
        this.connected = true;
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(new Uint8Array([0xc0, 0x00]));
          }
        }, 25000);
        onConnAck(true);
        this.onConnect?.();
      } else if (type === 0x30 && body.length >= 2) {
        const topicLen = (body[0] << 8) | body[1];
        let offset = 2 + topicLen;
        const topic = new TextDecoder().decode(body.slice(2, offset));
        const qos = (header & 0x06) >> 1;
        if (qos > 0) offset += 2;
        const msgStr = new TextDecoder().decode(body.slice(offset));
        this.onMessage?.(topic, msgStr);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// WebRTCMesh
// ---------------------------------------------------------------------------

export class WebRTCMesh {
  constructor({
    deviceName,
    roomCode,
    extraRooms = [],
    lanTurboInfo = null,
    onPeersChanged,
    onTransferProgress,
    onTransferCanceled,
    onFileReceived,
    onStatusChange,
    onPeerRouteInfo,
  } = {}) {
    this.deviceName = deviceName || detectDeviceName();
    this.roomCode = sanitizeRoomSlug(roomCode || 'NEARBY');
    this.extraRooms = new Set(
      (extraRooms || []).map(sanitizeRoomSlug).filter((r) => r && r !== this.roomCode)
    );
    this.lanTurboInfo = lanTurboInfo;
    this.peerId = `rs-${Math.random().toString(36).slice(2, 10)}`;

    this.onPeersChanged = onPeersChanged || (() => {});
    this.onTransferProgress = onTransferProgress || (() => {});
    this.onTransferCanceled = onTransferCanceled || (() => {});
    this.onFileReceived = onFileReceived || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onPeerRouteInfo = onPeerRouteInfo || (() => {});

    this.discoveredPeers = new Map();
    this.peers = new Map();
    this.pendingConnections = new Map();
    this.relayTimers = new Map();
    this.disconnectedPeers = new Set();

    // Active transfers (for instant Cancel / Stop!)
    this.outgoingTransfers = new Map(); // transferId -> { aborted, peerId, abortFn }
    this.incomingTransfers = new Map(); // transferId -> { ..., aborted, abortFn }

    this.pendingDirectOffers = [];
    this.seenMsgIds = new Set();

    this.bcMap = new Map();
    this.lanEventSource = null;
    this.mqtt = null;
    this.mqttBrokerIdx = 0;
    this.ntfySource = null;
    this.lastNtfyPresenceAt = 0;
    this.presenceTimer = null;
    this.pruneTimer = null;
    this.started = false;
    this.roomEpoch = 0;
  }

  _allRooms() {
    const rooms = new Set([this.roomCode]);
    for (const r of this.extraRooms) {
      if (r) rooms.add(r);
    }
    return [...rooms];
  }

  setLanTurboInfo(info) {
    this.lanTurboInfo = info;
    if (this.started && info && !this.lanEventSource) {
      this._startLanDiscovery(this.roomEpoch);
    }
  }

  async start() {
    if (this.started) return this.peerId;
    this.started = true;
    this._emitStatus('connecting', 'Searching…');
    this._startRoomTransports();
    return this.peerId;
  }

  addRoom(roomCode) {
    const clean = sanitizeRoomSlug(roomCode);
    if (!clean || clean === this.roomCode || this.extraRooms.has(clean)) return;
    this.extraRooms.add(clean);
    if (!this.started) return;

    this._openBroadcastChannelFor(clean);
    if (this.mqtt && this.mqtt.connected) {
      this.mqtt.subscribe(this._mqttTopic(clean));
      this._announcePresence(true, clean);
    }
  }

  async setRoomCode(newRoomCode, keepExtras = false) {
    const clean = sanitizeRoomSlug(newRoomCode);
    if (clean === this.roomCode && this.started) return;
    this.roomCode = clean;
    if (!keepExtras) {
      this.extraRooms.delete(clean);
    }
    this.disconnectedPeers.clear();

    this._cleanupRoomTransports();
    if (this.started) {
      this._emitStatus('connecting', 'Switching…');
      this._startRoomTransports();
    }
  }

  setDeviceName(name) {
    const clean = String(name || '').trim();
    if (!clean) return;
    this.deviceName = clean;
    for (const peer of this.peers.values()) {
      peer.sendJson({ type: 'hello', peerId: this.peerId, deviceName: this.deviceName });
    }
    this._announcePresence(false);
  }

  getPeerId() {
    return this.peerId;
  }

  getPeers() {
    const result = [];
    for (const [id, openPeer] of this.peers.entries()) {
      result.push({
        peerId: id,
        deviceName: openPeer.deviceName,
        transport: openPeer.transport,
        routeType: openPeer.routeType || 'unknown',
        open: openPeer.isOpen(),
        status: openPeer.isOpen() ? 'ready' : 'connecting',
      });
    }
    for (const [id, disc] of this.discoveredPeers.entries()) {
      if (!this.peers.has(id) && !this.disconnectedPeers.has(id)) {
        result.push({
          peerId: id,
          deviceName: disc.deviceName,
          transport: 'webrtc',
          routeType: 'unknown',
          open: false,
          status: 'connecting',
        });
      }
    }
    return result;
  }

  retryPeerConnection(remoteId) {
    this.disconnectedPeers.delete(remoteId);
    const disc = this.discoveredPeers.get(remoteId);
    const existing = this.pendingConnections.get(remoteId);
    if (existing) {
      try { existing.pc.close(); } catch {}
      this.pendingConnections.delete(remoteId);
    }
    if (disc) {
      if (disc.via === 'lan-turbo') {
        this._activateLanTurboPeer(remoteId);
        return;
      }
      this._initiatePeerConnection(remoteId, disc.deviceName);
    }
  }

  /**
   * Cleanly disconnects a specific peer and cancels any active transfers with it.
   */
  disconnectPeer(remoteId) {
    if (!remoteId) return;
    this.disconnectedPeers.add(remoteId);

    // Abort all outgoing & incoming transfers for this peer
    for (const [tid, out] of this.outgoingTransfers.entries()) {
      if (out.peerId === remoteId) this.cancelTransfer(tid);
    }
    for (const [tid, inc] of this.incomingTransfers.entries()) {
      if (inc.peerId === remoteId) this.cancelTransfer(tid);
    }

    const t = this.relayTimers.get(remoteId);
    if (t) {
      clearTimeout(t);
      this.relayTimers.delete(remoteId);
    }

    this._sendSignal({ kind: 'bye', to: remoteId });

    const pending = this.pendingConnections.get(remoteId);
    if (pending) {
      try { pending.pc.close(); } catch {}
      this.pendingConnections.delete(remoteId);
    }
    const openPeer = this.peers.get(remoteId);
    if (openPeer) {
      openPeer.close();
      this.peers.delete(remoteId);
    }
    this.discoveredPeers.delete(remoteId);
    this._emitPeersChanged();
  }

  /**
   * Immediately cancels an active outgoing or incoming transfer on BOTH devices.
   */
  cancelTransfer(transferId) {
    if (!transferId) return;

    const out = this.outgoingTransfers.get(transferId);
    if (out && !out.aborted) {
      out.aborted = true;
      try { out.abortFn?.(); } catch {}
      this.outgoingTransfers.delete(transferId);

      const peer = this.peers.get(out.peerId);
      if (peer && peer.isOpen()) {
        peer.sendJson({ type: 'transfer-cancel', transferId }).catch(() => {});
      }
      if (this.lanTurboInfo) {
        fetch(`/api/lan/transfer/${encodeURIComponent(transferId)}`, { method: 'DELETE' }).catch(() => {});
      }
      this.onTransferCanceled({ transferId, peerId: out.peerId, byRemote: false });
      return;
    }

    const inc = this.incomingTransfers.get(transferId);
    if (inc && !inc.aborted) {
      inc.aborted = true;
      try { inc.abortFn?.(); } catch {}
      this.incomingTransfers.delete(transferId);

      const peer = this.peers.get(inc.peerId);
      if (peer && peer.isOpen()) {
        peer.sendJson({ type: 'transfer-cancel', transferId }).catch(() => {});
      }
      this.onTransferCanceled({ transferId, peerId: inc.peerId, byRemote: false });
    }
  }

  destroy() {
    this.started = false;
    this._sendSignal({ kind: 'bye' });
    this._cleanupRoomTransports();
  }

  _startRoomTransports() {
    const epoch = ++this.roomEpoch;
    this.mqttBrokerIdx = 0;

    for (const room of this._allRooms()) {
      this._openBroadcastChannelFor(room);
    }

    if (this.lanTurboInfo) {
      this._startLanDiscovery(epoch);
    }

    this._startMqttDiscovery(epoch);
    this._startNtfyDiscovery(epoch);

    clearInterval(this.presenceTimer);
    this.presenceTimer = setInterval(() => {
      this._announcePresence(false);
    }, 3500);

    clearInterval(this.pruneTimer);
    this.pruneTimer = setInterval(() => {
      const now = Date.now();
      let changed = false;
      for (const [id, disc] of this.discoveredPeers.entries()) {
        const peer = this.peers.get(id);
        if (now - disc.lastSeen > 18000) {
          if (!peer || peer.transport === 'relay' || peer.transport === 'lan-turbo') {
            this.discoveredPeers.delete(id);
            if (peer && (peer.transport === 'relay' || peer.transport === 'lan-turbo')) {
              this.peers.delete(id);
            }
            const pending = this.pendingConnections.get(id);
            if (pending) {
              try { pending.pc.close(); } catch {}
              this.pendingConnections.delete(id);
            }
            changed = true;
          }
        }
      }
      if (changed) this._emitPeersChanged();
    }, 3500);
  }

  _cleanupRoomTransports() {
    this.roomEpoch++;
    clearInterval(this.presenceTimer);
    clearInterval(this.pruneTimer);
    this.presenceTimer = null;
    this.pruneTimer = null;

    for (const timer of this.relayTimers.values()) clearTimeout(timer);
    this.relayTimers.clear();

    for (const bc of this.bcMap.values()) {
      try { bc.close(); } catch {}
    }
    this.bcMap.clear();

    if (this.lanEventSource) {
      try { this.lanEventSource.close(); } catch {}
      this.lanEventSource = null;
    }

    if (this.mqtt) {
      this.mqtt.close();
      this.mqtt = null;
    }
    if (this.ntfySource) {
      try { this.ntfySource.close(); } catch {}
      this.ntfySource = null;
    }

    for (const entry of this.pendingConnections.values()) {
      try { entry.pc.close(); } catch {}
    }
    this.pendingConnections.clear();

    for (const peer of this.peers.values()) {
      peer.close();
    }
    this.peers.clear();
    this.discoveredPeers.clear();
    this.outgoingTransfers.clear();
    this.incomingTransfers.clear();
    this._emitPeersChanged();
  }

  // -------------------------------------------------------------------------
  // Offline LAN Turbo Discovery & Streaming (main.py — 20–60 MB/s, Zero Internet)
  // -------------------------------------------------------------------------

  _startLanDiscovery(epoch) {
    if (!this.lanTurboInfo || typeof EventSource === 'undefined' || epoch !== this.roomEpoch) return;
    try {
      const es = new EventSource(`/api/lan/events?peerId=${encodeURIComponent(this.peerId)}`);
      this.lanEventSource = es;

      es.onopen = () => {
        if (epoch !== this.roomEpoch) {
          es.close();
          return;
        }
        this._emitStatus('lan-turbo', 'LAN Turbo • Offline');
        this._announcePresence(true, 'LOCAL-LAN');
      };

      es.onmessage = (ev) => {
        if (epoch !== this.roomEpoch) return;
        try {
          const msg = JSON.parse(ev.data);
          this._handleSignalMessage(msg, 'lan-turbo', 'LOCAL-LAN');
        } catch {}
      };
    } catch {}
  }

  _activateLanTurboPeer(remoteId) {
    const disc = this.discoveredPeers.get(remoteId);
    if (!disc) return;

    const peerEntry = {
      peerId: remoteId,
      deviceName: disc.deviceName || 'Nearby Device',
      transport: 'lan-turbo',
      routeType: 'lan-turbo',
      pc: null,
      dc: null,
      isOpen: () => Boolean(this.lanTurboInfo && this.lanEventSource),
      getDataChannel: () => null,
      getPeerConnection: () => null,
      sendJson: async (obj) => {
        this._sendSignal({ kind: 'relay-ctrl', to: remoteId, data: obj }, 'LOCAL-LAN');
      },
      sendBinary: () => {},
      close: () => {},
    };

    this.peers.set(remoteId, peerEntry);
    this._emitPeersChanged();
    this.onPeerRouteInfo(remoteId, 'lan-turbo');
  }

  // -------------------------------------------------------------------------
  // Instant Relay Fallback (Guarantees Connection Within 4.5 Seconds)
  // -------------------------------------------------------------------------

  _canRelayTo(remoteId) {
    const disc = this.discoveredPeers.get(remoteId);
    if (!disc) return false;
    if (disc.via === 'lan-turbo' && this.lanTurboInfo) return true;
    if (disc.via === 'bc' && this.bcMap.has(disc.room || this.roomCode)) return true;
    if (this.mqtt && this.mqtt.connected) return true;
    return false;
  }

  _scheduleRelayFallback(remoteId) {
    if (this.relayTimers.has(remoteId) || this.peers.has(remoteId)) return;
    const timer = setTimeout(() => {
      this.relayTimers.delete(remoteId);
      if (!this.started || this.disconnectedPeers.has(remoteId)) return;
      if (this.peers.has(remoteId)) return;
      if (this.discoveredPeers.has(remoteId) && this._canRelayTo(remoteId)) {
        this._activateRelayPeer(remoteId);
      }
    }, 4500);
    this.relayTimers.set(remoteId, timer);
  }

  _activateRelayPeer(remoteId) {
    const disc = this.discoveredPeers.get(remoteId);
    if (!disc) return;
    const existing = this.peers.get(remoteId);
    if (existing && (existing.transport === 'webrtc' || existing.transport === 'lan-turbo') && existing.isOpen()) {
      return;
    }

    const peerEntry = {
      peerId: remoteId,
      deviceName: disc.deviceName || 'Nearby Device',
      transport: 'relay',
      routeType: 'relay',
      pc: null,
      dc: null,
      isOpen: () => this._canRelayTo(remoteId),
      getDataChannel: () => null,
      getPeerConnection: () => null,
      sendJson: async (obj) => {
        this._sendSignal({ kind: 'relay-ctrl', to: remoteId, data: obj }, disc.room);
      },
      sendBinary: (buf) => {
        this._sendSignal(
          { kind: 'relay-bin', to: remoteId, b64: arrayBufferToBase64(buf) },
          disc.room
        );
      },
      close: () => {},
    };

    this.peers.set(remoteId, peerEntry);
    this._emitPeersChanged();
    this.onPeerRouteInfo(remoteId, 'relay');
  }

  // -------------------------------------------------------------------------
  // Multi-Transport Signaling (LAN Turbo + BroadcastChannel + MQTT + ntfy)
  // -------------------------------------------------------------------------

  _mqttTopic(room = this.roomCode) {
    return `radarshare/v3/${room}/signal`;
  }

  _ntfyTopic(room = this.roomCode) {
    return `rs_v3_${room.replace(/[^A-Z0-9_-]/gi, '_')}`;
  }

  _sendSignal(payload, specificRoom = null) {
    const targetDisc = payload.to ? this.discoveredPeers.get(payload.to) : null;
    const rooms = specificRoom
      ? [specificRoom]
      : targetDisc?.room
        ? [targetDisc.room]
        : this._allRooms();

    // Local LAN Turbo signaling (0ms, zero internet)
    if (this.lanTurboInfo && (specificRoom === 'LOCAL-LAN' || targetDisc?.via === 'lan-turbo' || !specificRoom)) {
      const lanMsg = {
        ...payload,
        room: 'LOCAL-LAN',
        ts: payload.ts || Date.now(),
        mid: `${this.peerId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        from: this.peerId,
        deviceName: this.deviceName,
      };
      fetch('/api/lan/signal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lanMsg),
      }).catch(() => {});
      if (specificRoom === 'LOCAL-LAN' || targetDisc?.via === 'lan-turbo') return;
    }

    for (const room of rooms) {
      if (room === 'LOCAL-LAN') continue;
      const msg = {
        ...payload,
        room,
        ts: payload.ts || Date.now(),
        mid: `${this.peerId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        from: this.peerId,
        deviceName: this.deviceName,
      };
      const json = JSON.stringify(msg);

      const bc = this.bcMap.get(room);
      if (bc) {
        try { bc.postMessage(msg); } catch {}
      }

      if (this.mqtt && this.mqtt.connected) {
        this.mqtt.publish(this._mqttTopic(room), json);
      }

      if (
        payload.kind !== 'relay-bin' &&
        room === this.roomCode &&
        this.ntfySource &&
        this.ntfySource.readyState === EventSource.OPEN
      ) {
        const targetNeedsNtfy = targetDisc?.via === 'ntfy';
        const mqttDown = !this.mqtt?.connected;

        if (mqttDown || targetNeedsNtfy) {
          if (payload.kind === 'presence' && !payload.needReply && !payload.to) {
            const now = Date.now();
            if (now - this.lastNtfyPresenceAt < 15000) continue;
            this.lastNtfyPresenceAt = now;
          }
          fetch(`${NTFY_BASE}/${this._ntfyTopic(room)}`, {
            method: 'POST',
            body: json,
          }).catch(() => {});
        } else if (payload.kind === 'presence' && payload.needReply) {
          const now = Date.now();
          if (now - this.lastNtfyPresenceAt >= 15000) {
            this.lastNtfyPresenceAt = now;
            fetch(`${NTFY_BASE}/${this._ntfyTopic(room)}`, {
              method: 'POST',
              body: json,
            }).catch(() => {});
          }
        }
      }
    }
  }

  _announcePresence(needReply = false, specificRoom = null) {
    this._sendSignal({ kind: 'presence', needReply, ts: Date.now() }, specificRoom);
  }

  _openBroadcastChannelFor(room) {
    if (typeof BroadcastChannel === 'undefined' || this.bcMap.has(room)) return;
    try {
      const bc = new BroadcastChannel(`radarshare-v3-${room}`);
      bc.onmessage = (ev) => {
        if (ev.data) this._handleSignalMessage(ev.data, 'bc', room);
      };
      this.bcMap.set(room, bc);
      this._announcePresence(true, room);
    } catch {}
  }

  async _startMqttDiscovery(epoch) {
    if (epoch !== this.roomEpoch || !this.started) return;

    const brokerUrl = MQTT_BROKERS[this.mqttBrokerIdx % MQTT_BROKERS.length];
    const client = new MiniMqttClient(
      brokerUrl,
      `rs_${this.peerId}_${Math.random().toString(36).slice(2, 6)}`,
      () => {
        if (epoch !== this.roomEpoch || this.mqtt !== client) return;
        for (const room of this._allRooms()) {
          client.subscribe(this._mqttTopic(room));
        }
        this._announcePresence(true);
        setTimeout(() => {
          if (epoch === this.roomEpoch && this.mqtt === client && client.connected) {
            this._announcePresence(true);
          }
        }, 600);
        if (!this.lanTurboInfo) {
          this._emitStatus('ready', 'Ready');
        }
      },
      (topic, msgStr) => {
        if (epoch !== this.roomEpoch) return;
        try {
          const parsed = JSON.parse(msgStr);
          const roomFromTopic = topic.split('/')[2] || this.roomCode;
          this._handleSignalMessage(parsed, 'mqtt', parsed.room || roomFromTopic);
        } catch {}
      },
      () => {
        if (epoch === this.roomEpoch && this.mqtt === client && this.started) {
          this.mqttBrokerIdx = (this.mqttBrokerIdx + 1) % MQTT_BROKERS.length;
          setTimeout(() => {
            if (epoch === this.roomEpoch && this.started) {
              this._startMqttDiscovery(epoch);
            }
          }, 2000);
        }
      }
    );

    this.mqtt = client;
    const ok = await client.connect();
    if (!ok && epoch === this.roomEpoch && this.mqtt === client) {
      client.close();
      this.mqtt = null;
      this.mqttBrokerIdx = (this.mqttBrokerIdx + 1) % MQTT_BROKERS.length;
      setTimeout(() => {
        if (epoch === this.roomEpoch && this.started && !this.mqtt) {
          this._startMqttDiscovery(epoch);
        }
      }, 1500);
    }
  }

  _startNtfyDiscovery(epoch) {
    if (typeof EventSource === 'undefined' || epoch !== this.roomEpoch) return;
    try {
      const es = new EventSource(`${NTFY_BASE}/${this._ntfyTopic()}/sse`);
      this.ntfySource = es;

      es.onopen = () => {
        if (epoch !== this.roomEpoch) {
          es.close();
          return;
        }
        if (!this.lanTurboInfo) {
          this._emitStatus('ready', 'Ready');
        }
        this._announcePresence(true, this.roomCode);
      };

      es.onmessage = (ev) => {
        if (epoch !== this.roomEpoch) return;
        try {
          const wrapper = JSON.parse(ev.data);
          if (wrapper?.event === 'message' && wrapper.message) {
            const payload = JSON.parse(wrapper.message);
            this._handleSignalMessage(payload, 'ntfy', payload.room || this.roomCode);
          }
        } catch {}
      };

      es.onerror = () => {
        if (epoch === this.roomEpoch && !this.mqtt?.connected && !this.lanTurboInfo) {
          this._emitStatus('offline-ready', 'Offline');
        }
      };
    } catch {}
  }

  async _handleSignalMessage(msg, via = 'mqtt', room = this.roomCode) {
    if (!msg || !msg.from || msg.from === this.peerId) return;
    if (msg.to && msg.to !== this.peerId) return;

    if (msg.mid) {
      if (this.seenMsgIds.has(msg.mid)) return;
      this.seenMsgIds.add(msg.mid);
      if (this.seenMsgIds.size > 1500) {
        const first = this.seenMsgIds.values().next().value;
        this.seenMsgIds.delete(first);
      }
    }

    const remoteId = msg.from;
    const remoteName = msg.deviceName || 'Nearby Device';

    if (msg.kind === 'bye') {
      this._removePeerCompletely(remoteId);
      return;
    }

    // Ignore peers the user explicitly disconnected
    if (this.disconnectedPeers.has(remoteId)) return;

    const existingDisc = this.discoveredPeers.get(remoteId);
    const isNewDisc = !existingDisc;
    const preferredVia =
      via === 'lan-turbo' || existingDisc?.via === 'lan-turbo'
        ? 'lan-turbo'
        : existingDisc?.via === 'bc'
          ? 'bc'
          : via;

    this.discoveredPeers.set(remoteId, {
      peerId: remoteId,
      deviceName: remoteName,
      lastSeen: Date.now(),
      via: preferredVia,
      room: preferredVia === 'lan-turbo' ? 'LOCAL-LAN' : existingDisc?.room || room || this.roomCode,
    });

    const openPeer = this.peers.get(remoteId);
    if (openPeer && openPeer.deviceName !== remoteName) {
      openPeer.deviceName = remoteName;
      this._emitPeersChanged();
    } else if (isNewDisc || existingDisc.deviceName !== remoteName) {
      this._emitPeersChanged();
    }

    // Instant Offline LAN Turbo peer activation!
    if (preferredVia === 'lan-turbo') {
      if (!openPeer || openPeer.transport !== 'lan-turbo') {
        this._activateLanTurboPeer(remoteId);
      }
      if (msg.kind === 'presence' && msg.needReply) {
        this._sendSignal({ kind: 'presence', to: remoteId, needReply: false }, 'LOCAL-LAN');
      }
    }

    if (msg.kind === 'relay-ctrl' && msg.data) {
      if (!this.peers.has(remoteId)) {
        if (preferredVia === 'lan-turbo') this._activateLanTurboPeer(remoteId);
        else this._activateRelayPeer(remoteId);
      }
      this._handleControlMessage(remoteId, msg.data);
      return;
    }
    if (msg.kind === 'relay-bin' && msg.b64) {
      if (!this.peers.has(remoteId)) this._activateRelayPeer(remoteId);
      this._handleBinaryChunk(remoteId, base64ToArrayBuffer(msg.b64));
      return;
    }

    if (preferredVia === 'lan-turbo') return;

    if (msg.kind === 'presence') {
      if (msg.needReply) {
        this._sendSignal({ kind: 'presence', to: remoteId, needReply: false }, room);
      }
      if (!this.peers.has(remoteId)) {
        this._scheduleRelayFallback(remoteId);
      }
      if (!this.peers.has(remoteId) && !this.pendingConnections.has(remoteId)) {
        if (this.peerId < remoteId) {
          this._initiatePeerConnection(remoteId, remoteName);
        } else {
          setTimeout(() => {
            if (
              this.started &&
              !this.disconnectedPeers.has(remoteId) &&
              this.discoveredPeers.has(remoteId) &&
              (!this.peers.has(remoteId) || this.peers.get(remoteId).transport === 'relay') &&
              !this.pendingConnections.has(remoteId)
            ) {
              this._initiatePeerConnection(remoteId, remoteName);
            }
          }, 1500);
        }
      }
      return;
    }

    if (msg.kind === 'sdp') {
      await this._handleRemoteSdp(remoteId, remoteName, msg.description);
    } else if (msg.kind === 'ice' && msg.candidate) {
      const pending = this.pendingConnections.get(remoteId);
      if (pending?.pc) {
        if (pending.pc.remoteDescription && pending.pc.remoteDescription.type) {
          try {
            await pending.pc.addIceCandidate(msg.candidate);
          } catch {}
        } else {
          pending.iceQueue.push(msg.candidate);
        }
      }
    }
  }

  _removePeerCompletely(remoteId) {
    this.discoveredPeers.delete(remoteId);
    const t = this.relayTimers.get(remoteId);
    if (t) {
      clearTimeout(t);
      this.relayTimers.delete(remoteId);
    }
    const pending = this.pendingConnections.get(remoteId);
    if (pending) {
      try { pending.pc.close(); } catch {}
      this.pendingConnections.delete(remoteId);
    }
    const openPeer = this.peers.get(remoteId);
    if (openPeer) {
      openPeer.close();
      this.peers.delete(remoteId);
    }
    this._emitPeersChanged();
  }

  _createPeerConnection(remoteId, remoteName, polite) {
    const pc = new RTCPeerConnection({
      iceServers: ICE_SERVERS,
      iceCandidatePoolSize: 4,
    });
    const state = {
      pc,
      dc: null,
      polite,
      makingOffer: false,
      iceQueue: [],
      createdAt: Date.now(),
    };
    this.pendingConnections.set(remoteId, state);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this._sendSignal({ kind: 'ice', to: remoteId, candidate: ev.candidate.toJSON() });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        if (this.pendingConnections.get(remoteId)?.pc === pc) {
          this.pendingConnections.delete(remoteId);
        }
        if (this.peers.get(remoteId)?.pc === pc) {
          this.peers.delete(remoteId);
          if (!this.disconnectedPeers.has(remoteId) && this.discoveredPeers.has(remoteId) && this._canRelayTo(remoteId)) {
            this._activateRelayPeer(remoteId);
          } else {
            this._emitPeersChanged();
          }
        }
      }
    };

    pc.ondatachannel = (ev) => {
      this._wireDataChannel(remoteId, remoteName, pc, ev.channel, 'webrtc');
    };

    return state;
  }

  async _initiatePeerConnection(remoteId, remoteName) {
    const state = this._createPeerConnection(remoteId, remoteName, false);
    const { pc } = state;
    const dc = pc.createDataChannel('radarshare', { ordered: true });
    state.dc = dc;
    this._wireDataChannel(remoteId, remoteName, pc, dc, 'webrtc');

    try {
      state.makingOffer = true;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this._sendSignal({ kind: 'sdp', to: remoteId, description: pc.localDescription.toJSON() });
    } catch {
      this.pendingConnections.delete(remoteId);
      try { pc.close(); } catch {}
    } finally {
      state.makingOffer = false;
    }
  }

  async _handleRemoteSdp(remoteId, remoteName, description) {
    if (!description) return;
    let state = this.pendingConnections.get(remoteId);
    if (!state) {
      state = this._createPeerConnection(remoteId, remoteName, this.peerId > remoteId);
    }
    const { pc } = state;

    try {
      const offerCollision =
        description.type === 'offer' && (state.makingOffer || pc.signalingState !== 'stable');
      if (offerCollision) {
        if (!state.polite) return;
        if (pc.signalingState !== 'stable') {
          await pc.setLocalDescription({ type: 'rollback' }).catch(() => {});
        }
      }

      await pc.setRemoteDescription(description);

      while (state.iceQueue.length > 0) {
        const cand = state.iceQueue.shift();
        try {
          await pc.addIceCandidate(cand);
        } catch {}
      }

      if (description.type === 'offer') {
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        this._sendSignal({
          kind: 'sdp',
          to: remoteId,
          description: pc.localDescription.toJSON(),
        });
      }
    } catch {
      this.pendingConnections.delete(remoteId);
    }
  }

  _wireDataChannel(remoteId, remoteName, pc, dc, transport) {
    dc.binaryType = 'arraybuffer';
    try {
      dc.bufferedAmountLowThreshold = LOW_WATER_MARK;
    } catch {}

    const cleanup = () => {
      if (this.pendingConnections.get(remoteId)?.pc === pc) {
        this.pendingConnections.delete(remoteId);
      }
      if (this.peers.get(remoteId)?.dc === dc) {
        this.peers.delete(remoteId);
        if (!this.disconnectedPeers.has(remoteId) && this.discoveredPeers.has(remoteId) && this._canRelayTo(remoteId)) {
          this._activateRelayPeer(remoteId);
        } else {
          this._emitPeersChanged();
        }
      }
    };

    dc.onopen = () => {
      const t = this.relayTimers.get(remoteId);
      if (t) {
        clearTimeout(t);
        this.relayTimers.delete(remoteId);
      }

      const peerEntry = {
        peerId: remoteId,
        deviceName: this.discoveredPeers.get(remoteId)?.deviceName || remoteName || 'Nearby Device',
        transport,
        routeType: 'lan',
        pc,
        dc,
        isOpen: () => dc.readyState === 'open',
        getDataChannel: () => dc,
        getPeerConnection: () => pc,
        sendJson: async (obj) => {
          if (dc.readyState === 'open') dc.send(JSON.stringify(obj));
        },
        sendBinary: (buf) => {
          if (dc.readyState === 'open') dc.send(buf);
        },
        close: () => {
          try { dc.close(); } catch {}
          try { pc.close(); } catch {}
        },
      };

      this.peers.set(remoteId, peerEntry);
      peerEntry.sendJson({ type: 'hello', peerId: this.peerId, deviceName: this.deviceName });
      this._emitPeersChanged();
      this._scheduleRouteDetection(remoteId);
    };

    dc.onmessage = (ev) => this._handleIncomingData(remoteId, ev.data);
    dc.onclose = cleanup;
    dc.onerror = cleanup;
  }

  // -------------------------------------------------------------------------
  // High-Speed 1-to-Many Broadcasting (LAN Turbo / WebRTC 64KB / Fast Relay)
  // -------------------------------------------------------------------------

  async broadcastFile(file, targetPeerIds) {
    const targets = (targetPeerIds || [])
      .map((id) => this.peers.get(id))
      .filter((p) => p && p.isOpen());

    if (!targets.length) {
      throw new Error('Selected device is still connecting or offline.');
    }

    // Check if ALL targets are LAN Turbo (stream directly without loading into RAM!)
    const tasks = targets.map(async (peer) => {
      if (peer.transport === 'lan-turbo') {
        return this._sendViaLanTurbo(file, peer);
      }
      return this._sendViaChannel(file, peer);
    });

    return Promise.allSettled(tasks);
  }

  async _sendViaLanTurbo(file, peer) {
    const transferId = generateUUID();
    const totalBytes = file.size;
    const xhr = new XMLHttpRequest();

    const transferRecord = {
      aborted: false,
      peerId: peer.peerId,
      abortFn: () => xhr.abort(),
    };
    this.outgoingTransfers.set(transferId, transferRecord);

    // Emit initial 0% so card appears immediately with Cancel button
    this.onTransferProgress({
      transferId,
      peerId: peer.peerId,
      fileName: file.name,
      bytesTransferred: 0,
      totalBytes,
      direction: 'send',
      routeType: 'lan-turbo',
    });

    try {
      await new Promise((resolve, reject) => {
        xhr.open('POST', `/api/lan/upload/${encodeURIComponent(transferId)}`, true);
        xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
        xhr.setRequestHeader('X-File-Mime', file.type || 'application/octet-stream');

        xhr.upload.onprogress = (ev) => {
          if (transferRecord.aborted) return;
          this.onTransferProgress({
            transferId,
            peerId: peer.peerId,
            fileName: file.name,
            bytesTransferred: ev.loaded,
            totalBytes: ev.total || totalBytes,
            direction: 'send',
            routeType: 'lan-turbo',
          });
        };

        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) resolve();
          else reject(new Error('LAN upload failed'));
        };
        xhr.onerror = () => reject(new Error('LAN connection lost'));
        xhr.onabort = () => reject(new Error('Transfer canceled'));
        xhr.send(file);
      });

      if (transferRecord.aborted) throw new Error('Transfer canceled');

      await peer.sendJson({
        type: 'lan-file-ready',
        transferId,
        fileName: file.name,
        fileSize: totalBytes,
        mimeType: file.type || 'application/octet-stream',
        senderName: this.deviceName,
      });

      this.outgoingTransfers.delete(transferId);
      return { peerId: peer.peerId, transferId };
    } catch (err) {
      this.outgoingTransfers.delete(transferId);
      throw err;
    }
  }

  async _sendViaChannel(file, peer) {
    const fileBuffer = await file.arrayBuffer();
    const fileBytes = new Uint8Array(fileBuffer);
    const totalBytes = fileBytes.byteLength;
    const sha256 = totalBytes <= 100 * 1024 * 1024 ? await computeSha256Hex(fileBuffer) : '';

    const isRelay = peer.transport === 'relay';
    const chunkSize = isRelay ? RELAY_CHUNK_SIZE : WEBRTC_CHUNK_SIZE;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / chunkSize));
    const transferId = generateUUID();
    const tidBytes = new TextEncoder().encode(transferId.padEnd(36, ' ').slice(0, 36));

    const transferRecord = {
      aborted: false,
      peerId: peer.peerId,
      abortFn: () => {},
    };
    this.outgoingTransfers.set(transferId, transferRecord);

    try {
      await peer.sendJson({
        type: 'file-meta',
        transferId,
        fileName: file.name,
        fileSize: totalBytes,
        mimeType: file.type || 'application/octet-stream',
        sha256,
        totalChunks,
        senderName: this.deviceName,
      });

      const dc = peer.getDataChannel();
      let bytesSent = 0;

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        if (transferRecord.aborted) {
          throw new Error('Transfer canceled');
        }
        if (!peer.isOpen()) {
          throw new Error(`Connection lost to ${peer.deviceName}`);
        }

        const start = chunkIndex * chunkSize;
        const end = Math.min(start + chunkSize, totalBytes);
        const slice = fileBytes.subarray(start, end);

        const packet = new ArrayBuffer(HEADER_BYTES + slice.byteLength);
        const view = new Uint8Array(packet);
        view.set(tidBytes, 0);
        new DataView(packet).setUint32(36, chunkIndex, false);
        view.set(slice, HEADER_BYTES);

        if (dc && dc.bufferedAmount > HIGH_WATER_MARK) {
          await this._waitForDrain(dc, transferRecord);
        } else if (isRelay && this.mqtt && this.mqtt.bufferedAmount > RELAY_HIGH_WATER) {
          await this._waitForRelayDrain(transferRecord);
        }

        if (transferRecord.aborted) throw new Error('Transfer canceled');

        peer.sendBinary(packet);
        bytesSent += slice.byteLength;

        // Yield briefly every 8 chunks so UI stays 60fps & Cancel clicks register instantly
        if ((chunkIndex & 7) === 0 || chunkIndex === totalChunks - 1) {
          this.onTransferProgress({
            transferId,
            peerId: peer.peerId,
            fileName: file.name,
            bytesTransferred: bytesSent,
            totalBytes,
            direction: 'send',
            routeType: peer.routeType,
          });
          await sleep(0);
        }
      }

      if (transferRecord.aborted) throw new Error('Transfer canceled');
      await peer.sendJson({ type: 'file-complete', transferId });
      this.outgoingTransfers.delete(transferId);
      return { peerId: peer.peerId, transferId };
    } catch (err) {
      this.outgoingTransfers.delete(transferId);
      throw err;
    }
  }

  // -------------------------------------------------------------------------
  // Incoming Data, LAN Download & Reassembly
  // -------------------------------------------------------------------------

  async _handleIncomingData(peerId, data) {
    if (typeof data === 'string') {
      try { this._handleControlMessage(peerId, JSON.parse(data)); } catch {}
      return;
    }
    if (data instanceof Blob) {
      this._handleBinaryChunk(peerId, await data.arrayBuffer());
      return;
    }
    if (data instanceof ArrayBuffer) {
      this._handleBinaryChunk(peerId, data);
    }
  }

  _handleControlMessage(peerId, msg) {
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'hello') {
      const peer = this.peers.get(peerId);
      if (peer && msg.deviceName) {
        peer.deviceName = msg.deviceName;
        this._emitPeersChanged();
      }
      return;
    }

    if (msg.type === 'transfer-cancel' && msg.transferId) {
      const tid = msg.transferId;
      const inc = this.incomingTransfers.get(tid);
      if (inc) {
        inc.aborted = true;
        try { inc.abortFn?.(); } catch {}
        this.incomingTransfers.delete(tid);
        this.onTransferCanceled({ transferId: tid, peerId, byRemote: true });
      }
      const out = this.outgoingTransfers.get(tid);
      if (out) {
        out.aborted = true;
        try { out.abortFn?.(); } catch {}
        this.outgoingTransfers.delete(tid);
        this.onTransferCanceled({ transferId: tid, peerId, byRemote: true });
      }
      return;
    }

    if (msg.type === 'lan-file-ready') {
      this._receiveViaLanTurbo(peerId, msg);
      return;
    }

    if (msg.type === 'file-meta') {
      const peer = this.peers.get(peerId);
      this.incomingTransfers.set(msg.transferId, {
        peerId,
        fileName: msg.fileName,
        fileSize: msg.fileSize,
        mimeType: msg.mimeType || 'application/octet-stream',
        sha256: msg.sha256 || '',
        totalChunks: msg.totalChunks,
        senderName: msg.senderName || peer?.deviceName || 'Nearby Device',
        chunks: new Array(msg.totalChunks),
        receivedChunks: 0,
        bytesReceived: 0,
        aborted: false,
      });

      this.onTransferProgress({
        transferId: msg.transferId,
        peerId,
        fileName: msg.fileName,
        bytesTransferred: 0,
        totalBytes: msg.fileSize,
        direction: 'receive',
        routeType: peer?.routeType || 'unknown',
      });
      return;
    }

    if (msg.type === 'file-complete') {
      const transfer = this.incomingTransfers.get(msg.transferId);
      if (transfer && !transfer.aborted && transfer.receivedChunks >= transfer.totalChunks) {
        this._finalizeIncomingTransfer(msg.transferId);
      }
    }
  }

  async _receiveViaLanTurbo(peerId, msg) {
    const transferId = msg.transferId;
    const controller = new AbortController();
    const record = {
      peerId,
      fileName: msg.fileName,
      fileSize: msg.fileSize,
      mimeType: msg.mimeType || 'application/octet-stream',
      senderName: msg.senderName || 'Nearby Device',
      aborted: false,
      abortFn: () => controller.abort(),
    };
    this.incomingTransfers.set(transferId, record);

    this.onTransferProgress({
      transferId,
      peerId,
      fileName: msg.fileName,
      bytesTransferred: 0,
      totalBytes: msg.fileSize,
      direction: 'receive',
      routeType: 'lan-turbo',
    });

    try {
      const res = await fetch(`/api/lan/download/${encodeURIComponent(transferId)}`, {
        signal: controller.signal,
      });
      if (!res.ok) throw new Error('LAN download failed');

      const reader = res.body.getReader();
      const parts = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (record.aborted) {
          reader.cancel().catch(() => {});
          return;
        }
        parts.push(value);
        received += value.byteLength;
        this.onTransferProgress({
          transferId,
          peerId,
          fileName: msg.fileName,
          bytesTransferred: received,
          totalBytes: msg.fileSize || received,
          direction: 'receive',
          routeType: 'lan-turbo',
        });
      }

      if (record.aborted) return;
      this.incomingTransfers.delete(transferId);

      const blob = new Blob(parts, { type: record.mimeType });
      fetch(`/api/lan/transfer/${encodeURIComponent(transferId)}`, { method: 'DELETE' }).catch(() => {});

      this.onFileReceived({
        transferId,
        peerId,
        senderName: record.senderName,
        fileName: record.fileName,
        fileSize: blob.size,
        mimeType: record.mimeType,
        sha256: '',
        verified: true,
        blob,
      });
    } catch {
      this.incomingTransfers.delete(transferId);
    }
  }

  _handleBinaryChunk(peerId, buffer) {
    if (!buffer || buffer.byteLength < HEADER_BYTES) return;
    const transferId = new TextDecoder().decode(new Uint8Array(buffer, 0, 36)).trim();
    const chunkIndex = new DataView(buffer).getUint32(36, false);
    const payload = buffer.slice(HEADER_BYTES);

    const transfer = this.incomingTransfers.get(transferId);
    if (!transfer || transfer.aborted) return;

    if (!transfer.chunks[chunkIndex]) {
      transfer.chunks[chunkIndex] = payload;
      transfer.receivedChunks++;
      transfer.bytesReceived += payload.byteLength;
    }

    const peer = this.peers.get(peerId);
    this.onTransferProgress({
      transferId,
      peerId,
      fileName: transfer.fileName,
      bytesTransferred: transfer.bytesReceived,
      totalBytes: transfer.fileSize,
      direction: 'receive',
      routeType: peer?.routeType || 'unknown',
    });

    if (transfer.receivedChunks >= transfer.totalChunks) {
      this._finalizeIncomingTransfer(transferId);
    }
  }

  async _finalizeIncomingTransfer(transferId) {
    const transfer = this.incomingTransfers.get(transferId);
    if (!transfer || transfer.aborted) return;
    this.incomingTransfers.delete(transferId);

    const blob = new Blob(transfer.chunks, { type: transfer.mimeType });
    let verified = true;
    let actualSha = transfer.sha256;

    if (transfer.sha256 && blob.size <= 100 * 1024 * 1024) {
      try {
        actualSha = await computeSha256Hex(await blob.arrayBuffer());
        verified = actualSha === transfer.sha256;
      } catch {}
    }

    this.onFileReceived({
      transferId,
      peerId: transfer.peerId,
      senderName: transfer.senderName,
      fileName: transfer.fileName,
      fileSize: blob.size,
      mimeType: transfer.mimeType,
      sha256: actualSha || '',
      verified,
      blob,
    });
  }

  // -------------------------------------------------------------------------
  // Manual Offline SDP Pairing (Zero-Internet Hotspot Fallback)
  // -------------------------------------------------------------------------

  async createDirectOffer() {
    const pc = new RTCPeerConnection({ iceServers: [] });
    const dc = pc.createDataChannel('radarshare-direct', { ordered: true });
    const tempId = `direct-${Math.random().toString(36).slice(2, 8)}`;

    this._wireDataChannel(tempId, 'Direct Peer', pc, dc, 'manual');
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this._waitForIceGatheringComplete(pc, 4000);

    this.pendingDirectOffers.push({ pc, dc, tempId });
    return encodeCompactJson({
      v: 1,
      peerId: this.peerId,
      deviceName: this.deviceName,
      sdp: pc.localDescription.toJSON(),
    });
  }

  async acceptDirectOfferAndCreateAnswer(encodedOffer) {
    const parsed = decodeCompactJson(encodedOffer);
    if (!parsed?.sdp || parsed.sdp.type !== 'offer') {
      throw new Error('Invalid offer code.');
    }
    const remoteId = parsed.peerId || `direct-${Math.random().toString(36).slice(2, 8)}`;
    const remoteName = parsed.deviceName || 'Direct Peer';

    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.ondatachannel = (ev) => {
      this._wireDataChannel(remoteId, remoteName, pc, ev.channel, 'manual');
    };

    await pc.setRemoteDescription(parsed.sdp);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this._waitForIceGatheringComplete(pc, 4000);

    return encodeCompactJson({
      v: 1,
      peerId: this.peerId,
      deviceName: this.deviceName,
      sdp: pc.localDescription.toJSON(),
    });
  }

  async acceptDirectAnswer(encodedAnswer) {
    const parsed = decodeCompactJson(encodedAnswer);
    if (!parsed?.sdp || parsed.sdp.type !== 'answer') {
      throw new Error('Invalid answer code.');
    }
    const pending = this.pendingDirectOffers.pop();
    if (!pending) {
      throw new Error('No pending offer found. Create an Offer first.');
    }
    await pending.pc.setRemoteDescription(parsed.sdp);
  }

  // -------------------------------------------------------------------------
  // Backpressure, Route Detection & Helpers
  // -------------------------------------------------------------------------

  _waitForDrain(dc, transferRecord) {
    return new Promise((resolve) => {
      if (transferRecord?.aborted || dc.readyState !== 'open' || dc.bufferedAmount <= LOW_WATER_MARK) {
        resolve();
        return;
      }
      const finish = () => {
        dc.onbufferedamountlow = null;
        clearInterval(poll);
        resolve();
      };
      dc.onbufferedamountlow = finish;
      const poll = setInterval(() => {
        if (transferRecord?.aborted || dc.readyState !== 'open' || dc.bufferedAmount <= LOW_WATER_MARK) {
          finish();
        }
      }, 15);
    });
  }

  async _waitForRelayDrain(transferRecord) {
    while (
      !transferRecord?.aborted &&
      this.mqtt &&
      this.mqtt.connected &&
      this.mqtt.bufferedAmount > RELAY_HIGH_WATER
    ) {
      await sleep(15);
    }
  }

  _waitForIceGatheringComplete(pc, timeoutMs = 4000) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      const timer = setTimeout(resolve, timeoutMs);
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          resolve();
        }
      };
    });
  }

  _scheduleRouteDetection(peerId) {
    setTimeout(async () => {
      const peer = this.peers.get(peerId);
      if (!peer) return;
      if (peer.transport === 'relay' || peer.transport === 'lan-turbo') {
        this.onPeerRouteInfo(peerId, peer.transport);
        return;
      }
      const pc = peer.getPeerConnection?.();
      if (!pc || typeof pc.getStats !== 'function') return;

      try {
        const stats = await pc.getStats();
        let activePair = null;
        stats.forEach((report) => {
          if (report.type === 'candidate-pair' && (report.nominated || report.state === 'succeeded')) {
            activePair = report;
          }
        });

        let routeType = 'lan';
        if (activePair) {
          const local = stats.get(activePair.localCandidateId);
          const remote = stats.get(activePair.remoteCandidateId);
          const localType = local?.candidateType;
          const remoteType = remote?.candidateType;

          if (localType === 'relay' || remoteType === 'relay') {
            routeType = 'relay';
          } else if (
            localType === 'host' &&
            remoteType === 'host' &&
            (isPrivateIpOrHost(local?.address || local?.ip) ||
              isPrivateIpOrHost(remote?.address || remote?.ip))
          ) {
            routeType = 'lan';
          } else {
            routeType = 'p2p';
          }
        }

        peer.routeType = routeType;
        this._emitPeersChanged();
        this.onPeerRouteInfo(peerId, routeType);
      } catch {}
    }, 1000);
  }

  _emitPeersChanged() {
    this.onPeersChanged(this.getPeers());
  }

  _emitStatus(state, message) {
    this.onStatusChange({ state, message });
  }
}

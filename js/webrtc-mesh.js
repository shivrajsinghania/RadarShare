/**
 * RadarShare — Multi-Device WebRTC Mesh & Serverless Auto-Discovery Engine
 * Pure ES Module, zero external runtime dependencies beyond optional global window.Peer (PeerJS).
 */

const CHUNK_SIZE = 65536; // 64 KB
const HIGH_WATER_MARK = 262144; // 256 KB
const HEADER_BYTES = 40; // 36-byte ASCII transferId + 4-byte uint32 chunkIndex
const MQTT_BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const MAX_ROOM_SLOTS = 6;

/**
 * Detect a friendly human-readable device name from the browser environment.
 * @returns {string}
 */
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

// ---------------------------------------------------------------------------
// Utility Helpers (UUID, Base64 Unicode, SHA-256 with HTTP-LAN fallback)
// ---------------------------------------------------------------------------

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

function encodeCompactJson(obj) {
  const json = JSON.stringify(obj);
  const bytes = new TextEncoder().encode(json);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeCompactJson(str) {
  const binary = atob(str.trim());
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function sanitizeRoomSlug(roomCode) {
  return String(roomCode || 'default')
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '-')
    .slice(0, 32) || 'default';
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

/**
 * Compute SHA-256 hex digest. Uses Web Crypto when in a secure context,
 * and falls back to a pure-JS SHA-256 for plain HTTP LAN origins.
 * @param {ArrayBuffer} buffer
 * @returns {Promise<string>}
 */
async function computeSha256Hex(buffer) {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const hashBuf = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuf), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Fallback(new Uint8Array(buffer));
}

function sha256Fallback(data) {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);

  const bitLen = data.length * 8;
  const paddedLen = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x, n) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H, (x) => x.toString(16).padStart(8, '0')).join('');
}

// ---------------------------------------------------------------------------
// Minimal Raw WebSocket MQTT 3.1.1 Client (Serverless Presence Discovery)
// ---------------------------------------------------------------------------

class MiniMqttClient {
  constructor(urls, { onMessage, onConnect, onError } = {}) {
    this.urls = Array.isArray(urls) ? urls : [urls];
    this.onMessage = onMessage || (() => {});
    this.onConnect = onConnect || (() => {});
    this.onError = onError || (() => {});
    this.ws = null;
    this.urlIndex = 0;
    this.packetId = 1;
    this.pingTimer = null;
    this.closed = false;
    this.rxBuffer = new Uint8Array(0);
    this.connected = false;
  }

  connect() {
    if (this.closed || typeof WebSocket === 'undefined') return;
    const url = this.urls[this.urlIndex % this.urls.length];
    try {
      this.ws = new WebSocket(url, 'mqtt');
    } catch (err) {
      this._tryNextBroker(err);
      return;
    }
    this.ws.binaryType = 'arraybuffer';

    const connectTimeout = setTimeout(() => {
      if (!this.connected && this.ws) {
        try { this.ws.close(); } catch {}
      }
    }, 5000);

    this.ws.onopen = () => {
      const clientId = `rs_${Math.random().toString(36).slice(2, 12)}`;
      this.ws.send(this._buildConnect(clientId));
    };

    this.ws.onmessage = (evt) => {
      const chunk = new Uint8Array(evt.data);
      const merged = new Uint8Array(this.rxBuffer.length + chunk.length);
      merged.set(this.rxBuffer);
      merged.set(chunk, this.rxBuffer.length);
      this.rxBuffer = merged;
      this._drainPackets(connectTimeout);
    };

    this.ws.onerror = (err) => {
      clearTimeout(connectTimeout);
      this.onError(err);
    };

    this.ws.onclose = () => {
      clearTimeout(connectTimeout);
      this.connected = false;
      clearInterval(this.pingTimer);
      if (!this.closed) {
        this.urlIndex++;
        setTimeout(() => this.connect(), 2500);
      }
    };
  }

  _tryNextBroker(err) {
    this.onError(err);
    if (!this.closed) {
      this.urlIndex++;
      setTimeout(() => this.connect(), 2000);
    }
  }

  subscribe(topic) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const pid = this.packetId++ & 0xffff || 1;
    const topicBytes = new TextEncoder().encode(topic);
    const payload = new Uint8Array(2 + 2 + topicBytes.length + 1);
    payload[0] = (pid >> 8) & 0xff;
    payload[1] = pid & 0xff;
    payload[2] = (topicBytes.length >> 8) & 0xff;
    payload[3] = topicBytes.length & 0xff;
    payload.set(topicBytes, 4);
    payload[4 + topicBytes.length] = 0x00; // QoS 0
    this.ws.send(this._frame(0x82, payload));
  }

  publish(topic, message) {
    if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const enc = new TextEncoder();
    const topicBytes = enc.encode(topic);
    const msgBytes = typeof message === 'string' ? enc.encode(message) : message;
    const payload = new Uint8Array(2 + topicBytes.length + msgBytes.length);
    payload[0] = (topicBytes.length >> 8) & 0xff;
    payload[1] = topicBytes.length & 0xff;
    payload.set(topicBytes, 2);
    payload.set(msgBytes, 2 + topicBytes.length);
    this.ws.send(this._frame(0x30, payload));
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

  _buildConnect(clientId) {
    const idBytes = new TextEncoder().encode(clientId);
    const body = new Uint8Array(10 + 2 + idBytes.length);
    // Protocol Name: MQTT
    body.set([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, 0x02, 0x00, 0x3c], 0);
    body[10] = (idBytes.length >> 8) & 0xff;
    body[11] = idBytes.length & 0xff;
    body.set(idBytes, 12);
    return this._frame(0x10, body);
  }

  _frame(headerByte, body) {
    const lenBytes = [];
    let x = body.length;
    do {
      let digit = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) digit |= 0x80;
      lenBytes.push(digit);
    } while (x > 0);
    const out = new Uint8Array(1 + lenBytes.length + body.length);
    out[0] = headerByte;
    out.set(lenBytes, 1);
    out.set(body, 1 + lenBytes.length);
    return out;
  }

  _drainPackets(connectTimeout) {
    while (this.rxBuffer.length >= 2) {
      let multiplier = 1;
      let remLen = 0;
      let idx = 1;
      let complete = true;
      let byte;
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
        clearTimeout(connectTimeout);
        this.connected = true;
        clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(new Uint8Array([0xc0, 0x00]));
          }
        }, 25000);
        this.onConnect();
      } else if (type === 0x30 && body.length >= 2) {
        const topicLen = (body[0] << 8) | body[1];
        let offset = 2 + topicLen;
        const topic = new TextDecoder().decode(body.slice(2, offset));
        const qos = (header & 0x06) >> 1;
        if (qos > 0) offset += 2;
        const msgStr = new TextDecoder().decode(body.slice(offset));
        this.onMessage(topic, msgStr);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// WebRTCMesh
// ---------------------------------------------------------------------------

export class WebRTCMesh {
  /**
   * @param {Object} options
   * @param {string} [options.deviceName]
   * @param {string} [options.roomCode]
   * @param {Function} [options.onPeersChanged]
   * @param {Function} [options.onTransferProgress]
   * @param {Function} [options.onFileReceived]
   * @param {Function} [options.onStatusChange]
   * @param {Function} [options.onPeerRouteInfo]
   */
  constructor({
    deviceName,
    roomCode,
    onPeersChanged,
    onTransferProgress,
    onFileReceived,
    onStatusChange,
    onPeerRouteInfo,
  } = {}) {
    this.deviceName = deviceName || detectDeviceName();
    this.roomCode = sanitizeRoomSlug(roomCode || 'radarshare-lobby');

    this.onPeersChanged = onPeersChanged || (() => {});
    this.onTransferProgress = onTransferProgress || (() => {});
    this.onFileReceived = onFileReceived || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onPeerRouteInfo = onPeerRouteInfo || (() => {});

    this.peer = null;
    this.peerId = null;
    this.peers = new Map(); // peerId -> peerEntry
    this.connectingPeers = new Set();
    this.incomingTransfers = new Map(); // transferId -> state
    this.pendingDirectOffers = [];

    this.bc = null;
    this.mqtt = null;
    this.presenceTimer = null;
    this.started = false;
  }

  /**
   * Initialize PeerJS signaling + BroadcastChannel + MQTT WSS auto-discovery.
   * @returns {Promise<string|null>} Local PeerJS ID (or null if offline/no PeerJS)
   */
  async start() {
    if (this.started) return this.peerId;
    this.started = true;
    this._emitStatus('initializing', 'Connecting Radar…');

    this._startBroadcastChannel();
    this._startMqttDiscovery();

    const peerId = await this._initPeerWithRoomSlots();

    if (peerId) {
      this._emitStatus('ready', `Radar Active • ${this.deviceName}`);
      this._announcePresence(true);
    } else {
      this._emitStatus('offline-ready', 'Offline Mode • Direct SDP Ready');
    }

    return peerId;
  }

  /**
   * Change room code and restart discovery cleanly.
   * @param {string} newRoomCode
   */
  async setRoomCode(newRoomCode) {
    const clean = sanitizeRoomSlug(newRoomCode);
    if (clean === this.roomCode && this.started) return this.peerId;
    this.destroy();
    this.roomCode = clean;
    return this.start();
  }

  /**
   * Update local device display name and notify connected peers.
   * @param {string} name
   */
  setDeviceName(name) {
    this.deviceName = name || detectDeviceName();
    for (const p of this.peers.values()) {
      p.sendJson({ type: 'hello', peerId: this.peerId || 'direct', deviceName: this.deviceName });
    }
    this._announcePresence(false);
  }

  /**
   * Return array of currently connected peers.
   */
  getPeers() {
    return Array.from(this.peers.values()).map((p) => ({
      peerId: p.peerId,
      deviceName: p.deviceName,
      routeType: p.routeType || 'unknown',
      transport: p.transport,
    }));
  }

  getPeerId() {
    return this.peerId;
  }

  /**
   * Broadcast a File concurrently to all targetPeerIds using 64 KB chunks
   * and RTCDataChannel bufferedAmount backpressure.
   * @param {File} file
   * @param {string[]} [targetPeerIds]
   */
  async broadcastFile(file, targetPeerIds) {
    const ids = Array.isArray(targetPeerIds) && targetPeerIds.length > 0
      ? targetPeerIds
      : Array.from(this.peers.keys());

    const targets = ids.map((id) => this.peers.get(id)).filter((p) => p && p.isOpen());
    if (targets.length === 0) {
      throw new Error('No connected peers available for transfer.');
    }

    const transferId = generateUUID();
    const fileBuffer = await file.arrayBuffer();
    const sha256 = await computeSha256Hex(fileBuffer);
    const totalChunks = file.size === 0 ? 0 : Math.ceil(file.size / CHUNK_SIZE);

    const meta = {
      type: 'file-meta',
      transferId,
      fileName: file.name,
      fileSize: file.size,
      mimeType: file.type || 'application/octet-stream',
      sha256,
      totalChunks,
      senderName: this.deviceName,
    };

    await Promise.all(targets.map((peer) => peer.sendJson(meta)));

    const idBytes = new TextEncoder().encode(transferId.padEnd(36, ' ').slice(0, 36));

    for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
      const start = chunkIndex * CHUNK_SIZE;
      const end = Math.min(start + CHUNK_SIZE, file.size);
      const chunkLen = end - start;

      const packet = new ArrayBuffer(HEADER_BYTES + chunkLen);
      const packetView = new Uint8Array(packet);
      packetView.set(idBytes, 0);
      new DataView(packet).setUint32(36, chunkIndex, false);
      packetView.set(new Uint8Array(fileBuffer, start, chunkLen), HEADER_BYTES);

      await Promise.all(
        targets.map(async (peer) => {
          if (!peer.isOpen()) return;
          await this._waitForDrain(peer.getDataChannel());
          peer.sendBinary(packet);
          this.onTransferProgress({
            transferId,
            peerId: peer.peerId,
            bytesTransferred: end,
            totalBytes: file.size,
            direction: 'send',
            routeType: peer.routeType || 'unknown',
          });
        })
      );

      if (chunkIndex % 16 === 15) {
        await new Promise((r) => setTimeout(r, 0));
      }
    }

    const completeMsg = { type: 'file-complete', transferId };
    await Promise.all(targets.map((peer) => peer.isOpen() && peer.sendJson(completeMsg)));

    return { transferId, sha256, totalChunks };
  }

  // -------------------------------------------------------------------------
  // 1-Click Offline Direct SDP Fallback (Zero Internet)
  // -------------------------------------------------------------------------

  /**
   * Create an offline direct WebRTC offer (no STUN required for LAN/hotspot).
   * @returns {Promise<string>} Compact base64-encoded { sdp, name }
   */
  async createDirectOffer() {
    const pc = new RTCPeerConnection({ iceServers: [] });
    const dc = pc.createDataChannel('radarshare-direct', { ordered: true });
    dc.binaryType = 'arraybuffer';

    const directId = `direct-${generateUUID().slice(0, 8)}`;
    const entry = { pc, dc, id: directId, remoteName: 'Direct Peer' };
    this.pendingDirectOffers.push(entry);

    this._wireDirectDataChannel(directId, pc, dc, () => entry.remoteName);

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this._waitForIceGathering(pc, 1500);

    return encodeCompactJson({
      sdp: pc.localDescription,
      name: this.deviceName,
    });
  }

  /**
   * Accept an offline direct offer string and produce a compact answer string.
   * @param {string} offerStr
   * @returns {Promise<string>} Compact base64-encoded { sdp, name }
   */
  async acceptDirectOfferAndCreateAnswer(offerStr) {
    const { sdp, name } = decodeCompactJson(offerStr);
    const pc = new RTCPeerConnection({ iceServers: [] });
    const directId = `direct-${generateUUID().slice(0, 8)}`;
    const remoteName = name || 'Direct Peer';

    pc.ondatachannel = (event) => {
      const dc = event.channel;
      dc.binaryType = 'arraybuffer';
      this._wireDirectDataChannel(directId, pc, dc, () => remoteName);
    };

    await pc.setRemoteDescription(new RTCSessionDescription(sdp));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this._waitForIceGathering(pc, 1500);

    return encodeCompactJson({
      sdp: pc.localDescription,
      name: this.deviceName,
    });
  }

  /**
   * Complete an offline direct connection using the peer's answer string.
   * @param {string} answerStr
   */
  async acceptDirectAnswer(answerStr) {
    const { sdp, name } = decodeCompactJson(answerStr);
    const pending = this.pendingDirectOffers.shift();
    if (!pending) {
      throw new Error('No pending direct offer found. Generate an offer first.');
    }
    if (name) pending.remoteName = name;
    const existing = this.peers.get(pending.id);
    if (existing && name) {
      existing.deviceName = name;
      this._emitPeersChanged();
    }
    await pending.pc.setRemoteDescription(new RTCSessionDescription(sdp));
  }

  /**
   * Cleanly shut down all connections, channels, and discovery transports.
   */
  destroy() {
    this.started = false;
    clearInterval(this.presenceTimer);

    if (this.bc) {
      try {
        this.bc.postMessage({ type: 'leave', peerId: this.peerId });
        this.bc.close();
      } catch {}
      this.bc = null;
    }

    if (this.mqtt) {
      try {
        if (this.peerId) {
          this.mqtt.publish(
            this._mqttTopic(),
            JSON.stringify({ peerId: this.peerId, action: 'offline', ts: Date.now() })
          );
        }
        this.mqtt.close();
      } catch {}
      this.mqtt = null;
    }

    for (const peer of this.peers.values()) {
      peer.close();
    }
    this.peers.clear();
    this.connectingPeers.clear();
    this.incomingTransfers.clear();
    this.pendingDirectOffers.forEach((p) => { try { p.pc.close(); } catch {} });
    this.pendingDirectOffers = [];

    if (this.peer) {
      try { this.peer.destroy(); } catch {}
      this.peer = null;
    }
    this.peerId = null;
    this._emitPeersChanged();
  }

  // -------------------------------------------------------------------------
  // PeerJS Initialization & Deterministic Room-Slot Probing
  // -------------------------------------------------------------------------

  async _initPeerWithRoomSlots() {
    if (typeof window === 'undefined' || typeof window.Peer !== 'function') {
      return null;
    }

    const randomId = `rs-${this.roomCode}-${Math.random().toString(36).slice(2, 9)}`;
    const ok = await this._tryOpenPeer(randomId);
    return ok ? this.peerId : null;
  }

  _tryOpenPeer(desiredId) {
    return new Promise((resolve) => {
      let settled = false;
      let peer;
      try {
        peer = new window.Peer(desiredId, { debug: 0 });
      } catch {
        resolve(false);
        return;
      }

      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { peer.destroy(); } catch {}
          resolve(false);
        }
      }, 4500);

      peer.on('open', (id) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.peer = peer;
        this.peerId = id;
        this._attachPeerListeners(peer);
        resolve(true);
      });

      peer.on('error', (err) => {
        if (!settled && (err?.type === 'unavailable-id' || err?.type === 'network' || err?.type === 'server-error')) {
          settled = true;
          clearTimeout(timer);
          try { peer.destroy(); } catch {}
          resolve(false);
        }
      });
    });
  }

  _attachPeerListeners(peer) {
    peer.on('connection', (conn) => {
      this._wirePeerJsConnection(conn);
    });
    peer.on('disconnected', () => {
      if (this.started && !peer.destroyed) {
        try { peer.reconnect(); } catch {}
      }
    });
  }

  _probeRoomSlots() {
    if (!this.peer || !this.peerId) return;
    for (let slot = 0; slot < MAX_ROOM_SLOTS; slot++) {
      const targetId = `radarshare-${this.roomCode}-slot-${slot}`;
      if (targetId !== this.peerId) {
        this._connectToPeerId(targetId, true);
      }
    }
  }

  _connectToPeerId(remoteId, silentIfMissing = false) {
    if (!this.peer || !this.peerId || !remoteId || remoteId === this.peerId) return;
    if (this.peers.has(remoteId) || this.connectingPeers.has(remoteId)) return;

    // Deterministic tie-breaker when both peers discover each other simultaneously
    if (!silentIfMissing && this.peerId > remoteId) {
      // Let the lexicographically smaller peerId initiate first; fallback after 1.5s if needed
      setTimeout(() => {
        if (this.started && !this.peers.has(remoteId) && !this.connectingPeers.has(remoteId)) {
          this._openPeerJsConnection(remoteId);
        }
      }, 1500);
      return;
    }

    this._openPeerJsConnection(remoteId);
  }

  _openPeerJsConnection(remoteId) {
    if (!this.peer || this.peers.has(remoteId) || this.connectingPeers.has(remoteId)) return;
    this.connectingPeers.add(remoteId);
    try {
      const conn = this.peer.connect(remoteId, {
        reliable: true,
        serialization: 'binary',
        metadata: { deviceName: this.deviceName },
      });
      this._wirePeerJsConnection(conn);
    } catch {
      this.connectingPeers.delete(remoteId);
    }
  }

  _wirePeerJsConnection(conn) {
    const remoteId = conn.peer;
    if (!remoteId) return;

    const cleanup = () => {
      this.connectingPeers.delete(remoteId);
      if (this.peers.get(remoteId)?.conn === conn) {
        this.peers.delete(remoteId);
        this._emitPeersChanged();
      }
    };

    conn.on('open', () => {
      this.connectingPeers.delete(remoteId);
      if (this.peers.has(remoteId)) {
        // Already connected via another channel; keep the existing one if open
        if (this.peers.get(remoteId).isOpen()) {
          try { conn.close(); } catch {}
          return;
        }
      }

      const peerEntry = {
        peerId: remoteId,
        deviceName: conn.metadata?.deviceName || 'Nearby Device',
        transport: 'peerjs',
        routeType: 'unknown',
        conn,
        isOpen: () => conn.open && (!conn.dataChannel || conn.dataChannel.readyState === 'open'),
        getDataChannel: () => conn.dataChannel || null,
        getPeerConnection: () => conn.peerConnection || null,
        sendJson: async (obj) => {
          conn.send(JSON.stringify(obj));
        },
        sendBinary: (buf) => {
          conn.send(buf);
        },
        close: () => {
          try { conn.close(); } catch {}
        },
      };

      this.peers.set(remoteId, peerEntry);
      peerEntry.sendJson({ type: 'hello', peerId: this.peerId, deviceName: this.deviceName });
      this._emitPeersChanged();
      this._scheduleRouteDetection(remoteId);
    });

    conn.on('data', (data) => {
      this._handleIncomingData(remoteId, data);
    });

    conn.on('close', cleanup);
    conn.on('error', cleanup);
  }

  // -------------------------------------------------------------------------
  // Direct SDP DataChannel Wiring
  // -------------------------------------------------------------------------

  _wireDirectDataChannel(peerId, pc, dc, getRemoteName) {
    const cleanup = () => {
      if (this.peers.has(peerId)) {
        this.peers.delete(peerId);
        this._emitPeersChanged();
      }
    };

    dc.onopen = () => {
      const peerEntry = {
        peerId,
        deviceName: getRemoteName() || 'Direct Peer',
        transport: 'direct-sdp',
        routeType: 'lan',
        pc,
        dc,
        isOpen: () => dc.readyState === 'open',
        getDataChannel: () => dc,
        getPeerConnection: () => pc,
        sendJson: async (obj) => {
          dc.send(JSON.stringify(obj));
        },
        sendBinary: (buf) => {
          dc.send(buf);
        },
        close: () => {
          try { dc.close(); } catch {}
          try { pc.close(); } catch {}
        },
      };

      this.peers.set(peerId, peerEntry);
      peerEntry.sendJson({ type: 'hello', peerId: this.peerId || peerId, deviceName: this.deviceName });
      this._emitPeersChanged();
      this._scheduleRouteDetection(peerId);
    };

    dc.onmessage = (evt) => {
      this._handleIncomingData(peerId, evt.data);
    };

    dc.onclose = cleanup;
    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed' || pc.connectionState === 'disconnected') {
        cleanup();
      }
    };
  }

  _waitForIceGathering(pc, timeoutMs) {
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
      pc.onicecandidate = (evt) => {
        if (!evt.candidate) {
          clearTimeout(timer);
          resolve();
        }
      };
    });
  }

  // -------------------------------------------------------------------------
  // Auto-Discovery: BroadcastChannel + MQTT over WSS
  // -------------------------------------------------------------------------

  _startBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    this.bc = new BroadcastChannel(`radarshare-discovery-${this.roomCode}`);
    this.bc.onmessage = (evt) => {
      const msg = evt.data;
      if (!msg || !msg.peerId || msg.peerId === this.peerId) return;

      if (msg.type === 'announce') {
        this._connectToPeerId(msg.peerId);
        if (msg.needReply && this.peerId) {
          this.bc.postMessage({
            type: 'announce',
            peerId: this.peerId,
            deviceName: this.deviceName,
            needReply: false,
          });
        }
      }
    };

    if (this.peerId) {
      this.bc.postMessage({
        type: 'announce',
        peerId: this.peerId,
        deviceName: this.deviceName,
        needReply: true,
      });
    }
  }

  _mqttTopic() {
    return `radarshare/v1/${this.roomCode}/presence`;
  }

  _startMqttDiscovery() {
    if (!this.peerId) return;
    this.mqtt = new MiniMqttClient(MQTT_BROKERS, {
      onConnect: () => {
        this.mqtt.subscribe(this._mqttTopic());
        this._announcePresence(true);
      },
      onMessage: (_topic, payload) => {
        try {
          const msg = JSON.parse(payload);
          if (!msg || !msg.peerId || msg.peerId === this.peerId) return;
          if (msg.action === 'online') {
            this._connectToPeerId(msg.peerId);
            if (msg.needReply) {
              this._announcePresence(false);
            }
          }
        } catch {
          // Ignore malformed presence messages
        }
      },
    });
    this.mqtt.connect();

    this.presenceTimer = setInterval(() => {
      this._announcePresence(false);
    }, 12000);
  }

  _announcePresence(needReply = false) {
    if (!this.peerId) return;
    if (this.mqtt && this.mqtt.connected) {
      this.mqtt.publish(
        this._mqttTopic(),
        JSON.stringify({
          peerId: this.peerId,
          deviceName: this.deviceName,
          action: 'online',
          needReply,
          ts: Date.now(),
        })
      );
    }
    if (this.bc) {
      try {
        this.bc.postMessage({
          type: 'announce',
          peerId: this.peerId,
          deviceName: this.deviceName,
          needReply,
        });
      } catch {}
    }
  }

  // -------------------------------------------------------------------------
  // Incoming Data & 64 KB Chunk Reassembly
  // -------------------------------------------------------------------------

  async _handleIncomingData(peerId, data) {
    if (typeof data === 'string') {
      try {
        this._handleControlMessage(peerId, JSON.parse(data));
      } catch {}
      return;
    }

    if (data instanceof Blob) {
      const buf = await data.arrayBuffer();
      this._handleBinaryChunk(peerId, buf);
      return;
    }

    if (data instanceof ArrayBuffer) {
      this._handleBinaryChunk(peerId, data);
      return;
    }

    if (ArrayBuffer.isView(data)) {
      const buf = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      this._handleBinaryChunk(peerId, buf);
      return;
    }

    if (data && typeof data === 'object' && data.type) {
      this._handleControlMessage(peerId, data);
    }
  }

  _handleControlMessage(peerId, msg) {
    if (!msg || !msg.type) return;
    const peer = this.peers.get(peerId);

    if (msg.type === 'hello') {
      if (peer && msg.deviceName && peer.deviceName !== msg.deviceName) {
        peer.deviceName = msg.deviceName;
        this._emitPeersChanged();
      }
      return;
    }

    if (msg.type === 'file-meta') {
      this.incomingTransfers.set(msg.transferId, {
        transferId: msg.transferId,
        peerId,
        fileName: msg.fileName,
        fileSize: msg.fileSize,
        mimeType: msg.mimeType || 'application/octet-stream',
        sha256: msg.sha256,
        totalChunks: msg.totalChunks,
        senderName: msg.senderName || peer?.deviceName || 'Nearby Device',
        chunks: new Array(msg.totalChunks),
        receivedChunks: 0,
        bytesReceived: 0,
      });

      this.onTransferProgress({
        transferId: msg.transferId,
        peerId,
        bytesTransferred: 0,
        totalBytes: msg.fileSize,
        direction: 'receive',
        routeType: peer?.routeType || 'unknown',
      });
      return;
    }

    if (msg.type === 'file-complete') {
      this._finalizeIncomingTransfer(msg.transferId, peerId);
    }
  }

  _handleBinaryChunk(peerId, buffer) {
    if (buffer.byteLength < HEADER_BYTES) return;
    const transferId = new TextDecoder().decode(new Uint8Array(buffer, 0, 36)).trim();
    const chunkIndex = new DataView(buffer).getUint32(36, false);

    const transfer = this.incomingTransfers.get(transferId);
    if (!transfer) return;

    const chunkBytes = buffer.slice(HEADER_BYTES);
    if (!transfer.chunks[chunkIndex]) {
      transfer.chunks[chunkIndex] = chunkBytes;
      transfer.receivedChunks++;
      transfer.bytesReceived += chunkBytes.byteLength;
    }

    const peer = this.peers.get(peerId);
    this.onTransferProgress({
      transferId,
      peerId,
      bytesTransferred: Math.min(transfer.bytesReceived, transfer.fileSize),
      totalBytes: transfer.fileSize,
      direction: 'receive',
      routeType: peer?.routeType || 'unknown',
    });
  }

  async _finalizeIncomingTransfer(transferId, peerId) {
    const transfer = this.incomingTransfers.get(transferId);
    if (!transfer) return;
    this.incomingTransfers.delete(transferId);

    const blob = new Blob(transfer.chunks.filter(Boolean), { type: transfer.mimeType });
    const assembledBuffer = await blob.arrayBuffer();
    const actualSha256 = await computeSha256Hex(assembledBuffer);
    const verified = !transfer.sha256 || actualSha256 === transfer.sha256;

    this.onFileReceived({
      blob,
      fileName: transfer.fileName,
      fileSize: transfer.fileSize,
      mimeType: transfer.mimeType,
      sha256: actualSha256,
      verified,
      senderName: transfer.senderName,
      transferId,
      peerId,
    });
  }

  // -------------------------------------------------------------------------
  // Backpressure & LAN Route Detection
  // -------------------------------------------------------------------------

  _waitForDrain(dataChannel) {
    if (!dataChannel || dataChannel.readyState !== 'open') {
      return Promise.resolve();
    }
    if (dataChannel.bufferedAmount <= HIGH_WATER_MARK) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      try {
        dataChannel.bufferedAmountLowThreshold = HIGH_WATER_MARK;
      } catch {}

      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(fallbackTimer);
        dataChannel.removeEventListener('bufferedamountlow', finish);
        dataChannel.removeEventListener('close', finish);
        resolve();
      };

      const fallbackTimer = setTimeout(finish, 3000);
      dataChannel.addEventListener('bufferedamountlow', finish);
      dataChannel.addEventListener('close', finish);
    });
  }

  _scheduleRouteDetection(peerId) {
    setTimeout(() => this._detectPeerRoute(peerId), 600);
    setTimeout(() => this._detectPeerRoute(peerId), 2500);
  }

  async _detectPeerRoute(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    const pc = peer.getPeerConnection();
    if (!pc || typeof pc.getStats !== 'function') return;

    try {
      const stats = await pc.getStats();
      let selectedPair = null;

      stats.forEach((report) => {
        if (report.type === 'transport' && report.selectedCandidatePairId) {
          selectedPair = stats.get(report.selectedCandidatePairId);
        }
      });

      if (!selectedPair) {
        stats.forEach((report) => {
          if (report.type === 'candidate-pair' && (report.nominated || report.state === 'succeeded')) {
            selectedPair = report;
          }
        });
      }

      if (!selectedPair) return;

      const local = stats.get(selectedPair.localCandidateId);
      const remote = stats.get(selectedPair.remoteCandidateId);

      const isRelay = local?.candidateType === 'relay' || remote?.candidateType === 'relay';
      const isHost = local?.candidateType === 'host' && remote?.candidateType === 'host';
      const localIp = local?.address || local?.ip || '';
      const remoteIp = remote?.address || remote?.ip || '';

      const routeType =
        !isRelay && (isHost || isPrivateIpOrHost(localIp) || isPrivateIpOrHost(remoteIp))
          ? 'lan'
          : 'wan';

      if (peer.routeType !== routeType) {
        peer.routeType = routeType;
        this.onPeerRouteInfo(peerId, routeType);
        this._emitPeersChanged();
      }
    } catch {
      // Ignore stats errors on closing connections
    }
  }

  _emitPeersChanged() {
    this.onPeersChanged(this.getPeers());
  }

  _emitStatus(code, message) {
    this.onStatusChange({ code, message, peerId: this.peerId, roomCode: this.roomCode });
  }
}

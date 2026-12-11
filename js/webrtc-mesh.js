/**
 * RadarShare — Lightweight Native WebRTC Mesh & Auto-Discovery Engine
 * Pure ES6+, zero external dependencies (no PeerJS required).
 * Uses BroadcastChannel (same-device) + redundant WSS MQTT brokers (LAN/Hotspot/WAN)
 * for instant room discovery and SDP/ICE signaling over native RTCPeerConnection.
 */

const CHUNK_SIZE = 65536; // 64 KB
const HIGH_WATER_MARK = 262144; // 256 KB
const HEADER_BYTES = 40; // 36-byte ASCII transferId + 4-byte uint32 chunkIndex
const MQTT_BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt',
  'wss://test.mosquitto.org:8081/mqtt',
];
const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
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

function sanitizeRoomSlug(roomCode) {
  return (
    String(roomCode || 'RADAR-101')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]/g, '-')
      .slice(0, 24) || 'RADAR-101'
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

// ---------------------------------------------------------------------------
// Minimal MQTT 3.1.1 over WebSocket Client (Zero Dependencies)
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

      this.ws.onopen = () => {
        this._sendConnect();
      };

      this.ws.onmessage = (ev) => {
        const chunk = new Uint8Array(ev.data);
        const next = new Uint8Array(this.rxBuffer.length + chunk.length);
        next.set(this.rxBuffer);
        next.set(chunk, this.rxBuffer.length);
        this.rxBuffer = next;
        this._parsePackets(done);
      };

      this.ws.onerror = () => {
        done(false);
      };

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
    const pid = this.packetId++;
    const remLen = 2 + 2 + topicBytes.length + 1;
    const pkt = this._buildHeader(0x82, remLen);
    const body = new Uint8Array(remLen);
    body[0] = (pid >> 8) & 0xff;
    body[1] = pid & 0xff;
    body[2] = (topicBytes.length >> 8) & 0xff;
    body[3] = topicBytes.length & 0xff;
    body.set(topicBytes, 4);
    body[4 + topicBytes.length] = 0; // QoS 0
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
      try {
        this.ws.close();
      } catch {}
      this.ws = null;
    }
  }

  _sendConnect() {
    const idBytes = new TextEncoder().encode(this.clientId);
    const varHeader = new Uint8Array([
      0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, // MQTT
      0x04, // Protocol level 4 (3.1.1)
      0x02, // Clean session
      0x00, 0x3c, // Keepalive 60s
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
    onPeersChanged,
    onTransferProgress,
    onFileReceived,
    onStatusChange,
    onPeerRouteInfo,
  } = {}) {
    this.deviceName = deviceName || detectDeviceName();
    this.roomCode = sanitizeRoomSlug(roomCode || 'RADAR-101');
    this.peerId = `rs-${Math.random().toString(36).slice(2, 10)}`;

    this.onPeersChanged = onPeersChanged || (() => {});
    this.onTransferProgress = onTransferProgress || (() => {});
    this.onFileReceived = onFileReceived || (() => {});
    this.onStatusChange = onStatusChange || (() => {});
    this.onPeerRouteInfo = onPeerRouteInfo || (() => {});

    this.peers = new Map(); // remoteId -> peerEntry
    this.pendingConnections = new Map(); // remoteId -> { pc, dc, polite, makingOffer }
    this.incomingTransfers = new Map();
    this.pendingDirectOffers = [];

    this.bc = null;
    this.mqtt = null;
    this.presenceTimer = null;
    this.started = false;
  }

  async start() {
    if (this.started) return this.peerId;
    this.started = true;

    this._startBroadcastChannel();
    this._emitStatus('ready', `Ready • ${this.deviceName}`);

    // Connect MQTT in background without blocking UI
    this._startMqttDiscovery();
    return this.peerId;
  }

  async setRoomCode(newRoomCode) {
    const clean = sanitizeRoomSlug(newRoomCode);
    if (clean === this.roomCode && this.started) return;
    this.roomCode = clean;

    this._cleanupRoomTransports();
    this._startBroadcastChannel();
    this._startMqttDiscovery();
    this._emitStatus('ready', `Room ${this.roomCode}`);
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
    return Array.from(this.peers.values()).map((p) => ({
      peerId: p.peerId,
      deviceName: p.deviceName,
      transport: p.transport,
      routeType: p.routeType || 'unknown',
      open: p.isOpen(),
    }));
  }

  destroy() {
    this.started = false;
    this._cleanupRoomTransports();
  }

  _cleanupRoomTransports() {
    clearInterval(this.presenceTimer);
    this.presenceTimer = null;

    if (this.bc) {
      try {
        this.bc.close();
      } catch {}
      this.bc = null;
    }

    if (this.mqtt) {
      this.mqtt.close();
      this.mqtt = null;
    }

    for (const entry of this.pendingConnections.values()) {
      try {
        entry.pc.close();
      } catch {}
    }
    this.pendingConnections.clear();

    for (const peer of this.peers.values()) {
      peer.close();
    }
    this.peers.clear();
    this.incomingTransfers.clear();
    this._emitPeersChanged();
  }

  // -------------------------------------------------------------------------
  // Discovery & Signaling (BroadcastChannel + Multi-Broker WSS MQTT)
  // -------------------------------------------------------------------------

  _signalTopic() {
    return `radarshare/v2/${this.roomCode}/signal`;
  }

  _sendSignal(payload) {
    const msg = { ...payload, from: this.peerId, deviceName: this.deviceName };
    if (this.bc) {
      try {
        this.bc.postMessage(msg);
      } catch {}
    }
    if (this.mqtt && this.mqtt.connected) {
      this.mqtt.publish(this._signalTopic(), JSON.stringify(msg));
    }
  }

  _announcePresence(needReply = false) {
    this._sendSignal({ kind: 'presence', needReply, ts: Date.now() });
  }

  _startBroadcastChannel() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this.bc = new BroadcastChannel(`radarshare-v2-${this.roomCode}`);
      this.bc.onmessage = (ev) => {
        if (ev.data) this._handleSignalMessage(ev.data);
      };
      this._announcePresence(true);
    } catch {}
  }

  async _startMqttDiscovery() {
    for (const brokerUrl of MQTT_BROKERS) {
      if (!this.started) return;
      const client = new MiniMqttClient(
        brokerUrl,
        `rs_${this.peerId}_${Math.random().toString(36).slice(2, 6)}`,
        () => {
          if (this.mqtt !== client) return;
          client.subscribe(this._signalTopic());
          this._announcePresence(true);
          this._emitStatus('ready', `Online • ${this.deviceName}`);
        },
        (_topic, msgStr) => {
          try {
            this._handleSignalMessage(JSON.parse(msgStr));
          } catch {}
        },
        () => {
          if (this.mqtt === client && this.started) {
            setTimeout(() => {
              if (this.mqtt === client && this.started) {
                this.mqtt = null;
                this._startMqttDiscovery();
              }
            }, 3000);
          }
        }
      );

      this.mqtt = client;
      const ok = await client.connect();
      if (ok) {
        clearInterval(this.presenceTimer);
        this.presenceTimer = setInterval(() => {
          this._announcePresence(false);
        }, 4500);
        return;
      }
      client.close();
      if (this.mqtt === client) this.mqtt = null;
    }

    // If all public MQTT brokers are unreachable (pure offline hotspot)
    if (this.started && !this.mqtt) {
      this._emitStatus('offline-ready', 'Local Only • Use Direct Pair');
    }
  }

  async _handleSignalMessage(msg) {
    if (!msg || !msg.from || msg.from === this.peerId) return;
    if (msg.to && msg.to !== this.peerId) return;

    const remoteId = msg.from;
    const remoteName = msg.deviceName || 'Nearby Device';

    if (msg.kind === 'presence') {
      if (msg.needReply) {
        this._sendSignal({ kind: 'presence', to: remoteId, needReply: false });
      }
      // Deterministic initiator: smaller peerId initiates WebRTC connection
      if (!this.peers.has(remoteId) && !this.pendingConnections.has(remoteId)) {
        if (this.peerId < remoteId) {
          this._initiatePeerConnection(remoteId, remoteName);
        }
      }
      return;
    }

    if (msg.kind === 'sdp') {
      await this._handleRemoteSdp(remoteId, remoteName, msg.description);
    } else if (msg.kind === 'ice' && msg.candidate) {
      const pending = this.pendingConnections.get(remoteId);
      if (pending?.pc) {
        try {
          await pending.pc.addIceCandidate(msg.candidate);
        } catch {}
      }
    }
  }

  _createPeerConnection(remoteId, remoteName, polite) {
    const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
    const state = { pc, dc: null, polite, makingOffer: false };
    this.pendingConnections.set(remoteId, state);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        this._sendSignal({ kind: 'ice', to: remoteId, candidate: ev.candidate.toJSON() });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this.pendingConnections.delete(remoteId);
        if (this.peers.get(remoteId)?.pc === pc) {
          this.peers.delete(remoteId);
          this._emitPeersChanged();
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
    this._wireDataChannel(remoteId, remoteName, pc, dc, 'webrtc');

    try {
      state.makingOffer = true;
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      this._sendSignal({ kind: 'sdp', to: remoteId, description: pc.localDescription.toJSON() });
    } catch {
      this.pendingConnections.delete(remoteId);
      try {
        pc.close();
      } catch {}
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
      if (offerCollision && !state.polite) return;

      await pc.setRemoteDescription(description);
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

    const cleanup = () => {
      this.pendingConnections.delete(remoteId);
      if (this.peers.get(remoteId)?.dc === dc) {
        this.peers.delete(remoteId);
        this._emitPeersChanged();
      }
    };

    dc.onopen = () => {
      const peerEntry = {
        peerId: remoteId,
        deviceName: remoteName || 'Nearby Device',
        transport,
        routeType: 'unknown',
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
  // 1-to-Many Broadcasting (64 KB Chunks + Backpressure)
  // -------------------------------------------------------------------------

  async broadcastFile(file, targetPeerIds) {
    const targets = (targetPeerIds || [])
      .map((id) => this.peers.get(id))
      .filter((p) => p && p.isOpen());

    if (!targets.length) {
      throw new Error('No connected target devices selected.');
    }

    const transferId = generateUUID();
    const fileBuffer = await file.arrayBuffer();
    const fileBytes = new Uint8Array(fileBuffer);
    const totalBytes = fileBytes.byteLength;
    const totalChunks = Math.max(1, Math.ceil(totalBytes / CHUNK_SIZE));
    const sha256 = await computeSha256Hex(fileBuffer);
    const tidBytes = new TextEncoder().encode(transferId.padEnd(36, ' ').slice(0, 36));

    const metaMsg = {
      type: 'file-meta',
      transferId,
      fileName: file.name,
      fileSize: totalBytes,
      mimeType: file.type || 'application/octet-stream',
      sha256,
      totalChunks,
      senderName: this.deviceName,
    };

    const tasks = targets.map(async (peer) => {
      await peer.sendJson(metaMsg);
      const dc = peer.getDataChannel();
      let bytesSent = 0;

      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex++) {
        if (!peer.isOpen()) throw new Error(`Connection lost to ${peer.deviceName}`);

        const start = chunkIndex * CHUNK_SIZE;
        const end = Math.min(start + CHUNK_SIZE, totalBytes);
        const slice = fileBytes.subarray(start, end);

        const packet = new ArrayBuffer(HEADER_BYTES + slice.byteLength);
        const view = new Uint8Array(packet);
        view.set(tidBytes, 0);
        new DataView(packet).setUint32(36, chunkIndex, false);
        view.set(slice, HEADER_BYTES);

        if (dc && dc.bufferedAmount > HIGH_WATER_MARK) {
          await this._waitForDrain(dc);
        }

        peer.sendBinary(packet);
        bytesSent += slice.byteLength;

        this.onTransferProgress({
          transferId,
          peerId: peer.peerId,
          bytesTransferred: bytesSent,
          totalBytes,
          direction: 'send',
          routeType: peer.routeType,
        });
      }

      await peer.sendJson({ type: 'file-complete', transferId });
      return { peerId: peer.peerId, transferId };
    });

    return Promise.allSettled(tasks);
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
      this._handleBinaryChunk(peerId, await data.arrayBuffer());
      return;
    }
    if (data instanceof ArrayBuffer) {
      this._handleBinaryChunk(peerId, data);
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this._handleBinaryChunk(
        peerId,
        data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
      );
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
    const actualSha256 = await computeSha256Hex(await blob.arrayBuffer());
    const verified = !transfer.sha256 || !actualSha256 || actualSha256 === transfer.sha256;

    this.onFileReceived({
      blob,
      fileName: transfer.fileName,
      fileSize: transfer.fileSize,
      mimeType: transfer.mimeType,
      sha256: actualSha256 || transfer.sha256,
      verified,
      senderName: transfer.senderName,
      transferId,
      peerId,
    });
  }

  _waitForDrain(dc) {
    if (!dc || dc.readyState !== 'open' || dc.bufferedAmount <= HIGH_WATER_MARK) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      try {
        dc.bufferedAmountLowThreshold = HIGH_WATER_MARK;
      } catch {}
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        dc.removeEventListener('bufferedamountlow', finish);
        dc.removeEventListener('close', finish);
        resolve();
      };
      const t = setTimeout(finish, 3000);
      dc.addEventListener('bufferedamountlow', finish);
      dc.addEventListener('close', finish);
    });
  }

  _scheduleRouteDetection(peerId) {
    setTimeout(() => this._detectPeerRoute(peerId), 500);
    setTimeout(() => this._detectPeerRoute(peerId), 2000);
  }

  async _detectPeerRoute(peerId) {
    const peer = this.peers.get(peerId);
    if (!peer) return;
    const pc = peer.getPeerConnection();
    if (!pc || typeof pc.getStats !== 'function') return;

    try {
      const stats = await pc.getStats();
      let selectedPair = null;
      const candidates = new Map();

      stats.forEach((report) => {
        if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
          candidates.set(report.id, report);
        } else if (report.type === 'candidate-pair' && (report.selected || report.state === 'succeeded')) {
          if (!selectedPair || report.selected) selectedPair = report;
        }
      });

      if (!selectedPair) return;
      const local = candidates.get(selectedPair.localCandidateId);
      const remote = candidates.get(selectedPair.remoteCandidateId);
      const isLan =
        local?.candidateType === 'host' ||
        remote?.candidateType === 'host' ||
        isPrivateIpOrHost(local?.address || local?.ip) ||
        isPrivateIpOrHost(remote?.address || remote?.ip);

      const routeType = isLan ? 'lan' : 'wan';
      if (peer.routeType !== routeType) {
        peer.routeType = routeType;
        this.onPeerRouteInfo(peerId, routeType);
      }
    } catch {}
  }

  // -------------------------------------------------------------------------
  // Offline Direct SDP Fallback (Zero Internet)
  // -------------------------------------------------------------------------

  async createDirectOffer() {
    const pc = new RTCPeerConnection({ iceServers: [] });
    const dc = pc.createDataChannel('radarshare-direct', { ordered: true });
    const directId = `direct-${generateUUID().slice(0, 8)}`;

    this.pendingDirectOffers.push({ pc, dc, directId, remoteName: 'Direct Peer' });
    this._wireDataChannel(directId, 'Direct Peer', pc, dc, 'direct-sdp');

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await this._waitForIceComplete(pc, 1500);

    return encodeCompactJson({ sdp: pc.localDescription.toJSON(), name: this.deviceName });
  }

  async acceptDirectOfferAndCreateAnswer(offerStr) {
    const parsed = decodeCompactJson(offerStr);
    const pc = new RTCPeerConnection({ iceServers: [] });
    const directId = `direct-${generateUUID().slice(0, 8)}`;
    const remoteName = parsed.name || 'Direct Peer';

    pc.ondatachannel = (ev) => {
      this._wireDataChannel(directId, remoteName, pc, ev.channel, 'direct-sdp');
    };

    await pc.setRemoteDescription(parsed.sdp);
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await this._waitForIceComplete(pc, 1500);

    return encodeCompactJson({ sdp: pc.localDescription.toJSON(), name: this.deviceName });
  }

  async acceptDirectAnswer(answerStr) {
    const parsed = decodeCompactJson(answerStr);
    const pending = this.pendingDirectOffers.pop();
    if (!pending) throw new Error('No pending Direct Offer found.');

    const existing = this.peers.get(pending.directId);
    if (existing && parsed.name) existing.deviceName = parsed.name;

    await pending.pc.setRemoteDescription(parsed.sdp);
    this._emitPeersChanged();
  }

  _waitForIceComplete(pc, timeoutMs = 1500) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      };
      const onState = () => {
        if (pc.iceGatheringState === 'complete') done();
      };
      const t = setTimeout(done, timeoutMs);
      pc.addEventListener('icegatheringstatechange', onState);
    });
  }

  _emitPeersChanged() {
    this.onPeersChanged(this.getPeers());
  }

  _emitStatus(status, message) {
    this.onStatusChange(status, message);
  }
}

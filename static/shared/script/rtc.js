/**
 * CartomancerRTC — WebRTC data channel transport with SSE signalling.
 *
 * DM is always the offerer; table is always the answerer.
 * SSE streams signal messages; HTTP POST sends them.
 * ICE candidates are buffered until remote description is set.
 */
export class CartomancerRTC {
  constructor({ role, sessionId, key = '', token = '', baseUrl = '' }) {
    this.role      = role;
    this.sessionId = sessionId;
    this.key       = key;
    this.token     = token;
    this.baseUrl   = baseUrl.replace(/\/$/, '');

    this.onmessage = null;
    this.onopen    = null;
    this.onclose   = null;

    this._pc               = null;
    this._dc               = null;
    this._sse              = null;
    this._closed           = false;
    this._reconnectDelay   = 2000;
    this._remoteSet        = false;   // true after setRemoteDescription
    this._pendingCandidates = [];     // buffered until _remoteSet
  }

  get connected() {
    return this._dc?.readyState === 'open';
  }

  async connect() {
    this._closed = false;
    await this._setup();
  }

  send(obj) {
    if (!this.connected) return;
    this._dc.send(JSON.stringify(obj));
  }

  close() {
    this._closed = true;
    this._teardown();
  }

  // ── Internal ─────────────────────────────────────────────────────

  async _setup() {
    this._teardown();
    this._remoteSet        = false;
    this._pendingCandidates = [];

    // Flush stale signals from the server queue before opening SSE.
    // This prevents a reconnecting peer from processing candidates from a
    // dead prior session that are still sitting in the queue.
    await this._flushQueue();

    this._pc = new RTCPeerConnection({
      iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
    });

    this._pc.onicecandidate = (e) => {
      if (e.candidate) this._postSignal('candidate', JSON.stringify(e.candidate));
    };

    this._pc.onconnectionstatechange = () => {
      const state = this._pc?.connectionState;
      if (state === 'failed' || state === 'disconnected') {
        this._scheduleReconnect();
      }
    };

    this._openSSE();

    if (this.role === 'dm') {
      await this._offerFlow();
    }
  }

  _teardown() {
    if (this._sse) { this._sse.close(); this._sse = null; }
    if (this._dc)  { try { this._dc.close(); } catch {} this._dc = null; }
    if (this._pc)  { try { this._pc.close(); } catch {} this._pc = null; }
  }

  async _flushQueue() {
    // POST a special flush signal so the server drains stale entries.
    // The server ignores unknown signal types — the flush just clears
    // the queue so the new SSE listener starts clean.
    const sendRole = this.role === 'dm' ? 'dm' : 'table';
    const url = this._signalURL(sendRole);
    try {
      await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type: 'flush', payload: '' }),
      });
    } catch {}
  }

  _openSSE() {
    const listenRole = this.role === 'dm' ? 'dm' : 'table';
    const url = this._signalURL(listenRole);

    this._sse = new EventSource(url);
    this._sse.onmessage = (e) => {
      try { this._handleSignal(JSON.parse(e.data)); } catch {}
    };
    this._sse.onerror = () => {};
  }

  async _handleSignal(msg) {
    if (!this._pc) return;
    // Ignore flush echoes and unknown types
    if (msg.type === 'flush') return;
    try {
      if (msg.type === 'offer' && this.role === 'table') {
        await this._answerFlow(msg.payload);
      } else if (msg.type === 'answer' && this.role === 'dm') {
        await this._pc.setRemoteDescription(JSON.parse(msg.payload));
        this._remoteSet = true;
        await this._drainCandidates();
      } else if (msg.type === 'candidate') {
        const candidate = JSON.parse(msg.payload);
        if (!candidate) return;
        if (this._remoteSet) {
          await this._pc.addIceCandidate(candidate);
        } else {
          this._pendingCandidates.push(candidate);
        }
      }
    } catch (err) {
      console.warn('[rtc] signal error', err);
    }
  }

  async _offerFlow() {
    this._dc = this._pc.createDataChannel('cartomancer', { ordered: true });
    this._bindDC(this._dc);

    const offer = await this._pc.createOffer();
    await this._pc.setLocalDescription(offer);
    this._postSignal('offer', JSON.stringify(offer));
  }

  async _answerFlow(offerSDP) {
    this._pc.ondatachannel = (e) => {
      this._dc = e.channel;
      this._bindDC(this._dc);
    };

    await this._pc.setRemoteDescription(JSON.parse(offerSDP));
    this._remoteSet = true;
    await this._drainCandidates();

    const answer = await this._pc.createAnswer();
    await this._pc.setLocalDescription(answer);
    this._postSignal('answer', JSON.stringify(answer));
  }

  async _drainCandidates() {
    for (const c of this._pendingCandidates) {
      try { await this._pc.addIceCandidate(c); } catch {}
    }
    this._pendingCandidates = [];
  }

  _bindDC(dc) {
    dc.onopen  = () => { this._reconnectDelay = 2000; this.onopen?.(); };
    dc.onclose = () => { this.onclose?.(); this._scheduleReconnect(); };
    dc.onmessage = (e) => {
      try { this.onmessage?.(JSON.parse(e.data)); } catch {}
    };
  }

  _signalURL(role) {
    let url = `${this.baseUrl}/api/signal/${role}/${this.sessionId}`;
    const params = this.role === 'dm'
      ? `key=${encodeURIComponent(this.key)}`
      : '';
    if (params) url += `?${params}`;
    return url;
  }

  _postSignal(type, payload) {
    const sendRole = this.role === 'dm' ? 'dm' : 'table';
    fetch(this._signalURL(sendRole), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, payload }),
    }).catch((err) => console.warn('[rtc] post signal failed', err));
  }

  _scheduleReconnect() {
    if (this._closed) return;
    const delay = this._reconnectDelay;
    this._reconnectDelay = Math.min(this._reconnectDelay * 2, 16000);
    console.log(`[rtc] reconnecting in ${delay}ms`);
    setTimeout(() => { if (!this._closed) this._setup(); }, delay);
  }
}

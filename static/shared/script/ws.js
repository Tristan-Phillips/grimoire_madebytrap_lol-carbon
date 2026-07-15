/* ══ CARTOMANCER — WebSocket Client ══════════════════════════════
   Shared reconnecting WebSocket with typed message dispatch.
   Used by both DM portal and Table display.
══════════════════════════════════════════════════════════════════ */

export class CartomancerWS {
  constructor({ url, onMessage, onOpen, onClose, onReconnect }) {
    this._url = url;
    this._onMessage = onMessage;
    this._onOpen = onOpen;
    this._onClose = onClose;
    this._onReconnect = onReconnect;
    this._ws = null;
    this._closed = false;
    this._retryDelay = 1000;
    this._retryMax = 16000;
    this._retryTimer = null;
    this._attempt = 0;
    this._connect();
  }

  _connect() {
    if (this._closed) return;
    this._ws = new WebSocket(this._url);

    this._ws.addEventListener('open', () => {
      this._retryDelay = 1000;
      if (this._attempt > 0 && this._onReconnect) this._onReconnect();
      this._attempt = 0;
      if (this._onOpen) this._onOpen();
    });

    this._ws.addEventListener('message', (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (this._onMessage) this._onMessage(msg);
      } catch (_) {}
    });

    this._ws.addEventListener('close', () => {
      if (this._onClose) this._onClose();
      if (!this._closed) this._scheduleReconnect();
    });

    this._ws.addEventListener('error', () => {
      this._ws.close();
    });
  }

  _scheduleReconnect() {
    this._attempt++;
    const delay = Math.min(this._retryDelay * this._attempt, this._retryMax);
    this._retryTimer = setTimeout(() => this._connect(), delay);
  }

  send(type, payload = {}) {
    if (this._ws?.readyState === WebSocket.OPEN) {
      this._ws.send(JSON.stringify({ type, payload }));
      return true;
    }
    return false;
  }

  get connected() {
    return this._ws?.readyState === WebSocket.OPEN;
  }

  close() {
    this._closed = true;
    clearTimeout(this._retryTimer);
    this._ws?.close();
  }
}

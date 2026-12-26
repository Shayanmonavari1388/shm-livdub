/**
 * Small WebSocket wrapper for the Gemini Live API.
 * Handles text and binary JSON frames and reports every close with a code.
 */
export class LiveSocket {
  constructor({ url, onOpen, onMessage, onClose, onError }) {
    this.url = url;
    this.onOpen = onOpen || (() => {});
    this.onMessage = onMessage || (() => {});
    this.onClose = onClose || (() => {});
    this.onError = onError || (() => {});
    this.ws = null;
    this.closed = false;
  }

  get readyState() {
    return this.ws ? this.ws.readyState : WebSocket.CLOSED;
  }

  get isOpen() {
    return this.readyState === WebSocket.OPEN;
  }

  connect() {
    this.closed = false;
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => this.onOpen();
    ws.onmessage = (event) => this.#dispatch(event.data);
    ws.onerror = () => this.onError(new Error('socket-error'));
    ws.onclose = (event) => {
      this.ws = null;
      this.onClose({ code: event.code, reason: event.reason || '', wasClean: event.wasClean });
    };
    return this;
  }

  sendJson(object) {
    if (!this.isOpen) return false;
    try {
      this.ws.send(JSON.stringify(object));
      return true;
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = 'client-stop') {
    this.closed = true;
    if (this.ws) {
      try {
        this.ws.close(code, reason);
      } catch {
        // already closing
      }
    }
  }

  #dispatch(data) {
    if (typeof data === 'string') {
      this.#parse(data);
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.#parse(new TextDecoder().decode(new Uint8Array(data)));
      return;
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      data
        .text()
        .then((text) => this.#parse(text))
        .catch(() => {});
    }
  }

  #parse(text) {
    if (!text) return;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return;
    }
    this.onMessage(parsed);
  }
}

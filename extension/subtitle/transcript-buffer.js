/**
 * Accumulates transcription fragments coming from the Live API.
 *
 * The API can send either deltas ("Hello") or the full line again
 * ("Hello world"), so a plain append produces duplicates. This helper keeps
 * one buffer per stream and detects the two cases.
 */
export class TranscriptBuffer {
  constructor({ maxLength = 600 } = {}) {
    this.maxLength = maxLength;
    this.text = '';
  }

  /**
   * @param {string} fragment
   * @returns {{ text: string, changed: boolean }}
   */
  push(fragment) {
    const piece = typeof fragment === 'string' ? fragment : '';
    if (!piece) return { text: this.text, changed: false };

    let next;
    if (!this.text) {
      next = piece;
    } else if (piece === this.text) {
      return { text: this.text, changed: false };
    } else if (piece.startsWith(this.text)) {
      next = piece; // cumulative snapshot
    } else if (this.text.endsWith(piece)) {
      return { text: this.text, changed: false };
    } else {
      next = this.text + piece; // delta
    }

    this.text = next.slice(-this.maxLength);
    return { text: this.text, changed: true };
  }

  reset() {
    this.text = '';
  }
}

/** Ring of completed lines, used for the two-line subtitle box. */
export class LineHistory {
  constructor({ maxLines = 2 } = {}) {
    this.maxLines = Math.max(1, maxLines);
    this.lines = [];
  }

  setMaxLines(value) {
    this.maxLines = Math.max(1, Number(value) || 1);
    if (this.lines.length > this.maxLines) this.lines = this.lines.slice(-this.maxLines);
  }

  commit(line) {
    const text = String(line || '').trim();
    if (!text) return this.lines;
    this.lines.push(text);
    if (this.lines.length > this.maxLines) this.lines = this.lines.slice(-this.maxLines);
    return this.lines;
  }

  clear() {
    this.lines = [];
    return this.lines;
  }
}

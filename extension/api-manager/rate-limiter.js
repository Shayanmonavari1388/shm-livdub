/**
 * Per-key rate limiting so two slides of the same session never hammer a key.
 * Pure logic: the caller supplies the clock, so it is testable.
 */
export class RateLimiter {
  constructor({ perMinute = 0, minIntervalMs = 0, windowMs = 60000 } = {}) {
    this.windowMs = windowMs;
    this.state = new Map();
    this.configure({ perMinute, minIntervalMs });
  }

  configure({ perMinute = this.perMinute, minIntervalMs = this.minIntervalMs } = {}) {
    this.perMinute = Number.isFinite(perMinute) ? Math.max(0, perMinute) : 0;
    this.minIntervalMs = Number.isFinite(minIntervalMs) ? Math.max(0, minIntervalMs) : 0;
  }

  #bucket(keyId, now) {
    let entry = this.state.get(keyId);
    if (!entry) {
      entry = { times: [], lastAt: 0 };
      this.state.set(keyId, entry);
    }
    if (entry.times.length > 0) {
      entry.times = entry.times.filter((t) => now - t < this.windowMs);
    }
    return entry;
  }

  /** @returns {{allowed:boolean, waitMs:number, reason:string}} */
  check(keyId, now = Date.now()) {
    const entry = this.#bucket(keyId, now);
    if (this.minIntervalMs > 0 && entry.lastAt) {
      const wait = this.minIntervalMs - (now - entry.lastAt);
      if (wait > 0) return { allowed: false, waitMs: wait, reason: 'min-interval' };
    }
    if (this.perMinute > 0 && entry.times.length >= this.perMinute) {
      const oldest = entry.times[0];
      return { allowed: false, waitMs: Math.max(0, this.windowMs - (now - oldest)), reason: 'rpm' };
    }
    return { allowed: true, waitMs: 0, reason: '' };
  }

  note(keyId, now = Date.now()) {
    const entry = this.#bucket(keyId, now);
    entry.times.push(now);
    entry.lastAt = now;
  }

  reset(keyId) {
    if (keyId === undefined) this.state.clear();
    else this.state.delete(keyId);
  }
}

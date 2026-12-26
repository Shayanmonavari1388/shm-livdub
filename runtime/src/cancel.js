/**
 * Cancel helpers for long-running work.
 *
 * A cancelled job must stop inside the current stage (speech recognition,
 * translation or speech synthesis), not wait for the segment to finish.
 */

export function cancelError() {
  const error = new Error('cancelled');
  error.code = 'cancelled';
  return error;
}

export function isCancelled(error) {
  return Boolean(
    error && (error.code === 'cancelled' || error.name === 'AbortError' || error.code === 'ABORT_ERR'),
  );
}

export function throwIfCancelled(signal) {
  if (signal && signal.aborted) throw cancelError();
}

/** Abort when the caller stops the job, or when the timeout passes. */
export function combineSignals(signal, timeoutMs) {
  if (!signal) return AbortSignal.timeout(timeoutMs);
  return AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
}

/** Wait for a promise, but stop waiting as soon as the caller cancels. */
export function raceCancel(promise, signal) {
  if (!signal) return promise;
  throwIfCancelled(signal);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(cancelError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

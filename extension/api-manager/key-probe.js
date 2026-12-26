/**
 * Explain a failed key probe in terms the user can act on.
 *
 * A probe can fail for reasons that say nothing about the key itself: a
 * blocked country, a firewall, or a key whose project lists no model. Those
 * failures still keep the key, so the user can test dubbing and read the real
 * error. A rejected key is never saved.
 */

const REGION = /location is not supported|failed_precondition|user location/i;
const NETWORK =
  /failed to fetch|network\s*error|load failed|err_internet|err_name|err_connection|timed? ?out|aborted|offline/i;
const INVALID =
  /api key not valid|api_key_invalid|invalid api key|permission denied|unauthorized|api key expired/i;

/**
 * @param {{ok?:boolean, error?:string, kind?:string}} probe
 * @returns {{code:string, save:boolean}}
 */
export function explainProbeFailure(probe = {}) {
  const message = String(probe.error || '');
  const kind = String(probe.kind || '');

  if (message === 'no-usable-model') return { code: 'noModel', save: true };
  if (/^secret-required$/.test(message)) return { code: 'input', save: false };
  if (/^secret-/.test(message) || message === 'too-many-keys') return { code: 'input', save: false };
  if (REGION.test(message)) return { code: 'region', save: true };
  if (INVALID.test(message)) return { code: 'invalid', save: false };
  if (NETWORK.test(message)) return { code: 'network', save: true };
  if (kind === 'auth') return { code: 'invalid', save: false };
  if (kind === 'quota') return { code: 'quota', save: true };
  return { code: 'unknown', save: true };
}

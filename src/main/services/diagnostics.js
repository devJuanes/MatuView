'use strict';

const os = require('node:os');
const { validateIceServers } = require('../../shared/protocol');

const timed = async (fn) => {
  const start = performance.now();
  const value = await fn();
  return { value, ms: Math.max(1, Math.round(performance.now() - start)) };
};

function hasNetwork() {
  return Object.values(os.networkInterfaces()).flat().some((i) => i && !i.internal && !i.address.startsWith('169.254.') && !i.address.startsWith('fe80:'));
}

/** Checks the services MatuView depends on. Results carry states only, never endpoints. */
async function runDiagnostics({ auth, signaling }) {
  const network = hasNetwork();
  const online = signaling.status.state === 'online';

  const account = (async () => {
    try {
      const { ms } = await timed(() => auth.call((token) => auth.provider.session(token)));
      return { ok: true, ms };
    } catch (err) {
      return { ok: false, error: err.key ? `@${err.key}` : '@errors.unexpected' };
    }
  })();

  const service = (async () => {
    if (!online) return { ok: false, error: signaling.status.detail || '@errors.noServer' };
    try {
      const { ms } = await timed(() => signaling.request('ping', 'pong'));
      return { ok: true, ms };
    } catch {
      return { ok: false, error: '@reason.noResponse' };
    }
  })();

  let ice = null;
  let iceError = null;
  if (online) {
    try {
      const reply = await signaling.request('ice.probe', 'ice.probe');
      if (reply.iceServers) ice = validateIceServers(reply.iceServers);
      else iceError = '@reason.rate';
    } catch {
      iceError = '@reason.noResponse';
    }
  }
  const [accountResult, serviceResult] = await Promise.all([account, service]);
  return {
    checkedAt: new Date().toISOString(),
    network,
    account: accountResult,
    service: serviceResult,
    ice,
    iceError,
    relayConfigured: online ? Boolean(signaling.status.turn) : null,
  };
}

module.exports = { runDiagnostics, hasNetwork };

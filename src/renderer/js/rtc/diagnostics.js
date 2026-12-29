import { api, set } from '../store.js';

const isTurn = (entry) => entry.urls.some((u) => /^turns?:/i.test(u));

/** Gathers ICE candidates the same way a session does and reports which kinds were reachable. */
async function probeIce(iceServers) {
  const pc = new RTCPeerConnection({ iceServers });
  const seen = new Set();
  const wanted = ['host'];
  if (iceServers.some((e) => !isTurn(e))) wanted.push('srflx');
  if (iceServers.some(isTurn)) wanted.push('relay');
  try {
    pc.createDataChannel('diagnostic');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 8000);
      pc.onicecandidate = ({ candidate }) => {
        if (!candidate) { clearTimeout(timer); resolve(); return; }
        const type = candidate.type || / typ (\w+)/.exec(candidate.candidate)?.[1];
        if (type) seen.add(type);
        if (wanted.every((k) => seen.has(k))) { clearTimeout(timer); resolve(); }
      };
      pc.createOffer().then((o) => pc.setLocalDescription(o)).catch((err) => { clearTimeout(timer); reject(err); });
    });
  } finally {
    pc.close();
  }
  return seen;
}

let running = false;

export async function runDiagnostics() {
  if (running) return;
  running = true;
  set({ diagnostics: { running: true } });
  try {
    const { ice, ...result } = await api.server.diagnose();
    let network = null;
    if (Array.isArray(ice)) {
      const stun = ice.some((e) => !isTurn(e));
      const turn = ice.some(isTurn);
      try {
        const seen = await probeIce(ice);
        network = {
          local: seen.has('host'),
          direct: stun ? seen.has('srflx') : null,
          relay: turn ? seen.has('relay') : null,
        };
      } catch {
        result.iceError = '@reason.negotiation';
      }
    }
    set({ diagnostics: { ...result, iceResult: network } });
  } catch (err) {
    set({ diagnostics: { failure: err.message } });
  } finally {
    running = false;
  }
}

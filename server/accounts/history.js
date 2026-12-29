'use strict';

const { AccountError } = require('./errors');

const LIMIT = 200;
const SIDES = { viewer: 'host', host: 'viewer' };

/** Connection history of the device bound to an account session. */
class ConnectionHistory {
  constructor(db) {
    this.db = db;
  }

  async rows(accountId, deviceId) {
    const sides = await Promise.all(Object.keys(SIDES).map(async (side) => {
      const rows = await this.db.recent('remote_sessions', { [`${side}_account_id`]: String(accountId), [`${side}_device_id`]: deviceId }, 'requested_at', LIMIT);
      return rows.filter((row) => !row[`${side}_hidden`]).map((row) => ({ side, row }));
    }));
    return sides.flat().sort((a, b) => Date.parse(b.row.requested_at) - Date.parse(a.row.requested_at)).slice(0, LIMIT);
  }

  async list(accountId, deviceId) {
    if (!deviceId) return [];
    const entries = await this.rows(accountId, deviceId);
    const missing = [...new Set(entries.filter(({ side, row }) => !row[`${SIDES[side]}_name`]).map(({ side, row }) => row[`${SIDES[side]}_device_id`]).filter(Boolean))];
    const devices = new Map((await this.db.whereIn('devices', 'id', missing.slice(0, 100))).map((d) => [d.id, d]));
    return entries.map(({ side, row }) => {
      const other = SIDES[side];
      const peerId = row[`${other}_device_id`];
      if (!peerId) return null;
      const known = devices.get(peerId);
      const started = Date.parse(row.started_at || row.requested_at);
      const ended = Date.parse(row.ended_at || row.requested_at);
      const duration = Number(row.duration_seconds) || (row.started_at ? Math.max(0, Math.round((ended - started) / 1000)) : 0);
      return {
        id: row.request_id,
        direction: side === 'viewer' ? 'outgoing' : 'incoming',
        peerId,
        peerName: row[`${other}_name`] || known?.name || '',
        platform: row[`${other}_platform`] || known?.platform || '',
        startedAt: new Date(started).toISOString(),
        endedAt: new Date(ended).toISOString(),
        duration,
        outcome: row.status,
        control: Boolean(row.control_used),
        relayed: row.started_at ? Boolean(row.relayed) : null,
        unattended: Boolean(row.unattended),
        reason: row.reason || '',
      };
    }).filter(Boolean);
  }

  /** Hides entries for this side only; the other participant keeps its own history. */
  async hide(accountId, deviceId, id) {
    if (!deviceId) return;
    if (id !== undefined && (typeof id !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(id))) throw new AccountError('invalid_request');
    for (const side of Object.keys(SIDES)) {
      const filters = { [`${side}_account_id`]: String(accountId), [`${side}_device_id`]: deviceId };
      if (id) filters.request_id = id;
      await this.db.update('remote_sessions', filters, { [`${side}_hidden`]: true });
    }
  }
}

module.exports = { ConnectionHistory };

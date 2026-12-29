'use strict';

const { AccountError } = require('./errors');
const { MatuDBError } = require('./matudb');

const iso = (ms = Date.now()) => new Date(ms).toISOString();

/** Persistent device directory and account linkage stored in MatuDB. */
class DeviceDirectory {
  constructor(accounts, { legacy = () => null } = {}) {
    this.accounts = accounts;
    this.db = accounts.db;
    this.legacy = legacy;
  }

  get(id) {
    return this.db.one('devices', { id });
  }

  /** Registers or refreshes a device whose signature was already verified. */
  register(device, { session, account }) {
    return this.accounts.serial(`device:${device.id}`, async () => {
      const now = iso();
      const row = await this.get(device.id);
      const knownKey = row?.public_key || this.legacy(device.id)?.publicKey;
      if (knownKey && knownKey !== device.publicKey) return 'conflict';
      if (row?.revoked_at) return 'revoked';
      const fields = { name: device.name, platform: device.platform, app_version: device.version || null, last_seen_at: now };
      if (row) await this.db.update('devices', { id: device.id }, fields);
      else await this.db.insert('devices', { id: device.id, public_key: device.publicKey, first_seen_at: now, ...fields });

      const link = { account_id: String(account.id), device_id: device.id };
      if (session.device_id && session.device_id !== device.id) return 'account';
      if (await this.db.one('account_devices', link)) {
        await this.db.update('account_devices', link, { last_used_at: now });
      } else {
        try {
          await this.db.insert('account_devices', { ...link, linked_at: now, last_used_at: now });
        } catch (err) {
          if (!(err instanceof MatuDBError && err.conflict)) throw err;
        }
      }
      if (!session.device_id) await this.db.update('auth_sessions', { id: session.id }, { device_id: device.id });
      return 'ok';
    });
  }

  touch(id) {
    return this.db.update('devices', { id }, { last_seen_at: iso() });
  }

  async list(accountId) {
    const [links, sessions] = await Promise.all([
      this.db.find('account_devices', { account_id: String(accountId) }, 100),
      this.accounts.activeSessions(String(accountId)),
    ]);
    const signedIn = new Set(sessions.map((s) => s.device_id).filter(Boolean));
    const devices = new Map((await this.db.whereIn('devices', 'id', links.map((l) => l.device_id))).map((d) => [d.id, d]));
    const rows = links.map((link) => {
      const device = devices.get(link.device_id);
      if (!device) return null;
      return {
        id: device.id,
        name: device.name,
        platform: device.platform,
        appVersion: device.app_version || null,
        linkedAt: link.linked_at,
        lastUsedAt: link.last_used_at,
        lastSeenAt: device.last_seen_at,
        revoked: Boolean(device.revoked_at),
        signedIn: signedIn.has(device.id),
      };
    });
    return rows.filter(Boolean).sort((a, b) => Date.parse(b.lastUsedAt) - Date.parse(a.lastUsedAt));
  }

  /** Removes a device from the account and signs that account out of it. */
  async revoke(accountId, deviceId, ctx) {
    const link = { account_id: String(accountId), device_id: deviceId };
    if (!(await this.db.one('account_devices', link))) throw new AccountError('device_not_found');
    const sessions = (await this.accounts.activeSessions(String(accountId))).filter((s) => s.device_id === deviceId);
    for (const s of sessions) await this.accounts.serial(`session:${s.id}`, () => this.accounts.revokeSession(s.id, 'revoke_all'));
    await this.db.remove('account_devices', link);
    this.accounts.revoked({ accountId: String(accountId), deviceId });
    this.accounts.audit('device.revoked', String(accountId), ctx, { deviceId, sessions: sessions.length });
  }
}

module.exports = { DeviceDirectory };

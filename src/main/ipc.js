'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ipcMain, clipboard, dialog, shell, nativeImage } = require('electron');
const v = require('../shared/validation');
const i18n = require('../shared/i18n');
const { APP_ORIGIN } = require('./core/windowing');

const { t } = i18n;

function isFrom(event, contents) {
  if (!contents || event.sender !== contents) return false;
  const frame = event.senderFrame;
  return Boolean(frame && frame === contents.mainFrame && frame.url.startsWith(`${APP_ORIGIN}/`));
}

const ANONYMOUS = new Set(['app:init', 'window:action', 'auth:state', 'auth:login', 'auth:register', 'auth:reset', 'setup:begin', 'setup:update', 'setup:complete', 'update:check', 'update:install']);
// Work that keeps an already running remote session alive while the app is locked.
const WHILE_LOCKED = new Set(['app:init', 'window:action', 'auth:state', 'lock:now', 'lock:unlock', 'lock:reset', 'session:end', 'session:rtc', 'session:rtcState',
  'session:ice', 'session:link', 'control:stop', 'files:incoming', 'files:begin', 'files:read', 'files:write', 'files:complete', 'files:end', 'session:reject']);

WHILE_LOCKED.add('remote:init');
WHILE_LOCKED.add('remote:ready');
for (const channel of ['update:check', 'update:install', 'chat:received']) WHILE_LOCKED.add(channel);

// Channels that drive the WebRTC link belong only to the window that hosts it.
const RTC_OWNER = new Set(['session:rtc', 'session:rtcState', 'session:ice', 'session:link', 'control:request',
  'files:send', 'files:incoming', 'files:begin', 'files:read', 'files:write', 'files:complete', 'files:end', 'chat:received']);
const REMOTE_ONLY = new Set(['remote:init', 'remote:ready', 'remote:showMain']);
const REMOTE_ALLOWED = new Set([...RTC_OWNER, ...REMOTE_ONLY, 'window:action', 'devices:add', 'session:end', 'control:stop', 'files:openFolder', 'files:preview']);

const remotePrefs = (p) => ({ theme: p.theme, language: p.language, allowFiles: p.allowFiles, notifications: p.notifications, notificationSound: p.notificationSound, pin: { locked: Boolean(p.pin?.locked) } });
const remoteDevices = (list) => list.map(({ id, alias, name }) => ({ id, alias, name }));

const IMAGES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.bmp': 'image/bmp' };
const TEXTS = new Set(['.txt', '.md', '.csv', '.json', '.log', '.xml', '.yml', '.yaml', '.ini']);
const OPENABLE = new Set([...Object.keys(IMAGES), ...TEXTS, '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt', '.ods', '.odp',
  '.mp3', '.wav', '.ogg', '.m4a', '.flac', '.mp4', '.webm', '.mkv', '.mov', '.avi', '.zip', '.7z', '.rar', '.rtf']);

async function previewFile(file, large) {
  const ext = path.extname(file).toLowerCase();
  const stat = await fs.promises.stat(file);
  if (!stat.isFile()) return null;
  if (IMAGES[ext]) {
    if (stat.size > 25 * 1024 * 1024) return null;
    const image = nativeImage.createFromPath(file);
    if (!image.isEmpty()) {
      const { width, height } = image.getSize();
      const limit = large ? 1400 : 160;
      const scale = Math.min(1, limit / Math.max(width, height));
      const out = scale < 1 ? image.resize({ width: Math.max(1, Math.round(width * scale)), quality: 'good' }) : image;
      const url = ext === '.png' ? out.toDataURL() : `data:image/jpeg;base64,${out.toJPEG(large ? 88 : 78).toString('base64')}`;
      return { kind: 'image', url, width, height };
    }
    if (stat.size > 4 * 1024 * 1024) return null;
    const data = await fs.promises.readFile(file);
    return { kind: 'image', url: `data:${IMAGES[ext]};base64,${data.toString('base64')}` };
  }
  if (large && TEXTS.has(ext)) {
    const handle = await fs.promises.open(file, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(stat.size, 16 * 1024));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      if (text.includes('\u0000')) return null;
      return { kind: 'text', text, truncated: stat.size > bytesRead };
    } finally {
      await handle.close();
    }
  }
  return null;
}

function errorText(err) {
  if (err.key && i18n.has(err.key)) return t(err.key, err.params || {});
  if (err instanceof v.ValidationError) return t('errors.invalid');
  // Raw system errors can expose paths or hosts to the interface.
  if (err.code && (err.syscall || err.errno || err.path)) return t('errors.unexpected');
  return err.message || t('errors.unexpected');
}

function registerIpc(ctx) {
  const { getWindow, auth, prefs, pin, identity, settings, devices, history, transferRecords, signaling, sessions, transfers, input, info, updater, notifier } = ctx;

  const handle = (channel, fn) => ipcMain.handle(channel, async (event, payload) => {
    const remote = ctx.remote.fromContents(event.sender);
    const win = remote ? remote.win : getWindow();
    const denied = { ok: false, error: t('errors.unauthorized') };
    if (!isFrom(event, win?.webContents)) return denied;
    const owner = ctx.remote.get(sessions.current?.requestId) || null;
    if (remote) {
      if (!REMOTE_ALLOWED.has(channel)) return denied;
      if (owner !== remote) return { ok: false, error: t('errors.noSession') };
    } else if (REMOTE_ONLY.has(channel) || (owner && RTC_OWNER.has(channel))) return denied;
    if (!auth.session && !ANONYMOUS.has(channel)) return { ok: false, error: t('errors.loginRequired') };
    if (pin.locked && !WHILE_LOCKED.has(channel)) return { ok: false, error: t('errors.appLocked') };
    try {
      return { ok: true, data: await fn(payload, win, remote) };
    } catch (err) {
      if (!err.key) console.warn(`[ipc] ${channel}:`, err.message);
      return { ok: false, error: errorText(err) };
    }
  });

  const emit = (type, data) => ctx.emit(type, data);
  const syncPrefs = () => { const p = prefs.get(); emit('settings', p); return p; };
  const ask = async (win, options) => (await dialog.showMessageBox(win, { cancelId: 1, defaultId: 1, noLink: true, ...options })).response === 0;
  const applyAppearance = (before) => {
    const now = settings.get();
    if (before.theme !== now.theme) ctx.applyTheme();
    if (before.language !== now.language) ctx.applyLanguage();
  };

  handle('auth:state', () => auth.state());
  handle('auth:login', (payload) => auth.login(payload));
  handle('auth:register', (payload) => auth.register(payload));
  handle('auth:reset', (email) => auth.resetPassword(email));
  handle('auth:logout', () => auth.logout());
  handle('auth:revokeAll', () => auth.revokeAll());
  handle('auth:password', (payload) => auth.changePassword(payload));
  handle('account:devices', () => auth.devices());
  handle('account:revokeDevice', async (id, win) => {
    v.deviceId(id);
    if (id === identity.id) v.error('errors.revokeSelf');
    const ok = await ask(win, { type: 'warning', buttons: [t('accountDevices.revoke'), t('common.cancel')], message: t('accountDevices.revokeTitle'), detail: t('accountDevices.revokeDetail') });
    if (!ok) return false;
    return auth.revokeDevice(id);
  });
  handle('app:website', async () => {
    if (!/^https:\/\//.test(ctx.website || '')) v.error('errors.notAllowed');
    await shell.openExternal(ctx.website);
  });

  handle('setup:begin', () => { prefs.beginSetup(); return syncPrefs(); });
  handle('setup:update', async (patch) => {
    const before = settings.get();
    await prefs.updateSetup(patch);
    applyAppearance(before);
    return syncPrefs();
  });
  handle('setup:complete', () => { prefs.completeSetup(); return syncPrefs(); });

  const security = () => pin.state();
  handle('security:update', async (payload, win) => {
    if (payload?.changes?.unattended === true && !info.capabilities.unattended) v.error('platform.noUnattended');
    const changed = await prefs.updateSecurity(payload, () => ask(win, {
      type: 'warning', buttons: [t('security.unattendedEnable'), t('common.cancel')],
      message: t('security.unattendedConfirm'), detail: info.endShortcut ? t('security.unattendedDetail', { shortcut: info.endShortcut }) : t('security.unattendedDetailNoShortcut'),
    }));
    pin.activeSince = Date.now();
    syncPrefs();
    if (changed && settings.get().accessPolicy === 'deny' && sessions.current?.state === 'incoming') sessions.respond(false);
    return changed;
  });
  handle('pin:set', async (value) => {
    await pin.setup(value);
    settings.update({ lockEnabled: true });
    syncPrefs();
    return security();
  });
  handle('pin:change', async (p) => { await pin.change(v.object(p).current, p.next); syncPrefs(); return security(); });
  handle('pin:remove', async (value) => {
    await pin.remove(value);
    prefs.dropPinDependent();
    syncPrefs();
    return security();
  });
  handle('lock:now', () => {
    if (!settings.get().lockEnabled) v.error('errors.lockDisabled');
    return pin.lock();
  });
  handle('lock:unlock', async (value) => {
    await pin.unlock(value);
    syncPrefs();
    return security();
  });
  handle('lock:reset', async (_p, win) => {
    const ok = await ask(win, { type: 'warning', buttons: [t('lock.resetConfirm'), t('common.cancel')], message: t('lock.resetTitle'), detail: t('lock.resetDetail') });
    if (!ok) return false;
    sessions.finish('@reason.signedOut');
    await auth.logout();
    await pin.clear();
    prefs.dropPinDependent();
    settings.update({ accessPolicy: settings.get().accessPolicy === 'deny' ? 'deny' : 'ask', unattended: false });
    for (const d of devices.list()) if (d.trusted) devices.setTrusted(d.id, false);
    syncPrefs();
    return true;
  });

  const devicesPayload = () => devices.list().map((d) => ({ ...d, online: ctx.presence.get(d.id) ?? null }));
  const syncDevices = () => { emit('devices', devicesPayload()); ctx.refreshPresence(); };
  const peer = () => {
    const s = sessions.requireSession();
    if (s.state !== 'connected') v.error('errors.notConnected');
    return s.peer;
  };

  // A host that only admits authorized devices drops one whose authorization was withdrawn.
  const afterRevocation = () => {
    const s = sessions.current;
    if (s?.role === 'host' && settings.get().accessPolicy === 'authorized' && !devices.isAuthorized(s.peer)) return sessions.finish('@reason.policy', s.sessionId ? 'ended' : 'rejected');
    if (s?.role === 'host' && s.unattended && s.peer && !devices.isTrusted(s.peer)) {
      if (!s.sessionId) return sessions.finish('@reason.policy', 'rejected');
      s.unattended = false;
      if (s.control !== 'off') sessions.stopControl();
    }
    sessions.publish();
    return undefined;
  };

  handle('app:init', () => ({
    info,
    identity: identity.toPublic(),
    settings: prefs.get(),
    server: signaling.status,
    session: sessions.snapshot(),
    devices: devicesPayload(),
    history: history.list(),
    transfers: { active: transfers.publicList(), records: transferRecords.list() },
    input: input.describe(),
    update: updater.snapshot(),
  }));

  handle('update:check', () => updater.check());
  handle('update:install', () => {
    if (sessions.current) sessions.finish('@reason.appClosed');
    updater.install().catch((err) => console.warn('update:', err.message));
    return updater.snapshot();
  });

  handle('window:action', (action, win) => {
    switch (v.oneOf(action, 'action', ['minimize', 'maximize', 'close', 'fullscreen'])) {
      case 'minimize': win.minimize(); break;
      case 'maximize': win.isMaximized() ? win.unmaximize() : win.maximize(); break;
      case 'close': win.close(); break;
      case 'fullscreen': if (!pin.locked || win.isFullScreen()) win.setFullScreen(!win.isFullScreen()); break;
    }
  });

  handle('clipboard:copy', async (value) => { await clipboard.writeText(v.string(value, 'text', { max: 2000 })); });

  handle('server:connect', (enabled) => {
    if (v.boolean(enabled, 'enabled')) {
      if (sessions.current) return;
      ctx.connectService();
    } else {
      sessions.finish('@reason.serverDisconnected');
      signaling.disconnect();
    }
  });

  handle('settings:update', (patch) => {
    const before = settings.get();
    const next = prefs.updateGeneral(patch);
    if (before.deviceName !== next.deviceName && signaling.status.state !== 'offline') {
      if (sessions.current) sessions.once('ended', () => setImmediate(ctx.connectService));
      else ctx.connectService();
    }
    if (!next.allowControl && sessions.current?.role === 'host') sessions.stopControl();
    applyAppearance(before);
    return syncPrefs();
  });

  handle('connection:diagnose', () => ctx.diagnostics());
  handle('devices:lookup', async (id) => {
    v.deviceId(id);
    if (id === identity.id) return 'self';
    if (signaling.status.state !== 'online') return null;
    try {
      const reply = await signaling.request('device.lookup', 'device.lookup', { id });
      return ['self', 'rate', 'unknown', 'offline', 'busy', 'available'].includes(reply.status) ? reply.status : null;
    } catch {
      return null;
    }
  });
  handle('settings:pickFolder', async (_payload, win) => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: t('dialog.downloadsFolder'), defaultPath: settings.get().downloadsDir, properties: ['openDirectory', 'createDirectory'],
    });
    if (canceled || !filePaths[0]) return prefs.get();
    settings.update({ downloadsDir: filePaths[0] });
    return syncPrefs();
  });

  handle('devices:add', (payload, _win, remote) => {
    const { id, alias } = remote ? { id: sessions.current.target } : v.object(payload);
    v.deviceId(id);
    const current = sessions.current?.peer?.id === id ? sessions.current.peer : null;
    const past = history.list().find((h) => h.peerId === id && h.peerName);
    const known = current || (past ? { name: past.peerName, platform: past.platform } : null);
    devices.add({ id, alias: alias || '', peer: known });
    syncDevices();
    sessions.publish();
  });
  handle('devices:rename', (p) => { devices.rename(v.object(p).id, p.alias); syncDevices(); });
  handle('devices:authorize', async (p) => {
    const { id, authorized, pin: code } = v.object(p);
    v.boolean(authorized, 'authorized');
    const entry = devices.require(id);
    if (authorized) {
      if (!entry.publicKey) v.error('errors.deviceUnlinked');
      if (pin.configured) await pin.verify(code);
    }
    devices.setAuthorized(id, authorized);
    syncDevices();
    afterRevocation();
    return true;
  });
  handle('devices:trust', async (p) => {
    const { id, trusted, pin: code } = v.object(p);
    v.deviceId(id);
    v.boolean(trusted, 'trusted');
    if (trusted) {
      if (!devices.pinnedKey(id)) v.error('errors.deviceUnlinked');
      if (pin.configured) await pin.verify(code);
      if (pin.locked) v.error('errors.appLocked');
      if (!devices.get(id)) {
        const current = sessions.current?.peer?.id === id ? sessions.current.peer : null;
        const past = history.list().find((h) => h.peerId === id && h.peerName);
        devices.add({ id, peer: current || (past ? { name: past.peerName, platform: past.platform } : null) });
      }
    }
    devices.setTrusted(id, trusted);
    syncDevices();
    afterRevocation();
    const s = sessions.current;
    if (trusted && s?.role === 'host' && s.peer?.id === id) {
      s.controlWithdrawn = false;
      sessions.inviteControl(s);
    }
    return true;
  });
  handle('devices:known', () => {
    const seen = new Map();
    for (const h of history.list()) {
      if (seen.has(h.peerId) || devices.get(h.peerId) || !devices.pinnedKey(h.peerId)) continue;
      seen.set(h.peerId, { id: h.peerId, name: h.peerName || '', platform: h.platform || '' });
    }
    return [...seen.values()].slice(0, 30);
  });
  handle('devices:remove', (id) => { devices.remove(id); syncDevices(); sessions.publish(); afterRevocation(); });
  handle('devices:revokeAuthorized', async (_p, win) => {
    const ok = await ask(win, { type: 'warning', buttons: [t('security.revokeAllDevices'), t('common.cancel')], message: t('security.revokeAllDevicesTitle'), detail: t('security.revokeAllDevicesDetail') });
    if (!ok) return false;
    for (const d of devices.list()) if (d.authorized) devices.setAuthorized(d.id, false);
    syncDevices();
    afterRevocation();
    return true;
  });
  handle('devices:forgetKey', async (id, win) => {
    v.deviceId(id);
    const ok = await ask(win, {
      type: 'warning', buttons: [t('incoming.forgetKey'), t('common.cancel')],
      message: t('dialog.forgetTitle'), detail: t('dialog.forgetDetail'),
    });
    if (!ok) return false;
    devices.forget(id);
    syncDevices();
    afterRevocation();
    return true;
  });
  handle('devices:refresh', () => ctx.refreshPresence());

  handle('history:remove', async (id) => {
    v.token(id);
    if (history.get(id)?.synced) await auth.hideHistory(id);
    else auth.hideHistory(id).catch(() => {});
    history.remove(id);
    emit('history', history.list());
  });
  handle('history:clear', async () => {
    if (history.list().some((h) => h.synced)) await auth.hideHistory(null);
    else auth.hideHistory(null).catch(() => {});
    history.clear();
    emit('history', []);
  });
  handle('history:refresh', async () => { await ctx.syncHistory(); return history.list(); });

  handle('session:connect', (id) => {
    const update = updater.snapshot();
    if (update.mandatory && update.status !== 'idle') v.error('update.required');
    sessions.connect(id);
  });
  handle('session:accept', (code) => sessions.respond(true, code ?? null));
  handle('session:reject', () => sessions.respond(false));
  handle('session:end', (reason) => {
    if (reason) return sessions.finish(v.string(reason, 'reason', { max: 200 }), 'failed');
    return sessions.finish('@reason.youEnded');
  });
  handle('session:source', (id) => sessions.chooseSource(id));
  handle('session:rtc', (payload) => sessions.sendRtc(payload));
  handle('session:rtcState', (state) => sessions.setRtcState(v.oneOf(state, 'state', ['connected', 'reconnecting', 'failed', 'closed'])));
  handle('session:ice', () => sessions.refreshIce());
  handle('session:link', (relayed, _win, remote) => {
    sessions.report(sessions.requireSession(), { relayed: v.boolean(relayed, 'relayed') });
    if (remote) emit('link', { relay: relayed });
  });

  handle('remote:init', () => ({
    info: { platform: info.platform, profile: info.profile },
    settings: remotePrefs(prefs.get()),
    session: sessions.snapshot(),
    devices: remoteDevices(devices.list()),
    transfers: transfers.publicList(),
  }));
  handle('remote:ready', (_p, _win, remote) => { ctx.remote.markReady(remote); });
  handle('remote:focus', () => {
    const s = sessions.current;
    if (s?.role !== 'viewer') v.error('errors.noSession');
    ctx.remote.focus(s.requestId);
  });
  handle('remote:showMain', () => {
    const win = getWindow();
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  });
  handle('control:request', () => sessions.requestControl());
  handle('control:stop', () => sessions.stopControl());
  handle('control:answer', (p) => {
    const { id, allow } = v.object(p);
    ctx.answerControl(v.token(id), v.boolean(allow, 'allow'));
  });

  const peerName = (peer) => devices.get(peer.id)?.alias || peer.name;
  const focusSession = (target) => {
    const s = sessions.current;
    const entry = s && ctx.remote.get(s.requestId);
    if (entry) {
      ctx.remote.focus(s.requestId);
      ctx.remote.send(s.requestId, 'openPanel', target);
    } else {
      ctx.showMain();
      emit('openPanel', target);
    }
  };
  let chatWindow = { at: 0, count: 0 };
  handle('chat:received', (text) => {
    const s = sessions.requireSession();
    const body = v.string(text, 'text', { min: 1, max: 2000 }).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
    const now = Date.now();
    if (now - chatWindow.at > 10000) chatWindow = { at: now, count: 0 };
    if (++chatWindow.count > 20) return { sound: false };
    const sound = notifier.notify({
      title: t('notify.chatTitle', { name: peerName(s.peer) }), body, privateBody: t('notify.chatPrivate'),
      onClick: () => focusSession('chat'),
    });
    return { sound };
  });

  ipcMain.on('input:event', (event, payload) => {
    if (!auth.session || !isFrom(event, getWindow()?.webContents)) return;
    try { sessions.handleInput(payload); } catch { /* drop invalid input */ }
  });

  const pickFile = async (win) => {
    const session = sessions.requireSession();
    peer();
    if (ctx.pickingFile) return null;
    ctx.pickingFile = true;
    try {
      const { canceled, filePaths } = await dialog.showOpenDialog(win, { title: t('files.send'), properties: ['openFile'] });
      if (canceled || !filePaths[0]) return null;
      if (pin.locked) v.error('errors.appLocked');
      if (sessions.current !== session) v.error('errors.noSession');
      return transfers.offer(filePaths[0], peer());
    } finally {
      ctx.pickingFile = false;
    }
  };
  handle('files:send', (_p, win) => pickFile(win));
  // The dashboard forwards file actions to the remote window that owns the data channel.
  handle('files:remote', async (p, win) => {
    const { action, id } = v.object(p);
    const s = sessions.requireSession();
    const entry = ctx.remote.get(s.requestId);
    if (!entry) v.error('errors.noSession');
    peer();
    v.oneOf(action, 'action', ['send', 'accept', 'reject', 'cancel']);
    if (action === 'send') {
      const offer = await pickFile(win);
      if (!offer) return null;
      if (!ctx.remote.send(s.requestId, 'fileAction', { action, offer })) transfers.end(offer.id, 'failed', '@files.err.noSession');
      return offer.id;
    }
    transfers.require(id, action === 'cancel' ? undefined : 'receive');
    ctx.remote.send(s.requestId, 'fileAction', { action, id });
    return id;
  });
  handle('files:incoming', (offer) => {
    const remote = peer();
    const id = transfers.incoming(offer, remote);
    const auto = devices.isTrusted(remote) || (!pin.locked && settings.get().fileReceive === 'trusted' && devices.isAuthorized(remote));
    if (!auto) {
      const item = transfers.require(id);
      const sound = notifier.notify({
        title: t('notify.fileTitle', { name: peerName(remote) }), body: item.name, privateBody: t('notify.filePrivate'),
        onClick: () => focusSession('files'),
      });
      if (sound) {
        const entry = ctx.remote.get(sessions.current?.requestId);
        if (entry) ctx.remote.send(entry.id, 'chime', 'file');
        else emit('chime', 'file');
      }
    }
    return auto;
  });
  handle('files:begin', (id) => {
    const remote = peer();
    if (pin.locked && transfers.require(id).direction === 'receive' && !devices.isTrusted(remote)) v.error('errors.appLocked');
    return transfers.begin(id);
  });
  const localFile = (id) => {
    v.uuid(id);
    const active = transfers.active.get(id);
    const record = active ? (active.direction === 'send' ? active : null) : transferRecords.get(id);
    if (!record?.path || !fs.existsSync(record.path)) v.error('errors.fileMissing');
    return record;
  };
  handle('files:preview', async (p, _win, remote) => {
    const { id, large } = v.object(p);
    if (remote && !transfers.active.has(v.uuid(id))) return null;
    try { return await previewFile(localFile(id).path, large === true); } catch { return null; }
  });
  handle('files:open', async (id) => {
    const record = localFile(id);
    if (!OPENABLE.has(path.extname(record.path).toLowerCase())) v.error('files.err.open');
    if (await shell.openPath(record.path)) v.error('files.err.open');
  });
  handle('files:read', (id) => transfers.read(id));
  handle('files:write', (p) => transfers.write(v.object(p).id, p.chunks));
  handle('files:complete', (p) => transfers.complete(v.object(p).id, p.digest));
  handle('files:end', (p) => transfers.end(v.object(p).id, p.status, p.error));
  handle('files:reveal', (id) => {
    const record = transferRecords.get(v.uuid(id));
    if (!record?.path || !fs.existsSync(record.path)) v.error('errors.fileMissing');
    shell.showItemInFolder(record.path);
  });
  handle('files:clear', () => { transferRecords.clear(); emit('transferRecords', []); });
  handle('files:openFolder', async () => {
    const dir = settings.get().downloadsDir;
    await fs.promises.mkdir(dir, { recursive: true });
    const error = await shell.openPath(dir);
    if (error) v.error('errors.folder');
  });

  return devicesPayload;
}

module.exports = { registerIpc, remotePrefs, remoteDevices };

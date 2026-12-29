import { t, msg, locale } from '../../modules/i18n.js';
import { h, icon, mount } from '../ui/dom.js';
import { api, state, set, navigate } from '../store.js';
import { button, iconButton, pageHeader, field, input, select, toggle, attempt, badge, toast, confirmDialog, modal } from '../ui/components.js';
import { serverLabel, copyIdButton } from '../ui/connection.js';
import { themePicker, languagePicker, choiceGroup } from '../ui/preferences.js';
import { askPin, createPinDialog, changePinDialog } from '../ui/security.js';
import { formatId, formatDate, formatTime, formatBytes, platformName, deviceName } from '../format.js';
import { runDiagnostics } from '../rtc/diagnostics.js';
import { applyTheme } from '../../modules/theme.js';
import { getAccount } from '../../modules/storage.js';
import { logout, revokeAllSessions } from '../../modules/authentication.js';
import { rules, setLoading, showAlert } from '../../views/auth/form.js';
import { toggleAuthorization } from './devices.js';
import { sessionLabel } from './session.js';
import { renderAbout } from './about.js';
import { setTrust, trustPerks } from '../ui/trust.js';
import { chime } from '../ui/notify.js';

const save = (patch, message) => attempt(() => api.settings.update(patch), message);
const refresh = () => set({ settings: { ...state.settings } });
const longDate = (iso) => new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(iso));

function section(iconName, title, ...children) {
  return h('section', { class: 'panel settings-section' }, title && h('h3', { class: 'panel-title' }, icon(iconName, 16), title), h('div', { class: 'stack' }, children));
}

function props(rows) {
  return h('dl', { class: 'props flush' }, rows.filter((r) => r && r[1]).map(([k, v]) => [h('dt', {}, k), h('dd', { class: 'selectable' }, v)]));
}

function notice(name, text, tone = '') {
  return h('div', { class: `notice ${tone}`.trim() }, icon(name, 16), h('span', {}, text));
}

/* Account */

function passwordDialog() {
  const pass = (autocomplete) => input({ type: 'password', autocomplete, maxlength: 128 });
  const current = pass('current-password');
  const next = pass('new-password');
  const confirm = pass('new-password');
  const alert = h('div', {});
  const submit = button(t('account.changePassword'), { variant: 'primary', onClick: () => run() });
  async function run() {
    if (submit.disabled) return;
    const problem = rules.password(current.value) || rules.newPassword(next.value)
      || (!confirm.value ? t('auth.valid.confirmRequired') : confirm.value !== next.value ? t('auth.valid.mismatch') : '')
      || (current.value === next.value ? t('auth.error.same_password') : '');
    if (problem) return showAlert(alert, 'error', problem);
    showAlert(alert, 'error', '');
    setLoading(submit, true);
    try {
      await api.auth.changePassword({ current: current.value, next: next.value });
      dialog.close();
      toast(t('account.passwordChanged'), 'success');
    } catch (err) {
      setLoading(submit, false);
      showAlert(alert, 'error', err.message);
    }
    return undefined;
  }
  const dialog = modal({
    title: t('account.changePassword'),
    iconName: 'key-round',
    body: h('form', { class: 'stack', novalidate: true, onSubmit: (e) => { e.preventDefault(); run(); } },
      field(t('account.currentPassword'), current),
      field(t('account.newPassword'), next, t('auth.strength.hint')),
      field(t('register.confirm'), confirm),
      h('p', { class: 'muted small' }, t('account.passwordHint')),
      alert,
      h('button', { type: 'submit', hidden: true })),
    actions: [button(t('common.cancel'), { onClick: () => dialog.close() }), submit],
  });
}

function accountTab() {
  const account = getAccount();
  const user = account.user;
  if (!user) return [];
  const initials = user.name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toLocaleUpperCase(locale())).join('');
  return [
    h('section', { class: 'panel profile' },
      h('div', { class: 'profile-avatar', 'aria-hidden': 'true' }, initials),
      h('div', { class: 'grow' }, h('h3', { class: 'truncate' }, user.name), h('p', { class: 'muted truncate' }, user.email)),
      user.status === 'active' && badge(t('account.active'), 'success', true)),
    section('circle-user-round', t('account.info'),
      props([
        [t('register.name'), user.name],
        [t('auth.email'), user.email],
        user.createdAt && [t('account.since'), longDate(user.createdAt)],
        user.lastLoginAt && [t('account.lastLogin'), formatDate(user.lastLoginAt)],
        [t('account.sessionType'), t(account.persistent ? 'account.persistent' : 'account.temporary')],
      ]),
      h('p', { class: 'muted small' }, t(account.renewable ? 'account.renewable' : 'account.notRenewable'))),
    section('key-round', t('account.access'),
      h('div', { class: 'toggle-row' },
        h('div', {}, h('strong', {}, t('auth.password')), h('small', {}, t('account.passwordRow'))),
        button(t('account.changePassword'), { iconName: 'key-round', onClick: passwordDialog })),
      h('div', { class: 'actions-row' },
        button(t('auth.logout'), { iconName: 'log-out', onClick: async () => {
          if (state.session.state !== 'idle' && !(await confirmDialog({ title: t('auth.logout'), text: t('auth.logoutActive'), confirm: t('auth.logout') }))) return;
          attempt(() => logout());
        } }),
        button(t('account.revoke'), { iconName: 'shield-off', variant: 'danger', onClick: async () => {
          if (await confirmDialog({ title: t('account.revoke'), text: t('account.revokeText'), confirm: t('account.revoke'), danger: true })) {
            attempt(() => revokeAllSessions());
          }
        } }))),
  ];
}

/* Appearance and language */

function appearanceTab(s) {
  return section('palette', t('settings.theme'),
    themePicker(s.theme, (value) => {
      applyTheme(value);
      save({ theme: value });
    }),
    h('p', { class: 'muted small' }, t('theme.systemHint')));
}

function languageTab(s) {
  return section('languages', t('settings.language'),
    languagePicker(s.language, (value) => { if (value !== s.language) save({ language: value }); }));
}

/* Security */

const POLICIES = [['ask', 'hand'], ['pin', 'key-round'], ['authorized', 'shield-check'], ['deny', 'ban']];
const LOCK_TIMEOUTS = [0, 1, 5, 10, 15, 30];

/** Mirrors the main-process rule only to know when to prompt; the main process enforces it. */
function needsPin(changes) {
  const s = state.settings;
  const next = { ...s, ...changes };
  if (!s.pin.configured) return false;
  return (s.accessPolicy !== 'ask' && next.accessPolicy === 'ask')
    || (s.accessPolicy === 'pin' && next.accessPolicy !== 'pin')
    || (s.accessPolicy === 'deny' && next.accessPolicy !== 'deny')
    || (s.lockEnabled && changes.lockEnabled === false)
    || (!s.unattended && next.unattended);
}

async function updateSecurity(changes, message = t('security.saved')) {
  const s = state.settings;
  if ((changes.accessPolicy === 'pin' || changes.unattended || changes.lockEnabled) && !s.pin.configured) {
    toast(t('security.pinFirst'), 'info');
    refresh();
    createPinDialog(() => updateSecurity(changes, message));
    return;
  }
  const done = (ok) => { if (ok && message) toast(message, 'success'); refresh(); };
  if (needsPin(changes)) {
    refresh();
    askPin({ title: t('security.confirmWithPin'), text: t('security.confirmWithPinText'), run: (pin) => api.security.update({ changes, pin }), onDone: done });
    return;
  }
  const ok = await attempt(() => api.security.update({ changes }));
  done(ok);
}

function platformNotes() {
  const { capture, vault } = state.info.capabilities;
  const control = state.input;
  const notes = [];
  if (capture === 'portal') notes.push(['monitor-up', t('platform.capturePortal')]);
  if (capture === 'macos') notes.push(['monitor-up', t('platform.captureMac')]);
  if (control.available) notes.push(['mouse-pointer-2', t(`platform.control.${control.backend}`)]);
  else notes.push(['mouse-pointer-2', t(`platform.problem.${control.problem || 'unsupported'}`), 'warning']);
  if (!vault) notes.push(['lock', t('platform.noVault'), 'warning']);
  if (state.info.endShortcut) notes.push(['keyboard', t('session.shortcut', { shortcut: state.info.endShortcut })]);
  return section('monitor', t('platform.title'),
    h('ul', { class: 'notes' }, notes.map(([name, text, tone]) => h('li', { class: tone }, icon(name, 16), h('span', {}, text)))));
}

function authorizedList() {
  const list = state.devices.filter((d) => d.authorized);
  return section('shield-check', t('security.authorizedDevices'),
    h('p', { class: 'muted small' }, t('security.authorizedHint')),
    list.length
      ? h('div', { class: 'mini-list' }, list.map((d) => h('div', { class: 'mini-row' },
        h('div', { class: 'avatar small trusted' }, icon('shield-check', 16)),
        h('div', { class: 'grow' }, h('strong', { class: 'truncate' }, deviceName(state, d.id)),
          h('small', { class: 'muted mono' }, formatId(d.id))),
        button(t('devices.unauthorize'), { size: 'sm', onClick: () => toggleAuthorization(d) }))))
      : h('p', { class: 'muted' }, t('security.noAuthorized')),
    h('div', { class: 'actions-row' },
      button(t('policy.manageDevices'), { size: 'sm', iconName: 'laptop', onClick: () => navigate('devices') }),
      list.length > 1 && button(t('security.revokeAllDevices'), { size: 'sm', variant: 'ghost', iconName: 'shield-off', onClick: async () => {
        if (await attempt(() => api.devices.revokeAuthorized())) toast(t('security.saved'), 'success');
      } })));
}

function securityTab(s) {
  const configured = s.pin.configured;
  const idle = select(LOCK_TIMEOUTS.map((m) => [String(m), m ? t(m === 1 ? 'security.minute' : 'security.minutes', { count: m }) : t('security.never')]),
    String(s.autoLockMinutes), (v) => updateSecurity({ autoLockMinutes: Number(v) }));
  idle.disabled = !configured || !s.lockEnabled;
  const lockToggle = toggle(t('security.lockEnabled'), t('security.lockEnabledHint'), configured && s.lockEnabled, (v) => updateSecurity({ lockEnabled: v }));

  return [
    section('lock', t('security.localLock'),
      h('p', { class: 'muted small' }, t('security.localLockHint')),
      h('div', { class: 'setting-line' },
        h('div', { class: 'grow' }, h('strong', {}, t('pin.title')),
          h('small', { class: 'muted' }, configured ? t(s.pin.secureStorage ? 'pin.storageOs' : 'pin.storageFile') : t('pin.none'))),
        badge(t(configured ? 'common.enabled' : 'common.disabled'), configured ? 'success' : 'neutral', true)),
      configured
        ? h('div', { class: 'actions-row' },
          button(t('security.lockNow'), { iconName: 'lock', variant: 'primary', disabled: !s.lockEnabled, onClick: () => attempt(() => api.security.lock()) }),
          button(t('pin.change'), { iconName: 'key-round', onClick: () => changePinDialog(() => toast(t('pin.changed'), 'success')) }),
          button(t('pin.remove'), { iconName: 'lock-open', variant: 'ghost', onClick: () => askPin({
            title: t('pin.remove'), text: t('pin.removeHint'), confirm: t('pin.remove'), danger: true,
            run: (pin) => api.security.removePin(pin), onDone: () => toast(t('pin.removed'), 'success'),
          }) }))
        : h('div', { class: 'actions-row' }, button(t('pin.setup'), { iconName: 'key-round', variant: 'primary', onClick: () => createPinDialog(() => toast(t('pin.created'), 'success')) })),
      lockToggle,
      field(t('security.autoLock'), idle, t('security.autoLockHint'))),
    section('shield-check', t('policy.title'),
      h('p', { class: 'muted small' }, t('policy.hint')),
      choiceGroup(t('policy.title'), POLICIES.map(([value, name]) => ({
        value,
        content: [h('span', { class: 'choice-icon' }, icon(name, 18)), h('span', { class: 'lang-text' }, h('strong', {}, t(`policy.${value}`)), h('small', {}, t(`policy.${value}Text`)))],
      })), s.accessPolicy, (value) => {
        if (value !== s.accessPolicy) updateSecurity({ accessPolicy: value, unattended: false }, t('policy.saved'));
      }, 'policies'),
      state.input.available && toggle(t('settings.allowControl'), t('settings.controlConsent'), s.allowControl, (v) => save({ allowControl: v }))),
    s.accessPolicy === 'authorized' && authorizedList(),
    platformNotes(),
  ];
}

/* Devices */

let loadingSoon = false;

async function loadAccountDevices() {
  const previous = state.accountDevices?.list || [];
  set({ accountDevices: { loading: true, list: previous } });
  try {
    set({ accountDevices: { list: await api.account.devices(), at: Date.now() } });
  } catch (err) {
    set({ accountDevices: { list: [], error: err.message, at: Date.now() } });
  }
}

function deviceStatus(d) {
  if (d.revoked) return badge(t('accountDevices.blocked'), 'danger', true);
  return d.online ? badge(t('server.state.online'), 'success', true) : badge(t('server.state.offline'), 'neutral', true);
}

function deviceDetails(d) {
  const saved = state.devices.find((x) => x.id === d.id);
  const dialog = modal({
    title: d.name,
    iconName: 'monitor',
    body: props([
      [t('devices.id'), h('span', { class: 'mono' }, formatId(d.id))],
      [t('accountDevices.system'), platformName(d.platform)],
      [t('accountDevices.version'), d.appVersion],
      [t('accountDevices.status'), deviceStatus(d)],
      [t('accountDevices.access'), d.signedIn ? t('accountDevices.signedIn') : t('accountDevices.signedOut')],
      d.linkedAt && [t('accountDevices.linked'), longDate(d.linkedAt)],
      d.lastUsedAt && [t('accountDevices.lastUsed'), formatDate(d.lastUsedAt)],
      d.lastSeenAt && [t('accountDevices.lastSeen'), formatDate(d.lastSeenAt)],
      saved?.trusted && [t('trust.title'), badge(t('trust.badge'), 'success')],
    ]),
    actions: [button(t('common.close'), { onClick: () => dialog.close() })],
  });
}

async function revokeDevice(d) {
  if (await attempt(() => api.account.revokeDevice(d.id))) {
    const saved = state.devices.find((x) => x.id === d.id && x.authorized);
    if (saved) await attempt(() => api.devices.authorize({ id: d.id, authorized: false }));
    toast(t('accountDevices.revoked'), 'success');
    loadAccountDevices();
  }
}

function deviceRow(d) {
  const self = d.id === state.identity.id;
  const saved = state.devices.find((x) => x.id === d.id);
  return h('div', { class: 'mini-row' },
    h('div', { class: `avatar small${self || saved?.authorized ? ' trusted' : ''}` }, icon('monitor', 16)),
    h('div', { class: 'grow' },
      h('div', { class: 'row-title' },
        h('strong', { class: 'truncate' }, d.name),
        self && badge(t('accountDevices.current'), 'primary'),
        saved?.trusted ? badge(t('trust.badge'), 'success') : saved?.authorized && badge(t('devices.authorized'), 'primary'),
        deviceStatus(d)),
      h('div', { class: 'row-sub' }, h('span', { class: 'mono' }, formatId(d.id)), h('span', {}, platformName(d.platform)),
        !d.online && d.lastSeenAt && h('span', {}, t('accountDevices.seen', { date: formatDate(d.lastSeenAt) })))),
    h('div', { class: 'row-actions' },
      iconButton('info', t('accountDevices.details'), () => deviceDetails(d)),
      !self && iconButton('shield-off', t('accountDevices.revoke'), () => revokeDevice(d), { variant: 'danger' })));
}

function devicesTab(s) {
  const name = input({ value: s.deviceName, maxlength: 48, dataset: { focusKey: 'device-name' } });
  const data = state.accountDevices;
  if (!data && !loadingSoon) {
    loadingSoon = true;
    setTimeout(() => { loadingSoon = false; if (!state.accountDevices) loadAccountDevices(); });
  }
  const list = data?.list || [];
  const linked = new Set(list.map((d) => d.id));
  const others = state.devices.filter((d) => d.authorized && !linked.has(d.id));
  return [
    section('monitor', t('accountDevices.thisDevice'),
      h('div', { class: 'setting-line' },
        h('div', { class: 'grow' }, h('small', { class: 'muted' }, t('devices.id')), h('strong', { class: 'mono' }, formatId(state.identity.id))),
        copyIdButton(state.identity.id)),
      h('form', { class: 'stack', onSubmit: (e) => { e.preventDefault(); save({ deviceName: name.value.trim() }, t('common.saved')); } },
        field(t('settings.deviceName'), name, t('settings.deviceNameHint')),
        h('div', { class: 'actions-row end' }, button(t('common.save'), { type: 'submit', variant: 'primary' })))),
    section('monitor-smartphone', null,
      h('div', { class: 'section-top' },
        h('h3', { class: 'panel-title' }, icon('monitor-smartphone', 16), t('accountDevices.title')),
        button(t('common.refresh'), { size: 'sm', iconName: 'refresh-cw', disabled: !data || data.loading, onClick: loadAccountDevices })),
      h('p', { class: 'muted small' }, t('accountDevices.hint')),
      !data || (data.loading && !list.length)
        ? h('p', { class: 'muted loading-line' }, icon('loader-circle', 16, 'spin'), t('common.processing'))
        : data.error
          ? notice('circle-alert', data.error, 'error')
          : list.length
            ? h('div', { class: 'mini-list' }, list.map(deviceRow))
            : h('p', { class: 'muted' }, t('accountDevices.empty'))),
    others.length > 0 && section('shield-check', t('security.authorizedDevices'),
      h('div', { class: 'mini-list' }, others.map((d) => h('div', { class: 'mini-row' },
        h('div', { class: 'avatar small trusted' }, icon('shield-check', 16)),
        h('div', { class: 'grow' },
          h('div', { class: 'row-title' }, h('strong', { class: 'truncate' }, deviceName(state, d.id)), badge(t('devices.authorized'), 'primary'),
            state.server.state === 'online' && typeof d.online === 'boolean' && badge(t(d.online ? 'server.state.online' : 'server.state.offline'), d.online ? 'success' : 'neutral', true)),
          h('div', { class: 'row-sub' }, h('span', { class: 'mono' }, formatId(d.id)), d.platform && h('span', {}, platformName(d.platform)))),
        button(t('devices.unauthorize'), { size: 'sm', onClick: () => toggleAuthorization(d) }))))),
  ];
}

/* Trusted access */

let knownLoading = false;
let knownSource = null;
const currentSource = () => [state.devices, state.history, state.session.sessionId || null];
const knownStale = () => !state.knownDevices || !knownSource || currentSource().some((value, i) => value !== knownSource[i]);

async function loadKnown() {
  if (knownLoading || !knownStale()) return;
  knownLoading = true;
  knownSource = currentSource();
  try {
    set({ knownDevices: await api.devices.known() });
  } catch {
    set({ knownDevices: state.knownDevices || [] });
  } finally {
    knownLoading = false;
    if (knownStale()) setTimeout(loadKnown);
  }
}

function trustCandidates() {
  const account = (state.accountDevices?.list || []).filter((d) => d.id !== state.identity.id && !d.revoked);
  const byId = new Map(account.map((d) => [d.id, d]));
  const fill = (d) => {
    const linked = byId.get(d.id);
    if (!linked) return d;
    return { ...d, name: d.name || linked.name, platform: d.platform || linked.platform, online: d.online ?? linked.online };
  };
  const saved = new Set(state.devices.map((d) => d.id));
  const known = (state.knownDevices || []).filter((d) => !saved.has(d.id)).map((d) => ({ ...d, recent: true }));
  const listed = new Set([...saved, ...known.map((d) => d.id)]);
  const pending = state.knownDevices ? account.filter((d) => !listed.has(d.id)) : [];
  return [...state.devices.map(fill), ...known.map(fill), ...pending.map(({ id, name, platform, online }) => ({ id, name, platform, online }))];
}

function trustRow(d) {
  const linked = Boolean(d.publicKey || d.recent);
  const name = deviceName(state, d.id, d.name);
  const box = h('input', {
    type: 'checkbox', class: 'switch', checked: Boolean(d.trusted), disabled: !linked, 'aria-label': `${t('trust.title')}: ${name}`,
    onChange: (e) => setTrust(d, e.target.checked),
  });
  return h('div', { class: `mini-row trust-row${d.trusted ? ' on' : ''}` },
    h('div', { class: `avatar small${d.trusted ? ' trusted' : ''}` }, icon(d.trusted ? 'shield-check' : 'monitor', 16)),
    h('div', { class: 'grow' },
      h('div', { class: 'row-title' }, h('strong', { class: 'truncate' }, name), d.trusted && badge(t('trust.badge'), 'success'),
        d.online === true && badge(t('server.state.online'), 'success', true)),
      h('div', { class: 'row-sub' }, h('span', { class: 'mono' }, formatId(d.id)), d.platform && h('span', {}, platformName(d.platform)),
        !linked && h('span', {}, t('devices.firstConnect')))),
    box);
}

function trustTab(s) {
  if (knownStale()) setTimeout(loadKnown);
  const accounts = state.accountDevices;
  if (!loadingSoon && (!accounts || (!accounts.loading && Date.now() - accounts.at > 60000))) {
    loadingSoon = true;
    setTimeout(() => { loadingSoon = false; if (!state.accountDevices?.loading) loadAccountDevices(); });
  }
  const list = trustCandidates();
  return [
    section('shield-check', t('trust.title'),
      h('p', { class: 'muted small' }, t('trust.intro')),
      trustPerks(),
      s.accessPolicy === 'deny' && notice('ban', t('trust.denied'), 'warning'),
      !state.info.capabilities.unattended && notice('info', t('trust.portal'), 'warning'),
      !s.allowControl && notice('info', t('trust.noControl'), 'warning'),
      !s.allowFiles && notice('info', t('trust.noFiles'), 'warning')),
    section('laptop', t('trust.devices'),
      list.length
        ? h('div', { class: 'mini-list' }, list.map(trustRow))
        : h('p', { class: 'muted' }, t('trust.empty')),
      h('p', { class: 'muted small' }, t('trust.footer'))),
  ];
}

/* Notifications */

function notificationsTab(s) {
  const sound = toggle(t('notify.sound'), t('notify.soundHint'), s.notificationSound, (v) => {
    save({ notificationSound: v });
    if (v) chime('chat');
  });
  sound.querySelector('input').disabled = !s.notifications;
  return section('bell', t('notify.title'),
    toggle(t('notify.enable'), t('notify.enableHint'), s.notifications, (v) => save({ notifications: v })),
    sound,
    s.notifications && s.notificationSound && h('div', { class: 'actions-row' }, button(t('notify.test'), { size: 'sm', iconName: 'volume-2', onClick: () => chime('chat') })));
}

/* File transfer */

function filesTab(s) {
  const receive = select(['ask', 'trusted'].map((v) => [v, t(`files.receive.${v}`)]), s.fileReceive, (v) => save({ fileReceive: v }, t('common.saved')));
  const limit = select([100, 500, 1024, 4096].map((mb) => [String(mb), formatBytes(mb * 1024 ** 2)]), String(s.fileLimitMb),
    (v) => save({ fileLimitMb: Number(v) }, t('common.saved')));
  receive.disabled = !s.allowFiles;
  limit.disabled = !s.allowFiles;
  return [
    section('download', t('settings.folder'),
      h('div', { class: 'folder-box' }, icon('folder-open', 18), h('span', { class: 'grow selectable' }, s.downloadsDir)),
      h('div', { class: 'actions-row' },
        button(t('files.changeFolder'), { iconName: 'pencil', onClick: () => attempt(() => api.settings.pickFolder()) }),
        button(t('files.openFolder'), { iconName: 'folder-open', variant: 'ghost', onClick: () => attempt(() => api.files.openFolder()) }))),
    section('folder-sync', t('files.reception'),
      toggle(t('settings.allowFiles'), t('files.allowHint'), s.allowFiles, (v) => save({ allowFiles: v })),
      h('div', { class: 'two-col' },
        field(t('files.receive'), receive, t(`files.receive.${s.fileReceive}Hint`)),
        field(t('files.limit'), limit, t('files.limitHint')))),
  ];
}

/* Connection */

function statusRow(name, label, detail, value) {
  return h('div', { class: 'status-row' },
    h('span', { class: 'choice-icon' }, icon(name, 16)),
    h('div', { class: 'grow' }, h('strong', {}, label), detail && h('small', { class: 'muted' }, detail)),
    value);
}

function check(ok, label, detail) {
  const tone = ok === true ? 'ok' : ok === false ? 'fail' : 'skip';
  return h('li', { class: `check-row ${tone}` },
    icon(ok === true ? 'circle-check' : ok === false ? 'circle-x' : 'circle-minus', 16),
    h('div', { class: 'grow' }, h('strong', {}, label), detail && h('small', { class: 'muted' }, detail)));
}

function diagnosticsBody(d) {
  if (!d) return h('p', { class: 'muted small' }, t('diag.idle'));
  if (d.running) return h('p', { class: 'muted loading-line', role: 'status' }, icon('loader-circle', 16, 'spin'), t('diag.running'));
  if (d.failure) return notice('circle-alert', msg(d.failure), 'error');
  const latency = (r) => (r.ok ? t('diag.latency', { ms: r.ms }) : msg(r.error));
  const r = d.iceResult;
  const skipped = msg(d.iceError) || t('diag.skipped');
  const rows = [
    check(d.network, t('diag.network'), t(d.network ? 'diag.networkOk' : 'diag.networkFail')),
    check(d.account.ok, t('connection.account'), latency(d.account)),
    check(d.service.ok, t('connection.signaling'), latency(d.service)),
  ];
  if (!r) {
    rows.push(check(null, t('diag.direct'), skipped), check(null, t('diag.relay'), skipped));
  } else {
    rows.push(check(r.local, t('diag.local'), t(r.local ? 'diag.localOk' : 'diag.localFail')));
    rows.push(check(r.direct, t('diag.direct'), t(r.direct === null ? 'diag.unconfigured' : r.direct ? 'diag.directOk' : 'diag.directFail')));
    rows.push(check(r.relay === null ? false : r.relay, t('diag.relay'), t(r.relay === null ? 'diag.relayMissing' : r.relay ? 'diag.relayOk' : 'diag.relayFail')));
  }
  return h('div', { class: 'stack-sm', role: 'status' },
    h('ul', { class: 'checks' }, rows),
    h('small', { class: 'muted' }, t('diag.checkedAt', { date: formatDate(d.checkedAt) })));
}

function connectivity(d) {
  if (state.session.state === 'connected' && state.link) return badge(t('connection.ready'), 'success', true);
  const r = d?.iceResult;
  if (!r || d.running) return badge(t('connection.unchecked'), 'neutral', true);
  if (r.relay && r.direct !== false) return badge(t('connection.ready'), 'success', true);
  if (r.relay || r.direct) return badge(t('connection.partial'), 'warning', true);
  return badge(t('connection.limited'), 'danger', true);
}

function connectionTab(s) {
  const server = state.server;
  const [label, tone] = serverLabel();
  const d = state.diagnostics;
  const sess = state.session;
  const accountState = d && !d.running && d.account
    ? badge(t(d.account.ok ? 'connection.ok' : 'server.state.error'), d.account.ok ? 'success' : 'danger', true)
    : badge(t('connection.signedIn'), 'neutral', true);
  let sessionType = badge(t('connection.noSession'), 'neutral');
  if (sess.state !== 'idle') {
    sessionType = sess.state === 'connected' && state.link
      ? badge(t(state.link.relay ? 'connection.relayLink' : 'connection.directLink'), 'primary', true)
      : badge(sessionLabel(sess), 'warning', true);
  }
  const errors = [server.detail, d?.account?.ok === false ? d.account.error : null].filter((e, i, all) => e && all.indexOf(e) === i);
  return [
    state.info.development && notice('info', t('connection.development'), 'warning'),
    section('network', t('connection.status'),
      h('div', { class: 'status-list' },
        statusRow('circle-user-round', t('connection.account'), t('connection.accountHint'), accountState),
        statusRow('wifi', t('connection.signaling'), server.since ? t('connection.since', { date: formatTime(server.since) })
          : server.retryIn ? t('connection.retrying') : t('connection.signalingHint'), badge(label, tone, true)),
        statusRow('globe', t('connection.reach'), t('connection.reachHint'), connectivity(d)),
        statusRow('monitor-play', t('connection.type'), t('connection.typeHint'), sessionType)),
      errors.map((e) => notice('circle-alert', msg(e), 'error')),
      (server.state === 'error' || server.state === 'offline') && sess.state === 'idle'
        && h('div', { class: 'actions-row' }, button(t('common.retry'), { iconName: 'refresh-cw', onClick: () => attempt(() => api.server.connect(true)) }))),
    section('activity', null,
      h('div', { class: 'section-top' },
        h('h3', { class: 'panel-title' }, icon('activity', 16), t('diag.title')),
        button(t('diag.run'), { size: 'sm', variant: 'primary', iconName: 'activity', disabled: Boolean(d?.running), onClick: runDiagnostics })),
      diagnosticsBody(d)),
    section('monitor-up', t('settings.streaming'),
      field(t('settings.quality'), select(['low', 'balanced', 'high'].map((q) => [q, t(`quality.${q}`)]), s.quality, (v) => save({ quality: v })), t('settings.qualityHint'))),
  ];
}

/* Layout */

const TABS = [
  ['account', 'circle-user-round', accountTab, []],
  ['appearance', 'palette', appearanceTab, []],
  ['language', 'languages', languageTab, []],
  ['security', 'lock', securityTab, ['devices']],
  ['trust', 'shield-check', trustTab, ['devices', 'knownDevices', 'accountDevices', 'history', 'session']],
  ['notifications', 'bell', notificationsTab, []],
  ['devices', 'monitor-smartphone', devicesTab, ['devices', 'accountDevices', 'server']],
  ['files', 'folder-sync', filesTab, []],
  ['connection', 'network', connectionTab, ['server', 'session', 'link', 'diagnostics']],
  ['about', 'info', renderAbout, ['update']],
];

const current = () => TABS.find(([id]) => id === state.settingsTab) || TABS[0];

export function settingsNeeds(keys) {
  const [, , , deps] = current();
  return keys.some((k) => k === 'settings' || k === 'settingsTab' || deps.includes(k));
}

function open(id) {
  if (id === state.settingsTab) return;
  if (id === 'trust') knownSource = null;
  if (id === 'devices' && state.accountDevices && !state.accountDevices.loading && Date.now() - state.accountDevices.at > 15000) state.accountDevices = null;
  set({ settingsTab: id });
  const content = document.getElementById('content');
  content.scrollTop = 0;
  content.querySelector(`#tab-${id}`)?.focus({ preventScroll: true });
}

export function renderSettings() {
  const s = state.settings;
  const [id, , render] = current();
  const list = h('div', {
    class: 'settings-nav', role: 'tablist', 'aria-label': t('nav.settings'), 'aria-orientation': 'vertical',
    onKeydown: (e) => {
      const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      const i = TABS.findIndex(([x]) => x === state.settingsTab);
      open(TABS[(i + step + TABS.length) % TABS.length][0]);
    },
  }, TABS.map(([key, name]) => h('button', {
    type: 'button', role: 'tab', id: `tab-${key}`, class: `settings-tab${key === id ? ' active' : ''}`,
    'aria-selected': String(key === id), 'aria-controls': 'settings-panel', tabindex: key === id ? 0 : -1, dataset: { focusKey: `tab-${key}` },
    onClick: () => open(key),
  }, icon(name, 16), h('span', {}, t(`settings.tab.${key}`)))));

  const panel = mount(h('div', { class: 'settings-panel', id: 'settings-panel', role: 'tabpanel', 'aria-labelledby': `tab-${id}` }),
    h('header', { class: 'settings-head' }, h('h2', {}, t(`settings.tab.${id}`)), h('p', { class: 'muted' }, t(`settings.desc.${id}`))),
    render(s));
  return h('div', { class: 'view settings-view' },
    pageHeader(t('nav.settings'), t('settings.subtitle')),
    h('div', { class: 'settings-layout' }, list, panel));
}

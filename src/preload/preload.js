'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const invoke = (channel) => async (payload) => {
  const result = await ipcRenderer.invoke(channel, payload);
  if (!result.ok) throw new Error(result.error);
  return result.data;
};

contextBridge.exposeInMainWorld('matuview', {
  init: invoke('app:init'),
  onEvent: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('event', listener);
    return () => ipcRenderer.removeListener('event', listener);
  },
  auth: {
    state: invoke('auth:state'), login: invoke('auth:login'),
    register: invoke('auth:register'), resetPassword: invoke('auth:reset'), logout: invoke('auth:logout'),
    revokeAll: invoke('auth:revokeAll'), changePassword: invoke('auth:password'),
  },
  account: { devices: invoke('account:devices'), revokeDevice: invoke('account:revokeDevice') },
  openWebsite: invoke('app:website'),
  update: { check: invoke('update:check'), install: invoke('update:install') },
  chat: { received: invoke('chat:received') },
  setup: { begin: invoke('setup:begin'), update: invoke('setup:update'), complete: invoke('setup:complete') },
  security: {
    update: invoke('security:update'), setPin: invoke('pin:set'), changePin: invoke('pin:change'), removePin: invoke('pin:remove'),
    lock: invoke('lock:now'), unlock: invoke('lock:unlock'), resetPin: invoke('lock:reset'),
  },
  window: { action: invoke('window:action') },
  clipboard: { copy: invoke('clipboard:copy') },
  server: { connect: invoke('server:connect'), diagnose: invoke('connection:diagnose') },
  settings: { update: invoke('settings:update'), pickFolder: invoke('settings:pickFolder') },
  devices: {
    add: invoke('devices:add'), rename: invoke('devices:rename'), authorize: invoke('devices:authorize'), trust: invoke('devices:trust'), known: invoke('devices:known'),
    remove: invoke('devices:remove'), forgetKey: invoke('devices:forgetKey'), refresh: invoke('devices:refresh'), lookup: invoke('devices:lookup'), revokeAuthorized: invoke('devices:revokeAuthorized'),
  },
  history: { remove: invoke('history:remove'), clear: invoke('history:clear'), refresh: invoke('history:refresh') },
  session: {
    connect: invoke('session:connect'), accept: invoke('session:accept'), reject: invoke('session:reject'), end: invoke('session:end'),
    focusRemote: invoke('remote:focus'),
    chooseSource: invoke('session:source'), signal: invoke('session:rtc'), rtcState: invoke('session:rtcState'), refreshIce: invoke('session:ice'), link: invoke('session:link'),
  },
  control: {
    request: invoke('control:request'), stop: invoke('control:stop'), answer: invoke('control:answer'),
    input: (event) => ipcRenderer.send('input:event', event),
  },
  files: {
    remote: invoke('files:remote'), send: invoke('files:send'), incoming: invoke('files:incoming'), begin: invoke('files:begin'),
    read: invoke('files:read'), write: invoke('files:write'), complete: invoke('files:complete'),
    end: invoke('files:end'), reveal: invoke('files:reveal'), clear: invoke('files:clear'),
    openFolder: invoke('files:openFolder'), preview: invoke('files:preview'), open: invoke('files:open'),
  },
});

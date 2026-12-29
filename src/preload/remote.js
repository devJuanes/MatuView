'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// Only what a remote desktop window needs. The main process binds every call to this window's session.
const invoke = (channel) => async (payload) => {
  const result = await ipcRenderer.invoke(channel, payload);
  if (!result.ok) throw new Error(result.error);
  return result.data;
};

contextBridge.exposeInMainWorld('matuview', {
  init: invoke('remote:init'),
  ready: invoke('remote:ready'),
  showMain: invoke('remote:showMain'),
  onEvent: (callback) => {
    const listener = (_event, message) => callback(message);
    ipcRenderer.on('event', listener);
    return () => ipcRenderer.removeListener('event', listener);
  },
  window: { action: invoke('window:action') },
  chat: { received: invoke('chat:received') },
  devices: { add: invoke('devices:add') },
  session: {
    end: invoke('session:end'), signal: invoke('session:rtc'), rtcState: invoke('session:rtcState'),
    refreshIce: invoke('session:ice'), link: invoke('session:link'),
  },
  control: { request: invoke('control:request'), stop: invoke('control:stop') },
  files: {
    send: invoke('files:send'), incoming: invoke('files:incoming'), begin: invoke('files:begin'),
    read: invoke('files:read'), write: invoke('files:write'), complete: invoke('files:complete'),
    end: invoke('files:end'), openFolder: invoke('files:openFolder'), preview: invoke('files:preview'),
  },
});

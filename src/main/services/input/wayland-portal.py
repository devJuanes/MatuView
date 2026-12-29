#!/usr/bin/env python3
"""RemoteDesktop through the XDG desktop portal.

The compositor shows its own permission dialog. Nothing is persisted:
every control grant requires a fresh portal session.
"""
import json
import os
import sys
import uuid

import warnings
import gi
warnings.filterwarnings('ignore')
gi.require_version('Gio', '2.0')
from gi.repository import Gio, GLib

BUS = 'org.freedesktop.portal.Desktop'
PATH = '/org/freedesktop/portal/desktop'
RD = 'org.freedesktop.portal.RemoteDesktop'
SC = 'org.freedesktop.portal.ScreenCast'
BUTTONS = [0x110, 0x112, 0x111]


def emit(**msg):
    sys.stdout.write(json.dumps(msg) + '\n')
    sys.stdout.flush()


class Portal:
    def __init__(self):
        self.bus = Gio.bus_get_sync(Gio.BusType.SESSION, None)
        self.sender = self.bus.get_unique_name()[1:].replace('.', '_')
        self.session = None
        self.stream = None
        self.size = (0, 0)
        self.loop = GLib.MainLoop()
        self.buffer = b''

    def token(self):
        return 'matuview_' + uuid.uuid4().hex[:12]

    def request(self, iface, method, build):
        token = self.token()
        path = f'{PATH}/request/{self.sender}/{token}'
        result = {}
        wait = GLib.MainLoop()

        def on_response(_c, _s, _p, _i, _n, params):
            result['code'], result['data'] = params.unpack()
            wait.quit()

        sub = self.bus.signal_subscribe(BUS, 'org.freedesktop.portal.Request', 'Response', path, None, 0, on_response)
        try:
            self.bus.call_sync(BUS, PATH, iface, method, build(GLib.Variant('s', token)), None, 0, -1, None)
            wait.run()
        finally:
            self.bus.signal_unsubscribe(sub)
        if result['code'] != 0:
            raise RuntimeError('input.err.denied')
        return result['data']

    def start(self):
        session_token = self.token()
        data = self.request(RD, 'CreateSession', lambda t: GLib.Variant('(a{sv})', ({
            'handle_token': t, 'session_handle_token': GLib.Variant('s', session_token)},)))
        self.session = data['session_handle']
        self.request(RD, 'SelectDevices', lambda t: GLib.Variant('(oa{sv})', (self.session, {
            'handle_token': t, 'types': GLib.Variant('u', 3)})))
        self.request(SC, 'SelectSources', lambda t: GLib.Variant('(oa{sv})', (self.session, {
            'handle_token': t, 'types': GLib.Variant('u', 1), 'multiple': GLib.Variant('b', False)})))
        data = self.request(RD, 'Start', lambda t: GLib.Variant('(osa{sv})', (self.session, '', {'handle_token': t})))
        devices = data.get('devices', 0)
        if devices & 3 != 3:
            raise RuntimeError('input.err.devices')
        streams = data.get('streams') or []
        if not streams:
            raise RuntimeError('input.err.screen')
        self.stream, props = streams[0]
        self.size = props.get('size') or props.get('logical_size') or (0, 0)
        if not self.size[0]:
            raise RuntimeError('input.err.size')
        self.bus.signal_subscribe(BUS, 'org.freedesktop.portal.Session', 'Closed', self.session, None, 0,
                                  lambda *_: self.closed())

    def closed(self):
        self.session = None
        emit(type='closed')
        self.loop.quit()

    def notify(self, method, fmt, *args):
        if not self.session:
            return
        params = GLib.Variant(f'(oa{{sv}}{fmt})', (self.session, {}, *args))
        self.bus.call(BUS, PATH, RD, method, params, None, 0, -1, None, None, None)

    def handle(self, e):
        t = e['t']
        if t == 'move':
            w, h = self.size
            self.notify('NotifyPointerMotionAbsolute', 'udd', self.stream, min(w - 1, e['x'] * w), min(h - 1, e['y'] * h))
        elif t == 'button':
            self.notify('NotifyPointerButton', 'iu', BUTTONS[e['b']], int(e['down']))
        elif t == 'wheel':
            for axis, value in ((0, e['dy']), (1, e['dx'])):
                if value:
                    steps = max(1, round(abs(value))) * (1 if value > 0 else -1)
                    self.notify('NotifyPointerAxisDiscrete', 'ui', axis, steps)
        elif t == 'key':
            self.notify('NotifyKeyboardKeycode', 'iu', e['code'], int(e['down']))

    def on_stdin(self, fd, _cond):
        chunk = os.read(fd, 65536)
        if not chunk:
            self.loop.quit()
            return False
        self.buffer += chunk
        *lines, self.buffer = self.buffer.split(b'\n')
        for line in lines:
            if line.strip():
                try:
                    self.handle(json.loads(line))
                except Exception:
                    pass
        return True

    def close(self):
        if self.session:
            try:
                self.bus.flush_sync(None)
                self.bus.call_sync(BUS, self.session, 'org.freedesktop.portal.Session', 'Close', None, None, 0, 2000, None)
            except GLib.Error:
                pass
            self.session = None


def main():
    portal = Portal()
    try:
        portal.start()
    except Exception as exc:
        portal.close()
        emit(type='error', code=str(exc) if isinstance(exc, RuntimeError) else 'input.err.portal')
        return
    emit(type='ready')
    GLib.io_add_watch(sys.stdin.fileno(), GLib.PRIORITY_DEFAULT, GLib.IO_IN | GLib.IO_HUP, portal.on_stdin)
    try:
        portal.loop.run()
    finally:
        portal.close()


if __name__ == '__main__':
    main()

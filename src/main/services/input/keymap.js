'use strict';

// DOM KeyboardEvent.code -> [Windows VK, X11 keysym, macOS keycode, Linux evdev]
const KEYS = {};
const set = (code, win, x11, mac, evdev) => { KEYS[code] = { win, x11, mac, evdev }; };

const MAC_LETTERS = [0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7, 16, 6];
const EVDEV_LETTERS = [30, 48, 46, 32, 18, 33, 34, 35, 23, 36, 37, 38, 50, 49, 24, 25, 16, 19, 31, 20, 22, 47, 17, 45, 21, 44];
for (let i = 0; i < 26; i++) set(`Key${String.fromCharCode(65 + i)}`, 65 + i, 0x61 + i, MAC_LETTERS[i], EVDEV_LETTERS[i]);

const MAC_DIGITS = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25];
for (let i = 0; i < 10; i++) set(`Digit${i}`, 48 + i, 0x30 + i, MAC_DIGITS[i], i === 0 ? 11 : i + 1);

const MAC_F = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111];
for (let i = 1; i <= 12; i++) set(`F${i}`, 0x6f + i, 0xffbd + i, MAC_F[i - 1], i <= 10 ? 58 + i : 76 + i);

const MAC_PAD = [82, 83, 84, 85, 86, 87, 88, 89, 91, 92];
const EVDEV_PAD = [82, 79, 80, 81, 75, 76, 77, 71, 72, 73];
for (let i = 0; i < 10; i++) set(`Numpad${i}`, 0x60 + i, 0xffb0 + i, MAC_PAD[i], EVDEV_PAD[i]);

const REST = {
  Enter: [0x0d, 0xff0d, 36, 28], Escape: [0x1b, 0xff1b, 53, 1], Backspace: [0x08, 0xff08, 51, 14],
  Tab: [0x09, 0xff09, 48, 15], Space: [0x20, 0x20, 49, 57], Minus: [0xbd, 0x2d, 27, 12],
  Equal: [0xbb, 0x3d, 24, 13], BracketLeft: [0xdb, 0x5b, 33, 26], BracketRight: [0xdd, 0x5d, 30, 27],
  Backslash: [0xdc, 0x5c, 42, 43], Semicolon: [0xba, 0x3b, 41, 39], Quote: [0xde, 0x27, 39, 40],
  Backquote: [0xc0, 0x60, 50, 41], Comma: [0xbc, 0x2c, 43, 51], Period: [0xbe, 0x2e, 47, 52],
  Slash: [0xbf, 0x2f, 44, 53], CapsLock: [0x14, 0xffe5, 57, 58], Insert: [0x2d, 0xff63, 114, 110],
  Delete: [0x2e, 0xffff, 117, 111], Home: [0x24, 0xff50, 115, 102], End: [0x23, 0xff57, 119, 107],
  PageUp: [0x21, 0xff55, 116, 104], PageDown: [0x22, 0xff56, 121, 109], ArrowRight: [0x27, 0xff53, 124, 106],
  ArrowLeft: [0x25, 0xff51, 123, 105], ArrowDown: [0x28, 0xff54, 125, 108], ArrowUp: [0x26, 0xff52, 126, 103],
  ControlLeft: [0xa2, 0xffe3, 59, 29], ControlRight: [0xa3, 0xffe4, 62, 97], ShiftLeft: [0xa0, 0xffe1, 56, 42],
  ShiftRight: [0xa1, 0xffe2, 60, 54], AltLeft: [0xa4, 0xffe9, 58, 56], AltRight: [0xa5, 0xfe03, 61, 100],
  MetaLeft: [0x5b, 0xffeb, 55, 125], MetaRight: [0x5c, 0xffec, 54, 126], ContextMenu: [0x5d, 0xff67, 110, 127],
  PrintScreen: [0x2c, 0xff61, 105, 99], IntlBackslash: [0xe2, 0x3c, 10, 86],
  NumpadAdd: [0x6b, 0xffab, 69, 78], NumpadSubtract: [0x6d, 0xffad, 78, 74], NumpadMultiply: [0x6a, 0xffaa, 67, 55],
  NumpadDivide: [0x6f, 0xffaf, 75, 98], NumpadDecimal: [0x6e, 0xffae, 65, 83], NumpadEnter: [0x0d, 0xff8d, 76, 96],
  NumLock: [0x90, 0xff7f, 71, 69],
};
for (const [code, values] of Object.entries(REST)) set(code, ...values);

const WIN_EXTENDED = new Set([
  'Insert', 'Delete', 'Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown',
  'ControlRight', 'AltRight', 'MetaLeft', 'MetaRight', 'ContextMenu', 'NumpadDivide', 'NumpadEnter', 'PrintScreen',
]);

function lookup(code) {
  return Object.hasOwn(KEYS, code) ? KEYS[code] : null;
}

module.exports = { KEYS, WIN_EXTENDED, lookup };

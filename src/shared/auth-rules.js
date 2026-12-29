'use strict';

const v = require('./validation');

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MIN_PASSWORD = 8;

function email(value) {
  if (typeof value !== 'string' || !value.trim()) v.error('auth.valid.emailRequired');
  const out = value.trim().toLowerCase();
  if (out.length > 254 || !EMAIL.test(out)) v.error('auth.valid.emailInvalid');
  return out;
}

function password(value) {
  if (typeof value !== 'string' || !value) v.error('auth.valid.passwordRequired');
  if (value.length > 128) v.error('auth.valid.passwordLong');
  return value;
}

function newPassword(value) {
  const out = password(value);
  if (out.length < MIN_PASSWORD || !/[a-zA-Z]/.test(out) || !/\d/.test(out)) {
    v.error('auth.valid.passwordWeak');
  }
  return out;
}

function fullName(value) {
  if (typeof value !== 'string' || value.trim().length < 2) v.error('auth.valid.nameRequired');
  return v.text(value, 'name', { min: 2, max: 80 });
}

module.exports = { email, password, newPassword, fullName, MIN_PASSWORD };

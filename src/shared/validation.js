'use strict';

class ValidationError extends Error {
  constructor(message, key = null, params = {}) {
    super(message);
    this.name = 'ValidationError';
    this.key = key;
    this.params = params;
  }
}

function fail(message) {
  throw new ValidationError(message);
}

/** Throws a validation error whose user-facing text comes from the locale files. */
function error(key, params = {}) {
  throw new ValidationError(key, key, params);
}

function keyed(key, params = {}) {
  const err = new Error(key);
  err.key = key;
  err.params = params;
  return err;
}

function object(value, label = 'valor') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} no es un objeto`);
  return value;
}

function string(value, label, { min = 0, max = 256, pattern } = {}) {
  if (typeof value !== 'string') fail(`${label} debe ser texto`);
  if (value.length < min || value.length > max) fail(`${label} tiene una longitud inválida`);
  if (pattern && !pattern.test(value)) fail(`${label} tiene un formato inválido`);
  return value;
}

function number(value, label, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${label} debe ser numérico`);
  if (integer && !Number.isInteger(value)) fail(`${label} debe ser entero`);
  if (value < min || value > max) fail(`${label} está fuera de rango`);
  return value;
}

function boolean(value, label) {
  if (typeof value !== 'boolean') fail(`${label} debe ser booleano`);
  return value;
}

function oneOf(value, label, options) {
  if (!options.includes(value)) fail(`${label} no es válido`);
  return value;
}

function text(value, label, { min = 1, max = 64 } = {}) {
  const raw = string(value, label, { max: max * 2 });
  const clean = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return string(clean, label, { min, max });
}

function deviceId(value, label = 'ID') {
  return string(value, label, { min: 9, max: 9, pattern: /^[1-9]\d{8}$/ });
}

function token(value, label = 'token') {
  return string(value, label, { min: 16, max: 64, pattern: /^[A-Za-z0-9_-]+$/ });
}

function uuid(value, label = 'identificador') {
  return string(value, label, { pattern: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i });
}

module.exports = { ValidationError, fail, error, keyed, object, string, number, boolean, oneOf, text, deviceId, token, uuid };

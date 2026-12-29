'use strict';

const crypto = require('node:crypto');

const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

function encodePublicKey(keyObject) {
  const der = keyObject.export({ type: 'spki', format: 'der' });
  return der.subarray(SPKI_PREFIX.length).toString('base64');
}

function decodePublicKey(encoded) {
  if (typeof encoded !== 'string' || encoded.length !== 44) throw new Error('Clave pública inválida');
  const raw = Buffer.from(encoded, 'base64');
  if (raw.length !== 32 || raw.toString('base64') !== encoded) throw new Error('Clave pública inválida');
  return crypto.createPublicKey({ key: Buffer.concat([SPKI_PREFIX, raw]), format: 'der', type: 'spki' });
}

function deviceIdFromPublicKey(encoded) {
  const digest = crypto.createHash('sha256').update(Buffer.from(encoded, 'base64')).digest();
  const value = digest.readBigUInt64BE(0) % 900000000n;
  return String(100000000n + value);
}

function fingerprint(encoded) {
  const hex = crypto.createHash('sha256').update(Buffer.from(encoded, 'base64')).digest('hex').slice(0, 32).toUpperCase();
  return hex.match(/.{4}/g).join(' ');
}

function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: encodePublicKey(publicKey),
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function sign(privateKeyPem, message) {
  return crypto.sign(null, Buffer.from(message, 'utf8'), privateKeyPem).toString('base64');
}

function verify(publicKey, message, signature) {
  try {
    if (typeof signature !== 'string' || signature.length > 100) return false;
    return crypto.verify(null, Buffer.from(message, 'utf8'), decodePublicKey(publicKey), Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

function randomToken(bytes = 18) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

module.exports = { decodePublicKey, deviceIdFromPublicKey, fingerprint, generateKeyPair, sign, verify, randomToken, safeEqual };

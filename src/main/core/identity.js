'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { JsonStore } = require('./json-store');
const keys = require('../../shared/crypto');

// vault: { available: boolean, encrypt(string): Promise<string>, decrypt(string): Promise<string> }
async function loadIdentity(file, vault) {
  const existed = fs.existsSync(file);
  const store = new JsonStore(file, {});
  if (existed && !store.data.privateKey) {
    throw new Error('El archivo de identidad de MatuView está dañado.');
  }

  let privateKey;
  if (store.data.privateKey) {
    privateKey = store.data.protection === 'os'
      ? await vault.decrypt(store.data.privateKey)
      : store.data.privateKey;
    if (store.data.protection !== 'os' && vault.available) {
      store.write({ ...store.data, protection: 'os', privateKey: await vault.encrypt(privateKey) });
    }
  } else {
    const pair = keys.generateKeyPair();
    privateKey = pair.privateKey;
    store.write({
      id: keys.deviceIdFromPublicKey(pair.publicKey),
      publicKey: pair.publicKey,
      privateKey: vault.available ? await vault.encrypt(privateKey) : privateKey,
      protection: vault.available ? 'os' : 'file',
      createdAt: new Date().toISOString(),
    });
  }

  const keyObject = crypto.createPrivateKey(privateKey);
  const derived = crypto.createPublicKey(keyObject).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64');
  if (derived !== store.data.publicKey) throw new Error('La identidad de MatuView no coincide con su clave.');

  const { publicKey, createdAt, protection } = store.data;
  const id = keys.deviceIdFromPublicKey(publicKey);
  return {
    id,
    publicKey,
    fingerprint: keys.fingerprint(publicKey),
    createdAt,
    protection,
    sign: (message) => keys.sign(privateKey, message),
    toPublic: () => ({ id, publicKey, fingerprint: keys.fingerprint(publicKey), createdAt, protection }),
  };
}

module.exports = { loadIdentity };

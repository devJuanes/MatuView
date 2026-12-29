'use strict';

const { safeStorage } = require('electron');

async function createVault() {
  let available = await safeStorage.isAsyncEncryptionAvailable();
  if (available && process.platform === 'linux') {
    const backend = safeStorage.getSelectedStorageBackend();
    available = backend !== 'basic_text' && backend !== 'unknown';
  }
  return {
    available,
    encrypt: async (value) => (await safeStorage.encryptStringAsync(value)).toString('base64'),
    decrypt: async (value) => {
      if (!available) throw new Error('No se puede acceder al llavero del sistema para leer la identidad de MatuView.');
      return (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result;
    },
  };
}

module.exports = { createVault };

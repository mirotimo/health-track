(function () {
  const DB_NAME = 'HealthTrackerDB';
  const DB_VERSION = 1;
  const DATA_STORES = ['injections', 'weights', 'measurements', 'glucose'];
  const ALL_STORES = [...DATA_STORES, 'meta'];
  const SENTINEL = 'HEALTHTRACK_VERIFY_OK_V1';
  const PBKDF2_ITERATIONS = 210000;

  let dbPromise = null;
  let activeKey = null;
  let activePassphrase = null;

  function getSubtle() {
    if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
      return globalThis.crypto.subtle;
    }
    return null;
  }

  function isCryptoAvailable() {
    return Boolean(getSubtle() && typeof globalThis.crypto.getRandomValues === 'function');
  }

  function bytesToBase64(bytes) {
    let bin = '';
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    for (let i = 0; i < arr.length; i += 1) {
      bin += String.fromCharCode(arr[i]);
    }
    return btoa(bin);
  }

  function base64ToBytes(b64) {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  async function deriveKey(passphrase, saltBytes) {
    const subtle = getSubtle();
    if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
    const enc = new TextEncoder();
    const keyMaterial = await subtle.importKey(
      'raw',
      enc.encode(passphrase),
      { name: 'PBKDF2' },
      false,
      ['deriveKey']
    );
    return subtle.deriveKey(
      {
        name: 'PBKDF2',
        salt: saltBytes,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256'
      },
      keyMaterial,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptString(key, plaintext) {
    const subtle = getSubtle();
    if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
    const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
    const encoded = new TextEncoder().encode(plaintext);
    const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
    return {
      iv: bytesToBase64(iv),
      data: bytesToBase64(new Uint8Array(cipherBuf))
    };
  }

  async function decryptString(key, ivB64, dataB64) {
    const subtle = getSubtle();
    if (!subtle) throw new Error('CRYPTO_UNAVAILABLE');
    const iv = base64ToBytes(ivB64);
    const cipher = base64ToBytes(dataB64);
    const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, key, cipher);
    return new TextDecoder().decode(plainBuf);
  }

  function makeId() {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      return globalThis.crypto.randomUUID();
    }
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  }

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const storeName of DATA_STORES) {
          if (!db.objectStoreNames.contains(storeName)) {
            const store = db.createObjectStore(storeName, { keyPath: 'id' });
            store.createIndex('timestamp', 'timestamp', { unique: false });
          }
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function txPromise(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('TX_ABORTED'));
    });
  }

  function reqPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function getMeta(key) {
    const db = await openDB();
    const tx = db.transaction('meta', 'readonly');
    const res = await reqPromise(tx.objectStore('meta').get(key));
    return res ? res.value : null;
  }

  async function setMeta(key, value) {
    const db = await openDB();
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key, value });
    await txPromise(tx);
  }

  async function getRawAll(storeName) {
    const db = await openDB();
    const tx = db.transaction(storeName, 'readonly');
    return reqPromise(tx.objectStore(storeName).getAll());
  }

  async function serializeRecord(storeName, record, keyOverride) {
    const key = keyOverride !== undefined ? keyOverride : activeKey;
    const id = record.id || makeId();
    const timestamp = record.timestamp || new Date().toISOString();
    const payload = { ...record, id, timestamp };
    delete payload.encrypted;
    delete payload.iv;
    delete payload.data;

    if (key) {
      const enc = await encryptString(key, JSON.stringify(payload));
      return {
        id,
        timestamp,
        encrypted: true,
        iv: enc.iv,
        data: enc.data
      };
    }
    return {
      ...payload,
      encrypted: false
    };
  }

  async function deserializeRecord(raw, keyOverride) {
    if (!raw) return null;
    if (raw.encrypted) {
      const key = keyOverride !== undefined ? keyOverride : activeKey;
      if (!key) throw new Error('LOCKED');
      const json = await decryptString(key, raw.iv, raw.data);
      return JSON.parse(json);
    }
    const copy = { ...raw };
    delete copy.encrypted;
    delete copy.iv;
    delete copy.data;
    return copy;
  }

  async function getAll(storeName) {
    const raws = await getRawAll(storeName);
    const items = [];
    for (const raw of raws) {
      items.push(await deserializeRecord(raw));
    }
    items.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    return items;
  }

  async function saveRecord(storeName, record) {
    const prepared = await serializeRecord(storeName, record);
    const db = await openDB();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).put(prepared);
    await txPromise(tx);
    return deserializeRecord(prepared);
  }

  async function deleteRecord(storeName, id) {
    const db = await openDB();
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).delete(id);
    await txPromise(tx);
  }

  async function countAllEntries() {
    const db = await openDB();
    let total = 0;
    const tx = db.transaction(DATA_STORES, 'readonly');
    for (const s of DATA_STORES) {
      total += await reqPromise(tx.objectStore(s).count());
    }
    return total;
  }

  async function clearAllData() {
    const db = await openDB();
    const tx = db.transaction(DATA_STORES, 'readwrite');
    for (const s of DATA_STORES) {
      tx.objectStore(s).clear();
    }
    await txPromise(tx);
  }

  async function getEncryptionMeta() {
    const m = await getMeta('encryption');
    return m && m.enabled ? m : { enabled: false };
  }

  function isLocked() {
    return activeKey === null;
  }

  function lock() {
    activeKey = null;
    activePassphrase = null;
  }

  function getActivePassphrase() {
    return activePassphrase;
  }

  async function unlock(passphrase) {
    const meta = await getEncryptionMeta();
    if (!meta.enabled) return true;
    if (!isCryptoAvailable()) throw new Error('CRYPTO_UNAVAILABLE');
    try {
      const salt = base64ToBytes(meta.salt);
      const key = await deriveKey(passphrase, salt);
      const check = await decryptString(key, meta.verifyIv, meta.verifyCiphertext);
      if (check !== SENTINEL) return false;
      activeKey = key;
      activePassphrase = passphrase;
      return true;
    } catch (_) {
      return false;
    }
  }

  // All crypto work happens BEFORE opening the IDB readwrite transaction
  // so the transaction never auto-commits during await calls.
  async function reencryptStores(newKey, oldKey) {
    const preparedByStore = {};
    for (const storeName of DATA_STORES) {
      const raws = await getRawAll(storeName);
      const out = [];
      for (const raw of raws) {
        const plain = await deserializeRecord(raw, oldKey);
        out.push(await serializeRecord(storeName, plain, newKey));
      }
      preparedByStore[storeName] = out;
    }

    const db = await openDB();
    const tx = db.transaction(DATA_STORES, 'readwrite');
    for (const storeName of DATA_STORES) {
      const store = tx.objectStore(storeName);
      for (const item of preparedByStore[storeName]) {
        store.put(item);
      }
    }
    await txPromise(tx);
  }

  async function enableEncryption(passphrase) {
    if (!isCryptoAvailable()) throw new Error('CRYPTO_UNAVAILABLE');
    if (!passphrase || passphrase.length < 4) throw new Error('PASSPHRASE_TOO_SHORT');
    const currentMeta = await getEncryptionMeta();
    if (currentMeta.enabled) throw new Error('ALREADY_ENABLED');

    const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const newKey = await deriveKey(passphrase, salt);
    const verify = await encryptString(newKey, SENTINEL);

    await reencryptStores(newKey, null);
    await setMeta('encryption', {
      enabled: true,
      salt: bytesToBase64(salt),
      verifyIv: verify.iv,
      verifyCiphertext: verify.data
    });
    activeKey = newKey;
    activePassphrase = passphrase;
  }

  async function changePassphrase(currentPass, newPass) {
    if (!isCryptoAvailable()) throw new Error('CRYPTO_UNAVAILABLE');
    if (!newPass || newPass.length < 4) throw new Error('PASSPHRASE_TOO_SHORT');
    const meta = await getEncryptionMeta();
    if (!meta.enabled) throw new Error('NOT_ENABLED');

    const oldSalt = base64ToBytes(meta.salt);
    const oldKey = await deriveKey(currentPass, oldSalt);
    try {
      const check = await decryptString(oldKey, meta.verifyIv, meta.verifyCiphertext);
      if (check !== SENTINEL) throw new Error('WRONG_PASSPHRASE');
    } catch (_) {
      throw new Error('WRONG_PASSPHRASE');
    }

    const newSalt = globalThis.crypto.getRandomValues(new Uint8Array(16));
    const newKey = await deriveKey(newPass, newSalt);
    const verify = await encryptString(newKey, SENTINEL);

    await reencryptStores(newKey, oldKey);
    await setMeta('encryption', {
      enabled: true,
      salt: bytesToBase64(newSalt),
      verifyIv: verify.iv,
      verifyCiphertext: verify.data
    });
    activeKey = newKey;
    activePassphrase = newPass;
  }

  async function disableEncryption(currentPass) {
    const meta = await getEncryptionMeta();
    if (!meta.enabled) return;
    if (!isCryptoAvailable()) throw new Error('CRYPTO_UNAVAILABLE');

    const oldSalt = base64ToBytes(meta.salt);
    const oldKey = await deriveKey(currentPass, oldSalt);
    try {
      const check = await decryptString(oldKey, meta.verifyIv, meta.verifyCiphertext);
      if (check !== SENTINEL) throw new Error('WRONG_PASSPHRASE');
    } catch (_) {
      throw new Error('WRONG_PASSPHRASE');
    }

    await reencryptStores(null, oldKey);
    await setMeta('encryption', { enabled: false });
    activeKey = null;
    activePassphrase = null;
  }

  async function requestPersistentStorage() {
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.persist) {
      return { supported: false, persisted: false };
    }
    const persisted = await navigator.storage.persist();
    return { supported: true, persisted };
  }

  async function checkPersistentStorage() {
    if (typeof navigator === 'undefined' || !navigator.storage || !navigator.storage.persisted) {
      return { supported: false, persisted: false };
    }
    const persisted = await navigator.storage.persisted();
    return { supported: true, persisted };
  }

  async function getPreferences() {
    const saved = await getMeta('preferences');
    return {
      reminderDay: 1, // Monday
      reminderTime: '17:00',
      glucoseMin: 700,
      glucoseMax: 1000,
      heightCm: 175,
      browserNotifEnabled: false,
      lastNotifiedKey: '',
      ...(saved || {})
    };
  }

  async function savePreferences(prefs) {
    const merged = { ...(await getPreferences()), ...prefs };
    await setMeta('preferences', merged);
    return merged;
  }

  async function exportAllPlain() {
    const data = {};
    for (const storeName of DATA_STORES) {
      data[storeName] = await getAll(storeName);
    }
    data.preferences = await getPreferences();
    return data;
  }

  async function exportBackup(options) {
    const opts = options || {};
    const plainData = await exportAllPlain();
    const exportedAt = new Date().toISOString();

    let payload;
    if (opts.encryptWithPassphrase) {
      if (!isCryptoAvailable()) throw new Error('CRYPTO_UNAVAILABLE');
      const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveKey(opts.encryptWithPassphrase, salt);
      const enc = await encryptString(key, JSON.stringify(plainData));
      payload = {
        app: 'HealthTrack',
        version: 1,
        exportedAt,
        encrypted: true,
        salt: bytesToBase64(salt),
        iv: enc.iv,
        ciphertext: enc.data
      };
    } else {
      payload = {
        app: 'HealthTrack',
        version: 1,
        exportedAt,
        encrypted: false,
        data: plainData
      };
    }

    await setMeta('lastBackupAt', exportedAt);
    return JSON.stringify(payload, null, 2);
  }

  async function parseBackup(jsonString, passphrase) {
    let parsed;
    try {
      parsed = JSON.parse(jsonString);
    } catch (_) {
      throw new Error('INVALID_BACKUP');
    }
    if (!parsed || parsed.app !== 'HealthTrack' || typeof parsed.encrypted !== 'boolean') {
      throw new Error('INVALID_BACKUP');
    }
    if (parsed.encrypted) {
      if (!passphrase) throw new Error('NEEDS_PASSPHRASE');
      if (!isCryptoAvailable()) throw new Error('CRYPTO_UNAVAILABLE');
      try {
        const salt = base64ToBytes(parsed.salt);
        const key = await deriveKey(passphrase, salt);
        const json = await decryptString(key, parsed.iv, parsed.ciphertext);
        return JSON.parse(json);
      } catch (_) {
        throw new Error('WRONG_PASSPHRASE');
      }
    }
    if (!parsed.data || typeof parsed.data !== 'object') {
      throw new Error('INVALID_BACKUP');
    }
    return parsed.data;
  }

  async function importBackupData(data) {
    let importedCount = 0;
    const preparedByStore = {};

    for (const storeName of DATA_STORES) {
      const list = Array.isArray(data[storeName]) ? data[storeName] : [];
      const prepared = [];
      for (const item of list) {
        if (item && typeof item === 'object') {
          prepared.push(await serializeRecord(storeName, item));
          importedCount += 1;
        }
      }
      preparedByStore[storeName] = prepared;
    }

    const db = await openDB();
    const tx = db.transaction(DATA_STORES, 'readwrite');
    for (const storeName of DATA_STORES) {
      const store = tx.objectStore(storeName);
      for (const rec of preparedByStore[storeName]) {
        store.put(rec);
      }
    }
    await txPromise(tx);

    if (data.preferences && typeof data.preferences === 'object') {
      await savePreferences(data.preferences);
    }
    return importedCount;
  }

  function csvCell(val) {
    const s = val === null || val === undefined ? '' : String(val);
    if (/[",\n\r]/.test(s)) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  }

  async function exportCSV(lang) {
    const all = await exportAllPlain();
    const rows = [
      ['type', 'timestamp', 'site_or_context', 'value', 'unit', 'notes']
    ];

    for (const rec of all.injections) {
      rows.push([
        'injection',
        rec.timestamp,
        rec.site || '',
        rec.dose || '',
        '',
        rec.notes || ''
      ]);
    }
    for (const rec of all.weights) {
      rows.push([
        'weight',
        rec.timestamp,
        '',
        rec.value,
        'kg',
        rec.notes || ''
      ]);
    }
    for (const rec of all.measurements) {
      const values = rec.values || {};
      for (const [zone, val] of Object.entries(values)) {
        if (val !== null && val !== undefined && val !== '') {
          rows.push([
            'measurement',
            rec.timestamp,
            zone,
            val,
            'cm',
            rec.notes || ''
          ]);
        }
      }
    }
    for (const rec of all.glucose) {
      rows.push([
        'glucose',
        rec.timestamp,
        rec.context || 'fasting',
        rec.value,
        'mg/L',
        rec.notes || ''
      ]);
    }

    // UTF-8 BOM for proper Excel / LibreOffice accented character display in French
    return '\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n');
  }

  const api = {
    DATA_STORES,
    ALL_STORES,
    isCryptoAvailable,
    deriveKey,
    encryptString,
    decryptString,
    bytesToBase64,
    base64ToBytes,
    openDB,
    getMeta,
    setMeta,
    getAll,
    saveRecord,
    deleteRecord,
    countAllEntries,
    clearAllData,
    getEncryptionMeta,
    isLocked,
    lock,
    unlock,
    getActivePassphrase,
    enableEncryption,
    changePassphrase,
    disableEncryption,
    requestPersistentStorage,
    checkPersistentStorage,
    getPreferences,
    savePreferences,
    exportBackup,
    parseBackup,
    importBackupData,
    exportCSV
  };

  if (typeof window !== 'undefined') {
    window.StorageAPI = api;
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
})();

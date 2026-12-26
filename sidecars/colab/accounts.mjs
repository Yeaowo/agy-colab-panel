import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

let tmpFileSeq = 0;

export function readJsonSafe(filePath, fallback = null) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function sleepSyncMs(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
}

function resolveWriteTarget(filePath) {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      return fs.realpathSync(filePath);
    }
  } catch {}
  return filePath;
}

export function writeJsonSafe(filePath, obj) {
  const targetPath = resolveWriteTarget(filePath);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const payload = JSON.stringify(obj, null, 2);
  const nonce = `${process.pid}.${Date.now()}.${++tmpFileSeq}.${crypto.randomBytes(4).toString('hex')}`;
  const tmpPath = `${targetPath}.${nonce}.tmp`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    let lastRenameErr = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fs.renameSync(tmpPath, targetPath);
        lastRenameErr = null;
        break;
      } catch (renameErr) {
        lastRenameErr = renameErr;
        if (renameErr && ['EPERM', 'EBUSY', 'EACCES'].includes(renameErr.code)) {
          if (attempt < 2) {
            sleepSyncMs(50);
            continue;
          }
          // Windows/9P 下文件被短暂占用时降级直接覆盖写
          fs.writeFileSync(targetPath, payload, 'utf8');
          lastRenameErr = null;
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {}
          break;
        }
        throw renameErr;
      }
    }
    if (lastRenameErr) throw lastRenameErr;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {}
    throw err;
  }
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function deriveAccountLabel(email = '') {
  const lower = String(email || '').trim().toLowerCase();
  if (!lower) return 'Colab 账号';
  const at = lower.indexOf('@');
  return at > 0 ? lower.slice(0, at) : lower;
}

export function decodeJwtEmail(idToken) {
  try {
    const parts = String(idToken || '').split('.');
    if (parts.length < 2) return '';
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 2 ? '==' : b64.length % 4 === 3 ? '=' : '';
    const payload = JSON.parse(Buffer.from(b64 + pad, 'base64').toString('utf8'));
    return typeof payload?.email === 'string' ? payload.email.trim().toLowerCase() : '';
  } catch {
    return '';
  }
}

export function normalizeAccountEntry(raw = {}) {
  const email = String(raw.email || '').trim().toLowerCase();
  const id = String(raw.id || email || 'default').trim().toLowerCase();
  const label = String(raw.label || '').trim() || deriveAccountLabel(email || id);
  const aliases = Array.isArray(raw.aliases)
    ? [...new Set(raw.aliases.map((s) => String(s || '').trim().toLowerCase()).filter(Boolean))]
    : [];
  return {
    id,
    email,
    label,
    aliases,
    access_token: String(raw.access_token || ''),
    refresh_token: String(raw.refresh_token || ''),
    token_type: String(raw.token_type || 'Bearer'),
    scope: String(raw.scope || ''),
    expiry_date: Number(raw.expiry_date || 0),
    client_id: String(raw.client_id || '').trim(),
    client_secret: String(raw.client_secret || '').trim(),
    quota_project_id: String(raw.quota_project_id || '').trim(),
    added_at: String(raw.added_at || new Date().toISOString()),
  };
}

export function hasUsableAccountToken(acc, now = Date.now()) {
  return Boolean(acc?.access_token && (acc.refresh_token || (acc.expiry_date && now < acc.expiry_date)));
}

export function resolveAccountFromStore(store, accountHint = null) {
  if (!store || !Array.isArray(store.accounts) || !store.accounts.length) return null;
  const rawHint = String(accountHint || '').trim().toLowerCase();
  if (!rawHint) {
    return store.accounts.find((a) => a.id === store.active_account_id) || store.accounts[0];
  }
  const cleanHint = rawHint.replace(/[.。]+$/, '');
  const matchesHint = (val) => {
    const lower = String(val || '').trim().toLowerCase();
    return Boolean(lower) && (lower === rawHint || (cleanHint && lower === cleanHint));
  };

  const exact = store.accounts.find(
    (a) =>
      matchesHint(a.id) ||
      matchesHint(a.email) ||
      matchesHint(a.label) ||
      (Array.isArray(a.aliases) && a.aliases.some(matchesHint))
  );
  if (exact) return exact;

  const localMatches = store.accounts.filter((a) => {
    const email = String(a.email || '').trim().toLowerCase();
    const at = email.indexOf('@');
    if (at <= 0) return false;
    return matchesHint(email.slice(0, at));
  });
  if (localMatches.length === 1) return localMatches[0];

  const needle = cleanHint || rawHint;
  const partials = store.accounts.filter(
    (a) =>
      a.id.toLowerCase().includes(rawHint) ||
      a.email.toLowerCase().includes(rawHint) ||
      a.label.toLowerCase().includes(rawHint) ||
      (Array.isArray(a.aliases) && a.aliases.some((al) => al.includes(rawHint) || al.includes(needle))) ||
      (needle !== rawHint && (
        a.id.toLowerCase().includes(needle) ||
        a.email.toLowerCase().includes(needle) ||
        a.label.toLowerCase().includes(needle)
      ))
  );
  if (partials.length === 1) return partials[0];
  return null;
}

export function normalizeAccountsStore(rawStore, defaultScope = '') {
  const dedup = new Map();
  const list = Array.isArray(rawStore?.accounts) ? rawStore.accounts : [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const norm = normalizeAccountEntry(defaultScope && !item.scope ? { ...item, scope: defaultScope } : item);
    dedup.set(norm.id, norm);
  }
  const normalized = {
    version: 1,
    active_account_id: String(rawStore?.active_account_id || '').trim().toLowerCase(),
    accounts: [...dedup.values()],
  };
  if (normalized.accounts.length === 0) {
    normalized.active_account_id = '';
  } else if (!normalized.accounts.some((a) => a.id === normalized.active_account_id)) {
    const preferred = normalized.accounts.find((a) => hasUsableAccountToken(a)) || normalized.accounts[0];
    normalized.active_account_id = preferred.id;
  }
  return normalized;
}

export function createAccountStore({ accountsPath, tokenPath, defaultScope = '' }) {
  const getAccountsPath = typeof accountsPath === 'function' ? accountsPath : () => accountsPath;
  const getTokenPath = typeof tokenPath === 'function' ? tokenPath : () => tokenPath;
  let cachedStore = null;
  let cachedPath = '';
  let cachedMtimeMs = -1;

  function invalidateCache() {
    cachedStore = null;
    cachedPath = '';
    cachedMtimeMs = -1;
  }

  function cloneStore(store) {
    return {
      version: store.version,
      active_account_id: store.active_account_id,
      accounts: store.accounts.map((a) => ({ ...a, aliases: [...a.aliases] })),
    };
  }

  function getAccountsMtimeMs(aPath) {
    try {
      return fs.statSync(aPath).mtimeMs;
    } catch {
      return -1;
    }
  }

  function syncLegacyTokenMirror(store) {
    const tPath = getTokenPath();
    if (!tPath) return;
    const active = store.accounts.find((a) => a.id === store.active_account_id) || store.accounts[0] || null;
    if (!active || !active.access_token) {
      try {
        if (fs.existsSync(tPath)) fs.unlinkSync(tPath);
      } catch {}
      return;
    }
    writeJsonSafe(tPath, {
      access_token: active.access_token,
      refresh_token: active.refresh_token || '',
      token_type: active.token_type || 'Bearer',
      scope: active.scope || defaultScope,
      expiry_date: active.expiry_date || 0,
    });
  }

  function loadAccountsStore() {
    const aPath = getAccountsPath();
    const tPath = getTokenPath();
    const mtime = getAccountsMtimeMs(aPath);
    if (cachedStore && cachedPath === aPath && mtime >= 0 && mtime === cachedMtimeMs) {
      return cloneStore(cachedStore);
    }
    const raw = readJsonSafe(aPath, null);
    let store;
    if (raw && Array.isArray(raw.accounts)) {
      const dedup = new Map();
      for (const item of raw.accounts) {
        if (!item || typeof item !== 'object') continue;
        const norm = normalizeAccountEntry(item);
        dedup.set(norm.id, norm);
      }
      store = {
        version: 1,
        active_account_id: String(raw.active_account_id || '').trim().toLowerCase(),
        accounts: [...dedup.values()],
      };
    } else {
      store = { version: 1, active_account_id: '', accounts: [] };
      const legacy = tPath ? readJsonSafe(tPath, null) : null;
      if (legacy && legacy.access_token) {
        const email = decodeJwtEmail(legacy.id_token) || '';
        const norm = normalizeAccountEntry({
          id: email || 'default',
          email,
          label: email ? deriveAccountLabel(email) : '默认账号',
          access_token: legacy.access_token,
          refresh_token: legacy.refresh_token || '',
          token_type: legacy.token_type || 'Bearer',
          scope: legacy.scope || defaultScope,
          expiry_date: Number(legacy.expiry_date || 0),
        });
        store.accounts.push(norm);
        store.active_account_id = norm.id;
        writeJsonSafe(aPath, store);
      }
    }

    if (store.accounts.length === 0) {
      store.active_account_id = '';
    } else if (!store.accounts.some((a) => a.id === store.active_account_id)) {
      const preferred = store.accounts.find((a) => hasUsableAccountToken(a)) || store.accounts[0];
      store.active_account_id = preferred.id;
    }
    cachedStore = cloneStore(store);
    cachedPath = aPath;
    cachedMtimeMs = getAccountsMtimeMs(aPath);
    return store;
  }

  function saveAccountsStore(store) {
    const aPath = getAccountsPath();
    const dedup = new Map();
    for (const item of Array.isArray(store.accounts) ? store.accounts : []) {
      const norm = normalizeAccountEntry(item);
      dedup.set(norm.id, norm);
    }
    const normalized = {
      version: 1,
      active_account_id: String(store.active_account_id || '').trim().toLowerCase(),
      accounts: [...dedup.values()],
    };
    if (normalized.accounts.length === 0) {
      normalized.active_account_id = '';
    } else if (!normalized.accounts.some((a) => a.id === normalized.active_account_id)) {
      const preferred = normalized.accounts.find((a) => hasUsableAccountToken(a)) || normalized.accounts[0];
      normalized.active_account_id = preferred.id;
    }
    writeJsonSafe(aPath, normalized);
    syncLegacyTokenMirror(normalized);
    cachedStore = cloneStore(normalized);
    cachedPath = aPath;
    cachedMtimeMs = getAccountsMtimeMs(aPath);
    return normalized;
  }

  function resolveAccount(accountHint = null, store = loadAccountsStore()) {
    return resolveAccountFromStore(store, accountHint);
  }

  function upsertAccount(entry, { setActive = true } = {}) {
    const store = loadAccountsStore();
    const norm = normalizeAccountEntry(entry);
    const idx = store.accounts.findIndex(
      (a) => a.id === norm.id || (norm.email && a.email === norm.email)
    );
    if (idx >= 0) {
      const prev = store.accounts[idx];
      const merged = normalizeAccountEntry({
        ...prev,
        ...norm,
        id: norm.email || prev.id,
        email: norm.email || prev.email,
        label: entry.label ? String(entry.label).trim() : prev.label || norm.label,
        aliases: entry.aliases !== undefined ? norm.aliases : prev.aliases || [],
        refresh_token: norm.refresh_token || prev.refresh_token || '',
        client_id: entry.client_id !== undefined ? norm.client_id : prev.client_id || '',
        client_secret: entry.client_secret !== undefined ? norm.client_secret : prev.client_secret || '',
        quota_project_id: entry.quota_project_id !== undefined ? norm.quota_project_id : prev.quota_project_id,
        added_at: prev.added_at || norm.added_at,
      });
      store.accounts[idx] = merged;
      if (setActive) store.active_account_id = merged.id;
      const saved = saveAccountsStore(store);
      return saved.accounts.find((a) => a.id === merged.id);
    }
    store.accounts.push(norm);
    if (setActive || !store.active_account_id) {
      store.active_account_id = norm.id;
    }
    const saved = saveAccountsStore(store);
    return saved.accounts.find((a) => a.id === norm.id);
  }

  function hydrateLegacyAccountEmail(accountId, resolvedEmail) {
    const email = String(resolvedEmail || '').trim().toLowerCase();
    if (!email) return null;
    const store = loadAccountsStore();
    const idx = store.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return null;
    const legacyAcc = store.accounts[idx];
    if (legacyAcc.email) return legacyAcc;

    const existingIdx = store.accounts.findIndex((a, i) => i !== idx && (a.id === email || a.email === email));
    const wasActive = store.active_account_id === legacyAcc.id;

    if (existingIdx >= 0) {
      const target = store.accounts[existingIdx];
      const merged = normalizeAccountEntry({
        ...legacyAcc,
        ...target,
        id: email,
        email,
        label: target.label && target.label !== '默认账号' ? target.label : deriveAccountLabel(email),
        access_token: target.access_token || legacyAcc.access_token,
        refresh_token: target.refresh_token || legacyAcc.refresh_token,
        expiry_date: Math.max(Number(target.expiry_date || 0), Number(legacyAcc.expiry_date || 0)),
      });
      store.accounts[existingIdx] = merged;
      store.accounts.splice(idx, 1);
      if (wasActive) store.active_account_id = merged.id;
      const saved = saveAccountsStore(store);
      return { account: saved.accounts.find((a) => a.id === merged.id), previousId: legacyAcc.id, merged: true };
    }

    const upgraded = normalizeAccountEntry({
      ...legacyAcc,
      id: email,
      email,
      label: legacyAcc.label && legacyAcc.label !== '默认账号' ? legacyAcc.label : deriveAccountLabel(email),
    });
    store.accounts[idx] = upgraded;
    if (wasActive) store.active_account_id = upgraded.id;
    const saved = saveAccountsStore(store);
    return { account: saved.accounts.find((a) => a.id === upgraded.id), previousId: legacyAcc.id, merged: false };
  }

  function clearAccountTokens(accountId) {
    const store = loadAccountsStore();
    const idx = store.accounts.findIndex((a) => a.id === accountId);
    if (idx < 0) return;
    store.accounts[idx] = normalizeAccountEntry({
      ...store.accounts[idx],
      access_token: '',
      refresh_token: '',
      expiry_date: 0,
    });
    saveAccountsStore(store);
  }

  function removeAccount(accountHint = null) {
    const store = loadAccountsStore();
    const target = resolveAccount(accountHint, store);
    if (!target) return { removed: null, store };
    store.accounts = store.accounts.filter((a) => a.id !== target.id);
    if (store.active_account_id === target.id) {
      const nextAcc = store.accounts.find((a) => hasUsableAccountToken(a)) || store.accounts[0] || null;
      store.active_account_id = nextAcc ? nextAcc.id : '';
    }
    const saved = saveAccountsStore(store);
    return { removed: target, store: saved };
  }

  function clearAllTokens() {
    const store = loadAccountsStore();
    store.accounts = store.accounts.map((a) =>
      normalizeAccountEntry({ ...a, access_token: '', refresh_token: '', expiry_date: 0 })
    );
    saveAccountsStore(store);
    try {
      if (fs.existsSync(tokenPath)) fs.unlinkSync(tokenPath);
    } catch {}
  }

  function clearGlobalBoundTokens() {
    const store = loadAccountsStore();
    const clearedIds = [];
    store.accounts = store.accounts.map((a) => {
      if (a.client_id) return a;
      clearedIds.push(a.id);
      return normalizeAccountEntry({ ...a, access_token: '', refresh_token: '', expiry_date: 0 });
    });
    saveAccountsStore(store);
    return clearedIds;
  }

  function setActiveAccount(accountHint) {
    const store = loadAccountsStore();
    const target = resolveAccount(accountHint, store);
    if (!target) return null;
    store.active_account_id = target.id;
    const saved = saveAccountsStore(store);
    return saved.accounts.find((a) => a.id === target.id);
  }

  function getActiveAccount(store = loadAccountsStore()) {
    return resolveAccount(null, store);
  }

  return {
    invalidateCache,
    loadAccountsStore,
    saveAccountsStore,
    resolveAccount,
    upsertAccount,
    hydrateLegacyAccountEmail,
    clearAccountTokens,
    removeAccount,
    clearAllTokens,
    clearGlobalBoundTokens,
    setActiveAccount,
    getActiveAccount,
  };
}

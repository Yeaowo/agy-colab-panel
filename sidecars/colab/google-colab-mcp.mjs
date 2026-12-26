import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createColabProxyFetcher } from './proxy.mjs';
import { resolveStorageState } from './storage.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..');

const REMOTE_MCP_URL = process.env.GOOGLE_COLAB_MCP_URL || 'https://colaboratory.googleapis.com/mcp';
const OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';

const DATA_DIR_CANDIDATES = [
  process.env.AGY_COLAB_DATA_DIR,
  path.join(os.homedir(), '.gemini', 'antigravity', 'sidecar_data', 'agy-colab-panel', 'colab', 'data'),
  path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-colab-panel'),
].filter(Boolean);

function readJsonSafe(filePath, fallback = null) {
  try {
    if (!filePath || !fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

export function resolveDataDir(candidates = DATA_DIR_CANDIDATES) {
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'storage.json')) ||
      fs.existsSync(path.join(dir, 'accounts.json')) ||
      fs.existsSync(path.join(dir, 'token.json')) ||
      fs.existsSync(path.join(dir, 'bridge.json'))
    ) {
      return dir;
    }
  }
  return candidates[0];
}

function resolveSharedAccountDir() {
  const localDir = resolveDataDir();
  const state = resolveStorageState({ localDataDir: localDir });
  return state.shared_data_dir || localDir;
}

export function parseDefaultClientSecret(raw) {
  const sec = raw?.installed || raw?.web;
  if (!sec?.client_id) {
    return { client_id: '', client_secret: '', quota_project_id: '' };
  }
  return {
    client_id: String(sec.client_id || '').trim(),
    client_secret: String(sec.client_secret || '').trim(),
    quota_project_id: String(sec.project_id || '').trim(),
  };
}

function readDefaultClientSecret() {
  const raw = readJsonSafe(path.join(PLUGIN_ROOT, 'client_secret.json'));
  return parseDefaultClientSecret(raw);
}

function loadConfig() {
  const dataDir = resolveSharedAccountDir();
  const saved = readJsonSafe(path.join(dataDir, 'config.json'), {}) || {};
  const fallbackSecret =
    parseDefaultClientSecret(readJsonSafe(path.join(dataDir, 'client_secret.json'))) ||
    readDefaultClientSecret();
  const effectiveFallback = fallbackSecret?.client_id ? fallbackSecret : readDefaultClientSecret();
  return {
    client_id: String(saved.client_id || effectiveFallback.client_id || '').trim(),
    client_secret: String(saved.client_secret || effectiveFallback.client_secret || '').trim(),
    quota_project_id: String(saved.quota_project_id || effectiveFallback.quota_project_id || '').trim(),
    proxy_enabled: Boolean(saved.proxy_enabled),
    proxy_url: typeof saved.proxy_url === 'string' ? saved.proxy_url.trim() : '',
    proxy_bypass: typeof saved.proxy_bypass === 'string' ? saved.proxy_bypass.trim() : '',
  };
}

export function selectActiveAccount(accountsFile, legacyToken = null) {
  if (accountsFile && Array.isArray(accountsFile.accounts) && accountsFile.accounts.length > 0) {
    const activeId = String(accountsFile.active_account_id || '').trim().toLowerCase();
    const matched =
      accountsFile.accounts.find((a) => String(a?.id || '').trim().toLowerCase() === activeId) ||
      accountsFile.accounts.find((a) => a?.access_token) ||
      accountsFile.accounts[0];
    if (matched) return matched;
  }
  if (legacyToken?.access_token) {
    return {
      id: 'default',
      email: '',
      access_token: legacyToken.access_token,
      refresh_token: legacyToken.refresh_token || '',
      expiry_date: Number(legacyToken.expiry_date || 0),
      client_id: '',
      client_secret: '',
      quota_project_id: '',
    };
  }
  return null;
}

function loadActiveAccount() {
  const dataDir = resolveSharedAccountDir();
  const accountsFile = readJsonSafe(path.join(dataDir, 'accounts.json'));
  const legacyToken = readJsonSafe(path.join(dataDir, 'token.json'));
  return selectActiveAccount(accountsFile, legacyToken);
}

const proxyFetch = createColabProxyFetcher({ getConfig: loadConfig });

async function refreshViaSidecar(accountId) {
  const dataDir = resolveDataDir();
  const bridge = readJsonSafe(path.join(dataDir, 'bridge.json'));
  if (!bridge?.url) return false;
  try {
    const headers = { 'Content-Type': 'application/json' };
    if (bridge.token) headers['x-sidecar-token'] = bridge.token;
    const res = await fetch(`${String(bridge.url).replace(/\/$/, '')}/api/overview`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ manual: true, ...(accountId ? { account: accountId } : {}) }),
      signal: AbortSignal.timeout(20_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function refreshDirectOAuth(acc, cfg) {
  const clientId = String(acc?.client_id || cfg.client_id || '').trim();
  const clientSecret = String(acc?.client_secret || cfg.client_secret || '').trim();
  if (!acc?.refresh_token || !clientId) return null;

  const form = new URLSearchParams({
    client_id: clientId,
    refresh_token: acc.refresh_token,
    grant_type: 'refresh_token',
  });
  if (clientSecret) form.set('client_secret', clientSecret);

  const res = await proxyFetch(OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  if (!data?.access_token) return null;
  return String(data.access_token);
}

async function getAuthContext({ forceRefresh = false } = {}) {
  let acc = loadActiveAccount();
  if (!acc || !acc.access_token) {
    throw new Error('未找到已登录的 Colab 账号凭证，请先在 Colab 算力面板中完成 Google 账号授权登录。');
  }

  const cfg = loadConfig();
  const now = Date.now();
  const expiringSoon = !acc.expiry_date || now >= acc.expiry_date - 120_000;
  const prevAccessToken = acc.access_token;
  let accessToken = prevAccessToken;

  if (forceRefresh || expiringSoon) {
    const refreshedBySidecar = await refreshViaSidecar(acc.id);
    if (refreshedBySidecar) {
      const reloaded = loadActiveAccount();
      if (reloaded?.access_token) {
        acc = reloaded;
        accessToken = reloaded.access_token;
      }
    }
    if ((forceRefresh && accessToken === prevAccessToken) || (!refreshedBySidecar && expiringSoon)) {
      const directToken = await refreshDirectOAuth(acc, cfg);
      if (directToken) accessToken = directToken;
    }
  }

  const quotaProjectId = String(acc.quota_project_id || cfg.quota_project_id || '').trim();
  return { accessToken, quotaProjectId };
}

export function parseSseMessages(rawText) {
  const messages = [];
  const blocks = String(rawText || '').split(/\r?\n\r?\n/);
  for (const block of blocks) {
    const dataLines = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) continue;
    const payload = dataLines.join('\n').trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      messages.push(JSON.parse(payload));
    } catch {}
  }
  return messages;
}

let remoteSessionId = null;

async function forwardToRemote(req, { allowRetry = true } = {}) {
  const { accessToken, quotaProjectId } = await getAuthContext({ forceRefresh: false });

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (quotaProjectId) headers['X-Goog-User-Project'] = quotaProjectId;
  if (remoteSessionId) headers['Mcp-Session-Id'] = remoteSessionId;

  const isCall = req?.method === 'tools/call';
  const timeoutMs = isCall ? 630_000 : 30_000;

  let res = await proxyFetch(REMOTE_MCP_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(req),
    signal: AbortSignal.timeout(timeoutMs),
  });

  if ((res.status === 401 || res.status === 403) && allowRetry) {
    const refreshed = await getAuthContext({ forceRefresh: true });
    const retryHeaders = {
      ...headers,
      Authorization: `Bearer ${refreshed.accessToken}`,
      ...(refreshed.quotaProjectId ? { 'X-Goog-User-Project': refreshed.quotaProjectId } : {}),
    };
    res = await proxyFetch(REMOTE_MCP_URL, {
      method: 'POST',
      headers: retryHeaders,
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  const nextSid = res.headers.get('mcp-session-id');
  if (nextSid) remoteSessionId = nextSid;

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();

  if (!res.ok) {
    let detail = text.slice(0, 500);
    try {
      const parsed = JSON.parse(text);
      if (parsed?.error?.message) detail = parsed.error.message;
    } catch {}
    throw new Error(`Colab MCP HTTP ${res.status}: ${detail}`);
  }

  if (!text.trim()) return [];
  if (contentType.includes('text/event-stream')) {
    return parseSseMessages(text);
  }
  const parsed = JSON.parse(text);
  return Array.isArray(parsed) ? parsed : [parsed];
}

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendError(id, code, message) {
  if (id === undefined || id === null) return;
  sendJson({ jsonrpc: '2.0', id, error: { code, message } });
}

export function startBridgeServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    let req;
    try {
      req = JSON.parse(trimmed);
    } catch {
      return;
    }

    const hasId =
      req && Object.prototype.hasOwnProperty.call(req, 'id') && req.id !== undefined && req.id !== null;
    const method = req?.method;

    if (method === 'ping' && hasId) {
      sendJson({ jsonrpc: '2.0', id: req.id, result: {} });
      return;
    }

    if (!hasId) {
      if (method === 'notifications/initialized') {
        forwardToRemote(req, { allowRetry: false }).catch(() => {});
      }
      return;
    }

    try {
      const outgoing =
        method === 'initialize'
          ? {
              ...req,
              params: {
                ...(req.params || {}),
                protocolVersion: req.params?.protocolVersion || '2025-03-26',
              },
            }
          : req;

      const responses = await forwardToRemote(outgoing);
      if (!responses.length) {
        sendError(req.id, -32603, 'Colab MCP returned an empty response.');
        return;
      }
      for (const msg of responses) {
        if (msg && typeof msg === 'object') {
          sendJson(msg);
        }
      }
    } catch (err) {
      sendError(req.id, -32603, err?.message || String(err));
    }
  });
}

const invokedUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (import.meta.url === invokedUrl || process.env.AGY_COLAB_MCP_BRIDGE_AUTOSTART === '1') {
  startBridgeServer();
}

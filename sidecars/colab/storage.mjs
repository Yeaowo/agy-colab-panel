import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  decodeJwtEmail,
  deriveAccountLabel,
  normalizeAccountsStore,
  readJsonSafe,
  writeJsonSafe,
} from './accounts.mjs';

export const STORAGE_POINTER_FILE = 'storage.json';

const IGNORED_WIN_USERS = new Set([
  'public',
  'default',
  'default user',
  'all users',
  'defaultapppool',
  'wsiaccount',
  'desktop.ini',
]);

let cachedWslWinHome = undefined;

export function isWslEnv(platform = process.platform, release = os.release()) {
  return platform === 'linux' && /microsoft|wsl/i.test(String(release || ''));
}

export function normalizeUserDirInput(
  rawInput,
  { wsl = isWslEnv(), platform = process.platform, homeDir = os.homedir() } = {}
) {
  let s = String(rawInput || '').trim();
  if (!s) return '';
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim();
  }
  if (!s) return '';

  // Remove Windows extended path prefix \\?\ if pasted from config
  if (s.startsWith('\\\\?\\')) {
    s = s.slice(4);
  }

  // Handle WSL UNC path (\\wsl.localhost\<distro>\... or \\wsl$\<distro>\...)
  const wslUnc = s.match(/^\\\\(?:wsl\.localhost|wsl\$)\\[^\\]+(?:\\(.*))?$/i);
  if (wslUnc) {
    if (wsl) {
      const rest = (wslUnc[1] || '').replace(/\\/g, '/').replace(/^\/+/, '');
      return rest ? path.posix.normalize(`/${rest}`).replace(/\/+$/, '') : '/';
    }
    return s.replace(/\\+$/, '');
  }

  // Preserve generic Windows UNC paths on Windows
  if (platform === 'win32' && s.startsWith('\\\\')) {
    return s.replace(/\\+$/, '');
  }

  // Expand ~
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) {
    s = path.join(homeDir, s.slice(1));
  }

  // Convert Windows drive path (e.g. C:\Users\Alice\...) to /mnt/c/Users/Alice/... when running under WSL
  if (wsl) {
    const winDrive = s.match(/^([a-zA-Z]):[\\/](.*)$/);
    if (winDrive) {
      const drive = winDrive[1].toLowerCase();
      const rest = winDrive[2].replace(/\\/g, '/').replace(/^\/+/, '');
      return path.posix.normalize(`/mnt/${drive}/${rest}`).replace(/\/+$/, '');
    }
    const bareDrive = s.match(/^([a-zA-Z]):$/);
    if (bareDrive) {
      return `/mnt/${bareDrive[1].toLowerCase()}`;
    }
  }

  const resolved = path.resolve(s);
  return resolved.length > 1 ? resolved.replace(/[\\/]+$/, '') : resolved;
}

export function toWindowsDisplayPath(dirPath) {
  const m = String(dirPath || '').match(/^\/mnt\/([a-zA-Z])(?:\/(.*))?$/);
  if (!m) return '';
  const drive = m[1].toUpperCase();
  const rest = (m[2] || '').replace(/\//g, '\\');
  return rest ? `${drive}:\\${rest}` : `${drive}:\\`;
}

export function sameDirPath(a, b) {
  if (!a || !b) return false;
  const sa = String(a).trim();
  const sb = String(b).trim();
  const isUncA = sa.startsWith('\\\\');
  const isUncB = sb.startsWith('\\\\');
  const na = isUncA ? sa.replace(/\\+$/, '') : path.resolve(sa).replace(/[\\/]+$/, '');
  const nb = isUncB ? sb.replace(/\\+$/, '') : path.resolve(sb).replace(/[\\/]+$/, '');
  if (process.platform === 'win32' || isUncA || isUncB || na.startsWith('/mnt/') || nb.startsWith('/mnt/')) {
    return na.toLowerCase() === nb.toLowerCase();
  }
  return na === nb;
}

export function getDefaultAntigravityDataDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'antigravity', 'sidecar_data', 'agy-colab-panel', 'colab', 'data');
}

export function getDefaultPluginDataDir(homeDir = os.homedir()) {
  return path.join(homeDir, '.gemini', 'antigravity', 'plugin_data', 'agy-colab-panel');
}

export function resolveLocalDataDir({ env = process.env, homeDir = os.homedir() } = {}) {
  if (env.ANTIGRAVITY_EXECUTABLE_DATA_DIR) {
    return normalizeUserDirInput(env.ANTIGRAVITY_EXECUTABLE_DATA_DIR, { wsl: isWslEnv(), homeDir });
  }
  if (env.AGY_COLAB_DATA_DIR) {
    return normalizeUserDirInput(env.AGY_COLAB_DATA_DIR, { wsl: isWslEnv(), homeDir });
  }
  return getDefaultPluginDataDir(homeDir);
}

export function readStoragePointer(localDataDir) {
  const pointerPath = path.join(localDataDir, STORAGE_POINTER_FILE);
  const raw = readJsonSafe(pointerPath, null);
  if (!raw || typeof raw !== 'object') return null;
  const shared = typeof raw.shared_data_dir === 'string' ? raw.shared_data_dir.trim() : '';
  return {
    version: 1,
    shared_data_dir: shared,
    updated_at: typeof raw.updated_at === 'string' ? raw.updated_at : '',
  };
}

export function writeStoragePointer(localDataDir, sharedDir) {
  const pointerPath = path.join(localDataDir, STORAGE_POINTER_FILE);
  const cleaned = String(sharedDir || '').trim();
  if (!cleaned) {
    if (fs.existsSync(pointerPath)) {
      try {
        fs.unlinkSync(pointerPath);
      } catch {}
    }
    return null;
  }
  const obj = {
    version: 1,
    shared_data_dir: cleaned,
    updated_at: new Date().toISOString(),
  };
  writeJsonSafe(pointerPath, obj);
  return obj;
}

export function resolveStorageState({
  localDataDir = resolveLocalDataDir(),
  env = process.env,
  homeDir = os.homedir(),
  wsl = isWslEnv(),
} = {}) {
  const envSharedRaw = String(env.AGY_COLAB_SHARED_DIR || '').trim();
  if (envSharedRaw) {
    const dir = normalizeUserDirInput(envSharedRaw, { wsl, homeDir });
    return {
      local_data_dir: localDataDir,
      shared_data_dir: dir,
      source: 'env',
      configured_shared_dir: dir,
      is_custom: !sameDirPath(dir, localDataDir),
      accessible: fs.existsSync(dir),
    };
  }

  const pointer = readStoragePointer(localDataDir);
  if (pointer && pointer.shared_data_dir) {
    const dir = normalizeUserDirInput(pointer.shared_data_dir, { wsl, homeDir });
    if (dir) {
      return {
        local_data_dir: localDataDir,
        shared_data_dir: dir,
        source: 'custom',
        configured_shared_dir: dir,
        is_custom: !sameDirPath(dir, localDataDir),
        accessible: fs.existsSync(dir),
        updated_at: pointer.updated_at || '',
      };
    }
  }

  // If running standalone without explicit ANTIGRAVITY_EXECUTABLE_DATA_DIR / AGY_COLAB_DATA_DIR,
  // auto-reuse existing Antigravity sidecar_data directory when local plugin_data has no accounts yet.
  const localHasData =
    fs.existsSync(path.join(localDataDir, 'accounts.json')) ||
    fs.existsSync(path.join(localDataDir, 'token.json'));
  const agyDir = getDefaultAntigravityDataDir(homeDir);
  if (
    !env.ANTIGRAVITY_EXECUTABLE_DATA_DIR &&
    !env.AGY_COLAB_DATA_DIR &&
    !localHasData &&
    !sameDirPath(localDataDir, agyDir) &&
    (fs.existsSync(path.join(agyDir, 'accounts.json')) || fs.existsSync(path.join(agyDir, 'token.json')))
  ) {
    return {
      local_data_dir: localDataDir,
      shared_data_dir: agyDir,
      source: 'auto_antigravity',
      configured_shared_dir: '',
      is_custom: false,
      accessible: true,
    };
  }

  return {
    local_data_dir: localDataDir,
    shared_data_dir: localDataDir,
    source: 'default',
    configured_shared_dir: '',
    is_custom: false,
    accessible: true,
  };
}

export function probeDirectoryWritable(dirPath) {
  try {
    if (!dirPath) return { ok: false, error: '目录路径不能为空' };
    fs.mkdirSync(dirPath, { recursive: true });
    const probeFile = path.join(dirPath, `.agy-write-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`);
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    fs.unlinkSync(probeFile);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export function detectWindowsUserHomesInWsl({ usersRoot = '/mnt/c/Users', useCmdProbe = true } = {}) {
  const results = [];
  const seen = new Set();

  function addCandidate(homeDir, isCurrent = false) {
    const norm = String(homeDir || '').replace(/\/+$/, '');
    if (!norm) return;
    const key = norm.toLowerCase();
    if (seen.has(key)) {
      if (isCurrent) {
        const hit = results.find((r) => r.homeDir.toLowerCase() === key);
        if (hit) hit.isCurrentWinUser = true;
      }
      return;
    }
    if (!fs.existsSync(norm)) return;
    seen.add(key);
    results.push({
      homeDir: norm,
      winUser: path.posix.basename(norm),
      isCurrentWinUser: Boolean(isCurrent),
    });
  }

  if (useCmdProbe) {
    if (cachedWslWinHome === undefined) {
      cachedWslWinHome = '';
      try {
        const raw = execFileSync('cmd.exe', ['/d', '/c', 'echo %USERPROFILE%'], {
          timeout: 1500,
          encoding: 'utf8',
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
        if (raw && !raw.includes('%USERPROFILE%')) {
          cachedWslWinHome = normalizeUserDirInput(raw, { wsl: true });
        }
      } catch {
        cachedWslWinHome = '';
      }
    }
    if (cachedWslWinHome) {
      addCandidate(cachedWslWinHome, true);
    }
  }

  try {
    if (fs.existsSync(usersRoot)) {
      for (const entry of fs.readdirSync(usersRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        if (IGNORED_WIN_USERS.has(entry.name.toLowerCase())) continue;
        const full = path.posix.join(usersRoot, entry.name);
        if (
          fs.existsSync(path.posix.join(full, '.gemini')) ||
          fs.existsSync(path.posix.join(full, '.codex'))
        ) {
          addCandidate(full, false);
        }
      }
    }
  } catch {}

  results.sort((a, b) => (a.isCurrentWinUser === b.isCurrentWinUser ? 0 : a.isCurrentWinUser ? -1 : 1));
  return results;
}

export function detectRunningWslHomesOnWindows({ useWslProbe = true } = {}) {
  if (!useWslProbe || process.platform !== 'win32') return [];
  const results = [];
  let distros = [];
  try {
    const raw = execFileSync('wsl.exe', ['-l', '--running', '-q'], {
      timeout: 2000,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const text = raw.includes(0) ? raw.toString('utf16le') : raw.toString('utf8');
    distros = text
      .split(/\r?\n/)
      .map((s) => s.replace(/\0/g, '').trim())
      .filter((s) => s && !/^docker-desktop/i.test(s));
  } catch {
    return [];
  }

  for (const distro of distros) {
    const homeRoot = `\\\\wsl.localhost\\${distro}\\home`;
    try {
      if (!fs.existsSync(homeRoot)) continue;
      const entries = fs
        .readdirSync(homeRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'));
      const withGemini = entries.filter((e) => fs.existsSync(`${homeRoot}\\${e.name}\\.gemini`));
      const picked = withGemini.length ? withGemini : entries.slice(0, 2);
      for (const e of picked) {
        results.push({
          distro,
          wslUser: e.name,
          homeDir: `${homeRoot}\\${e.name}`,
        });
      }
    } catch {}
  }

  return results;
}

function readDirAccounts(dirPath, defaultScope = '') {
  const accPath = path.join(dirPath, 'accounts.json');
  const raw = readJsonSafe(accPath, null);
  if (raw && typeof raw === 'object' && Array.isArray(raw.accounts)) {
    return normalizeAccountsStore(raw, defaultScope);
  }
  const tokPath = path.join(dirPath, 'token.json');
  const legacy = readJsonSafe(tokPath, null);
  if (legacy && typeof legacy === 'object' && legacy.access_token) {
    const email = decodeJwtEmail(legacy.id_token || legacy.access_token);
    return normalizeAccountsStore(
      {
        version: 1,
        active_account_id: email || 'default',
        accounts: [
          {
            id: email || 'default',
            email,
            label: email ? deriveAccountLabel(email) : '默认账号',
            access_token: legacy.access_token,
            refresh_token: legacy.refresh_token || '',
            token_type: legacy.token_type || 'Bearer',
            scope: legacy.scope || defaultScope,
            expiry_date: Number(legacy.expiry_date || 0),
          },
        ],
      },
      defaultScope
    );
  }
  return { version: 1, active_account_id: '', accounts: [] };
}

export function inspectStorageDir(dirPath, { id = '', label = '', kind = 'custom', activeSharedDir = '', localDataDir = '' } = {}) {
  const exists = Boolean(dirPath && fs.existsSync(dirPath));
  const store = exists ? readDirAccounts(dirPath) : { accounts: [], active_account_id: '' };
  const cfg = exists ? readJsonSafe(path.join(dirPath, 'config.json'), null) : null;
  const hasConfig = Boolean(cfg && typeof cfg === 'object');
  const hasClientSecret = exists && fs.existsSync(path.join(dirPath, 'client_secret.json'));

  let latestMtime = 0;
  if (exists) {
    for (const f of ['accounts.json', 'config.json', 'token.json']) {
      try {
        const st = fs.statSync(path.join(dirPath, f));
        if (st.mtimeMs > latestMtime) latestMtime = st.mtimeMs;
      } catch {}
    }
  }

  const accountsPreview = store.accounts.map((a) => ({
    id: a.id,
    email: a.email || a.id,
    label: a.label || deriveAccountLabel(a.email || a.id),
    has_refresh: Boolean(a.refresh_token),
    has_custom_oauth: Boolean(a.client_id),
  }));

  const winDisplay = toWindowsDisplayPath(dirPath);
  return {
    id: id || dirPath,
    label: label || (winDisplay || dirPath),
    kind,
    path: dirPath,
    win_path: winDisplay,
    display_path: winDisplay ? `${winDisplay}  (WSL: ${dirPath})` : dirPath,
    exists,
    has_data: accountsPreview.length > 0 || hasConfig,
    is_active: sameDirPath(dirPath, activeSharedDir),
    is_local: sameDirPath(dirPath, localDataDir),
    account_count: accountsPreview.length,
    accounts_preview: accountsPreview,
    has_config: hasConfig,
    keep_alive_enabled: hasConfig ? cfg.keep_alive_enabled !== false : null,
    proxy_enabled: hasConfig ? Boolean(cfg.proxy_enabled) : false,
    has_default_oauth: Boolean((hasConfig && cfg.client_id) || hasClientSecret),
    updated_at: latestMtime > 0 ? new Date(latestMtime).toISOString() : '',
  };
}

export function discoverStorageLocations({
  localDataDir = resolveLocalDataDir(),
  sharedDataDir = '',
  homeDir = os.homedir(),
  platform = process.platform,
  wsl = isWslEnv(),
  wslDistroName = process.env.WSL_DISTRO_NAME || '',
  winUsersRoot = '/mnt/c/Users',
  useCmdProbe = true,
  useWslProbe = true,
  wslHomesOverride = null,
  extraDirs = [],
} = {}) {
  const state = sharedDataDir
    ? { local_data_dir: localDataDir, shared_data_dir: sharedDataDir }
    : resolveStorageState({ localDataDir, homeDir, wsl });
  const activeDir = state.shared_data_dir;

  const rawCandidates = [];
  const seen = new Set();

  function addLoc(dirPath, meta) {
    if (!dirPath) return;
    const rawStr = String(dirPath).trim();
    const isUnc = rawStr.startsWith('\\\\');
    const norm = isUnc ? rawStr.replace(/\\+$/, '') : path.resolve(rawStr).replace(/[\\/]+$/, '');
    const key = platform === 'win32' || isUnc || norm.startsWith('/mnt/') ? norm.toLowerCase() : norm;
    if (seen.has(key)) return;
    seen.add(key);
    rawCandidates.push({ path: norm, ...meta });
  }

  const wslTag = wslDistroName ? `WSL (${wslDistroName})` : 'WSL';
  const envPrefix = wsl ? wslTag : platform === 'win32' ? 'Windows' : '本机';

  // 1. Current environment's 2 canonical directories: Antigravity + Codex/通用
  const agyDir = getDefaultAntigravityDataDir(homeDir);
  addLoc(agyDir, {
    id: 'local_antigravity',
    label: `${envPrefix} · Antigravity 目录`,
    kind: 'antigravity',
  });

  const pluginDataDir = getDefaultPluginDataDir(homeDir);
  addLoc(pluginDataDir, {
    id: 'local_plugin_data',
    label: `${envPrefix} · Codex / 通用目录`,
    kind: 'plugin_data',
  });

  // 2. Cross-OS Windows host directories when running inside WSL (always show both Antigravity + Codex/通用)
  if (wsl) {
    const winHomes = detectWindowsUserHomesInWsl({ usersRoot: winUsersRoot, useCmdProbe });
    for (const wh of winHomes) {
      const winAgyData = path.posix.join(
        wh.homeDir,
        '.gemini',
        'antigravity',
        'sidecar_data',
        'agy-colab-panel',
        'colab',
        'data'
      );
      const winPluginData = path.posix.join(wh.homeDir, '.gemini', 'antigravity', 'plugin_data', 'agy-colab-panel');
      addLoc(winAgyData, {
        id: `win_agy_${wh.winUser}`,
        label: `Windows (${wh.winUser}) · Antigravity 目录`,
        kind: 'windows_host',
      });
      addLoc(winPluginData, {
        id: `win_plugin_${wh.winUser}`,
        label: `Windows (${wh.winUser}) · Codex / 通用目录`,
        kind: 'windows_host',
      });
    }
  }

  // 3. Cross-OS running WSL directories when running natively on Windows (always show both Antigravity + Codex/通用)
  if (!wsl && platform === 'win32') {
    const wslHomes = Array.isArray(wslHomesOverride)
      ? wslHomesOverride
      : detectRunningWslHomesOnWindows({ useWslProbe });
    for (const wh of wslHomes) {
      const baseHome = String(wh.homeDir || '').replace(/\\+$/, '');
      if (!baseHome) continue;
      const wslAgyData = `${baseHome}\\.gemini\\antigravity\\sidecar_data\\agy-colab-panel\\colab\\data`;
      const wslPluginData = `${baseHome}\\.gemini\\antigravity\\plugin_data\\agy-colab-panel`;
      addLoc(wslAgyData, {
        id: `wsl_agy_${wh.distro}_${wh.wslUser}`,
        label: `WSL (${wh.distro}) · Antigravity 目录`,
        kind: 'wsl_guest',
      });
      addLoc(wslPluginData, {
        id: `wsl_plugin_${wh.distro}_${wh.wslUser}`,
        label: `WSL (${wh.distro}) · Codex / 通用目录`,
        kind: 'wsl_guest',
      });
    }
  }

  // 4. Local runtime dir itself (only if set to a custom env path outside standard dirs)
  addLoc(localDataDir, {
    id: 'local_runtime',
    label: '当前进程默认目录',
    kind: 'plugin_data',
  });

  // 5. Current active custom shared dir (only if outside all canonical dirs above)
  if (activeDir) {
    addLoc(activeDir, {
      id: 'active_shared',
      label: toWindowsDisplayPath(activeDir) ? '自定义共享目录 (Windows)' : '自定义共享目录',
      kind: 'custom',
    });
  }

  for (const extra of extraDirs) {
    if (extra) {
      addLoc(extra, { id: `extra_${extra}`, label: '指定目录', kind: 'custom' });
    }
  }

  const inspected = rawCandidates.map((c) =>
    inspectStorageDir(c.path, {
      id: c.id,
      label: c.label,
      kind: c.kind,
      activeSharedDir: activeDir,
      localDataDir,
    })
  );

  // Order: active first, then directories that contain data, then canonical order
  inspected.sort((a, b) => {
    if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
    if (a.has_data !== b.has_data) return a.has_data ? -1 : 1;
    return b.account_count - a.account_count;
  });

  return inspected;
}

function isCustomLabel(label, email) {
  const l = String(label || '').trim();
  if (!l || l === '默认账号' || l === 'Colab 账号') return false;
  if (!email) return true;
  return l.toLowerCase() !== deriveAccountLabel(email).toLowerCase();
}

export function mergeAccountStores(targetStore, sourceStores = [], { defaultScope = '' } = {}) {
  const normTarget = normalizeAccountsStore(targetStore || {}, defaultScope);
  const byKey = new Map();
  const order = [];

  function keyOf(acc) {
    return String(acc?.email || acc?.id || '').trim().toLowerCase();
  }

  function mergeTwo(base, incoming, { baseIsTarget = false } = {}) {
    const email = base.email || incoming.email || '';
    const baseExp = Number(base.expiry_date || 0);
    const incExp = Number(incoming.expiry_date || 0);
    const preferIncomingToken =
      (!base.access_token && Boolean(incoming.access_token)) ||
      (Boolean(incoming.access_token) && incExp > baseExp);

    const access_token = preferIncomingToken ? incoming.access_token : base.access_token;
    const expiry_date = preferIncomingToken ? incExp : baseExp;
    const token_type = (preferIncomingToken ? incoming.token_type : base.token_type) || base.token_type || incoming.token_type || 'Bearer';
    const scope = (preferIncomingToken ? incoming.scope : base.scope) || base.scope || incoming.scope || defaultScope;

    // Never lose a valid refresh_token
    const refresh_token = preferIncomingToken
      ? incoming.refresh_token || base.refresh_token || ''
      : base.refresh_token || incoming.refresh_token || '';

    // Preserve customized label, preferring target's custom label first
    let label = base.label || incoming.label || deriveAccountLabel(email);
    const baseCustom = isCustomLabel(base.label, email);
    const incCustom = isCustomLabel(incoming.label, email);
    if (baseIsTarget && baseCustom) {
      label = base.label;
    } else if (!baseCustom && incCustom) {
      label = incoming.label;
    }

    return {
      ...base,
      id: email || base.id || incoming.id,
      email,
      label,
      access_token,
      refresh_token,
      token_type,
      scope,
      expiry_date,
      client_id: base.client_id || incoming.client_id || '',
      client_secret: base.client_secret || incoming.client_secret || '',
      quota_project_id: base.quota_project_id || incoming.quota_project_id || '',
      added_at: base.added_at || incoming.added_at || new Date().toISOString(),
    };
  }

  for (const acc of normTarget.accounts) {
    const k = keyOf(acc);
    if (!k) continue;
    byKey.set(k, { acc, fromTarget: true });
    order.push(k);
  }

  let addedCount = 0;
  let updatedCount = 0;

  for (const rawSrc of sourceStores) {
    const normSrc = normalizeAccountsStore(rawSrc || {}, defaultScope);
    for (const acc of normSrc.accounts) {
      const k = keyOf(acc);
      if (!k) continue;
      if (byKey.has(k)) {
        const entry = byKey.get(k);
        entry.acc = mergeTwo(entry.acc, acc, { baseIsTarget: entry.fromTarget });
        updatedCount += 1;
      } else {
        byKey.set(k, { acc: { ...acc }, fromTarget: false });
        order.push(k);
        addedCount += 1;
      }
    }
  }

  const mergedAccounts = order.map((k) => byKey.get(k).acc);
  let activeId = normTarget.active_account_id;
  if (!activeId || !mergedAccounts.some((a) => a.id === activeId)) {
    for (const rawSrc of sourceStores) {
      const cand = String(rawSrc?.active_account_id || '').trim().toLowerCase();
      if (cand && mergedAccounts.some((a) => a.id === cand)) {
        activeId = cand;
        break;
      }
    }
  }
  if (!activeId || !mergedAccounts.some((a) => a.id === activeId)) {
    activeId = mergedAccounts[0]?.id || '';
  }

  return {
    store: normalizeAccountsStore({ version: 1, active_account_id: activeId, accounts: mergedAccounts }, defaultScope),
    addedCount,
    updatedCount,
  };
}

export function mergeConfigObjects(targetCfg, sourceCfgs = []) {
  const merged = targetCfg && typeof targetCfg === 'object' ? { ...targetCfg } : {};
  const fillStringKeys = ['client_id', 'client_secret', 'quota_project_id', 'selected_spec_key', 'proxy_url', 'proxy_bypass'];

  for (const src of sourceCfgs) {
    if (!src || typeof src !== 'object') continue;
    for (const key of fillStringKeys) {
      if (!String(merged[key] || '').trim() && String(src[key] || '').trim()) {
        merged[key] = src[key];
      }
    }
    if (merged.keep_alive_enabled === undefined && typeof src.keep_alive_enabled === 'boolean') {
      merged.keep_alive_enabled = src.keep_alive_enabled;
    }
    if (merged.interval_sec === undefined && Number.isFinite(Number(src.interval_sec))) {
      merged.interval_sec = Number(src.interval_sec);
    }
    if (merged.proxy_enabled === undefined && typeof src.proxy_enabled === 'boolean') {
      merged.proxy_enabled = src.proxy_enabled;
    }
  }

  return merged;
}

function makeBackupTimestamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function backupFileIfExists(filePath, stamp) {
  if (!fs.existsSync(filePath)) return '';
  const dir = path.dirname(filePath);
  const ext = path.extname(filePath);
  const base = path.basename(filePath, ext);
  const backupPath = path.join(dir, `${base}.backup-${stamp}${ext}`);
  fs.copyFileSync(filePath, backupPath);
  return backupPath;
}

export function saveSharedStorageDir({
  localDataDir,
  currentSharedDir,
  targetDirRaw,
  migrateIfEmpty = true,
  wsl = isWslEnv(),
  homeDir = os.homedir(),
} = {}) {
  const raw = String(targetDirRaw || '').trim();
  if (!raw) {
    writeStoragePointer(localDataDir, '');
    return {
      ok: true,
      action: 'reset_default',
      shared_data_dir: localDataDir,
      migrated_files: [],
    };
  }

  const targetDir = normalizeUserDirInput(raw, { wsl, homeDir });
  const probe = probeDirectoryWritable(targetDir);
  if (!probe.ok) {
    return { ok: false, error: `目标目录不可写 (${targetDir})：${probe.error}` };
  }

  const targetHasAccounts =
    fs.existsSync(path.join(targetDir, 'accounts.json')) ||
    fs.existsSync(path.join(targetDir, 'token.json'));

  const migratedFiles = [];
  let action = 'switched';

  if (sameDirPath(targetDir, currentSharedDir)) {
    action = 'unchanged';
  } else if (targetHasAccounts) {
    // Target already has accounts: adopt directly without overwriting!
    action = 'adopted_existing';
  } else if (migrateIfEmpty && currentSharedDir && fs.existsSync(currentSharedDir)) {
    for (const fileName of ['accounts.json', 'config.json', 'token.json', 'client_secret.json']) {
      const src = path.join(currentSharedDir, fileName);
      const dst = path.join(targetDir, fileName);
      if (fs.existsSync(src) && !fs.existsSync(dst)) {
        fs.copyFileSync(src, dst);
        migratedFiles.push(fileName);
      }
    }
    action = migratedFiles.length ? 'migrated' : 'switched_empty';
  } else {
    action = 'switched_empty';
  }

  if (sameDirPath(targetDir, localDataDir)) {
    writeStoragePointer(localDataDir, '');
  } else {
    writeStoragePointer(localDataDir, targetDir);
  }

  return {
    ok: true,
    action,
    shared_data_dir: targetDir,
    migrated_files: migratedFiles,
  };
}

export function mergeStorageSources({
  localDataDir,
  targetDirRaw,
  sourceDirsRaw = [],
  setAsShared = true,
  defaultScope = '',
  wsl = isWslEnv(),
  homeDir = os.homedir(),
} = {}) {
  const targetDir = normalizeUserDirInput(targetDirRaw, { wsl, homeDir });
  const probe = probeDirectoryWritable(targetDir);
  if (!probe.ok) {
    return { ok: false, error: `目标目录不可写 (${targetDir})：${probe.error}` };
  }

  const sourceDirs = [];
  const seen = new Set();
  for (const raw of Array.isArray(sourceDirsRaw) ? sourceDirsRaw : []) {
    const norm = normalizeUserDirInput(raw, { wsl, homeDir });
    if (!norm || sameDirPath(norm, targetDir) || !fs.existsSync(norm)) continue;
    const key = norm.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    sourceDirs.push(norm);
  }

  if (sourceDirs.length === 0) {
    return { ok: false, error: '请至少勾选 1 个与目标不同的来源目录进行合并' };
  }

  const targetStore = readDirAccounts(targetDir, defaultScope);
  const sourceStores = sourceDirs.map((d) => readDirAccounts(d, defaultScope));
  const { store: mergedStore, addedCount, updatedCount } = mergeAccountStores(targetStore, sourceStores, {
    defaultScope,
  });

  const targetCfg = readJsonSafe(path.join(targetDir, 'config.json'), null);
  const sourceCfgs = sourceDirs.map((d) => readJsonSafe(path.join(d, 'config.json'), null)).filter(Boolean);
  const mergedCfg = mergeConfigObjects(targetCfg, sourceCfgs);

  const stamp = makeBackupTimestamp();
  const backups = [];
  const accBackup = backupFileIfExists(path.join(targetDir, 'accounts.json'), stamp);
  if (accBackup) backups.push(path.basename(accBackup));
  const cfgBackup = backupFileIfExists(path.join(targetDir, 'config.json'), stamp);
  if (cfgBackup) backups.push(path.basename(cfgBackup));

  if (mergedStore.accounts.length > 0) {
    writeJsonSafe(path.join(targetDir, 'accounts.json'), mergedStore);
    const active = mergedStore.accounts.find((a) => a.id === mergedStore.active_account_id) || mergedStore.accounts[0];
    if (active?.access_token) {
      writeJsonSafe(path.join(targetDir, 'token.json'), {
        access_token: active.access_token,
        refresh_token: active.refresh_token || '',
        token_type: active.token_type || 'Bearer',
        scope: active.scope || defaultScope,
        expiry_date: active.expiry_date || 0,
      });
    }
  }

  if (Object.keys(mergedCfg).length > 0) {
    writeJsonSafe(path.join(targetDir, 'config.json'), mergedCfg);
  }

  // Copy client_secret.json if target lacks one and any source has one
  const targetSecret = path.join(targetDir, 'client_secret.json');
  if (!fs.existsSync(targetSecret)) {
    for (const d of sourceDirs) {
      const srcSecret = path.join(d, 'client_secret.json');
      if (fs.existsSync(srcSecret)) {
        fs.copyFileSync(srcSecret, targetSecret);
        break;
      }
    }
  }

  if (setAsShared && localDataDir) {
    if (sameDirPath(targetDir, localDataDir)) {
      writeStoragePointer(localDataDir, '');
    } else {
      writeStoragePointer(localDataDir, targetDir);
    }
  }

  return {
    ok: true,
    target_dir: targetDir,
    source_count: sourceDirs.length,
    total_accounts: mergedStore.accounts.length,
    added_accounts: addedCount,
    updated_accounts: updatedCount,
    backups,
    set_as_shared: Boolean(setAsShared),
  };
}

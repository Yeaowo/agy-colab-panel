import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { startUiProxy } from './ui-proxy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_MANIFEST_PATH = path.resolve(__dirname, '..', '..', 'plugin.json');
const MAIN_SIDECAR_PATH = path.join(__dirname, 'main.mjs');

function readPluginVersion() {
  try {
    const raw = JSON.parse(fs.readFileSync(PLUGIN_MANIFEST_PATH, 'utf8'));
    if (typeof raw?.version === 'string' && raw.version.trim()) {
      return raw.version.trim();
    }
  } catch {}
  return '1.5.0';
}

const SERVER_VERSION = readPluginVersion();

const BRIDGE_CANDIDATES = (() => {
  if (process.env.AGY_COLAB_BRIDGE_PATH) return [process.env.AGY_COLAB_BRIDGE_PATH];
  if (process.env.AGY_COLAB_DATA_DIR) return [path.join(process.env.AGY_COLAB_DATA_DIR, 'bridge.json')];
  return [
    path.join(os.homedir(), '.gemini', 'antigravity', 'sidecar_data', 'agy-colab-panel', 'colab', 'data', 'bridge.json'),
    path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'agy-colab-panel', 'bridge.json'),
  ];
})();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadBridge() {
  let best = null;
  let bestMtime = -1;
  for (const filePath of BRIDGE_CANDIDATES) {
    try {
      if (!fs.existsSync(filePath)) continue;
      const stat = fs.statSync(filePath);
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      if (parsed && parsed.url && stat.mtimeMs >= bestMtime) {
        best = { ...parsed, filePath };
        bestMtime = stat.mtimeMs;
      }
    } catch {}
  }
  return best;
}

async function probeBridge(bridge, timeoutMs = 2500) {
  if (!bridge || !bridge.url) return false;
  try {
    const url = `${String(bridge.url).replace(/\/$/, '')}/api/ai/status`;
    const headers = { 'Content-Type': 'application/json' };
    if (bridge.token) {
      headers['x-sidecar-token'] = bridge.token;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: '{}',
      signal: AbortSignal.timeout(timeoutMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

let ensureDaemonPromise = null;

async function ensureSidecarBridge() {
  const existing = loadBridge();
  if (existing && (await probeBridge(existing, 2000))) {
    return existing;
  }

  if (process.env.AGY_COLAB_DISABLE_AUTO_DAEMON === '1') {
    throw new Error(
      'Colab 算力面板 Sidecar 未运行，请先开启 Antigravity 插件或手动启动独立后台服务。'
    );
  }

  if (!ensureDaemonPromise) {
    ensureDaemonPromise = (async () => {
      if (!fs.existsSync(MAIN_SIDECAR_PATH)) {
        throw new Error(`未找到后台服务入口文件：${MAIN_SIDECAR_PATH}`);
      }
      const child = spawn(process.execPath, [MAIN_SIDECAR_PATH], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        env: {
          ...process.env,
          AGY_COLAB_STANDALONE: '1',
        },
      });
      child.unref();

      const deadline = Date.now() + 9000;
      while (Date.now() < deadline) {
        await sleep(220);
        const candidate = loadBridge();
        if (candidate && (await probeBridge(candidate, 1500))) {
          return candidate;
        }
      }
      throw new Error('自动启动 Colab 独立后台服务超时，请检查 Node 运行环境与端口权限。');
    })().finally(() => {
      ensureDaemonPromise = null;
    });
  }

  return await ensureDaemonPromise;
}

function isWslEnv() {
  return process.platform === 'linux' && /microsoft|wsl/i.test(os.release());
}

function findWindowsAppBrowser() {
  const winCandidates = [
    { name: 'Edge', win: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', wsl: '/mnt/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' },
    { name: 'Edge', win: 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', wsl: '/mnt/c/Program Files/Microsoft/Edge/Application/msedge.exe' },
    { name: 'Chrome', win: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', wsl: '/mnt/c/Program Files/Google/Chrome/Application/chrome.exe' },
    { name: 'Chrome', win: 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', wsl: '/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe' },
  ];
  const localAppData = process.env.LOCALAPPDATA;
  if (localAppData) {
    winCandidates.push({
      name: 'Chrome',
      win: path.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      wsl: '',
    });
  }
  const wsl = isWslEnv();
  for (const item of winCandidates) {
    const checkPath = wsl ? item.wsl : item.win;
    if (checkPath && fs.existsSync(checkPath)) {
      return { name: item.name, exe: item.win };
    }
  }
  return null;
}

function launchDesktopPanelWindow(targetUrl) {
  const appArgs = [`--app=${targetUrl}`, '--window-size=440,860', '--new-window'];
  try {
    if (process.platform === 'win32') {
      const browser = findWindowsAppBrowser();
      if (browser) {
        const child = spawn(browser.exe, appArgs, { detached: true, stdio: 'ignore', windowsHide: true });
        child.unref();
        return { launched: true, mode: `${browser.name} 独立应用小窗` };
      }
      const fallback = spawn('cmd.exe', ['/c', 'start', '', targetUrl], { detached: true, stdio: 'ignore', windowsHide: true });
      fallback.unref();
      return { launched: true, mode: 'Windows 默认浏览器' };
    }

    if (isWslEnv()) {
      const browser = findWindowsAppBrowser();
      if (browser) {
        const child = spawn(
          'cmd.exe',
          ['/c', 'start', '', browser.exe, `--app=${targetUrl}`, '--window-size=440,860', '--new-window'],
          { detached: true, stdio: 'ignore', windowsHide: true }
        );
        child.unref();
        return { launched: true, mode: `Windows ${browser.name} 独立应用小窗` };
      }
      const fallback = spawn('cmd.exe', ['/c', 'start', '', targetUrl], { detached: true, stdio: 'ignore', windowsHide: true });
      fallback.unref();
      return { launched: true, mode: 'Windows 默认浏览器' };
    }

    if (process.platform === 'darwin') {
      const macBrowsers = [
        { name: 'Chrome', exe: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' },
        { name: 'Edge', exe: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge' },
      ];
      const found = macBrowsers.find((b) => fs.existsSync(b.exe));
      if (found) {
        const child = spawn(found.exe, appArgs, { detached: true, stdio: 'ignore' });
        child.unref();
        return { launched: true, mode: `macOS ${found.name} 独立应用小窗` };
      }
      const fallback = spawn('open', [targetUrl], { detached: true, stdio: 'ignore' });
      fallback.unref();
      return { launched: true, mode: 'macOS 默认浏览器' };
    }

    const child = spawn('xdg-open', [targetUrl], { detached: true, stdio: 'ignore' });
    child.unref();
    return { launched: true, mode: 'Linux 默认浏览器' };
  } catch (err) {
    return { launched: false, mode: 'none', error: err?.message || String(err) };
  }
}

async function callSidecar(endpoint, body = {}) {
  const bridge = await ensureSidecarBridge();
  const url = `${String(bridge.url).replace(/\/$/, '')}${endpoint}`;
  const headers = { 'Content-Type': 'application/json' };
  if (bridge.token) {
    headers['x-sidecar-token'] = bridge.token;
  }
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(25_000),
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    throw new Error(json?.error || `Sidecar HTTP ${res.status}`);
  }
  return json;
}

const TOOLS = [
  {
    name: 'colab_panel_overview',
    description:
      '获取 Colab 算力面板完整概览：所有已连接账号摘要、订阅等级、精确剩余 CU 余额、当前活跃实例（含 GPU/RAM/空闲状态）、可用算力规格、后台保活状态及排队抢算力实时进度。',
    inputSchema: {
      type: 'object',
      properties: {
        manual: {
          type: 'boolean',
          description: '是否强制刷新 OAuth Token 与最新状态，默认 true。',
        },
        account: {
          type: 'string',
          description: '可选：目标账号邮箱或自定义别名，留空则使用当前激活账号。',
        },
      },
    },
  },
  {
    name: 'colab_panel_open',
    description:
      '确保 Colab 算力面板后台服务已运行（未启动时自动以独立模式拉起），并在本机弹出无地址栏的桌面独立小窗控制台，实时查看 CU 余额、RAM/GPU 曲线、切换多账号、配置 OAuth 与抢算力。',
    inputSchema: {
      type: 'object',
      properties: {
        launch: {
          type: 'boolean',
          description: '是否立即在本机弹出桌面小窗，默认 true；设为 false 仅确保后台运行并返回状态。',
        },
      },
    },
  },
  {
    name: 'colab_accounts_switch',
    description: '列出所有已配置 Colab 账号的实时 CU 余额摘要，或切换当前激活账号。',
    inputSchema: {
      type: 'object',
      properties: {
        account: {
          type: 'string',
          description: '可选：要切换到的账号邮箱或自定义别名；留空则仅列出所有账号状态。',
        },
      },
    },
  },
  {
    name: 'colab_panel_specs',
    description: '列出当前或指定 Colab 账号可申请的所有 GPU / TPU / CPU 算力规格（variant, accelerator, shape）。',
    inputSchema: {
      type: 'object',
      properties: {
        account: {
          type: 'string',
          description: '可选：目标账号邮箱或别名，留空则使用当前激活账号。',
        },
      },
    },
  },
  {
    name: 'colab_sniper_start',
    description:
      '启动 Colab 算力面板的后台排队抢算力任务（与控制台面板实时同步，抢到后自动停止）。支持简写如 A100、L4、T4、V100、H100、G4、TPU、CPU。',
    inputSchema: {
      type: 'object',
      properties: {
        accelerator: {
          type: 'string',
          description: '目标加速器，例如 A100 / L4 / T4 / H100 / G4 / V5E1 / V6E1 / NONE。',
        },
        shape: {
          type: 'string',
          description: '内存规格：SHAPE_STANDARD（标准）或 SHAPE_HIGHMEM（高内存），也兼容 STANDARD / HIGHMEM，默认 SHAPE_STANDARD。',
          enum: ['SHAPE_STANDARD', 'SHAPE_HIGHMEM', 'STANDARD', 'HIGHMEM'],
        },
        variant: {
          type: 'string',
          description: '运行时变体，如 VARIANT_GPU / VARIANT_TPU / VARIANT_CPU，留空时自动根据 accelerator 推断。',
        },
        interval: {
          type: 'number',
          description: '重试间隔秒数（15~300），默认 30 秒。',
        },
        account: {
          type: 'string',
          description: '可选：绑定执行抢算力的账号邮箱或别名，留空则使用当前激活账号。',
        },
      },
      required: ['accelerator'],
    },
  },
  {
    name: 'colab_sniper_stop',
    description: '立即停止当前正在运行的后台排队抢算力任务。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'colab_sniper_status',
    description: '查询当前排队抢算力任务的实时状态、已尝试次数、最近错误、已抢到的实例信息以及最近日志。',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'colab_runtime_keepalive',
    description: '开启/关闭后台自动保活，或立即对全部或指定账号活跃 Colab 实例执行一次保活续期（含 Kernel WebSocket 轻量心跳）。',
    inputSchema: {
      type: 'object',
      properties: {
        enabled: {
          type: 'boolean',
          description: '可选：设置是否开启后台 4 分钟定时自动保活。',
        },
        trigger: {
          type: 'boolean',
          description: '是否立即触发一次保活请求，默认 true。',
        },
        account: {
          type: 'string',
          description: '可选：指定单个账号邮箱或别名，留空则遍历所有已登录账号。',
        },
      },
    },
  },
  {
    name: 'colab_runtime_delete',
    description: '释放/删除指定的 Colab 运行时实例。',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: '实例名称，如 runtimes/xxx 或 xxx。',
        },
        account: {
          type: 'string',
          description: '可选：实例所属账号邮箱或别名，留空则使用当前激活账号。',
        },
      },
      required: ['name'],
    },
  },
];

let localUiProxy = null;

async function resolveDesktopPanelUrl(bridge) {
  const baseUrl = String(bridge.url).replace(/\/$/, '');
  if (bridge.mode === 'standalone') {
    return {
      baseUrl,
      authUrl: bridge.token ? `${baseUrl}/?token=${encodeURIComponent(bridge.token)}` : `${baseUrl}/`,
      viaProxy: false,
    };
  }
  if (!localUiProxy) {
    localUiProxy = await startUiProxy({
      targetUrl: baseUrl,
      targetToken: bridge.token || '',
      bridgeFilePath: bridge.filePath || '',
    });
  }
  return {
    baseUrl: localUiProxy.url,
    authUrl: `${localUiProxy.url}/?token=${encodeURIComponent(localUiProxy.token)}`,
    viaProxy: true,
  };
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'colab_panel_overview':
      return await callSidecar('/api/ai/overview', {
        manual: args.manual !== false,
        ...(args.account ? { account: args.account } : {}),
      });
    case 'colab_panel_open': {
      const bridge = await ensureSidecarBridge();
      const target = await resolveDesktopPanelUrl(bridge);
      const shouldLaunch = args.launch !== false;
      const launchRes = shouldLaunch ? launchDesktopPanelWindow(target.authUrl) : { launched: false, mode: 'skipped' };
      return {
        ok: true,
        host_mode: bridge.mode || 'antigravity',
        via_ui_proxy: target.viaProxy,
        pid: bridge.pid || null,
        base_url: target.baseUrl,
        launched: launchRes.launched,
        launch_mode: launchRes.mode,
        ...(launchRes.launched ? {} : { open_url: target.authUrl }),
        ...(launchRes.error ? { launch_error: launchRes.error } : {}),
      };
    }
    case 'colab_accounts_switch':
      if (args.account) {
        return await callSidecar('/api/ai/accounts/switch', { account: args.account, refresh: true });
      }
      return await callSidecar('/api/ai/accounts/list', {});
    case 'colab_panel_specs':
      return await callSidecar('/api/ai/specs', args.account ? { account: args.account } : {});
    case 'colab_sniper_start':
      return await callSidecar('/api/ai/queue/start', {
        accelerator: args.accelerator,
        shape: args.shape || 'STANDARD',
        variant: args.variant || 'DEFAULT',
        interval: args.interval || 30,
        ...(args.account ? { account: args.account } : {}),
      });
    case 'colab_sniper_stop':
      return await callSidecar('/api/ai/queue/stop', {});
    case 'colab_sniper_status':
      return await callSidecar('/api/ai/queue/status', {});
    case 'colab_runtime_keepalive':
      return await callSidecar('/api/ai/runtime/keepalive', {
        ...(typeof args.enabled === 'boolean' ? { enabled: args.enabled } : {}),
        trigger: args.trigger !== false,
        ...(args.account ? { account: args.account } : {}),
      });
    case 'colab_runtime_delete':
      return await callSidecar('/api/ai/runtime/delete', {
        name: args.name,
        ...(args.account ? { account: args.account } : {}),
      });
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function sendJson(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendResult(id, result) {
  sendJson({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  sendJson({ jsonrpc: '2.0', id, error: { code, message } });
}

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

  const { id, method, params } = req;
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') {
    return;
  }

  try {
    if (method === 'initialize') {
      sendResult(id, {
        protocolVersion: params?.protocolVersion || '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: {
          name: 'agy-colab-panel-sniper',
          version: SERVER_VERSION,
        },
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOLS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const result = await handleToolCall(toolName, toolArgs);
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          isError: result?.ok === false,
        });
      } catch (err) {
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: err?.message || String(err) }, null, 2) }],
          isError: true,
        });
      }
      return;
    }

    if (id !== undefined && id !== null) {
      sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    if (id !== undefined && id !== null) {
      sendError(id, -32603, err?.message || String(err));
    }
  }
});

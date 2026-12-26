import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const EXCLUDE_BASENAMES = new Set([
  'client_secret.json',
  'token.json',
  'accounts.json',
  'config.json',
  'bridge.json',
  'overview-embed.json',
  'update-check.json',
  '.DS_Store',
  'Thumbs.db',
]);

function shouldCopy(srcPath) {
  const base = path.basename(srcPath);
  if (EXCLUDE_BASENAMES.has(base)) return false;
  if (base.endsWith('.log') || base.endsWith('.tmp') || base.endsWith('.zip')) return false;
  return true;
}

function parseArgs(argv) {
  const opts = {
    codexHome: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
    marketplace: 'yeaowo-colab',
    wslDistro: '',
    wslNode: '/usr/bin/node',
    wslRoot: ROOT,
    winCodexHome: '',
    standaloneMcpConfig: false,
    uninstall: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--codex-home' && argv[i + 1]) opts.codexHome = argv[++i];
    else if (a === '--win-codex-home' && argv[i + 1]) opts.winCodexHome = argv[++i];
    else if (a === '--marketplace' && argv[i + 1]) opts.marketplace = argv[++i];
    else if (a === '--wsl' && argv[i + 1]) opts.wslDistro = argv[++i];
    else if (a === '--wsl-node' && argv[i + 1]) opts.wslNode = argv[++i];
    else if (a === '--wsl-root' && argv[i + 1]) opts.wslRoot = argv[++i];
    else if (a === '--standalone-mcp') opts.standaloneMcpConfig = true;
    else if (a === '--uninstall') opts.uninstall = true;
  }
  return opts;
}

function toWindowsPath(p, winCodexHome, codexHome) {
  if (winCodexHome) {
    const rel = path.relative(codexHome, p).replace(/\//g, '\\');
    return rel ? `${winCodexHome.replace(/[\\/]+$/, '')}\\${rel}` : winCodexHome;
  }
  const m = String(p).match(/^\/mnt\/([a-zA-Z])\/(.*)$/);
  if (m) {
    return `${m[1].toUpperCase()}:\\${m[2].replace(/\//g, '\\')}`;
  }
  return p;
}

function stripTomlSection(toml, sectionHeader) {
  const escaped = sectionHeader.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?:^|\\r?\\n)\\[${escaped}\\][^\\r\\n]*(?:\\r?\\n(?!(?:\\[[^\\]]+\\]))[^\\r\\n]*)*`, 'g');
  return toml.replace(re, '').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

function upsertTomlSection(toml, sectionHeader, bodyLines) {
  const cleaned = stripTomlSection(toml, sectionHeader);
  const block = `[${sectionHeader}]\n${bodyLines.join('\n')}\n`;
  return `${cleaned.trimEnd()}\n\n${block}`;
}

function buildMcpJson(opts, pluginDirForWin) {
  if (opts.wslDistro) {
    const rootPosix = opts.wslRoot.replace(/\/+$/, '');
    return {
      mcpServers: {
        'agy-colab-panel-sniper': {
          command: 'C:\\Windows\\System32\\wsl.exe',
          args: ['-d', opts.wslDistro, '-e', opts.wslNode, `${rootPosix}/sidecars/colab/mcp-server.mjs`],
          startup_timeout_sec: 30,
        },
        'google-colab': {
          command: 'C:\\Windows\\System32\\wsl.exe',
          args: ['-d', opts.wslDistro, '-e', opts.wslNode, `${rootPosix}/sidecars/colab/google-colab-mcp.mjs`],
          startup_timeout_sec: 30,
        },
      },
    };
  }
  const useRelative = !pluginDirForWin;
  return {
    mcpServers: {
      'agy-colab-panel-sniper': {
        command: 'node',
        args: [useRelative ? './sidecars/colab/mcp-server.mjs' : `${pluginDirForWin}\\sidecars\\colab\\mcp-server.mjs`],
        cwd: '.',
        startup_timeout_sec: 30,
      },
      'google-colab': {
        command: 'node',
        args: [useRelative ? './sidecars/colab/google-colab-mcp.mjs' : `${pluginDirForWin}\\sidecars\\colab\\google-colab-mcp.mjs`],
        cwd: '.',
        startup_timeout_sec: 30,
      },
    },
  };
}

function copyPluginFiles(destPluginDir, mcpJsonObj) {
  try {
    fs.rmSync(destPluginDir, { recursive: true, force: true });
  } catch {
    // Windows 下若 Codex 进程正占用缓存目录作为 cwd，降级为原地覆盖更新
  }
  fs.mkdirSync(destPluginDir, { recursive: true });
  const items = ['.codex-plugin', 'plugin.json', 'assets', 'skills', 'sidecars', 'LICENSE', 'README.md'];
  for (const rel of items) {
    const src = path.join(ROOT, rel);
    if (!fs.existsSync(src)) continue;
    fs.cpSync(src, path.join(destPluginDir, rel), { recursive: true, force: true, filter: shouldCopy });
  }
  fs.writeFileSync(path.join(destPluginDir, '.mcp.json'), `${JSON.stringify(mcpJsonObj, null, 2)}\n`, 'utf8');
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.codex-plugin', 'plugin.json'), 'utf8'));
  const pluginName = manifest.name || 'agy-colab-panel';
  const version = manifest.version || '1.4.1';
  const marketplaceRoot = path.join(opts.codexHome, 'local-marketplaces', opts.marketplace);
  const marketplacePluginDir = path.join(marketplaceRoot, 'plugins', pluginName);
  const cacheVersionDir = path.join(opts.codexHome, 'plugins', 'cache', opts.marketplace, pluginName, version);
  const configTomlPath = path.join(opts.codexHome, 'config.toml');
  const skillDestDir = path.join(opts.codexHome, 'skills', 'colab-sniper');

  if (opts.uninstall) {
    fs.rmSync(marketplaceRoot, { recursive: true, force: true });
    fs.rmSync(path.join(opts.codexHome, 'plugins', 'cache', opts.marketplace, pluginName), { recursive: true, force: true });
    fs.rmSync(skillDestDir, { recursive: true, force: true });
    if (fs.existsSync(configTomlPath)) {
      let toml = fs.readFileSync(configTomlPath, 'utf8');
      toml = stripTomlSection(toml, `marketplaces.${opts.marketplace}`);
      toml = stripTomlSection(toml, `plugins."${pluginName}@${opts.marketplace}"`);
      toml = stripTomlSection(toml, 'mcp_servers.agy-colab-panel-sniper');
      toml = stripTomlSection(toml, 'mcp_servers.google-colab');
      fs.writeFileSync(configTomlPath, toml, 'utf8');
    }
    console.log(`Uninstalled ${pluginName}@${opts.marketplace} from ${opts.codexHome}`);
    return;
  }

  fs.mkdirSync(path.join(marketplaceRoot, '.agents', 'plugins'), { recursive: true });
  const mcpJson = buildMcpJson(opts, '');
  copyPluginFiles(marketplacePluginDir, mcpJson);
  copyPluginFiles(cacheVersionDir, mcpJson);

  const marketplaceJson = {
    name: opts.marketplace,
    interface: {
      displayName: 'Yeaowo Colab Panel',
    },
    plugins: [
      {
        name: pluginName,
        source: {
          source: 'local',
          path: `./plugins/${pluginName}`,
        },
        policy: {
          installation: 'AVAILABLE',
          authentication: 'ON_USE',
        },
        category: 'Developer Tools',
      },
    ],
  };
  fs.writeFileSync(
    path.join(marketplaceRoot, '.agents', 'plugins', 'marketplace.json'),
    `${JSON.stringify(marketplaceJson, null, 2)}\n`,
    'utf8'
  );

  // Sync skill into <codexHome>/skills/colab-sniper as well
  fs.mkdirSync(skillDestDir, { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'skills', 'colab-sniper', 'SKILL.md'), path.join(skillDestDir, 'SKILL.md'));

  // Update <codexHome>/config.toml safely
  const winMarketplacePath = toWindowsPath(marketplaceRoot, opts.winCodexHome, opts.codexHome);
  const marketplaceSourceVal = /^[a-zA-Z]:\\/.test(winMarketplacePath)
    ? `\\\\?\\${winMarketplacePath}`
    : winMarketplacePath;

  let toml = fs.existsSync(configTomlPath) ? fs.readFileSync(configTomlPath, 'utf8') : '';
  toml = upsertTomlSection(toml, `marketplaces.${opts.marketplace}`, [
    'source_type = "local"',
    `source = '${marketplaceSourceVal}'`,
  ]);
  toml = upsertTomlSection(toml, `plugins."${pluginName}@${opts.marketplace}"`, ['enabled = true']);

  if (opts.standaloneMcpConfig) {
    for (const [srvName, srvCfg] of Object.entries(mcpJson.mcpServers)) {
      const argsToml = srvCfg.args.map((a) => JSON.stringify(a)).join(', ');
      toml = upsertTomlSection(toml, `mcp_servers.${srvName}`, [
        `command = '${srvCfg.command}'`,
        `args = [${argsToml}]`,
        `startup_timeout_sec = ${srvCfg.startup_timeout_sec || 30}`,
      ]);
    }
  } else {
    toml = stripTomlSection(toml, 'mcp_servers.agy-colab-panel-sniper');
    toml = stripTomlSection(toml, 'mcp_servers.google-colab');
  }

  fs.mkdirSync(opts.codexHome, { recursive: true });
  fs.writeFileSync(configTomlPath, toml, 'utf8');

  console.log(`Installed Codex plugin ${pluginName}@${opts.marketplace} v${version}`);
  console.log(`  Marketplace: ${marketplaceRoot}`);
  console.log(`  Plugin cache: ${cacheVersionDir}`);
  console.log(`  Config updated: ${configTomlPath}`);
  console.log(`  Mode: ${opts.wslDistro ? `WSL-shared (${opts.wslDistro})` : 'Native Node'}`);
}

main();

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { StandaloneSidecarApp } from '../sidecars/colab/host-runtime.mjs';
import { startUiProxy } from '../sidecars/colab/ui-proxy.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

test('StandaloneSidecarApp enforces token/cookie auth and serves page, preload, and POST APIs', async () => {
  const token = 'test-token-1234567890abcdef';
  const app = new StandaloneSidecarApp({ token, port: 0 });
  app.page('/', () => '<html><body>hello-standalone</body></html>');
  app.api('/api/ping', async (body) => ({ ok: true, echo: body.msg || '' }));

  const server = await app.run();
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    // 1. Unauthenticated requests must be rejected
    const unauthPage = await fetch(`${base}/`);
    assert.equal(unauthPage.status, 401);

    const unauthApi = await fetch(`${base}/api/ping`, { method: 'POST', body: '{}' });
    assert.equal(unauthApi.status, 401);

    // 2. Header token works for POST API (used by mcp-server.mjs)
    const headerApi = await fetch(`${base}/api/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-sidecar-token': token },
      body: JSON.stringify({ msg: 'via-header' }),
    });
    assert.equal(headerApi.status, 200);
    assert.deepEqual(await headerApi.json(), { ok: true, echo: 'via-header' });

    // 3. Query token sets HttpOnly cookie and strips token via 302 redirect
    const authJump = await fetch(`${base}/?token=${token}`, { redirect: 'manual' });
    assert.equal(authJump.status, 302);
    assert.equal(authJump.headers.get('location'), '/');
    const setCookie = authJump.headers.get('set-cookie') || '';
    assert.ok(setCookie.includes(`agy_colab_sid=${token}`));
    const cookiePair = setCookie.split(';')[0];

    // 4. Cookie grants access to page, /preload.js, and POST API
    const authedPage = await fetch(`${base}/`, { headers: { Cookie: cookiePair } });
    assert.equal(authedPage.status, 200);
    assert.ok((await authedPage.text()).includes('hello-standalone'));

    const preloadRes = await fetch(`${base}/preload.js`, { headers: { Cookie: cookiePair } });
    assert.equal(preloadRes.status, 200);
    assert.ok((await preloadRes.text()).includes('window.sidecar'));

    const cookieApi = await fetch(`${base}/api/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ msg: 'via-cookie' }),
    });
    assert.equal(cookieApi.status, 200);
    assert.deepEqual(await cookieApi.json(), { ok: true, echo: 'via-cookie' });
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('ui-proxy forwards authenticated POST /api/* calls to upstream sidecar with x-sidecar-token', async () => {
  const upstreamToken = 'upstream-secret-token-xyz';
  const upstream = new StandaloneSidecarApp({ token: upstreamToken, port: 0 });
  upstream.api('/api/status', async (body) => ({ ok: true, from: 'upstream', tag: body.tag || 'none' }));
  const upstreamServer = await upstream.run();
  const upstreamUrl = `http://127.0.0.1:${upstreamServer.address().port}`;

  const proxy = await startUiProxy({ targetUrl: upstreamUrl, targetToken: upstreamToken });
  try {
    const jump = await fetch(`${proxy.url}/?token=${proxy.token}`, { redirect: 'manual' });
    assert.equal(jump.status, 302);
    const cookiePair = (jump.headers.get('set-cookie') || '').split(';')[0];

    const res = await fetch(`${proxy.url}/api/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookiePair },
      body: JSON.stringify({ tag: 'codex-window' }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { ok: true, from: 'upstream', tag: 'codex-window' });
  } finally {
    await new Promise((r) => proxy.server.close(r));
    await new Promise((r) => upstreamServer.close(r));
  }
});

test('Codex plugin manifests (.codex-plugin/plugin.json and .mcp.json) stay synced with Antigravity manifest', () => {
  const agyManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
  const codexManifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.codex-plugin/plugin.json'), 'utf8'));
  const codexMcp = JSON.parse(fs.readFileSync(path.join(ROOT, '.mcp.json'), 'utf8'));
  const mcpSrc = fs.readFileSync(path.join(ROOT, 'sidecars/colab/mcp-server.mjs'), 'utf8');

  assert.equal(codexManifest.name, agyManifest.name);
  assert.equal(codexManifest.version, agyManifest.version);
  assert.equal(codexManifest.skills, './skills/');
  assert.equal(codexManifest.mcpServers, './.mcp.json');
  assert.ok(codexMcp.mcpServers['agy-colab-panel-sniper']);
  assert.ok(codexMcp.mcpServers['google-colab']);
  assert.ok(mcpSrc.includes("name: 'colab_panel_open'"));
});

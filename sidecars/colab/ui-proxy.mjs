import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StandaloneSidecarApp } from './host-runtime.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML_PATH = path.join(__dirname, 'index.html');

export async function startUiProxy({ targetUrl, targetToken = '', bridgeFilePath = '' } = {}) {
  let currentTargetUrl = String(targetUrl || '').replace(/\/$/, '');
  let currentTargetToken = String(targetToken || '');

  function refreshTargetFromBridge() {
    if (!bridgeFilePath) return;
    try {
      if (!fs.existsSync(bridgeFilePath)) return;
      const parsed = JSON.parse(fs.readFileSync(bridgeFilePath, 'utf8'));
      if (parsed?.url) {
        currentTargetUrl = String(parsed.url).replace(/\/$/, '');
        currentTargetToken = String(parsed.token || '');
      }
    } catch {}
  }

  const app = new StandaloneSidecarApp({ silent: true });
  app.page('/', () => fs.readFileSync(INDEX_HTML_PATH, 'utf8'));

  const origHandle = app._handleRequest.bind(app);
  app._handleRequest = async (req, res) => {
    const parsedUrl = new URL(req.url || '/', `http://${app.host}`);
    if (req.method === 'POST' && parsedUrl.pathname.startsWith('/api/')) {
      const auth = app._hasAuth(req, parsedUrl);
      if (!auth.ok) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        return;
      }
      refreshTargetFromBridge();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const rawBody = Buffer.concat(chunks);
      const headers = { 'Content-Type': 'application/json' };
      if (currentTargetToken) headers['x-sidecar-token'] = currentTargetToken;
      try {
        const upstream = await fetch(`${currentTargetUrl}${parsedUrl.pathname}${parsedUrl.search}`, {
          method: 'POST',
          headers,
          body: rawBody.length ? rawBody : '{}',
          signal: AbortSignal.timeout(25_000),
        });
        const text = await upstream.text();
        res.writeHead(upstream.status, {
          'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(text);
      } catch (err) {
        res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: err?.message || 'Upstream sidecar unreachable' }));
      }
      return;
    }
    return origHandle(req, res);
  };

  const server = await app.run();
  const port = server.address()?.port;
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    token: app.token,
  };
}

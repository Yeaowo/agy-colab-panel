import crypto from 'node:crypto';
import http from 'node:http';

const COOKIE_NAME = 'agy_colab_sid';
const MAX_BODY_BYTES = 2 * 1024 * 1024;

function parseCookies(header) {
  const out = {};
  const raw = String(header || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function safeTokenEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ba = Buffer.from(sa, 'utf8');
  const bb = Buffer.from(sb, 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const err = new Error('Request body too large');
        err.statusCode = 413;
        req.destroy(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function buildStandalonePreloadJs() {
  return `(() => {
  function syncStandaloneTheme() {
    const isLight = Boolean(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches);
    const bg = isLight ? '#f8f9fa' : '#090a0c';
    const fg = isLight ? '#0f172a' : '#f3f4f6';
    const muted = isLight ? '#64748b' : '#8b8e98';
    const border = isLight ? 'rgba(15, 23, 42, 0.11)' : 'rgba(255, 255, 255, 0.085)';
    const root = document.documentElement;
    root.style.setProperty('--background', bg);
    root.style.setProperty('--foreground', fg);
    root.style.setProperty('--muted-foreground', muted);
    root.style.setProperty('--border', border);
  }
  syncStandaloneTheme();
  if (window.matchMedia) {
    try {
      window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', syncStandaloneTheme);
    } catch {}
  }
  window.__AGY_COLAB_STANDALONE = true;
  window.sidecar = {
    standalone: true,
    fetch: (input, init = {}) => fetch(input, { credentials: 'same-origin', ...init }),
  };
})();\n`;
}

export class StandaloneSidecarApp {
  constructor({ token = '', host = '127.0.0.1', port = null, silent = false } = {}) {
    this.token =
      String(token || process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN || process.env.AGY_COLAB_UI_TOKEN || '').trim() ||
      crypto.randomBytes(24).toString('hex');
    if (!process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN) {
      process.env.ANTIGRAVITY_SIDECAR_UI_TOKEN = this.token;
    }
    this.host = host;
    this.port = port != null ? Number(port) : Number(process.env.AGY_COLAB_PORT || process.env.ANTIGRAVITY_SIDECAR_WEB_PORT || 0);
    this.silent = Boolean(silent);
    this.pages = new Map();
    this.apis = new Map();
    this.server = null;
  }

  page(routePath, handler) {
    this.pages.set(routePath, handler);
    return this;
  }

  api(routePath, handler) {
    this.apis.set(routePath, handler);
    return this;
  }

  _hasAuth(req, parsedUrl) {
    const headerToken = req.headers['x-sidecar-token'];
    if (safeTokenEqual(headerToken, this.token)) return { ok: true, via: 'header' };
    const cookies = parseCookies(req.headers.cookie);
    if (safeTokenEqual(cookies[COOKIE_NAME], this.token)) return { ok: true, via: 'cookie' };
    const queryToken = parsedUrl.searchParams.get('token');
    if (req.method === 'GET' && safeTokenEqual(queryToken, this.token)) return { ok: true, via: 'query' };
    return { ok: false, via: 'none' };
  }

  async _handleRequest(req, res) {
    const parsedUrl = new URL(req.url || '/', `http://${this.host}`);
    const pathname = parsedUrl.pathname;
    const auth = this._hasAuth(req, parsedUrl);

    if (req.method === 'GET' && pathname === '/preload.js') {
      if (!auth.ok) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('unauthorized');
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      res.end(buildStandalonePreloadJs());
      return;
    }

    if (req.method === 'GET' && this.pages.has(pathname)) {
      if (!auth.ok) {
        res.writeHead(401, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('unauthorized');
        return;
      }
      if (auth.via === 'query') {
        parsedUrl.searchParams.delete('token');
        const cleanDest = parsedUrl.pathname + (parsedUrl.search || '');
        res.writeHead(302, {
          Location: cleanDest || '/',
          'Set-Cookie': `${COOKIE_NAME}=${encodeURIComponent(this.token)}; Path=/; HttpOnly; SameSite=Strict`,
          'Cache-Control': 'no-store',
        });
        res.end();
        return;
      }
      try {
        const html = await this.pages.get(pathname)(req, res);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(err?.message || 'Internal Server Error');
      }
      return;
    }

    if (req.method === 'POST' && this.apis.has(pathname)) {
      if (!auth.ok) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ ok: false, error: 'unauthorized' }));
        return;
      }
      try {
        const body = await readJsonBody(req);
        const result = await this.apis.get(pathname)(body, req, res);
        if (!res.writableEnded) {
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(JSON.stringify(result === undefined ? { ok: true } : result));
        }
      } catch (err) {
        if (!res.writableEnded) {
          const status = Number(err?.statusCode) || 500;
          res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
        }
      }
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'not found' }));
  }

  run() {
    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        this._handleRequest(req, res).catch((err) => {
          if (!res.writableEnded) {
            res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
          }
        });
      });
      server.once('error', reject);
      server.listen(this.port, this.host, () => {
        this.server = server;
        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : this.port;
        if (!this.silent) {
          console.error(`[standalone-sidecar] listening on ${this.host}:${port}`);
        }
        resolve(server);
      });
    });
  }
}

export async function createSidecarHost({ forceStandalone = false } = {}) {
  const preferStandalone = forceStandalone || process.env.AGY_COLAB_STANDALONE === '1';
  if (!preferStandalone) {
    try {
      const mod = await import('sidecar_sdk');
      if (mod && typeof mod.SidecarApp === 'function') {
        return { app: new mod.SidecarApp(), mode: 'antigravity' };
      }
    } catch {
      // Running outside Antigravity host (e.g., Codex standalone daemon) — fall back cleanly.
    }
  }
  return { app: new StandaloneSidecarApp(), mode: 'standalone' };
}

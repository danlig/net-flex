const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { buildExtensionZipBuffer } = require('./zip-builder');
const pkg = require('../package.json');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const AD_TRACKER_HOSTS = new Set([
  'googleads.g.doubleclick.net',
  'tpc.googlesyndication.com',
  'pagead2.googlesyndication.com',
  'googlesyndication.com',
  'doubleclick.net',
  'apps.admob.com',
  'linkonclick.com',
  'www.linkonclick.com',
  'adservice.google.com',
  'edns.ip-api.com',
  'test.nextdns.io',
  'www.googletagmanager.com',
  'googletagmanager.com',
  'www.google-analytics.com',
]);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function isAdOrTrackerHost(hostname) {
  if (!hostname) return false;
  const host = hostname.toLowerCase();
  if (AD_TRACKER_HOSTS.has(host)) return true;
  for (const blocked of AD_TRACKER_HOSTS) {
    if (host.endsWith('.' + blocked)) return true;
  }
  return false;
}

function isAdOrTrackerUrl(urlStr) {
  try {
    return isAdOrTrackerHost(new URL(urlStr).hostname);
  } catch (_e) {
    return false;
  }
}

function getMimeType(filePath, fallback = 'application/octet-stream') {
  return MIME_TYPES[path.extname(filePath).toLowerCase()] || fallback;
}

function readJsonBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        return reject(new Error('Body too large'));
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, obj) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(obj));
}

function resolveSafeFile(rootDir, relPath) {
  let clean = relPath.split('?')[0];
  if (clean === '' || clean.endsWith('/')) clean += 'index.html';
  clean = clean.replace(/^\/+/, '');
  if (!clean || clean.includes('..')) return null;
  const full = path.resolve(rootDir, clean);
  const resolvedRoot = path.resolve(rootDir);
  if (full !== resolvedRoot && !full.startsWith(resolvedRoot + path.sep)) return null;
  if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  return null;
}

function createAppServer(options = {}) {
  const proxy = Boolean(options.proxy);
  let cachedExtZip = null;

  let performRequest = null;
  let cookieJar = null;
  let hlsProxy = null;
  const lanToken = options.lanToken ? String(options.lanToken) : '';
  let sharedHostConfig = {
    plugins: Array.isArray(options.sharedPlugins) ? options.sharedPlugins : [],
    state: options.sharedState && typeof options.sharedState === 'object' ? options.sharedState : null,
  };

  if (proxy) {
    const bridge = require('./http-bridge');
    const { HlsProxyState } = require('./hls-proxy');
    performRequest = bridge.performRequest;
    cookieJar = new bridge.SimpleCookieJar();
    hlsProxy = new HlsProxyState(cookieJar);
  }

  function setSharedHostConfig(cfg) {
    if (cfg && typeof cfg === 'object') {
      sharedHostConfig = {
        plugins: Array.isArray(cfg.plugins) ? cfg.plugins : [],
        state: cfg.state && typeof cfg.state === 'object' ? cfg.state : null,
      };
    }
  }

  function isLanAuthorized(req, parsedUrl) {
    if (!lanToken) return true;
    const hdr = req.headers['x-lan-token'] || '';
    const q = parsedUrl.searchParams.get('lt') || '';
    return hdr === lanToken || q === lanToken;
  }

  const server = http.createServer(async (req, res) => {
    const hostHeader = req.headers.host || '127.0.0.1:3107';
    const localOrigin = `http://${hostHeader}`;
    const parsedUrl = new URL(req.url.replace(/^\/+/, '/'), localOrigin);
    const pathname = parsedUrl.pathname;

    if (pathname === '/api/health' && req.method === 'GET') {
      return sendJson(res, 200, {
        ok: true,
        app: 'NET-Flex',
        version: pkg.version || '1.3.3',
        pwa: true,
        engine: 'plugin-declarative',
        mode: proxy ? 'proxy' : 'hosting',
        ...(proxy
          ? { lanTokenRequired: Boolean(lanToken) }
          : {
              extensionDownloadUrl: '/extension/net-flex-extension.zip',
              userscriptUrl: '/extension/net-flex-companion.user.js',
              minExtensionVersion: '1.0.0',
            }),
      });
    }

    if (proxy) {
      if (pathname.startsWith('/api/') && !isLanAuthorized(req, parsedUrl)) {
        return sendJson(res, 401, { ok: false, error: 'Token LAN richiesto o non valido.' });
      }

      if (pathname === '/api/host-config' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          plugins: sharedHostConfig.plugins || [],
          state: sharedHostConfig.state || null,
        });
      }

      if (pathname === '/api/http' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          if (!body.url) return sendJson(res, 400, { error: 'Missing url' });
          if (isAdOrTrackerUrl(body.url)) {
            return sendJson(res, 200, { status: 204, headers: {}, data: '', url: body.url, blocked: true });
          }
          const result = await performRequest({
            url: body.url,
            method: body.method || 'GET',
            headers: body.headers || {},
            body: body.body ?? null,
            serializer: body.serializer || 'urlencoded',
            cookieJar,
          });
          return sendJson(res, 200, {
            status: result.status,
            headers: result.headers,
            data: result.data,
            url: result.url,
          });
        } catch (err) {
          return sendJson(res, 502, { status: 0, data: '', error: err.message });
        }
      }

      if (pathname === '/api/img' && req.method === 'GET') {
        const targetUrl = parsedUrl.searchParams.get('url');
        if (!targetUrl || !/^https?:\/\//i.test(targetUrl) || isAdOrTrackerUrl(targetUrl)) {
          res.writeHead(404);
          return res.end();
        }
        try {
          const ref = parsedUrl.searchParams.get('referer') || new URL(targetUrl).origin + '/';
          const result = await performRequest({
            url: targetUrl,
            method: 'GET',
            headers: { Referer: ref, Accept: 'image/*,*/*;q=0.8' },
            timeoutMs: 10000,
            cookieJar,
          });
          const ct = String(result.headers['content-type'] || 'image/jpeg');
          if (result.status !== 200 || !ct.startsWith('image/')) {
            res.writeHead(404);
            return res.end();
          }
          res.writeHead(200, {
            'Content-Type': ct,
            'Cache-Control': 'public, max-age=86400',
          });
          return res.end(result.buffer);
        } catch (_err) {
          res.writeHead(404);
          return res.end();
        }
      }

      if (pathname === '/api/hls/start' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const sid = hlsProxy.createSession(body.headers || {});
          return sendJson(res, 200, {
            sid,
            baseUrl: `${localOrigin}/api/hls/proxy?sid=${encodeURIComponent(sid)}&url=`,
          });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (pathname === '/api/hls/token' && req.method === 'POST') {
        try {
          const body = await readJsonBody(req);
          hlsProxy.setToken(body.query || '', body.patterns || [], body.sid || null);
          return sendJson(res, 200, { ok: true });
        } catch (err) {
          return sendJson(res, 400, { error: err.message });
        }
      }

      if (pathname === '/api/hls/probe' && req.method === 'GET') {
        const targetUrl = parsedUrl.searchParams.get('url');
        const sid = parsedUrl.searchParams.get('sid');
        if (!targetUrl) return sendJson(res, 400, { error: 'Missing url' });
        const info = await hlsProxy.probeStream(targetUrl, sid);
        return sendJson(res, 200, info);
      }

      if (pathname === '/api/hls/proxy' && req.method === 'GET') {
        const targetUrl = parsedUrl.searchParams.get('url');
        const sid = parsedUrl.searchParams.get('sid');
        if (!targetUrl) {
          res.writeHead(400, { 'Content-Type': 'text/plain' });
          return res.end('Missing url');
        }
        if (isAdOrTrackerUrl(targetUrl)) {
          res.writeHead(204);
          return res.end();
        }
        const ltParam = lanToken ? `&lt=${encodeURIComponent(lanToken)}` : '';
        const prefix = sid
          ? `${localOrigin}/api/hls/proxy?sid=${encodeURIComponent(sid)}${ltParam}&url=`
          : `${localOrigin}/api/hls/proxy?${lanToken ? `lt=${encodeURIComponent(lanToken)}&` : ''}url=`;
        return hlsProxy.handleProxyRequest(req, res, targetUrl, prefix, sid);
      }
    }

    if (pathname === '/extension/net-flex-extension.zip' && req.method === 'GET') {
      try {
        if (!cachedExtZip) cachedExtZip = buildExtensionZipBuffer();
        res.writeHead(200, {
          'Content-Type': 'application/zip',
          'Content-Disposition': 'attachment; filename="net-flex-extension.zip"',
          'Content-Length': cachedExtZip.length,
          'Cache-Control': 'no-cache, no-store, must-revalidate',
        });
        return res.end(cachedExtZip);
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (pathname === '/extension/net-flex-companion.user.js' && req.method === 'GET') {
      const scriptPath = path.join(__dirname, '..', 'extension', 'net-flex-companion.user.js');
      if (!fs.existsSync(scriptPath)) {
        return sendJson(res, 404, { ok: false, error: 'Userscript not found' });
      }
      const buf = fs.readFileSync(scriptPath);
      res.writeHead(200, {
        'Content-Type': 'text/javascript; charset=utf-8',
        'Content-Length': buf.length,
        'Cache-Control': 'no-cache, no-store, must-revalidate',
      });
      return res.end(buf);
    }

    if (pathname.startsWith('/api/')) {
      return sendJson(res, 404, { ok: false, error: 'Backend API disabled (client-side DB)' });
    }

    const staticFile = resolveSafeFile(PUBLIC_DIR, pathname);
    if (staticFile) {
      const ct = getMimeType(staticFile);
      const isImmutableVendor = pathname.startsWith('/vendor/') || pathname.startsWith('/icons/');
      const headers = {
        'Content-Type': ct,
        'Cache-Control': isImmutableVendor ? 'public, max-age=3600' : 'no-cache, no-store, must-revalidate',
      };
      if (pathname === '/sw.js') headers['Service-Worker-Allowed'] = '/';
      res.writeHead(200, headers);
      return res.end(fs.readFileSync(staticFile));
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not found');
  });

  return { server, hlsProxy, setSharedHostConfig };
}

function getLanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (info && info.family === 'IPv4' && !info.internal && info.address) {
        urls.push(`http://${info.address}:${port}`);
      }
    }
  }
  return urls;
}

function parseServerArgs(argv = process.argv.slice(2), env = process.env) {
  const args = Array.isArray(argv) ? argv : [];
  const proxy =
    args.includes('--proxy') ||
    env.NETFLEX_PROXY === '1';
  const lanRequested =
    args.includes('--lan') ||
    args.includes('--expose') ||
    args.includes('--hosting') ||
    proxy ||
    env.NETFLEX_LAN === '1' ||
    env.NETFLEX_HOSTING === '1';

  let port = Number(env.NETFLEX_PORT || 3107);
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith('--port=')) {
      const p = Number(a.slice('--port='.length));
      if (Number.isInteger(p) && p >= 0) port = p;
    } else if (a === '--port' && args[i + 1]) {
      const p = Number(args[i + 1]);
      if (Number.isInteger(p) && p >= 0) port = p;
    }
  }

  const host = (lanRequested && !env.NETFLEX_HOST)
    ? '0.0.0.0'
    : (env.NETFLEX_HOST || '127.0.0.1');
  return { host, port, lan: host === '0.0.0.0', hosting: !proxy, proxy };
}

function startAppServer(preferredPort = 3107, options = {}) {
  return new Promise((resolve, reject) => {
    const ctx = createAppServer(options);
    const { server } = ctx;
    const host = options.host || '127.0.0.1';
    const localHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;

    const finish = () => {
      const port = server.address().port;
      const lanUrls = host === '0.0.0.0' || host === '::' ? getLanUrls(port) : [];
      resolve({
        ...ctx,
        port,
        host,
        origin: `http://${localHost}:${port}`,
        lanUrls,
      });
    };

    const onError = (err) => {
      if (err && err.code === 'EADDRINUSE' && preferredPort !== 0) {
        server.removeListener('error', onError);
        server.listen(0, host, finish);
      } else {
        reject(err);
      }
    };

    server.once('error', onError);
    server.listen(preferredPort, host, () => {
      server.removeListener('error', onError);
      finish();
    });
  });
}

if (require.main === module) {
  const { host, port, lan, proxy } = parseServerArgs();
  startAppServer(port, { host, proxy }).then(({ origin, lanUrls }) => {
    if (proxy) {
      console.log(`[NET-Flex] Local Proxy server ready at ${origin} (HTTP/HLS/IMG proxy enabled, client-side IndexedDB)`);
    } else {
      console.log(`[NET-Flex] Hosting PWA server ready at ${origin} (static frontend only, zero backend proxy/DB)`);
    }
    if (lan) {
      if (lanUrls.length > 0) {
        console.log('[NET-Flex] Exposed on local network (LAN):');
        for (const u of lanUrls) console.log(`  - ${u}`);
      } else {
        console.log(`[NET-Flex] Listening on 0.0.0.0:${port}`);
      }
    }
  });
}

module.exports = {
  createAppServer,
  startAppServer,
  parseServerArgs,
  getLanUrls,
  isAdOrTrackerUrl,
};

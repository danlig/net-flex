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

function createAppServer() {
  let cachedExtZip = null;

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
        mode: 'hosting',
        extensionDownloadUrl: '/extension/net-flex-extension.zip',
        userscriptUrl: '/extension/net-flex-companion.user.js',
        minExtensionVersion: '1.0.0',
      });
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
      return sendJson(res, 404, { ok: false, error: 'Backend API disabled (hosting-only server)' });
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

  return { server };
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
  const lanRequested =
    args.includes('--lan') ||
    args.includes('--expose') ||
    args.includes('--hosting') ||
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
  return { host, port, lan: host === '0.0.0.0', hosting: true };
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
  const { host, port, lan } = parseServerArgs();
  startAppServer(port, { host }).then(({ origin, lanUrls }) => {
    console.log(`[NET-Flex] Hosting PWA server ready at ${origin} (static frontend only, zero backend proxy/DB)`);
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

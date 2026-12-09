const http = require('http');
const https = require('https');
const zlib = require('zlib');
const { URL } = require('url');

const DEFAULT_UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

const httpKeepAliveAgent = new http.Agent({ keepAlive: true, maxSockets: 16 });
const httpsKeepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 16 });

class SimpleCookieJar {
  constructor() {
    this.byHost = new Map();
  }

  storeFromHeaders(urlStr, setCookieHeader) {
    if (!setCookieHeader) return;
    let host;
    try {
      host = new URL(urlStr).hostname.toLowerCase();
    } catch (_e) {
      return;
    }
    const list = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader];
    let map = this.byHost.get(host);
    if (!map) {
      map = new Map();
      this.byHost.set(host, map);
    }
    for (const raw of list) {
      const pair = String(raw).split(';')[0].trim();
      const eq = pair.indexOf('=');
      if (eq > 0) {
        map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
      }
    }
  }

  getCookieHeader(urlStr) {
    let host;
    try {
      host = new URL(urlStr).hostname.toLowerCase();
    } catch (_e) {
      return '';
    }
    const map = this.byHost.get(host);
    if (!map || map.size === 0) return '';
    return Array.from(map.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }
}

function decompressBuffer(buf, encoding) {
  const enc = String(encoding || '').toLowerCase().trim();
  try {
    if (enc === 'gzip' || enc === 'x-gzip') return zlib.gunzipSync(buf);
    if (enc === 'deflate') return zlib.inflateSync(buf);
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
  } catch (_err) {
    // Fall back to raw buffer if upstream sent malformed encoding header
  }
  return buf;
}

function performRequest({
  url,
  method = 'GET',
  headers = {},
  body = null,
  serializer = 'urlencoded',
  maxRedirects = 6,
  timeoutMs = 20000,
  maxBytes = 15 * 1024 * 1024,
  cookieJar = null,
}) {
  return new Promise((resolve, reject) => {
    let currentUrl = url;
    let currentMethod = String(method || 'GET').toUpperCase();
    let currentBody = body;
    let redirectsLeft = maxRedirects;

    function doFetch(targetUrl) {
      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch (_err) {
        return reject(new Error(`Invalid URL: ${targetUrl}`));
      }

      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return reject(new Error(`Unsupported protocol: ${parsed.protocol}`));
      }

      const outHeaders = {};
      for (const [k, v] of Object.entries(headers || {})) {
        if (v !== undefined && v !== null) {
          const lower = k.toLowerCase();
          if (lower === 'host' || lower === 'content-length') continue;
          outHeaders[k] = String(v);
        }
      }
      if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'user-agent')) {
        outHeaders['User-Agent'] = DEFAULT_UA;
      }
      if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'accept-encoding')) {
        outHeaders['Accept-Encoding'] = 'gzip, deflate, br';
      }
      if (cookieJar && !Object.keys(outHeaders).some((k) => k.toLowerCase() === 'cookie')) {
        const stored = cookieJar.getCookieHeader(targetUrl);
        if (stored) outHeaders['Cookie'] = stored;
      }

      let payload = null;
      if (currentBody !== null && currentBody !== undefined && currentMethod !== 'GET' && currentMethod !== 'HEAD') {
        if (typeof currentBody === 'string') {
          payload = currentBody;
        } else if (serializer === 'json') {
          payload = JSON.stringify(currentBody);
          if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'content-type')) {
            outHeaders['Content-Type'] = 'application/json';
          }
        } else {
          payload = new URLSearchParams(currentBody).toString();
          if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'content-type')) {
            outHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
          }
        }
        outHeaders['Content-Length'] = Buffer.byteLength(payload);
      }

      const isHttps = parsed.protocol === 'https:';
      const mod = isHttps ? https : http;
      const agent = isHttps ? httpsKeepAliveAgent : httpKeepAliveAgent;

      const req = mod.request(
        parsed,
        { method: currentMethod, headers: outHeaders, timeout: timeoutMs, agent },
        (res) => {
          if (cookieJar && res.headers['set-cookie']) {
            cookieJar.storeFromHeaders(targetUrl, res.headers['set-cookie']);
          }

          if (
            res.statusCode >= 300 &&
            res.statusCode < 400 &&
            res.headers.location &&
            redirectsLeft > 0
          ) {
            redirectsLeft -= 1;
            res.resume();
            if (res.statusCode === 303 || ((res.statusCode === 301 || res.statusCode === 302) && currentMethod === 'POST')) {
              currentMethod = 'GET';
              currentBody = null;
            }
            const nextUrl = new URL(res.headers.location, parsed).toString();
            currentUrl = nextUrl;
            return doFetch(nextUrl);
          }

          const chunks = [];
          let totalBytes = 0;
          let abortedSize = false;

          res.on('data', (chunk) => {
            totalBytes += chunk.length;
            if (totalBytes > maxBytes) {
              abortedSize = true;
              res.destroy();
              return reject(new Error(`Response exceeded maxBytes (${maxBytes})`));
            }
            chunks.push(chunk);
          });

          res.on('end', () => {
            if (abortedSize) return;
            const rawBuf = Buffer.concat(chunks);
            const buf = decompressBuffer(rawBuf, res.headers['content-encoding']);
            resolve({
              status: res.statusCode || 0,
              headers: res.headers,
              data: buf.toString('utf8'),
              buffer: buf,
              url: currentUrl,
            });
          });
        }
      );

      req.on('timeout', () => req.destroy(new Error('Request timed out')));
      req.on('error', reject);
      if (payload !== null) req.write(payload);
      req.end();
    }

    doFetch(currentUrl);
  });
}

module.exports = {
  performRequest,
  SimpleCookieJar,
  DEFAULT_UA,
  httpKeepAliveAgent,
  httpsKeepAliveAgent,
};

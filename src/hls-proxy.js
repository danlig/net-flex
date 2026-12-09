const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { URL } = require('url');
const { DEFAULT_UA, httpKeepAliveAgent, httpsKeepAliveAgent } = require('./http-bridge');

const MAX_SESSIONS = 64;
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;

function rewriteM3u8(playlistText, baseUrl, proxyPrefix, tokenQuery = '', tokenPatterns = []) {
  const lines = playlistText.split(/\r?\n/);
  const out = [];

  function wrapUri(rawUri) {
    let resolved = new URL(rawUri.trim(), baseUrl).toString();
    if (
      tokenQuery &&
      Array.isArray(tokenPatterns) &&
      tokenPatterns.some((pat) => pat && resolved.includes(pat))
    ) {
      const sep = resolved.includes('?') ? '&' : '?';
      resolved = resolved + sep + tokenQuery.replace(/^\?/, '');
    }
    return proxyPrefix + encodeURIComponent(resolved);
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      out.push(line);
      continue;
    }
    if (trimmed.startsWith('#')) {
      const rewrittenTag = line.replace(/URI="([^"]+)"/gi, (_m, uri) => {
        try {
          return `URI="${wrapUri(uri)}"`;
        } catch (_e) {
          return `URI="${uri}"`;
        }
      });
      out.push(rewrittenTag);
      continue;
    }
    try {
      out.push(wrapUri(trimmed));
    } catch (_e) {
      out.push(line);
    }
  }

  return out.join('\n');
}

/**
 * Multi-session HLS & media proxy with HTTP Keep-Alive pooling and per-stream `sid`
 * isolation so concurrent LAN users never overwrite each other's headers or tokens.
 */
class HlsProxyState {
  constructor(cookieJar = null) {
    this.cookieJar = cookieJar;
    this.sessions = new Map();
    this.defaultSession = {
      customHeaders: {},
      tokenQuery: '',
      tokenPatterns: [],
      updatedAt: Date.now(),
    };
  }

  _pruneSessions() {
    const now = Date.now();
    for (const [sid, sess] of this.sessions.entries()) {
      if (now - sess.updatedAt > SESSION_TTL_MS) {
        this.sessions.delete(sid);
      }
    }
    while (this.sessions.size > MAX_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (!oldestKey) break;
      this.sessions.delete(oldestKey);
    }
  }

  createSession(headers = {}) {
    this._pruneSessions();
    const sid = crypto.randomUUID().slice(0, 12);
    this.sessions.set(sid, {
      customHeaders: headers && typeof headers === 'object' ? { ...headers } : {},
      tokenQuery: '',
      tokenPatterns: [],
      updatedAt: Date.now(),
    });
    return sid;
  }

  getSession(sid) {
    if (sid && this.sessions.has(sid)) {
      const sess = this.sessions.get(sid);
      sess.updatedAt = Date.now();
      return sess;
    }
    return this.defaultSession;
  }

  setHeaders(headers, sid = null) {
    const target = sid ? this.getSession(sid) : this.defaultSession;
    target.customHeaders = headers && typeof headers === 'object' ? { ...headers } : {};
    target.updatedAt = Date.now();
  }

  setToken(query, patterns, sid = null) {
    const target = sid ? this.getSession(sid) : this.defaultSession;
    if (query) target.tokenQuery = String(query);
    if (Array.isArray(patterns)) target.tokenPatterns = patterns.filter(Boolean);
    target.updatedAt = Date.now();
  }

  _buildHeaders(targetUrl, rangeHeader, sid = null) {
    const sess = this.getSession(sid);
    const outHeaders = { ...sess.customHeaders };
    if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'user-agent')) {
      outHeaders['User-Agent'] = DEFAULT_UA;
    }
    if (this.cookieJar && !Object.keys(outHeaders).some((k) => k.toLowerCase() === 'cookie')) {
      const stored = this.cookieJar.getCookieHeader(targetUrl);
      if (stored) outHeaders['Cookie'] = stored;
    }
    if (rangeHeader) {
      outHeaders['Range'] = rangeHeader;
    }
    return outHeaders;
  }

  probeStream(targetUrl, sid = null, redirectsLeft = 5) {
    return new Promise((resolve) => {
      let parsed;
      try {
        parsed = new URL(targetUrl);
      } catch (_e) {
        return resolve({ isHls: false, contentType: '', finalUrl: targetUrl });
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return resolve({ isHls: false, contentType: '', finalUrl: targetUrl });
      }

      const outHeaders = this._buildHeaders(targetUrl, 'bytes=0-255', sid);
      const isHttps = parsed.protocol === 'https:';
      const mod = isHttps ? https : http;
      const agent = isHttps ? httpsKeepAliveAgent : httpKeepAliveAgent;

      const req = mod.request(
        parsed,
        { method: 'GET', headers: outHeaders, timeout: 10000, agent },
        (res) => {
          if (this.cookieJar && res.headers['set-cookie']) {
            this.cookieJar.storeFromHeaders(targetUrl, res.headers['set-cookie']);
          }
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
            res.resume();
            const nextUrl = new URL(res.headers.location, parsed).toString();
            return resolve(this.probeStream(nextUrl, sid, redirectsLeft - 1));
          }

          const ct = String(res.headers['content-type'] || '').toLowerCase();
          if (ct.includes('mpegurl') || ct.includes('m3u8') || parsed.pathname.toLowerCase().endsWith('.m3u8')) {
            res.destroy();
            return resolve({ isHls: true, contentType: ct, finalUrl: parsed.toString() });
          }

          let headBuf = Buffer.alloc(0);
          res.on('data', (chunk) => {
            headBuf = Buffer.concat([headBuf, chunk]);
            if (headBuf.length >= 32) {
              res.destroy();
            }
          });
          const finish = () => {
            const prefix = headBuf.toString('utf8', 0, Math.min(headBuf.length, 32)).trimStart();
            resolve({
              isHls: prefix.startsWith('#EXTM3U'),
              contentType: ct,
              finalUrl: parsed.toString(),
            });
          };
          res.on('end', finish);
          res.on('close', finish);
        }
      );

      req.on('timeout', () => {
        req.destroy();
        resolve({ isHls: false, contentType: '', finalUrl: targetUrl });
      });
      req.on('error', () => {
        resolve({ isHls: false, contentType: '', finalUrl: targetUrl });
      });
      req.end();
    });
  }

  handleProxyRequest(req, res, targetUrl, proxyPrefix, sid = null, redirectsLeft = 6) {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch (_e) {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Invalid target URL');
      return;
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Unsupported protocol');
      return;
    }

    const sess = this.getSession(sid);
    const outHeaders = this._buildHeaders(targetUrl, req.headers.range, sid);
    const isHttps = parsed.protocol === 'https:';
    const mod = isHttps ? https : http;
    const agent = isHttps ? httpsKeepAliveAgent : httpKeepAliveAgent;

    const upstreamReq = mod.request(
      parsed,
      { method: 'GET', headers: outHeaders, timeout: 25000, agent },
      (upstreamRes) => {
        if (this.cookieJar && upstreamRes.headers['set-cookie']) {
          this.cookieJar.storeFromHeaders(targetUrl, upstreamRes.headers['set-cookie']);
        }

        if (
          upstreamRes.statusCode >= 300 &&
          upstreamRes.statusCode < 400 &&
          upstreamRes.headers.location &&
          redirectsLeft > 0
        ) {
          upstreamRes.resume();
          const nextUrl = new URL(upstreamRes.headers.location, parsed).toString();
          return this.handleProxyRequest(req, res, nextUrl, proxyPrefix, sid, redirectsLeft - 1);
        }

        const ct = String(upstreamRes.headers['content-type'] || '').toLowerCase();
        const isObviousM3u8 =
          ct.includes('mpegurl') ||
          ct.includes('m3u8') ||
          parsed.pathname.toLowerCase().endsWith('.m3u8');

        const sendRewrittenPlaylist = (buf) => {
          const text = buf.toString('utf8');
          const rewritten = rewriteM3u8(
            text,
            parsed.toString(),
            proxyPrefix,
            sess.tokenQuery,
            sess.tokenPatterns
          );
          res.writeHead(upstreamRes.statusCode || 200, {
            'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store',
          });
          res.end(rewritten);
        };

        if (isObviousM3u8) {
          const chunks = [];
          upstreamRes.on('data', (c) => chunks.push(c));
          upstreamRes.on('end', () => sendRewrittenPlaylist(Buffer.concat(chunks)));
          return;
        }

        let decided = false;
        let isPlaylist = false;
        const playlistChunks = [];

        upstreamRes.on('data', (chunk) => {
          if (!decided) {
            decided = true;
            const head = chunk.toString('utf8', 0, Math.min(chunk.length, 32)).trimStart();
            if (head.startsWith('#EXTM3U')) {
              isPlaylist = true;
              playlistChunks.push(chunk);
              return;
            }
            const respHeaders = {
              'Access-Control-Allow-Origin': '*',
              'Cache-Control': 'no-store',
            };
            for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
              if (upstreamRes.headers[h]) respHeaders[h] = upstreamRes.headers[h];
            }
            res.writeHead(upstreamRes.statusCode || 200, respHeaders);
            res.write(chunk);
            return;
          }
          if (isPlaylist) {
            playlistChunks.push(chunk);
          } else {
            res.write(chunk);
          }
        });

        upstreamRes.on('end', () => {
          if (isPlaylist) {
            sendRewrittenPlaylist(Buffer.concat(playlistChunks));
          } else {
            if (!res.headersSent) {
              res.writeHead(upstreamRes.statusCode || 200, {
                'Access-Control-Allow-Origin': '*',
                'Cache-Control': 'no-store',
              });
            }
            res.end();
          }
        });
      }
    );

    upstreamReq.on('timeout', () => upstreamReq.destroy(new Error('Upstream timeout')));
    upstreamReq.on('error', (err) => {
      if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain' });
      res.end('Upstream proxy error: ' + err.message);
    });
    upstreamReq.end();
  }
}

module.exports = { HlsProxyState, rewriteM3u8 };

// ==UserScript==
// @name         NET-Flex Companion
// @namespace    https://net-flex.local/
// @version      1.0.0
// @description  Companion userscript for NET-Flex hosting mode (client-side requests, HLS streaming, no CORS).
// @match        *://*/*
// @run-at       document-start
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  const EXT_VERSION = '1.0.0';
  const AD_TRACKER_HOSTS = [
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
  ];

  let activated = false;
  let activeHlsHeaders = {};

  function isNetFlexPage() {
    return Boolean(document.querySelector('meta[name="netflex-app"][content="1"]'));
  }

  function isAdOrTrackerUrl(urlStr) {
    try {
      const host = new URL(urlStr).hostname.toLowerCase();
      return AD_TRACKER_HOSTS.some((blocked) => host === blocked || host.endsWith('.' + blocked));
    } catch (_e) {
      return false;
    }
  }

  function parseResponseHeaders(rawHeaders) {
    const out = {};
    if (!rawHeaders) return out;
    const lines = String(rawHeaders).split(/\r?\n/);
    for (const line of lines) {
      const idx = line.indexOf(':');
      if (idx <= 0) continue;
      const key = line.slice(0, idx).trim().toLowerCase();
      const val = line.slice(idx + 1).trim();
      out[key] = val;
    }
    return out;
  }

  function sanitizeRequestHeaders(headersObj) {
    const out = {};
    if (!headersObj || typeof headersObj !== 'object') return out;
    for (const [k, v] of Object.entries(headersObj)) {
      if (v === undefined || v === null) continue;
      const lower = k.toLowerCase();
      if (lower === 'host' || lower === 'content-length') continue;
      out[k] = String(v);
    }
    return out;
  }

  function gmRequest({ url, method = 'GET', headers = {}, data = null, responseType = 'text', timeout = 25000 }) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method,
        url,
        headers,
        data,
        responseType,
        timeout,
        onload: (res) => resolve(res),
        onerror: (err) => reject(new Error((err && (err.error || err.statusText)) || 'GM_xmlhttpRequest error')),
        ontimeout: () => reject(new Error('Request timed out')),
      });
    });
  }

  async function handleHttpRequest(payload) {
    const url = payload && payload.url ? String(payload.url) : '';
    if (!url || !/^https?:\/\//i.test(url)) {
      throw new Error('URL non valido');
    }
    if (isAdOrTrackerUrl(url)) {
      return { status: 204, headers: {}, data: '', url, blocked: true };
    }

    const method = String((payload && payload.method) || 'GET').toUpperCase();
    const outHeaders = sanitizeRequestHeaders((payload && payload.headers) || {});
    const serializer = (payload && payload.serializer) || 'urlencoded';
    let bodyToSend = null;

    if (payload && payload.body !== null && payload.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      if (typeof payload.body === 'string') {
        bodyToSend = payload.body;
      } else if (serializer === 'json') {
        bodyToSend = JSON.stringify(payload.body);
        if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'content-type')) {
          outHeaders['Content-Type'] = 'application/json';
        }
      } else {
        bodyToSend = new URLSearchParams(payload.body).toString();
        if (!Object.keys(outHeaders).some((k) => k.toLowerCase() === 'content-type')) {
          outHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
        }
      }
    }

    const res = await gmRequest({
      url,
      method,
      headers: outHeaders,
      data: bodyToSend,
      responseType: 'text',
      timeout: 25000,
    });

    return {
      status: res.status || 0,
      headers: parseResponseHeaders(res.responseHeaders),
      data: typeof res.responseText === 'string' ? res.responseText : String(res.response || ''),
      url: res.finalUrl || url,
    };
  }

  async function handleHlsProbe(payload) {
    const targetUrl = payload && payload.url ? String(payload.url) : '';
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      return { isHls: false, contentType: '', finalUrl: targetUrl };
    }
    const headers = {
      ...sanitizeRequestHeaders(activeHlsHeaders),
      ...sanitizeRequestHeaders((payload && payload.headers) || {}),
      Range: 'bytes=0-255',
    };

    try {
      const res = await gmRequest({
        url: targetUrl,
        method: 'GET',
        headers,
        responseType: 'arraybuffer',
        timeout: 12000,
      });
      const respHeaders = parseResponseHeaders(res.responseHeaders);
      const ct = String(respHeaders['content-type'] || '').toLowerCase();
      const finalUrl = res.finalUrl || targetUrl;
      let pathname = '';
      try {
        pathname = new URL(finalUrl).pathname.toLowerCase();
      } catch (_e) {}

      if (ct.includes('mpegurl') || ct.includes('m3u8') || pathname.endsWith('.m3u8')) {
        return { isHls: true, contentType: ct, finalUrl };
      }
      const buf = res.response instanceof ArrayBuffer ? res.response : new ArrayBuffer(0);
      const prefix = new TextDecoder('utf-8').decode(buf.slice(0, 64)).trimStart();
      return {
        isHls: prefix.startsWith('#EXTM3U'),
        contentType: ct,
        finalUrl,
      };
    } catch (_err) {
      return { isHls: false, contentType: '', finalUrl: targetUrl };
    }
  }

  async function handleHlsFetch(payload) {
    const targetUrl = payload && payload.url ? String(payload.url) : '';
    if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
      throw new Error('URL stream non valido');
    }
    if (isAdOrTrackerUrl(targetUrl)) {
      return { status: 204, url: targetUrl, headers: {}, data: '' };
    }
    const responseType = payload && payload.responseType === 'arraybuffer' ? 'arraybuffer' : 'text';
    const headers = {
      ...sanitizeRequestHeaders(activeHlsHeaders),
      ...sanitizeRequestHeaders((payload && payload.headers) || {}),
    };

    const res = await gmRequest({
      url: targetUrl,
      method: 'GET',
      headers,
      responseType,
      timeout: 30000,
    });

    const data = responseType === 'arraybuffer'
      ? (res.response instanceof ArrayBuffer ? res.response : new ArrayBuffer(0))
      : (typeof res.responseText === 'string' ? res.responseText : String(res.response || ''));

    return {
      status: res.status || 0,
      url: res.finalUrl || targetUrl,
      headers: parseResponseHeaders(res.responseHeaders),
      data,
    };
  }

  async function dispatchAction(action, payload) {
    switch (action) {
      case 'PING':
        return {
          version: EXT_VERSION,
          provider: 'violentmonkey',
          capabilities: ['http', 'hls-fetch', 'img-fetch'],
        };
      case 'HTTP_REQUEST':
        return handleHttpRequest(payload);
      case 'HLS_START':
        activeHlsHeaders = payload && payload.headers && typeof payload.headers === 'object'
          ? { ...payload.headers }
          : {};
        return { sid: 'vm', ok: true };
      case 'HLS_CLEAR':
        activeHlsHeaders = {};
        return { ok: true };
      case 'HLS_PROBE':
        return handleHlsProbe(payload);
      case 'HLS_FETCH':
        return handleHlsFetch(payload);
      case 'IMG_INIT_RULES':
        return { ok: true };
      default:
        throw new Error(`Unknown action: ${action}`);
    }
  }

  function activateBridge() {
    if (activated) return;
    activated = true;

    const pageWindow = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

    pageWindow.addEventListener('message', async (event) => {
      if (event.source !== pageWindow && event.source !== window) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.source !== 'netflex-page' || !msg.id || !msg.action) {
        return;
      }
      try {
        const data = await dispatchAction(msg.action, msg.payload || {});
        pageWindow.postMessage(
          {
            source: 'netflex-ext',
            id: msg.id,
            ok: true,
            data,
          },
          '*'
        );
      } catch (err) {
        pageWindow.postMessage(
          {
            source: 'netflex-ext',
            id: msg.id,
            ok: false,
            error: err && err.message ? err.message : 'Userscript error',
          },
          '*'
        );
      }
    });

    console.info('[NET-Flex Companion] Violentmonkey bridge attivo v' + EXT_VERSION);

    pageWindow.postMessage(
      {
        source: 'netflex-ext',
        type: 'ready',
        version: EXT_VERSION,
        provider: 'violentmonkey',
      },
      '*'
    );
  }

  function checkAndActivate() {
    if (activated) return true;
    if (isNetFlexPage()) {
      activateBridge();
      return true;
    }
    return false;
  }

  if (!checkAndActivate()) {
    const observer = new MutationObserver(() => {
      if (checkAndActivate()) {
        observer.disconnect();
      }
    });
    const root = document.documentElement || document;
    observer.observe(root, { childList: true, subtree: true });
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        checkAndActivate();
        observer.disconnect();
      },
      { once: true }
    );
  }
})();

const extApi = typeof browser !== 'undefined' ? browser : chrome;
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

const FORBIDDEN_FETCH_HEADERS = new Set(['referer', 'origin', 'user-agent', 'cookie']);

function isAdOrTrackerHost(hostname) {
  if (!hostname) return false;
  const host = hostname.toLowerCase();
  return AD_TRACKER_HOSTS.some((blocked) => host === blocked || host.endsWith('.' + blocked));
}

function isAdOrTrackerUrl(urlStr) {
  try {
    return isAdOrTrackerHost(new URL(urlStr).hostname);
  } catch (_e) {
    return false;
  }
}

function getTabRuleIds(tabId) {
  const safeTab = Math.abs(Number(tabId) || 0) % 50000;
  const base = 10000 + safeTab * 10;
  return {
    hlsHeaders: base + 1,
    hlsBlock: base + 2,
    imgReferer: base + 3,
    imgBlock: base + 4,
  };
}

function updateSessionRules(options) {
  if (typeof browser !== 'undefined' && browser.declarativeNetRequest) {
    return browser.declarativeNetRequest.updateSessionRules(options);
  }
  return new Promise((resolve, reject) => {
    extApi.declarativeNetRequest.updateSessionRules(options, () => {
      const err = extApi.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve();
    });
  });
}

async function clearHlsRules(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  const ids = getTabRuleIds(tabId);
  await updateSessionRules({ removeRuleIds: [ids.hlsHeaders, ids.hlsBlock] }).catch(() => {});
}

async function clearAllTabRules(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) return;
  const ids = getTabRuleIds(tabId);
  await updateSessionRules({
    removeRuleIds: [ids.hlsHeaders, ids.hlsBlock, ids.imgReferer, ids.imgBlock],
  }).catch(() => {});
}

function buildRequestHeaderMods(headersObj) {
  const mods = [];
  if (!headersObj || typeof headersObj !== 'object') return mods;
  for (const [key, val] of Object.entries(headersObj)) {
    if (val === undefined || val === null || val === '') continue;
    const lower = key.toLowerCase();
    if (lower === 'host' || lower === 'content-length') continue;
    if (FORBIDDEN_FETCH_HEADERS.has(lower)) {
      mods.push({ header: key, operation: 'set', value: String(val) });
    }
  }
  return mods;
}

function splitHeadersForFetch(headersObj) {
  const safeHeaders = {};
  const dnrHeaders = {};
  if (!headersObj || typeof headersObj !== 'object') {
    return { safeHeaders, dnrHeaders };
  }
  for (const [key, val] of Object.entries(headersObj)) {
    if (val === undefined || val === null) continue;
    const lower = key.toLowerCase();
    if (lower === 'host' || lower === 'content-length') continue;
    if (FORBIDDEN_FETCH_HEADERS.has(lower)) {
      dnrHeaders[key] = String(val);
    } else {
      safeHeaders[key] = String(val);
    }
  }
  return { safeHeaders, dnrHeaders };
}

async function allocateTempRuleId() {
  const min = 600000;
  const max = 999999;
  const rand = min + Math.floor(Math.random() * (max - min));
  return rand;
}

async function withTempDnrHeaders(targetUrl, dnrHeaders, fn) {
  const mods = buildRequestHeaderMods(dnrHeaders);
  if (mods.length === 0) {
    return fn();
  }
  const ruleId = await allocateTempRuleId();
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_e) {
    return fn();
  }
  const urlFilter = `${parsed.protocol}//${parsed.host}/*`;
  await updateSessionRules({
    removeRuleIds: [ruleId],
    addRules: [
      {
        id: ruleId,
        priority: 10,
        action: {
          type: 'modifyHeaders',
          requestHeaders: mods,
        },
        condition: {
          urlFilter,
          resourceTypes: ['xmlhttprequest', 'other'],
        },
      },
    ],
  });
  try {
    return await fn();
  } finally {
    await updateSessionRules({ removeRuleIds: [ruleId] }).catch(() => {});
  }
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
  const { safeHeaders, dnrHeaders } = splitHeadersForFetch((payload && payload.headers) || {});
  const serializer = (payload && payload.serializer) || 'urlencoded';
  let bodyToSend = null;

  if (payload && payload.body !== null && payload.body !== undefined && method !== 'GET' && method !== 'HEAD') {
    if (typeof payload.body === 'string') {
      bodyToSend = payload.body;
    } else if (serializer === 'json') {
      bodyToSend = JSON.stringify(payload.body);
      if (!Object.keys(safeHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        safeHeaders['Content-Type'] = 'application/json';
      }
    } else {
      bodyToSend = new URLSearchParams(payload.body).toString();
      if (!Object.keys(safeHeaders).some((k) => k.toLowerCase() === 'content-type')) {
        safeHeaders['Content-Type'] = 'application/x-www-form-urlencoded';
      }
    }
  }

  return withTempDnrHeaders(url, dnrHeaders, async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch(url, {
        method,
        headers: safeHeaders,
        body: bodyToSend,
        redirect: 'follow',
        signal: controller.signal,
      });
      const text = await res.text();
      const outHeaders = {};
      res.headers.forEach((v, k) => {
        outHeaders[k] = v;
      });
      return {
        status: res.status,
        headers: outHeaders,
        data: text,
        url: res.url || url,
      };
    } finally {
      clearTimeout(timer);
    }
  });
}

async function handleHlsStart(payload, senderTabId) {
  if (!Number.isInteger(senderTabId) || senderTabId < 0) {
    throw new Error('Tab non valido per HLS_START');
  }
  const ids = getTabRuleIds(senderTabId);
  await clearHlsRules(senderTabId);

  const reqMods = buildRequestHeaderMods((payload && payload.headers) || {});
  const addRules = [
    {
      id: ids.hlsHeaders,
      priority: 5,
      action: {
        type: 'modifyHeaders',
        ...(reqMods.length > 0 ? { requestHeaders: reqMods } : {}),
        responseHeaders: [
          { header: 'Access-Control-Allow-Origin', operation: 'set', value: '*' },
          { header: 'Access-Control-Allow-Headers', operation: 'set', value: '*' },
          { header: 'Access-Control-Allow-Methods', operation: 'set', value: 'GET, HEAD, OPTIONS' },
        ],
      },
      condition: {
        tabIds: [senderTabId],
        resourceTypes: ['xmlhttprequest', 'media', 'other'],
      },
    },
    {
      id: ids.hlsBlock,
      priority: 20,
      action: { type: 'block' },
      condition: {
        tabIds: [senderTabId],
        requestDomains: AD_TRACKER_HOSTS,
        resourceTypes: ['xmlhttprequest', 'media', 'other'],
      },
    },
  ];

  await updateSessionRules({ addRules });
  return { sid: `ext-${senderTabId}`, ok: true };
}

async function handleHlsProbe(payload) {
  const targetUrl = payload && payload.url ? String(payload.url) : '';
  if (!targetUrl || !/^https?:\/\//i.test(targetUrl)) {
    return { isHls: false, contentType: '', finalUrl: targetUrl };
  }
  const { safeHeaders, dnrHeaders } = splitHeadersForFetch((payload && payload.headers) || {});
  safeHeaders.Range = 'bytes=0-255';

  try {
    return await withTempDnrHeaders(targetUrl, dnrHeaders, async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(targetUrl, {
          method: 'GET',
          headers: safeHeaders,
          redirect: 'follow',
          signal: controller.signal,
        });
        const ct = String(res.headers.get('content-type') || '').toLowerCase();
        const finalUrl = res.url || targetUrl;
        let pathname = '';
        try {
          pathname = new URL(finalUrl).pathname.toLowerCase();
        } catch (_e) {}
        if (ct.includes('mpegurl') || ct.includes('m3u8') || pathname.endsWith('.m3u8')) {
          return { isHls: true, contentType: ct, finalUrl };
        }
        const buf = await res.arrayBuffer();
        const prefix = new TextDecoder('utf-8').decode(buf.slice(0, 64)).trimStart();
        return {
          isHls: prefix.startsWith('#EXTM3U'),
          contentType: ct,
          finalUrl,
        };
      } finally {
        clearTimeout(timer);
      }
    });
  } catch (_err) {
    return { isHls: false, contentType: '', finalUrl: targetUrl };
  }
}

async function handleInitImgRules(senderTabId) {
  if (!Number.isInteger(senderTabId) || senderTabId < 0) return { ok: false };
  const ids = getTabRuleIds(senderTabId);
  await updateSessionRules({
    removeRuleIds: [ids.imgReferer, ids.imgBlock],
    addRules: [
      {
        id: ids.imgReferer,
        priority: 4,
        action: {
          type: 'modifyHeaders',
          requestHeaders: [{ header: 'Referer', operation: 'remove' }],
        },
        condition: {
          tabIds: [senderTabId],
          resourceTypes: ['image'],
        },
      },
      {
        id: ids.imgBlock,
        priority: 20,
        action: { type: 'block' },
        condition: {
          tabIds: [senderTabId],
          requestDomains: AD_TRACKER_HOSTS,
          resourceTypes: ['image'],
        },
      },
    ],
  });
  return { ok: true };
}

extApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    const action = message && message.action;
    const payload = (message && message.payload) || {};
    const tabId = sender && sender.tab ? sender.tab.id : -1;

    switch (action) {
      case 'PING':
        sendResponse({
          ok: true,
          data: { version: EXT_VERSION, capabilities: ['http', 'hls-rules', 'img-rules'] },
        });
        return;
      case 'HTTP_REQUEST':
        sendResponse({ ok: true, data: await handleHttpRequest(payload) });
        return;
      case 'HLS_START':
        sendResponse({ ok: true, data: await handleHlsStart(payload, tabId) });
        return;
      case 'HLS_CLEAR':
        await clearHlsRules(tabId);
        sendResponse({ ok: true, data: { ok: true } });
        return;
      case 'HLS_PROBE':
        sendResponse({ ok: true, data: await handleHlsProbe(payload) });
        return;
      case 'IMG_INIT_RULES':
        sendResponse({ ok: true, data: await handleInitImgRules(tabId) });
        return;
      default:
        sendResponse({ ok: false, error: `Unknown action: ${action}` });
    }
  })().catch((err) => {
    sendResponse({ ok: false, error: err && err.message ? err.message : 'Extension error' });
  });
  return true;
});

if (extApi.tabs && extApi.tabs.onRemoved) {
  extApi.tabs.onRemoved.addListener((tabId) => {
    clearAllTabRules(tabId).catch(() => {});
  });
}

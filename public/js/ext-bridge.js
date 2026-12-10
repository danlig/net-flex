let reqSeq = 0;
const pendingRequests = new Map();
const readyListeners = new Set();
let listenerInstalled = false;

function ensureListener() {
  if (listenerInstalled || typeof window === 'undefined') return;
  listenerInstalled = true;

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object' || msg.source !== 'netflex-ext') return;

    if (msg.type === 'ready') {
      for (const cb of readyListeners) {
        try {
          cb(msg);
        } catch (_e) {}
      }
      return;
    }

    if (msg.id && pendingRequests.has(msg.id)) {
      const entry = pendingRequests.get(msg.id);
      pendingRequests.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        entry.reject(new Error(msg.error || 'Errore estensione NET-Flex'));
      }
    }
  });
}

function sendExtMessage(action, payload = {}, timeoutMs = 20000) {
  ensureListener();
  return new Promise((resolve, reject) => {
    const id = `nf_${Date.now()}_${++reqSeq}`;
    const timer = setTimeout(() => {
      pendingRequests.delete(id);
      reject(new Error(`Timeout estensione (${action})`));
    }, timeoutMs);

    pendingRequests.set(id, { resolve, reject, timer });
    window.postMessage(
      {
        source: 'netflex-page',
        id,
        action,
        payload,
      },
      '*'
    );
  });
}

export function compareVersions(a = '0.0.0', b = '0.0.0') {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function onExtensionReady(callback) {
  ensureListener();
  if (typeof callback === 'function') {
    readyListeners.add(callback);
  }
  return () => readyListeners.delete(callback);
}

export async function pingExtension(timeoutMs = 1500) {
  return sendExtMessage('PING', {}, timeoutMs);
}

export async function extHttp(payload) {
  return sendExtMessage('HTTP_REQUEST', payload, 25000);
}

export async function extHlsStart(headers = {}) {
  return sendExtMessage('HLS_START', { headers }, 8000);
}

export async function extHlsClear() {
  return sendExtMessage('HLS_CLEAR', {}, 5000);
}

export async function extHlsProbe(url, headers = {}) {
  return sendExtMessage('HLS_PROBE', { url, headers }, 12000);
}

export async function extHlsFetch(url, options = {}) {
  return sendExtMessage(
    'HLS_FETCH',
    {
      url,
      responseType: options.responseType || 'text',
      headers: options.headers || {},
    },
    30000
  );
}

export async function extInitImgRules() {
  return sendExtMessage('IMG_INIT_RULES', {}, 5000);
}

export async function extOpenVlc({ url, title, headers } = {}) {
  return sendExtMessage('OPEN_VLC', { url, title, headers }, 6000);
}

export async function extLanProxyStatus() {
  return sendExtMessage('LAN_PROXY_STATUS', {}, 5000);
}

export async function extLanProxyStart(plugins = [], state = null) {
  return sendExtMessage('LAN_PROXY_START', { plugins, state }, 8000);
}

export async function extLanProxySyncConfig(plugins = [], state = null) {
  return sendExtMessage('LAN_PROXY_SYNC_CONFIG', { plugins, state }, 5000);
}

export async function extLanProxyStop() {
  return sendExtMessage('LAN_PROXY_STOP', {}, 8000);
}

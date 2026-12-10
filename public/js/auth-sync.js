import {
  deriveVaultKey,
  exportVaultKeyJwk,
  importVaultKeyJwk,
  encryptVault,
  decryptVault,
  generateSaltBase64,
} from './crypto-vault.js';

const AUTH_STORAGE_KEY = 'netflex_auth_session_v1';
const DEVICE_ID_KEY = 'netflex_device_id_v1';

let sessionToken = '';
let currentUser = null;
let vaultKey = null;
let vaultSalt = '';
let lastVaultUpdatedAt = 0;

let ws = null;
let wsReconnectTimer = null;
let wsBackoffMs = 1500;
let wsHandlers = {
  onNodesUpdate: null,
  onCmdLanStart: null,
  onCmdLanStop: null,
  onLanReady: null,
  onLanError: null,
  onVaultUpdated: null,
};
let latestNodes = [];
let pushVaultTimer = null;
let lastProxyState = {
  canProxy: false,
  proxyRunning: false,
  lanUrls: [],
  lanToken: '',
};

export function getDeviceId() {
  try {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch (_e) {
    return `dev_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function detectDeviceMeta() {
  const ua = navigator.userAgent || '';
  if (ua.includes('Electron')) return { platform: 'desktop', deviceName: 'NET-Flex Desktop' };
  if (ua.includes('NETFlexAndroid')) return { platform: 'android', deviceName: 'NET-Flex Android' };
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1)) {
    return { platform: 'ipad', deviceName: 'iPad Safari' };
  }
  if (/iPhone/i.test(ua)) return { platform: 'iphone', deviceName: 'iPhone' };
  if (/Android/i.test(ua)) return { platform: 'android-web', deviceName: 'Android Browser' };
  return { platform: 'web', deviceName: 'Browser Desktop' };
}

function saveSessionStorage(token, user, keyJwk) {
  try {
    localStorage.setItem(
      AUTH_STORAGE_KEY,
      JSON.stringify({ token, user, keyJwk, savedAt: Date.now() })
    );
  } catch (_e) {}
}

export function clearAuthSession() {
  sessionToken = '';
  currentUser = null;
  vaultKey = null;
  vaultSalt = '';
  lastVaultUpdatedAt = 0;
  latestNodes = [];
  disconnectSyncHub();
  try {
    localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch (_e) {}
}

export function getAuthToken() {
  return sessionToken;
}

export function getCurrentUser() {
  return currentUser ? { ...currentUser } : null;
}

export function isAuthenticated() {
  return Boolean(sessionToken && currentUser);
}

export function getLatestLanNodes() {
  return [...latestNodes];
}

async function authFetchJson(url, options = {}) {
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }
  const res = await fetch(url, { ...options, headers, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && sessionToken && !url.includes('/api/auth/login')) {
      clearAuthSession();
    }
    const err = new Error((data && data.error) || `Errore HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

export async function restoreAuthSession() {
  let stored = null;
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    if (raw) stored = JSON.parse(raw);
  } catch (_e) {}

  if (!stored || !stored.token) return false;
  sessionToken = stored.token;

  try {
    const res = await authFetchJson('/api/auth/me', { method: 'GET' });
    if (res && res.ok && res.user) {
      currentUser = res.user;
      vaultSalt = res.user.vaultSalt || '';
      if (stored.keyJwk) {
        try {
          vaultKey = await importVaultKeyJwk(stored.keyJwk);
        } catch (_e) {
          vaultKey = null;
        }
      }
      return true;
    }
  } catch (_err) {
    clearAuthSession();
  }
  return false;
}

export async function registerAccount(username, password) {
  return authFetchJson('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

export async function loginAccount(username, password) {
  const meta = detectDeviceMeta();
  const res = await authFetchJson('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({
      username,
      password,
      deviceName: meta.deviceName,
      platform: meta.platform,
    }),
  });
  sessionToken = res.token;
  currentUser = res.user;
  vaultSalt = (res.user && res.user.vaultSalt) || generateSaltBase64(16);
  vaultKey = await deriveVaultKey(password, vaultSalt);
  const keyJwk = await exportVaultKeyJwk(vaultKey);
  saveSessionStorage(sessionToken, currentUser, keyJwk);
  return res.user;
}

export async function logoutAccount() {
  try {
    if (sessionToken) {
      await authFetchJson('/api/auth/logout', { method: 'POST', body: '{}' });
    }
  } catch (_e) {}
  clearAuthSession();
}

export async function changeAccountPassword(currentPassword, newPassword, currentStateObj) {
  const newVaultSalt = generateSaltBase64(16);
  const newKey = await deriveVaultKey(newPassword, newVaultSalt);
  const payload = { currentPassword, newPassword };

  if (currentStateObj) {
    const { encryptedVault, vaultIv } = await encryptVault(currentStateObj, newKey);
    payload.encryptedVault = encryptedVault;
    payload.vaultSalt = newVaultSalt;
    payload.vaultIv = vaultIv;
  }

  await authFetchJson('/api/auth/change-password', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  vaultKey = newKey;
  vaultSalt = newVaultSalt;
  if (currentUser) currentUser.vaultSalt = newVaultSalt;
  const keyJwk = await exportVaultKeyJwk(newKey);
  saveSessionStorage(sessionToken, currentUser, keyJwk);
  return true;
}

export async function pullEncryptedVault() {
  if (!isAuthenticated() || !vaultKey) return null;
  const res = await authFetchJson('/api/vault', { method: 'GET' });
  if (!res || !res.encryptedVault || !res.vaultIv) {
    return null;
  }
  if (res.updatedAt && res.updatedAt <= lastVaultUpdatedAt) {
    return null;
  }
  const decrypted = await decryptVault(res.encryptedVault, res.vaultIv, vaultKey);
  lastVaultUpdatedAt = res.updatedAt || Date.now();
  return decrypted;
}

export async function pushEncryptedVaultNow(stateObj) {
  if (!isAuthenticated() || !vaultKey || !stateObj) return;
  const salt = vaultSalt || generateSaltBase64(16);
  vaultSalt = salt;
  const { encryptedVault, vaultIv } = await encryptVault(stateObj, vaultKey);
  const res = await authFetchJson('/api/vault', {
    method: 'PUT',
    body: JSON.stringify({
      encryptedVault,
      vaultSalt: salt,
      vaultIv,
      deviceId: getDeviceId(),
    }),
  });
  if (res && res.updatedAt) {
    lastVaultUpdatedAt = res.updatedAt;
  }
}

export function schedulePushEncryptedVault(getStateFn, delayMs = 900) {
  if (!isAuthenticated() || !vaultKey) return;
  if (pushVaultTimer) clearTimeout(pushVaultTimer);
  pushVaultTimer = setTimeout(async () => {
    pushVaultTimer = null;
    try {
      const stateObj = await getStateFn();
      await pushEncryptedVaultNow(stateObj);
    } catch (_e) {}
  }, delayMs);
}

// --- Super-Admin API ---
export const adminApi = {
  listUsers: () => authFetchJson('/api/admin/users', { method: 'GET' }),
  approveUser: (userId) =>
    authFetchJson('/api/admin/users/approve', { method: 'POST', body: JSON.stringify({ userId }) }),
  disableUser: (userId) =>
    authFetchJson('/api/admin/users/disable', { method: 'POST', body: JSON.stringify({ userId }) }),
  revokeSessions: (userId) =>
    authFetchJson('/api/admin/users/revoke-sessions', { method: 'POST', body: JSON.stringify({ userId }) }),
  deleteUser: (userId) =>
    authFetchJson('/api/admin/users/delete', { method: 'POST', body: JSON.stringify({ userId }) }),
};

// --- Durable Object WebSocket Sync Hub ---
export function setSyncHandlers(handlers = {}) {
  wsHandlers = { ...wsHandlers, ...handlers };
}

export function sendHubMessage(obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
      return true;
    } catch (_e) {}
  }
  return false;
}

export function reportProxyStateToHub({ canProxy, proxyRunning, lanUrls, lanToken, requesterDeviceId = '' }) {
  lastProxyState = {
    canProxy: canProxy !== undefined ? Boolean(canProxy) : lastProxyState.canProxy,
    proxyRunning: Boolean(proxyRunning),
    lanUrls: Array.isArray(lanUrls) ? lanUrls : [],
    lanToken: lanToken || '',
  };
  return sendHubMessage({
    type: 'proxy_state',
    canProxy: lastProxyState.canProxy,
    proxyRunning: lastProxyState.proxyRunning,
    lanUrls: lastProxyState.lanUrls,
    lanToken: lastProxyState.lanToken,
    requesterDeviceId,
  });
}

export async function fetchLanNodesHttp() {
  if (!isAuthenticated()) return [];
  try {
    const res = await authFetchJson('/api/lan/nodes', { method: 'GET' });
    latestNodes = Array.isArray(res && res.nodes) ? res.nodes : [];
    if (typeof wsHandlers.onNodesUpdate === 'function') {
      wsHandlers.onNodesUpdate(latestNodes);
    }
    return latestNodes;
  } catch (_e) {
    return latestNodes;
  }
}

export function requestRemoteLanStart(targetDeviceId) {
  return sendHubMessage({
    type: 'request_lan_start',
    targetDeviceId,
  });
}

export function disconnectSyncHub() {
  if (wsReconnectTimer) {
    clearTimeout(wsReconnectTimer);
    wsReconnectTimer = null;
  }
  if (ws) {
    try {
      ws.onclose = null;
      ws.close();
    } catch (_e) {}
    ws = null;
  }
}

export function connectSyncHub({ canProxy = false } = {}) {
  if (!isAuthenticated()) return;
  if (canProxy) lastProxyState.canProxy = true;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    if (ws.readyState === WebSocket.OPEN && lastProxyState.canProxy) {
      reportProxyStateToHub(lastProxyState);
    }
    return;
  }

  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const meta = detectDeviceMeta();
  const deviceId = getDeviceId();
  const qs = new URLSearchParams({
    token: sessionToken,
    deviceId,
    deviceName: meta.deviceName,
    platform: meta.platform,
    canProxy: lastProxyState.canProxy ? '1' : '0',
  });
  const wsUrl = `${proto}//${window.location.host}/ws/sync?${qs.toString()}`;

  try {
    ws = new WebSocket(wsUrl);
  } catch (_err) {
    return;
  }

  ws.onopen = () => {
    wsBackoffMs = 1500;
    if (lastProxyState.canProxy) {
      reportProxyStateToHub(lastProxyState);
    }
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch (_e) {
      return;
    }
    if (!msg || !msg.type) return;

    if (msg.type === 'nodes_update') {
      latestNodes = Array.isArray(msg.nodes) ? msg.nodes : [];
      if (typeof wsHandlers.onNodesUpdate === 'function') {
        wsHandlers.onNodesUpdate(latestNodes);
      }
      return;
    }

    if (msg.type === 'cmd_lan_start' && typeof wsHandlers.onCmdLanStart === 'function') {
      wsHandlers.onCmdLanStart(msg.requesterDeviceId || '');
      return;
    }

    if (msg.type === 'cmd_lan_stop' && typeof wsHandlers.onCmdLanStop === 'function') {
      wsHandlers.onCmdLanStop();
      return;
    }

    if (msg.type === 'lan_ready' && typeof wsHandlers.onLanReady === 'function') {
      wsHandlers.onLanReady(msg);
      return;
    }

    if (msg.type === 'lan_error' && typeof wsHandlers.onLanError === 'function') {
      wsHandlers.onLanError(msg.error || 'Errore connessione LAN');
      return;
    }

    if (msg.type === 'vault_updated' && msg.senderDeviceId !== getDeviceId()) {
      if (typeof wsHandlers.onVaultUpdated === 'function') {
        wsHandlers.onVaultUpdated(msg.updatedAt || 0);
      }
    }
  };

  ws.onclose = () => {
    ws = null;
    if (!isAuthenticated()) return;
    wsReconnectTimer = setTimeout(() => {
      wsReconnectTimer = null;
      connectSyncHub({ canProxy });
    }, wsBackoffMs);
    wsBackoffMs = Math.min(15000, wsBackoffMs * 1.5);
  };

  ws.onerror = () => {
    try { ws && ws.close(); } catch (_e) {}
  };
}

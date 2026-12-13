import {
  deriveVaultKey,
  exportVaultKeyJwk,
  importVaultKeyJwk,
  encryptVault,
  decryptVault,
  generateSaltBase64,
} from './crypto-vault.js';

const LEGACY_AUTH_STORAGE_KEY = 'netflex_auth_session_v1';
const AUTH_ACCOUNTS_STORAGE_KEY = 'netflex_auth_accounts_v2';
const DEVICE_ID_KEY = 'netflex_device_id_v1';

let sessionToken = '';
let currentUser = null;
let activeAccountKey = '';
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

function getStorage() {
  try {
    return globalThis.localStorage || null;
  } catch (_e) {
    return null;
  }
}

export function getDeviceId() {
  const ls = getStorage();
  try {
    let id = ls ? ls.getItem(DEVICE_ID_KEY) : '';
    if (!id) {
      id = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      if (ls) ls.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  } catch (_e) {
    return `dev_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function detectDeviceMeta() {
  const nav = typeof navigator !== 'undefined' ? navigator : {};
  const ua = nav.userAgent || '';
  if (ua.includes('Electron')) return { platform: 'desktop', deviceName: 'NET-Flex Desktop' };
  if (ua.includes('NETFlexAndroid')) return { platform: 'android', deviceName: 'NET-Flex Android' };
  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && (nav.maxTouchPoints || 0) > 1)) {
    return { platform: 'ipad', deviceName: 'iPad Safari' };
  }
  if (/iPhone/i.test(ua)) return { platform: 'iphone', deviceName: 'iPhone' };
  if (/Android/i.test(ua)) return { platform: 'android-web', deviceName: 'Android Browser' };
  return { platform: 'web', deviceName: 'Browser Desktop' };
}

function accountKeyForUser(user) {
  if (user && user.id != null && user.id !== '') {
    return String(user.id);
  }
  return String((user && user.username) || '').trim().toLowerCase();
}

function sanitizeRegistry(raw) {
  const out = { activeAccountKey: '', accounts: {} };
  if (!raw || typeof raw !== 'object') return out;
  out.activeAccountKey = typeof raw.activeAccountKey === 'string' ? raw.activeAccountKey : '';
  const src = raw.accounts && typeof raw.accounts === 'object' ? raw.accounts : {};
  for (const [key, entry] of Object.entries(src)) {
    if (!entry || typeof entry !== 'object' || !entry.user || !entry.user.username) continue;
    const status = entry.status === 'connected' && entry.token ? 'connected' : 'signed_out';
    out.accounts[key] = {
      key,
      user: { ...entry.user },
      token: status === 'connected' ? String(entry.token) : '',
      keyJwk: status === 'connected' && entry.keyJwk ? entry.keyJwk : null,
      status,
      savedAt: Number(entry.savedAt) || Date.now(),
      lastUsedAt: Number(entry.lastUsedAt) || Number(entry.savedAt) || Date.now(),
    };
  }
  if (out.activeAccountKey && !out.accounts[out.activeAccountKey]) {
    out.activeAccountKey = '';
  }
  return out;
}

function saveAccountRegistry(reg) {
  const ls = getStorage();
  if (!ls) return;
  try {
    ls.setItem(AUTH_ACCOUNTS_STORAGE_KEY, JSON.stringify(reg));
  } catch (_e) {}
}

function loadAccountRegistry() {
  const ls = getStorage();
  if (!ls) return { activeAccountKey: '', accounts: {} };
  try {
    const raw = ls.getItem(AUTH_ACCOUNTS_STORAGE_KEY);
    if (raw) {
      return sanitizeRegistry(JSON.parse(raw));
    }
  } catch (_e) {}

  // Migrate legacy single-session key if present
  try {
    const legacyRaw = ls.getItem(LEGACY_AUTH_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      if (legacy && legacy.token && legacy.user && legacy.user.username) {
        const key = accountKeyForUser(legacy.user);
        const now = Number(legacy.savedAt) || Date.now();
        const reg = {
          activeAccountKey: key,
          accounts: {
            [key]: {
              key,
              user: { ...legacy.user },
              token: String(legacy.token),
              keyJwk: legacy.keyJwk || null,
              status: 'connected',
              savedAt: now,
              lastUsedAt: now,
            },
          },
        };
        saveAccountRegistry(reg);
        ls.removeItem(LEGACY_AUTH_STORAGE_KEY);
        return reg;
      }
      ls.removeItem(LEGACY_AUTH_STORAGE_KEY);
    }
  } catch (_e) {}

  return { activeAccountKey: '', accounts: {} };
}

function upsertAccountInRegistry(reg, { user, token, keyJwk, status }) {
  const key = accountKeyForUser(user);
  const unameLower = String((user && user.username) || '').trim().toLowerCase();
  for (const [existingKey, existingEntry] of Object.entries(reg.accounts)) {
    const existingUname = String((existingEntry.user && existingEntry.user.username) || '').trim().toLowerCase();
    if (existingKey !== key && unameLower && existingUname === unameLower) {
      delete reg.accounts[existingKey];
      if (reg.activeAccountKey === existingKey) reg.activeAccountKey = key;
    }
  }
  const prev = reg.accounts[key];
  const now = Date.now();
  const isConnected = status === 'connected' && Boolean(token);
  reg.accounts[key] = {
    key,
    user: { ...user },
    token: isConnected ? String(token) : '',
    keyJwk: isConnected && keyJwk ? keyJwk : null,
    status: isConnected ? 'connected' : 'signed_out',
    savedAt: (prev && prev.savedAt) || now,
    lastUsedAt: now,
  };
  return key;
}

export function cancelPendingVaultPush() {
  if (pushVaultTimer) {
    clearTimeout(pushVaultTimer);
    pushVaultTimer = null;
  }
}

function clearActiveMemorySession() {
  cancelPendingVaultPush();
  sessionToken = '';
  currentUser = null;
  activeAccountKey = '';
  vaultKey = null;
  vaultSalt = '';
  lastVaultUpdatedAt = 0;
  latestNodes = [];
  disconnectSyncHub();
}

export function clearAuthSession() {
  const reg = loadAccountRegistry();
  const targetKey = activeAccountKey || reg.activeAccountKey;
  if (targetKey && reg.accounts[targetKey]) {
    reg.accounts[targetKey] = {
      ...reg.accounts[targetKey],
      token: '',
      keyJwk: null,
      status: 'signed_out',
    };
  }
  if (reg.activeAccountKey === targetKey) {
    reg.activeAccountKey = '';
  }
  saveAccountRegistry(reg);
  clearActiveMemorySession();
}

export function getAuthToken() {
  return sessionToken;
}

export function getActiveAccountKey() {
  return activeAccountKey;
}

export function getCurrentUser() {
  return currentUser ? { ...currentUser } : null;
}

export function isAuthenticated() {
  return Boolean(sessionToken && currentUser);
}

export function getSavedAccounts() {
  const reg = loadAccountRegistry();
  const currentKey = activeAccountKey || reg.activeAccountKey;
  const list = Object.values(reg.accounts).map((entry) => ({
    key: entry.key,
    user: { ...entry.user },
    connected: Boolean(entry.token && entry.status === 'connected'),
    isActive: Boolean(entry.key === currentKey && isAuthenticated()),
    savedAt: entry.savedAt,
    lastUsedAt: entry.lastUsedAt,
  }));
  list.sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (a.connected !== b.connected) return a.connected ? -1 : 1;
    return (b.lastUsedAt || 0) - (a.lastUsedAt || 0);
  });
  return list;
}

export function getLatestLanNodes() {
  return [...latestNodes];
}

async function fetchJsonWithToken(url, options = {}, tokenOverride = undefined) {
  const tokenToUse = tokenOverride !== undefined ? tokenOverride : sessionToken;
  const headers = {
    'Content-Type': 'application/json',
    ...(options.headers || {}),
  };
  if (tokenToUse) {
    headers.Authorization = `Bearer ${tokenToUse}`;
  }
  const res = await fetch(url, { ...options, headers, cache: 'no-store' });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (
      res.status === 401 &&
      tokenOverride === undefined &&
      sessionToken &&
      !url.includes('/api/auth/login')
    ) {
      clearAuthSession();
    }
    const err = new Error((data && data.error) || `Errore HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function authFetchJson(url, options = {}) {
  return fetchJsonWithToken(url, options, undefined);
}

export async function restoreAuthSession() {
  const reg = loadAccountRegistry();
  const key = reg.activeAccountKey;
  if (!key) {
    clearActiveMemorySession();
    return false;
  }
  const entry = reg.accounts[key];
  if (!entry || !entry.token || entry.status !== 'connected') {
    reg.activeAccountKey = '';
    saveAccountRegistry(reg);
    clearActiveMemorySession();
    return false;
  }

  try {
    const res = await fetchJsonWithToken('/api/auth/me', { method: 'GET' }, entry.token);
    if (res && res.ok && res.user) {
      sessionToken = entry.token;
      currentUser = res.user;
      activeAccountKey = key;
      vaultSalt = res.user.vaultSalt || '';
      if (entry.keyJwk) {
        try {
          vaultKey = await importVaultKeyJwk(entry.keyJwk);
        } catch (_e) {
          vaultKey = null;
        }
      } else {
        vaultKey = null;
      }
      entry.user = { ...res.user };
      entry.lastUsedAt = Date.now();
      saveAccountRegistry(reg);
      return true;
    }
  } catch (err) {
    if (err && (err.status === 401 || err.status === 403)) {
      reg.accounts[key] = {
        ...entry,
        token: '',
        keyJwk: null,
        status: 'signed_out',
      };
      reg.activeAccountKey = '';
      saveAccountRegistry(reg);
      clearActiveMemorySession();
      return false;
    }
  }
  return false;
}

export async function registerAccount(username, password) {
  return fetchJsonWithToken(
    '/api/auth/register',
    {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    },
    ''
  );
}

export async function loginAccount(username, password) {
  const meta = detectDeviceMeta();
  const res = await fetchJsonWithToken(
    '/api/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({
        username,
        password,
        deviceName: meta.deviceName,
        platform: meta.platform,
      }),
    },
    ''
  );

  const nextSalt = (res.user && res.user.vaultSalt) || generateSaltBase64(16);
  const nextVaultKey = await deriveVaultKey(password, nextSalt);
  const keyJwk = await exportVaultKeyJwk(nextVaultKey);

  clearActiveMemorySession();

  const reg = loadAccountRegistry();
  const key = upsertAccountInRegistry(reg, {
    user: res.user,
    token: res.token,
    keyJwk,
    status: 'connected',
  });
  reg.activeAccountKey = key;
  saveAccountRegistry(reg);

  sessionToken = res.token;
  currentUser = res.user;
  activeAccountKey = key;
  vaultSalt = nextSalt;
  vaultKey = nextVaultKey;
  return res.user;
}

export async function switchAccount(targetKey) {
  const reg = loadAccountRegistry();
  const entry = reg.accounts[targetKey];
  if (!entry) {
    throw new Error('Account non trovato.');
  }
  if (!entry.token || entry.status !== 'connected') {
    const err = new Error('Account disconnesso: inserisci la password per accedere.');
    err.code = 'ACCOUNT_SIGNED_OUT';
    err.username = (entry.user && entry.user.username) || '';
    throw err;
  }

  let res;
  try {
    res = await fetchJsonWithToken('/api/auth/me', { method: 'GET' }, entry.token);
  } catch (err) {
    if (err && (err.status === 401 || err.status === 403)) {
      reg.accounts[targetKey] = {
        ...entry,
        token: '',
        keyJwk: null,
        status: 'signed_out',
      };
      if (reg.activeAccountKey === targetKey) {
        reg.activeAccountKey = '';
      }
      saveAccountRegistry(reg);
      if (activeAccountKey === targetKey) {
        clearActiveMemorySession();
      }
      const expiredErr = new Error('Sessione scaduta: inserisci la password per accedere.');
      expiredErr.code = 'SESSION_EXPIRED';
      expiredErr.username = (entry.user && entry.user.username) || '';
      throw expiredErr;
    }
    throw err;
  }

  if (!res || !res.ok || !res.user) {
    throw new Error('Impossibile verificare la sessione dell’account.');
  }

  let nextVaultKey = null;
  if (entry.keyJwk) {
    try {
      nextVaultKey = await importVaultKeyJwk(entry.keyJwk);
    } catch (_e) {
      nextVaultKey = null;
    }
  }

  clearActiveMemorySession();

  entry.user = { ...res.user };
  entry.lastUsedAt = Date.now();
  reg.activeAccountKey = targetKey;
  saveAccountRegistry(reg);

  sessionToken = entry.token;
  currentUser = res.user;
  activeAccountKey = targetKey;
  vaultSalt = res.user.vaultSalt || '';
  vaultKey = nextVaultKey;
  return res.user;
}

export async function logoutAccount(targetKey = '') {
  const reg = loadAccountRegistry();
  const keyToLogout =
    targetKey || activeAccountKey || reg.activeAccountKey || (currentUser ? accountKeyForUser(currentUser) : '');
  const entry = keyToLogout ? reg.accounts[keyToLogout] : null;
  const tokenToRevoke = (entry && entry.token) || (!targetKey ? sessionToken : '');

  if (tokenToRevoke) {
    try {
      await fetchJsonWithToken('/api/auth/logout', { method: 'POST', body: '{}' }, tokenToRevoke);
    } catch (_e) {}
  }

  if (entry) {
    reg.accounts[keyToLogout] = {
      ...entry,
      token: '',
      keyJwk: null,
      status: 'signed_out',
    };
  }
  const isLoggingOutActive = !targetKey || keyToLogout === activeAccountKey || keyToLogout === reg.activeAccountKey;
  if (isLoggingOutActive) {
    reg.activeAccountKey = '';
  }
  saveAccountRegistry(reg);

  if (isLoggingOutActive) {
    clearActiveMemorySession();
  }
}

export async function logoutAllAccounts() {
  const reg = loadAccountRegistry();
  const tokens = Object.values(reg.accounts)
    .map((entry) => entry && entry.token)
    .filter(Boolean);
  if (sessionToken && !tokens.includes(sessionToken)) {
    tokens.push(sessionToken);
  }

  await Promise.allSettled(
    tokens.map((tok) => fetchJsonWithToken('/api/auth/logout', { method: 'POST', body: '{}' }, tok))
  );

  for (const [key, entry] of Object.entries(reg.accounts)) {
    reg.accounts[key] = {
      ...entry,
      token: '',
      keyJwk: null,
      status: 'signed_out',
    };
  }
  reg.activeAccountKey = '';
  saveAccountRegistry(reg);
  clearActiveMemorySession();
}

export async function forgetAccount(targetKey) {
  const reg = loadAccountRegistry();
  const entry = reg.accounts[targetKey];
  if (entry && entry.token) {
    try {
      await fetchJsonWithToken('/api/auth/logout', { method: 'POST', body: '{}' }, entry.token);
    } catch (_e) {}
  }
  delete reg.accounts[targetKey];
  const wasActive = reg.activeAccountKey === targetKey || activeAccountKey === targetKey;
  if (wasActive) {
    reg.activeAccountKey = '';
  }
  saveAccountRegistry(reg);
  if (wasActive) {
    clearActiveMemorySession();
  }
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
  const reg = loadAccountRegistry();
  const key = activeAccountKey || reg.activeAccountKey || (currentUser ? accountKeyForUser(currentUser) : '');
  if (key && reg.accounts[key]) {
    reg.accounts[key] = {
      ...reg.accounts[key],
      user: currentUser ? { ...currentUser } : reg.accounts[key].user,
      token: sessionToken,
      keyJwk,
      status: 'connected',
      lastUsedAt: Date.now(),
    };
    saveAccountRegistry(reg);
  }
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

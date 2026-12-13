import { ClientStore } from './client-store.js';
import { normalizePluginUrl, validatePluginBundle } from './plugin-schema.js';
import {
  pingExtension,
  onExtensionReady,
  compareVersions,
  extHttp,
  extHlsStart,
  extHlsClear,
  extHlsProbe,
  extHlsFetch,
  extInitImgRules,
  extOpenVlc,
  extLanProxyStatus,
  extLanProxyStart,
  extLanProxySyncConfig,
  extLanProxyStop,
} from './ext-bridge.js';

import {
  schedulePushEncryptedVault,
  isAuthenticated,
} from './auth-sync.js';

const clientStore = new ClientStore();
const LAN_TOKEN_SESSION_KEY = 'netflex_lan_token_v1';

let appMode = 'hosting';
let authRequired = false;
let hasRealtimeHub = false;
let lanTokenRequired = false;
let activeLanToken = '';
let hostingConfig = {
  extensionDownloadUrl: '/extension/net-flex-extension.zip',
  userscriptUrl: '/extension/net-flex-companion.user.js',
  minExtensionVersion: '1.0.0',
};
let activeHlsHeaders = {};
let lastExtensionInfo = null;

function consumeLanTokenFromUrl() {
  try {
    const hash = window.location.hash || '';
    const match = hash.match(/lan_token=([^&]+)/);
    if (match && match[1]) {
      activeLanToken = decodeURIComponent(match[1]);
      sessionStorage.setItem(LAN_TOKEN_SESSION_KEY, activeLanToken);
      const cleanUrl = window.location.pathname + window.location.search;
      window.history.replaceState(null, '', cleanUrl);
      return;
    }
    const saved = sessionStorage.getItem(LAN_TOKEN_SESSION_KEY);
    if (saved) activeLanToken = saved;
  } catch (_e) {}
}

export function getLanToken() {
  return activeLanToken;
}

export function isAuthRequired() {
  return authRequired;
}

export function hasRealtimeSyncHub() {
  return hasRealtimeHub;
}

export function isLanTokenRequired() {
  return lanTokenRequired;
}

async function requestJson(url, options = {}) {
  const extraHeaders = {};
  if (activeLanToken) {
    extraHeaders['X-Lan-Token'] = activeLanToken;
  }
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...extraHeaders, ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data && data.error) || `Errore HTTP ${res.status}`);
  }
  return data;
}

function triggerVaultSync() {
  if (!isAuthenticated()) return;
  schedulePushEncryptedVault(async () => {
    const backup = await clientStore.exportBackup();
    return backup.state;
  });
}

export async function initApiMode() {
  consumeLanTokenFromUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2000);
  try {
    const res = await fetch('/api/health', {
      cache: 'no-store',
      signal: controller.signal,
    });
    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      authRequired = Boolean(data && data.authRequired);
      hasRealtimeHub = Boolean(data && data.hasRealtimeHub);
      lanTokenRequired = Boolean(data && data.lanTokenRequired);
      if (data && data.mode === 'proxy') {
        appMode = 'proxy';
        await clientStore.init();
        return appMode;
      }
      if (data && data.mode === 'server') {
        appMode = 'server';
        return appMode;
      }
      if (data) {
        hostingConfig = {
          extensionDownloadUrl: data.extensionDownloadUrl || '/extension/net-flex-extension.zip',
          userscriptUrl: data.userscriptUrl || '/extension/net-flex-companion.user.js',
          minExtensionVersion: data.minExtensionVersion || '1.0.0',
        };
      }
    }
  } catch (_err) {
    // Pure static hosting (e.g. GitHub Pages / Nginx / Cloudflare Pages)
  } finally {
    clearTimeout(timer);
  }

  appMode = 'hosting';
  await clientStore.init();
  return appMode;
}

export function getAppMode() {
  return appMode;
}

export function isHostingMode() {
  return appMode === 'hosting';
}

export function isProxyMode() {
  return appMode === 'proxy';
}

function usesLocalClientDb() {
  return appMode === 'hosting' || appMode === 'proxy';
}

export async function setClientStoreNamespace(namespace = '') {
  if (usesLocalClientDb()) {
    await clientStore.setNamespace(namespace);
  }
}

export function getHostingConfig() {
  return { ...hostingConfig };
}

export { onExtensionReady };

export function getExtensionInfo() {
  return lastExtensionInfo ? { ...lastExtensionInfo } : null;
}

export function hasHlsFetchBridge() {
  const caps = (lastExtensionInfo && Array.isArray(lastExtensionInfo.capabilities))
    ? lastExtensionInfo.capabilities
    : [];
  return caps.includes('hls-fetch') && !caps.includes('hls-rules');
}

export function hasNativeVlcBridge() {
  const caps = (lastExtensionInfo && Array.isArray(lastExtensionInfo.capabilities))
    ? lastExtensionInfo.capabilities
    : [];
  return caps.includes('open-vlc');
}

export function hasLanProxyBridge() {
  const caps = (lastExtensionInfo && Array.isArray(lastExtensionInfo.capabilities))
    ? lastExtensionInfo.capabilities
    : [];
  return caps.includes('lan-proxy');
}

export async function checkExtension(timeoutMs = 1200) {
  try {
    const info = await pingExtension(timeoutMs);
    const version = (info && info.version) || '0.0.0';
    const provider = (info && info.provider) || 'custom';
    const capabilities = (info && Array.isArray(info.capabilities)) ? info.capabilities : [];
    const ok = compareVersions(version, hostingConfig.minExtensionVersion) >= 0;
    lastExtensionInfo = { version, provider, capabilities };
    return {
      installed: true,
      outdated: !ok,
      ok,
      version,
      provider,
      capabilities,
      minVersion: hostingConfig.minExtensionVersion,
    };
  } catch (_err) {
    lastExtensionInfo = null;
    return {
      installed: false,
      outdated: false,
      ok: false,
      version: null,
      provider: null,
      capabilities: [],
      minVersion: hostingConfig.minExtensionVersion,
    };
  }
}

export async function initExtensionImgRules() {
  if (!isHostingMode()) return { ok: true };
  return extInitImgRules().catch(() => ({ ok: false }));
}

export async function exportLocalBackup() {
  return clientStore.exportBackup();
}

export async function importLocalBackup(rawJson) {
  return clientStore.importBackup(rawJson);
}

async function fetchAndSavePluginFromUrl(rawUrl) {
  const sourceUrl = normalizePluginUrl(String(rawUrl));
  const resFetch = await api.http({
    url: sourceUrl,
    method: 'GET',
    headers: { Accept: 'application/json, text/plain, */*' },
  });
  if (!resFetch || resFetch.status >= 400 || !resFetch.data) {
    throw new Error(`Impossibile scaricare plugin (HTTP ${resFetch ? resFetch.status : 0})`);
  }
  const validated = validatePluginBundle(resFetch.data);
  const savedPlugin = { ...validated, sourceUrl };
  const plugins = await clientStore.upsertPlugin(savedPlugin);
  const channels = await clientStore.getPluginChannels();
  return { ok: true, plugin: savedPlugin, plugins, channels };
}

export const api = {
  health: () => requestJson('/api/health'),

  getChannels: async () => {
    if (usesLocalClientDb()) {
      return { ok: true, channels: await clientStore.getPluginChannels() };
    }
    return requestJson('/api/channels');
  },

  getChannelSettings: async () => {
    if (usesLocalClientDb()) {
      return { ok: true, settings: await clientStore.getChannelSettings() };
    }
    return requestJson('/api/channel-settings');
  },

  saveChannelSetting: async (key, value) => {
    if (usesLocalClientDb()) {
      await clientStore.setChannelSetting(String(key), value ?? null);
      triggerVaultSync();
      return { ok: true };
    }
    return requestJson('/api/channel-settings', { method: 'POST', body: JSON.stringify({ key, value }) });
  },

  getHistory: async () => {
    if (usesLocalClientDb()) {
      return { ok: true, history: await clientStore.getHistory() };
    }
    return requestJson('/api/history');
  },

  saveHistory: async (entry) => {
    if (usesLocalClientDb()) {
      const history = await clientStore.upsertHistory(entry);
      triggerVaultSync();
      return { ok: true, history };
    }
    return requestJson('/api/history', { method: 'POST', body: JSON.stringify(entry) });
  },

  removeHistory: async (id) => {
    if (usesLocalClientDb()) {
      await clientStore.removeHistory(String(id));
      triggerVaultSync();
      return { ok: true, history: await clientStore.getHistory() };
    }
    return requestJson('/api/history', { method: 'DELETE', body: JSON.stringify({ id }) });
  },

  getWatchlist: async () => {
    if (usesLocalClientDb()) {
      return { ok: true, watchlist: await clientStore.getWatchlist() };
    }
    return requestJson('/api/watchlist');
  },

  toggleWatchlist: async (entry) => {
    if (usesLocalClientDb()) {
      const res = await clientStore.toggleWatchlist(entry);
      triggerVaultSync();
      return { ok: true, ...res };
    }
    return requestJson('/api/watchlist', { method: 'POST', body: JSON.stringify(entry) });
  },

  removeWatchlist: async (id) => {
    if (usesLocalClientDb()) {
      await clientStore.removeWatchlist(String(id));
      triggerVaultSync();
      return { ok: true, watchlist: await clientStore.getWatchlist() };
    }
    return requestJson('/api/watchlist', { method: 'DELETE', body: JSON.stringify({ id }) });
  },

  getFavorites: async () => {
    if (usesLocalClientDb()) {
      return { ok: true, favorites: await clientStore.getFavorites() };
    }
    return requestJson('/api/favorites');
  },

  toggleFavorite: async (entry) => {
    if (usesLocalClientDb()) {
      const res = await clientStore.toggleFavorite(entry);
      triggerVaultSync();
      return { ok: true, ...res };
    }
    return requestJson('/api/favorites', { method: 'POST', body: JSON.stringify(entry) });
  },

  removeFavorite: async (id) => {
    if (usesLocalClientDb()) {
      await clientStore.removeFavorite(String(id));
      triggerVaultSync();
      return { ok: true, favorites: await clientStore.getFavorites() };
    }
    return requestJson('/api/favorites', { method: 'DELETE', body: JSON.stringify({ id }) });
  },

  getPlugins: async () => {
    if (usesLocalClientDb()) {
      return {
        ok: true,
        plugins: await clientStore.getPlugins(),
        channels: await clientStore.getPluginChannels(),
      };
    }
    return requestJson('/api/plugins');
  },

  importPluginFile: async (plugin) => {
    if (usesLocalClientDb()) {
      const validated = validatePluginBundle(plugin);
      const savedPlugin = { ...validated, sourceUrl: null };
      const plugins = await clientStore.upsertPlugin(savedPlugin);
      const channels = await clientStore.getPluginChannels();
      triggerVaultSync();
      return { ok: true, plugin: savedPlugin, plugins, channels };
    }
    return requestJson('/api/plugins', { method: 'POST', body: JSON.stringify({ plugin }) });
  },

  importPluginUrl: async (url) => {
    if (usesLocalClientDb()) {
      const res = await fetchAndSavePluginFromUrl(url);
      triggerVaultSync();
      return res;
    }
    return requestJson('/api/plugins', { method: 'POST', body: JSON.stringify({ url }) });
  },

  refreshPlugin: async (id) => {
    if (usesLocalClientDb()) {
      const existing = (await clientStore.getPlugins()).find((p) => p.id === id);
      if (!existing || !existing.sourceUrl) {
        throw new Error('Plugin senza URL remoto aggiornabile.');
      }
      const res = await fetchAndSavePluginFromUrl(existing.sourceUrl);
      triggerVaultSync();
      return res;
    }
    return requestJson('/api/plugins/refresh', { method: 'POST', body: JSON.stringify({ id }) });
  },

  removePlugin: async (id) => {
    if (usesLocalClientDb()) {
      await clientStore.removePlugin(String(id));
      triggerVaultSync();
      return {
        ok: true,
        plugins: await clientStore.getPlugins(),
        channels: await clientStore.getPluginChannels(),
      };
    }
    return requestJson('/api/plugins', { method: 'DELETE', body: JSON.stringify({ id }) });
  },

  http: async (payload) => {
    if (isHostingMode()) {
      return extHttp(payload);
    }
    return requestJson('/api/http', { method: 'POST', body: JSON.stringify(payload) });
  },

  hlsStart: async (headers = {}) => {
    if (isHostingMode()) {
      activeHlsHeaders = headers && typeof headers === 'object' ? { ...headers } : {};
      return extHlsStart(activeHlsHeaders);
    }
    return requestJson('/api/hls/start', { method: 'POST', body: JSON.stringify({ headers }) });
  },

  hlsClear: async () => {
    if (isHostingMode()) {
      activeHlsHeaders = {};
      return extHlsClear().catch(() => ({ ok: true }));
    }
    return { ok: true };
  },

  hlsToken: (sid, query, patterns) => {
    if (isHostingMode()) return Promise.resolve({ ok: true });
    return requestJson('/api/hls/token', { method: 'POST', body: JSON.stringify({ sid, query, patterns }) });
  },

  hlsProbe: async (url, sid = '') => {
    if (isHostingMode()) {
      return extHlsProbe(url, activeHlsHeaders);
    }
    return requestJson(`/api/hls/probe?url=${encodeURIComponent(url)}${sid ? `&sid=${encodeURIComponent(sid)}` : ''}`);
  },

  hlsFetch: async (url, options = {}) => {
    if (isHostingMode()) {
      return extHlsFetch(url, options);
    }
    throw new Error('hlsFetch available only in hosting mode');
  },

  openVlc: async ({ url, title, headers } = {}) => {
    return extOpenVlc({ url, title, headers });
  },

  lanProxyStatus: async () => extLanProxyStatus(),
  lanProxyStart: async (plugins = [], state = null) => extLanProxyStart(plugins, state),
  lanProxySyncConfig: async (plugins = [], state = null) => extLanProxySyncConfig(plugins, state),
  lanProxyStop: async () => extLanProxyStop(),

  syncFromHostConfig: async () => {
    if (!isProxyMode()) return { synced: 0 };
    try {
      const headers = activeLanToken ? { 'X-Lan-Token': activeLanToken } : {};
      const res = await fetch('/api/host-config', { cache: 'no-store', headers });
      if (!res.ok) return { synced: 0 };
      const data = await res.json().catch(() => ({}));
      if (data && data.state && typeof data.state === 'object') {
        await clientStore.importBackup({ state: data.state });
        return { synced: (data.state.plugins || []).length, fullState: true };
      }
      const hostPlugins = Array.isArray(data && data.plugins) ? data.plugins : [];
      let synced = 0;
      for (const rawPlugin of hostPlugins) {
        try {
          const validated = validatePluginBundle(rawPlugin);
          await clientStore.upsertPlugin({
            ...validated,
            sourceUrl: rawPlugin.sourceUrl || null,
          });
          synced += 1;
        } catch (_e) {}
      }
      return { synced };
    } catch (_err) {
      return { synced: 0 };
    }
  },

  openDetached: (payload) => {
    if (isHostingMode()) {
      return Promise.reject(new Error('Finestra separata non disponibile in modalità hosting.'));
    }
    return requestJson('/api/player/detached', { method: 'POST', body: JSON.stringify(payload) });
  },
};

const MAX_HISTORY_ITEMS = 40;
const IDB_NAME = 'netflex-local-db';
const IDB_VERSION = 1;
const IDB_STORE = 'kv';
const STATE_KEY = 'netflex-state';
const LS_FALLBACK_KEY = 'netflex_local_state_v1';

export function normalizeChannelUrl(raw) {
  if (typeof raw !== 'string') return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (!/^https?:\/\//i.test(cleaned)) {
    cleaned = 'https://' + cleaned;
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname || !parsed.hostname.includes('.')) {
      if (parsed.hostname !== 'localhost' && parsed.hostname !== '127.0.0.1') return null;
    }
    const base = `${parsed.protocol}//${parsed.host}${parsed.pathname === '/' ? '' : parsed.pathname}`;
    return base.replace(/\/+$/, '');
  } catch (_err) {
    return null;
  }
}

function createEmptyState() {
  return {
    version: 5,
    channels: [],
    channelSettings: {},
    history: [],
    watchlist: [],
    favorites: [],
    plugins: [],
    preferences: { lastAppVersion: '' },
  };
}

function sanitizeState(parsed) {
  if (!parsed || typeof parsed !== 'object') return createEmptyState();
  const rawChannels = Array.isArray(parsed.channels) ? parsed.channels : [];
  const channels = Array.from(new Set(rawChannels.map(normalizeChannelUrl).filter(Boolean)));
  const channelSettings =
    parsed.channelSettings && typeof parsed.channelSettings === 'object' && !Array.isArray(parsed.channelSettings)
      ? { ...parsed.channelSettings }
      : {};
  const history = Array.isArray(parsed.history)
    ? parsed.history.filter((h) => h && h.id && h.url && h.title).slice(0, MAX_HISTORY_ITEMS)
    : [];
  const watchlist = Array.isArray(parsed.watchlist)
    ? parsed.watchlist.filter((w) => w && w.url && w.title)
    : [];
  const favorites = Array.isArray(parsed.favorites)
    ? parsed.favorites.filter((f) => f && f.url && f.title)
    : [];
  const plugins = Array.isArray(parsed.plugins)
    ? parsed.plugins.filter((p) => p && p.id && p.name)
    : [];
  const preferences = {
    lastAppVersion: '',
    ...(parsed.preferences && typeof parsed.preferences === 'object' ? parsed.preferences : {}),
  };
  return { version: 5, channels, channelSettings, history, watchlist, favorites, plugins, preferences };
}

function openIdb(idbFactory) {
  return new Promise((resolve, reject) => {
    const req = idbFactory.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open error'));
  });
}

function readIdb(db, key) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly');
    const store = tx.objectStore(IDB_STORE);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror = () => reject(req.error || new Error('IndexedDB read error'));
  });
}

function writeIdb(db, key, value) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    const store = tx.objectStore(IDB_STORE);
    const req = store.put(value, key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error || new Error('IndexedDB write error'));
  });
}

/**
 * Browser-local store backed by IndexedDB with automatic localStorage fallback.
 * Mirrors src/local-store.js for zero-backend hosting mode.
 */
export class ClientStore {
  constructor(options = {}) {
    this.indexedDB = options.indexedDB !== undefined ? options.indexedDB : globalThis.indexedDB;
    this.localStorage = options.localStorage !== undefined ? options.localStorage : globalThis.localStorage;
    this.namespace = options.namespace ? String(options.namespace) : '';
    this.db = null;
    this.state = createEmptyState();
    this._readyPromise = null;
  }

  _stateKey() {
    return this.namespace ? `${STATE_KEY}:${this.namespace}` : STATE_KEY;
  }

  _lsKey() {
    return this.namespace ? `${LS_FALLBACK_KEY}:${this.namespace}` : LS_FALLBACK_KEY;
  }

  async setNamespace(namespace = '') {
    const next = namespace ? String(namespace) : '';
    if (next === this.namespace && this._readyPromise) {
      return this.init();
    }
    this.namespace = next;
    this._readyPromise = null;
    this.state = createEmptyState();
    return this.init();
  }

  async init() {
    if (this._readyPromise) return this._readyPromise;
    this._readyPromise = (async () => {
      let loaded = null;
      const stateKey = this._stateKey();
      const lsKey = this._lsKey();
      if (this.indexedDB) {
        try {
          if (!this.db) {
            this.db = await openIdb(this.indexedDB);
          }
          loaded = await readIdb(this.db, stateKey);
        } catch (_err) {
          this.db = null;
        }
      }
      if (!loaded && this.localStorage) {
        try {
          const raw = this.localStorage.getItem(lsKey);
          if (raw) loaded = JSON.parse(raw);
        } catch (_err) {}
      }
      this.state = sanitizeState(loaded);
      return this.state;
    })();
    return this._readyPromise;
  }

  async _save() {
    if (this.db) {
      try {
        await writeIdb(this.db, this._stateKey(), this.state);
        return;
      } catch (_err) {
        this.db = null;
      }
    }
    if (this.localStorage) {
      try {
        this.localStorage.setItem(this._lsKey(), JSON.stringify(this.state));
      } catch (_err) {}
    }
  }

  async getChannelSettings() {
    await this.init();
    return { ...this.state.channelSettings };
  }

  async setChannelSetting(key, value) {
    await this.init();
    if (!key) return;
    if (value === null || value === undefined) {
      delete this.state.channelSettings[key];
    } else {
      this.state.channelSettings[key] = String(value);
    }
    await this._save();
  }

  async getHistory() {
    await this.init();
    return this.state.history.map((h) => ({ ...h }));
  }

  async upsertHistory(entry) {
    await this.init();
    if (!entry || !entry.url || !entry.title) return this.getHistory();
    const id = String(entry.id || entry.url);
    const clean = {
      id,
      url: String(entry.url),
      title: String(entry.title),
      img: entry.img ? String(entry.img) : '',
      channelUrl: entry.channelUrl ? String(entry.channelUrl) : '',
      isSerieTv: Boolean(entry.isSerieTv),
      episodeLabel: entry.episodeLabel ? String(entry.episodeLabel) : '',
      positionSec: Math.max(0, Number(entry.positionSec) || 0),
      durationSec: Math.max(0, Number(entry.durationSec) || 0),
      updatedAt: Date.now(),
    };
    this.state.history = [clean, ...this.state.history.filter((h) => h.id !== id)].slice(0, MAX_HISTORY_ITEMS);
    await this._save();
    return this.getHistory();
  }

  async removeHistory(id) {
    await this.init();
    const before = this.state.history.length;
    this.state.history = this.state.history.filter((h) => h.id !== id);
    if (this.state.history.length !== before) {
      await this._save();
      return true;
    }
    return false;
  }

  async getPlugins() {
    await this.init();
    return this.state.plugins.map((p) => ({ ...p }));
  }

  async getPluginChannels() {
    await this.init();
    const raw = [];
    for (const plugin of this.state.plugins) {
      if (plugin && Array.isArray(plugin.channels)) {
        raw.push(...plugin.channels);
      }
    }
    return Array.from(new Set(raw.map(normalizeChannelUrl).filter(Boolean)));
  }

  async upsertPlugin(plugin) {
    await this.init();
    if (!plugin || !plugin.id) return this.getPlugins();
    const existing = this.state.plugins.find((p) => p.id === plugin.id);
    const now = Date.now();
    const clean = {
      ...plugin,
      sourceUrl: plugin.sourceUrl !== undefined ? plugin.sourceUrl : existing?.sourceUrl || null,
      installedAt: existing?.installedAt || now,
      updatedAt: now,
    };
    this.state.plugins = [clean, ...this.state.plugins.filter((p) => p.id !== plugin.id)];
    await this._save();
    return this.getPlugins();
  }

  async removePlugin(id) {
    await this.init();
    const before = this.state.plugins.length;
    this.state.plugins = this.state.plugins.filter((p) => p.id !== id);
    if (this.state.plugins.length !== before) {
      await this._save();
      return true;
    }
    return false;
  }

  _normalizeSavedItem(entry) {
    if (!entry || !entry.url || !entry.title) return null;
    const id = String(entry.id || entry.url);
    return {
      id,
      url: String(entry.url),
      title: String(entry.title),
      img: entry.img ? String(entry.img) : '',
      channelUrl: entry.channelUrl ? String(entry.channelUrl) : '',
      isSerieTv: Boolean(entry.isSerieTv),
      type: entry.type ? String(entry.type) : entry.isSerieTv ? 'series' : 'movie',
      addedAt: Number(entry.addedAt) || Date.now(),
    };
  }

  async getWatchlist() {
    await this.init();
    return this.state.watchlist.map((w) => ({ ...w }));
  }

  async toggleWatchlist(entry) {
    await this.init();
    const clean = this._normalizeSavedItem(entry);
    if (!clean) return { saved: false, watchlist: await this.getWatchlist() };
    const exists = this.state.watchlist.some((w) => w.id === clean.id || w.url === clean.url);
    if (exists) {
      this.state.watchlist = this.state.watchlist.filter((w) => w.id !== clean.id && w.url !== clean.url);
    } else {
      this.state.watchlist = [clean, ...this.state.watchlist];
    }
    await this._save();
    return { saved: !exists, watchlist: await this.getWatchlist() };
  }

  async removeWatchlist(id) {
    await this.init();
    const before = this.state.watchlist.length;
    this.state.watchlist = this.state.watchlist.filter((w) => w.id !== id && w.url !== id);
    if (this.state.watchlist.length !== before) {
      await this._save();
      return true;
    }
    return false;
  }

  async getFavorites() {
    await this.init();
    return this.state.favorites.map((f) => ({ ...f }));
  }

  async toggleFavorite(entry) {
    await this.init();
    const clean = this._normalizeSavedItem(entry);
    if (!clean) return { saved: false, favorites: await this.getFavorites() };
    const exists = this.state.favorites.some((f) => f.id === clean.id || f.url === clean.url);
    if (exists) {
      this.state.favorites = this.state.favorites.filter((f) => f.id !== clean.id && f.url !== clean.url);
    } else {
      this.state.favorites = [clean, ...this.state.favorites];
    }
    await this._save();
    return { saved: !exists, favorites: await this.getFavorites() };
  }

  async removeFavorite(id) {
    await this.init();
    const before = this.state.favorites.length;
    this.state.favorites = this.state.favorites.filter((f) => f.id !== id && f.url !== id);
    if (this.state.favorites.length !== before) {
      await this._save();
      return true;
    }
    return false;
  }

  async exportBackup() {
    await this.init();
    return {
      app: 'NET-Flex',
      backupVersion: 1,
      exportedAt: new Date().toISOString(),
      state: sanitizeState(this.state),
    };
  }

  async importBackup(raw) {
    await this.init();
    let parsed = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
      } catch (_err) {
        throw new Error('Il file di backup non contiene JSON valido.');
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Formato backup non valido.');
    }
    const candidate = parsed.state && typeof parsed.state === 'object' ? parsed.state : parsed;
    this.state = sanitizeState(candidate);
    await this._save();
    return {
      plugins: await this.getPlugins(),
      channels: await this.getPluginChannels(),
      history: await this.getHistory(),
      watchlist: await this.getWatchlist(),
      favorites: await this.getFavorites(),
    };
  }
}

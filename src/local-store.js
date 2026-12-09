const fs = require('fs');
const path = require('path');

const MAX_HISTORY_ITEMS = 40;

function normalizeChannelUrl(raw) {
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

const DEFAULT_STATE = {
  version: 5,
  channels: [],
  channelSettings: {},
  history: [],
  watchlist: [],
  favorites: [],
  plugins: [],
  preferences: {
    lastAppVersion: '',
  },
};

/**
 * Schema-validated, atomic local JSON store for channels, scraper settings,
 * Continue Watching history, and app preferences.
 */
class LocalStore {
  /**
   * @param {object} options
   * @param {string} options.storePath
   */
  constructor({ storePath }) {
    this.storePath = storePath;
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    this.state = this._load();
  }

  _load() {
    if (!fs.existsSync(this.storePath)) {
      return {
        version: 5,
        channels: [],
        channelSettings: {},
        history: [],
        watchlist: [],
        favorites: [],
        plugins: [],
        preferences: { ...DEFAULT_STATE.preferences },
      };
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.storePath, 'utf8'));
      const rawChannels = Array.isArray(parsed && parsed.channels) ? parsed.channels : [];
      const channels = Array.from(new Set(rawChannels.map(normalizeChannelUrl).filter(Boolean)));
      const channelSettings =
        parsed && parsed.channelSettings && typeof parsed.channelSettings === 'object'
          ? { ...parsed.channelSettings }
          : {};
      const history = Array.isArray(parsed && parsed.history)
        ? parsed.history.filter((h) => h && h.id && h.url && h.title).slice(0, MAX_HISTORY_ITEMS)
        : [];
      const watchlist = Array.isArray(parsed && parsed.watchlist)
        ? parsed.watchlist.filter((w) => w && w.url && w.title)
        : [];
      const favorites = Array.isArray(parsed && parsed.favorites)
        ? parsed.favorites.filter((f) => f && f.url && f.title)
        : [];
      const plugins = Array.isArray(parsed && parsed.plugins)
        ? parsed.plugins.filter((p) => p && p.id && p.name)
        : [];
      const preferences = {
        ...DEFAULT_STATE.preferences,
        ...(parsed && parsed.preferences && typeof parsed.preferences === 'object' ? parsed.preferences : {}),
      };
      return { version: 5, channels, channelSettings, history, watchlist, favorites, plugins, preferences };
    } catch (_err) {
      return {
        version: 5,
        channels: [],
        channelSettings: {},
        history: [],
        watchlist: [],
        favorites: [],
        plugins: [],
        preferences: { ...DEFAULT_STATE.preferences },
      };
    }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
    const tmpPath = `${this.storePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.state, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.storePath);
  }

  getChannels() {
    return [...this.state.channels];
  }

  addChannels(rawUrls) {
    const list = Array.isArray(rawUrls) ? rawUrls : [rawUrls];
    const added = [];
    for (const raw of list) {
      const normalized = normalizeChannelUrl(raw);
      if (normalized && !this.state.channels.includes(normalized)) {
        this.state.channels.push(normalized);
        added.push(normalized);
      }
    }
    if (added.length > 0) this._save();
    return { added, channels: this.getChannels() };
  }

  removeChannel(url) {
    const normalized = normalizeChannelUrl(url) || String(url || '').trim();
    const before = this.state.channels.length;
    this.state.channels = this.state.channels.filter((c) => c !== normalized && c !== url);
    delete this.state.channelSettings[`${normalized}_channelSettings`];
    delete this.state.channelSettings[`${normalized}_nativeSearch`];
    if (this.state.channels.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  getChannelSettings() {
    return { ...this.state.channelSettings };
  }

  setChannelSetting(key, value) {
    if (!key) return;
    if (value === null || value === undefined) {
      delete this.state.channelSettings[key];
    } else {
      this.state.channelSettings[key] = String(value);
    }
    this._save();
  }

  getHistory() {
    return this.state.history.map((h) => ({ ...h }));
  }

  upsertHistory(entry) {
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
    this._save();
    return this.getHistory();
  }

  removeHistory(id) {
    const before = this.state.history.length;
    this.state.history = this.state.history.filter((h) => h.id !== id);
    if (this.state.history.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  getPreferences() {
    return { ...this.state.preferences };
  }

  setPreferences(patch) {
    if (!patch || typeof patch !== 'object') return this.getPreferences();
    this.state.preferences = { ...this.state.preferences, ...patch };
    this._save();
    return this.getPreferences();
  }

  getPlugins() {
    return this.state.plugins.map((p) => ({ ...p }));
  }

  getPluginChannels() {
    const raw = [];
    for (const plugin of this.state.plugins) {
      if (plugin && Array.isArray(plugin.channels)) {
        raw.push(...plugin.channels);
      }
    }
    return Array.from(new Set(raw.map(normalizeChannelUrl).filter(Boolean)));
  }

  upsertPlugin(plugin) {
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
    this._save();
    return this.getPlugins();
  }

  removePlugin(id) {
    const before = this.state.plugins.length;
    this.state.plugins = this.state.plugins.filter((p) => p.id !== id);
    if (this.state.plugins.length !== before) {
      this._save();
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
      year: entry.year ? String(entry.year) : '',
      addedAt: Date.now(),
    };
  }

  getWatchlist() {
    return this.state.watchlist.map((w) => ({ ...w }));
  }

  toggleWatchlist(entry) {
    const clean = this._normalizeSavedItem(entry);
    if (!clean) return { active: false, watchlist: this.getWatchlist() };
    const exists = this.state.watchlist.some((w) => w.id === clean.id || w.url === clean.url);
    if (exists) {
      this.state.watchlist = this.state.watchlist.filter((w) => w.id !== clean.id && w.url !== clean.url);
    } else {
      this.state.watchlist = [clean, ...this.state.watchlist];
    }
    this._save();
    return { active: !exists, watchlist: this.getWatchlist() };
  }

  removeWatchlist(id) {
    const before = this.state.watchlist.length;
    this.state.watchlist = this.state.watchlist.filter((w) => w.id !== id && w.url !== id);
    if (this.state.watchlist.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  getFavorites() {
    return this.state.favorites.map((f) => ({ ...f }));
  }

  toggleFavorite(entry) {
    const clean = this._normalizeSavedItem(entry);
    if (!clean) return { active: false, favorites: this.getFavorites() };
    const exists = this.state.favorites.some((f) => f.id === clean.id || f.url === clean.url);
    if (exists) {
      this.state.favorites = this.state.favorites.filter((f) => f.id !== clean.id && f.url !== clean.url);
    } else {
      this.state.favorites = [clean, ...this.state.favorites];
    }
    this._save();
    return { active: !exists, favorites: this.getFavorites() };
  }

  removeFavorite(id) {
    const before = this.state.favorites.length;
    this.state.favorites = this.state.favorites.filter((f) => f.id !== id && f.url !== id);
    if (this.state.favorites.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  clearAll() {
    this.state = {
      version: 5,
      channels: [],
      channelSettings: {},
      history: [],
      watchlist: [],
      favorites: [],
      plugins: [],
      preferences: { ...DEFAULT_STATE.preferences },
    };
    this._save();
  }
}

module.exports = { LocalStore, normalizeChannelUrl };

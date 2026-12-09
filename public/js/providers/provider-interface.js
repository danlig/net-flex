/**
 * @typedef {Object} MediaItem
 * @property {string} title
 * @property {string} url
 * @property {string} [img]
 * @property {boolean} isSerieTv
 * @property {string} channelUrl
 * @property {string} [year]
 *
 * @typedef {Object} HostLink
 * @property {string} host
 * @property {string} url
 * @property {string} [res]
 * @property {string} [img]
 * @property {boolean} [toScrape]
 *
 * @typedef {Object} Season
 * @property {string} label
 * @property {string|number} numeroStagione
 * @property {string} idStagione
 * @property {Episode[]} [episodes]
 *
 * @typedef {Object} Episode
 * @property {string} episode
 * @property {HostLink[]} links
 *
 * @typedef {Object} ResolvedStream
 * @property {string} url
 * @property {string} [host]
 * @property {Record<string,string>} [headers]
 * @property {string} [subtitleUrl]
 */

/**
 * Registry for swappable channel/extractor providers.
 * Allows replacing legacy `channels.min.js` + `servers.min.js` with clean ESM
 * providers without changing the UI or backend.
 */
export class ProviderRegistry {
  constructor() {
    this.providers = new Map();
    this.activeId = null;
  }

  /**
   * @param {object} provider
   * @param {string} provider.id
   * @param {string} provider.name
   */
  register(provider) {
    if (!provider || !provider.id) {
      throw new Error('Provider must have an id');
    }
    this.providers.set(provider.id, provider);
    if (!this.activeId) {
      this.activeId = provider.id;
    }
  }

  setActive(id) {
    if (!this.providers.has(id)) {
      throw new Error(`Unknown provider: ${id}`);
    }
    this.activeId = id;
  }

  getActive() {
    if (!this.activeId || !this.providers.has(this.activeId)) {
      throw new Error('No active provider registered');
    }
    return this.providers.get(this.activeId);
  }

  list() {
    return Array.from(this.providers.values()).map((p) => ({
      id: p.id,
      name: p.name,
      version: p.version || '1.0.0',
    }));
  }
}

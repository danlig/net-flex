import { api } from '../api.js';
import {
  extractHostStream,
  extractLinksFromHtml,
  getByDotPath,
  rankHostLinks,
  resolvePlaylistJs,
} from './plugin-hosts.js';

const CACHE_TTL_MS = 5 * 60 * 1000;
const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

function matchesQuery(title, query) {
  const normTitle = String(title || '')
    .toLowerCase()
    .replace(/[^0-9a-z ]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const words = String(query || '')
    .toLowerCase()
    .replace(/[^0-9a-z ]/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  if (words.length === 0) return true;
  return words.every((w) => normTitle.includes(w));
}

function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function buildSearchUrl(channelUrl, pattern, query) {
  const cleanBase = channelUrl.replace(/\/+$/, '');
  const encoded = encodeURIComponent(query.trim()).replace(/%20/g, '+');
  if (pattern.includes('<query>')) {
    return `${cleanBase}${pattern.replaceAll('<query>', encoded)}`;
  }
  return `${cleanBase}${pattern}${encoded}`;
}

function resolveUrl(raw, origin) {
  if (!raw) return '';
  try {
    return new URL(String(raw).trim(), origin).toString();
  } catch (_e) {
    return '';
  }
}

function capitalizeTitle(s) {
  const str = String(s || '').trim();
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : '';
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&#039;', "'")
    .replaceAll('&amp;', '&')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>');
}

function applyTemplate(template, vars) {
  return String(template || '').replace(/\{\{([a-z0-9_.-]+)\}\}/gi, (_m, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ''
  );
}

function extractEmbeddedJson(html, rule) {
  if (typeof html !== 'string') return null;
  const marker = rule.attrMarker || 'data-page="';
  const idx = html.indexOf(marker);
  if (idx === -1) return null;
  const start = idx + marker.length;
  const end = html.indexOf('"', start);
  if (end === -1) return null;
  const raw = html
    .slice(start, end)
    .replaceAll('&quot;', '"')
    .replaceAll('&#039;', "'")
    .replaceAll('&amp;', '&');
  try {
    const parsed = JSON.parse(raw);
    return rule.rootPath ? getByDotPath(parsed, rule.rootPath) : parsed;
  } catch (_e) {
    return null;
  }
}

function pickImageFromArray(images, cdnUrl, preferredTypes = ['poster', 'cover', 'cover_mobile', 'background']) {
  if (!cdnUrl || !Array.isArray(images) || images.length === 0) return '';
  const cleanCdn = String(cdnUrl).replace(/\/+$/, '');
  for (const t of preferredTypes) {
    const found = images.find((im) => im && im.type === t && im.filename);
    if (found) return `${cleanCdn}/images/${found.filename}`;
  }
  const anyImg = images.find((im) => im && im.filename);
  return anyImg ? `${cleanCdn}/images/${anyImg.filename}` : '';
}

function matchesScraperRule(html, match) {
  if (typeof html !== 'string' || !match) return false;
  if (match.htmlContains && html.includes(match.htmlContains)) return true;
  if (Array.isArray(match.startsWithAny)) {
    const trimmed = html.trimStart();
    if (match.startsWithAny.some((prefix) => trimmed.startsWith(prefix))) return true;
  }
  if (match.htmlRegex) {
    try {
      return new RegExp(match.htmlRegex, 'i').test(html);
    } catch (_e) {
      return false;
    }
  }
  return false;
}

/**
 * Provider-agnostic engine driven exclusively by installed declarative `.netflex.json` plugins.
 */
export class PluginEngineProvider {
  constructor() {
    this.id = 'netflex-plugin-engine';
    this.name = 'NET-Flex Plugin Engine';
    this.version = '1.0.0';
    this.plugins = [];
    this.scrapers = [];
    this.hosts = [];
    this._settingsCache = null;
    this._pageCache = new Map();
    this._queryCache = new Map();
    this._seasonCache = new Map();
    this._availabilityCache = new Map();
  }

  setPlugins(plugins = []) {
    this.plugins = Array.isArray(plugins) ? plugins : [];
    const allScrapers = [];
    const allHosts = [];
    for (const p of this.plugins) {
      if (!p) continue;
      if (Array.isArray(p.scrapers)) {
        for (const s of p.scrapers) {
          allScrapers.push({ ...s, _pluginId: p.id });
        }
      }
      if (Array.isArray(p.hosts)) {
        for (const h of p.hosts) {
          allHosts.push({ ...h, _pluginId: p.id });
        }
      }
    }
    this.scrapers = allScrapers.sort((a, b) => (Number(b.priority) || 0) - (Number(a.priority) || 0));
    this.hosts = allHosts;
    this._pageCache.clear();
    this._queryCache.clear();
    this._seasonCache.clear();
    this._availabilityCache.clear();
  }

  hasPlugins() {
    return this.scrapers.length > 0 || this.hosts.length > 0;
  }

  async _httpGet(url, headers = {}) {
    return api.http({
      method: 'GET',
      url,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
    });
  }

  async _httpPost(url, body, headers = {}) {
    return api.http({
      method: 'POST',
      url,
      body,
      headers: { 'User-Agent': DEFAULT_UA, ...headers },
      serializer: 'urlencoded',
    });
  }

  async _getSettings() {
    if (this._settingsCache) return this._settingsCache;
    try {
      const res = await api.getChannelSettings();
      this._settingsCache = res && res.settings ? { ...res.settings } : {};
    } catch (_e) {
      this._settingsCache = {};
    }
    return this._settingsCache;
  }

  async _saveChannelPattern(channelUrl, pattern) {
    const key = `${channelUrl}_pluginSearch`;
    const settings = await this._getSettings();
    if (settings[key] === pattern) return;
    settings[key] = pattern;
    api.saveChannelSetting(key, pattern).catch(() => {});
  }

  _pickScraper(html) {
    for (const s of this.scrapers) {
      if (matchesScraperRule(html, s.match)) return s;
    }
    return null;
  }

  _parseListForRule(scraper, html, channelUrl, contentType) {
    const listRule = scraper.list;
    if (!listRule) return [];

    if (listRule.mode === 'embedded-json') {
      const root = extractEmbeddedJson(html, listRule);
      if (!root) return [];

      let records = [];
      if (listRule.slidersPath && Array.isArray(getByDotPath(root, listRule.slidersPath))) {
        const sliders = getByDotPath(root, listRule.slidersPath);
        const startIdx = Number(listRule.slidersStartIndex ?? 0);
        const itemsField = listRule.sliderItemsField || 'titles';
        for (let i = startIdx; i < sliders.length; i += 1) {
          if (Array.isArray(sliders[i]?.[itemsField])) {
            records = records.concat(sliders[i][itemsField]);
          }
        }
      }
      if (records.length === 0 && listRule.itemsPath) {
        const direct = getByDotPath(root, listRule.itemsPath);
        if (Array.isArray(direct)) records = direct;
      }

      const origin = new URL(channelUrl).origin;
      const cdnUrl = listRule.cdnUrlPath ? getByDotPath(root, listRule.cdnUrlPath) || '' : '';
      const out = [];
      const seen = new Set();

      for (const rec of records) {
        if (!rec || !rec.id) continue;
        const itemIsTv = listRule.tvField ? rec[listRule.tvField] === (listRule.tvValue ?? 'tv') : false;
        if (contentType === 'movie' && itemIsTv) continue;
        if (contentType === 'series' && !itemIsTv) continue;
        if (
          itemIsTv &&
          listRule.requirePositiveFieldForTv &&
          rec[listRule.requirePositiveFieldForTv] !== undefined &&
          Number(rec[listRule.requirePositiveFieldForTv]) <= 0
        ) {
          continue;
        }
        if (seen.has(rec.id)) continue;
        seen.add(rec.id);

        const slug = rec.slug || String(rec.id);
        const vars = { origin, id: rec.id, slug };
        const itemUrl = applyTemplate(
          itemIsTv ? listRule.tvUrlTemplate : listRule.movieUrlTemplate,
          vars
        );
        const title = rec[listRule.titleField || 'name']
          ? String(rec[listRule.titleField || 'name']).trim()
          : capitalizeTitle(String(slug).replaceAll('-', ' '));
        const yearRaw = listRule.yearField ? rec[listRule.yearField] : '';
        const year = yearRaw ? String(yearRaw).split('-')[0] : '';
        const img = pickImageFromArray(rec[listRule.imagesField || 'images'], cdnUrl, listRule.imagePriority);

        out.push({
          title,
          url: itemUrl,
          img,
          isSerieTv: itemIsTv,
          channelUrl,
          year,
        });
      }
      return out;
    }

    if (listRule.mode === 'json-m3u') {
      const trimmed = String(html || '').trimStart();
      if (trimmed.startsWith('#EXTM3U')) {
        const items = [];
        let currentTitle = '';
        for (const line of trimmed.split(/\r?\n/)) {
          const l = line.trim();
          if (l.startsWith('#EXTINF:')) {
            currentTitle = l.split(',').slice(1).join(',').trim() || 'Stream';
          } else if (l && !l.startsWith('#') && /^https?:\/\//i.test(l)) {
            items.push({
              title: currentTitle || l,
              url: l,
              img: '',
              isSerieTv: contentType === 'series',
              channelUrl,
              directStreamUrl: l,
            });
            currentTitle = '';
          }
        }
        return items;
      }
      try {
        const data = JSON.parse(trimmed);
        let list = [];
        if (Array.isArray(data)) {
          list = data;
        } else if (contentType === 'series') {
          list = data.series || data.items || [];
        } else if (contentType === 'movie') {
          list = data.movies || data.items || [];
        } else {
          const m = Array.isArray(data.movies) ? data.movies.map((x) => ({ ...x, _isTv: false })) : [];
          const s = Array.isArray(data.series) ? data.series.map((x) => ({ ...x, _isTv: true })) : [];
          const fallback = Array.isArray(data.items) ? data.items : [];
          list = [...m, ...s, ...fallback];
        }
        return list
          .filter((it) => it && (it.title || it.name) && (it.url || it.link))
          .map((it) => ({
            title: String(it.title || it.name).trim(),
            url: String(it.url || it.link).trim(),
            img: it.img || it.poster || '',
            isSerieTv: typeof it._isTv === 'boolean' ? it._isTv : Boolean(it.isSerieTv || contentType === 'series'),
            channelUrl,
            directStreamUrl: it.stream || it.directUrl || '',
          }));
      } catch (_e) {
        return [];
      }
    }

    if (listRule.mode === 'dom') {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const origin = new URL(channelUrl).origin;
      const seenUrls = new Set();
      const items = [];
      const selectors = Array.isArray(listRule.cardSelectors) ? listRule.cardSelectors : ['article'];
      const minCards = Number(listRule.minCards ?? 1);

      for (const sel of selectors) {
        const nodes = doc.querySelectorAll(sel);
        if (nodes.length < minCards) continue;

        for (const node of nodes) {
          if (listRule.ignoreInChrome && node.closest('nav, header, footer, .menu')) continue;
          const link = node.querySelector('a[href]') || (node.tagName === 'A' ? node : null);
          if (!link) continue;
          const href = resolveUrl(link.getAttribute('href'), origin);
          if (!href || seenUrls.has(href) || href === `${origin}/`) continue;

          const detectedTv = listRule.tvHrefIncludes ? href.includes(listRule.tvHrefIncludes) : null;
          if (detectedTv !== null) {
            if (contentType === 'movie' && detectedTv) continue;
            if (contentType === 'series' && !detectedTv) continue;
          }

          const imgEl = node.querySelector('img');
          const imgRaw =
            (imgEl && (imgEl.getAttribute('data-src') || imgEl.getAttribute('src') || imgEl.getAttribute('data-thumbnail'))) ||
            '';
          const img = imgRaw && !imgRaw.startsWith('data:') ? resolveUrl(imgRaw, origin) : '';

          const headingEl = node.querySelector('h1, h2, h3, h4, .title');
          let title = (
            link.getAttribute('title') ||
            (imgEl && imgEl.getAttribute('alt')) ||
            (headingEl && headingEl.textContent) ||
            link.textContent ||
            ''
          ).trim();
          if (listRule.stripTitleText) {
            title = title.replace(listRule.stripTitleText, '').trim();
          }
          if (!title || title.length < 2 || title.toLowerCase() === 'nuovo episodio') continue;

          seenUrls.add(href);
          items.push({
            title,
            url: href,
            img,
            isSerieTv: detectedTv !== null ? detectedTv : contentType === 'series',
            channelUrl,
          });
        }
        if (items.length > 0) return items;
      }

      if (listRule.fallbackAnchorImg) {
        for (const link of doc.querySelectorAll('a[href]')) {
          if (link.closest('nav, header, footer, .menu')) continue;
          const imgEl = link.querySelector('img');
          if (!imgEl) continue;
          const href = resolveUrl(link.getAttribute('href'), origin);
          if (!href || seenUrls.has(href)) continue;
          const title = (link.getAttribute('title') || imgEl.getAttribute('alt') || link.textContent || '').trim();
          if (!title || title.length < 2) continue;
          const imgRaw = imgEl.getAttribute('data-src') || imgEl.getAttribute('src') || '';
          seenUrls.add(href);
          items.push({
            title,
            url: href,
            img: imgRaw && !imgRaw.startsWith('data:') ? resolveUrl(imgRaw, origin) : '',
            isSerieTv: contentType === 'series',
            channelUrl,
          });
        }
      }
      return items;
    }

    return [];
  }

  async searchChannel({ channelUrl, query, contentType = 'all', signal }) {
    if (!this.hasPlugins()) return [];
    const cleanQuery = String(query || '').trim();
    if (!cleanQuery) return [];

    const cacheKey = `search:${channelUrl}:${contentType}:${cleanQuery.toLowerCase()}`;
    const cached = this._queryCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.items;
    }

    const settings = await this._getSettings();
    const savedPattern = settings[`${channelUrl}_pluginSearch`];
    const allSearchPaths = this.scrapers.flatMap((s) => (Array.isArray(s.searchPaths) ? s.searchPaths : []));
    const candidatePatterns = Array.from(new Set([...(savedPattern ? [savedPattern] : []), ...allSearchPaths]));

    const run = async () => {
      if (/\.(json|m3u8?)(\?|$)/i.test(channelUrl)) {
        const res = await this._httpGet(channelUrl);
        const scraper = this._pickScraper(res.data || '');
        if (scraper) {
          const all = this._parseListForRule(scraper, res.data, channelUrl, contentType);
          const filtered = all.filter((it) => matchesQuery(it.title, cleanQuery));
          this._queryCache.set(cacheKey, { items: filtered, ts: Date.now() });
          return filtered;
        }
      }

      for (const pattern of candidatePatterns) {
        if (signal && signal.aborted) return [];
        const targetUrl = buildSearchUrl(channelUrl, pattern, cleanQuery);
        try {
          const res = await this._httpGet(targetUrl, { Referer: `${channelUrl}/` });
          if (!res || res.status >= 400 || !res.data) continue;
          const scraper = this._pickScraper(res.data);
          if (!scraper) continue;
          const parsed = this._parseListForRule(scraper, res.data, channelUrl, contentType);
          const filtered = parsed.filter((it) => matchesQuery(it.title, cleanQuery));
          if (filtered.length > 0) {
            await this._saveChannelPattern(channelUrl, pattern);
            this._queryCache.set(cacheKey, { items: filtered, ts: Date.now() });
            return filtered;
          }
        } catch (_e) {}
      }
      return [];
    };

    return withTimeout(run(), 25000, `Search on ${channelUrl}`);
  }

  async browseChannel({ channelUrl, contentType = 'all' }) {
    if (!this.hasPlugins()) return [];
    const cacheKey = `browse:${channelUrl}:${contentType}`;
    const cached = this._queryCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.items;
    }

    const candidates = Array.from(
      new Set(this.scrapers.flatMap((s) => (Array.isArray(s.browsePaths) ? s.browsePaths : ['/'])))
    );

    const run = async () => {
      for (const pathSuffix of candidates) {
        const cleanBase = channelUrl.replace(/\/+$/, '');
        const targetUrl =
          pathSuffix === '/' && /\.(json|m3u8?)(\?|$)/i.test(cleanBase)
            ? cleanBase
            : `${cleanBase}${pathSuffix}`;
        try {
          const res = await this._httpGet(targetUrl, { Referer: `${cleanBase}/` });
          if (!res || res.status >= 400 || !res.data) continue;
          const scraper = this._pickScraper(res.data);
          if (!scraper) continue;
          const items = this._parseListForRule(scraper, res.data, channelUrl, contentType);
          if (items.length > 0) {
            this._queryCache.set(cacheKey, { items, ts: Date.now() });
            return items;
          }
        } catch (_e) {}
      }
      return [];
    };

    return withTimeout(run(), 20000, `Browse ${channelUrl}`);
  }

  async _fetchItemPage(item) {
    const cached = this._pageCache.get(item.url);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.html;
    const res = await this._httpGet(item.url, { Referer: `${item.channelUrl}/` });
    const html = res.data || '';
    this._pageCache.set(item.url, { html, ts: Date.now() });
    return html;
  }

  async _scanHostLinks(html, channelUrl) {
    let links = extractLinksFromHtml(html, this.hosts);
    if (links.length > 0) return links;

    const iframeMatches = [...String(html || '').matchAll(/<iframe[^>]+src=["']([^"']+)["']/gi)];
    const origin = new URL(channelUrl).origin;
    for (const m of iframeMatches.slice(0, 4)) {
      const iframeUrl = resolveUrl(m[1].replaceAll('&amp;', '&'), origin);
      if (!iframeUrl || iframeUrl.includes('youtube.com') || iframeUrl.includes('facebook.com')) continue;
      try {
        const subRes = await this._httpGet(iframeUrl, { Referer: `${origin}/` });
        links = links.concat(extractLinksFromHtml(subRes.data || '', this.hosts));
      } catch (_e) {}
    }
    return rankHostLinks(links, this.hosts);
  }

  async getMovieLinks({ channelUrl, item }) {
    if (item.directStreamUrl) {
      return [{ host: 'direct', label: 'Direct', res: 'HD', url: item.directStreamUrl }];
    }
    const html = await this._fetchItemPage(item);
    const scraper = this._pickScraper(html);
    if (!scraper || !scraper.movie) return [];

    const rule = scraper.movie;
    const origin = new URL(channelUrl).origin;

    if (rule.mode === 'embedded-json-playlist') {
      const root = extractEmbeddedJson(html, rule);
      const idVal = root ? getByDotPath(root, rule.idPath || 'title.id') : null;
      if (!idVal) return [];
      const targetUrl = applyTemplate(rule.targetUrlTemplate, { origin, id: idVal });
      const links = await resolvePlaylistJs(targetUrl, rule.playlist, (u, h) => this._httpGet(u, h));
      return rankHostLinks(links, this.hosts);
    }

    if (rule.mode === 'regex-api-playlist') {
      const m = html.match(new RegExp(rule.idRegex));
      if (!m || !m[1]) return [];
      const targetUrl = applyTemplate(rule.targetUrlTemplate, { origin, id: m[1] });
      const links = await resolvePlaylistJs(targetUrl, rule.playlist, (u, h) => this._httpGet(u, h));
      return rankHostLinks(links, this.hosts);
    }

    if (rule.mode === 'host-scan') {
      return this._scanHostLinks(html, channelUrl);
    }

    return [];
  }

  async getSeriesSeasons({ channelUrl, item }) {
    const html = await this._fetchItemPage(item);
    const scraper = this._pickScraper(html);
    if (!scraper || !scraper.series) return [];

    const rule = scraper.series;
    const origin = new URL(channelUrl).origin;

    if (rule.mode === 'embedded-json-seasons') {
      const root = extractEmbeddedJson(html, rule);
      const seasonsArr = root ? getByDotPath(root, rule.seasonsPath || 'title.seasons') : null;
      if (!Array.isArray(seasonsArr)) return [];
      const fallbackId = getByDotPath(root, rule.titleIdPath || 'title.id');
      const slug = getByDotPath(root, rule.slugPath || 'title.slug') || String(fallbackId || '');
      return seasonsArr.map((s) => ({
        title: `Stagione ${s.number}`,
        number: s.number,
        url: applyTemplate(rule.seasonUrlTemplate, {
          origin,
          titleId: s.title_id || fallbackId,
          slug,
          season: s.number,
        }),
        meta: { titleId: s.title_id || fallbackId, scraperId: scraper.id },
        episodes: null,
      }));
    }

    if (rule.mode === 'regex-attr-seasons') {
      const idMatch = html.match(new RegExp(rule.idRegex));
      if (!idMatch || !idMatch[1]) return [];
      const id = idMatch[1];
      const seasonNums = new Set();
      for (const sm of html.matchAll(new RegExp(rule.seasonRegex, 'g'))) {
        seasonNums.add(sm[1]);
      }
      const seasons = [];
      for (const sNum of seasonNums) {
        const eps = new Set();
        const epRe = new RegExp(applyTemplate(rule.episodeRegexTemplate, { season: sNum }), 'g');
        for (const em of html.matchAll(epRe)) {
          eps.add(parseInt(em[1], 10));
        }
        const sortedEps = Array.from(eps).sort((a, b) => a - b);
        if (sortedEps.length === 0) continue;
        seasons.push({
          title: `Stagione ${sNum}`,
          number: sNum,
          episodes: sortedEps.map((ep) => {
            const epStr = ep < 10 ? `0${ep}` : String(ep);
            return {
              title: `${sNum}x${epStr}`,
              links: [
                {
                  host: rule.episodeHost || 'playlist-episode',
                  label: rule.episodeLabel || 'Stream',
                  res: 'HD',
                  url: applyTemplate(rule.episodeUrlTemplate, { origin, id, season: sNum, episode: ep }),
                  toScrape: true,
                  scraperId: scraper.id,
                },
              ],
            };
          }),
        });
      }
      return seasons;
    }

    if (rule.mode === 'dom-episode-links') {
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const episodes = [];
      for (const a of doc.querySelectorAll('a[href]')) {
        const text = (a.textContent || '').trim();
        const href = a.getAttribute('href') || '';
        if (/(\d+)\s*[x×]\s*(\d+)/i.test(text) || /episodi|puntata|stagion/i.test(text)) {
          const absUrl = resolveUrl(href, channelUrl);
          if (absUrl) {
            episodes.push({
              title: text.slice(0, 40),
              links: [
                {
                  host: 'generic-episode',
                  label: text.slice(0, 30),
                  res: 'SD',
                  url: absUrl,
                  toScrape: true,
                  scraperId: scraper.id,
                },
              ],
            });
          }
        }
      }
      if (episodes.length === 0) return [];
      return [{ title: 'Episodi', number: 1, episodes }];
    }

    return [];
  }

  async getSeasonEpisodes({ channelUrl, season }) {
    if (Array.isArray(season?.episodes)) return season.episodes;
    if (!season?.url) return [];
    const cached = this._seasonCache.get(season.url);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.episodes;
    }

    const scraper = this.scrapers.find((s) => s.id === season.meta?.scraperId);
    if (!scraper || !scraper.series) return [];
    const rule = scraper.series;
    const origin = new URL(channelUrl).origin;

    const res = await this._httpGet(season.url, { Referer: `${origin}/` });
    const root = extractEmbeddedJson(res.data || '', rule);
    const episodesArr = root ? getByDotPath(root, rule.episodesPath || 'loadedSeason.episodes') : null;
    if (!Array.isArray(episodesArr)) return [];

    const cdnUrl = rule.cdnUrlPath ? getByDotPath(root, rule.cdnUrlPath) || '' : '';
    const titleId = getByDotPath(root, rule.loadedTitleIdPath || 'loadedSeason.title_id') || season.meta?.titleId;
    const reqField = rule.episodeRequireField;

    const episodes = episodesArr
      .filter((ep) => ep && (!reqField || Boolean(ep[reqField])))
      .map((ep) => {
        const epNum = ep.number < 10 ? `0${ep.number}` : String(ep.number);
        const code = `${season.number}x${epNum}`;
        const rawTitle = rule.episodeTitleField ? ep[rule.episodeTitleField] : ep.name;
        const rawPlot = rule.episodePlotField ? ep[rule.episodePlotField] : ep.plot;
        const rawDuration = rule.episodeDurationField ? ep[rule.episodeDurationField] : ep.duration;
        const images = ep[rule.episodeImagesField || 'images'];
        const img = pickImageFromArray(images, cdnUrl, ['cover', 'poster', 'cover_mobile', 'background']);
        return {
          code,
          number: ep.number,
          title: rawTitle ? decodeHtmlEntities(String(rawTitle).trim()) : `Episodio ${ep.number}`,
          plot: rawPlot ? decodeHtmlEntities(String(rawPlot).trim()) : '',
          duration: Number(rawDuration) > 0 ? Number(rawDuration) : 0,
          img,
          links: [
            {
              host: rule.episodeHost || 'playlist-episode',
              label: rule.episodeLabel || 'Stream',
              res: 'HD',
              url: applyTemplate(rule.episodeUrlTemplate, { origin, titleId, episodeId: ep.id }),
              toScrape: true,
              scraperId: scraper.id,
            },
          ],
        };
      });

    this._seasonCache.set(season.url, { episodes, ts: Date.now() });
    return episodes;
  }

  /**
   * Evaluate whether a search/browse item has playable content and compute a metadata/episode richness score.
   * Cached for 5 minutes so repeated searches are instant.
   * @returns {Promise<{ ok: boolean, score: number, episodesCount: number, seasonsCount: number }>}
   */
  async evaluatePlayability(item) {
    const empty = { ok: false, score: 0, episodesCount: 0, seasonsCount: 0 };
    if (!item || !item.url) return empty;
    if (item.directStreamUrl) {
      return { ok: true, score: 30 + (item.img ? 10 : 0), episodesCount: 0, seasonsCount: 0 };
    }
    const cacheKey = `${item.isSerieTv ? 'tv' : 'mv'}:${item.url}`;
    const cached = this._availabilityCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.result;
    }

    let result = { ...empty };
    try {
      if (item.isSerieTv) {
        const seasons = await this.getSeriesSeasons({ channelUrl: item.channelUrl, item });
        if (Array.isArray(seasons) && seasons.length > 0) {
          const eps = await this.getSeasonEpisodes({ channelUrl: item.channelUrl, season: seasons[0] });
          const epCount = Array.isArray(eps) ? eps.length : 0;
          if (epCount > 0) {
            const richMeta = eps.some((e) => Boolean(e.img || e.plot));
            const score =
              epCount * 100 +
              seasons.length * 25 +
              (item.img ? 10 : 0) +
              (richMeta ? 15 : 0);
            result = { ok: true, score, episodesCount: epCount, seasonsCount: seasons.length };
          }
        }
      } else {
        const html = await this._fetchItemPage(item);
        const scraper = this._pickScraper(html);
        if (scraper && scraper.movie) {
          const rule = scraper.movie;
          let ok = false;
          let linkBonus = 20;
          if (rule.mode === 'embedded-json-playlist') {
            const root = extractEmbeddedJson(html, rule);
            const idVal = root ? getByDotPath(root, rule.idPath || 'title.id') : null;
            const reqVal = rule.requirePath && root ? getByDotPath(root, rule.requirePath) : true;
            ok = Boolean(idVal && reqVal);
          } else if (rule.mode === 'regex-api-playlist') {
            const m = html.match(new RegExp(rule.idRegex));
            ok = Boolean(m && m[1]);
          } else if (rule.mode === 'host-scan') {
            const links = await this._scanHostLinks(html, item.channelUrl);
            ok = Array.isArray(links) && links.length > 0;
            linkBonus = (links?.length || 0) * 15;
          }
          if (ok) {
            const score = linkBonus + (item.img ? 10 : 0) + (item.year ? 5 : 0);
            result = { ok: true, score, episodesCount: 0, seasonsCount: 0 };
          }
        }
      }
    } catch (_e) {
      result = { ...empty };
    }

    this._availabilityCache.set(cacheKey, { result, ts: Date.now() });
    return result;
  }

  async hasPlayableContent(item) {
    const res = await this.evaluatePlayability(item);
    return res.ok;
  }

  async getEpisodeLinks({ channelUrl, episode }) {
    const first = episode && Array.isArray(episode.links) ? episode.links[0] : null;
    if (!first) return [];
    if (!first.toScrape) return rankHostLinks(episode.links, this.hosts);

    const scraper = this.scrapers.find((s) => s.id === first.scraperId);
    if (scraper?.series?.episodePlaylist) {
      const links = await resolvePlaylistJs(first.url, scraper.series.episodePlaylist, (u, h) => this._httpGet(u, h));
      return rankHostLinks(links, this.hosts);
    }

    const res = await this._httpGet(first.url, { Referer: channelUrl });
    return this._scanHostLinks(res.data || '', channelUrl);
  }

  async extractStream({ link, url, host, channelUrl }) {
    const resolvedLink = link || url;
    return extractHostStream({
      link: resolvedLink,
      host,
      channelUrl,
      hostDefs: this.hosts,
      httpGet: (u, h) => this._httpGet(u, h),
      httpPost: (u, b, h) => this._httpPost(u, b, h),
    });
  }
}

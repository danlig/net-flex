const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');

const { LocalStore, normalizeChannelUrl } = require('../src/local-store');
const { normalizePluginUrl, validatePluginBundle } = require('../src/plugin-schema');
const { performRequest } = require('../src/http-bridge');
const { HlsProxyState } = require('../src/hls-proxy');
const { startAppServer, parseServerArgs } = require('../src/server');

function makeSamplePlugin(overrides = {}) {
  return {
    schema: 'netflex-plugin/1',
    id: 'mock-bundle',
    name: 'Mock Provider Bundle',
    version: '1.0.0',
    channels: ['https://example.invalid'],
    hosts: [
      {
        id: 'host-a',
        label: 'Host A',
        priority: 90,
        patterns: ['host-a\\.invalid/e/([a-z0-9]+)'],
        strategy: 'unpack-media',
        embedUrlTemplate: 'https://host-a.invalid/e/{{id}}',
      },
      {
        id: 'host-b',
        label: 'Host B',
        priority: 60,
        patterns: ['host-b\\.invalid/v/([a-z0-9]+)'],
        strategy: 'direct',
      },
    ],
    scrapers: [
      {
        id: 'mock-embedded',
        priority: 100,
        searchPaths: ['/search?q=<query>'],
        browsePaths: ['/'],
        match: { htmlContains: 'app" data-page=' },
        list: {
          mode: 'embedded-json',
          attrMarker: 'data-page="',
          rootPath: 'props',
          itemsPath: 'titles',
          cdnUrlPath: 'cdn_url',
          tvField: 'type',
          tvValue: 'tv',
          movieUrlTemplate: '{{origin}}/watch/{{id}}',
          tvUrlTemplate: '{{origin}}/series/{{id}}-{{slug}}',
        },
        movie: { mode: 'host-scan' },
        series: { mode: 'dom-episode-links' },
      },
    ],
    ...overrides,
  };
}

test('LocalStore starts empty and manages channels, history, and plugins', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflex-store-'));
  const store = new LocalStore({ storePath: path.join(dir, 'store.json') });

  assert.deepEqual(store.getChannels(), []);
  assert.deepEqual(store.getPlugins(), []);
  assert.deepEqual(store.getHistory(), []);

  assert.equal(normalizeChannelUrl('example.invalid/'), 'https://example.invalid');
  const addedRes = store.addChannels(['example.invalid', 'https://example.invalid/']);
  assert.deepEqual(addedRes.channels, ['https://example.invalid']);

  const plugin = validatePluginBundle(makeSamplePlugin());
  store.upsertPlugin({ ...plugin, sourceUrl: 'https://pastebin.com/raw/abc123' });
  assert.equal(store.getPlugins().length, 1);
  assert.equal(store.getPlugins()[0].id, 'mock-bundle');
  assert.deepEqual(store.getPluginChannels(), ['https://example.invalid']);

  assert.equal(store.removePlugin('mock-bundle'), true);
  assert.equal(store.getPlugins().length, 0);
  assert.deepEqual(store.getPluginChannels(), []);

  for (let i = 1; i <= 42; i++) {
    store.upsertHistory({
      id: `item-${i}`,
      url: `https://example.invalid/${i}`,
      title: `Titolo ${i}`,
      channelUrl: 'https://example.invalid',
      positionSec: 120,
      durationSec: 3600,
    });
  }
  assert.equal(store.getHistory().length, 40);
  assert.equal(store.removeHistory('item-42'), true);
  assert.equal(store.getHistory().length, 39);

  // Watchlist & Favorites toggle
  const wl1 = store.toggleWatchlist({ url: 'https://example.invalid/s/1', title: 'Serie 1', isSerieTv: true });
  assert.equal(wl1.active, true);
  assert.equal(store.getWatchlist().length, 1);
  const wl2 = store.toggleWatchlist({ url: 'https://example.invalid/s/1', title: 'Serie 1', isSerieTv: true });
  assert.equal(wl2.active, false);
  assert.equal(store.getWatchlist().length, 0);

  const fav1 = store.toggleFavorite({ url: 'https://example.invalid/m/1', title: 'Film 1', isSerieTv: false });
  assert.equal(fav1.active, true);
  assert.equal(store.getFavorites().length, 1);
  assert.equal(store.removeFavorite('https://example.invalid/m/1'), true);
  assert.equal(store.getFavorites().length, 0);
});

test('plugin-schema normalizes Pastebin URLs and validates netflex-plugin/1 bundles', () => {
  assert.equal(normalizePluginUrl('https://pastebin.com/AbCd1234'), 'https://pastebin.com/raw/AbCd1234');
  assert.equal(normalizePluginUrl('https://pastebin.com/raw/AbCd1234'), 'https://pastebin.com/raw/AbCd1234');
  assert.throws(() => normalizePluginUrl('ftp://example.invalid/plugin.json'), /http/i);

  assert.throws(() => validatePluginBundle({ schema: 'wrong/1' }), /Schema/i);
  assert.throws(() => validatePluginBundle({ schema: 'netflex-plugin/1', id: 'x', name: 'X' }), /almeno un host/i);

  const valid = validatePluginBundle(makeSamplePlugin());
  assert.equal(valid.schema, 'netflex-plugin/1');
  assert.equal(valid.hosts.length, 2);
  assert.equal(valid.scrapers.length, 1);

  const bomValid = validatePluginBundle('\uFEFF' + JSON.stringify(makeSamplePlugin()));
  assert.equal(bomValid.id, 'mock-bundle');
});

test('http-bridge performs gzip request and enforces maxBytes guard', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/gzip') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' });
      res.end(zlib.gzipSync(Buffer.from(JSON.stringify({ ok: true, name: 'NET-Flex' }))));
      return;
    }
    if (req.url === '/large') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('x'.repeat(2048));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const okRes = await performRequest({ url: `http://127.0.0.1:${port}/gzip` });
    assert.equal(okRes.status, 200);
    assert.deepEqual(JSON.parse(okRes.data), { ok: true, name: 'NET-Flex' });

    await assert.rejects(
      () => performRequest({ url: `http://127.0.0.1:${port}/large`, maxBytes: 512 }),
      /maxBytes/i
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('HlsProxyState isolates headers and tokens per session id', () => {
  const hls = new HlsProxyState();
  const s1 = hls.createSession();
  const s2 = hls.createSession();

  assert.notEqual(s1, s2);
  hls.setHeaders({ Referer: 'https://site-one.invalid' }, s1);
  hls.setHeaders({ Referer: 'https://site-two.invalid' }, s2);
  hls.setToken('token=abc', ['host-a'], s1);
  hls.setToken('token=xyz', ['host-b'], s2);

  assert.equal(hls.getSession(s1).customHeaders.Referer, 'https://site-one.invalid');
  assert.equal(hls.getSession(s2).customHeaders.Referer, 'https://site-two.invalid');
  assert.equal(hls.getSession(s1).tokenQuery, 'token=abc');
  assert.equal(hls.getSession(s2).tokenQuery, 'token=xyz');
});

test('AppServer defaults to hosting-only mode and supports --lan binding', async () => {
  const srv = await startAppServer(0, {
    host: '0.0.0.0',
  });

  try {
    assert.equal(srv.host, '0.0.0.0');

    const health = await (await fetch(`${srv.origin}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.app, 'NET-Flex');
    assert.equal(health.engine, 'plugin-declarative');
    assert.equal(health.mode, 'hosting');
    assert.equal(health.extensionDownloadUrl, '/extension/net-flex-extension.zip');
    assert.equal(health.userscriptUrl, '/extension/net-flex-companion.user.js');

    const pluginsRes = await fetch(`${srv.origin}/api/plugins`);
    assert.equal(pluginsRes.status, 404);

    const preloadPath = path.join(__dirname, '..', 'src', 'electron-preload.js');
    assert.ok(fs.existsSync(preloadPath));
    const preloadSrc = fs.readFileSync(preloadPath, 'utf8');
    assert.ok(preloadSrc.includes('netflex-bridge'));
    assert.ok(preloadSrc.includes('electron-native'));
  } finally {
    srv.server.closeAllConnections?.();
    await new Promise((resolve) => srv.server.close(resolve));
  }
});

test('PluginEngineProvider and plugin-hosts work purely from declarative plugin definitions', async () => {
  const hostsMod = await import(
    pathToFileURL(path.resolve(__dirname, '../public/js/providers/plugin-hosts.js')).href
  );
  const providerMod = await import(
    pathToFileURL(path.resolve(__dirname, '../public/js/providers/plugin-provider.js')).href
  );

  const plugin = makeSamplePlugin();
  const engine = new providerMod.PluginEngineProvider();

  // Empty before plugin install
  assert.equal(engine.hasPlugins(), false);
  assert.deepEqual(await engine.searchChannel({ channelUrl: 'https://example.invalid', query: 'alpha' }), []);

  // Install plugin
  engine.setPlugins([plugin]);
  assert.equal(engine.hasPlugins(), true);

  const ranked = hostsMod.rankHostLinks(
    [
      { host: 'host-b', url: 'https://host-b.invalid/v/2', res: 'SD' },
      { host: 'host-a', url: 'https://host-a.invalid/e/1', res: 'SD' },
    ],
    plugin.hosts
  );
  assert.deepEqual(
    ranked.map((r) => r.host),
    ['host-a', 'host-b']
  );

  // Test declarative unpack-media strategy
  const packedHtml =
    "eval(function(p,a,c,k,e,d){while(c--){if(k[c]){p=p.replace(new RegExp('\\\\b'+c.toString(a)+'\\\\b','g'),k[c])}}return p}('0 1=\"2://3.4/5.6\";',7,7,'var|file|https|cdn|invalid|master|m3u8'.split('|'),0,{}))";
  const resolved = await hostsMod.extractHostStream({
    link: 'abc123',
    host: 'host-a',
    hostDefs: plugin.hosts,
    httpGet: async () => ({ status: 200, data: packedHtml }),
    httpPost: async () => ({ status: 200, data: '' }),
  });
  assert.equal(resolved.url, 'https://cdn.invalid/master.m3u8');

  // Test declarative embedded-json list parsing with poster + all/movie/series
  const pageData = {
    props: {
      cdn_url: 'https://cdn.example.invalid',
      titles: [
        {
          id: 1,
          slug: 'alpha-film',
          name: 'Alpha Film',
          type: 'movie',
          images: [{ filename: 'alpha.webp', type: 'poster' }],
        },
        {
          id: 2,
          slug: 'beta-show',
          name: 'Beta Show',
          type: 'tv',
          images: [{ filename: 'beta.webp', type: 'cover' }],
        },
      ],
    },
  };
  const mockHtml = `<div id="app" data-page="${JSON.stringify(pageData).replace(/"/g, '&quot;')}"></div>`;
  const scraper = engine._pickScraper(mockHtml);
  assert.equal(scraper.id, 'mock-embedded');

  const allItems = engine._parseListForRule(scraper, mockHtml, 'https://example.invalid', 'all');
  assert.equal(allItems.length, 2);
  assert.equal(allItems[0].img, 'https://cdn.example.invalid/images/alpha.webp');
  assert.equal(allItems[0].isSerieTv, false);
  assert.equal(allItems[1].img, 'https://cdn.example.invalid/images/beta.webp');
  assert.equal(allItems[1].isSerieTv, true);

  const moviesOnly = engine._parseListForRule(scraper, mockHtml, 'https://example.invalid', 'movie');
  assert.equal(moviesOnly.length, 1);
  assert.equal(moviesOnly[0].title, 'Alpha Film');

  // Empty series with seasons_count = 0 is filtered out when requirePositiveFieldForTv is set
  const strictPlugin = makeSamplePlugin();
  strictPlugin.scrapers[0].list.requirePositiveFieldForTv = 'seasons_count';
  strictPlugin.scrapers[0].series = {
    mode: 'embedded-json-seasons',
    attrMarker: 'data-page="',
    rootPath: 'props',
    cdnUrlPath: 'cdn_url',
    seasonsPath: 'title.seasons',
    seasonUrlTemplate: '{{origin}}/series/{{titleId}}-{{slug}}/season-{{season}}',
    episodesPath: 'loadedSeason.episodes',
    episodeTitleField: 'name',
    episodePlotField: 'plot',
    episodeDurationField: 'duration',
    episodeImagesField: 'images',
    episodeRequireField: 'scws_id',
    episodeUrlTemplate: '{{origin}}/iframe/{{titleId}}?episode_id={{episodeId}}',
  };
  engine.setPlugins([strictPlugin]);

  const emptySeriesPage = {
    props: {
      cdn_url: 'https://cdn.example.invalid',
      titles: [
        { id: 10, slug: 'empty-show', name: 'Empty Show', type: 'tv', seasons_count: 0 },
        { id: 11, slug: 'good-show', name: 'Good Show', type: 'tv', seasons_count: 1 },
      ],
    },
  };
  const strictHtml = `<div id="app" data-page="${JSON.stringify(emptySeriesPage).replace(/"/g, '&quot;')}"></div>`;
  const strictItems = engine._parseListForRule(engine._pickScraper(strictHtml), strictHtml, 'https://example.invalid', 'all');
  assert.equal(strictItems.length, 1);
  assert.equal(strictItems[0].title, 'Good Show');

  // Per-episode cover, plot, duration extraction
  const seasonData = {
    props: {
      cdn_url: 'https://cdn.example.invalid',
      loadedSeason: {
        title_id: 11,
        episodes: [
          {
            id: 501,
            number: 1,
            name: 'Pilot',
            plot: 'First episode plot',
            duration: 42,
            scws_id: 9001,
            images: [{ filename: 'ep1.webp', type: 'cover' }],
          },
          {
            id: 502,
            number: 2,
            name: 'Missing Stream',
            scws_id: null,
          },
        ],
      },
    },
  };
  engine._httpGet = async () => ({
    status: 200,
    data: `<div id="app" data-page="${JSON.stringify(seasonData).replace(/"/g, '&quot;')}"></div>`,
  });
  const eps = await engine.getSeasonEpisodes({
    channelUrl: 'https://example.invalid',
    season: { number: 1, url: 'https://example.invalid/series/11-good-show/season-1', meta: { titleId: 11, scraperId: 'mock-embedded' } },
  });
  assert.equal(eps.length, 1);
  assert.equal(eps[0].code, '1x01');
  assert.equal(eps[0].title, 'Pilot');
  assert.equal(eps[0].plot, 'First episode plot');
  assert.equal(eps[0].duration, 42);
  assert.equal(eps[0].img, 'https://cdn.example.invalid/images/ep1.webp');

  // evaluatePlayability gives higher score to series with more episodes
  const richSeriesEval = await engine.evaluatePlayability({
    url: 'https://example.invalid/series/11-good-show',
    title: 'Good Show',
    channelUrl: 'https://example.invalid',
    isSerieTv: true,
    img: 'https://cdn.example.invalid/images/good.webp',
  });
  // Inject a mock 1-season / 1-ep response; verify ok and score > 0
  engine.getSeriesSeasons = async () => [{ number: 1, url: 's1' }];
  engine.getSeasonEpisodes = async ({ season }) =>
    season.url === 'rich'
      ? [
          { code: '1x01', title: 'E1', img: 'x', plot: 'p', links: [] },
          { code: '1x02', title: 'E2', img: 'x', plot: 'p', links: [] },
          { code: '1x03', title: 'E3', img: 'x', plot: 'p', links: [] },
        ]
      : [{ code: '1x01', title: 'E1', links: [] }];

  engine.getSeriesSeasons = async ({ item }) => [{ number: 1, url: item.url.includes('rich') ? 'rich' : 'poor' }];
  const evalRich = await engine.evaluatePlayability({ url: 'https://a.invalid/rich', channelUrl: 'https://a.invalid', isSerieTv: true });
  const evalPoor = await engine.evaluatePlayability({ url: 'https://b.invalid/poor', channelUrl: 'https://b.invalid', isSerieTv: true });
  assert.equal(evalRich.ok, true);
  assert.equal(evalPoor.ok, true);
  assert.ok(evalRich.score > evalPoor.score);
  assert.equal(evalRich.episodesCount, 3);
  assert.equal(evalPoor.episodesCount, 1);
  assert.equal(richSeriesEval.ok, false); // first call had empty seasons from mock
});

test('parseServerArgs supports --hosting flag and defaults host to 0.0.0.0', () => {
  const res = parseServerArgs(['--hosting'], {});
  assert.equal(res.hosting, true);
  assert.equal(res.lan, true);
  assert.equal(res.host, '0.0.0.0');

  const resEnv = parseServerArgs([], { NETFLEX_HOSTING: '1', NETFLEX_HOST: '127.0.0.1' });
  assert.equal(resEnv.hosting, true);
  assert.equal(resEnv.host, '127.0.0.1');
});

test('Server --hosting mode disables backend APIs, serves static files & valid extension ZIP, and writes no store.json', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflex-hosting-'));
  const app = await startAppServer(0, { host: '127.0.0.1', hosting: true, dataDir });

  try {
    const healthRes = await fetch(`${app.origin}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'hosting');
    assert.equal(health.extensionDownloadUrl, '/extension/net-flex-extension.zip');
    assert.equal(health.userscriptUrl, '/extension/net-flex-companion.user.js');
    assert.equal(health.minExtensionVersion, '1.0.0');

    const zipRes = await fetch(`${app.origin}/extension/net-flex-extension.zip`);
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf[0], 0x50); // 'P'
    assert.equal(zipBuf[1], 0x4b); // 'K'
    assert.equal(zipBuf[2], 0x03);
    assert.equal(zipBuf[3], 0x04);
    const zipText = zipBuf.toString('latin1');
    assert.ok(zipText.includes('manifest.json'));
    assert.ok(zipText.includes('background.js'));
    assert.ok(zipText.includes('content.js'));
    assert.equal(zipText.includes('net-flex-companion.user.js'), false);

    const vmRes = await fetch(`${app.origin}/extension/net-flex-companion.user.js`);
    assert.equal(vmRes.status, 200);
    assert.ok((vmRes.headers.get('content-type') || '').includes('text/javascript'));
    const vmText = await vmRes.text();
    assert.ok(vmText.includes('==UserScript=='));
    assert.ok(vmText.includes('GM_xmlhttpRequest'));
    assert.ok(vmText.includes('netflex-page'));
    assert.ok(vmText.includes('HLS_FETCH'));

    for (const endpoint of ['/api/plugins', '/api/http', '/api/hls/start', '/api/img?url=https://example.com/a.jpg', '/api/history']) {
      const r = await fetch(`${app.origin}${endpoint}`);
      assert.equal(r.status, 404, `Expected 404 for ${endpoint} in --hosting mode`);
    }

    const htmlRes = await fetch(`${app.origin}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.ok(html.includes('<meta name="netflex-app" content="1"'));
    assert.ok(html.includes('id="disclaimer-gate"'));
    assert.ok(html.includes('id="disclaimer-checkbox"'));
    assert.ok(html.includes('id="btn-disclaimer-accept"'));
    assert.ok(html.includes('id="form-import-plugin-json"'));
    assert.ok(html.includes('id="input-plugin-json"'));
    assert.ok(html.includes('id="btn-player-vlc"'));
    assert.ok(html.includes('id="btn-player-m3u"'));
    assert.ok(html.includes('id="btn-player-copy-url"'));
    assert.ok(html.includes('id="player-stream-url"'));
    assert.ok(html.includes('id="lan-proxy-section"'));
    assert.ok(html.includes('id="btn-lan-proxy-toggle"'));
    assert.ok(html.includes('id="auth-gate"'));
    assert.ok(html.includes('id="btn-topbar-logout"'));
    assert.ok(html.includes('id="btn-account-switcher"'));
    assert.ok(html.includes('id="gate-account-bar"'));
    assert.ok(html.includes('id="btn-gate-logout"'));
    assert.ok(html.includes('id="auth-saved-accounts-wrap"'));
    assert.ok(html.includes('id="dialog-admin"'));
    assert.ok(html.includes('id="gate-remote-lan-box"'));
    assert.equal(html.includes('id="btn-install-pwa"'), false);
    assert.ok(html.includes('id="extension-gate"'));
    assert.ok(html.includes('id="usage-panel-browser"'));
    assert.ok(html.includes('id="usage-panel-android"'));
    assert.ok(html.includes('id="usage-panel-desktop"'));
    assert.ok(html.includes('data-dl="androidApk"'));
    assert.ok(html.includes('data-dl="winSetup"'));
    assert.ok(html.includes('data-dl="linuxAppImage"'));
    assert.ok(html.includes('https://github.com/danlig/net-flex/releases/download/v1.3.3/NET-Flex-v1.3.3-android.apk'));
    assert.ok(html.includes('https://chromewebstore.google.com/detail/violentmonkey/jinjaccalgkegednnccohejagnlnfdag'));
    assert.ok(html.includes('id="btn-copy-userscript"'));

    // Default hosting mode does not create any server-side LocalStore or use fetch()
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'server.js'), 'utf8');
    assert.equal(serverSrc.includes('local-store'), false);
    assert.equal(/\brequire\(['"]https['"]\)/.test(serverSrc), false);
    assert.equal(/\bfetch\s*\(/.test(serverSrc), false);

    assert.equal(fs.existsSync(path.join(dataDir, 'store.json')), false);
  } finally {
    await new Promise((resolve) => app.server.close(resolve));
  }
});

test('Companion extension manifest and PWA assets are valid', () => {
  const extDir = path.join(__dirname, '..', 'extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.ok(manifest.permissions.includes('declarativeNetRequest'));
  assert.ok(manifest.host_permissions.includes('<all_urls>'));
  assert.ok(manifest.background.service_worker === 'background.js');
  assert.ok(Array.isArray(manifest.background.scripts) && manifest.background.scripts.includes('background.js'));
  assert.ok(manifest.browser_specific_settings?.gecko?.id);
  assert.ok(fs.existsSync(path.join(extDir, 'background.js')));
  assert.ok(fs.existsSync(path.join(extDir, 'content.js')));

  const publicDir = path.join(__dirname, '..', 'public');
  const pwaManifest = JSON.parse(fs.readFileSync(path.join(publicDir, 'manifest.webmanifest'), 'utf8'));
  assert.equal(pwaManifest.display, 'standalone');
  for (const size of [192, 512]) {
    const iconBuf = fs.readFileSync(path.join(publicDir, 'icons', `icon-${size}.png`));
    assert.equal(iconBuf[0], 0x89);
    assert.equal(iconBuf[1], 0x50);
    assert.equal(iconBuf[2], 0x4e);
    assert.equal(iconBuf[3], 0x47);
    assert.equal(iconBuf.readUInt32BE(16), size);
    assert.equal(iconBuf.readUInt32BE(20), size);
  }
});

test('ClientStore (localStorage fallback) and client plugin-schema work for hosting mode', async () => {
  const { ClientStore } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'client-store.js')).href);
  const { validatePluginBundle } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'plugin-schema.js')).href);

  const mem = new Map();
  const mockLs = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
  };

  const store = new ClientStore({ indexedDB: null, localStorage: mockLs });
  const plugin = validatePluginBundle(makeSamplePlugin());
  await store.upsertPlugin({ ...plugin, sourceUrl: 'https://pastebin.com/raw/abc' });
  await store.upsertHistory({ id: 'h1', url: 'https://example.invalid/watch/1', title: 'Movie 1', positionSec: 120, durationSec: 600 });

  const backup = await store.exportBackup();
  assert.equal(backup.state.plugins.length, 1);
  assert.equal(backup.state.history.length, 1);

  const store2 = new ClientStore({ indexedDB: null, localStorage: { getItem: () => null, setItem: () => {} } });
  const restored = await store2.importBackup(JSON.stringify(backup));
  assert.equal(restored.plugins.length, 1);
  assert.equal(restored.history.length, 1);
  assert.deepEqual(restored.channels, ['https://example.invalid']);
});

test('Cloudflare Worker (src/worker.js) and wrangler.jsonc configure D1, UserSyncHub DO, and zero outbound fetch', async () => {
  const wranglerRaw = fs.readFileSync(path.join(__dirname, '..', 'wrangler.jsonc'), 'utf8');
  assert.ok(wranglerRaw.includes('"src/worker.js"'));
  assert.ok(wranglerRaw.includes('"./public"'));
  assert.ok(wranglerRaw.includes('"net-flex"'));
  assert.ok(wranglerRaw.includes('"773e216b-e049-4822-bc8a-e201b7cf897b"'));
  assert.ok(wranglerRaw.includes('"UserSyncHub"'));
  assert.ok(wranglerRaw.includes('"new_sqlite_classes"'));

  const workerPath = path.join(__dirname, '..', 'src', 'worker.js');
  const workerSrc = fs.readFileSync(workerPath, 'utf8');
  // Static audit: only handler fetch(), env.ASSETS.fetch(), and DO stub.fetch() are allowed — never global outbound fetch()
  const withoutAllowedFetch = workerSrc
    .replace(/async\s+fetch\s*\(/g, '')
    .replace(/env\.ASSETS\.fetch\s*\(/g, '')
    .replace(/stub\.fetch\s*\(/g, '');
  assert.equal(/\bfetch\s*\(/.test(withoutAllowedFetch), false);

  const workerMod = await import(pathToFileURL(workerPath).href);
  const worker = workerMod.default;
  assert.equal(typeof workerMod.UserSyncHub, 'function');
  let assetFetched = false;
  const mockEnv = {
    ASSETS: {
      fetch: async (req) => {
        assetFetched = true;
        return new Response(`asset:${new URL(req.url).pathname}`, { status: 200 });
      },
    },
  };

  const healthRes = await worker.fetch(new Request('https://netflex.example/api/health'), mockEnv);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.mode, 'hosting');
  assert.equal(health.extensionDownloadUrl, '/extension/net-flex-extension.zip');
  assert.equal(health.userscriptUrl, '/extension/net-flex-companion.user.js');

  const pluginsRes = await worker.fetch(new Request('https://netflex.example/api/plugins'), mockEnv);
  assert.equal(pluginsRes.status, 404);

  const rootRes = await worker.fetch(new Request('https://netflex.example/'), mockEnv);
  assert.equal(rootRes.status, 200);
  assert.equal(assetFetched, true);
  assert.equal(await rootRes.text(), 'asset:/');
});

test('Client zero-knowledge AES-256-GCM crypto-vault encrypts, decrypts, and rejects wrong password', async () => {
  const vaultMod = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'crypto-vault.js')).href);
  const salt = vaultMod.generateSaltBase64(16);
  const key = await vaultMod.deriveVaultKey('secret-pass-123', salt);
  const payload = { plugins: [makeSamplePlugin()], history: [{ id: '1', title: 'Test' }] };

  const { encryptedVault, vaultIv } = await vaultMod.encryptVault(payload, key);
  assert.ok(encryptedVault && vaultIv);
  assert.equal(encryptedVault.includes('mock-bundle'), false);

  const decrypted = await vaultMod.decryptVault(encryptedVault, vaultIv, key);
  assert.equal(decrypted.plugins.length, 1);
  assert.equal(decrypted.plugins[0].id, 'mock-bundle');
  assert.equal(decrypted.history[0].title, 'Test');

  const wrongKey = await vaultMod.deriveVaultKey('wrong-password', salt);
  await assert.rejects(() => vaultMod.decryptVault(encryptedVault, vaultIv, wrongKey));
});

test('Server --proxy mode enables HTTP/HLS proxy while keeping DB client-side', async () => {
  const parsed = parseServerArgs(['--proxy'], {});
  assert.equal(parsed.proxy, true);
  assert.equal(parsed.hosting, false);
  assert.equal(parsed.host, '0.0.0.0');

  const upstream = http.createServer((req, res) => {
    if (req.url === '/hello') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(`ref=${req.headers.referer || ''}`);
      return;
    }
    if (req.url === '/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end('#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n');
      return;
    }
    if (req.url === '/seg0.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end('TSDATA');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const upOrigin = `http://127.0.0.1:${upstream.address().port}`;

  const app = await startAppServer(0, {
    host: '127.0.0.1',
    proxy: true,
    sharedPlugins: [makeSamplePlugin()],
  });
  try {
    const health = await (await fetch(`${app.origin}/api/health`)).json();
    assert.equal(health.ok, true);
    assert.equal(health.mode, 'proxy');

    // Host shares its plugin config with LAN guest devices
    const hostCfg = await (await fetch(`${app.origin}/api/host-config`)).json();
    assert.equal(hostCfg.ok, true);
    assert.equal(hostCfg.plugins.length, 1);
    assert.equal(hostCfg.plugins[0].id, 'mock-bundle');

    // DB remains client-side (IndexedDB)
    const pluginsRes = await fetch(`${app.origin}/api/plugins`);
    assert.equal(pluginsRes.status, 404);

    // HTTP proxy forwards custom Referer
    const httpRes = await (await fetch(`${app.origin}/api/http`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `${upOrigin}/hello`, headers: { Referer: 'https://ref.test/' } }),
    })).json();
    assert.equal(httpRes.status, 200);
    assert.equal(httpRes.data, 'ref=https://ref.test/');

    // HLS proxy rewrites playlist and streams segment
    const startRes = await (await fetch(`${app.origin}/api/hls/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ headers: { Referer: 'https://ref.test/' } }),
    })).json();
    assert.ok(startRes.sid);

    const m3u8Res = await fetch(`${app.origin}/api/hls/proxy?sid=${startRes.sid}&url=${encodeURIComponent(`${upOrigin}/master.m3u8`)}`);
    assert.equal(m3u8Res.status, 200);
    const m3u8Text = await m3u8Res.text();
    assert.ok(m3u8Text.includes('/api/hls/proxy?'));
    assert.ok(m3u8Text.includes(encodeURIComponent(`${upOrigin}/seg0.ts`)));
  } finally {
    app.server.closeAllConnections?.();
    upstream.closeAllConnections?.();
    await new Promise((resolve) => app.server.close(resolve));
    await new Promise((resolve) => upstream.close(resolve));
  }
});

test('ClientStore isolates state per account namespace and preserves default namespace', async () => {
  const { ClientStore } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'client-store.js')).href);
  const { validatePluginBundle } = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'plugin-schema.js')).href);

  const mem = new Map();
  const mockLs = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };

  const store = new ClientStore({ indexedDB: null, localStorage: mockLs });
  const plugin = validatePluginBundle(makeSamplePlugin());

  await store.setNamespace('user:1');
  await store.upsertPlugin({ ...plugin, id: 'plugin-u1', name: 'Plugin U1' });
  await store.upsertHistory({ id: 'h1', url: 'https://example.invalid/watch/1', title: 'Movie U1' });
  assert.equal((await store.getPlugins()).length, 1);

  await store.setNamespace('user:2');
  assert.equal((await store.getPlugins()).length, 0);
  assert.equal((await store.getHistory()).length, 0);
  await store.upsertPlugin({ ...plugin, id: 'plugin-u2', name: 'Plugin U2' });

  await store.setNamespace('user:1');
  const u1Plugins = await store.getPlugins();
  assert.equal(u1Plugins.length, 1);
  assert.equal(u1Plugins[0].id, 'plugin-u1');
  assert.equal((await store.getHistory())[0].title, 'Movie U1');

  await store.setNamespace('');
  assert.equal((await store.getPlugins()).length, 0);
});

test('auth-sync manages multi-account sessions, legacy migration, 1-click switch, logout, and forget', async () => {
  const mem = new Map();
  const prevLs = globalThis.localStorage;
  const prevFetch = globalThis.fetch;

  const mockLs = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v)),
    removeItem: (k) => mem.delete(k),
  };

  // Seed a legacy v1 session for alice before importing/running restoreAuthSession
  mem.set(
    'netflex_auth_session_v1',
    JSON.stringify({
      token: 'tok-alice-legacy',
      user: { id: 1, username: 'alice', role: 'user', vaultSalt: 'AAAAAAAAAAAAAAAAAAAAAA==' },
      keyJwk: null,
      savedAt: 1000,
    })
  );

  const usersByToken = new Map([
    ['tok-alice-legacy', { id: 1, username: 'alice', role: 'user', vaultSalt: 'AAAAAAAAAAAAAAAAAAAAAA==' }],
  ]);

  globalThis.localStorage = mockLs;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const authHeader = (opts.headers && opts.headers.Authorization) || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';

    if (u.endsWith('/api/auth/me')) {
      const user = usersByToken.get(bearer);
      if (!user) {
        return new Response(JSON.stringify({ error: 'Non autenticato' }), { status: 401 });
      }
      return new Response(JSON.stringify({ ok: true, user }), { status: 200 });
    }
    if (u.endsWith('/api/auth/login')) {
      const body = JSON.parse(opts.body || '{}');
      const uname = body.username;
      const id = uname === 'bob' ? 2 : 1;
      const token = `tok-${uname}-${usersByToken.size + 1}`;
      const user = { id, username: uname, role: id === 1 ? 'admin' : 'user', vaultSalt: 'AAAAAAAAAAAAAAAAAAAAAA==' };
      usersByToken.set(token, user);
      return new Response(JSON.stringify({ ok: true, token, user }), { status: 200 });
    }
    if (u.endsWith('/api/auth/logout')) {
      if (bearer) usersByToken.delete(bearer);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  };

  try {
    const authMod = await import(pathToFileURL(path.join(__dirname, '..', 'public', 'js', 'auth-sync.js')).href);

    // 1. Legacy v1 session migrates to v2 and restores alice
    const restored = await authMod.restoreAuthSession();
    assert.equal(restored, true);
    assert.equal(authMod.getCurrentUser().username, 'alice');
    assert.equal(mem.has('netflex_auth_session_v1'), false);
    assert.equal(mem.has('netflex_auth_accounts_v2'), true);

    // 2. Login second account (bob) concurrently; alice remains connected
    await authMod.loginAccount('bob', 'password123');
    assert.equal(authMod.getCurrentUser().username, 'bob');
    let saved = authMod.getSavedAccounts();
    assert.equal(saved.length, 2);
    assert.equal(saved.find((a) => a.user.username === 'bob').isActive, true);
    assert.equal(saved.find((a) => a.user.username === 'alice').connected, true);
    assert.equal(saved.find((a) => a.user.username === 'alice').isActive, false);

    // 3. Switch back to alice in 1 click without password
    const switched = await authMod.switchAccount('1');
    assert.equal(switched.username, 'alice');
    assert.equal(authMod.getCurrentUser().username, 'alice');

    // 4. Logout active account (alice): alice stays remembered as signed_out, bob stays connected
    await authMod.logoutAccount();
    assert.equal(authMod.isAuthenticated(), false);
    saved = authMod.getSavedAccounts();
    assert.equal(saved.length, 2);
    assert.equal(saved.find((a) => a.user.username === 'alice').connected, false);
    assert.equal(saved.find((a) => a.user.username === 'bob').connected, true);

    // 5. Attempting to switch to signed-out alice throws ACCOUNT_SIGNED_OUT
    await assert.rejects(() => authMod.switchAccount('1'), (err) => err && err.code === 'ACCOUNT_SIGNED_OUT');

    // 6. Switch to connected bob succeeds, then logoutAllAccounts keeps both remembered & signed_out
    await authMod.switchAccount('2');
    assert.equal(authMod.getCurrentUser().username, 'bob');
    await authMod.logoutAllAccounts();
    assert.equal(authMod.isAuthenticated(), false);
    saved = authMod.getSavedAccounts();
    assert.equal(saved.length, 2);
    assert.ok(saved.every((a) => a.connected === false));

    // 7. Forget alice removes alice completely
    await authMod.forgetAccount('1');
    saved = authMod.getSavedAccounts();
    assert.equal(saved.length, 1);
    assert.equal(saved[0].user.username, 'bob');
  } finally {
    globalThis.localStorage = prevLs;
    globalThis.fetch = prevFetch;
  }
});

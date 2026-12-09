const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');

function loadPlaywright() {
  try {
    return require('playwright');
  } catch (_e) {
    const globalPaths = [
      '/home/gl1d3r/.nvm/versions/node/v22.9.0/lib/node_modules/playwright',
      '/usr/local/lib/node_modules/playwright',
    ];
    for (const p of globalPaths) {
      if (fs.existsSync(p)) return require(p);
    }
    throw new Error('Playwright not found. Install playwright to run E2E tests.');
  }
}

const { _electron: electron } = loadPlaywright();

(async () => {
  const appDir = path.resolve(__dirname, '..');
  const pluginFilePath =
    process.env.NETFLEX_E2E_PLUGIN || path.resolve(appDir, '../example-plugin.netflex.json');
  assert.ok(fs.existsSync(pluginFilePath), `External plugin file missing: ${pluginFilePath}`);

  const pluginJsonText = fs.readFileSync(pluginFilePath, 'utf8');
  const pluginHttpServer = http.createServer((req, res) => {
    if (req.url === '/test-plugin.netflex.json') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(pluginJsonText);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => pluginHttpServer.listen(0, '127.0.0.1', resolve));
  const pluginPort = pluginHttpServer.address().port;
  const pluginUrl = `http://127.0.0.1:${pluginPort}/test-plugin.netflex.json`;

  const electronBin = path.join(
    appDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'electron.cmd' : 'electron'
  );
  const tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'netflex-e2e-'));

  console.log('[E2E] Launching NET-Flex Electron from fresh state...');
  const electronApp = await electron.launch({
    executablePath: electronBin,
    args: [appDir, '--no-sandbox', `--user-data-dir=${tmpDataDir}`],
    env: {
      ...process.env,
      NETFLEX_TEST_INSTANCE: '1',
      NETFLEX_PORT: '0',
    },
  });

  const externalRequests = [];
  const consoleErrors = [];
  const pageErrors = [];

  try {
    const window = await electronApp.firstWindow();
    window.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    window.on('pageerror', (err) => {
      pageErrors.push(err.message || String(err));
    });
    window.on('request', (req) => {
      const url = req.url();
      if (
        !url.startsWith('http://127.0.0.1') &&
        !url.startsWith('http://localhost') &&
        !url.startsWith('data:') &&
        !url.startsWith('blob:')
      ) {
        externalRequests.push(url);
      }
    });

    await window.waitForSelector('.brand-name', { timeout: 15000 });
    const brandText = await window.locator('.brand-name').textContent();
    assert.equal(brandText.trim(), 'NET-Flex');

    // 0) Verify topbar cleanup (brand-home exists, no #btn-home, #btn-settings is icon-only gear) & empty initial state
    await window.waitForFunction(
      () => {
        const onboarding = document.getElementById('onboarding-section');
        const settingsBtn = document.getElementById('btn-settings');
        const brandHome = document.getElementById('btn-brand-home');
        return (
          onboarding &&
          !onboarding.classList.contains('hidden') &&
          brandHome &&
          !document.getElementById('btn-home') &&
          !document.getElementById('btn-player-mpv') &&
          settingsBtn &&
          settingsBtn.textContent.trim() === '' &&
          Boolean(settingsBtn.querySelector('svg'))
        );
      },
      null,
      { timeout: 10000 }
    );

    // 1) Import plugin from URL via Settings modal
    await window.click('#btn-onboarding-import');
    await window.fill('#input-plugin-url', pluginUrl);
    await window.click('#form-import-plugin-url button[type="submit"]');

    await window.waitForFunction(
      () => {
        const dlg = document.getElementById('dialog-settings');
        const count = document.getElementById('plugins-count');
        return (
          dlg &&
          !dlg.open &&
          count?.textContent?.trim() === '1' &&
          document.querySelectorAll('.media-card').length > 0
        );
      },
      null,
      { timeout: 25000 }
    );

    // 2) Test Watchlist & Favorites toggling on first card and viewing their tabs
    await window.locator('.media-card').first().locator('.card-action-btn').nth(0).click();
    await window.waitForFunction(
      () => document.getElementById('watchlist-count')?.textContent?.trim() === '1',
      null,
      { timeout: 10000 }
    );
    await window.locator('.media-card').first().locator('.card-action-btn').nth(1).click();
    await window.waitForFunction(
      () => document.getElementById('favorites-count')?.textContent?.trim() === '1',
      null,
      { timeout: 10000 }
    );

    await window.click('.view-tab[data-view="watchlist"]');
    await window.waitForFunction(() => document.querySelectorAll('.media-card').length === 1, null, { timeout: 5000 });

    await window.click('.view-tab[data-view="favorites"]');
    await window.waitForFunction(() => document.querySelectorAll('.media-card').length === 1, null, { timeout: 5000 });

    // Click brand logo to return Home
    await window.click('#btn-brand-home');
    await window.waitForFunction(
      () => document.querySelector('.view-tab[data-view="explore"]')?.classList.contains('active'),
      null,
      { timeout: 5000 }
    );

    // 3) Remove and re-import plugin via local file
    await window.click('#btn-settings');
    await window.click('#plugin-list .plugin-card button:has-text("Rimuovi")');
    await window.waitForFunction(
      () => document.getElementById('plugins-count')?.textContent?.trim() === '0',
      null,
      { timeout: 10000 }
    );

    await window.setInputFiles('#input-import-plugin-file', pluginFilePath);
    await window.waitForFunction(
      () => {
        const dlg = document.getElementById('dialog-settings');
        const count = document.getElementById('plugins-count');
        return dlg && !dlg.open && count?.textContent?.trim() === '1';
      },
      null,
      { timeout: 20000 }
    );

    // 4) Search "chiara" (with stream availability verification), 1-click playback & Cronologia view
    await window.fill('#search-input', 'chiara');
    await window.click('#search-form button[type="submit"]');

    await window.waitForFunction(
      () => document.querySelectorAll('.media-card').length > 0,
      null,
      { timeout: 30000 }
    );

    const chiaraCard = window.locator('.media-card', { hasText: /chiara/i }).first();
    await chiaraCard.click();

    await window.waitForFunction(
      () => {
        const dlg = document.getElementById('dialog-player');
        const video = document.getElementById('player-video');
        return dlg && dlg.open && video && video.readyState >= 2;
      },
      null,
      { timeout: 45000 }
    );

    await window.evaluate(async () => {
      const video = document.getElementById('player-video');
      if (video && video.paused) {
        await video.play().catch(() => {});
      }
    });

    await window.waitForFunction(
      () => {
        const video = document.getElementById('player-video');
        return video && video.currentTime > 0.5;
      },
      null,
      { timeout: 15000 }
    );

    await window.evaluate(() => {
      const video = document.getElementById('player-video');
      if (video) {
        video.currentTime = Math.min((video.duration || 120) - 5, 12);
      }
    });

    await window.waitForFunction(
      () => document.querySelectorAll('#continue-row .continue-card').length > 0,
      null,
      { timeout: 15000 }
    );

    // Verify fullscreen started automatically, exit fullscreen with Escape, then close player
    await window.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 5000 });
    await window.keyboard.press('Escape');
    await window.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
    if (await window.evaluate(() => Boolean(document.getElementById('dialog-player')?.open))) {
      await window.click('#btn-close-player');
    }

    // Verify Continue Watching was hidden during "chiara" search, then reappears on Home
    assert.equal(
      await window.evaluate(() => document.getElementById('continue-section')?.classList.contains('hidden')),
      true
    );
    await window.click('#btn-brand-home');
    await window.waitForFunction(
      () => !document.getElementById('continue-section')?.classList.contains('hidden'),
      null,
      { timeout: 10000 }
    );

    // Check History view
    await window.click('.view-tab[data-view="history"]');
    await window.waitForFunction(
      () => document.querySelectorAll('#history-list .history-row').length > 0,
      null,
      { timeout: 5000 }
    );

    // 5) Search "monster" -> Continue Watching MUST be hidden during search
    await window.fill('#search-input', 'monster');
    await window.click('#search-form button[type="submit"]');

    await window.waitForFunction(
      () =>
        document.getElementById('continue-section')?.classList.contains('hidden') &&
        Array.from(document.querySelectorAll('.media-card .media-badge')).some((b) =>
          /serie/i.test(b.textContent || '')
        ),
      null,
      { timeout: 35000 }
    );

    const monsterSeriesCard = window
      .locator('.media-card', { hasText: /monster/i })
      .filter({ has: window.locator('.media-badge', { hasText: /serie/i }) })
      .first();
    await monsterSeriesCard.click();

    await window.waitForFunction(
      () =>
        document.querySelectorAll('#detail-episodes .episode-card').length > 0 &&
        Boolean(document.querySelector('#detail-episodes .episode-card img')?.getAttribute('src')?.startsWith('/api/img?url=')),
      null,
      { timeout: 25000 }
    );

    await window.locator('#detail-episodes .episode-card').first().click();

    await window.waitForFunction(
      () => {
        const dlg = document.getElementById('dialog-player');
        const video = document.getElementById('player-video');
        const nextBtn = document.getElementById('btn-player-next');
        return dlg && dlg.open && video && video.readyState >= 2 && nextBtn && !nextBtn.hidden;
      },
      null,
      { timeout: 45000 }
    );

    assert.equal(pageErrors.length, 0, `Renderer had uncaught page errors: ${pageErrors.join(', ')}`);
    assert.equal(externalRequests.length, 0, `Renderer made external requests: ${externalRequests.join(', ')}`);

    await window.waitForFunction(() => Boolean(document.fullscreenElement), null, { timeout: 5000 });
    await window.keyboard.press('Escape');
    await window.waitForFunction(() => !document.fullscreenElement, null, { timeout: 5000 });
    if (await window.evaluate(() => Boolean(document.getElementById('dialog-player')?.open))) {
      await window.click('#btn-close-player');
    }
    await window.click('#btn-brand-home');
    await window.waitForFunction(
      () => !document.getElementById('continue-section')?.classList.contains('hidden'),
      null,
      { timeout: 10000 }
    );

    console.log('[E2E] NET-Flex v1.3 full E2E passed (fullscreen, no mpv, Continue Watching hidden on search)!');
    if (consoleErrors.length > 0) {
      console.warn('[E2E] Console errors observed:', consoleErrors);
    }
  } catch (err) {
    try {
      const diag = await electronApp.firstWindow().then((w) =>
        w.evaluate(() => {
          const v = document.getElementById('player-video');
          return {
            playerOpen: document.getElementById('dialog-player')?.open,
            playerTitle: document.getElementById('player-title')?.textContent,
            playerStatus: document.getElementById('player-status')?.textContent,
            readyState: v?.readyState,
            videoErr: v?.error?.message || v?.error?.code || null,
          };
        })
      );
      console.error('[E2E] Diagnostics on failure:', diag, 'PageErrors:', pageErrors, 'ConsoleErrors:', consoleErrors);
    } catch {}
    throw err;
  } finally {
    await electronApp.close();
    pluginHttpServer.closeAllConnections?.();
    await new Promise((resolve) => pluginHttpServer.close(resolve));
    fs.rmSync(tmpDataDir, { recursive: true, force: true });
  }
})();

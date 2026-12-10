const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { app, BrowserWindow, Menu, dialog, nativeTheme, session, ipcMain, shell } = require('electron');
const { startAppServer, parseServerArgs, isAdOrTrackerUrl } = require('./server');
const { performRequest, SimpleCookieJar } = require('./http-bridge');

const PREFERRED_PORT = Number(process.env.NETFLEX_PORT || 3107);
const DEFAULT_HOSTING_URL = 'https://net-flex.daniele-liguori.workers.dev/';
const EXT_VERSION = '1.0.0';

let mainWindow = null;
let serverInstance = null;
let lanProxyInstance = null;
let lanProxyToken = '';
let ipcRegistered = false;

const cookieJar = new SimpleCookieJar();
let activeHlsHeaders = {};

const skipSingleLock = process.env.NETFLEX_TEST_INSTANCE === '1';
const gotLock = skipSingleLock ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else if (!skipSingleLock) {
  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

function registerBridgeIpc() {
  if (ipcRegistered) return;
  ipcRegistered = true;

  ipcMain.handle('netflex-bridge', async (_event, { action, payload = {} }) => {
    try {
      switch (action) {
        case 'PING':
          return {
            ok: true,
            data: {
              version: EXT_VERSION,
              provider: 'electron-native',
              capabilities: ['http', 'hls-rules', 'img-rules', 'open-vlc', 'lan-proxy'],
            },
          };

        case 'HTTP_REQUEST': {
          const url = payload && payload.url ? String(payload.url) : '';
          if (!url || !/^https?:\/\//i.test(url)) {
            return { ok: false, error: 'URL non valido' };
          }
          if (isAdOrTrackerUrl(url)) {
            return { ok: true, data: { status: 204, headers: {}, data: '', url, blocked: true } };
          }
          const result = await performRequest({
            url,
            method: payload.method || 'GET',
            headers: payload.headers || {},
            body: payload.body ?? null,
            serializer: payload.serializer || 'urlencoded',
            cookieJar,
          });
          return {
            ok: true,
            data: {
              status: result.status,
              headers: result.headers,
              data: result.data,
              url: result.url,
            },
          };
        }

        case 'HLS_START':
          activeHlsHeaders = payload && payload.headers && typeof payload.headers === 'object'
            ? { ...payload.headers }
            : {};
          return { ok: true, data: { sid: 'electron', ok: true } };

        case 'HLS_CLEAR':
          activeHlsHeaders = {};
          return { ok: true, data: { ok: true } };

        case 'HLS_PROBE': {
          const url = payload && payload.url ? String(payload.url) : '';
          if (!url || !/^https?:\/\//i.test(url)) {
            return { ok: true, data: { isHls: false, contentType: '', finalUrl: url } };
          }
          try {
            const probeHeaders = {
              ...activeHlsHeaders,
              ...(payload.headers || {}),
              Range: 'bytes=0-255',
            };
            const res = await performRequest({
              url,
              method: 'GET',
              headers: probeHeaders,
              timeoutMs: 10000,
              maxBytes: 65536,
              cookieJar,
            });
            const ct = String((res.headers && res.headers['content-type']) || '').toLowerCase();
            const finalUrl = res.url || url;
            let pathname = '';
            try { pathname = new URL(finalUrl).pathname.toLowerCase(); } catch (_e) {}
            const isHls =
              ct.includes('mpegurl') ||
              ct.includes('m3u8') ||
              pathname.endsWith('.m3u8') ||
              String(res.data || '').trimStart().startsWith('#EXTM3U');
            return { ok: true, data: { isHls, contentType: ct, finalUrl } };
          } catch (_err) {
            return { ok: true, data: { isHls: false, contentType: '', finalUrl: url } };
          }
        }

        case 'IMG_INIT_RULES':
          return { ok: true, data: { ok: true } };

        case 'OPEN_VLC': {
          const url = payload && payload.url ? String(payload.url) : '';
          if (!url || !/^https?:\/\//i.test(url)) {
            return { ok: false, error: 'URL stream non valido' };
          }
          const title = (payload && payload.title ? String(payload.title) : 'NET-Flex').replace(/[\r\n]+/g, ' ');
          const hdrs = (payload && payload.headers && typeof payload.headers === 'object') ? payload.headers : {};
          const getHdr = (name) => {
            for (const [k, v] of Object.entries(hdrs)) {
              if (k.toLowerCase() === name && v) return String(v);
            }
            return '';
          };
          const args = [`--meta-title=${title}`];
          const referer = getHdr('referer');
          const ua = getHdr('user-agent');
          if (referer) args.push(`--http-referrer=${referer}`);
          if (ua) args.push(`--http-user-agent=${ua}`);
          args.push(url);

          const candidates = process.platform === 'darwin'
            ? ['/Applications/VLC.app/Contents/MacOS/VLC', 'vlc']
            : process.platform === 'win32'
            ? [
                'C:\\Program Files\\VideoLAN\\VLC\\vlc.exe',
                'C:\\Program Files (x86)\\VideoLAN\\VLC\\vlc.exe',
                'vlc',
              ]
            : ['vlc', '/usr/bin/vlc', '/snap/bin/vlc'];

          const launchCandidate = (idx) => new Promise((resolve) => {
            if (idx >= candidates.length) {
              resolve({ ok: false, error: 'VLC non trovato sul sistema. Installa VLC Media Player.' });
              return;
            }
            const bin = candidates[idx];
            if (path.isAbsolute(bin) && !fs.existsSync(bin)) {
              resolve(launchCandidate(idx + 1));
              return;
            }
            let settled = false;
            const child = spawn(bin, args, { detached: true, stdio: 'ignore' });
            child.once('error', (err) => {
              if (settled) return;
              settled = true;
              if (err && err.code === 'ENOENT') {
                resolve(launchCandidate(idx + 1));
              } else {
                resolve({ ok: false, error: err ? err.message : 'Errore avvio VLC' });
              }
            });
            child.once('spawn', () => {
              if (settled) return;
              settled = true;
              child.unref();
              resolve({ ok: true, data: { ok: true } });
            });
          });

          return await launchCandidate(0);
        }

        case 'LAN_PROXY_STATUS': {
          if (!lanProxyInstance) {
            return { ok: true, data: { running: false, port: 0, urls: [], lanToken: '' } };
          }
          const urls = lanProxyInstance.lanUrls && lanProxyInstance.lanUrls.length > 0
            ? lanProxyInstance.lanUrls
            : [lanProxyInstance.origin];
          return { ok: true, data: { running: true, port: lanProxyInstance.port, urls, lanToken: lanProxyToken } };
        }

        case 'LAN_PROXY_START': {
          const sharedPlugins = payload && Array.isArray(payload.plugins) ? payload.plugins : [];
          const sharedState = payload && payload.state && typeof payload.state === 'object' ? payload.state : null;
          if (!lanProxyInstance) {
            lanProxyToken = crypto.randomBytes(16).toString('hex');
            const preferredLanPort = Number(process.env.NETFLEX_LAN_PROXY_PORT || (PREFERRED_PORT + 1));
            lanProxyInstance = await startAppServer(preferredLanPort, {
              host: '0.0.0.0',
              proxy: true,
              lanToken: lanProxyToken,
              sharedPlugins,
              sharedState,
            });
          } else if (typeof lanProxyInstance.setSharedHostConfig === 'function') {
            lanProxyInstance.setSharedHostConfig({ plugins: sharedPlugins, state: sharedState });
          }
          const urls = lanProxyInstance.lanUrls && lanProxyInstance.lanUrls.length > 0
            ? lanProxyInstance.lanUrls
            : [lanProxyInstance.origin];
          return { ok: true, data: { running: true, port: lanProxyInstance.port, urls, lanToken: lanProxyToken } };
        }

        case 'LAN_PROXY_SYNC_CONFIG': {
          if (lanProxyInstance && typeof lanProxyInstance.setSharedHostConfig === 'function') {
            const sharedPlugins = payload && Array.isArray(payload.plugins) ? payload.plugins : [];
            const sharedState = payload && payload.state && typeof payload.state === 'object' ? payload.state : null;
            lanProxyInstance.setSharedHostConfig({ plugins: sharedPlugins, state: sharedState });
          }
          return { ok: true, data: { ok: true } };
        }

        case 'LAN_PROXY_STOP': {
          if (lanProxyInstance && lanProxyInstance.server) {
            try { lanProxyInstance.server.closeAllConnections?.(); } catch (_e) {}
            await new Promise((resolve) => {
              try { lanProxyInstance.server.close(() => resolve()); } catch (_e) { resolve(); }
            });
            lanProxyInstance = null;
            lanProxyToken = '';
          }
          return { ok: true, data: { running: false, port: 0, urls: [], lanToken: '' } };
        }

        default:
          return { ok: false, error: `Unknown action: ${action}` };
      }
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : 'Electron bridge error' };
    }
  });
}

function configureWebViewSession(appOrigin) {
  const appOriginLower = new URL(appOrigin).origin.toLowerCase();
  const filter = { urls: ['http://*/*', 'https://*/*'] };

  session.defaultSession.webRequest.onBeforeRequest(filter, (details, callback) => {
    if (isAdOrTrackerUrl(details.url)) {
      return callback({ cancel: true });
    }
    callback({});
  });

  session.defaultSession.webRequest.onBeforeSendHeaders(filter, (details, callback) => {
    let reqOrigin = '';
    try {
      reqOrigin = new URL(details.url).origin.toLowerCase();
    } catch (_e) {
      return callback({ requestHeaders: details.requestHeaders });
    }

    if (reqOrigin === appOriginLower) {
      return callback({ requestHeaders: details.requestHeaders });
    }

    const headers = { ...details.requestHeaders };
    if (details.resourceType === 'image') {
      for (const k of Object.keys(headers)) {
        if (k.toLowerCase() === 'referer') delete headers[k];
      }
      return callback({ requestHeaders: headers });
    }

    if (activeHlsHeaders && Object.keys(activeHlsHeaders).length > 0) {
      for (const [key, val] of Object.entries(activeHlsHeaders)) {
        if (val === undefined || val === null || val === '') continue;
        const lower = key.toLowerCase();
        if (lower === 'host' || lower === 'content-length') continue;
        for (const existingKey of Object.keys(headers)) {
          if (existingKey.toLowerCase() === lower) delete headers[existingKey];
        }
        headers[key] = String(val);
      }
    }

    callback({ requestHeaders: headers });
  });

  session.defaultSession.webRequest.onHeadersReceived(filter, (details, callback) => {
    let reqOrigin = '';
    try {
      reqOrigin = new URL(details.url).origin.toLowerCase();
    } catch (_e) {
      return callback({ responseHeaders: details.responseHeaders });
    }

    if (reqOrigin === appOriginLower) {
      return callback({ responseHeaders: details.responseHeaders });
    }

    const responseHeaders = { ...(details.responseHeaders || {}) };
    for (const k of Object.keys(responseHeaders)) {
      const lower = k.toLowerCase();
      if (
        lower === 'access-control-allow-origin' ||
        lower === 'access-control-allow-headers' ||
        lower === 'access-control-allow-methods'
      ) {
        delete responseHeaders[k];
      }
    }
    responseHeaders['Access-Control-Allow-Origin'] = ['*'];
    responseHeaders['Access-Control-Allow-Headers'] = ['*'];
    responseHeaders['Access-Control-Allow-Methods'] = ['GET, HEAD, OPTIONS'];

    callback({ responseHeaders });
  });
}

function buildMenu(appStartUrl) {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{ role: 'appMenu' }] : []),
    {
      label: 'Navigazione',
      submenu: [
        {
          label: 'Impostazioni e Plugin',
          accelerator: 'CmdOrCtrl+,',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents
                .executeJavaScript('window.__netflexApp && window.__netflexApp.openSettings()')
                .catch(() => {});
            }
          },
        },
        {
          label: 'Cerca',
          accelerator: 'CmdOrCtrl+F',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents
                .executeJavaScript('window.__netflexApp && window.__netflexApp.focusSearch()')
                .catch(() => {});
            }
          },
        },
        {
          label: 'Ricarica',
          accelerator: 'CmdOrCtrl+R',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.reloadIgnoringCache();
            }
          },
        },
        { type: 'separator' },
        {
          label: 'Cancella dati locali e cronologia',
          click: async () => {
            if (!mainWindow || mainWindow.isDestroyed()) return;
            const { response } = await dialog.showMessageBox(mainWindow, {
              type: 'warning',
              buttons: ['Annulla', 'Cancella'],
              defaultId: 0,
              cancelId: 0,
              title: 'Cancella dati',
              message: 'Vuoi cancellare tutti i plugin, canali salvati e cronologia?',
            });
            if (response === 1) {
              const ses = mainWindow.webContents.session;
              await ses.clearStorageData();
              await ses.clearCache();
              mainWindow.loadURL(appStartUrl);
            }
          },
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit', label: 'Esci' },
      ],
    },
    {
      label: 'Vista',
      submenu: [
        { role: 'togglefullscreen', label: 'Schermo intero' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'resetZoom' },
        { type: 'separator' },
        { role: 'toggleDevTools', label: 'Strumenti sviluppatore' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function createMainWindow() {
  nativeTheme.themeSource = 'dark';
  registerBridgeIpc();

  const envHostingUrl = (process.env.NETFLEX_HOSTING_URL || '').trim();
  const forceLocal = skipSingleLock || process.env.NETFLEX_LOCAL === '1' || envHostingUrl.toLowerCase() === 'local';

  async function startLocalFallback() {
    if (!serverInstance) {
      const { host, port, lan } = parseServerArgs();
      serverInstance = await startAppServer(port || PREFERRED_PORT, { host });
      if (lan && serverInstance.lanUrls && serverInstance.lanUrls.length > 0) {
        console.log('[NET-Flex] Exposed on local network (LAN):', serverInstance.lanUrls.join(', '));
      }
    }
    return {
      origin: serverInstance.origin,
      startUrl: `${serverInstance.origin}/`,
    };
  }

  let appOrigin;
  let appStartUrl;

  const remoteHostingUrl = !forceLocal ? (envHostingUrl || DEFAULT_HOSTING_URL) : '';
  if (remoteHostingUrl && /^https?:\/\//i.test(remoteHostingUrl)) {
    appOrigin = new URL(remoteHostingUrl).origin;
    appStartUrl = remoteHostingUrl;
  } else {
    ({ origin: appOrigin, startUrl: appStartUrl } = await startLocalFallback());
  }

  configureWebViewSession(appOrigin);
  buildMenu(appStartUrl);

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 760,
    minHeight: 540,
    title: 'NET-Flex',
    backgroundColor: '#141414',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'electron-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url && url.startsWith(appOrigin)) {
      return { action: 'allow' };
    }
    if (url && /^https?:\/\//i.test(url)) {
      shell.openExternal(url).catch(() => {});
    }
    return { action: 'deny' };
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await session.defaultSession.clearCache().catch(() => {});
  await session.defaultSession
    .clearStorageData({ storages: ['serviceworkers', 'cachestorage'] })
    .catch(() => {});
  try {
    await mainWindow.loadURL(appStartUrl);
  } catch (err) {
    if (!forceLocal && !serverInstance) {
      console.warn('[NET-Flex] Remote hosting unreachable, falling back to local bundle:', err && err.message ? err.message : err);
      ({ origin: appOrigin, startUrl: appStartUrl } = await startLocalFallback());
      configureWebViewSession(appOrigin);
      buildMenu(appStartUrl);
      await mainWindow.loadURL(appStartUrl);
    } else {
      throw err;
    }
  }
}

if (gotLock) {
  app.whenReady().then(createMainWindow).catch((err) => {
    console.error('[NET-Flex] Startup failed:', err);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (lanProxyInstance && lanProxyInstance.server) {
    try { lanProxyInstance.server.closeAllConnections?.(); } catch (_e) {}
    try { lanProxyInstance.server.close(); } catch (_e) {}
    lanProxyInstance = null;
  }
  if (serverInstance && serverInstance.server) {
    try { serverInstance.server.close(); } catch (_e) {}
    serverInstance = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createMainWindow();
  }
});

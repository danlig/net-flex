const { ipcRenderer } = require('electron');

const EXT_VERSION = '1.0.0';

window.addEventListener('message', async (event) => {
  if (event.source !== window) return;
  const msg = event.data;
  if (!msg || typeof msg !== 'object' || msg.source !== 'netflex-page' || !msg.id || !msg.action) {
    return;
  }

  try {
    const response = await ipcRenderer.invoke('netflex-bridge', {
      action: msg.action,
      payload: msg.payload || {},
    });
    if (!response || response.ok === false) {
      window.postMessage(
        {
          source: 'netflex-ext',
          id: msg.id,
          ok: false,
          error: (response && response.error) || 'Electron bridge error',
        },
        '*'
      );
      return;
    }
    window.postMessage(
      {
        source: 'netflex-ext',
        id: msg.id,
        ok: true,
        data: response.data,
      },
      '*'
    );
  } catch (err) {
    window.postMessage(
      {
        source: 'netflex-ext',
        id: msg.id,
        ok: false,
        error: err && err.message ? err.message : 'Electron IPC error',
      },
      '*'
    );
  }
});

function announceReady() {
  window.postMessage(
    {
      source: 'netflex-ext',
      type: 'ready',
      version: EXT_VERSION,
      provider: 'electron-native',
    },
    '*'
  );
}

announceReady();
window.addEventListener('DOMContentLoaded', announceReady, { once: true });

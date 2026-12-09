(() => {
  const extApi = typeof browser !== 'undefined' ? browser : chrome;
  const EXT_VERSION = '1.0.0';
  let activated = false;

  function isNetFlexPage() {
    return Boolean(document.querySelector('meta[name="netflex-app"][content="1"]'));
  }

  function sendToBackground(message) {
    if (typeof browser !== 'undefined' && browser.runtime && typeof browser.runtime.sendMessage === 'function') {
      return browser.runtime.sendMessage(message);
    }
    return new Promise((resolve, reject) => {
      extApi.runtime.sendMessage(message, (response) => {
        const lastErr = extApi.runtime.lastError;
        if (lastErr) {
          reject(new Error(lastErr.message || 'Extension runtime error'));
          return;
        }
        resolve(response);
      });
    });
  }

  function activateBridge() {
    if (activated) return;
    activated = true;

    window.addEventListener('message', async (event) => {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object' || msg.source !== 'netflex-page' || !msg.id || !msg.action) {
        return;
      }

      try {
        const response = await sendToBackground({
          action: msg.action,
          payload: msg.payload || {},
        });
        if (!response || response.ok === false) {
          window.postMessage(
            {
              source: 'netflex-ext',
              id: msg.id,
              ok: false,
              error: (response && response.error) || 'Extension request failed',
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
            error: err && err.message ? err.message : 'Extension communication error',
          },
          '*'
        );
      }
    });

    window.postMessage(
      {
        source: 'netflex-ext',
        type: 'ready',
        version: EXT_VERSION,
      },
      '*'
    );
  }

  function checkAndActivate() {
    if (activated) return true;
    if (isNetFlexPage()) {
      activateBridge();
      return true;
    }
    return false;
  }

  if (!checkAndActivate()) {
    const observer = new MutationObserver(() => {
      if (checkAndActivate()) {
        observer.disconnect();
      }
    });
    const root = document.documentElement || document;
    observer.observe(root, { childList: true, subtree: true });
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        checkAndActivate();
        observer.disconnect();
      },
      { once: true }
    );
  }
})();

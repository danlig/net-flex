import { api, isHostingMode, isProxyMode, getLanToken, hasHlsFetchBridge, hasNativeVlcBridge } from './api.js';

function createBridgeHlsLoader() {
  return class BridgeHlsLoader {
    constructor(config) {
      this.config = config;
      this.context = null;
      this.callbacks = null;
      this.stats = {
        aborted: false,
        loaded: 0,
        total: 0,
        retry: 0,
        chunkCount: 0,
        bwEstimate: 0,
        loading: { start: 0, first: 0, end: 0 },
        parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 },
      };
    }

    destroy() {
      this.abort();
    }

    abort() {
      this.stats.aborted = true;
    }

    load(context, _config, callbacks) {
      this.context = context;
      this.callbacks = callbacks;
      this.stats.aborted = false;
      this.stats.loading.start = performance.now();

      const headers = {};
      if (context.rangeStart !== undefined && context.rangeEnd !== undefined) {
        headers.Range = `bytes=${context.rangeStart}-${context.rangeEnd - 1}`;
      }
      const responseType = context.responseType === 'arraybuffer' ? 'arraybuffer' : 'text';

      api.hlsFetch(context.url, { responseType, headers })
        .then((res) => {
          if (this.stats.aborted) return;
          if (!res || res.status < 200 || res.status >= 300) {
            if (callbacks && typeof callbacks.onError === 'function') {
              callbacks.onError(
                { code: (res && res.status) || 0, text: `HTTP ${(res && res.status) || 0}` },
                context,
                null,
                this.stats
              );
            }
            return;
          }
          const now = performance.now();
          this.stats.loading.first = now;
          this.stats.loading.end = now;
          const byteLen = res.data instanceof ArrayBuffer
            ? res.data.byteLength
            : (typeof res.data === 'string' ? res.data.length : 0);
          this.stats.loaded = byteLen;
          this.stats.total = byteLen;
          if (callbacks && typeof callbacks.onSuccess === 'function') {
            callbacks.onSuccess(
              { url: res.url || context.url, data: res.data },
              this.stats,
              context,
              null
            );
          }
        })
        .catch((err) => {
          if (this.stats.aborted) return;
          if (callbacks && typeof callbacks.onError === 'function') {
            callbacks.onError(
              { code: 0, text: (err && err.message) || 'Bridge HLS fetch error' },
              context,
              null,
              this.stats
            );
          }
        });
    }
  };
}

let hlsLibPromise = null;

export function loadHlsJs() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLibPromise) return hlsLibPromise;
  hlsLibPromise = new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = '/vendor/hls.min.js';
    s.onload = () => resolve(window.Hls || null);
    s.onerror = () => resolve(null);
    document.head.appendChild(s);
  });
  return hlsLibPromise;
}

function isIosOrIpadOs() {
  const ua = navigator.userAgent || '';
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints || 0) > 1);
}

function isLocalhostClient() {
  const h = window.location.hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1';
}

export class StreamPlayerController {
  constructor(els) {
    this.els = els;
    this.hlsInstance = null;
    this.currentStream = null;
    this.currentTitle = '';
    this.currentHeaders = {};
    this.hosts = [];
    this.activeHostIdx = 0;
    this.extractFn = null;
    this.onProgressCb = null;
    this.onNextEpisodeCb = null;
    this._playToken = 0;
    this._lastProgressSentAt = 0;

    this.els.dialog.addEventListener('close', () => {
      this.els.dialog.returnValue = '';
      if (window.AndroidBridge && typeof window.AndroidBridge.exitPlayerFullscreen === 'function') {
        try { window.AndroidBridge.exitPlayerFullscreen(); } catch (_e) {}
      }
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
      this._emitProgress(true);
      this.stop();
    });

    this.els.detachedBtn.addEventListener('click', () => this.launchDetached());
    if (this.els.copyUrlBtn) {
      this.els.copyUrlBtn.addEventListener('click', () => this.copyStreamUrl());
    }
    if (this.els.urlSelectBtn) {
      this.els.urlSelectBtn.addEventListener('click', () => this.copyStreamUrl());
    }
    if (this.els.vlcBtn) {
      this.els.vlcBtn.addEventListener('click', () => this.launchVlc());
    }
    if (this.els.m3uBtn) {
      this.els.m3uBtn.addEventListener('click', () => this.downloadM3uPlaylist());
    }
    if (isHostingMode() && this.els.detachedBtn) {
      this.els.detachedBtn.hidden = true;
    }
    this.els.nextBtn.addEventListener('click', () => {
      if (typeof this.onNextEpisodeCb === 'function') this.onNextEpisodeCb();
    });

    this.els.hostSelect.addEventListener('change', () => {
      const idx = Number(this.els.hostSelect.value);
      if (Number.isFinite(idx)) {
        this._tryPlayHostAt(idx, this._playToken, 0);
      }
    });

    this.els.video.addEventListener('timeupdate', () => this._emitProgress(false));
    this.els.video.addEventListener('pause', () => this._emitProgress(true));

    window.addEventListener('keydown', (e) => {
      if (!this.els.dialog.open) return;
      const tag = document.activeElement && document.activeElement.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (this.els.video.paused) this.els.video.play().catch(() => {});
        else this.els.video.pause();
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        else this.els.video.requestFullscreen?.().catch(() => {});
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        this.els.video.currentTime = Math.min(this.els.video.duration || Infinity, this.els.video.currentTime + 10);
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        this.els.video.currentTime = Math.max(0, this.els.video.currentTime - 10);
      }
    });
  }

  _emitProgress(force) {
    if (typeof this.onProgressCb !== 'function') return;
    const now = Date.now();
    if (!force && now - this._lastProgressSentAt < 5000) return;
    const ct = this.els.video.currentTime;
    const dur = this.els.video.duration;
    if (!Number.isFinite(ct) || ct < 1) return;
    this._lastProgressSentAt = now;
    this.onProgressCb({
      currentTime: ct,
      duration: Number.isFinite(dur) ? dur : 0,
    });
  }

  setStatus(msg, isError = false) {
    if (!msg) {
      this.els.statusEl.hidden = true;
      this.els.statusEl.textContent = '';
      return;
    }
    this.els.statusEl.hidden = false;
    this.els.statusEl.dataset.error = isError ? '1' : '0';
    this.els.statusEl.textContent = msg;
  }

  openLoading(title) {
    this._playToken += 1;
    this.stopMediaOnly();
    if (this.els.detachedBtn) {
      this.els.detachedBtn.hidden = isHostingMode() || isProxyMode();
    }
    this.currentTitle = title || 'NET-Flex';
    this.els.titleEl.textContent = this.currentTitle;
    this.els.hostSelect.hidden = true;
    this.els.nextBtn.hidden = true;
    if (this.els.copyUrlBtn) this.els.copyUrlBtn.hidden = true;
    if (this.els.vlcBtn) this.els.vlcBtn.hidden = true;
    if (this.els.m3uBtn) this.els.m3uBtn.hidden = true;
    if (this.els.urlBar) this.els.urlBar.classList.add('hidden');
    if (this.els.urlInput) this.els.urlInput.value = '';
    this.setStatus('Ricerca sorgente migliore...');
    if (!this.els.dialog.open) {
      this.els.dialog.showModal();
    }
    this._enterAndroidFullscreen();
    return this._playToken;
  }

  setHosts(hosts = [], activeIdx = 0) {
    this.hosts = Array.isArray(hosts) ? hosts : [];
    this.activeHostIdx = activeIdx;
    const sel = this.els.hostSelect;
    sel.replaceChildren();
    if (this.hosts.length < 2) {
      sel.hidden = true;
      return;
    }
    this.hosts.forEach((h, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = `Sorgente ${idx + 1}: ${h.label || h.host}${h.res ? ` (${h.res})` : ''}`;
      if (idx === activeIdx) opt.selected = true;
      sel.appendChild(opt);
    });
    sel.hidden = false;
  }

  /**
   * Play a list of ranked hosts with automatic fallback on extraction or playback error.
   */
  async playWithAutoFallback({
    hosts,
    title,
    extractFn,
    startAtSec = 0,
    hasNextEpisode = false,
    onNextEpisode = null,
    onProgress = null,
    token = null,
  }) {
    const activeToken = token ?? this.openLoading(title);
    this.hosts = Array.isArray(hosts) ? hosts : [];
    this.extractFn = extractFn;
    this.onProgressCb = onProgress;
    this.onNextEpisodeCb = onNextEpisode;
    this.els.nextBtn.hidden = !hasNextEpisode;

    if (this.hosts.length === 0) {
      this.setStatus('Nessuna sorgente streaming disponibile per questo titolo.', true);
      return;
    }

    this.setHosts(this.hosts, 0);
    await this._tryPlayHostAt(0, activeToken, startAtSec);
  }

  async _tryPlayHostAt(idx, token, startAtSec = 0) {
    if (token !== this._playToken) return;
    if (idx >= this.hosts.length) {
      this.setStatus('Nessuna sorgente funzionante trovata al momento.', true);
      return;
    }

    this.activeHostIdx = idx;
    if (this.els.hostSelect && !this.els.hostSelect.hidden) {
      this.els.hostSelect.value = String(idx);
    }

    if (idx > 0) {
      this.setStatus(`Sto provando un'altra sorgente (${idx + 1}/${this.hosts.length})...`);
    } else {
      this.setStatus('Avvio riproduzione...');
    }

    try {
      const resolved = await this.extractFn(this.hosts[idx]);
      if (token !== this._playToken) return;
      const ok = await this._startStream({
        url: resolved.url,
        headers: resolved.headers || {},
        startAtSec,
        token,
      });
      if (!ok && token === this._playToken) {
        await this._tryPlayHostAt(idx + 1, token, startAtSec);
      }
    } catch (_err) {
      if (token === this._playToken) {
        await this._tryPlayHostAt(idx + 1, token, startAtSec);
      }
    }
  }

  async _startStream({ url, headers = {}, startAtSec = 0, token }) {
    this.stopMediaOnly();
    this.currentHeaders = headers || {};

    const hosting = isHostingMode();
    const startRes = await api.hlsStart(headers).catch(() => ({ sid: '' }));
    const sid = startRes.sid || '';
    const lanTok = getLanToken();
    const ltPart = lanTok ? `lt=${encodeURIComponent(lanTok)}&` : '';
    const proxiedUrl = startRes && startRes.proxyPrefix
      ? `${startRes.proxyPrefix}${encodeURIComponent(url)}`
      : (hosting
          ? url
          : (url.includes('/api/hls/')
              ? url
              : `/api/hls/proxy?${sid ? `sid=${encodeURIComponent(sid)}&` : ''}${ltPart}url=${encodeURIComponent(url)}`));
    const externalUrl = isProxyMode()
      ? new URL(proxiedUrl, window.location.origin).toString()
      : url;
    this.currentStream = { rawUrl: url, proxiedUrl, externalUrl, sid };
    if (this.els.urlInput) this.els.urlInput.value = externalUrl;
    if (this.els.copyUrlBtn) this.els.copyUrlBtn.hidden = false;
    if (this.els.vlcBtn) this.els.vlcBtn.hidden = false;
    if (this.els.m3uBtn) this.els.m3uBtn.hidden = !isIosOrIpadOs();

    const isObviousHls = /\.m3u8(\?|#|$)/i.test(url) || url.includes('/api/hls/');
    let useHls = isObviousHls;
    if (!useHls) {
      try {
        const probe = await api.hlsProbe(url, sid);
        useHls = Boolean(probe && probe.isHls);
      } catch (_e) {
        useHls = false;
      }
    }

    if (token !== this._playToken) return false;

    const applyResume = () => {
      if (startAtSec > 5 && Number.isFinite(this.els.video.duration) && startAtSec < this.els.video.duration - 10) {
        this.els.video.currentTime = startAtSec;
      }
    };

    if (useHls) {
      const Hls = await loadHlsJs();
      if (token !== this._playToken) return false;
      if (Hls && Hls.isSupported()) {
        return new Promise((resolve) => {
          let settled = false;
          const hlsConfig = isHostingMode() && hasHlsFetchBridge()
            ? { loader: createBridgeHlsLoader() }
            : undefined;
          this.hlsInstance = new Hls(hlsConfig);
          this.hlsInstance.on(Hls.Events.ERROR, (_ev, data) => {
            if (data && data.fatal && !settled) {
              settled = true;
              resolve(false);
            }
          });
          this.hlsInstance.loadSource(proxiedUrl);
          this.hlsInstance.attachMedia(this.els.video);
          this.hlsInstance.on(Hls.Events.MANIFEST_PARSED, () => {
            if (settled) return;
            settled = true;
            this.setStatus('');
            applyResume();
            this._enterFullscreen();
            this.els.video.play().catch(() => {});
            resolve(true);
          });
        });
      }
    }

    return new Promise((resolve) => {
      let settled = false;
      this.els.video.src = proxiedUrl;
      this.els.video.onloadedmetadata = () => {
        if (settled) return;
        settled = true;
        this.setStatus('');
        applyResume();
        this._enterFullscreen();
        this.els.video.play().catch(() => {});
        resolve(true);
      };
      this.els.video.onerror = () => {
        if (settled) return;
        settled = true;
        resolve(false);
      };
      this.els.video.play().catch(() => {});
    });
  }

  stopMediaOnly() {
    if (this.hlsInstance) {
      this.hlsInstance.destroy();
      this.hlsInstance = null;
    }
    if (isHostingMode()) {
      api.hlsClear().catch(() => {});
    }
    this.els.video.onloadedmetadata = null;
    this.els.video.onerror = null;
    this.els.video.pause();
    this.els.video.removeAttribute('src');
    this.els.video.load();
  }

  _enterAndroidFullscreen() {
    if (window.AndroidBridge && typeof window.AndroidBridge.enterPlayerFullscreen === 'function') {
      try { window.AndroidBridge.enterPlayerFullscreen(); } catch (_e) {}
    }
  }

  _enterFullscreen() {
    this._enterAndroidFullscreen();
    if (document.fullscreenElement) return;
    const target = this.els.video;
    if (target && typeof target.requestFullscreen === 'function') {
      target.requestFullscreen().catch(() => {});
    }
  }

  stop() {
    this._playToken += 1;
    this.stopMediaOnly();
    this.currentStream = null;
    if (this.els.copyUrlBtn) this.els.copyUrlBtn.hidden = true;
    if (this.els.vlcBtn) this.els.vlcBtn.hidden = true;
    if (this.els.m3uBtn) this.els.m3uBtn.hidden = true;
    if (this.els.urlBar) this.els.urlBar.classList.add('hidden');
    if (this.els.urlInput) this.els.urlInput.value = '';
    this.setStatus('');
  }

  _showUrlBar(url) {
    if (this.els.urlInput) this.els.urlInput.value = url;
    if (this.els.urlBar) this.els.urlBar.classList.remove('hidden');
  }

  _triggerSchemeUrl(schemeUrl) {
    const a = document.createElement('a');
    a.href = schemeUrl;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async copyStreamUrl() {
    if (!this.currentStream || !this.currentStream.rawUrl) return;
    const url = this.currentStream.externalUrl || this.currentStream.rawUrl;
    this._showUrlBar(url);

    let copied = false;
    if (this.els.urlInput) {
      this.els.urlInput.focus();
      this.els.urlInput.select();
      this.els.urlInput.setSelectionRange?.(0, url.length);
      try {
        copied = document.execCommand('copy');
      } catch (_e) {}
    }
    if (!copied && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(url);
        copied = true;
      } catch (_e) {}
    }

    if (this.els.copyUrlBtn) {
      const orig = '📋 Copia URL';
      this.els.copyUrlBtn.textContent = copied ? '✓ Copiato!' : '📋 Mostra URL';
      setTimeout(() => {
        if (this.els.copyUrlBtn) this.els.copyUrlBtn.textContent = orig;
      }, 2200);
    }

    this.setStatus(
      copied
        ? 'URL flusso copiato! Incollalo in VLC → Apri flusso di rete.'
        : 'URL flusso mostrato sotto: seleziona e copia manualmente per VLC.'
    );
  }

  async downloadM3uPlaylist() {
    if (!this.currentStream || !this.currentStream.rawUrl) return;
    this.els.video.pause();

    const url = this.currentStream.externalUrl || this.currentStream.rawUrl;
    const title = this.currentTitle || 'NET-Flex';
    const headers = this.currentHeaders || {};
    const getHeader = (name) => {
      for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() === name && v) return String(v);
      }
      return '';
    };
    const referer = getHeader('referer');
    const customUa = getHeader('user-agent');

    const lines = ['#EXTM3U', `#EXTINF:-1,${title.replace(/[\r\n]+/g, ' ')}`];
    if (referer) lines.push(`#EXTVLCOPT:http-referrer=${referer}`);
    if (customUa) lines.push(`#EXTVLCOPT:http-user-agent=${customUa}`);
    lines.push(url);

    const blob = new Blob([lines.join('\n') + '\n'], { type: 'audio/x-mpegurl' });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const safeName = title.replace(/[^a-z0-9._-]+/gi, '_').replace(/^_+|_+$/g, '') || 'netflex-stream';
    a.href = blobUrl;
    a.download = `${safeName}.m3u`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);

    try {
      await navigator.clipboard?.writeText(url);
    } catch (_e) {}
    this.setStatus('Playlist .m3u scaricata (aprila con VLC / nPlayer) — URL copiato negli appunti.');
  }

  async launchVlc() {
    if (!this.currentStream || !this.currentStream.rawUrl) return;
    this.els.video.pause();

    const url = this.currentStream.externalUrl || this.currentStream.rawUrl;
    const title = this.currentTitle || 'NET-Flex';
    const headers = this.currentHeaders || {};

    if (hasNativeVlcBridge()) {
      try {
        await api.openVlc({ url, title, headers });
        this.setStatus('Avviato in VLC.');
      } catch (err) {
        this.setStatus(`VLC: ${err.message}`, true);
      }
      return;
    }

    const ua = navigator.userAgent || '';
    if (/Android/i.test(ua)) {
      const scheme = /^http:\/\//i.test(url) ? 'http' : 'https';
      const stripped = url.replace(/^https?:\/\//i, '');
      const intentUrl =
        `intent://${stripped}#Intent;scheme=${scheme};type=video/*;package=org.videolan.vlc;S.title=${encodeURIComponent(title)};end`;
      this._showUrlBar(url);
      this.setStatus('Apertura in VLC per Android (o copia URL sotto)...');
      this._triggerSchemeUrl(intentUrl);
      return;
    }

    if (isIosOrIpadOs()) {
      this._showUrlBar(url);
      this.setStatus('Apertura in VLC per iOS/iPadOS (o copia URL sotto)...');
      this._triggerSchemeUrl(`vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}`);
      return;
    }

    await this.downloadM3uPlaylist();
  }

  async launchDetached() {
    if (!this.currentStream) return;
    this.els.video.pause();
    try {
      const res = await api.openDetached({
        url: this.currentStream.rawUrl,
        title: this.currentTitle,
        headers: this.currentHeaders,
      });
      if (res.ok && res.playerUrl && !navigator.userAgent.includes('Electron')) {
        window.open(res.playerUrl, '_blank', 'width=1100,height=640');
      }
    } catch (err) {
      this.setStatus(`Errore finestra separata: ${err.message}`, true);
    }
  }
}

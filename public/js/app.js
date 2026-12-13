import {
  api,
  initApiMode,
  isHostingMode,
  isProxyMode,
  isAuthRequired,
  hasRealtimeSyncHub,
  getLanToken,
  hasLanProxyBridge,
  getHostingConfig,
  checkExtension,
  onExtensionReady,
  initExtensionImgRules,
  exportLocalBackup,
  importLocalBackup,
  setClientStoreNamespace,
} from './api.js';
import {
  restoreAuthSession,
  loginAccount,
  registerAccount,
  logoutAccount,
  logoutAllAccounts,
  switchAccount,
  forgetAccount,
  getSavedAccounts,
  changeAccountPassword,
  getCurrentUser,
  isAuthenticated,
  pullEncryptedVault,
  pushEncryptedVaultNow,
  cancelPendingVaultPush,
  adminApi,
  setSyncHandlers,
  connectSyncHub,
  disconnectSyncHub,
  reportProxyStateToHub,
  fetchLanNodesHttp,
  requestRemoteLanStart,
  getDeviceId,
} from './auth-sync.js';
import { ProviderRegistry } from './providers/provider-interface.js';
import { PluginEngineProvider } from './providers/plugin-provider.js';
import { StreamPlayerController } from './player.js';

const registry = new ProviderRegistry();
registry.register(new PluginEngineProvider());
const provider = registry.getActive();

const state = {
  channels: [],
  plugins: [],
  activeView: 'explore', // 'explore' | 'watchlist' | 'favorites' | 'history'
  contentType: 'all',
  query: '',
  results: [],
  history: [],
  watchlist: [],
  favorites: [],
  searchAbort: null,
  currentSeries: null,
  currentSeasons: [],
  activeSeasonIndex: 0,
  currentEpisodes: [],
};

const els = {
  topbar: document.querySelector('.topbar'),
  appShell: document.querySelector('.app-shell'),
  btnBrandHome: document.getElementById('btn-brand-home'),
  btnSettings: document.getElementById('btn-settings'),
  topbarAccountControls: document.getElementById('topbar-account-controls'),
  btnAccountSwitcher: document.getElementById('btn-account-switcher'),
  topbarAccountAvatar: document.getElementById('topbar-account-avatar'),
  topbarAccountName: document.getElementById('topbar-account-name'),
  accountSwitcherMenu: document.getElementById('account-switcher-menu'),
  dropdownAccountName: document.getElementById('dropdown-account-name'),
  dropdownAccountRole: document.getElementById('dropdown-account-role'),
  topbarAccountsList: document.getElementById('topbar-accounts-list'),
  btnTopbarAddAccount: document.getElementById('btn-topbar-add-account'),
  btnTopbarAdmin: document.getElementById('btn-topbar-admin'),
  btnTopbarLogoutAll: document.getElementById('btn-topbar-logout-all'),
  btnTopbarLogout: document.getElementById('btn-topbar-logout'),
  pluginsCount: document.getElementById('plugins-count'),
  btnOnboardingImport: document.getElementById('btn-onboarding-import'),

  searchForm: document.getElementById('search-form'),
  searchInput: document.getElementById('search-input'),
  segButtons: Array.from(document.querySelectorAll('.seg-btn')),

  viewTabs: Array.from(document.querySelectorAll('.view-tab')),
  watchlistCount: document.getElementById('watchlist-count'),
  favoritesCount: document.getElementById('favorites-count'),
  historyCount: document.getElementById('history-count'),

  statusBar: document.getElementById('status-bar'),
  statusText: document.getElementById('status-text'),
  btnStatusClose: document.getElementById('btn-status-close'),

  onboardingSection: document.getElementById('onboarding-section'),
  continueSection: document.getElementById('continue-section'),
  continueRow: document.getElementById('continue-row'),
  catalogSection: document.getElementById('catalog-section'),
  catalogHeading: document.getElementById('catalog-heading'),
  catalogMeta: document.getElementById('catalog-meta'),
  catalogGrid: document.getElementById('catalog-grid'),
  catalogLoading: document.getElementById('catalog-loading'),
  catalogLoadingText: document.getElementById('catalog-loading-text'),
  catalogEmpty: document.getElementById('catalog-empty'),
  historySection: document.getElementById('history-section'),
  historyMeta: document.getElementById('history-meta'),
  historyList: document.getElementById('history-list'),
  historyEmpty: document.getElementById('history-empty'),

  dialogSettings: document.getElementById('dialog-settings'),
  btnCloseSettings: document.getElementById('btn-close-settings'),
  formImportPluginUrl: document.getElementById('form-import-plugin-url'),
  inputPluginUrl: document.getElementById('input-plugin-url'),
  btnChoosePluginFile: document.getElementById('btn-choose-plugin-file'),
  inputImportPluginFile: document.getElementById('input-import-plugin-file'),
  pluginPasteDetails: document.getElementById('plugin-paste-details'),
  formImportPluginJson: document.getElementById('form-import-plugin-json'),
  inputPluginJson: document.getElementById('input-plugin-json'),
  btnPastePluginClipboard: document.getElementById('btn-paste-plugin-clipboard'),
  pluginImportFeedback: document.getElementById('plugin-import-feedback'),
  pluginList: document.getElementById('plugin-list'),
  settingsChannelsSummary: document.getElementById('settings-channels-summary'),
  settingsChannelList: document.getElementById('settings-channel-list'),

  accountSection: document.getElementById('account-section'),
  accountUsername: document.getElementById('account-username'),
  accountRoleBadge: document.getElementById('account-role-badge'),
  settingsAccountsList: document.getElementById('settings-accounts-list'),
  btnSettingsAddAccount: document.getElementById('btn-settings-add-account'),
  btnOpenAdmin: document.getElementById('btn-open-admin'),
  btnAccountLogout: document.getElementById('btn-account-logout'),
  btnAccountLogoutAll: document.getElementById('btn-account-logout-all'),
  formChangePassword: document.getElementById('form-change-password'),
  inputCurrentPassword: document.getElementById('input-current-password'),
  inputNewPassword: document.getElementById('input-new-password'),
  changePasswordFeedback: document.getElementById('change-password-feedback'),

  remoteLanSection: document.getElementById('remote-lan-section'),
  remoteLanList: document.getElementById('remote-lan-list'),
  remoteLanFeedback: document.getElementById('remote-lan-feedback'),

  gateRemoteLanBox: document.getElementById('gate-remote-lan-box'),
  gateRemoteLanList: document.getElementById('gate-remote-lan-list'),
  gateRemoteLanStatus: document.getElementById('gate-remote-lan-status'),

  dialogAdmin: document.getElementById('dialog-admin'),
  btnCloseAdmin: document.getElementById('btn-close-admin'),
  adminSummary: document.getElementById('admin-summary'),
  btnAdminRefresh: document.getElementById('btn-admin-refresh'),
  adminUsersList: document.getElementById('admin-users-list'),

  authGate: document.getElementById('auth-gate'),
  btnAuthCancel: document.getElementById('btn-auth-cancel'),
  authSavedAccountsWrap: document.getElementById('auth-saved-accounts-wrap'),
  authSavedAccountsList: document.getElementById('auth-saved-accounts-list'),
  authTabButtons: Array.from(document.querySelectorAll('.auth-tab-btn')),
  formAuthLogin: document.getElementById('form-auth-login'),
  inputLoginUsername: document.getElementById('input-login-username'),
  inputLoginPassword: document.getElementById('input-login-password'),
  formAuthRegister: document.getElementById('form-auth-register'),
  inputRegUsername: document.getElementById('input-reg-username'),
  inputRegPassword: document.getElementById('input-reg-password'),
  inputRegPassword2: document.getElementById('input-reg-password2'),
  authGateStatus: document.getElementById('auth-gate-status'),

  lanProxySection: document.getElementById('lan-proxy-section'),
  lanProxyStatus: document.getElementById('lan-proxy-status'),
  btnLanProxyToggle: document.getElementById('btn-lan-proxy-toggle'),
  lanProxyUrls: document.getElementById('lan-proxy-urls'),
  lanProxyFeedback: document.getElementById('lan-proxy-feedback'),

  localBackupSection: document.getElementById('local-backup-section'),
  btnExportBackup: document.getElementById('btn-export-backup'),
  btnImportBackup: document.getElementById('btn-import-backup'),
  inputImportBackup: document.getElementById('input-import-backup'),
  backupFeedback: document.getElementById('backup-feedback'),

  disclaimerGate: document.getElementById('disclaimer-gate'),
  disclaimerCheckbox: document.getElementById('disclaimer-checkbox'),
  btnDisclaimerAccept: document.getElementById('btn-disclaimer-accept'),

  extGate: document.getElementById('extension-gate'),
  gateAccountBar: document.getElementById('gate-account-bar'),
  gateAccountAvatar: document.getElementById('gate-account-avatar'),
  gateAccountName: document.getElementById('gate-account-name'),
  btnGateSwitchAccount: document.getElementById('btn-gate-switch-account'),
  btnGateLogout: document.getElementById('btn-gate-logout'),
  gateAccountsDrawer: document.getElementById('gate-accounts-drawer'),
  gateAccountsList: document.getElementById('gate-accounts-list'),
  btnGateAddAccount: document.getElementById('btn-gate-add-account'),
  btnGateLogoutAll: document.getElementById('btn-gate-logout-all'),
  extGateTitle: document.getElementById('ext-gate-title'),
  extGateDesc: document.getElementById('ext-gate-desc'),
  extGateDownload: document.getElementById('ext-gate-download'),
  btnExtRecheck: document.getElementById('btn-ext-recheck'),
  extGateStatus: document.getElementById('ext-gate-status'),
  extMethodButtons: Array.from(document.querySelectorAll('.ext-method-btn')),
  extMethodViolentmonkey: document.getElementById('ext-method-violentmonkey'),
  extMethodCustom: document.getElementById('ext-method-custom'),
  usageModeButtons: Array.from(document.querySelectorAll('.usage-mode-btn')),
  usagePanelBrowser: document.getElementById('usage-panel-browser'),
  usagePanelAndroid: document.getElementById('usage-panel-android'),
  usagePanelDesktop: document.getElementById('usage-panel-desktop'),
  releaseTagAndroid: document.getElementById('release-tag-android'),
  releaseTagDesktop: document.getElementById('release-tag-desktop'),
  extUserscriptInstall: document.getElementById('ext-userscript-install'),
  extUserscriptCode: document.getElementById('ext-userscript-code'),
  btnCopyUserscript: document.getElementById('btn-copy-userscript'),
  extTabButtons: Array.from(document.querySelectorAll('.ext-tab-btn')),
  extGuideChromium: document.getElementById('ext-guide-chromium'),
  extGuideFirefox: document.getElementById('ext-guide-firefox'),

  dialogDetail: document.getElementById('dialog-detail'),
  detailTitle: document.getElementById('detail-title'),
  detailPosterWrap: document.getElementById('detail-poster-wrap'),
  detailHeroTitle: document.getElementById('detail-hero-title'),
  detailHeroMeta: document.getElementById('detail-hero-meta'),
  btnDetailWatchlist: document.getElementById('btn-detail-watchlist'),
  btnDetailFavorite: document.getElementById('btn-detail-favorite'),
  detailChannelBadge: document.getElementById('detail-channel-badge'),
  detailChannelSelect: document.getElementById('detail-channel-select'),
  detailSeasons: document.getElementById('detail-seasons'),
  detailEpisodes: document.getElementById('detail-episodes'),
  btnCloseDetail: document.getElementById('btn-close-detail'),

  dialogPlayer: document.getElementById('dialog-player'),
  playerVideo: document.getElementById('player-video'),
  playerTitle: document.getElementById('player-title'),
  playerStatus: document.getElementById('player-status'),
  playerChannelBadge: document.getElementById('player-channel-badge'),
  playerChannelSelect: document.getElementById('player-channel-select'),
  playerHostSelect: document.getElementById('player-host-select'),
  btnPlayerNext: document.getElementById('btn-player-next'),
  btnPlayerCopyUrl: document.getElementById('btn-player-copy-url'),
  btnPlayerVlc: document.getElementById('btn-player-vlc'),
  btnPlayerM3u: document.getElementById('btn-player-m3u'),
  btnPlayerDetached: document.getElementById('btn-player-detached'),
  playerUrlBar: document.getElementById('player-url-bar'),
  playerStreamUrl: document.getElementById('player-stream-url'),
  btnPlayerUrlSelect: document.getElementById('btn-player-url-select'),
  btnClosePlayer: document.getElementById('btn-close-player'),
};

const player = new StreamPlayerController({
  dialog: els.dialogPlayer,
  video: els.playerVideo,
  titleEl: els.playerTitle,
  statusEl: els.playerStatus,
  hostSelect: els.playerHostSelect,
  nextBtn: els.btnPlayerNext,
  copyUrlBtn: els.btnPlayerCopyUrl,
  vlcBtn: els.btnPlayerVlc,
  m3uBtn: els.btnPlayerM3u,
  detachedBtn: els.btnPlayerDetached,
  urlBar: els.playerUrlBar,
  urlInput: els.playerStreamUrl,
  urlSelectBtn: els.btnPlayerUrlSelect,
});

function formatChannelLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return String(url || '');
  }
}

function normalizeGroupKey(item) {
  const cleanTitle = String(item?.title || '')
    .toLowerCase()
    .replace(/[^0-9a-z]/gi, '');
  return `${item?.isSerieTv ? 'tv' : 'mv'}::${cleanTitle || item?.url || ''}`;
}

function mergeIntoGroupedMap(groupedMap, candidate, metaInfo = null) {
  const key = normalizeGroupKey(candidate);
  const scored = {
    ...candidate,
    _score: metaInfo ? metaInfo.score : (candidate.img ? 10 : 0),
    _episodesCount: metaInfo ? metaInfo.episodesCount : 0,
    _seasonsCount: metaInfo ? metaInfo.seasonsCount : 0,
  };

  if (!groupedMap.has(key)) {
    groupedMap.set(key, { ...scored, sources: [scored] });
    return;
  }

  const existing = groupedMap.get(key);
  const sources = Array.isArray(existing.sources) ? [...existing.sources] : [existing];
  if (!sources.some((s) => s.url === scored.url && s.channelUrl === scored.channelUrl)) {
    sources.push(scored);
  }
  sources.sort((a, b) => (b._score || 0) - (a._score || 0));
  const best = sources[0];
  groupedMap.set(key, { ...best, sources });
}

function syncChannelControl(badgeEl, selectEl, item, onChangeFn) {
  if (!badgeEl || !selectEl) return;
  const sources = Array.isArray(item?.sources) && item.sources.length > 0 ? item.sources : [item].filter(Boolean);
  selectEl.replaceChildren();

  if (sources.length <= 1) {
    selectEl.hidden = true;
    selectEl.onchange = null;
    if (item?.channelUrl) {
      badgeEl.hidden = false;
      badgeEl.textContent = `Canale: ${formatChannelLabel(item.channelUrl)}`;
    } else {
      badgeEl.hidden = true;
    }
    return;
  }

  badgeEl.hidden = true;
  selectEl.hidden = false;
  sources.forEach((src, idx) => {
    const opt = document.createElement('option');
    opt.value = String(idx);
    const epNote = src._episodesCount > 0 ? ` (${src._episodesCount} ep)` : '';
    opt.textContent = `Canale: ${formatChannelLabel(src.channelUrl)}${epNote}`;
    if (src.url === item.url && src.channelUrl === item.channelUrl) {
      opt.selected = true;
    }
    selectEl.appendChild(opt);
  });
  selectEl.onchange = () => {
    const idx = Number(selectEl.value);
    const chosen = sources[idx];
    if (chosen && typeof onChangeFn === 'function') {
      onChangeFn({ ...chosen, sources });
    }
  };
}

function proxiedImgUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  if (rawUrl.startsWith('/')) return rawUrl;
  if (/^https?:\/\//i.test(rawUrl)) {
    if (isHostingMode()) return rawUrl;
    const lt = getLanToken();
    return `/api/img?${lt ? `lt=${encodeURIComponent(lt)}&` : ''}url=${encodeURIComponent(rawUrl)}`;
  }
  return '';
}

function showStatus(message, isError = false) {
  if (!message) {
    els.statusBar.classList.add('hidden');
    els.statusText.textContent = '';
    return;
  }
  els.statusBar.classList.remove('hidden');
  els.statusBar.classList.toggle('error', Boolean(isError));
  els.statusText.textContent = message;
}

function setupDialogCompat(dialog, closeBtn) {
  if (!dialog) return;
  if (closeBtn) {
    closeBtn.addEventListener('click', () => dialog.close());
  }
  dialog.addEventListener('close', () => {
    dialog.returnValue = '';
  });
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (!inside) dialog.close();
    });
  }
}

function isInWatchlist(item) {
  return state.watchlist.some((w) => w.url === item?.url || w.id === item?.url);
}

function isInFavorites(item) {
  return state.favorites.some((f) => f.url === item?.url || f.id === item?.url);
}

function updateCountsAndVisibility() {
  els.watchlistCount.textContent = String(state.watchlist.length);
  els.favoritesCount.textContent = String(state.favorites.length);
  els.historyCount.textContent = String(state.history.length);

  els.viewTabs.forEach((t) => t.classList.toggle('active', t.dataset.view === state.activeView));

  const hasPlugins = state.plugins.length > 0;
  const isExplore = state.activeView === 'explore';
  const isHistory = state.activeView === 'history';

  els.onboardingSection.classList.toggle('hidden', hasPlugins || !isExplore);
  els.continueSection.classList.toggle('hidden', !isExplore || Boolean(state.query) || state.history.length === 0);
  els.catalogSection.classList.toggle('hidden', isHistory || (isExplore && !hasPlugins));
  els.historySection.classList.toggle('hidden', !isHistory);
}

function renderSettingsChannels() {
  els.settingsChannelsSummary.textContent = `Canali attivi (${state.channels.length})`;
  els.settingsChannelList.replaceChildren();

  if (state.channels.length === 0) {
    const li = document.createElement('li');
    li.className = 'settings-channel-item';
    li.textContent = 'Nessun canale attivo.';
    els.settingsChannelList.appendChild(li);
    return;
  }

  for (const url of state.channels) {
    const li = document.createElement('li');
    li.className = 'settings-channel-item';
    li.textContent = url;
    els.settingsChannelList.appendChild(li);
  }
}

function renderPlugins() {
  els.pluginsCount.textContent = String(state.plugins.length);
  els.pluginList.replaceChildren();
  renderSettingsChannels();
  updateCountsAndVisibility();

  if (state.plugins.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Nessun plugin installato. Importa un file .netflex.json o un URL per iniziare.';
    els.pluginList.appendChild(empty);
    return;
  }

  for (const plugin of state.plugins) {
    const card = document.createElement('div');
    card.className = 'plugin-card';

    const info = document.createElement('div');
    info.className = 'plugin-card-info';

    const title = document.createElement('div');
    title.className = 'plugin-card-title';
    title.textContent = `${plugin.name} (v${plugin.version || '1.0.0'})`;

    const sCount = Array.isArray(plugin.scrapers) ? plugin.scrapers.length : 0;
    const hCount = Array.isArray(plugin.hosts) ? plugin.hosts.length : 0;
    const meta = document.createElement('div');
    meta.className = 'plugin-card-meta';
    meta.textContent = `${sCount} parser · ${hCount} host${plugin.sourceUrl ? ` · ${plugin.sourceUrl}` : ' · locale'}`;

    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'plugin-card-actions';

    if (plugin.sourceUrl) {
      const refreshBtn = document.createElement('button');
      refreshBtn.type = 'button';
      refreshBtn.className = 'btn btn-sm';
      refreshBtn.textContent = '↻ Aggiorna';
      refreshBtn.addEventListener('click', async () => {
        els.pluginImportFeedback.textContent = 'Aggiornamento in corso...';
        try {
          const res = await api.refreshPlugin(plugin.id);
          await applyPluginSyncResult(res, `Plugin "${res.plugin.name}" aggiornato.`, false);
        } catch (err) {
          els.pluginImportFeedback.textContent = `Errore: ${err.message}`;
        }
      });
      actions.appendChild(refreshBtn);
    }

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-sm';
    removeBtn.textContent = '✕ Rimuovi';
    removeBtn.addEventListener('click', async () => {
      const res = await api.removePlugin(plugin.id);
      state.plugins = res.plugins || [];
      state.channels = res.channels || [];
      provider.setPlugins(state.plugins);
      renderPlugins();
      els.pluginImportFeedback.textContent = `Plugin "${plugin.name}" rimosso.`;
      if (state.activeView === 'explore') {
        if (state.plugins.length === 0) {
          renderCatalog([], { heading: 'In evidenza', meta: '' });
        } else {
          await loadHomeCatalog();
        }
      }
    });
    actions.appendChild(removeBtn);

    card.append(info, actions);
    els.pluginList.appendChild(card);
  }
}

async function toggleWatchlistItem(item) {
  if (!item) return;
  const res = await api.toggleWatchlist({
    id: item.url,
    url: item.url,
    title: item.title,
    img: item.img || '',
    channelUrl: item.channelUrl || '',
    isSerieTv: Boolean(item.isSerieTv),
    year: item.year || '',
  });
  state.watchlist = res.watchlist || [];
  updateCountsAndVisibility();
  if (state.activeView === 'watchlist') {
    renderSavedGrid(state.watchlist, 'La mia lista', 'Nessun titolo nella tua watchlist.');
  } else if (state.activeView === 'explore') {
    renderCatalog(state.results);
  }
  syncDetailActionButtons();
}

async function toggleFavoriteItem(item) {
  if (!item) return;
  const res = await api.toggleFavorite({
    id: item.url,
    url: item.url,
    title: item.title,
    img: item.img || '',
    channelUrl: item.channelUrl || '',
    isSerieTv: Boolean(item.isSerieTv),
    year: item.year || '',
  });
  state.favorites = res.favorites || [];
  updateCountsAndVisibility();
  if (state.activeView === 'favorites') {
    renderSavedGrid(state.favorites, 'Preferiti', 'Nessun titolo aggiunto ai preferiti.');
  } else if (state.activeView === 'explore') {
    renderCatalog(state.results);
  }
  syncDetailActionButtons();
}

function renderContinueWatching() {
  const items = Array.isArray(state.history) ? state.history : [];
  els.continueRow.replaceChildren();
  updateCountsAndVisibility();
  if (items.length === 0) return;

  for (const entry of items.slice(0, 12)) {
    const card = document.createElement('div');
    card.className = 'continue-card';
    card.tabIndex = 0;

    const thumb = document.createElement('div');
    thumb.className = 'continue-thumb';
    const imgSrc = proxiedImgUrl(entry.img);
    if (imgSrc) {
      const img = document.createElement('img');
      img.referrerPolicy = 'no-referrer';
      img.src = imgSrc;
      img.alt = entry.title || '';
      img.loading = 'lazy';
      img.addEventListener('error', () => img.remove());
      thumb.appendChild(img);
    }

    const playPill = document.createElement('div');
    playPill.className = 'continue-play-pill';
    const circle = document.createElement('div');
    circle.className = 'continue-play-circle';
    circle.textContent = '▶';
    playPill.appendChild(circle);
    thumb.appendChild(playPill);

    const track = document.createElement('div');
    track.className = 'continue-progress-track';
    const fill = document.createElement('div');
    fill.className = 'continue-progress-fill';
    const ratio = entry.durationSec > 0
      ? Math.min(100, Math.max(4, Math.round((entry.positionSec / entry.durationSec) * 100)))
      : 12;
    fill.style.width = `${ratio}%`;
    track.appendChild(fill);

    const info = document.createElement('div');
    info.className = 'continue-info';
    const textWrap = document.createElement('div');
    textWrap.className = 'continue-text';

    const titleEl = document.createElement('div');
    titleEl.className = 'continue-title';
    titleEl.textContent = entry.title || 'Senza titolo';

    const subEl = document.createElement('div');
    subEl.className = 'continue-sub';
    const mins = Math.max(1, Math.floor((entry.positionSec || 0) / 60));
    subEl.textContent = entry.episodeLabel
      ? `${entry.episodeLabel} · ${mins} min`
      : `Riprendi da ${mins} min`;

    textWrap.append(titleEl, subEl);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'continue-remove';
    removeBtn.title = 'Rimuovi dalla cronologia';
    removeBtn.textContent = '✕';
    removeBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      const res = await api.removeHistory(entry.id);
      state.history = res.history || [];
      renderContinueWatching();
      if (state.activeView === 'history') renderHistoryView();
    });

    info.append(textWrap, removeBtn);
    card.append(thumb, track, info);

    const openEntry = () => resumeHistoryEntry(entry);
    card.addEventListener('click', openEntry);
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openEntry();
      }
    });

    els.continueRow.appendChild(card);
  }
}

function renderHistoryView() {
  const items = Array.isArray(state.history) ? state.history : [];
  els.historyMeta.textContent = `${items.length} streaming`;
  els.historyList.replaceChildren();
  els.historyEmpty.classList.toggle('hidden', items.length > 0);
  if (items.length === 0) return;

  for (const entry of items) {
    const row = document.createElement('div');
    row.className = 'history-row';
    row.tabIndex = 0;

    const thumb = document.createElement('div');
    thumb.className = 'history-thumb';
    const imgSrc = proxiedImgUrl(entry.img);
    if (imgSrc) {
      const img = document.createElement('img');
      img.referrerPolicy = 'no-referrer';
      img.src = imgSrc;
      img.alt = entry.title || '';
      img.loading = 'lazy';
      img.addEventListener('error', () => img.remove());
      thumb.appendChild(img);
    }

    const info = document.createElement('div');
    info.className = 'history-info';
    const titleEl = document.createElement('div');
    titleEl.className = 'history-title';
    titleEl.textContent = entry.title || 'Senza titolo';

    const subEl = document.createElement('div');
    subEl.className = 'history-sub';
    const mins = Math.max(1, Math.floor((entry.positionSec || 0) / 60));
    const dateStr = entry.updatedAt ? new Date(entry.updatedAt).toLocaleDateString('it-IT') : '';
    subEl.textContent = [
      entry.isSerieTv ? 'Serie TV' : 'Film',
      entry.episodeLabel || null,
      `${mins} min`,
      dateStr || null,
    ]
      .filter(Boolean)
      .join(' · ');

    info.append(titleEl, subEl);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-sm';
    removeBtn.textContent = '✕';
    removeBtn.title = 'Rimuovi dalla cronologia';
    removeBtn.addEventListener('click', async (event) => {
      event.stopPropagation();
      const res = await api.removeHistory(entry.id);
      state.history = res.history || [];
      renderContinueWatching();
      renderHistoryView();
    });

    row.append(thumb, info, removeBtn);
    row.addEventListener('click', () => resumeHistoryEntry(entry));
    els.historyList.appendChild(row);
  }
}

function createMediaCard(item) {
  const card = document.createElement('article');
  card.className = 'media-card';
  card.tabIndex = 0;

  const posterWrap = document.createElement('div');
  posterWrap.className = 'poster-wrap';

  const fallback = document.createElement('div');
  fallback.className = 'poster-fallback';
  fallback.textContent = item.title || 'Senza titolo';

  const imgUrl = proxiedImgUrl(item.img);
  if (imgUrl) {
    const img = document.createElement('img');
    img.referrerPolicy = 'no-referrer';
    img.src = imgUrl;
    img.alt = item.title || '';
    img.loading = 'lazy';
    img.addEventListener('error', () => {
      img.replaceWith(fallback);
    });
    posterWrap.appendChild(img);
  } else {
    posterWrap.appendChild(fallback);
  }

  const badge = document.createElement('span');
  badge.className = `media-badge${item.isSerieTv ? ' serie' : ''}`;
  badge.textContent = item.isSerieTv ? 'Serie' : 'Film';
  posterWrap.appendChild(badge);

  const actionsOverlay = document.createElement('div');
  actionsOverlay.className = 'card-actions-overlay';

  const inWl = isInWatchlist(item);
  const wlBtn = document.createElement('button');
  wlBtn.type = 'button';
  wlBtn.className = `card-action-btn${inWl ? ' active' : ''}`;
  wlBtn.title = inWl ? 'Rimuovi da La mia lista' : 'Aggiungi a La mia lista';
  wlBtn.textContent = inWl ? '✓' : '+';
  wlBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleWatchlistItem(item);
  });

  const inFav = isInFavorites(item);
  const favBtn = document.createElement('button');
  favBtn.type = 'button';
  favBtn.className = `card-action-btn${inFav ? ' active' : ''}`;
  favBtn.title = inFav ? 'Rimuovi dai Preferiti' : 'Aggiungi ai Preferiti';
  favBtn.textContent = inFav ? '♥' : '♡';
  favBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleFavoriteItem(item);
  });

  actionsOverlay.append(wlBtn, favBtn);
  posterWrap.appendChild(actionsOverlay);

  const hoverOverlay = document.createElement('div');
  hoverOverlay.className = 'poster-hover-overlay';
  const playCircle = document.createElement('div');
  playCircle.className = 'poster-play-btn';
  playCircle.textContent = '▶';
  const hoverLabel = document.createElement('span');
  hoverLabel.className = 'poster-hover-label';
  hoverLabel.textContent = item.isSerieTv ? 'Scegli episodio' : 'Guarda ora';
  hoverOverlay.append(playCircle, hoverLabel);
  posterWrap.appendChild(hoverOverlay);

  const meta = document.createElement('div');
  meta.className = 'media-meta';
  const title = document.createElement('h3');
  title.className = 'media-title';
  title.textContent = item.title || 'Senza titolo';
  meta.appendChild(title);
  if (item.channelUrl) {
    const srcLabel = document.createElement('span');
    srcLabel.className = 'media-source';
    const extraCount = Array.isArray(item.sources) && item.sources.length > 1 ? item.sources.length - 1 : 0;
    srcLabel.textContent = extraCount > 0
      ? `${formatChannelLabel(item.channelUrl)} (+${extraCount})`
      : formatChannelLabel(item.channelUrl);
    meta.appendChild(srcLabel);
  }

  card.append(posterWrap, meta);

  const activate = () => openMediaItem(item);
  card.addEventListener('click', activate);
  card.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activate();
    }
  });

  return card;
}

function renderCatalog(items, { heading, meta, emptyText, loading = false } = {}) {
  state.results = items;
  if (heading) els.catalogHeading.textContent = heading;
  if (meta !== undefined) els.catalogMeta.textContent = meta;
  if (emptyText) els.catalogEmpty.textContent = emptyText;

  els.catalogGrid.replaceChildren();
  const hasItems = items.length > 0;
  els.catalogLoading.classList.toggle('hidden', !loading || hasItems);
  const hideEmpty =
    loading || hasItems || (state.activeView === 'explore' && state.plugins.length === 0);
  els.catalogEmpty.classList.toggle('hidden', hideEmpty);

  const fragment = document.createDocumentFragment();
  for (const item of items) {
    fragment.appendChild(createMediaCard(item));
  }
  els.catalogGrid.appendChild(fragment);
}

function renderSavedGrid(list, heading, emptyText) {
  const filtered =
    state.contentType === 'all'
      ? list
      : list.filter((it) => (state.contentType === 'series' ? it.isSerieTv : !it.isSerieTv));
  renderCatalog(filtered, {
    heading,
    meta: `${filtered.length} titoli`,
    emptyText,
  });
}

function switchView(viewName) {
  state.activeView = viewName;
  updateCountsAndVisibility();

  if (viewName === 'watchlist') {
    renderSavedGrid(state.watchlist, 'La mia lista', 'Nessun titolo salvato in La mia lista.');
    return;
  }
  if (viewName === 'favorites') {
    renderSavedGrid(state.favorites, 'Preferiti', 'Nessun titolo salvato nei Preferiti.');
    return;
  }
  if (viewName === 'history') {
    renderHistoryView();
    return;
  }

  // explore
  if (state.query) {
    search(state.query);
  } else {
    loadHomeCatalog();
  }
}

function makeHistoryId(item, episodeLabel = '') {
  const base = item.url || `${item.channelUrl || ''}::${item.title || ''}`;
  return episodeLabel ? `${base}::${episodeLabel}` : base;
}

async function persistProgress({ item, episodeLabel = '', positionSec, durationSec }) {
  if (!item || !Number.isFinite(positionSec) || positionSec < 1) return;
  try {
    const res = await api.saveHistory({
      id: makeHistoryId(item, episodeLabel),
      url: item.url,
      title: item.title,
      img: item.img || '',
      channelUrl: item.channelUrl,
      isSerieTv: Boolean(item.isSerieTv),
      episodeLabel,
      positionSec,
      durationSec,
    });
    if (res && Array.isArray(res.history)) {
      state.history = res.history;
      renderContinueWatching();
      if (state.activeView === 'history') renderHistoryView();
    }
  } catch {
    // Non-blocking history sync
  }
}

async function playMovieItem(item, startAtSec = 0) {
  syncChannelControl(els.playerChannelBadge, els.playerChannelSelect, item, (newSource) => {
    playMovieItem(newSource, 0);
  });
  const token = player.openLoading(item.title || 'Film');
  try {
    const hosts = await provider.getMovieLinks({ channelUrl: item.channelUrl, item });
    if (!hosts || hosts.length === 0) {
      throw new Error('Nessuna sorgente disponibile per questo titolo.');
    }
    await player.playWithAutoFallback({
      hosts,
      title: item.title || 'Film',
      startAtSec,
      token,
      extractFn: (linkObj) =>
        provider.extractStream({
          link: linkObj.link || linkObj.url,
          host: linkObj.host,
          channelUrl: item.channelUrl,
        }),
      onProgress: ({ currentTime, duration }) =>
        persistProgress({ item, positionSec: currentTime, durationSec: duration }),
    });
  } catch (err) {
    els.playerStatus.textContent = `Impossibile avviare: ${err.message}`;
  }
}

async function playEpisodeAt(index, startAtSec = 0) {
  const episode = state.currentEpisodes[index];
  const series = state.currentSeries;
  if (!episode || !series) return;

  syncChannelControl(els.playerChannelBadge, els.playerChannelSelect, series, async (newSource) => {
    await openSeriesDetail(newSource, { autoPlayEpisodeIdx: index });
  });

  const epLabel = episode.code ? `${episode.code} · ${episode.title}` : episode.title || `Episodio ${index + 1}`;
  const fullTitle = `${series.title} — ${epLabel}`;
  const hasNextEpisode = index + 1 < state.currentEpisodes.length;
  const token = player.openLoading(fullTitle);

  try {
    const hosts = await provider.getEpisodeLinks({
      channelUrl: series.channelUrl,
      episode,
    });
    if (!hosts || hosts.length === 0) {
      throw new Error('Nessuna sorgente disponibile per questo episodio.');
    }

    await player.playWithAutoFallback({
      hosts,
      title: fullTitle,
      startAtSec,
      hasNextEpisode,
      token,
      onNextEpisode: hasNextEpisode ? () => playEpisodeAt(index + 1, 0) : null,
      extractFn: (linkObj) =>
        provider.extractStream({
          link: linkObj.link || linkObj.url,
          host: linkObj.host,
          channelUrl: series.channelUrl,
        }),
      onProgress: ({ currentTime, duration }) =>
        persistProgress({
          item: series,
          episodeLabel: epLabel,
          positionSec: currentTime,
          durationSec: duration,
        }),
    });
  } catch (err) {
    els.playerStatus.textContent = `Impossibile avviare: ${err.message}`;
  }
}

function syncDetailActionButtons() {
  const item = state.currentSeries;
  if (!item) return;
  const wl = isInWatchlist(item);
  const fav = isInFavorites(item);
  els.btnDetailWatchlist.textContent = wl ? '✓ Nella mia lista' : '+ La mia lista';
  els.btnDetailWatchlist.classList.toggle('active-toggle', wl);
  els.btnDetailFavorite.textContent = fav ? '♥ Nei preferiti' : '♡ Preferito';
  els.btnDetailFavorite.classList.toggle('active-toggle', fav);
}

async function openSeriesDetail(item, { autoPlayEpisodeIdx = null } = {}) {
  state.currentSeries = item;
  state.currentSeasons = [];
  state.currentEpisodes = [];
  state.activeSeasonIndex = 0;

  els.detailTitle.textContent = item.title || 'Serie TV';
  els.detailHeroTitle.textContent = item.title || 'Serie TV';
  els.detailHeroMeta.textContent = item.year ? `Anno ${item.year}` : 'Serie TV';

  syncChannelControl(els.detailChannelBadge, els.detailChannelSelect, item, (newSource) => {
    openSeriesDetail(newSource);
  });

  els.detailPosterWrap.replaceChildren();
  const posterSrc = proxiedImgUrl(item.img);
  if (posterSrc) {
    const img = document.createElement('img');
    img.referrerPolicy = 'no-referrer';
    img.src = posterSrc;
    img.alt = item.title || '';
    img.addEventListener('error', () => img.remove());
    els.detailPosterWrap.appendChild(img);
  }

  syncDetailActionButtons();
  els.detailSeasons.replaceChildren();
  els.detailEpisodes.innerHTML = '<div class="empty-state">Caricamento stagioni ed episodi...</div>';
  if (autoPlayEpisodeIdx === null) {
    els.dialogDetail.showModal();
  }

  try {
    const seasons = await provider.getSeriesSeasons({
      channelUrl: item.channelUrl,
      item,
    });
    state.currentSeasons = seasons || [];
    await renderSeasonsAndLoad(0);
    if (autoPlayEpisodeIdx !== null && state.currentEpisodes[autoPlayEpisodeIdx]) {
      playEpisodeAt(autoPlayEpisodeIdx, 0);
    }
  } catch (err) {
    els.detailEpisodes.innerHTML = '';
    const errDiv = document.createElement('div');
    errDiv.className = 'empty-state';
    errDiv.textContent = `Errore caricamento serie: ${err.message}`;
    els.detailEpisodes.appendChild(errDiv);
  }
}

async function renderSeasonsAndLoad(seasonIndex) {
  state.activeSeasonIndex = seasonIndex;
  els.detailSeasons.replaceChildren();

  if (state.currentSeasons.length === 0) {
    els.detailEpisodes.innerHTML = '';
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = 'Nessuna stagione trovata.';
    els.detailEpisodes.appendChild(empty);
    return;
  }

  state.currentSeasons.forEach((season, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `season-pill${idx === seasonIndex ? ' active' : ''}`;
    btn.textContent = season.title || `Stagione ${idx + 1}`;
    btn.addEventListener('click', () => renderSeasonsAndLoad(idx));
    els.detailSeasons.appendChild(btn);
  });

  els.detailEpisodes.innerHTML = '<div class="empty-state">Caricamento episodi...</div>';
  try {
    const episodes = await provider.getSeasonEpisodes({
      channelUrl: state.currentSeries.channelUrl,
      season: state.currentSeasons[seasonIndex],
    });
    state.currentEpisodes = episodes || [];
    els.detailHeroMeta.textContent = `${state.currentSeasons.length} stagioni · ${state.currentEpisodes.length} episodi nella stagione selezionata`;
    els.detailEpisodes.replaceChildren();

    if (state.currentEpisodes.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'empty-state';
      empty.textContent = 'Nessun episodio disponibile per questa stagione.';
      els.detailEpisodes.appendChild(empty);
      return;
    }

    state.currentEpisodes.forEach((ep, epIdx) => {
      const epLabel = ep.code ? `${ep.code} · ${ep.title}` : ep.title || `Episodio ${epIdx + 1}`;
      const histId = makeHistoryId(state.currentSeries, epLabel);
      const histEntry = state.history.find(
        (h) =>
          h.id === histId ||
          (h.url === state.currentSeries.url &&
            (h.episodeLabel === epLabel || (ep.code && h.episodeLabel && h.episodeLabel.startsWith(ep.code))))
      );
      const ratio =
        histEntry && histEntry.durationSec > 0
          ? histEntry.positionSec / histEntry.durationSec
          : histEntry && histEntry.positionSec > 0
          ? 0.25
          : 0;
      const isWatched = ratio >= 0.85;
      const isInProgress = !isWatched && histEntry && histEntry.positionSec >= 1;

      const card = document.createElement('button');
      card.type = 'button';
      card.className = `episode-card${isWatched ? ' watched' : ''}`;

      const thumb = document.createElement('div');
      thumb.className = 'episode-thumb';
      const fallback = document.createElement('div');
      fallback.className = 'episode-thumb-fallback';
      fallback.textContent = ep.code || `E${epIdx + 1}`;

      const epImgSrc = proxiedImgUrl(ep.img || state.currentSeries.img);
      if (epImgSrc) {
        const img = document.createElement('img');
        img.referrerPolicy = 'no-referrer';
        img.src = epImgSrc;
        img.alt = ep.title || '';
        img.loading = 'lazy';
        img.addEventListener('error', () => img.replaceWith(fallback));
        thumb.appendChild(img);
      } else {
        thumb.appendChild(fallback);
      }

      if (isWatched || isInProgress) {
        const statusBadge = document.createElement('span');
        statusBadge.className = `episode-status-badge${isWatched ? ' done' : ''}`;
        statusBadge.textContent = isWatched ? '✓ Visto' : 'In corso';
        thumb.appendChild(statusBadge);

        const track = document.createElement('div');
        track.className = 'episode-progress-track';
        const fill = document.createElement('div');
        fill.className = 'episode-progress-fill';
        fill.style.width = `${isWatched ? 100 : Math.min(95, Math.max(8, Math.round(ratio * 100)))}%`;
        track.appendChild(fill);
        thumb.appendChild(track);
      }

      const overlay = document.createElement('div');
      overlay.className = 'episode-thumb-overlay';
      const playBadge = document.createElement('div');
      playBadge.className = 'episode-play-badge';
      playBadge.textContent = '▶';
      overlay.appendChild(playBadge);
      thumb.appendChild(overlay);

      const info = document.createElement('div');
      info.className = 'episode-info';

      const head = document.createElement('div');
      head.className = 'episode-head';

      const title = document.createElement('span');
      title.className = 'episode-title';
      title.textContent = ep.code ? `${ep.code} · ${ep.title}` : ep.title || `Episodio ${epIdx + 1}`;
      head.appendChild(title);

      if (ep.duration > 0) {
        const dur = document.createElement('span');
        dur.className = 'episode-duration';
        dur.textContent = `${ep.duration} min`;
        head.appendChild(dur);
      }

      info.appendChild(head);

      if (ep.plot) {
        const plot = document.createElement('p');
        plot.className = 'episode-plot';
        plot.textContent = ep.plot;
        info.appendChild(plot);
      }

      card.append(thumb, info);
      card.addEventListener('click', () => {
        els.dialogDetail.close();
        playEpisodeAt(epIdx, isInProgress ? histEntry.positionSec : 0);
      });
      els.detailEpisodes.appendChild(card);
    });
  } catch (err) {
    els.detailEpisodes.replaceChildren();
    const errDiv = document.createElement('div');
    errDiv.className = 'empty-state';
    errDiv.textContent = `Errore episodi: ${err.message}`;
    els.detailEpisodes.appendChild(errDiv);
  }
}

async function openMediaItem(item, startAtSec = 0) {
  if (item.isSerieTv) {
    await openSeriesDetail(item);
  } else {
    await playMovieItem(item, startAtSec);
  }
}

async function resumeHistoryEntry(entry) {
  const item = {
    url: entry.url,
    title: entry.title,
    img: entry.img,
    channelUrl: entry.channelUrl,
    isSerieTv: Boolean(entry.isSerieTv),
  };
  await openMediaItem(item, entry.positionSec || 0);
}

async function loadHomeCatalog() {
  state.query = '';
  els.searchInput.value = '';
  updateCountsAndVisibility();

  if (state.plugins.length === 0) {
    renderCatalog([], { heading: 'In evidenza', meta: '' });
    return;
  }

  if (state.channels.length === 0) {
    renderCatalog([], { heading: 'In evidenza', meta: '0 titoli' });
    showStatus('Plugin attivo: usa la barra di ricerca per cercare un titolo.');
    return;
  }

  showStatus('Caricamento catalogo...');
  els.catalogLoadingText.textContent = 'Caricamento catalogo...';
  renderCatalog([], { heading: 'In evidenza', meta: 'Caricamento...', loading: true });

  const groupedMap = new Map();

  await Promise.allSettled(
    state.channels.map(async (channelUrl) => {
      try {
        const items = await provider.browseChannel({
          channelUrl,
          contentType: state.contentType,
        });
        for (const item of items) {
          mergeIntoGroupedMap(groupedMap, item);
        }
        if (state.activeView === 'explore' && !state.query) {
          const list = Array.from(groupedMap.values());
          renderCatalog(list, {
            heading: 'In evidenza',
            meta: `${list.length} titoli`,
            loading: true,
          });
        }
      } catch {
        // Ignore single channel failure during aggregate home load
      }
    })
  );

  if (state.activeView === 'explore' && !state.query) {
    const finalList = Array.from(groupedMap.values());
    renderCatalog(finalList, {
      heading: 'In evidenza',
      meta: `${finalList.length} titoli`,
      loading: false,
    });
    showStatus('');
  }
}

async function verifyItemsWithConcurrency(candidates, signal, onVerified, concurrency = 5) {
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, candidates.length) }, async () => {
    while (idx < candidates.length) {
      if (signal && signal.aborted) return;
      const current = candidates[idx++];
      try {
        const info = await provider.evaluatePlayability(current);
        if (info && info.ok && !(signal && signal.aborted)) {
          onVerified(current, info);
        }
      } catch {
        // Skip broken/empty stream
      }
    }
  });
  await Promise.all(workers);
}

async function search(queryText) {
  const q = String(queryText ?? els.searchInput.value).trim();
  state.query = q;

  if (state.activeView !== 'explore') {
    state.activeView = 'explore';
  }
  updateCountsAndVisibility();

  if (!q) {
    await loadHomeCatalog();
    return;
  }

  if (!provider.hasPlugins() || state.channels.length === 0) {
    openSettings();
    showStatus('Importa prima un plugin (.netflex.json o URL) dalle Impostazioni.', true);
    return;
  }

  if (state.searchAbort) state.searchAbort.abort();
  state.searchAbort = new AbortController();
  const { signal } = state.searchAbort;

  const groupedMap = new Map();
  const seenUrls = new Set();

  els.catalogLoadingText.textContent = `Ricerca di "${q}" in corso...`;
  renderCatalog([], {
    heading: `Risultati per "${q}"`,
    meta: 'Ricerca e verifica disponibilità...',
    emptyText: 'Nessuno stream disponibile trovato per questa ricerca.',
    loading: true,
  });
  showStatus('Ricerca e verifica degli stream disponibili...');

  await Promise.allSettled(
    state.channels.map(async (channelUrl) => {
      try {
        const rawItems = await provider.searchChannel({
          channelUrl,
          query: q,
          contentType: state.contentType,
          signal,
        });
        if (signal.aborted) return;

        const unique = [];
        for (const item of rawItems) {
          const key = `${item.channelUrl}::${item.url}`;
          if (!seenUrls.has(key)) {
            seenUrls.add(key);
            unique.push(item);
          }
        }

        await verifyItemsWithConcurrency(unique, signal, (validItem, info) => {
          mergeIntoGroupedMap(groupedMap, validItem, info);
          const list = Array.from(groupedMap.values());
          renderCatalog(list, {
            heading: `Risultati per "${q}"`,
            meta: `${list.length} titoli disponibili`,
            loading: true,
          });
        });
      } catch {
        // Ignore single channel failure
      }
    })
  );

  if (!signal.aborted) {
    const finalList = Array.from(groupedMap.values());
    renderCatalog(finalList, {
      heading: `Risultati per "${q}"`,
      meta: `${finalList.length} titoli disponibili`,
      emptyText: 'Nessuno stream disponibile trovato per questa ricerca.',
      loading: false,
    });
    showStatus('');
  }
}

function focusSearch() {
  els.searchInput.focus();
  els.searchInput.select();
}

async function applyPluginSyncResult(res, message, closeOnSuccess = true) {
  state.plugins = res.plugins || [];
  state.channels = res.channels || [];
  provider.setPlugins(state.plugins);
  if (hasLanProxyBridge()) {
    exportLocalBackup()
      .then((b) => api.lanProxySyncConfig(state.plugins, b.state))
      .catch(() => {});
  }
  renderPlugins();
  els.pluginImportFeedback.textContent = message;
  showStatus(message);
  if (closeOnSuccess && els.dialogSettings.open) {
    els.dialogSettings.close();
  }
  if (state.activeView !== 'explore') {
    state.activeView = 'explore';
  }
  await loadHomeCatalog();
}

function openSettings() {
  els.pluginImportFeedback.textContent = '';
  renderPlugins();
  refreshLanProxyUi();
  if (isAuthenticated() && hasRealtimeSyncHub()) {
    fetchLanNodesHttp();
  }
  els.dialogSettings.showModal();
}

function bindEvents() {
  if (navigator.userAgent.includes('NETFlexAndroid') && els.btnPlayerDetached) {
    els.btnPlayerDetached.classList.add('hidden');
  }
  setupDialogCompat(els.dialogSettings, els.btnCloseSettings);
  setupDialogCompat(els.dialogDetail, els.btnCloseDetail);
  setupDialogCompat(els.dialogPlayer, els.btnClosePlayer);
  setupDialogCompat(els.dialogAdmin, els.btnCloseAdmin);

  els.btnStatusClose.addEventListener('click', () => showStatus(''));
  els.btnBrandHome.addEventListener('click', () => {
    state.activeView = 'explore';
    loadHomeCatalog();
  });
  els.btnSettings.addEventListener('click', openSettings);
  els.btnOnboardingImport.addEventListener('click', openSettings);

  if (els.btnLanProxyToggle) {
    els.btnLanProxyToggle.addEventListener('click', async () => {
      if (!hasLanProxyBridge()) return;
      const isRunning = els.btnLanProxyToggle.dataset.running === '1';
      els.btnLanProxyToggle.disabled = true;
      if (els.lanProxyFeedback) {
        els.lanProxyFeedback.textContent = isRunning ? 'Arresto Proxy LAN...' : 'Avvio Proxy LAN...';
      }
      try {
        let res;
        if (isRunning) {
          res = await api.lanProxyStop();
        } else {
          const backup = await exportLocalBackup();
          res = await api.lanProxyStart(state.plugins || [], backup.state);
        }
        renderLanProxyState(res);
        if (isAuthenticated()) {
          reportProxyStateToHub({
            canProxy: true,
            proxyRunning: Boolean(res.running),
            lanUrls: res.urls || [],
            lanToken: res.lanToken || '',
          });
        }
        if (els.lanProxyFeedback) {
          els.lanProxyFeedback.textContent = res.running
            ? 'Proxy LAN attivo! I dispositivi che si collegano riceveranno automaticamente i tuoi plugin.'
            : 'Proxy LAN fermato.';
        }
      } catch (err) {
        if (els.lanProxyFeedback) els.lanProxyFeedback.textContent = `Errore Proxy LAN: ${err.message}`;
      } finally {
        els.btnLanProxyToggle.disabled = false;
      }
    });
  }

  if (els.btnAccountSwitcher && els.accountSwitcherMenu) {
    els.btnAccountSwitcher.addEventListener('click', (event) => {
      event.stopPropagation();
      const willOpen = els.accountSwitcherMenu.classList.contains('hidden');
      setAccountDropdownOpen(willOpen);
    });
    document.addEventListener('click', (event) => {
      if (els.accountSwitcherMenu.classList.contains('hidden')) return;
      if (
        els.accountSwitcherMenu.contains(event.target) ||
        els.btnAccountSwitcher.contains(event.target)
      ) {
        return;
      }
      setAccountDropdownOpen(false);
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !els.accountSwitcherMenu.classList.contains('hidden')) {
        setAccountDropdownOpen(false);
      }
    });
  }

  if (els.btnTopbarLogout) {
    els.btnTopbarLogout.addEventListener('click', () => handleLogoutActive());
  }
  if (els.btnGateLogout) {
    els.btnGateLogout.addEventListener('click', () => handleLogoutActive());
  }
  if (els.btnAccountLogout) {
    els.btnAccountLogout.addEventListener('click', () => handleLogoutActive());
  }

  if (els.btnTopbarLogoutAll) {
    els.btnTopbarLogoutAll.addEventListener('click', () => handleLogoutAll());
  }
  if (els.btnGateLogoutAll) {
    els.btnGateLogoutAll.addEventListener('click', () => handleLogoutAll());
  }
  if (els.btnAccountLogoutAll) {
    els.btnAccountLogoutAll.addEventListener('click', () => handleLogoutAll());
  }

  if (els.btnTopbarAddAccount) {
    els.btnTopbarAddAccount.addEventListener('click', () => handleAddAccount());
  }
  if (els.btnGateAddAccount) {
    els.btnGateAddAccount.addEventListener('click', () => handleAddAccount());
  }
  if (els.btnSettingsAddAccount) {
    els.btnSettingsAddAccount.addEventListener('click', () => handleAddAccount());
  }

  if (els.btnGateSwitchAccount && els.gateAccountsDrawer) {
    els.btnGateSwitchAccount.addEventListener('click', () => {
      const willOpen = els.gateAccountsDrawer.classList.contains('hidden');
      els.gateAccountsDrawer.classList.toggle('hidden', !willOpen);
      els.btnGateSwitchAccount.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    });
  }

  if (els.btnTopbarAdmin && els.dialogAdmin) {
    els.btnTopbarAdmin.addEventListener('click', () => {
      setAccountDropdownOpen(false);
      openAdminDashboard();
    });
  }

  if (els.btnAuthCancel) {
    els.btnAuthCancel.addEventListener('click', () => {
      if (authGateAllowCancel) {
        closeAuthGate({ cancelled: true, user: null });
      }
    });
  }

  if (els.formAuthLogin) {
    els.formAuthLogin.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = els.inputLoginUsername.value.trim();
      const password = els.inputLoginPassword.value;
      if (els.authGateStatus) {
        els.authGateStatus.classList.remove('ok');
        els.authGateStatus.textContent = 'Accesso in corso...';
      }
      try {
        if (isAuthenticated()) {
          await flushActiveVaultBestEffort();
        }
        const user = await loginAccount(username, password);
        els.inputLoginPassword.value = '';
        closeAuthGate({ cancelled: false, user });
      } catch (err) {
        if (els.authGateStatus) {
          els.authGateStatus.classList.remove('ok');
          els.authGateStatus.textContent = err.message;
        }
      }
    });
  }

  if (els.formAuthRegister) {
    els.formAuthRegister.addEventListener('submit', async (e) => {
      e.preventDefault();
      const username = els.inputRegUsername.value.trim();
      const pw1 = els.inputRegPassword.value;
      const pw2 = els.inputRegPassword2.value;
      if (pw1 !== pw2) {
        if (els.authGateStatus) {
          els.authGateStatus.classList.remove('ok');
          els.authGateStatus.textContent = 'Le due password non coincidono.';
        }
        return;
      }
      if (els.authGateStatus) {
        els.authGateStatus.classList.remove('ok');
        els.authGateStatus.textContent = 'Invio registrazione...';
      }
      try {
        const res = await registerAccount(username, pw1);
        els.inputRegPassword.value = '';
        els.inputRegPassword2.value = '';
        if (els.authGateStatus) {
          els.authGateStatus.classList.add('ok');
          els.authGateStatus.textContent = res.message || 'Registrazione inviata! Attendi approvazione.';
        }
      } catch (err) {
        if (els.authGateStatus) {
          els.authGateStatus.classList.remove('ok');
          els.authGateStatus.textContent = err.message;
        }
      }
    });
  }

  if (els.formChangePassword) {
    els.formChangePassword.addEventListener('submit', async (event) => {
      event.preventDefault();
      const curPw = els.inputCurrentPassword.value;
      const newPw = els.inputNewPassword.value;
      if (els.changePasswordFeedback) els.changePasswordFeedback.textContent = 'Aggiornamento e ri-cifratura vault...';
      try {
        const backup = await exportLocalBackup();
        await changeAccountPassword(curPw, newPw, backup.state);
        els.inputCurrentPassword.value = '';
        els.inputNewPassword.value = '';
        if (els.changePasswordFeedback) {
          els.changePasswordFeedback.textContent = '✓ Password aggiornata e vault ri-cifrato.';
        }
      } catch (err) {
        if (els.changePasswordFeedback) els.changePasswordFeedback.textContent = `Errore: ${err.message}`;
      }
    });
  }

  if (els.btnOpenAdmin && els.dialogAdmin) {
    els.btnOpenAdmin.addEventListener('click', () => {
      if (els.dialogSettings.open) els.dialogSettings.close();
      openAdminDashboard();
    });
  }
  if (els.btnAdminRefresh) {
    els.btnAdminRefresh.addEventListener('click', () => loadAdminUsers());
  }

  els.authTabButtons.forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const target = tabBtn.dataset.authTab;
      els.authTabButtons.forEach((b) => {
        const active = b === tabBtn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (els.formAuthLogin) els.formAuthLogin.classList.toggle('hidden', target !== 'login');
      if (els.formAuthRegister) els.formAuthRegister.classList.toggle('hidden', target !== 'register');
      if (els.authGateStatus) els.authGateStatus.textContent = '';
    });
  });

  if (els.btnExportBackup) {
    els.btnExportBackup.addEventListener('click', async () => {
      try {
        const backup = await exportLocalBackup();
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `net-flex-backup-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        URL.revokeObjectURL(url);
        if (els.backupFeedback) els.backupFeedback.textContent = 'Backup esportato con successo.';
      } catch (err) {
        if (els.backupFeedback) els.backupFeedback.textContent = `Errore esportazione: ${err.message}`;
      }
    });
  }

  if (els.btnImportBackup && els.inputImportBackup) {
    els.btnImportBackup.addEventListener('click', () => els.inputImportBackup.click());
    els.inputImportBackup.addEventListener('change', async (event) => {
      const file = event.target.files?.[0];
      event.target.value = '';
      if (!file) return;
      try {
        const text = await file.text();
        const restored = await importLocalBackup(text);
        state.plugins = restored.plugins || [];
        state.channels = restored.channels || [];
        provider.setPlugins(state.plugins);
        state.history = restored.history || [];
        state.watchlist = restored.watchlist || [];
        state.favorites = restored.favorites || [];
        renderPlugins();
        renderContinueWatching();
        if (state.plugins.length > 0) await loadHomeCatalog();
        if (els.backupFeedback) els.backupFeedback.textContent = 'Backup ripristinato con successo.';
      } catch (err) {
        if (els.backupFeedback) els.backupFeedback.textContent = `Errore importazione: ${err.message}`;
      }
    });
  }

  els.usageModeButtons.forEach((btn) => {
    btn.addEventListener('click', () => selectUsageMode(btn.dataset.usageMode || 'browser'));
  });

  els.extMethodButtons.forEach((methodBtn) => {
    methodBtn.addEventListener('click', () => {
      const target = methodBtn.dataset.extMethod;
      els.extMethodButtons.forEach((b) => {
        const active = b === methodBtn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (els.extMethodViolentmonkey) {
        els.extMethodViolentmonkey.classList.toggle('hidden', target !== 'violentmonkey');
      }
      if (els.extMethodCustom) {
        els.extMethodCustom.classList.toggle('hidden', target !== 'custom');
      }
    });
  });

  els.extTabButtons.forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const target = tabBtn.dataset.extTab;
      els.extTabButtons.forEach((b) => {
        const active = b === tabBtn;
        b.classList.toggle('active', active);
        b.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (els.extGuideChromium) els.extGuideChromium.classList.toggle('hidden', target !== 'chromium');
      if (els.extGuideFirefox) els.extGuideFirefox.classList.toggle('hidden', target !== 'firefox');
    });
  });

  els.viewTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const nextView = tab.dataset.view || 'explore';
      switchView(nextView);
    });
  });

  els.btnDetailWatchlist.addEventListener('click', () => {
    if (state.currentSeries) toggleWatchlistItem(state.currentSeries);
  });
  els.btnDetailFavorite.addEventListener('click', () => {
    if (state.currentSeries) toggleFavoriteItem(state.currentSeries);
  });

  els.btnChoosePluginFile.addEventListener('click', () => {
    els.inputImportPluginFile.click();
  });

  els.formImportPluginUrl.addEventListener('submit', async (event) => {
    event.preventDefault();
    const url = els.inputPluginUrl.value.trim();
    if (!url) return;
    els.pluginImportFeedback.textContent = 'Download plugin in corso...';
    try {
      const res = await api.importPluginUrl(url);
      els.inputPluginUrl.value = '';
      await applyPluginSyncResult(res, `Plugin "${res.plugin.name}" importato da URL.`);
    } catch (err) {
      els.pluginImportFeedback.textContent = `Errore: ${err.message}`;
    }
  });

  els.inputImportPluginFile.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    els.pluginImportFeedback.textContent = 'Importazione file...';
    try {
      const text = await file.text();
      const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
      const res = await api.importPluginFile(parsed);
      await applyPluginSyncResult(res, `Plugin "${res.plugin.name}" importato.`);
    } catch (err) {
      els.pluginImportFeedback.textContent = `Errore: ${err.message}`;
    }
  });

  if (els.btnPastePluginClipboard && els.inputPluginJson) {
    els.btnPastePluginClipboard.addEventListener('click', async () => {
      try {
        if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
          const clip = await navigator.clipboard.readText();
          if (clip) {
            els.inputPluginJson.value = clip;
            els.pluginImportFeedback.textContent = 'Contenuto incollato dagli appunti. Premi "Importa JSON".';
            return;
          }
        }
      } catch (_e) {}
      els.inputPluginJson.focus();
      els.pluginImportFeedback.textContent = 'Incolla manualmente il JSON nel campo qui sotto (Ctrl+V / tieni premuto → Incolla).';
    });
  }

  if (els.formImportPluginJson && els.inputPluginJson) {
    els.formImportPluginJson.addEventListener('submit', async (event) => {
      event.preventDefault();
      const raw = els.inputPluginJson.value.trim().replace(/^\uFEFF/, '');
      if (!raw) {
        els.pluginImportFeedback.textContent = 'Incolla prima il codice JSON del plugin.';
        return;
      }
      els.pluginImportFeedback.textContent = 'Importazione JSON in corso...';
      try {
        const parsed = JSON.parse(raw);
        const res = await api.importPluginFile(parsed);
        els.inputPluginJson.value = '';
        if (els.pluginPasteDetails) els.pluginPasteDetails.open = false;
        await applyPluginSyncResult(res, `Plugin "${res.plugin.name}" importato.`);
      } catch (err) {
        els.pluginImportFeedback.textContent = `Errore: ${err.message}`;
      }
    });
  }

  els.searchForm.addEventListener('submit', (event) => {
    event.preventDefault();
    search(els.searchInput.value);
  });

  els.segButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextType = btn.dataset.type || 'all';
      if (state.contentType === nextType) return;
      state.contentType = nextType;
      els.segButtons.forEach((b) => b.classList.toggle('active', b === btn));
      if (state.activeView === 'watchlist') {
        renderSavedGrid(state.watchlist, 'La mia lista', 'Nessun titolo salvato in La mia lista.');
      } else if (state.activeView === 'favorites') {
        renderSavedGrid(state.favorites, 'Preferiti', 'Nessun titolo salvato nei Preferiti.');
      } else if (state.query) {
        search(state.query);
      } else {
        loadHomeCatalog();
      }
    });
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  if (window.location.protocol !== 'http:' && window.location.protocol !== 'https:') return;

  const hadController = Boolean(navigator.serviceWorker.controller);
  let refreshing = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || refreshing) return;
    refreshing = true;
    window.location.reload();
  });

  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

const DISCLAIMER_STORAGE_KEY = 'netflex_disclaimer_accepted_v1';

const DEFAULT_RELEASE_LINKS = {
  tag: 'v1.3.3',
  androidApk: 'https://github.com/danlig/net-flex/releases/download/v1.3.3/NET-Flex-v1.3.3-android.apk',
  winSetup: 'https://github.com/danlig/net-flex/releases/download/v1.3.3/NET-Flex.Setup.1.3.3.exe',
  winZip: 'https://github.com/danlig/net-flex/releases/download/v1.3.3/NET-Flex-1.3.3-win.zip',
  linuxAppImage: 'https://github.com/danlig/net-flex/releases/download/v1.3.3/NET-Flex-1.3.3.AppImage',
  linuxDeb: 'https://github.com/danlig/net-flex/releases/download/v1.3.3/net-flex_1.3.3_amd64.deb',
  releasesPage: 'https://github.com/danlig/net-flex/releases/latest',
};
let releaseFetchPromise = null;

function selectUsageMode(mode) {
  els.usageModeButtons.forEach((b) => {
    const active = b.dataset.usageMode === mode;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if (els.usagePanelBrowser) els.usagePanelBrowser.classList.toggle('hidden', mode !== 'browser');
  if (els.usagePanelAndroid) els.usagePanelAndroid.classList.toggle('hidden', mode !== 'android');
  if (els.usagePanelDesktop) els.usagePanelDesktop.classList.toggle('hidden', mode !== 'desktop');
}

function applyReleaseLinks(links) {
  document.querySelectorAll('[data-dl]').forEach((anchor) => {
    const key = anchor.dataset.dl;
    if (key && links[key]) {
      anchor.href = links[key];
    }
  });
  if (links.tag) {
    if (els.releaseTagAndroid) els.releaseTagAndroid.textContent = links.tag;
    if (els.releaseTagDesktop) els.releaseTagDesktop.textContent = links.tag;
  }
}

function loadLatestGithubRelease() {
  if (releaseFetchPromise) return releaseFetchPromise;
  applyReleaseLinks(DEFAULT_RELEASE_LINKS);

  releaseFetchPromise = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const res = await fetch('https://api.github.com/repos/danlig/net-flex/releases/latest', {
        headers: { Accept: 'application/vnd.github+json' },
        signal: controller.signal,
      });
      if (!res.ok) return DEFAULT_RELEASE_LINKS;
      const data = await res.json();
      const assets = Array.isArray(data && data.assets) ? data.assets : [];
      const links = {
        ...DEFAULT_RELEASE_LINKS,
        tag: (data && data.tag_name) || DEFAULT_RELEASE_LINKS.tag,
        releasesPage: (data && data.html_url) || DEFAULT_RELEASE_LINKS.releasesPage,
      };
      for (const asset of assets) {
        const name = String((asset && asset.name) || '');
        const url = asset && asset.browser_download_url;
        if (!url) continue;
        if (/\.apk$/i.test(name)) links.androidApk = url;
        else if (/setup.*\.exe$/i.test(name) || /\.exe$/i.test(name)) links.winSetup = url;
        else if (/-win\.zip$/i.test(name)) links.winZip = url;
        else if (/\.AppImage$/i.test(name)) links.linuxAppImage = url;
        else if (/\.deb$/i.test(name)) links.linuxDeb = url;
      }
      applyReleaseLinks(links);
      return links;
    } catch (_err) {
      return DEFAULT_RELEASE_LINKS;
    } finally {
      clearTimeout(timer);
    }
  })();
  return releaseFetchPromise;
}

function setAppLockedForGate(locked) {
  document.body.classList.toggle('ext-gate-locked', locked);
  if (els.topbar) els.topbar.inert = locked;
  if (els.appShell) els.appShell.inert = locked;
  if (els.extGate && !locked) els.extGate.classList.add('hidden');
}

async function ensureDisclaimerAccepted() {
  try {
    if (localStorage.getItem(DISCLAIMER_STORAGE_KEY) === '1') {
      return;
    }
  } catch (_e) {}

  if (!els.disclaimerGate || !els.btnDisclaimerAccept || !els.disclaimerCheckbox) {
    return;
  }

  document.body.classList.add('ext-gate-locked');
  if (els.topbar) els.topbar.inert = true;
  if (els.appShell) els.appShell.inert = true;
  els.disclaimerGate.classList.remove('hidden');

  await new Promise((resolve) => {
    const syncBtn = () => {
      els.btnDisclaimerAccept.disabled = !els.disclaimerCheckbox.checked;
    };
    syncBtn();
    els.disclaimerCheckbox.addEventListener('change', syncBtn);
    els.btnDisclaimerAccept.addEventListener('click', () => {
      if (!els.disclaimerCheckbox.checked) return;
      try {
        localStorage.setItem(DISCLAIMER_STORAGE_KEY, '1');
      } catch (_e) {}
      els.disclaimerGate.classList.add('hidden');
      document.body.classList.remove('ext-gate-locked');
      if (els.topbar) els.topbar.inert = false;
      if (els.appShell) els.appShell.inert = false;
      resolve();
    });
  });
}

async function ensureHostingExtensionGate() {
  const cfg = getHostingConfig();
  if (els.extGateDownload && cfg.extensionDownloadUrl) {
    els.extGateDownload.href = cfg.extensionDownloadUrl;
  }
  if (els.extUserscriptInstall && cfg.userscriptUrl) {
    els.extUserscriptInstall.href = cfg.userscriptUrl;
  }

  const initial = await checkExtension(1200);
  if (initial.ok) {
    setAppLockedForGate(false);
    return;
  }

  // Native WebView bridges (Electron / Android) may finish injecting right around DOMContentLoaded
  if (navigator.userAgent.includes('Electron') || navigator.userAgent.includes('NETFlexAndroid')) {
    const nativeRetry = await new Promise((resolve) => {
      const t = setTimeout(() => { unsub(); resolve(null); }, 1500);
      const unsub = onExtensionReady(() => {
        clearTimeout(t);
        unsub();
        resolve(true);
      });
      checkExtension(600).then((r) => {
        if (r.ok) {
          clearTimeout(t);
          unsub();
          resolve(true);
        }
      });
    });
    if (nativeRetry) {
      await checkExtension(1000);
      setAppLockedForGate(false);
      return;
    }
  }

  if (els.extGate) {
    const defaultMode = /Android/i.test(navigator.userAgent) ? 'android' : 'browser';
    selectUsageMode(defaultMode);
    els.extGate.classList.remove('hidden');
  }
  loadLatestGithubRelease();

  let userscriptSource = '';
  const userscriptUrl = cfg.userscriptUrl || '/extension/net-flex-companion.user.js';
  fetch(userscriptUrl, { cache: 'no-store' })
    .then((r) => (r.ok ? r.text() : ''))
    .then((txt) => {
      if (!txt) return;
      userscriptSource = txt;
      if (els.extUserscriptCode) {
        const codeEl = els.extUserscriptCode.querySelector('code');
        if (codeEl) codeEl.textContent = txt;
        else els.extUserscriptCode.textContent = txt;
      }
    })
    .catch(() => {});

  if (els.btnCopyUserscript) {
    els.btnCopyUserscript.addEventListener('click', async () => {
      const textToCopy = userscriptSource || (els.extUserscriptCode ? els.extUserscriptCode.textContent : '');
      if (!textToCopy) return;
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(textToCopy);
        } else {
          const ta = document.createElement('textarea');
          ta.value = textToCopy;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        const prev = els.btnCopyUserscript.textContent;
        els.btnCopyUserscript.textContent = '✓ Codice copiato!';
        setTimeout(() => {
          if (els.btnCopyUserscript) els.btnCopyUserscript.textContent = prev;
        }, 2200);
      } catch (_e) {}
    });
  }

  const updateGateText = (res) => {
    if (res.outdated) {
      if (els.extGateTitle) els.extGateTitle.textContent = 'Aggiornamento Companion Richiesto';
      if (els.extGateStatus) {
        els.extGateStatus.classList.remove('ok');
        els.extGateStatus.textContent = `Rilevato v${res.version}, richiesta v${res.minVersion} o superiore.`;
      }
    } else {
      if (els.extGateTitle) els.extGateTitle.textContent = 'Estensione Browser Richiesta';
      if (els.extGateStatus) {
        els.extGateStatus.classList.remove('ok');
        els.extGateStatus.textContent = 'Nessuna estensione o script rilevato. Installa Violentmonkey o l\'estensione custom e clicca Ricontrolla.';
      }
    }
  };

  updateGateText(initial);
  setAppLockedForGate(true);

  await new Promise((resolve) => {
    let resolved = false;
    const finish = () => {
      if (resolved) return;
      resolved = true;
      unsubReady();
      setAppLockedForGate(false);
      resolve();
    };

    const recheck = async () => {
      if (els.extGateStatus) {
        els.extGateStatus.classList.remove('ok');
        els.extGateStatus.textContent = 'Verifica in corso...';
      }
      const res = await checkExtension(1500);
      if (res.ok) {
        if (els.extGateStatus) {
          els.extGateStatus.classList.add('ok');
          const label = res.provider === 'violentmonkey' ? 'Violentmonkey' : 'Estensione';
          els.extGateStatus.textContent = `${label} v${res.version} rilevato! Avvio...`;
        }
        finish();
      } else {
        updateGateText(res);
      }
    };

    const unsubReady = onExtensionReady(() => {
      recheck();
    });

    if (els.btnExtRecheck) {
      els.btnExtRecheck.addEventListener('click', recheck);
    }
  });
}

function renderLanProxyState(info) {
  if (!els.lanProxySection) return;
  const running = Boolean(info && info.running);
  if (els.lanProxyStatus) {
    els.lanProxyStatus.textContent = running ? `Attivo (porta ${info.port})` : 'Spento';
    els.lanProxyStatus.classList.toggle('active', running);
  }
  if (els.btnLanProxyToggle) {
    els.btnLanProxyToggle.dataset.running = running ? '1' : '0';
    els.btnLanProxyToggle.textContent = running ? '⏹ Ferma Proxy LAN' : '▶ Avvia Proxy LAN';
  }
  if (els.lanProxyUrls) {
    els.lanProxyUrls.replaceChildren();
    const urls = running && Array.isArray(info.urls) ? info.urls : [];
    if (urls.length === 0) {
      els.lanProxyUrls.classList.add('hidden');
    } else {
      els.lanProxyUrls.classList.remove('hidden');
      for (const u of urls) {
        const row = document.createElement('div');
        row.className = 'lan-proxy-url-row';
        const code = document.createElement('span');
        code.className = 'lan-proxy-url-code';
        code.textContent = u;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn btn-sm';
        copyBtn.textContent = '📋 Copia';
        copyBtn.addEventListener('click', async () => {
          try {
            await navigator.clipboard?.writeText(u);
            copyBtn.textContent = '✓ Copiato';
            setTimeout(() => { copyBtn.textContent = '📋 Copia'; }, 1800);
          } catch (_e) {}
        });
        row.append(code, copyBtn);
        els.lanProxyUrls.appendChild(row);
      }
    }
  }
}

async function refreshLanProxyUi() {
  if (!els.lanProxySection) return;
  if (!hasLanProxyBridge() && (navigator.userAgent.includes('Electron') || navigator.userAgent.includes('NETFlexAndroid'))) {
    await checkExtension(1000).catch(() => {});
  }
  if (!hasLanProxyBridge()) {
    els.lanProxySection.hidden = true;
    return;
  }
  els.lanProxySection.hidden = false;
  try {
    const info = await api.lanProxyStatus();
    renderLanProxyState(info);
  } catch (_e) {}
}

function formatDateTime(ts) {
  if (!ts) return 'Mai';
  try {
    return new Date(ts).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
  } catch (_e) {
    return '-';
  }
}

async function openAdminDashboard() {
  if (!els.dialogAdmin) return;
  if (!els.dialogAdmin.open) els.dialogAdmin.showModal();
  await loadAdminUsers();
}

async function loadAdminUsers() {
  if (!els.adminUsersList) return;
  if (els.adminSummary) els.adminSummary.textContent = 'Caricamento utenti...';
  els.adminUsersList.replaceChildren();
  try {
    const res = await adminApi.listUsers();
    const users = Array.isArray(res.users) ? res.users : [];
    const pendingCount = users.filter((u) => u.status === 'pending').length;
    if (els.adminSummary) {
      els.adminSummary.textContent = `${users.length} utenti totali · ${pendingCount} in attesa di approvazione`;
    }
    const me = getCurrentUser();
    for (const u of users) {
      const card = document.createElement('div');
      card.className = 'admin-user-card';

      const head = document.createElement('div');
      head.className = 'admin-user-head';
      const nameEl = document.createElement('span');
      nameEl.className = 'admin-user-name';
      nameEl.textContent = `${u.username}${u.role === 'admin' ? ' (Super-Admin)' : ''}`;
      const pill = document.createElement('span');
      pill.className = `admin-status-pill ${u.status}`;
      pill.textContent =
        u.status === 'approved' ? 'Approvato' : u.status === 'pending' ? 'In attesa' : 'Disabilitato';
      head.append(nameEl, pill);

      const ipsText = (u.ips && u.ips.length > 0)
        ? u.ips.map((x) => x.ip).join(', ')
        : (u.lastIp || 'N/D');
      const meta = document.createElement('div');
      meta.className = 'admin-user-meta';
      meta.textContent =
        `IP: ${ipsText} · Ultimo accesso: ${formatDateTime(u.lastSeenAt)} · Sessioni attive: ${u.activeSessions}`;

      const actions = document.createElement('div');
      actions.className = 'admin-user-actions';

      if (u.status !== 'approved') {
        const approveBtn = document.createElement('button');
        approveBtn.type = 'button';
        approveBtn.className = 'btn btn-primary btn-sm';
        approveBtn.textContent = '✓ Approva';
        approveBtn.addEventListener('click', async () => {
          await adminApi.approveUser(u.id);
          await loadAdminUsers();
        });
        actions.appendChild(approveBtn);
      }

      if (!me || u.id !== me.id) {
        if (u.status === 'approved') {
          const disableBtn = document.createElement('button');
          disableBtn.type = 'button';
          disableBtn.className = 'btn btn-sm';
          disableBtn.textContent = '⛔ Disabilita';
          disableBtn.addEventListener('click', async () => {
            await adminApi.disableUser(u.id);
            await loadAdminUsers();
          });
          actions.appendChild(disableBtn);
        }

        const revokeBtn = document.createElement('button');
        revokeBtn.type = 'button';
        revokeBtn.className = 'btn btn-sm';
        revokeBtn.textContent = '🔑 Revoca sessioni';
        revokeBtn.addEventListener('click', async () => {
          await adminApi.revokeSessions(u.id);
          await loadAdminUsers();
        });
        actions.appendChild(revokeBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn btn-sm';
        delBtn.textContent = '🗑️ Rimuovi';
        delBtn.addEventListener('click', async () => {
          if (!window.confirm(`Rimuovere definitivamente l'utente "${u.username}"?`)) return;
          await adminApi.deleteUser(u.id);
          await loadAdminUsers();
        });
        actions.appendChild(delBtn);
      }

      card.append(head, meta, actions);
      els.adminUsersList.appendChild(card);
    }
  } catch (err) {
    if (els.adminSummary) els.adminSummary.textContent = `Errore: ${err.message}`;
  }
}

function renderRemoteLanNodes(nodes) {
  const myId = getDeviceId();
  const remoteHosts = (Array.isArray(nodes) ? nodes : []).filter((n) => n.deviceId !== myId);

  const populateList = (container, statusEl) => {
    if (!container) return;
    container.replaceChildren();
    for (const node of remoteHosts) {
      const row = document.createElement('div');
      row.className = 'lan-proxy-url-row';

      const info = document.createElement('span');
      info.className = 'lan-proxy-url-code';
      const icon = node.platform === 'android' ? '📱' : '💻';
      info.textContent = `${icon} ${node.deviceName}${node.proxyRunning ? ' (Proxy attivo)' : ' (Online)'}`;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-primary btn-sm';
      btn.textContent = node.proxyRunning ? '⚡ Connetti ora' : '⚡ Avvia & Connetti';
      btn.addEventListener('click', () => {
        btn.disabled = true;
        if (statusEl) {
          statusEl.classList.remove('ok');
          statusEl.textContent = `Invio comando a ${node.deviceName}...`;
        }
        requestRemoteLanStart(node.deviceId);
        setTimeout(() => { btn.disabled = false; }, 6000);
      });

      row.append(info, btn);
      container.appendChild(row);
    }
  };

  if (els.gateRemoteLanBox) {
    els.gateRemoteLanBox.classList.toggle('hidden', remoteHosts.length === 0);
    populateList(els.gateRemoteLanList, els.gateRemoteLanStatus);
  }
  if (els.remoteLanSection) {
    els.remoteLanSection.hidden = remoteHosts.length === 0;
    populateList(els.remoteLanList, els.remoteLanFeedback);
  }
}

let authGateResolve = null;
let authGateAllowCancel = false;
let accountBusy = false;

function setAccountDropdownOpen(open) {
  if (!els.accountSwitcherMenu || !els.btnAccountSwitcher) return;
  els.accountSwitcherMenu.classList.toggle('hidden', !open);
  els.btnAccountSwitcher.setAttribute('aria-expanded', open ? 'true' : 'false');
}

function setAuthTab(target) {
  els.authTabButtons.forEach((b) => {
    const active = b.dataset.authTab === target;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  if (els.formAuthLogin) els.formAuthLogin.classList.toggle('hidden', target !== 'login');
  if (els.formAuthRegister) els.formAuthRegister.classList.toggle('hidden', target !== 'register');
}

function getAccountInitial(username) {
  const clean = String(username || '').trim();
  return clean ? clean[0].toUpperCase() : '?';
}

function renderAccountListInto(container, accounts, { context = 'dropdown' } = {}) {
  if (!container) return;
  container.innerHTML = '';
  if (!accounts.length) return;

  for (const acc of accounts) {
    const row = document.createElement('div');
    row.className = `account-item${acc.isActive ? ' is-active' : ''}`;

    const mainBtn = document.createElement('button');
    mainBtn.type = 'button';
    mainBtn.className = 'account-item-main';
    mainBtn.title = acc.isActive
      ? 'Account attivo'
      : acc.connected
        ? `Passa subito a ${acc.user.username}`
        : `Accedi come ${acc.user.username}`;

    const avatar = document.createElement('span');
    avatar.className = 'account-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = getAccountInitial(acc.user.username);

    const meta = document.createElement('span');
    meta.className = 'account-item-meta';

    const nameRow = document.createElement('span');
    nameRow.className = 'account-item-name-row';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'account-item-name';
    nameSpan.textContent = acc.user.username;
    nameRow.appendChild(nameSpan);

    if (acc.user.role === 'admin') {
      const roleSpan = document.createElement('span');
      roleSpan.className = 'lan-proxy-badge active';
      roleSpan.textContent = 'Admin';
      nameRow.appendChild(roleSpan);
    }

    const statusSpan = document.createElement('span');
    statusSpan.className = `account-item-status ${acc.connected ? 'connected' : 'signed-out'}`;
    if (acc.isActive) {
      statusSpan.textContent = '● Attivo';
    } else if (acc.connected) {
      statusSpan.textContent = '● Connesso • 1 clic';
    } else {
      statusSpan.textContent = '○ Disconnesso';
    }

    meta.appendChild(nameRow);
    meta.appendChild(statusSpan);
    mainBtn.appendChild(avatar);
    mainBtn.appendChild(meta);

    mainBtn.addEventListener('click', () => {
      if (acc.isActive) {
        setAccountDropdownOpen(false);
        if (els.gateAccountsDrawer) {
          els.gateAccountsDrawer.classList.add('hidden');
        }
        if (els.btnGateSwitchAccount) {
          els.btnGateSwitchAccount.setAttribute('aria-expanded', 'false');
        }
        return;
      }
      if (acc.connected) {
        handleSwitchAccount(acc.key);
      } else {
        handleReauthAccount(acc.user.username);
      }
    });

    const actions = document.createElement('div');
    actions.className = 'account-item-actions';

    if (acc.connected && !acc.isActive) {
      const signOutBtn = document.createElement('button');
      signOutBtn.type = 'button';
      signOutBtn.className = 'account-mini-btn';
      signOutBtn.textContent = 'Esci';
      signOutBtn.title = `Disconnetti ${acc.user.username}`;
      signOutBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        await logoutAccount(acc.key);
        renderAccountUi();
      });
      actions.appendChild(signOutBtn);
    }

    if (!acc.isActive || context === 'auth-gate') {
      const forgetBtn = document.createElement('button');
      forgetBtn.type = 'button';
      forgetBtn.className = 'account-mini-btn forget';
      forgetBtn.textContent = '×';
      forgetBtn.title = `Dimentica ${acc.user.username} su questo dispositivo`;
      forgetBtn.setAttribute('aria-label', `Dimentica ${acc.user.username}`);
      forgetBtn.addEventListener('click', async (ev) => {
        ev.stopPropagation();
        const wasActive = acc.isActive;
        await forgetAccount(acc.key);
        renderAccountUi();
        if (wasActive && isAuthRequired() && !isAuthenticated() && !authGateResolve) {
          await handleLogoutCleanupAndPrompt();
        }
      });
      actions.appendChild(forgetBtn);
    }

    row.appendChild(mainBtn);
    row.appendChild(actions);
    container.appendChild(row);
  }
}

function renderAccountUi() {
  const user = getCurrentUser();
  const accounts = getSavedAccounts();
  const anyConnected = accounts.some((a) => a.connected);
  const showAuthControls = isAuthRequired() && Boolean(user);

  if (els.topbarAccountControls) {
    els.topbarAccountControls.hidden = !showAuthControls;
  }
  if (els.gateAccountBar) {
    els.gateAccountBar.classList.toggle('hidden', !showAuthControls);
  }
  if (!showAuthControls && els.gateAccountsDrawer) {
    els.gateAccountsDrawer.classList.add('hidden');
    if (els.btnGateSwitchAccount) els.btnGateSwitchAccount.setAttribute('aria-expanded', 'false');
  }

  if (els.authSavedAccountsWrap) {
    els.authSavedAccountsWrap.classList.toggle('hidden', accounts.length === 0);
  }
  renderAccountListInto(els.authSavedAccountsList, accounts, { context: 'auth-gate' });

  if (els.btnTopbarLogoutAll) els.btnTopbarLogoutAll.hidden = !anyConnected;
  if (els.btnGateLogoutAll) els.btnGateLogoutAll.hidden = !anyConnected;
  if (els.btnAccountLogoutAll) els.btnAccountLogoutAll.hidden = !anyConnected;

  if (!user) {
    setAccountDropdownOpen(false);
    if (els.accountSection) els.accountSection.hidden = true;
    return;
  }

  const initial = getAccountInitial(user.username);
  const isAdmin = user.role === 'admin';

  if (els.topbarAccountAvatar) els.topbarAccountAvatar.textContent = initial;
  if (els.topbarAccountName) els.topbarAccountName.textContent = user.username;
  if (els.dropdownAccountName) els.dropdownAccountName.textContent = user.username;
  if (els.dropdownAccountRole) {
    els.dropdownAccountRole.textContent = isAdmin ? 'Super-Admin' : 'Utente';
    els.dropdownAccountRole.classList.toggle('active', isAdmin);
  }
  if (els.btnTopbarAdmin) els.btnTopbarAdmin.hidden = !isAdmin;

  if (els.gateAccountAvatar) els.gateAccountAvatar.textContent = initial;
  if (els.gateAccountName) els.gateAccountName.textContent = user.username;

  if (els.accountSection) {
    els.accountSection.hidden = false;
    if (els.accountUsername) els.accountUsername.textContent = user.username;
    if (els.accountRoleBadge) {
      els.accountRoleBadge.textContent = isAdmin ? 'Super-Admin' : 'Utente';
      els.accountRoleBadge.classList.toggle('active', isAdmin);
    }
    if (els.btnOpenAdmin) els.btnOpenAdmin.hidden = !isAdmin;
  }

  renderAccountListInto(els.topbarAccountsList, accounts, { context: 'dropdown' });
  renderAccountListInto(els.gateAccountsList, accounts, { context: 'gate' });
  renderAccountListInto(els.settingsAccountsList, accounts, { context: 'settings' });
}

function closeAuthGate(result = { cancelled: false, user: null }) {
  if (els.authGate) els.authGate.classList.add('hidden');
  if (els.extGate) els.extGate.inert = false;
  const extGateVisible = els.extGate && !els.extGate.classList.contains('hidden');
  if (!extGateVisible) {
    document.body.classList.remove('ext-gate-locked');
    if (els.topbar) els.topbar.inert = false;
    if (els.appShell) els.appShell.inert = false;
  }
  authGateAllowCancel = false;
  if (els.btnAuthCancel) els.btnAuthCancel.classList.add('hidden');
  renderAccountUi();
  if (typeof authGateResolve === 'function') {
    const resFn = authGateResolve;
    authGateResolve = null;
    resFn(result);
  }
}

function openAuthGate({ allowCancel = false, prefillUsername = '', statusMsg = '', isError = false } = {}) {
  if (!els.authGate) {
    return Promise.resolve({ cancelled: true, user: null });
  }
  if (typeof authGateResolve === 'function') {
    authGateAllowCancel = Boolean(allowCancel);
    if (els.btnAuthCancel) els.btnAuthCancel.classList.toggle('hidden', !authGateAllowCancel);
    renderAccountUi();
    setAuthTab('login');
    if (prefillUsername && els.inputLoginUsername) {
      els.inputLoginUsername.value = prefillUsername;
      if (els.inputLoginPassword) {
        els.inputLoginPassword.value = '';
        els.inputLoginPassword.focus();
      }
    }
    if (els.authGateStatus && statusMsg) {
      els.authGateStatus.classList.toggle('ok', !isError);
      els.authGateStatus.textContent = statusMsg;
    }
    return new Promise((resolve) => {
      const prev = authGateResolve;
      authGateResolve = (result) => {
        prev(result);
        resolve(result);
      };
    });
  }

  authGateAllowCancel = Boolean(allowCancel);
  if (els.btnAuthCancel) els.btnAuthCancel.classList.toggle('hidden', !authGateAllowCancel);
  setAccountDropdownOpen(false);
  setAuthTab('login');
  renderAccountUi();

  if (els.authGateStatus) {
    els.authGateStatus.classList.toggle('ok', Boolean(statusMsg && !isError));
    els.authGateStatus.textContent = statusMsg || '';
  }

  if (prefillUsername && els.inputLoginUsername) {
    els.inputLoginUsername.value = prefillUsername;
    if (els.inputLoginPassword) els.inputLoginPassword.value = '';
  } else {
    if (els.inputLoginUsername) els.inputLoginUsername.value = '';
    if (els.inputLoginPassword) els.inputLoginPassword.value = '';
  }

  document.body.classList.add('ext-gate-locked');
  if (els.topbar) els.topbar.inert = true;
  if (els.appShell) els.appShell.inert = true;
  if (els.extGate && !els.extGate.classList.contains('hidden')) {
    els.extGate.inert = true;
  }
  els.authGate.classList.remove('hidden');

  setTimeout(() => {
    if (prefillUsername && els.inputLoginPassword) {
      els.inputLoginPassword.focus();
    } else if (els.inputLoginUsername) {
      els.inputLoginUsername.focus();
    }
  }, 20);

  return new Promise((resolve) => {
    authGateResolve = resolve;
  });
}

async function flushActiveVaultBestEffort() {
  if (!isAuthenticated()) return;
  cancelPendingVaultPush();
  try {
    const backup = await exportLocalBackup();
    await pushEncryptedVaultNow(backup.state);
  } catch (_e) {}
}

function clearActiveUiState() {
  if (state.searchAbort) {
    try {
      state.searchAbort.abort();
    } catch (_e) {}
    state.searchAbort = null;
  }
  if (els.dialogPlayer && els.dialogPlayer.open) els.dialogPlayer.close();
  if (els.dialogDetail && els.dialogDetail.open) els.dialogDetail.close();
  if (els.dialogSettings && els.dialogSettings.open) els.dialogSettings.close();
  if (els.dialogAdmin && els.dialogAdmin.open) els.dialogAdmin.close();
  setAccountDropdownOpen(false);
  if (els.gateAccountsDrawer) els.gateAccountsDrawer.classList.add('hidden');
  if (els.btnGateSwitchAccount) els.btnGateSwitchAccount.setAttribute('aria-expanded', 'false');

  state.plugins = [];
  state.channels = [];
  state.history = [];
  state.watchlist = [];
  state.favorites = [];
  state.results = [];
  state.query = '';
  state.activeView = 'explore';
  state.currentSeries = null;
  state.currentSeasons = [];
  state.currentEpisodes = [];
  if (els.searchInput) els.searchInput.value = '';
  provider.setPlugins([]);
  renderPlugins();
  renderContinueWatching();
  renderCatalog([], { heading: 'In evidenza', meta: '' });
  updateCountsAndVisibility();
}

function getUserStoreNamespace(user) {
  if (!user) return '';
  if (user.id != null && user.id !== '') return `user:${user.id}`;
  if (user.username) return `user:${String(user.username).trim().toLowerCase()}`;
  return '';
}

async function activateAccountContext(user, { reloadCatalog = true } = {}) {
  if (!user) return;
  clearActiveUiState();

  await setClientStoreNamespace(getUserStoreNamespace(user));
  setupRealtimeHubCallbacks();
  if (hasRealtimeSyncHub()) {
    disconnectSyncHub();
    connectSyncHub({ canProxy: hasLanProxyBridge() });
    fetchLanNodesHttp();
  }

  try {
    const decrypted = await pullEncryptedVault();
    if (decrypted) {
      await importLocalBackup({ state: decrypted });
    }
  } catch (_e) {}

  const [pluginsRes, historyRes, watchlistRes, favoritesRes] = await Promise.all([
    api.getPlugins(),
    api.getHistory(),
    api.getWatchlist(),
    api.getFavorites(),
  ]);
  state.plugins = pluginsRes.plugins || [];
  state.channels = pluginsRes.channels || [];
  provider.setPlugins(state.plugins);
  state.history = historyRes.history || [];
  state.watchlist = watchlistRes.watchlist || [];
  state.favorites = favoritesRes.favorites || [];

  if (hasLanProxyBridge()) {
    exportLocalBackup()
      .then((b) => api.lanProxySyncConfig(state.plugins, b.state))
      .catch(() => {});
    api
      .lanProxyStatus()
      .then((lanInfo) => {
        reportProxyStateToHub({
          canProxy: true,
          proxyRunning: Boolean(lanInfo.running),
          lanUrls: lanInfo.urls || [],
          lanToken: lanInfo.lanToken || '',
        });
      })
      .catch(() => {});
  }

  renderAccountUi();
  renderPlugins();
  renderContinueWatching();
  switchView('explore');

  const extGateHidden = !els.extGate || els.extGate.classList.contains('hidden');
  if (reloadCatalog && extGateHidden && state.plugins.length > 0) {
    await loadHomeCatalog();
  }
}

async function handleSwitchAccount(accountKey) {
  if (accountBusy) return;
  accountBusy = true;
  try {
    if (!authGateResolve) {
      await flushActiveVaultBestEffort();
    }
    const user = await switchAccount(accountKey);
    if (authGateResolve) {
      closeAuthGate({ cancelled: false, user });
      return;
    }
    await activateAccountContext(user, { reloadCatalog: true });
    showStatus(`Account attivo: ${user.username}`);
  } catch (err) {
    renderAccountUi();
    if (err && (err.code === 'ACCOUNT_SIGNED_OUT' || err.code === 'SESSION_EXPIRED')) {
      const msg =
        err.code === 'SESSION_EXPIRED'
          ? 'Sessione scaduta: inserisci la password per accedere.'
          : 'Account disconnesso: inserisci la password per accedere.';
      if (authGateResolve) {
        setAuthTab('login');
        if (els.inputLoginUsername && err.username) {
          els.inputLoginUsername.value = err.username;
        }
        if (els.inputLoginPassword) {
          els.inputLoginPassword.value = '';
          els.inputLoginPassword.focus();
        }
        if (els.authGateStatus) {
          els.authGateStatus.classList.remove('ok');
          els.authGateStatus.textContent = msg;
        }
      } else {
        const res = await openAuthGate({
          allowCancel: isAuthenticated(),
          prefillUsername: err.username || '',
          statusMsg: msg,
          isError: true,
        });
        if (!res.cancelled && res.user) {
          await activateAccountContext(res.user, { reloadCatalog: true });
          showStatus(`Accesso effettuato come ${res.user.username}`);
        }
      }
    } else if (els.authGateStatus && authGateResolve) {
      els.authGateStatus.classList.remove('ok');
      els.authGateStatus.textContent = err.message;
    } else {
      showStatus(`Errore cambio account: ${err.message}`, true);
    }
  } finally {
    accountBusy = false;
  }
}

async function handleReauthAccount(username) {
  if (authGateResolve) {
    setAuthTab('login');
    if (els.inputLoginUsername) els.inputLoginUsername.value = username || '';
    if (els.inputLoginPassword) {
      els.inputLoginPassword.value = '';
      els.inputLoginPassword.focus();
    }
    if (els.authGateStatus) {
      els.authGateStatus.classList.remove('ok');
      els.authGateStatus.textContent = `Inserisci la password per ${username}.`;
    }
    return;
  }
  const res = await openAuthGate({
    allowCancel: isAuthenticated(),
    prefillUsername: username || '',
    statusMsg: `Inserisci la password per ${username}.`,
  });
  if (!res.cancelled && res.user) {
    await activateAccountContext(res.user, { reloadCatalog: true });
    showStatus(`Accesso effettuato come ${res.user.username}`);
  }
}

async function handleAddAccount() {
  if (accountBusy) return;
  if (els.dialogSettings && els.dialogSettings.open) els.dialogSettings.close();
  setAccountDropdownOpen(false);
  if (els.gateAccountsDrawer) els.gateAccountsDrawer.classList.add('hidden');
  if (els.btnGateSwitchAccount) els.btnGateSwitchAccount.setAttribute('aria-expanded', 'false');

  const res = await openAuthGate({ allowCancel: true });
  if (!res.cancelled && res.user) {
    await activateAccountContext(res.user, { reloadCatalog: true });
    showStatus(`Accesso effettuato come ${res.user.username}`);
  }
}

async function handleLogoutCleanupAndPrompt() {
  clearActiveUiState();
  renderAccountUi();
  const res = await openAuthGate({ allowCancel: false });
  if (res && res.user) {
    await activateAccountContext(res.user, { reloadCatalog: true });
    showStatus(`Accesso effettuato come ${res.user.username}`);
  }
}

async function handleLogoutActive() {
  if (accountBusy) return;
  accountBusy = true;
  try {
    await flushActiveVaultBestEffort();
    await logoutAccount();
  } finally {
    accountBusy = false;
  }
  await handleLogoutCleanupAndPrompt();
}

async function handleLogoutAll() {
  if (accountBusy) return;
  accountBusy = true;
  try {
    await flushActiveVaultBestEffort();
    await logoutAllAccounts();
  } finally {
    accountBusy = false;
  }
  await handleLogoutCleanupAndPrompt();
}

async function ensureAuthGate() {
  if (!isAuthRequired()) return;
  const restored = await restoreAuthSession();
  if (restored) {
    renderAccountUi();
    return;
  }
  await openAuthGate({ allowCancel: false });
}

function setupRealtimeHubCallbacks() {
  setSyncHandlers({
    onNodesUpdate: (nodes) => {
      renderRemoteLanNodes(nodes);
    },
    onCmdLanStart: async (requesterDeviceId) => {
      if (!hasLanProxyBridge()) return;
      try {
        const backup = await exportLocalBackup();
        const res = await api.lanProxyStart(state.plugins || [], backup.state);
        renderLanProxyState(res);
        reportProxyStateToHub({
          canProxy: true,
          proxyRunning: Boolean(res.running),
          lanUrls: res.urls || [],
          lanToken: res.lanToken || '',
          requesterDeviceId,
        });
      } catch (_e) {}
    },
    onCmdLanStop: async () => {
      if (!hasLanProxyBridge()) return;
      try {
        const res = await api.lanProxyStop();
        renderLanProxyState(res);
        reportProxyStateToHub({
          canProxy: true,
          proxyRunning: false,
          lanUrls: [],
          lanToken: '',
        });
      } catch (_e) {}
    },
    onLanReady: ({ lanUrls, lanToken }) => {
      const target = Array.isArray(lanUrls) && lanUrls[0];
      if (!target) return;
      const dest = lanToken ? `${target}/#lan_token=${encodeURIComponent(lanToken)}` : `${target}/`;
      if (els.gateRemoteLanStatus) {
        els.gateRemoteLanStatus.classList.add('ok');
        els.gateRemoteLanStatus.textContent = `Proxy LAN pronto! Apertura ${target}...`;
      }
      if (els.remoteLanFeedback) {
        els.remoteLanFeedback.textContent = `Proxy LAN pronto! Apertura ${target}...`;
      }
      window.location.href = dest;
    },
    onLanError: (errMsg) => {
      if (els.gateRemoteLanStatus) els.gateRemoteLanStatus.textContent = errMsg;
      if (els.remoteLanFeedback) els.remoteLanFeedback.textContent = errMsg;
    },
    onVaultUpdated: async () => {
      try {
        const decrypted = await pullEncryptedVault();
        if (!decrypted) return;
        const restored = await importLocalBackup({ state: decrypted });
        state.plugins = restored.plugins || [];
        state.channels = restored.channels || [];
        provider.setPlugins(state.plugins);
        state.history = restored.history || [];
        state.watchlist = restored.watchlist || [];
        state.favorites = restored.favorites || [];
        renderPlugins();
        renderContinueWatching();
      } catch (_e) {}
    },
  });
}

async function init() {
  bindEvents();
  registerServiceWorker();

  window.__netflexApp = {
    openSettings,
    focusSearch,
    search,
    loadHomeCatalog,
    switchView,
  };

  try {
    await ensureDisclaimerAccepted();
    await initApiMode();
    loadLatestGithubRelease();

    if (isAuthRequired()) {
      await ensureAuthGate();
      const activeUser = getCurrentUser();
      if (activeUser) {
        await setClientStoreNamespace(getUserStoreNamespace(activeUser));
      }
      renderAccountUi();
      setupRealtimeHubCallbacks();
      if (hasRealtimeSyncHub()) {
        connectSyncHub({ canProxy: false });
        fetchLanNodesHttp();
      }
      try {
        const decrypted = await pullEncryptedVault();
        if (decrypted) {
          await importLocalBackup({ state: decrypted });
        }
      } catch (_e) {}
    } else {
      renderAccountUi();
    }

    if (isHostingMode()) {
      await ensureHostingExtensionGate();
      await initExtensionImgRules();
    }
    if (isProxyMode()) {
      await api.syncFromHostConfig();
    }
    if ((isHostingMode() || isProxyMode()) && els.localBackupSection) {
      els.localBackupSection.hidden = false;
    }
    await refreshLanProxyUi();
    if (isAuthenticated() && hasLanProxyBridge()) {
      const lanInfo = await api.lanProxyStatus().catch(() => ({ running: false, urls: [], lanToken: '' }));
      reportProxyStateToHub({
        canProxy: true,
        proxyRunning: Boolean(lanInfo.running),
        lanUrls: lanInfo.urls || [],
        lanToken: lanInfo.lanToken || '',
      });
    }

    document.body.classList.remove('app-booting');

    const [pluginsRes, historyRes, watchlistRes, favoritesRes] = await Promise.all([
      api.getPlugins(),
      api.getHistory(),
      api.getWatchlist(),
      api.getFavorites(),
    ]);
    state.plugins = pluginsRes.plugins || [];
    state.channels = pluginsRes.channels || [];
    provider.setPlugins(state.plugins);
    state.history = historyRes.history || [];
    state.watchlist = watchlistRes.watchlist || [];
    state.favorites = favoritesRes.favorites || [];

    if (hasLanProxyBridge() && state.plugins.length > 0) {
      exportLocalBackup()
        .then((b) => api.lanProxySyncConfig(state.plugins, b.state))
        .catch(() => {});
    }
    if (isAuthenticated() && state.plugins.length > 0) {
      exportLocalBackup()
        .then((b) => pushEncryptedVaultNow(b.state))
        .catch(() => {});
    }

    renderPlugins();
    renderContinueWatching();

    if (state.plugins.length > 0) {
      await loadHomeCatalog();
    }
  } catch (err) {
    document.body.classList.remove('app-booting');
    showStatus(`Errore inizializzazione: ${err.message}`, true);
  }
}

init();

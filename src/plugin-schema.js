const PLUGIN_SCHEMA_VERSION = 'netflex-plugin/1';

/**
 * Normalize a remote plugin URL (auto-converting pastebin.com/<id> to /raw/<id>).
 * @param {string} rawUrl
 * @returns {string}
 */
function normalizePluginUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    throw new Error('URL plugin non valido.');
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error('Inserisci un URL plugin valido.');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_err) {
    throw new Error('URL plugin non valido.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Sono supportati solo URL http:// o https://.');
  }
  if (parsed.hostname.toLowerCase().endsWith('pastebin.com')) {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length === 1 && /^[a-z0-9]+$/i.test(parts[0])) {
      parsed.pathname = `/raw/${parts[0]}`;
    }
  }
  if (parsed.hostname.toLowerCase().endsWith('dpaste.com')) {
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length === 1 && /^[a-z0-9]+$/i.test(parts[0])) {
      parsed.pathname = `/${parts[0]}.txt`;
    }
  }
  return parsed.toString();
}

/**
 * Validate and normalize a `.netflex.json` declarative plugin bundle.
 * @param {unknown} raw
 * @returns {object}
 */
function validatePluginBundle(raw) {
  let obj = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw.replace(/^\uFEFF/, ''));
    } catch (_err) {
      throw new Error('Il file plugin non contiene JSON valido.');
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new Error('Il plugin deve essere un oggetto JSON.');
  }
  if (obj.schema !== PLUGIN_SCHEMA_VERSION) {
    throw new Error(`Schema plugin non supportato (atteso "${PLUGIN_SCHEMA_VERSION}").`);
  }

  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id || !/^[a-z0-9._-]+$/i.test(id)) {
    throw new Error('Il plugin deve avere un "id" valido (a-z, 0-9, ., _, -).');
  }

  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name) {
    throw new Error('Il plugin deve avere un "name" non vuoto.');
  }

  const hosts = Array.isArray(obj.hosts) ? obj.hosts : [];
  const scrapers = Array.isArray(obj.scrapers) ? obj.scrapers : [];
  if (hosts.length === 0 && scrapers.length === 0) {
    throw new Error('Il plugin deve definire almeno un host o uno scraper.');
  }

  for (const h of hosts) {
    if (!h || typeof h !== 'object' || typeof h.id !== 'string' || !h.id.trim()) {
      throw new Error('Ogni host nel plugin deve avere un "id" valido.');
    }
    if (typeof h.strategy !== 'string' || !h.strategy.trim()) {
      throw new Error(`Host "${h.id}" mancante di "strategy".`);
    }
  }

  for (const s of scrapers) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !s.id.trim()) {
      throw new Error('Ogni scraper nel plugin deve avere un "id" valido.');
    }
    if (!s.match || typeof s.match !== 'object') {
      throw new Error(`Scraper "${s.id}" mancante di "match".`);
    }
    if (!s.list || typeof s.list !== 'object' || !s.list.mode) {
      throw new Error(`Scraper "${s.id}" mancante di "list.mode".`);
    }
  }

  const channels = Array.isArray(obj.channels)
    ? obj.channels.filter((c) => typeof c === 'string' && c.trim()).map((c) => c.trim())
    : [];

  return {
    schema: PLUGIN_SCHEMA_VERSION,
    id,
    name,
    version: typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim() : '1.0.0',
    description: typeof obj.description === 'string' ? obj.description.trim() : '',
    channels,
    hosts: hosts.map((h) => ({ ...h })),
    scrapers: scrapers.map((s) => ({ ...s })),
  };
}

module.exports = {
  PLUGIN_SCHEMA_VERSION,
  normalizePluginUrl,
  validatePluginBundle,
};

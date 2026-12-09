import { extractAndUnpack, findMediaUrl } from './extractors/unpacker.js';

function randomToken(len = 10) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

export function getByDotPath(obj, dotPath) {
  if (!obj || !dotPath) return undefined;
  return String(dotPath)
    .split('.')
    .reduce((acc, part) => (acc && acc[part] !== undefined ? acc[part] : undefined), obj);
}

function applyTemplate(template, vars) {
  return String(template || '').replace(/\{\{([a-z0-9_$-]+)\}\}/gi, (_m, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ''
  );
}

function applyReplaces(str, replaces) {
  let out = String(str || '');
  if (!Array.isArray(replaces)) return out;
  for (const pair of replaces) {
    if (Array.isArray(pair) && pair.length >= 2) {
      out = out.replaceAll(String(pair[0]), String(pair[1]));
    }
  }
  return out;
}

/**
 * Rank host links by declarative host priority and resolution (HD > SD).
 * @param {Array} links
 * @param {Array} hostDefs
 * @returns {Array}
 */
export function rankHostLinks(links, hostDefs = []) {
  if (!Array.isArray(links)) return [];
  const priorityMap = new Map();
  for (const h of hostDefs) {
    if (h && h.id) {
      priorityMap.set(String(h.id).toLowerCase(), Number(h.priority) || 30);
    }
  }
  return [...links].sort((a, b) => {
    const ha = String(a?.host || '').split('|')[0].toLowerCase();
    const hb = String(b?.host || '').split('|')[0].toLowerCase();
    const pa = (priorityMap.get(ha) ?? 30) + (String(a?.res).toUpperCase() === 'HD' ? 15 : 0);
    const pb = (priorityMap.get(hb) ?? 30) + (String(b?.res).toUpperCase() === 'HD' ? 15 : 0);
    return pb - pa;
  });
}

/**
 * Extract host links from raw HTML using declarative host regex patterns.
 * @param {string} html
 * @param {Array} hostDefs
 * @returns {Array}
 */
export function extractLinksFromHtml(html, hostDefs = []) {
  if (typeof html !== 'string' || !html) return [];
  const results = [];
  const seen = new Set();

  for (const hostDef of hostDefs) {
    if (!hostDef || !Array.isArray(hostDef.patterns)) continue;
    for (const pattern of hostDef.patterns) {
      let re;
      try {
        re = new RegExp(pattern, 'gi');
      } catch (_e) {
        continue;
      }
      let m;
      while ((m = re.exec(html)) !== null) {
        let val = (m[1] || '').replaceAll('&amp;', '&').trim();
        if (!val || val === 'embed' || val === 'e' || val === 'video' || val.endsWith('embed')) {
          continue;
        }
        val = applyReplaces(val, hostDef.valueReplaces);
        const key = `${hostDef.id}:${val}`;
        if (seen.has(key)) continue;
        seen.add(key);
        results.push({
          host: hostDef.id,
          label: hostDef.label || hostDef.id,
          url: val,
          res: 'SD',
        });
      }
    }
  }
  return rankHostLinks(results, hostDefs);
}

/**
 * Generic declarative resolver for JS playlist-based embeds (iframe or JSON API -> masterPlaylist).
 */
export async function resolvePlaylistJs(targetUrl, rule, httpGet) {
  let embedUrl = targetUrl;
  let embedHtml = '';

  if (rule.apiJsonPath) {
    const apiRes = await httpGet(targetUrl, rule.apiHeaders || {});
    let json;
    try {
      json = typeof apiRes.data === 'string' ? JSON.parse(apiRes.data) : apiRes.data;
    } catch (_e) {
      return [];
    }
    const rawPath = getByDotPath(json, rule.apiJsonPath);
    if (!rawPath) return [];
    embedUrl = new URL(String(rawPath), rule.embedBaseUrl || targetUrl).toString();
    const embedOrigin = new URL(embedUrl).origin;
    const embedRes = await httpGet(embedUrl, { Referer: `${embedOrigin}/` });
    embedHtml = embedRes.data || '';
  } else if (rule.iframeRegex) {
    const urlObj = new URL(targetUrl);
    if (rule.cacheBust) {
      urlObj.searchParams.set('_', String(Date.now()));
    }
    const pageOrigin = urlObj.origin;
    const iframeRes = await httpGet(urlObj.toString(), { Referer: `${pageOrigin}/` });
    const iframeMatch = (iframeRes.data || '').match(new RegExp(rule.iframeRegex, 'i'));
    if (!iframeMatch || !iframeMatch[1]) return [];
    embedUrl = new URL(iframeMatch[1].replaceAll('&amp;', '&'), urlObj.toString()).toString();
    const embedRes = await httpGet(embedUrl, { Referer: `${pageOrigin}/` });
    embedHtml = embedRes.data || '';
  } else {
    const embedOrigin = new URL(embedUrl).origin;
    const embedRes = await httpGet(embedUrl, { Referer: `${embedOrigin}/` });
    embedHtml = embedRes.data || '';
  }

  const block = rule.playlistBlockRegex
    ? (embedHtml.match(new RegExp(rule.playlistBlockRegex)) || [])[1] || ''
    : embedHtml;
  if (!block) return [];

  const urlMatch = block.match(new RegExp(rule.urlRegex));
  const paramsMatch = block.match(new RegExp(rule.paramsRegex));
  if (!urlMatch || !urlMatch[1] || !paramsMatch || !paramsMatch[1]) return [];

  const masterUrl = new URL(urlMatch[1], embedUrl);
  const kvRegex = new RegExp(rule.kvRegex || '["\']([^"\']+)["\']\\s*:\\s*["\']([^"\']*)["\']', 'g');
  let m;
  while ((m = kvRegex.exec(paramsMatch[1])) !== null) {
    if (m[2]) masterUrl.searchParams.set(m[1], m[2]);
  }

  if (Array.isArray(rule.preserveParams)) {
    const embedSearch = new URL(embedUrl).searchParams;
    for (const p of rule.preserveParams) {
      const val = embedSearch.get(p);
      if (val !== null && val !== '') {
        masterUrl.searchParams.set(p, val);
      }
    }
  }

  if (rule.fhdRegex && new RegExp(rule.fhdRegex).test(embedHtml)) {
    masterUrl.searchParams.set('h', '1');
  }

  let isHd = true;
  if (rule.verifyM3u8 !== false) {
    const m3u8Res = await httpGet(masterUrl.toString(), { Referer: embedUrl });
    const m3u8Text = m3u8Res.data || '';
    if (!/^\s*#EXTM3U\b/.test(m3u8Text)) return [];
    isHd = rule.hdRegex ? new RegExp(rule.hdRegex).test(m3u8Text) : false;
  }

  return [
    {
      host: rule.resultHost || 'direct',
      label: rule.label || 'Stream',
      res: isHd ? 'HD' : 'SD',
      url: masterUrl.toString(),
    },
  ];
}

function resolveEmbedUrl(cleanLink, hostDef) {
  let target = cleanLink;
  if (!target.startsWith('http')) {
    if (hostDef.embedUrlTemplate) {
      target = applyTemplate(hostDef.embedUrlTemplate, { id: cleanLink });
    } else {
      target = `https://${cleanLink}`;
    }
  }
  return applyReplaces(target, hostDef.urlReplaces);
}

async function runRecursiveEmbed(url, hostDef, channelUrl, httpGet, depth = 0) {
  if (depth > 2) throw new Error(`${hostDef.id} embed recursion limit`);
  const referer = hostDef.refererFromChannel && channelUrl ? `${new URL(channelUrl).origin}/` : undefined;
  const res = await httpGet(url, referer ? { Referer: referer } : {});
  const html = res.data || '';

  if (hostDef.directRegex) {
    const m = html.match(new RegExp(hostDef.directRegex));
    if (m && m[1]) {
      return { url: m[1], host: hostDef.id, headers: { Referer: url } };
    }
  }
  if (hostDef.nestedEmbedRegex) {
    const nm = html.match(new RegExp(hostDef.nestedEmbedRegex));
    if (nm && nm[1]) {
      return runRecursiveEmbed(nm[1].replaceAll('&amp;', '&'), hostDef, url, httpGet, depth + 1);
    }
  }
  const media = findMediaUrl(html);
  if (!media) throw new Error(`${hostDef.id} stream not found`);
  return { url: media, host: hostDef.id, headers: { Referer: url } };
}

/**
 * Resolve a host link into a playable media stream using declarative host strategies.
 */
export async function extractHostStream({ link, host = 'direct', channelUrl = '', hostDefs = [], httpGet, httpPost }) {
  const hostType = String(host || 'direct').split('|')[0].toLowerCase();
  const cleanLink = String(link || '').replaceAll('&amp;', '&').trim();
  const hostDef = hostDefs.find((h) => h && String(h.id).toLowerCase() === hostType);

  if (hostDef) {
    const strategy = hostDef.strategy;

    if (strategy === 'direct') {
      if (hostDef.delegateIf) {
        const { includesAny = [], excludesAll = [], delegateHost } = hostDef.delegateIf;
        const incOk = includesAny.length === 0 || includesAny.some((s) => cleanLink.includes(s));
        const excOk = excludesAll.every((s) => !cleanLink.includes(s));
        if (incOk && excOk && delegateHost) {
          return extractHostStream({ link: cleanLink, host: delegateHost, channelUrl, hostDefs, httpGet, httpPost });
        }
      }
      const stripped = hostDef.stripRegex ? cleanLink.replace(new RegExp(hostDef.stripRegex, 'i'), '') : cleanLink;
      const headers = {};
      if (Array.isArray(hostDef.conditionalHeaders)) {
        for (const rule of hostDef.conditionalHeaders) {
          if (rule && rule.ifIncludes && stripped.includes(rule.ifIncludes) && rule.headers) {
            Object.assign(headers, rule.headers);
          }
        }
      }
      return { url: stripped, host: hostType, headers };
    }

    if (strategy === 'embed-recursive') {
      return runRecursiveEmbed(resolveEmbedUrl(cleanLink, hostDef), hostDef, channelUrl, httpGet);
    }

    if (strategy === 'unpack-media') {
      const embedUrl = resolveEmbedUrl(cleanLink, hostDef);
      const reqHeaders = hostDef.requestHeaders || { Referer: embedUrl };
      const res = await httpGet(embedUrl, reqHeaders);
      const unpacked = extractAndUnpack(res.data || '');
      const media = findMediaUrl(unpacked) || findMediaUrl(res.data || '');
      if (!media) throw new Error(`${hostDef.id} stream not found`);
      return { url: media, host: hostDef.id, headers: { Referer: embedUrl } };
    }

    if (strategy === 'form-post') {
      const embedUrl = resolveEmbedUrl(cleanLink, hostDef);
      const page = await httpGet(embedUrl, hostDef.requestHeaders || {});
      const html = page.data || '';
      const vars = { id: cleanLink };
      if (hostDef.extractFields && typeof hostDef.extractFields === 'object') {
        for (const [field, regex] of Object.entries(hostDef.extractFields)) {
          const m = html.match(new RegExp(regex, 'i'));
          if (!m || !m[1]) throw new Error(`${hostDef.id} field "${field}" not found`);
          vars[field] = m[1];
        }
      }
      const postBody = {};
      for (const [k, tmpl] of Object.entries(hostDef.postBody || {})) {
        postBody[k] = applyTemplate(tmpl, vars);
      }
      const postRes = await httpPost(embedUrl, postBody, { Referer: embedUrl });
      const media = findMediaUrl(postRes.data || '');
      if (!media) throw new Error(`${hostDef.id} stream not found`);
      return { url: media, host: hostDef.id, headers: { Referer: embedUrl } };
    }

    if (strategy === 'regex-chain') {
      const embedUrl = resolveEmbedUrl(cleanLink, hostDef);
      const page = await httpGet(embedUrl, hostDef.requestHeaders || {});
      const html = page.data || '';
      const vars = { id: cleanLink, random10: randomToken(10), now: String(Date.now()) };
      for (const [k, regex] of Object.entries(hostDef.vars || {})) {
        const m = html.match(new RegExp(regex));
        if (!m || !m[1]) throw new Error(`${hostDef.id} var "${k}" not found`);
        vars[k] = m[1];
      }
      const step2Url = applyTemplate(hostDef.step2UrlTemplate, vars);
      const step2Res = await httpGet(step2Url, { Referer: embedUrl });
      const step2Val = (step2Res.data || '').trim();
      if (!step2Val.startsWith('http')) throw new Error(`${hostDef.id} step2 URL invalid`);
      vars.step2 = step2Val;
      return {
        url: applyTemplate(hostDef.resultUrlTemplate, vars),
        host: hostDef.id,
        headers: hostDef.resultHeaders || { Referer: embedUrl },
      };
    }

    if (strategy === 'regex-template') {
      const embedUrl = resolveEmbedUrl(cleanLink, hostDef);
      const page = await httpGet(embedUrl, { Referer: embedUrl });
      const m = (page.data || '').match(new RegExp(hostDef.regex));
      if (!m) throw new Error(`${hostDef.id} pattern not found`);
      const vars = { id: cleanLink };
      for (let i = 1; i < m.length; i += 1) {
        vars[`$${i}`] = m[i];
      }
      return {
        url: applyTemplate(hostDef.resultUrlTemplate, vars),
        host: hostDef.id,
        headers: { Referer: embedUrl },
      };
    }
  }

  if (cleanLink.startsWith('http')) {
    const page = await httpGet(cleanLink, { Referer: channelUrl || cleanLink });
    const unpacked = extractAndUnpack(page.data || '');
    const media = findMediaUrl(unpacked) || findMediaUrl(page.data || '');
    if (media) return { url: media, host: hostType, headers: { Referer: cleanLink } };
  }

  return { url: cleanLink, host: hostType, headers: {} };
}

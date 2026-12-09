/**
 * Zero-eval unpacker for Dean Edwards `p,a,c,k,e,d` obfuscated scripts.
 * @param {string} source
 * @returns {string}
 */
export function safeUnpack(source) {
  if (typeof source !== 'string') return '';
  const match = source.match(
    /\}\s*\(\s*(['"])([\s\S]*?)\1\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(['"])([\s\S]*?)\5\.split\(\s*['"]\|['"]\s*\)/
  );
  if (!match) return source;

  const payload = match[2]
    .replace(/\\'/g, "'")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, '\\');
  const radix = parseInt(match[3], 10);
  let count = parseInt(match[4], 10);
  const symtab = match[6].split('|');

  const encode = (c) => {
    const first = c < radix ? '' : encode(Math.floor(c / radix));
    const rem = c % radix;
    const ch = rem > 35 ? String.fromCharCode(rem + 29) : rem.toString(36);
    return first + ch;
  };

  const dict = new Map();
  while (count--) {
    const key = encode(count);
    dict.set(key, symtab[count] || key);
  }

  return payload.replace(/\b\w+\b/g, (word) => (dict.has(word) ? dict.get(word) : word));
}

/**
 * Extract the first `eval(function(p,a,c,k,e,d)...)` block from HTML and unpack it.
 * @param {string} html
 * @returns {string}
 */
export function extractAndUnpack(html) {
  if (typeof html !== 'string') return '';
  const idx = html.indexOf('eval(function(p,a,c,k,e,d)');
  if (idx === -1) return html;
  const end = html.indexOf('</script>', idx);
  const block = end !== -1 ? html.slice(idx, end) : html.slice(idx);
  return safeUnpack(block);
}

/**
 * Inspect unpacked or raw JS/HTML for common video stream URLs.
 * @param {string} text
 * @returns {string|null}
 */
export function findMediaUrl(text) {
  if (typeof text !== 'string' || !text) return null;

  const patterns = [
    /hls2"\s*:\s*"(https?:[^"]+)"/i,
    /MDCore\.wurl\s*=\s*"((?:https?:)?\/\/[^"]+)"/i,
    /sources\s*:\s*\[\s*\{\s*(?:file|src)\s*:\s*["'](https?:[^"']+)["']/i,
    /sources\s*:\s*\[\s*["'](https?:[^"']+)["']/i,
    /\bfile\s*:\s*["'](https?:[^"']+\.(?:m3u8|mp4)[^"']*)["']/i,
    /\bsrc\s*:\s*["'](https?:[^"']+\.(?:m3u8|mp4)[^"']*)["']/i,
    /(https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?)/i,
    /(https?:\/\/[^\s"'<>]+\.mp4(?:\?[^\s"'<>]*)?)/i,
  ];

  for (const re of patterns) {
    const m = text.match(re);
    if (m && m[1]) {
      const url = m[1].startsWith('//') ? `https:${m[1]}` : m[1];
      if (!url.includes('videojs7/small3.mp4')) return url;
    }
  }
  return null;
}

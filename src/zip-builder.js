const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimeDate(date = new Date()) {
  const yr = Math.max(1980, date.getFullYear()) - 1980;
  const mon = date.getMonth() + 1;
  const day = date.getDate();
  const hr = date.getHours();
  const min = date.getMinutes();
  const sec = Math.floor(date.getSeconds() / 2);
  const dosTime = (hr << 11) | (min << 5) | sec;
  const dosDate = (yr << 9) | (mon << 5) | day;
  return { dosTime, dosDate };
}

function collectFiles(rootDir, currentDir = rootDir) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(rootDir, fullPath));
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.user.js')) continue;
      const relPath = path.relative(rootDir, fullPath).split(path.sep).join('/');
      files.push({ relPath, fullPath, mtime: fs.statSync(fullPath).mtime });
    }
  }
  return files;
}

/**
 * Build a standard ZIP archive Buffer from a directory without external dependencies.
 * @param {string} dirPath
 * @returns {Buffer}
 */
function buildZipFromDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    throw new Error(`Directory not found for ZIP build: ${dirPath}`);
  }
  const files = collectFiles(dirPath);
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const raw = fs.readFileSync(file.fullPath);
    const deflated = zlib.deflateRawSync(raw);
    const useDeflate = deflated.length < raw.length;
    const compressed = useDeflate ? deflated : raw;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(raw);
    const nameBuf = Buffer.from(file.relPath, 'utf8');
    const { dosTime, dosDate } = dosTimeDate(file.mtime);

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length
    nameBuf.copy(localHeader, 30);

    localParts.push(localHeader, compressed);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory file header
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal attributes
    centralHeader.writeUInt32LE(0, 38); // External attributes
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header
    nameBuf.copy(centralHeader, 46);

    centralParts.push(centralHeader);
    offset += localHeader.length + compressed.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central directory signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

function buildExtensionZipBuffer(extDir = path.join(__dirname, '..', 'extension')) {
  return buildZipFromDir(extDir);
}

if (require.main === module) {
  const outDir = path.join(__dirname, '..', 'public', 'extension');
  const outPath = path.join(outDir, 'net-flex-extension.zip');
  fs.mkdirSync(outDir, { recursive: true });
  const zipBuf = buildExtensionZipBuffer();
  fs.writeFileSync(outPath, zipBuf);
  console.log(`[NET-Flex] Built extension ZIP: ${outPath} (${zipBuf.length} bytes)`);

  const userScriptSrc = path.join(__dirname, '..', 'extension', 'net-flex-companion.user.js');
  const userScriptDst = path.join(outDir, 'net-flex-companion.user.js');
  if (fs.existsSync(userScriptSrc)) {
    fs.copyFileSync(userScriptSrc, userScriptDst);
    console.log(`[NET-Flex] Copied userscript: ${userScriptDst}`);
  }
}

module.exports = {
  buildZipFromDir,
  buildExtensionZipBuffer,
  crc32,
};

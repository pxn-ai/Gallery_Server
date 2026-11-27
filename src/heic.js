/**
 * Native HEIC / HEIF decoding via libheif CLI tools (heif-thumbnailer & heif-dec).
 * Prebuilt Sharp on Linux lacks the libde265 HEVC decoder plugin, whereas
 * system libheif1 + libheif-plugin-libde265 decodes Apple multi-tile HEICs fast
 * and applies irot/imir orientation natively.
 */
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const HEIC_EXTS = new Set(['.heic', '.heif']);

function isHeic(filePath) {
  if (!filePath || typeof filePath !== 'string') return false;
  return HEIC_EXTS.has(path.extname(filePath).toLowerCase());
}

function execFilePromise(cmd, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || '').trim();
        reject(new Error(`${cmd} failed: ${msg}`));
        return;
      }
      resolve();
    });
  });
}

/**
 * Decode a HEIC/HEIF file to an upright JPEG via libheif-examples `heif-dec`.
 */
async function decodeHeicToJpeg(filePath, outJpgPath, quality = 88) {
  try {
    await execFilePromise(
      'heif-dec',
      ['-q', String(quality), '--quiet', '--tile-threads', '2', filePath, outJpgPath],
      35000
    );
    if (!fs.existsSync(outJpgPath) || fs.statSync(outJpgPath).size < 100) {
      throw new Error('heif-dec produced empty output');
    }
    return outJpgPath;
  } catch (err) {
    try { fs.unlinkSync(outJpgPath); } catch (_) {}
    throw err;
  }
}

/**
 * Decode a HEIC/HEIF thumbnail fast via `heif-thumbnailer` (uses embedded thumbnail track
 * when present, falling back to full primary image decode if needed).
 */
async function decodeHeicThumbnailToFile(filePath, outBasePath, size = 512) {
  const pngPath = `${outBasePath}.png`;
  try {
    await execFilePromise('heif-thumbnailer', ['-s', String(size), filePath, pngPath], 25000);
    if (fs.existsSync(pngPath) && fs.statSync(pngPath).size >= 100) {
      return pngPath;
    }
    try { fs.unlinkSync(pngPath); } catch (_) {}
  } catch (_) {
    try { fs.unlinkSync(pngPath); } catch (_) {}
  }

  // Fallback to full heif-dec if thumbnailer failed on an unusual HEIC
  const jpgPath = `${outBasePath}.jpg`;
  return decodeHeicToJpeg(filePath, jpgPath, 85);
}

module.exports = {
  isHeic,
  decodeHeicToJpeg,
  decodeHeicThumbnailToFile,
};

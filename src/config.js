const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_PATH = path.join(ROOT_DIR, '.env');

/**
 * Load key=value pairs from .env into process.env without overriding
 * variables already set in the environment.
 */
function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;

  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

loadEnvFile(ENV_PATH);

const RAW_CAPTION_MODEL = (process.env.CAPTION_MODEL || 'fastvlm').trim().toLowerCase();
const VALID_CAPTION_MODELS = new Set(['fastvlm', 'florence2-base', 'florence2-large']);
const MEDIA_PATH = process.env.MEDIA_PATH || '/media/pasan/PHOTOS/';
const RAW_RETENTION = parseInt(process.env.TRASH_RETENTION_DAYS, 10);
const TRASH_RETENTION_DAYS = Number.isFinite(RAW_RETENTION) ? Math.max(1, Math.min(365, RAW_RETENTION)) : 30;
const RAW_UPLOAD_DIR = (process.env.UPLOAD_DIR_NAME || 'Uploads').trim().replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '');
const UPLOAD_DIR_NAME = RAW_UPLOAD_DIR && !RAW_UPLOAD_DIR.includes('..') ? RAW_UPLOAD_DIR : 'Uploads';

module.exports = {
  ROOT_DIR,
  PORT: parseInt(process.env.PORT, 10) || 3001,
  MEDIA_PATH,
  TRASH_DIR: path.join(MEDIA_PATH, '.gallery_trash'),
  TRASH_RETENTION_DAYS,
  UPLOAD_DIR_NAME,
  GOOGLE_MAPS_API_KEY: (process.env.GOOGLE_MAPS_API_KEY || '').trim() || null,
  CAPTION_MODEL: VALID_CAPTION_MODELS.has(RAW_CAPTION_MODEL) ? RAW_CAPTION_MODEL : 'fastvlm',
};

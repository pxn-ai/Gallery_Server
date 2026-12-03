/**
 * PIN Vault & Share Passcode Session Service
 *
 * Zero extra dependencies — uses Node's built-in crypto (scryptSync, timingSafeEqual, randomBytes)
 * and HttpOnly SameSite cookies stored purely server-side in memory.
 */
const crypto = require('crypto');
const db = require('../db');

const VAULT_COOKIE = 'gallery_vault_session';
const SHARE_COOKIE = 'gallery_share_session';

const vaultSessions = new Map(); // sid -> { createdAt, expiresAt }
const shareSessions = new Map(); // sid -> Set<shareToken>

function parseCookies(req) {
  const raw = req?.headers?.cookie;
  const out = {};
  if (!raw || typeof raw !== 'string') return out;
  for (const pair of raw.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const k = pair.slice(0, idx).trim();
    const v = pair.slice(idx + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch (_) {
      out[k] = v;
    }
  }
  return out;
}

function appendSetCookie(res, cookieStr) {
  const prev = res.getHeader('Set-Cookie');
  if (!prev) {
    res.setHeader('Set-Cookie', [cookieStr]);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [prev, cookieStr]);
  }
}

function hashSecret(secret, saltHex = null) {
  const salt = saltHex || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(secret), salt, 64).toString('hex');
  return { salt, hash: derived };
}

function verifySecret(secret, salt, expectedHex) {
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(secret), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function getAutoLockMinutes() {
  const raw = db.getAppSetting('hidden_auto_lock_minutes', '5');
  if (raw === '0' || raw === 'tab') return 15; // tab switch locks via visibilitychange, fallback 15m TTL
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(240, n) : 5;
}

function hasPin() {
  const hash = db.getAppSetting('hidden_pin_hash', null);
  const salt = db.getAppSetting('hidden_pin_salt', null);
  return Boolean(hash && salt);
}

function setPin(newPin, currentPin = null) {
  const clean = String(newPin || '').trim();
  if (clean.length < 4 || clean.length > 32) {
    throw new Error('PIN/passcode must be 4 to 32 characters');
  }
  if (hasPin()) {
    const salt = db.getAppSetting('hidden_pin_salt');
    const hash = db.getAppSetting('hidden_pin_hash');
    if (!verifySecret(String(currentPin || '').trim(), salt, hash)) {
      throw new Error('Current PIN is incorrect');
    }
  }
  const next = hashSecret(clean);
  db.setAppSetting('hidden_pin_salt', next.salt);
  db.setAppSetting('hidden_pin_hash', next.hash);
  return true;
}

function issueVaultCookie(res) {
  const sid = crypto.randomBytes(32).toString('hex');
  const ttlMs = getAutoLockMinutes() * 60 * 1000;
  vaultSessions.set(sid, {
    createdAt: Date.now(),
    expiresAt: Date.now() + ttlMs,
  });
  appendSetCookie(
    res,
    `${VAULT_COOKIE}=${encodeURIComponent(sid)}; HttpOnly; SameSite=Strict; Path=/`
  );
  return sid;
}

function verifyPinAndUnlock(pin, res) {
  if (!hasPin()) {
    throw new Error('No PIN has been configured yet');
  }
  const salt = db.getAppSetting('hidden_pin_salt');
  const hash = db.getAppSetting('hidden_pin_hash');
  if (!verifySecret(String(pin || '').trim(), salt, hash)) {
    return false;
  }
  issueVaultCookie(res);
  return true;
}

function lockVaultSession(req, res) {
  const cookies = parseCookies(req);
  const sid = cookies[VAULT_COOKIE];
  if (sid) vaultSessions.delete(sid);
  appendSetCookie(
    res,
    `${VAULT_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
  );
}

function isVaultUnlocked(req) {
  if (!hasPin()) return false;
  const cookies = parseCookies(req);
  const sid = cookies[VAULT_COOKIE];
  if (!sid) return false;
  const sess = vaultSessions.get(sid);
  if (!sess) return false;
  if (Date.now() > sess.expiresAt) {
    vaultSessions.delete(sid);
    return false;
  }
  // Slide expiration on active authenticated use
  sess.expiresAt = Date.now() + getAutoLockMinutes() * 60 * 1000;
  return true;
}

function hashSharePasscode(passcode) {
  const clean = typeof passcode === 'string' ? passcode.trim() : '';
  if (!clean) return { salt: null, hash: null };
  return hashSecret(clean);
}

function verifySharePasscode(passcode, salt, hash) {
  return verifySecret(String(passcode || '').trim(), salt, hash);
}

function grantShareAccess(req, res, shareToken) {
  const cookies = parseCookies(req);
  let sid = cookies[SHARE_COOKIE];
  if (!sid || !shareSessions.has(sid)) {
    sid = crypto.randomBytes(24).toString('hex');
    shareSessions.set(sid, new Set());
    appendSetCookie(
      res,
      `${SHARE_COOKIE}=${encodeURIComponent(sid)}; HttpOnly; SameSite=Lax; Path=/`
    );
  }
  shareSessions.get(sid).add(shareToken);
}

function hasShareAccess(req, shareRow) {
  if (!shareRow) return false;
  if (!shareRow.passcode_hash) return true;
  const cookies = parseCookies(req);
  const sid = cookies[SHARE_COOKIE];
  if (!sid) return false;
  const set = shareSessions.get(sid);
  return Boolean(set && set.has(shareRow.token));
}

module.exports = {
  hashSecret,
  verifySecret,
  hasPin,
  setPin,
  issueVaultCookie,
  verifyPinAndUnlock,
  lockVaultSession,
  isVaultUnlocked,
  getAutoLockMinutes,
  hashSharePasscode,
  verifySharePasscode,
  grantShareAccess,
  hasShareAccess,
};

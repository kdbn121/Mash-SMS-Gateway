'use strict';
// Sessions (dashboard), API keys (server-to-server), device tokens (SIM gateways),
// rate limiting and audit logging. Credit: MASHWOOD CREATIONS
const db = require('./db');
const c = require('./crypto');
const config = require('./config');

const COOKIE = 'mash_sid';
const SCOPES = ['messages:send', 'messages:read', 'verify', 'numbers:read', 'numbers:write'];

function audit(userId, action, detail, ip) {
  db.get().prepare('INSERT INTO audit_log (user_id, action, detail, ip, at) VALUES (?,?,?,?,?)')
    .run(userId || null, action, detail ? JSON.stringify(detail) : null, ip || null, db.now());
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function createSession(res, userId) {
  const sid = c.token(32);
  const csrf = c.token(24);
  const exp = db.now() + config.sessionTtlHours * 3600000;
  db.get().prepare('INSERT INTO sessions (id, user_id, csrf, expires_at, created_at) VALUES (?,?,?,?,?)')
    .run(c.sha256(sid), userId, csrf, exp, db.now());
  const secure = config.publicUrl.startsWith('https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${COOKIE}=${encodeURIComponent(c.sign(sid))}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${config.sessionTtlHours * 3600}${secure}`);
  return csrf;
}

function destroySession(req, res) {
  const raw = c.unsign(parseCookies(req.headers.cookie)[COOKIE]);
  if (raw) db.get().prepare('DELETE FROM sessions WHERE id = ?').run(c.sha256(raw));
  res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
}

function sessionUser(req) {
  const raw = c.unsign(parseCookies(req.headers.cookie)[COOKIE]);
  if (!raw) return null;
  const s = db.get().prepare('SELECT * FROM sessions WHERE id = ? AND expires_at > ?').get(c.sha256(raw), db.now());
  if (!s) return null;
  const u = db.get().prepare('SELECT id, email, name, role, webhook_url FROM users WHERE id = ?').get(s.user_id);
  return u ? { user: u, csrf: s.csrf } : null;
}

// Dashboard auth. Mutating requests require the CSRF token header.
function requireSession(req, res, next) {
  const s = sessionUser(req);
  if (!s) return res.status(401).json({ error: 'not_authenticated' });
  if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    const h = req.get('x-csrf-token');
    if (!h || h !== s.csrf) return res.status(403).json({ error: 'csrf_failed' });
  }
  req.user = s.user;
  req.csrf = s.csrf;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'forbidden' });
  next();
}

function createApiKey(userId, name, scopes, ipAllowlist) {
  const keyId = 'AC' + c.token(12).replace(/[-_]/g, 'x').slice(0, 16);
  const secret = 'mash_sk_' + c.token(32);
  const bad = scopes.filter((s) => !SCOPES.includes(s));
  if (bad.length) throw Object.assign(new Error(`unknown scopes: ${bad.join(',')}`), { status: 400 });
  db.get().prepare(`INSERT INTO api_keys (id, user_id, name, secret_hash, prefix, scopes, ip_allowlist, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(keyId, userId, name, c.sha256(secret), secret.slice(0, 12),
    scopes.join(' '), ipAllowlist?.length ? ipAllowlist.join(',') : null, db.now());
  return { id: keyId, secret };
}

function lookupKey(keyId, secret) {
  if (!keyId || !secret) return null;
  const k = db.get().prepare('SELECT * FROM api_keys WHERE id = ? AND revoked = 0').get(keyId);
  if (!k || !c.safeEqualHex(k.secret_hash, c.sha256(secret))) return null;
  return k;
}

// API key auth. Accepts "Authorization: Bearer <keyId>:<secret>" or HTTP Basic (Twilio style).
function requireApiKey(scope) {
  return (req, res, next) => {
    const h = req.get('authorization') || '';
    let keyId; let secret;
    if (h.startsWith('Bearer ')) [keyId, secret] = h.slice(7).split(':');
    else if (h.startsWith('Basic ')) [keyId, secret] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    const k = lookupKey(keyId, secret);
    if (!k) return res.status(401).json({ error: 'invalid_api_key', code: 20003 });
    if (scope && !k.scopes.split(' ').includes(scope)) return res.status(403).json({ error: 'insufficient_scope', required: scope });
    if (k.ip_allowlist) {
      const ip = (req.ip || '').replace('::ffff:', '');
      if (!k.ip_allowlist.split(',').includes(ip)) return res.status(403).json({ error: 'ip_not_allowed' });
    }
    db.get().prepare('UPDATE api_keys SET last_used_at = ? WHERE id = ?').run(db.now(), k.id);
    req.user = db.get().prepare('SELECT id, email, role, webhook_url FROM users WHERE id = ?').get(k.user_id);
    req.apiKey = k;
    next();
  };
}

// SIM gateway device auth: "Authorization: Device <token>"
function requireDevice(req, res, next) {
  const h = req.get('authorization') || '';
  if (!h.startsWith('Device ')) return res.status(401).json({ error: 'device_token_required' });
  const n = db.get().prepare("SELECT * FROM numbers WHERE device_token_hash = ? AND status IN ('paired','active')").get(c.sha256(h.slice(7)));
  if (!n) return res.status(401).json({ error: 'invalid_device_token' });
  req.number = n;
  next();
}

// Fixed-window in-memory rate limiter (swap for Redis when running multiple instances)
const buckets = new Map();
function rateLimit(keyFn, limit, windowMs = 60000) {
  return (req, res, next) => {
    const key = keyFn(req);
    const t = Date.now();
    let b = buckets.get(key);
    if (!b || b.reset < t) { b = { n: 0, reset: t + windowMs }; buckets.set(key, b); }
    b.n++;
    res.setHeader('X-RateLimit-Limit', limit);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, limit - b.n));
    if (b.n > limit) {
      res.setHeader('Retry-After', Math.ceil((b.reset - t) / 1000));
      return res.status(429).json({ error: 'rate_limited', code: 20429 });
    }
    next();
  };
}
setInterval(() => { const t = Date.now(); for (const [k, b] of buckets) if (b.reset < t) buckets.delete(k); }, 60000).unref();

module.exports = {
  audit, createSession, destroySession, sessionUser, requireSession, requireAdmin,
  createApiKey, requireApiKey, requireDevice, rateLimit, SCOPES, buckets,
};

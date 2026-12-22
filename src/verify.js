'use strict';
// 2-factor verification service (Twilio Verify style): send code, check code. Credit: MASHWOOD CREATIONS
const db = require('./db');
const c = require('./crypto');
const config = require('./config');
const router = require('./router');
const events = require('./events');

function pub(v) {
  return {
    id: v.id, to: v.to_masked, channel: v.channel, status: v.status,
    attempts: v.attempts, message_id: v.message_id,
    expires_at: new Date(v.expires_at).toISOString(),
    created_at: new Date(v.created_at).toISOString(),
  };
}

function start(userId, { to, channel = 'auto', brand = 'MASH', locale, callbackUrl }) {
  const d = db.get();
  const idx = c.blindIndex(to);
  const hourAgo = db.now() - 3600000;
  const recent = d.prepare('SELECT COUNT(*) n FROM verifications WHERE user_id = ? AND to_index = ? AND created_at > ?')
    .get(userId, idx, hourAgo).n;
  if (recent >= config.rateLimit.verifyPerNumberPerHour) {
    throw Object.assign(new Error('too many verification requests for this number'), { status: 429, code: 60203 });
  }
  // Cancel previous pending codes for this destination
  d.prepare("UPDATE verifications SET status='canceled', updated_at=? WHERE user_id=? AND to_index=? AND status='pending'")
    .run(db.now(), userId, idx);

  const code = c.otp(config.otpLength);
  const id = c.id('ver');
  const t = db.now();
  const ttlMin = Math.round(config.otpTtlSeconds / 60);
  const body = `${brand}: your verification code is ${code}. It expires in ${ttlMin} minutes. Do not share it with anyone.`;
  d.prepare(`INSERT INTO verifications (id, user_id, to_enc, to_index, to_masked, channel, code_hash, status, expires_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(id, userId, c.encrypt(to), idx, c.maskPhone(to), channel,
    c.blindIndex(`${id}:${code}`), 'pending', t + config.otpTtlSeconds * 1000, t, t);
  const msg = router.createOutbound(userId, { to, body, channel, verificationId: id, callbackUrl, ttl: config.otpTtlSeconds });
  d.prepare('UPDATE verifications SET message_id = ? WHERE id = ?').run(msg.id, id);
  const v = d.prepare('SELECT * FROM verifications WHERE id = ?').get(id);
  events.publish(userId, 'verification.created', pub(v));
  const out = pub(v);
  if (config.env === 'test') out._test_code = code; // only exposed under NODE_ENV=test
  return out;
}

function check(userId, { id, to, code }) {
  const d = db.get();
  let v;
  if (id) v = d.prepare('SELECT * FROM verifications WHERE id = ? AND user_id = ?').get(id, userId);
  else if (to) v = d.prepare("SELECT * FROM verifications WHERE user_id = ? AND to_index = ? ORDER BY created_at DESC LIMIT 1")
    .get(userId, c.blindIndex(to));
  if (!v) throw Object.assign(new Error('verification not found'), { status: 404, code: 20404 });
  if (v.status === 'pending' && v.expires_at < db.now()) {
    d.prepare("UPDATE verifications SET status='expired', updated_at=? WHERE id=?").run(db.now(), v.id);
    v.status = 'expired';
  }
  if (v.status !== 'pending') return { ...pub(v), valid: false };
  const attempts = v.attempts + 1;
  const ok = c.safeEqualHex(v.code_hash, c.blindIndex(`${v.id}:${String(code || '').trim()}`));
  const status = ok ? 'approved' : attempts >= config.otpMaxAttempts ? 'max_attempts_reached' : 'pending';
  d.prepare('UPDATE verifications SET attempts=?, status=?, updated_at=? WHERE id=?').run(attempts, status, db.now(), v.id);
  const nv = d.prepare('SELECT * FROM verifications WHERE id = ?').get(v.id);
  events.publish(userId, 'verification.updated', pub(nv));
  return { ...pub(nv), valid: ok };
}

function get(userId, id) {
  const v = db.get().prepare('SELECT * FROM verifications WHERE id = ? AND user_id = ?').get(id, userId);
  return v ? pub(v) : null;
}

module.exports = { start, check, get };

'use strict';
// Dashboard API (session cookie + CSRF): accounts, numbers, keys, messages, analytics,
// settings, GDPR export/erase, admin, live events. Credit: MASHWOOD CREATIONS
const express = require('express');
const db = require('../db');
const c = require('../crypto');
const config = require('../config');
const auth = require('../auth');
const router = require('../router');
const verify = require('../verify');
const numbers = require('../numbers');
const events = require('../events');
const webhooks = require('../webhooks');
const whatsapp = require('../whatsapp');
const { normalise, ukMobileWarning } = require('../phone');

const r = express.Router();
const authLimiter = auth.rateLimit((req) => `a:${req.ip}`, config.rateLimit.authPerMinute);
const wrap = (fn) => (req, res) => { try { fn(req, res); } catch (e) { res.status(e.status || 500).json({ error: e.message }); } };
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

// ---------- Auth ----------
r.post('/api/auth/register', authLimiter, wrap((req, res) => {
  const { email, password, name, consent } = req.body || {};
  if (!EMAIL.test(String(email || ''))) return res.status(400).json({ error: 'valid email required' });
  if (typeof password !== 'string' || password.length < 10 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return res.status(400).json({ error: 'password must be 10+ chars with letters and numbers' });
  }
  if (consent !== true) return res.status(400).json({ error: 'you must accept the privacy notice' });
  const e = email.toLowerCase().trim();
  if (db.get().prepare('SELECT 1 FROM users WHERE email = ?').get(e)) return res.status(409).json({ error: 'email already registered' });
  const id = c.id('usr');
  const first = db.get().prepare('SELECT COUNT(*) n FROM users').get().n === 0;
  db.get().prepare(`INSERT INTO users (id, email, name, password_hash, role, webhook_secret, consent_at, created_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(id, e, String(name || '').slice(0, 80), c.hashPassword(password), first ? 'admin' : 'user',
    'whsec_' + c.token(24), db.now(), db.now());
  numbers.ensureWhatsAppEndpoint(id);
  auth.audit(id, 'user.register', null, req.ip);
  const csrf = auth.createSession(res, id);
  res.status(201).json({ user: { id, email: e, role: first ? 'admin' : 'user' }, csrf });
}));

r.post('/api/auth/login', authLimiter, wrap((req, res) => {
  const e = String(req.body?.email || '').toLowerCase().trim();
  const u = db.get().prepare('SELECT * FROM users WHERE email = ?').get(e);
  if (u?.locked_until && u.locked_until > db.now()) return res.status(423).json({ error: 'account temporarily locked, try later' });
  if (!u || !c.verifyPassword(String(req.body?.password || ''), u.password_hash)) {
    if (u) {
      const f = u.failed_logins + 1;
      db.get().prepare('UPDATE users SET failed_logins=?, locked_until=? WHERE id=?').run(f, f >= 5 ? db.now() + 15 * 60000 : null, u.id);
      auth.audit(u.id, 'user.login_failed', null, req.ip);
    }
    return res.status(401).json({ error: 'invalid email or password' });
  }
  db.get().prepare('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=?').run(u.id);
  auth.audit(u.id, 'user.login', null, req.ip);
  const csrf = auth.createSession(res, u.id);
  res.json({ user: { id: u.id, email: u.email, role: u.role }, csrf });
}));

r.post('/api/auth/logout', (req, res) => { auth.destroySession(req, res); res.json({ ok: true }); });

r.get('/api/me', auth.requireSession, (req, res) => {
  const u = db.get().prepare('SELECT id, email, name, role, webhook_url, webhook_secret, created_at FROM users WHERE id = ?').get(req.user.id);
  res.json({ user: u, csrf: req.csrf, whatsapp: whatsapp.status(), scopes: auth.SCOPES });
});

// ---------- Numbers ----------
r.get('/api/numbers', auth.requireSession, (req, res) => res.json({ data: numbers.list(req.user.id) }));
r.post('/api/numbers', auth.requireSession, wrap((req, res) => {
  const phone = normalise(req.body.phone);
  if (!phone) return res.status(400).json({ error: 'enter a valid number in international format, e.g. +447xxxxxxxxx' });
  const out = numbers.register(req.user.id, { phone, label: req.body.label, dailyLimit: req.body.daily_limit });
  auth.audit(req.user.id, 'number.register', { number: out.number.id }, req.ip);
  res.status(201).json({ ...out, warning: ukMobileWarning(phone) });
}));
r.patch('/api/numbers/:id', auth.requireSession, wrap((req, res) => {
  const n = numbers.update(req.user.id, req.params.id, req.body || {});
  return n ? res.json(n) : res.status(404).json({ error: 'not_found' });
}));
r.post('/api/numbers/:id/pairing-code', auth.requireSession, (req, res) => {
  const out = numbers.newPairingCode(req.user.id, req.params.id);
  return out ? res.json(out) : res.status(404).json({ error: 'not_found' });
});
r.post('/api/numbers/:id/confirm', auth.requireSession, wrap((req, res) => res.json(numbers.confirmOwnership(req.user.id, req.params.id, req.body.code))));
r.delete('/api/numbers/:id', auth.requireSession, (req, res) => {
  const ok = numbers.remove(req.user.id, req.params.id);
  if (ok) auth.audit(req.user.id, 'number.delete', { number: req.params.id }, req.ip);
  return ok ? res.json({ ok: true }) : res.status(404).json({ error: 'not_found' });
});
r.post('/api/numbers/:id/reveal', auth.requireSession, (req, res) => {
  // Full number shown only on explicit request; access is audit-logged
  const n = numbers.find(req.user.id, req.params.id);
  if (!n) return res.status(404).json({ error: 'not_found' });
  auth.audit(req.user.id, 'number.reveal', { number: n.id }, req.ip);
  res.json({ phone: c.decrypt(n.phone_enc) });
});

// ---------- API keys ----------
r.get('/api/keys', auth.requireSession, (req, res) => {
  const rows = db.get().prepare('SELECT id, name, prefix, scopes, ip_allowlist, revoked, last_used_at, created_at FROM api_keys WHERE user_id = ? ORDER BY created_at DESC').all(req.user.id);
  res.json({ data: rows.map((k) => ({ ...k, scopes: k.scopes.split(' '), revoked: !!k.revoked })) });
});
r.post('/api/keys', auth.requireSession, wrap((req, res) => {
  const scopes = Array.isArray(req.body.scopes) && req.body.scopes.length ? req.body.scopes : auth.SCOPES;
  const ips = String(req.body.ip_allowlist || '').split(',').map((s) => s.trim()).filter(Boolean);
  const k = auth.createApiKey(req.user.id, String(req.body.name || 'API key').slice(0, 60), scopes, ips);
  auth.audit(req.user.id, 'apikey.create', { key: k.id, scopes }, req.ip);
  res.status(201).json({ ...k, scopes, note: 'Store the secret now. It will not be shown again.' });
}));
r.delete('/api/keys/:id', auth.requireSession, (req, res) => {
  const info = db.get().prepare('UPDATE api_keys SET revoked = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (info.changes) auth.audit(req.user.id, 'apikey.revoke', { key: req.params.id }, req.ip);
  res.json({ ok: !!info.changes });
});

// ---------- Messages ----------
r.get('/api/messages', auth.requireSession, (req, res) => {
  const limit = Math.min(200, Number(req.query.limit) || 50);
  const params = [req.user.id];
  let where = 'user_id = ?';
  if (req.query.status) { where += ' AND status = ?'; params.push(String(req.query.status)); }
  if (req.query.direction) { where += ' AND direction = ?'; params.push(String(req.query.direction)); }
  const rows = db.get().prepare(`SELECT * FROM messages WHERE ${where} ORDER BY created_at DESC LIMIT ?`).all(...params, limit);
  res.json({ data: rows.map(router.publicMessage) });
});
r.get('/api/messages/:id', auth.requireSession, (req, res) => {
  const m = router.getMessage(req.params.id);
  if (!m || m.user_id !== req.user.id) return res.status(404).json({ error: 'not_found' });
  const ev = db.get().prepare('SELECT status, detail, at FROM message_events WHERE message_id = ? ORDER BY id').all(m.id);
  res.json({ ...router.publicMessage(m), body: m.body_enc ? c.decrypt(m.body_enc) : null, events: ev.map((e) => ({ ...e, at: new Date(e.at).toISOString() })) });
});
r.post('/api/messages/test', auth.requireSession, wrap((req, res) => {
  const to = normalise(req.body.to);
  if (!to) return res.status(400).json({ error: 'valid destination required' });
  const m = router.createOutbound(req.user.id, { to, body: String(req.body.body || 'MASH-SMS-GATEAWAY test message').slice(0, 1600), channel: req.body.channel || 'auto' });
  res.status(201).json(router.publicMessage(m));
}));
r.post('/api/verify/test', auth.requireSession, wrap((req, res) => {
  const to = normalise(req.body.to);
  if (!to) return res.status(400).json({ error: 'valid destination required' });
  res.status(201).json(verify.start(req.user.id, { to, channel: req.body.channel || 'auto' }));
}));
r.post('/api/verify/test/check', auth.requireSession, wrap((req, res) => res.json(verify.check(req.user.id, { id: req.body.id, code: req.body.code }))));

// ---------- Analytics ----------
r.get('/api/analytics', auth.requireSession, (req, res) => {
  const d = db.get();
  const days = Math.min(90, Number(req.query.days) || 14);
  const since = db.now() - days * 86400000;
  const uid = req.user.id;
  const byStatus = d.prepare("SELECT status, COUNT(*) n FROM messages WHERE user_id=? AND created_at>=? GROUP BY status").all(uid, since);
  const byChannel = d.prepare("SELECT channel, COUNT(*) n FROM messages WHERE user_id=? AND direction='outbound' AND created_at>=? GROUP BY channel").all(uid, since);
  const byDay = d.prepare(`SELECT strftime('%Y-%m-%d', created_at/1000, 'unixepoch') day,
      SUM(direction='outbound') outbound, SUM(direction='inbound') inbound, SUM(status='delivered') delivered, SUM(status='failed') failed
    FROM messages WHERE user_id=? AND created_at>=? GROUP BY day ORDER BY day`).all(uid, since);
  const perNumber = d.prepare(`SELECT n.id, n.label, n.phone_masked phone, COUNT(m.id) total, SUM(m.status='delivered') delivered, SUM(m.status='failed') failed
    FROM numbers n LEFT JOIN messages m ON m.number_id = n.id AND m.created_at >= ? WHERE n.user_id = ? GROUP BY n.id`).all(since, uid);
  const ver = d.prepare("SELECT status, COUNT(*) n FROM verifications WHERE user_id=? AND created_at>=? GROUP BY status").all(uid, since);
  const latency = d.prepare("SELECT AVG(delivered_at - created_at) ms FROM messages WHERE user_id=? AND delivered_at IS NOT NULL AND direction='outbound' AND created_at>=?").get(uid, since).ms;
  const total = byStatus.reduce((a, b) => a + b.n, 0);
  const delivered = byStatus.find((s) => s.status === 'delivered')?.n || 0;
  const verTotal = ver.reduce((a, b) => a + b.n, 0);
  const approved = ver.find((s) => s.status === 'approved')?.n || 0;
  res.json({
    days, total, delivered,
    delivery_rate: total ? delivered / total : null,
    avg_delivery_ms: latency ? Math.round(latency) : null,
    verification: { total: verTotal, approved, conversion: verTotal ? approved / verTotal : null, by_status: ver },
    by_status: byStatus, by_channel: byChannel, by_day: byDay, per_number: perNumber,
  });
});

// ---------- Settings ----------
r.patch('/api/settings', auth.requireSession, wrap((req, res) => {
  const url = req.body.webhook_url === '' ? null : req.body.webhook_url;
  if (url && !webhooks.isSafeUrl(url)) return res.status(400).json({ error: 'webhook_url must be a public https URL' });
  db.get().prepare('UPDATE users SET webhook_url = ?, name = COALESCE(?, name) WHERE id = ?').run(url ?? null, req.body.name ?? null, req.user.id);
  auth.audit(req.user.id, 'settings.update', { webhook: !!url }, req.ip);
  res.json({ ok: true });
}));
r.post('/api/settings/webhook-secret', auth.requireSession, (req, res) => {
  const s = 'whsec_' + c.token(24);
  db.get().prepare('UPDATE users SET webhook_secret = ? WHERE id = ?').run(s, req.user.id);
  res.json({ webhook_secret: s });
});
r.post('/api/settings/password', auth.requireSession, wrap((req, res) => {
  const u = db.get().prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
  if (!c.verifyPassword(String(req.body.current || ''), u.password_hash)) return res.status(400).json({ error: 'current password is wrong' });
  const p = String(req.body.next || '');
  if (p.length < 10 || !/\d/.test(p) || !/[A-Za-z]/.test(p)) return res.status(400).json({ error: 'weak password' });
  db.get().prepare('UPDATE users SET password_hash=? WHERE id=?').run(c.hashPassword(p), req.user.id);
  db.get().prepare('DELETE FROM sessions WHERE user_id=?').run(req.user.id);
  auth.audit(req.user.id, 'user.password_change', null, req.ip);
  res.json({ ok: true, relogin: true });
}));

// ---------- GDPR: export and erase ----------
r.get('/api/privacy/export', auth.requireSession, (req, res) => {
  const d = db.get();
  const u = d.prepare('SELECT id, email, name, role, webhook_url, consent_at, created_at FROM users WHERE id=?').get(req.user.id);
  const nums = d.prepare('SELECT * FROM numbers WHERE user_id=?').all(req.user.id).map((n) => ({ ...numbers.pub(n), phone: c.decrypt(n.phone_enc) }));
  const msgs = d.prepare('SELECT * FROM messages WHERE user_id=? ORDER BY created_at DESC LIMIT 5000').all(req.user.id).map((m) => ({
    ...router.publicMessage(m), to_full: m.to_enc ? c.decrypt(m.to_enc) : null, from_full: m.from_enc ? c.decrypt(m.from_enc) : null, body: m.body_enc ? c.decrypt(m.body_enc) : null,
  }));
  const log = d.prepare('SELECT action, detail, ip, at FROM audit_log WHERE user_id=? ORDER BY id DESC LIMIT 1000').all(req.user.id);
  auth.audit(req.user.id, 'privacy.export', null, req.ip);
  res.setHeader('Content-Disposition', 'attachment; filename="mash-sms-export.json"');
  res.json({ exported_at: new Date().toISOString(), user: u, numbers: nums, messages: msgs, audit_log: log });
});
r.post('/api/privacy/delete-account', auth.requireSession, wrap((req, res) => {
  const u = db.get().prepare('SELECT password_hash FROM users WHERE id=?').get(req.user.id);
  if (!c.verifyPassword(String(req.body.password || ''), u.password_hash)) return res.status(400).json({ error: 'password required to confirm' });
  db.get().prepare('DELETE FROM users WHERE id=?').run(req.user.id); // cascades to all personal data
  db.get().prepare('UPDATE audit_log SET user_id = NULL, ip = NULL WHERE user_id = ?').run(req.user.id);
  auth.destroySession(req, res);
  res.json({ ok: true });
}));
r.get('/api/audit', auth.requireSession, (req, res) => {
  const rows = db.get().prepare('SELECT action, detail, ip, at FROM audit_log WHERE user_id=? ORDER BY id DESC LIMIT 100').all(req.user.id);
  res.json({ data: rows.map((x) => ({ ...x, at: new Date(x.at).toISOString() })) });
});

// ---------- Admin ----------
r.get('/api/admin/users', auth.requireSession, auth.requireAdmin, (req, res) => {
  const rows = db.get().prepare(`SELECT u.id, u.email, u.role, u.created_at,
    (SELECT COUNT(*) FROM numbers n WHERE n.user_id=u.id AND n.is_system=0) numbers,
    (SELECT COUNT(*) FROM messages m WHERE m.user_id=u.id) messages FROM users u ORDER BY u.created_at`).all();
  res.json({ data: rows });
});
r.patch('/api/admin/users/:id', auth.requireSession, auth.requireAdmin, (req, res) => {
  if (!['user', 'admin'].includes(req.body.role)) return res.status(400).json({ error: 'role must be user or admin' });
  db.get().prepare('UPDATE users SET role=? WHERE id=?').run(req.body.role, req.params.id);
  auth.audit(req.user.id, 'admin.role_change', { target: req.params.id, role: req.body.role }, req.ip);
  res.json({ ok: true });
});

// ---------- Live events (SSE) ----------
r.get('/api/events', auth.requireSession, (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`event: ready\ndata: {}\n\n`);
  const off = events.subscribe(req.user.id, (e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`));
  const ping = setInterval(() => res.write(': ping\n\n'), 25000);
  req.on('close', () => { off(); clearInterval(ping); });
});

module.exports = r;

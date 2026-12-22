'use strict';
// Developer REST API (API key auth), SIM device protocol, Twilio-compatible endpoints,
// WhatsApp webhook. Credit: MASHWOOD CREATIONS
const express = require('express');
const db = require('../db');
const c = require('../crypto');
const config = require('../config');
const auth = require('../auth');
const router = require('../router');
const verify = require('../verify');
const numbers = require('../numbers');
const whatsapp = require('../whatsapp');
const webhooks = require('../webhooks');
const { normalise, ukMobileWarning } = require('../phone');

const r = express.Router();
const keyLimiter = auth.rateLimit((req) => `k:${(req.get('authorization') || req.ip).slice(0, 40)}`, config.rateLimit.apiPerMinute);
const CHANNELS = ['auto', 'sms', 'whatsapp'];

function bad(res, msg, code = 21211) { return res.status(400).json({ error: msg, code }); }
function wrap(fn) { return (req, res) => { try { fn(req, res); } catch (e) { res.status(e.status || 500).json({ error: e.message, code: e.code }); } }; }

// ---------- Health ----------
r.get('/api/v1/status', (req, res) => {
  db.get().prepare('SELECT 1').get();
  res.json({ ok: true, service: 'MASH-SMS-GATEAWAY', version: '1.0.0', whatsapp: whatsapp.status(), time: new Date().toISOString() });
});

// ---------- Messages ----------
r.post('/api/v1/messages', keyLimiter, auth.requireApiKey('messages:send'), wrap((req, res) => {
  const to = normalise(req.body.to);
  if (!to) return bad(res, 'to must be a valid E.164 number');
  const body = String(req.body.body || '');
  if (!body || body.length > 1600) return bad(res, 'body is required (max 1600 chars)', 21602);
  const channel = req.body.channel || 'auto';
  if (!CHANNELS.includes(channel)) return bad(res, 'channel must be auto, sms or whatsapp');
  if (req.body.callback_url && !webhooks.isSafeUrl(req.body.callback_url)) return bad(res, 'callback_url not allowed');
  let numberId = null;
  if (req.body.from_number_id) {
    const n = numbers.find(req.user.id, req.body.from_number_id);
    if (!n) return bad(res, 'from_number_id not found');
    numberId = n.id;
  }
  const m = router.createOutbound(req.user.id, { to, body, channel, callbackUrl: req.body.callback_url, numberId });
  auth.audit(req.user.id, 'api.message.send', { message: m.id, key: req.apiKey.id }, req.ip);
  res.status(201).json(router.publicMessage(m));
}));

r.get('/api/v1/messages/:id', keyLimiter, auth.requireApiKey('messages:read'), (req, res) => {
  const m = router.getMessage(req.params.id);
  if (!m || m.user_id !== req.user.id) return res.status(404).json({ error: 'not_found', code: 20404 });
  const ev = db.get().prepare('SELECT status, detail, at FROM message_events WHERE message_id = ? ORDER BY id').all(m.id)
    .map((e) => ({ ...e, at: new Date(e.at).toISOString() }));
  res.json({ ...router.publicMessage(m), events: ev });
});

r.get('/api/v1/messages', keyLimiter, auth.requireApiKey('messages:read'), (req, res) => {
  const limit = Math.min(100, Number(req.query.limit) || 50);
  const rows = db.get().prepare('SELECT * FROM messages WHERE user_id = ? ORDER BY created_at DESC LIMIT ?').all(req.user.id, limit);
  res.json({ data: rows.map(router.publicMessage) });
});

// ---------- Verify (2FA) ----------
r.post('/api/v1/verify', keyLimiter, auth.requireApiKey('verify'), wrap((req, res) => {
  const to = normalise(req.body.to);
  if (!to) return bad(res, 'to must be a valid E.164 number');
  const channel = req.body.channel || 'auto';
  if (!CHANNELS.includes(channel)) return bad(res, 'channel must be auto, sms or whatsapp');
  const brand = String(req.body.brand || 'MASH').replace(/[^\w .-]/g, '').slice(0, 20) || 'MASH';
  res.status(201).json(verify.start(req.user.id, { to, channel, brand, callbackUrl: req.body.callback_url }));
}));

r.post('/api/v1/verify/check', keyLimiter, auth.requireApiKey('verify'), wrap((req, res) => {
  const to = req.body.to ? normalise(req.body.to) : null;
  if (!req.body.id && !to) return bad(res, 'id or to is required');
  if (!req.body.code) return bad(res, 'code is required', 60200);
  res.json(verify.check(req.user.id, { id: req.body.id, to, code: req.body.code }));
}));

r.get('/api/v1/verify/:id', keyLimiter, auth.requireApiKey('verify'), (req, res) => {
  const v = verify.get(req.user.id, req.params.id);
  return v ? res.json(v) : res.status(404).json({ error: 'not_found', code: 20404 });
});

// ---------- Numbers (read) ----------
r.get('/api/v1/numbers', keyLimiter, auth.requireApiKey('numbers:read'), (req, res) => res.json({ data: numbers.list(req.user.id) }));
r.post('/api/v1/numbers', keyLimiter, auth.requireApiKey('numbers:write'), wrap((req, res) => {
  const phone = normalise(req.body.phone);
  if (!phone) return bad(res, 'phone must be a valid E.164 number');
  res.status(201).json({ ...numbers.register(req.user.id, { phone, label: req.body.label }), warning: ukMobileWarning(phone) });
}));

// ---------- SIM gateway device protocol ----------
const devLimiter = auth.rateLimit((req) => `d:${(req.get('authorization') || req.ip).slice(-24)}`, Number(process.env.RATE_DEVICE_PER_MIN || 600));
r.post('/api/v1/device/pair', auth.rateLimit((req) => `p:${req.ip}`, 10), wrap((req, res) => {
  res.status(201).json(numbers.pair({ code: req.body.code, device: req.body.device }));
}));
r.post('/api/v1/device/heartbeat', devLimiter, auth.requireDevice, (req, res) => {
  const n = numbers.heartbeat(req.number, req.body || {});
  res.json({ ok: true, status: n.status, poll_interval_seconds: 5 });
});
r.get('/api/v1/device/outbox', devLimiter, auth.requireDevice, (req, res) => {
  numbers.heartbeat(req.number, {});
  // Paired (not yet active) devices only receive their ownership loopback message
  const n = db.get().prepare('SELECT * FROM numbers WHERE id = ?').get(req.number.id);
  const limit = Math.min(20, Number(req.query.limit) || 10);
  const items = n.status === 'active' || n.status === 'paired' ? router.claimForDevice(n, limit) : [];
  res.json({ messages: items });
});
r.post('/api/v1/device/messages/:id/status', devLimiter, auth.requireDevice, (req, res) => {
  const m = router.getMessage(req.params.id);
  if (!m || m.number_id !== req.number.id) return res.status(404).json({ error: 'not_found' });
  const s = req.body.status;
  if (s === 'sent' || s === 'delivered') router.setStatus(m.id, s, {}, req.body.detail || `reported by device`);
  else if (s === 'failed') router.fail(m.id, String(req.body.error || 'device reported failure').slice(0, 200));
  else return res.status(400).json({ error: 'status must be sent, delivered or failed' });
  res.json(router.publicMessage(router.getMessage(m.id)));
});
r.post('/api/v1/device/inbound', devLimiter, auth.requireDevice, wrap((req, res) => {
  const from = normalise(req.body.from) || String(req.body.from || '').slice(0, 20); // alphanumeric senders allowed
  if (!from || !req.body.body) return res.status(400).json({ error: 'from and body required' });
  res.status(201).json(numbers.inbound(req.number, { from, body: String(req.body.body).slice(0, 1600), received_at: req.body.received_at }));
}));

// ---------- Twilio-compatible surface (drop-in for existing Twilio SDK calls) ----------
const twilioFmt = (m) => ({
  sid: m.id, account_sid: m.user_id, to: m.to_masked, from: m.from_masked, body: null,
  status: m.status, num_segments: '1', direction: 'outbound-api', error_message: m.error,
  date_created: new Date(m.created_at).toUTCString(), date_updated: new Date(m.updated_at).toUTCString(),
  date_sent: m.sent_at ? new Date(m.sent_at).toUTCString() : null, uri: `/2010-04-01/Accounts/${m.user_id}/Messages/${m.id}.json`,
});
r.post('/2010-04-01/Accounts/:sid/Messages.json', keyLimiter, auth.requireApiKey('messages:send'), wrap((req, res) => {
  const to = normalise(req.body.To);
  if (!to) return res.status(400).json({ code: 21211, message: `The 'To' number ${req.body.To} is not a valid phone number.`, status: 400 });
  if (!req.body.Body) return res.status(400).json({ code: 21602, message: 'Message body is required.', status: 400 });
  const channel = String(req.body.To).startsWith('whatsapp:') ? 'whatsapp' : 'auto';
  const m = router.createOutbound(req.user.id, { to, body: String(req.body.Body).slice(0, 1600), channel, callbackUrl: req.body.StatusCallback });
  res.status(201).json(twilioFmt(m));
}));
r.get('/2010-04-01/Accounts/:sid/Messages/:id.json', keyLimiter, auth.requireApiKey('messages:read'), (req, res) => {
  const m = router.getMessage(req.params.id);
  if (!m || m.user_id !== req.user.id) return res.status(404).json({ code: 20404, message: 'not found', status: 404 });
  res.json(twilioFmt(m));
});
r.post('/v2/Services/:svc/Verifications', keyLimiter, auth.requireApiKey('verify'), wrap((req, res) => {
  const to = normalise(req.body.To);
  if (!to) return res.status(400).json({ code: 60200, message: 'Invalid parameter To', status: 400 });
  const ch = { sms: 'sms', whatsapp: 'whatsapp' }[req.body.Channel] || 'auto';
  const v = verify.start(req.user.id, { to, channel: ch });
  res.status(201).json({ sid: v.id, service_sid: req.params.svc, to: v.to, channel: v.channel, status: v.status, valid: false, date_created: v.created_at, ...(v._test_code ? { _test_code: v._test_code } : {}) });
}));
r.post('/v2/Services/:svc/VerificationCheck', keyLimiter, auth.requireApiKey('verify'), wrap((req, res) => {
  const to = req.body.To ? normalise(req.body.To) : null;
  const v = verify.check(req.user.id, { id: req.body.VerificationSid, to, code: req.body.Code });
  res.json({ sid: v.id, service_sid: req.params.svc, to: v.to, channel: v.channel, status: v.status, valid: v.valid });
}));

// ---------- WhatsApp Cloud API webhook ----------
r.get('/webhooks/whatsapp', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === config.whatsapp.verifyToken) {
    return res.send(String(req.query['hub.challenge'] || ''));
  }
  res.sendStatus(403);
});
r.post('/webhooks/whatsapp', (req, res) => {
  if (!whatsapp.verifySignature(req.rawBody || Buffer.from(''), req.get('x-hub-signature-256'))) return res.sendStatus(401);
  for (const entry of req.body?.entry || []) {
    for (const ch of entry.changes || []) {
      for (const s of ch.value?.statuses || []) {
        const m = db.get().prepare('SELECT id FROM messages WHERE provider_ref = ?').get(s.id);
        const st = whatsapp.STATUS_MAP[s.status];
        if (!m || !st) continue;
        if (st === 'failed') router.fail(m.id, s.errors?.[0]?.title || 'WhatsApp delivery failed');
        else router.setStatus(m.id, st, {}, `WhatsApp ${s.status}`);
      }
    }
  }
  res.sendStatus(200);
});

module.exports = r;

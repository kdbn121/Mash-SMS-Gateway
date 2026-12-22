'use strict';
// Registered numbers (SIM gateway endpoints): registration, pairing, SIM ownership proof,
// inbound SMS handling and forwarding. Credit: MASHWOOD CREATIONS
const db = require('./db');
const c = require('./crypto');
const config = require('./config');
const router = require('./router');
const events = require('./events');
const webhooks = require('./webhooks');
const { countryPrefix } = require('./phone');

function pub(n) {
  const online = n.last_seen_at && n.last_seen_at >= db.now() - config.deviceOnlineSeconds * 1000;
  return {
    id: n.id, label: n.label, phone: n.phone_masked, channel: n.channel, status: n.status,
    enabled: !!n.enabled, system: !!n.is_system, online: !!online || !!n.is_system,
    battery: n.battery, signal: n.signal, device: n.device_info ? JSON.parse(n.device_info) : null,
    last_seen_at: n.last_seen_at ? new Date(n.last_seen_at).toISOString() : null,
    daily_limit: n.daily_limit, forward_to_number_id: n.forward_to_number_id,
    forward_webhook: !!n.forward_webhook, created_at: new Date(n.created_at).toISOString(),
  };
}

function list(userId) {
  return db.get().prepare('SELECT * FROM numbers WHERE user_id = ? ORDER BY is_system DESC, created_at').all(userId).map(pub);
}

function find(userId, id) {
  return db.get().prepare('SELECT * FROM numbers WHERE id = ? AND user_id = ?').get(id, userId);
}

function pairingCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 8; i++) s += alphabet[require('node:crypto').randomInt(0, alphabet.length)];
  return s;
}

function register(userId, { phone, label, dailyLimit }) {
  const idx = c.blindIndex(phone);
  if (db.get().prepare('SELECT 1 FROM numbers WHERE user_id = ? AND phone_index = ?').get(userId, idx)) {
    throw Object.assign(new Error('number already registered'), { status: 409 });
  }
  const id = c.id('num');
  const code = pairingCode();
  db.get().prepare(`INSERT INTO numbers (id, user_id, label, phone_enc, phone_index, phone_masked, country_prefix, channel, status,
    pairing_code_hash, pairing_expires_at, daily_limit, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, userId, label || null, c.encrypt(phone), idx, c.maskPhone(phone), countryPrefix(phone), 'sms', 'pending',
      c.sha256(code), db.now() + 15 * 60000, Number(dailyLimit) || 200, db.now());
  const n = find(userId, id);
  events.publish(userId, 'number.updated', pub(n));
  return { number: pub(n), pairing_code: code, pairing_expires_in: 900 };
}

function newPairingCode(userId, id) {
  const n = find(userId, id);
  if (!n || n.is_system) return null;
  const code = pairingCode();
  db.get().prepare("UPDATE numbers SET pairing_code_hash=?, pairing_expires_at=?, status='pending', device_token_hash=NULL WHERE id=?")
    .run(c.sha256(code), db.now() + 15 * 60000, id);
  return { pairing_code: code, pairing_expires_in: 900 };
}

// Device exchanges pairing code for a long-lived device token, then proves SIM ownership
// by sending a loopback SMS to its own number.
function pair({ code, device }) {
  const n = db.get().prepare("SELECT * FROM numbers WHERE pairing_code_hash = ? AND status = 'pending' AND pairing_expires_at > ?")
    .get(c.sha256(String(code || '').toUpperCase().trim()), db.now());
  if (!n) throw Object.assign(new Error('invalid or expired pairing code'), { status: 400 });
  const deviceToken = 'mash_dev_' + c.token(32);
  const ownership = c.otp(6);
  db.get().prepare(`UPDATE numbers SET status='paired', device_token_hash=?, device_info=?, pairing_code_hash=?,
    pairing_expires_at=?, last_seen_at=? WHERE id=?`)
    .run(c.sha256(deviceToken), JSON.stringify(device || {}).slice(0, 500), c.sha256(`own:${ownership}`),
      db.now() + 30 * 60000, db.now(), n.id);
  router.createOutbound(n.user_id, {
    to: c.decrypt(n.phone_enc), body: `MASH-SMS-GATEAWAY ownership check ${ownership}`, channel: 'sms', numberId: n.id, ttl: 1800,
  });
  const fresh = db.get().prepare('SELECT * FROM numbers WHERE id = ?').get(n.id);
  events.publish(n.user_id, 'number.updated', pub(fresh));
  return { device_token: deviceToken, number_id: n.id, phone: n.phone_masked };
}

function activate(n, via) {
  db.get().prepare("UPDATE numbers SET status='active', pairing_code_hash=NULL, pairing_expires_at=NULL WHERE id=?").run(n.id);
  const fresh = db.get().prepare('SELECT * FROM numbers WHERE id = ?').get(n.id);
  events.publish(n.user_id, 'number.updated', pub(fresh));
  require('./auth').audit(n.user_id, 'number.activated', { number: n.id, via });
  return fresh;
}

function confirmOwnership(userId, id, code) {
  const n = find(userId, id);
  if (!n || n.status !== 'paired') throw Object.assign(new Error('number is not awaiting confirmation'), { status: 400 });
  if (n.pairing_expires_at < db.now() || n.pairing_code_hash !== c.sha256(`own:${String(code).trim()}`)) {
    throw Object.assign(new Error('invalid ownership code'), { status: 400 });
  }
  return pub(activate(n, 'manual'));
}

function heartbeat(n, { battery, signal, device }) {
  db.get().prepare('UPDATE numbers SET last_seen_at=?, battery=?, signal=?, device_info=COALESCE(?, device_info) WHERE id=?')
    .run(db.now(), Number.isFinite(battery) ? battery : null, Number.isFinite(signal) ? signal : null,
      device ? JSON.stringify(device).slice(0, 500) : null, n.id);
  const fresh = db.get().prepare('SELECT * FROM numbers WHERE id = ?').get(n.id);
  events.publish(n.user_id, 'number.updated', pub(fresh));
  return fresh;
}

function extractOtp(body) {
  const m = String(body).match(/(?:code|otp|pin|passcode|verification)[^\d]{0,20}(\d{4,8})/i) || String(body).match(/\b(\d{4,8})\b/);
  return m ? m[1] : null;
}

// SMS received on a registered SIM. Stored encrypted, then forwarded.
function inbound(n, { from, body, received_at }) {
  const d = db.get();
  // SIM ownership loopback
  const own = String(body).match(/ownership check (\d{6})/);
  if (n.status === 'paired' && own && n.pairing_code_hash === c.sha256(`own:${own[1]}`)) {
    activate(n, 'loopback');
    return { ownership_confirmed: true };
  }
  const id = c.id('msg');
  const t = db.now();
  const to = c.decrypt(n.phone_enc);
  d.prepare(`INSERT INTO messages (id, user_id, direction, to_enc, to_index, to_masked, from_enc, from_masked, body_enc, channel,
    number_id, status, created_at, updated_at, delivered_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(id, n.user_id, 'inbound', c.encrypt(to), c.blindIndex(to), n.phone_masked, c.encrypt(from), c.maskPhone(from),
      c.encrypt(body), 'sms', n.id, 'received', t, t, Number(received_at) || t);
  const payload = { id, number_id: n.id, to: n.phone_masked, from, body, otp: extractOtp(body), received_at: new Date(Number(received_at) || t).toISOString() };
  events.publish(n.user_id, 'sms.inbound', { ...payload, from: c.maskPhone(from), body: undefined });
  const user = d.prepare('SELECT webhook_url, webhook_secret FROM users WHERE id = ?').get(n.user_id);
  const forwarded = [];
  if (n.forward_webhook && user.webhook_url) { webhooks.fire(user.webhook_url, user.webhook_secret, 'sms.inbound', payload); forwarded.push('webhook'); }
  if (n.forward_to_number_id) {
    const target = d.prepare('SELECT * FROM numbers WHERE id = ? AND user_id = ?').get(n.forward_to_number_id, n.user_id);
    if (target) {
      const fwd = router.createOutbound(n.user_id, {
        to: c.decrypt(target.phone_enc), body: `Fwd ${c.maskPhone(from)}: ${body}`.slice(0, 1530), channel: 'auto',
      });
      forwarded.push(fwd.id);
    }
  }
  return { id, forwarded };
}

function update(userId, id, patch) {
  const n = find(userId, id);
  if (!n) return null;
  const label = patch.label !== undefined ? String(patch.label).slice(0, 60) : n.label;
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : n.enabled;
  const limit = patch.daily_limit !== undefined ? Math.max(1, Math.min(10000, Number(patch.daily_limit) || 200)) : n.daily_limit;
  const fwdWebhook = patch.forward_webhook !== undefined ? (patch.forward_webhook ? 1 : 0) : n.forward_webhook;
  let fwdTo = patch.forward_to_number_id !== undefined ? patch.forward_to_number_id || null : n.forward_to_number_id;
  if (fwdTo && (fwdTo === id || !find(userId, fwdTo))) throw Object.assign(new Error('invalid forward target'), { status: 400 });
  db.get().prepare('UPDATE numbers SET label=?, enabled=?, daily_limit=?, forward_webhook=?, forward_to_number_id=? WHERE id=?')
    .run(label, enabled, limit, fwdWebhook, fwdTo, id);
  const fresh = find(userId, id);
  events.publish(userId, 'number.updated', pub(fresh));
  return pub(fresh);
}

function remove(userId, id) {
  const n = find(userId, id);
  if (!n || n.is_system) return false;
  db.get().prepare('UPDATE numbers SET forward_to_number_id = NULL WHERE forward_to_number_id = ?').run(id);
  db.get().prepare('DELETE FROM numbers WHERE id = ?').run(id);
  events.publish(userId, 'number.removed', { id });
  return true;
}

// Every account sees the shared WhatsApp primary endpoint as a system number
function ensureWhatsAppEndpoint(userId) {
  const wa = config.whatsapp.sender;
  const idx = c.blindIndex(wa);
  if (db.get().prepare('SELECT 1 FROM numbers WHERE user_id = ? AND phone_index = ?').get(userId, idx)) return;
  db.get().prepare(`INSERT INTO numbers (id, user_id, label, phone_enc, phone_index, phone_masked, country_prefix, channel, status, is_system, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(c.id('num'), userId, 'WhatsApp primary endpoint', c.encrypt(wa), idx, c.maskPhone(wa),
    countryPrefix(wa), 'whatsapp', 'active', 1, db.now());
}

module.exports = { list, find, register, newPairingCode, pair, confirmOwnership, heartbeat, inbound, update, remove, pub, ensureWhatsAppEndpoint, extractOtp };

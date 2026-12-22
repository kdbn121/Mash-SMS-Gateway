'use strict';
// Message routing engine: chooses the gateway endpoint (registered SIM device or the
// WhatsApp primary endpoint), queues, tracks status, retries with failover. Credit: MASHWOOD CREATIONS
const db = require('./db');
const config = require('./config');
const c = require('./crypto');
const events = require('./events');
const whatsapp = require('./whatsapp');
const webhooks = require('./webhooks');
const { countryPrefix } = require('./phone');

const TERMINAL = new Set(['delivered', 'failed', 'expired', 'canceled']);
const RANK = { queued: 0, dispatched: 1, sent: 2, delivered: 3 };
const UPDATABLE = new Set(['channel', 'attempts', 'provider_ref', 'error', 'tried_numbers', 'number_id']);

function publicMessage(m) {
  if (!m) return null;
  return {
    id: m.id,
    direction: m.direction,
    to: m.to_masked,
    from: m.from_masked,
    channel: m.channel,
    number_id: m.number_id,
    verification_id: m.verification_id,
    status: m.status,
    attempts: m.attempts,
    error: m.error,
    created_at: new Date(m.created_at).toISOString(),
    updated_at: new Date(m.updated_at).toISOString(),
    sent_at: m.sent_at ? new Date(m.sent_at).toISOString() : null,
    delivered_at: m.delivered_at ? new Date(m.delivered_at).toISOString() : null,
  };
}

function getMessage(id) {
  return db.get().prepare('SELECT * FROM messages WHERE id = ?').get(id);
}

function logEvent(messageId, status, detail) {
  db.get().prepare('INSERT INTO message_events (message_id, status, detail, at) VALUES (?,?,?,?)')
    .run(messageId, status, detail || null, db.now());
}

function notify(m) {
  const pub = publicMessage(m);
  events.publish(m.user_id, 'message.status', pub);
  const user = db.get().prepare('SELECT webhook_url, webhook_secret FROM users WHERE id = ?').get(m.user_id);
  const url = m.callback_url || user?.webhook_url;
  if (url) webhooks.fire(url, user?.webhook_secret, 'message.status', pub);
}

function onlineSince() {
  return db.now() - config.deviceOnlineSeconds * 1000;
}

function sentToday(numberId) {
  const start = new Date(); start.setHours(0, 0, 0, 0);
  return db.get().prepare(
    "SELECT COUNT(*) n FROM messages WHERE number_id = ? AND direction='outbound' AND created_at >= ? AND status != 'failed'"
  ).get(numberId, start.getTime()).n;
}

// Pick the best SIM gateway for a destination
function pickNumber(userId, toE164, tried, preferredId) {
  const rows = db.get().prepare(`
    SELECT n.*, (SELECT COUNT(*) FROM messages m WHERE m.number_id = n.id AND m.status IN ('queued','dispatched')) AS load
    FROM numbers n
    WHERE n.user_id = ? AND n.status = 'active' AND n.enabled = 1 AND n.channel = 'sms'
      AND n.last_seen_at >= ?
  `).all(userId, onlineSince());
  const cp = countryPrefix(toE164);
  const candidates = rows
    .filter((n) => !tried.includes(n.id))
    .filter((n) => sentToday(n.id) < n.daily_limit);
  if (preferredId) {
    const p = candidates.find((n) => n.id === preferredId);
    if (p) return p;
  }
  candidates.sort((a, b) =>
    (b.country_prefix === cp) - (a.country_prefix === cp) ||
    a.load - b.load ||
    b.last_seen_at - a.last_seen_at);
  return candidates[0] || null;
}

function setStatus(id, status, fields = {}, detail) {
  const m = getMessage(id);
  if (!m) return null;
  if (TERMINAL.has(m.status) && m.status !== 'failed') return m; // terminal, ignore late reports
  if (m.status in RANK && status in RANK && RANK[status] < RANK[m.status] && status !== 'queued') return m; // no regressions
  const t = db.now();
  const sets = ['status = ?', 'updated_at = ?'];
  const vals = [status, t];
  if (status === 'dispatched') { sets.push('dispatched_at = ?'); vals.push(t); }
  if (status === 'sent') { sets.push('sent_at = COALESCE(sent_at, ?)'); vals.push(t); }
  if (status === 'delivered') { sets.push('delivered_at = ?', 'sent_at = COALESCE(sent_at, ?)'); vals.push(t, t); }
  for (const [k, v] of Object.entries(fields)) {
    if (!UPDATABLE.has(k)) throw new Error(`setStatus: column ${k} not allowed`);
    sets.push(`${k} = ?`); vals.push(v);
  }
  vals.push(id);
  db.get().prepare(`UPDATE messages SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
  logEvent(id, status, detail);
  const updated = getMessage(id);
  notify(updated);
  return updated;
}

async function dispatchWhatsApp(m) {
  const to = c.decrypt(m.to_enc);
  const body = c.decrypt(m.body_enc);
  let code;
  if (m.verification_id) code = (body.match(/\b(\d{4,10})\b/) || [])[1];
  setStatus(m.id, 'dispatched', { channel: 'whatsapp', attempts: m.attempts + 1 }, `via WhatsApp ${whatsapp.status().sender}`);
  const r = await whatsapp.send({ to, body, code });
  if (r.ok) return setStatus(m.id, 'sent', { provider_ref: r.ref }, r.sandbox ? 'sandbox' : 'accepted by WhatsApp');
  return fail(m.id, r.error || 'WhatsApp send failed');
}

// Route a queued message. Returns the updated row.
function route(id) {
  const m = getMessage(id);
  if (!m || m.status !== 'queued') return m;
  if (m.expires_at && m.expires_at < db.now()) return setStatus(id, 'expired', {}, 'TTL elapsed before routing');
  const to = c.decrypt(m.to_enc);
  const tried = JSON.parse(m.tried_numbers);

  if (m.channel === 'whatsapp') { dispatchWhatsApp(m).catch(() => {}); return getMessage(id); }

  // Ownership loopback messages stay pinned to their (not yet active) paired SIM
  if (m.number_id) {
    const pinned = db.get().prepare('SELECT status FROM numbers WHERE id = ?').get(m.number_id);
    if (pinned?.status === 'paired') { logEvent(id, 'routed', 'pinned to pairing SIM'); return getMessage(id); }
  }
  const n = pickNumber(m.user_id, to, tried, m.number_id);
  if (n) {
    db.get().prepare('UPDATE messages SET number_id = ?, updated_at = ? WHERE id = ?').run(n.id, db.now(), id);
    logEvent(id, 'routed', `gateway ${n.phone_masked}`);
    const updated = getMessage(id);
    events.publish(m.user_id, 'message.status', publicMessage(updated));
    return updated;
  }
  if (m.channel === 'auto') {
    // No online SIM: fail over to the WhatsApp primary endpoint
    db.get().prepare("UPDATE messages SET channel = 'whatsapp', number_id = NULL WHERE id = ?").run(id);
    logEvent(id, 'routed', 'no SIM online, failover to WhatsApp');
    dispatchWhatsApp(getMessage(id)).catch(() => {});
    return getMessage(id);
  }
  db.get().prepare('UPDATE messages SET number_id = NULL, updated_at = ? WHERE id = ?').run(db.now(), id);
  logEvent(id, 'waiting', 'no SIM gateway online; held in queue');
  return getMessage(id);
}

function fail(id, error) {
  const m = getMessage(id);
  if (!m) return null;
  const tried = JSON.parse(m.tried_numbers);
  if (m.number_id && !tried.includes(m.number_id)) tried.push(m.number_id);
  const canRetry = m.attempts < config.maxSendAttempts && !(m.expires_at && m.expires_at < db.now());
  if (canRetry) {
    db.get().prepare("UPDATE messages SET status='queued', number_id=NULL, tried_numbers=?, error=?, updated_at=? WHERE id=?")
      .run(JSON.stringify(tried), error, db.now(), id);
    logEvent(id, 'retry', error);
    // auto channel: route() fails over to WhatsApp when no untried SIM is online
    return route(id);
  }
  return setStatus(id, 'failed', { error, tried_numbers: JSON.stringify(tried) }, error);
}

function createOutbound(userId, { to, body, channel = 'auto', verificationId = null, callbackUrl = null, numberId = null, ttl }) {
  const t = db.now();
  const id = c.id('msg');
  db.get().prepare(`
    INSERT INTO messages (id, user_id, direction, to_enc, to_index, to_masked, body_enc, channel, number_id,
      verification_id, status, callback_url, expires_at, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(id, userId, 'outbound', c.encrypt(to), c.blindIndex(to), c.maskPhone(to), c.encrypt(body),
    channel, numberId, verificationId, 'queued', callbackUrl,
    t + (ttl || config.messageTtlSeconds) * 1000, t, t);
  logEvent(id, 'queued', null);
  events.publish(userId, 'message.created', publicMessage(getMessage(id)));
  return route(id);
}

// Device pulls work. Also adopts unassigned queued SMS for its owner.
function claimForDevice(number, limit = 10) {
  return db.tx((d) => {
    const rows = d.prepare(`
      SELECT * FROM messages
      WHERE status = 'queued' AND direction = 'outbound' AND channel IN ('sms','auto')
        AND (number_id = ? OR (number_id IS NULL AND user_id = ? AND ? = 'active'))
        AND (expires_at IS NULL OR expires_at > ?)
      ORDER BY created_at LIMIT ?
    `).all(number.id, number.user_id, number.status, db.now(), limit);
    const out = [];
    for (const m of rows) {
      const tried = JSON.parse(m.tried_numbers);
      if (tried.includes(number.id)) continue;
      d.prepare('UPDATE messages SET number_id = ?, attempts = attempts + 1 WHERE id = ?').run(number.id, m.id);
      out.push({ id: m.id, to: c.decrypt(m.to_enc), body: c.decrypt(m.body_enc) });
    }
    return out;
  }).map((x) => { setStatus(x.id, 'dispatched', {}, `claimed by ${number.phone_masked}`); return x; });
}

// Background sweeper: timeouts, expiry, retention
function sweep() {
  const d = db.get();
  const t = db.now();
  const stuck = d.prepare("SELECT id FROM messages WHERE status = 'dispatched' AND channel != 'whatsapp' AND dispatched_at < ?")
    .all(t - config.dispatchTimeoutSeconds * 1000);
  for (const s of stuck) fail(s.id, 'device did not confirm send in time');
  const expired = d.prepare("SELECT id FROM messages WHERE status = 'queued' AND expires_at < ?").all(t);
  for (const e of expired) setStatus(e.id, 'expired', {}, 'TTL elapsed');
  // Re-route waiting messages (a device may have come online)
  const waiting = d.prepare("SELECT id FROM messages WHERE status='queued' AND number_id IS NULL AND channel IN ('sms','auto')").all();
  for (const w of waiting) route(w.id);
  d.prepare("UPDATE verifications SET status='expired', updated_at=? WHERE status='pending' AND expires_at < ?").run(t, t);
  // Retention: scrub message bodies and destination ciphertext after RETENTION_DAYS
  const cutoff = t - config.retentionDays * 86400000;
  d.prepare('UPDATE messages SET body_enc = NULL, to_enc = NULL, from_enc = NULL WHERE created_at < ? AND body_enc IS NOT NULL').run(cutoff);
  d.prepare('DELETE FROM sessions WHERE expires_at < ?').run(t);
}

module.exports = {
  createOutbound, route, setStatus, fail, claimForDevice, sweep, getMessage, publicMessage,
  pickNumber, TERMINAL,
};

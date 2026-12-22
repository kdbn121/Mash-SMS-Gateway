'use strict';
// End-to-end tests: registration, numbers, pairing, ownership, routing, failover, 2FA,
// WhatsApp endpoint, Twilio compatibility, webhooks, SSE, encryption at rest, access control.
// Credit: MASHWOOD CREATIONS
process.env.NODE_ENV = 'test';
process.env.DB_PATH = ':memory:';
process.env.RATE_AUTH_PER_MIN = '1000';
process.env.RATE_API_PER_MIN = '400';
process.env.DEVICE_ONLINE_SECONDS = '60';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { createApp } = require('../src/app');
const db = require('../src/db');
const router = require('../src/router');
const whatsapp = require('../src/whatsapp');
const { SimDevice } = require('../scripts/device-sim');

let server; let base; let hookServer; let hookUrl; const hooks = [];

class Client {
  constructor() { this.cookie = ''; this.csrf = ''; }
  async req(method, path, body, headers = {}) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: this.cookie, 'X-CSRF-Token': this.csrf, ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) this.cookie = sc.split(';')[0];
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    if (json && json.csrf) this.csrf = json.csrf;
    return { status: res.status, body: json, headers: res.headers };
  }
}

function api(key) {
  return async (method, path, body, form) => {
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${key.id}:${key.secret}`, 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      body: form ? new URLSearchParams(body).toString() : body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(25); }
  throw new Error('timed out');
}

const ctx = {};

test.before(async () => {
  db.open(':memory:');
  server = http.createServer(createApp()).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  hookServer = http.createServer((req, res) => {
    let b = ''; req.on('data', (d) => { b += d; });
    req.on('end', () => { hooks.push({ headers: req.headers, body: JSON.parse(b) }); res.end('ok'); });
  }).listen(0);
  hookUrl = `http://127.0.0.1:${hookServer.address().port}/hook`;
});

test.after(() => { server.closeAllConnections(); server.close(); hookServer.closeAllConnections(); hookServer.close(); db.close(); });

test('health endpoint reports WhatsApp primary endpoint', async () => {
  const r = await fetch(base + '/api/v1/status').then((x) => x.json());
  assert.equal(r.ok, true);
  assert.equal(r.whatsapp.sender, '+447xxxxxxxxx');
  assert.equal(r.whatsapp.mode, 'sandbox');
});

test('registration validates input and requires consent', async () => {
  const u = new Client();
  assert.equal((await u.req('POST', '/api/auth/register', { email: 'bad', password: 'x' })).status, 400);
  assert.equal((await u.req('POST', '/api/auth/register', { email: 'a@b.co', password: 'longpassword1' })).status, 400);
  const ok = await u.req('POST', '/api/auth/register', { email: 'owner@mash.test', password: 'Sup3rSecretPass', consent: true });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.user.role, 'admin', 'first user is admin');
  assert.equal((await u.req('POST', '/api/auth/register', { email: 'owner@mash.test', password: 'Sup3rSecretPass', consent: true })).status, 409);
  ctx.owner = u;
});

test('login, CSRF protection and lockout', async () => {
  const u = new Client();
  assert.equal((await u.req('POST', '/api/auth/login', { email: 'owner@mash.test', password: 'wrongwrong1' })).status, 401);
  const ok = await u.req('POST', '/api/auth/login', { email: 'owner@mash.test', password: 'Sup3rSecretPass' });
  assert.equal(ok.status, 200);
  const noCsrf = await fetch(base + '/api/numbers', { method: 'POST', headers: { Cookie: u.cookie, 'Content-Type': 'application/json' }, body: '{"phone":"+447xxxxxxxxx"}' });
  assert.equal(noCsrf.status, 403);
  assert.equal((await new Client().req('GET', '/api/me')).status, 401);

  const v = new Client();
  await v.req('POST', '/api/auth/register', { email: 'victim@mash.test', password: 'Sup3rSecretPass', consent: true });
  for (let i = 0; i < 5; i++) await v.req('POST', '/api/auth/login', { email: 'victim@mash.test', password: 'nope' });
  assert.equal((await v.req('POST', '/api/auth/login', { email: 'victim@mash.test', password: 'Sup3rSecretPass' })).status, 423);
});

test('WhatsApp primary endpoint is attached to every account', async () => {
  const r = await ctx.owner.req('GET', '/api/numbers');
  const wa = r.body.data.find((n) => n.system);
  assert.ok(wa);
  assert.equal(wa.channel, 'whatsapp');
  assert.equal(wa.phone.slice(-4), '7007');
});

test('number registration, encryption at rest and duplicate rejection', async () => {
  const u = ctx.owner;
  const bad = await u.req('POST', '/api/numbers', { phone: '12345' });
  assert.equal(bad.status, 400);
  const r = await u.req('POST', '/api/numbers', { phone: '07xxx xxxxxx', label: 'Pixel UK' });
  assert.equal(r.status, 201);
  assert.match(r.body.pairing_code, /^[A-Z2-9]{8}$/);
  assert.equal(r.body.number.status, 'pending');
  assert.equal(r.body.number.phone, '+44******0123');
  ctx.numA = { id: r.body.number.id, code: r.body.pairing_code, phone: '+447xxxxxxxxx' };
  assert.equal((await u.req('POST', '/api/numbers', { phone: '+447xxxxxxxxx' })).status, 409);

  const raw = db.get().prepare('SELECT * FROM numbers WHERE id = ?').get(ctx.numA.id);
  assert.ok(!JSON.stringify(raw).includes('7700900123'), 'plaintext number must not be stored');
  assert.match(raw.phone_enc, /^v1:/);
  const rev = await u.req('POST', `/api/numbers/${ctx.numA.id}/reveal`);
  assert.equal(rev.body.phone, '+447xxxxxxxxx');
});

test('device pairing and SIM ownership loopback activate the number', async () => {
  const dev = new SimDevice({ baseUrl: base });
  await assert.rejects(dev.pair('WRONGCODE'));
  await dev.pair(ctx.numA.code);
  await assert.rejects(new SimDevice({ baseUrl: base }).pair(ctx.numA.code), 'pairing code is single use');
  let n = (await ctx.owner.req('GET', '/api/numbers')).body.data.find((x) => x.id === ctx.numA.id);
  assert.equal(n.status, 'paired');
  await dev.tick({ ownNumber: ctx.numA.phone });
  n = (await ctx.owner.req('GET', '/api/numbers')).body.data.find((x) => x.id === ctx.numA.id);
  assert.equal(n.status, 'active');
  assert.equal(n.online, true);
  ctx.devA = dev;
});

test('API keys: creation, scopes and auth', async () => {
  const k = await ctx.owner.req('POST', '/api/keys', { name: 'backend' });
  assert.equal(k.status, 201);
  assert.ok(k.body.secret.startsWith('mash_sk_'));
  ctx.key = k.body;
  ctx.api = api(k.body);
  const ro = await ctx.owner.req('POST', '/api/keys', { name: 'readonly', scopes: ['messages:read'] });
  ctx.roApi = api(ro.body);
  assert.equal((await ctx.roApi('POST', '/api/v1/messages', { to: '+447xxxxxxxxx', body: 'x' })).status, 403);
  assert.equal((await api({ id: k.body.id, secret: 'nope' })('GET', '/api/v1/messages')).status, 401);
  const hashed = db.get().prepare('SELECT secret_hash FROM api_keys WHERE id = ?').get(k.body.id).secret_hash;
  assert.notEqual(hashed, k.body.secret);
});

test('SMS routing: queued to active SIM, dispatched, sent, delivered with event trail', async () => {
  await ctx.owner.req('PATCH', '/api/settings', { webhook_url: hookUrl });
  const s = await ctx.api('POST', '/api/v1/messages', { to: '+447xxxxxxxxx', body: 'Hello from MASH', channel: 'sms' });
  assert.equal(s.status, 201);
  assert.equal(s.body.status, 'queued');
  assert.equal(s.body.number_id, ctx.numA.id, 'routed to the only online SIM');
  await ctx.devA.tick();
  const m = await ctx.api('GET', `/api/v1/messages/${s.body.id}`);
  assert.equal(m.body.status, 'delivered');
  assert.deepEqual(m.body.events.map((e) => e.status), ['queued', 'routed', 'dispatched', 'sent', 'delivered']);
  assert.equal(ctx.devA.sent.at(-1).body, 'Hello from MASH');
  await until(() => hooks.find((h) => h.body.data.id === s.body.id && h.body.data.status === 'delivered'));
  const h = hooks.find((x) => x.body.data.id === s.body.id);
  const secret = (await ctx.owner.req('GET', '/api/me')).body.user.webhook_secret;
  const raw = JSON.stringify(h.body);
  const expect = crypto.createHmac('sha256', secret).update(`${h.headers['x-mash-timestamp']}.${raw}`).digest('hex');
  assert.equal(h.headers['x-mash-signature'], `sha256=${expect}`, 'webhook is HMAC signed');
  const rawMsg = db.get().prepare('SELECT body_enc, to_enc FROM messages WHERE id = ?').get(s.body.id);
  assert.ok(!rawMsg.body_enc.includes('Hello'), 'body encrypted at rest');
});

test('2FA verification over SIM: send code, wrong code, correct code, reuse blocked', async () => {
  const v = await ctx.api('POST', '/api/v1/verify', { to: '+447xxxxxxxxx', channel: 'sms', brand: 'Noyaxi' });
  assert.equal(v.status, 201);
  assert.equal(v.body.status, 'pending');
  const code = v.body._test_code;
  await ctx.devA.tick();
  const sms = ctx.devA.sent.at(-1);
  assert.equal(sms.to, '+447xxxxxxxxx');
  assert.ok(sms.body.includes(code) && sms.body.startsWith('Noyaxi:'));
  const wrong = await ctx.api('POST', '/api/v1/verify/check', { id: v.body.id, code: '000000' === code ? '111111' : '000000' });
  assert.equal(wrong.body.valid, false);
  assert.equal(wrong.body.status, 'pending');
  const ok = await ctx.api('POST', '/api/v1/verify/check', { to: '+447xxxxxxxxx', code });
  assert.equal(ok.body.valid, true);
  assert.equal(ok.body.status, 'approved');
  const again = await ctx.api('POST', '/api/v1/verify/check', { id: v.body.id, code });
  assert.equal(again.body.valid, false, 'approved code cannot be reused');
  const raw = db.get().prepare('SELECT code_hash FROM verifications WHERE id = ?').get(v.body.id);
  assert.notEqual(raw.code_hash, code);
});

test('2FA brute force protection: max attempts then locked', async () => {
  const v = await ctx.api('POST', '/api/v1/verify', { to: '+447xxxxxxxxx', channel: 'sms' });
  let last;
  for (let i = 0; i < 5; i++) last = await ctx.api('POST', '/api/v1/verify/check', { id: v.body.id, code: 'x' + i });
  assert.equal(last.body.status, 'max_attempts_reached');
  const real = await ctx.api('POST', '/api/v1/verify/check', { id: v.body.id, code: v.body._test_code });
  assert.equal(real.body.valid, false);
  await ctx.devA.tick();
});

test('2FA expiry', async () => {
  const v = await ctx.api('POST', '/api/v1/verify', { to: '+447xxxxxxxxx', channel: 'sms' });
  db.get().prepare('UPDATE verifications SET expires_at = ? WHERE id = ?').run(Date.now() - 1, v.body.id);
  const r = await ctx.api('POST', '/api/v1/verify/check', { id: v.body.id, code: v.body._test_code });
  assert.equal(r.body.status, 'expired');
  await ctx.devA.tick();
});

test('2FA per-number rate limit', async () => {
  let last;
  for (let i = 0; i < 6; i++) last = await ctx.api('POST', '/api/v1/verify', { to: '+447xxxxxxxxx', channel: 'whatsapp' });
  assert.equal(last.status, 429);
});

test('WhatsApp channel: verification delivered through +447xxxxxxxxx endpoint', async () => {
  const v = await ctx.api('POST', '/api/v1/verify', { to: '+447xxxxxxxxx', channel: 'whatsapp' });
  await until(async () => (await ctx.api('GET', `/api/v1/messages/${v.body.message_id}`)).body.status === 'sent');
  const out = whatsapp.sandboxOutbox.at(-1);
  assert.equal(out.to, '+447xxxxxxxxx');
  assert.ok(out.body.includes(v.body._test_code));
  const m = router.getMessage(v.body.message_id);
  // Delivery receipt from Meta webhook
  const wh = await fetch(base + '/webhooks/whatsapp', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: m.provider_ref, status: 'delivered' }] } }] }] }),
  });
  assert.equal(wh.status, 200);
  assert.equal(router.getMessage(m.id).status, 'delivered');
  const ok = await ctx.api('POST', '/api/v1/verify/check', { id: v.body.id, code: v.body._test_code });
  assert.equal(ok.body.status, 'approved');
  const challenge = await fetch(base + '/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=mash-verify&hub.challenge=42').then((x) => x.text());
  assert.equal(challenge, '42');
});

test('failover: SIM failure retries on second SIM; no SIM online falls back to WhatsApp', async () => {
  const r = await ctx.owner.req('POST', '/api/numbers', { phone: '+447xxxxxxxxx', label: 'Backup SIM' });
  const devB = new SimDevice({ baseUrl: base });
  await devB.pair(r.body.pairing_code);
  await devB.tick({ ownNumber: '+447xxxxxxxxx' });
  ctx.devB = devB;

  ctx.devA.failRate = 1; ctx.devB.failRate = 1;
  const s = await ctx.api('POST', '/api/v1/messages', { to: '+447xxxxxxxxx', body: 'failover test', channel: 'auto' });
  const first = s.body.number_id;
  const firstDev = first === ctx.numA.id ? ctx.devA : ctx.devB;
  const otherDev = firstDev === ctx.devA ? ctx.devB : ctx.devA;
  await firstDev.tick();
  let m = router.getMessage(s.body.id);
  assert.ok(m.number_id && m.number_id !== first, 'rerouted to the other SIM');
  await otherDev.tick();
  m = await until(() => { const x = router.getMessage(s.body.id); return x.channel === 'whatsapp' && x.status === 'sent' ? x : null; });
  assert.equal(m.attempts, 3);
  ctx.devA.failRate = 0; ctx.devB.failRate = 0;
});

test('sms-only message waits when no SIM online, then device picks it up', async () => {
  db.get().prepare("UPDATE numbers SET last_seen_at = 0 WHERE channel = 'sms'").run();
  const s = await ctx.api('POST', '/api/v1/messages', { to: '+447xxxxxxxxx', body: 'held', channel: 'sms' });
  assert.equal(s.body.number_id, null);
  await ctx.devB.tick();
  assert.equal(router.getMessage(s.body.id).status, 'delivered');
});

test('dispatch timeout triggers re-route via sweeper', async () => {
  await ctx.devA.heartbeat(); await ctx.devB.heartbeat();
  const s = await ctx.api('POST', '/api/v1/messages', { to: '+447xxxxxxxxx', body: 'timeout', channel: 'sms' });
  const dev = s.body.number_id === ctx.numA.id ? ctx.devA : ctx.devB;
  await dev.call('GET', '/api/v1/device/outbox'); // claim but never report
  db.get().prepare('UPDATE messages SET dispatched_at = 0 WHERE id = ?').run(s.body.id);
  router.sweep();
  const m = router.getMessage(s.body.id);
  assert.equal(m.status, 'queued');
  assert.notEqual(m.number_id, s.body.number_id);
  await (dev === ctx.devA ? ctx.devB : ctx.devA).tick();
  assert.equal(router.getMessage(s.body.id).status, 'delivered');
});

test('inbound SMS: OTP extracted, forwarded to webhook and to another registered number', async () => {
  const nums = (await ctx.owner.req('GET', '/api/numbers')).body.data;
  const b = nums.find((n) => n.label === 'Backup SIM');
  await ctx.owner.req('PATCH', `/api/numbers/${ctx.numA.id}`, { forward_to_number_id: b.id });
  const r = await ctx.devA.receive('+447xxxxxxxxx', 'Your Google verification code is 482913');
  assert.equal(r.forwarded.length, 2);
  const h = await until(() => hooks.find((x) => x.body.event === 'sms.inbound'));
  assert.equal(h.body.data.otp, '482913');
  assert.equal(h.body.data.from, '+447xxxxxxxxx');
  await ctx.devA.tick(); await ctx.devB.tick();
  const fwd = [...ctx.devA.sent, ...ctx.devB.sent].find((x) => x.to === '+447xxxxxxxxx' && x.body.startsWith('Fwd'));
  assert.ok(fwd, 'forwarded copy sent to the target number');
  assert.ok(fwd.body.includes('482913'));
});

test('Twilio-compatible Messages and Verify endpoints', async () => {
  const basic = 'Basic ' + Buffer.from(`${ctx.key.id}:${ctx.key.secret}`).toString('base64');
  const res = await fetch(`${base}/2010-04-01/Accounts/${ctx.key.id}/Messages.json`, {
    method: 'POST', headers: { Authorization: basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: '+447xxxxxxxxx', From: 'MASH', Body: 'twilio compat' }).toString(),
  });
  const j = await res.json();
  assert.equal(res.status, 201);
  assert.ok(j.sid.startsWith('msg_'));
  const v = await ctx.api('POST', '/v2/Services/VA1/Verifications', { To: '+447xxxxxxxxx', Channel: 'sms' }, true);
  assert.equal(v.body.status, 'pending');
  const chk = await ctx.api('POST', '/v2/Services/VA1/VerificationCheck', { To: '+447xxxxxxxxx', Code: v.body._test_code }, true);
  assert.equal(chk.body.status, 'approved');
  await ctx.devA.tick(); await ctx.devB.tick();
});

test('real-time SSE stream pushes delivery status', async () => {
  const ctrl = new AbortController();
  const res = await fetch(base + '/api/events', { headers: { Cookie: ctx.owner.cookie }, signal: ctrl.signal });
  const reader = res.body.getReader();
  let buf = '';
  const s = await ctx.api('POST', '/api/v1/messages', { to: '+447xxxxxxxxx', body: 'live', channel: 'sms' });
  await ctx.devA.tick(); await ctx.devB.tick();
  while (!buf.includes(`"id":"${s.body.id}"`) || !buf.includes('"status":"delivered"')) {
    const { value } = await reader.read();
    buf += Buffer.from(value).toString();
  }
  ctrl.abort();
  assert.ok(buf.includes('event: message.status'));
});

test('tenant isolation: other users cannot read messages or numbers', async () => {
  const other = new Client();
  await other.req('POST', '/api/auth/register', { email: 'other@mash.test', password: 'Sup3rSecretPass', consent: true });
  const k = await other.req('POST', '/api/keys', { name: 'x' });
  const oApi = api(k.body);
  const mine = (await ctx.api('GET', '/api/v1/messages')).body.data[0];
  assert.equal((await oApi('GET', `/api/v1/messages/${mine.id}`)).status, 404);
  assert.equal((await other.req('DELETE', `/api/numbers/${ctx.numA.id}`)).status, 404);
  assert.equal((await other.req('GET', '/api/admin/users')).status, 403);
  assert.equal((await ctx.owner.req('GET', '/api/admin/users')).status, 200);
  ctx.other = other;
});

test('analytics summarise delivery and verification', async () => {
  const a = (await ctx.owner.req('GET', '/api/analytics')).body;
  assert.ok(a.total > 5);
  assert.ok(a.delivered > 3);
  assert.ok(a.verification.approved >= 3);
  assert.ok(a.per_number.length >= 3);
});

test('API reliability: 100 concurrent sends all accepted and delivered', async () => {
  const sends = await Promise.all(Array.from({ length: 100 }, (_, i) =>
    ctx.api('POST', '/api/v1/messages', { to: `+4477009${String(10000 + i).slice(1)}`, body: `load ${i}`, channel: 'sms' })));
  assert.ok(sends.every((s) => s.status === 201), 'all accepted');
  for (let i = 0; i < 20; i++) { await ctx.devA.tick(); await ctx.devB.tick(); }
  const delivered = sends.filter((s) => router.getMessage(s.body.id).status === 'delivered').length;
  assert.equal(delivered, 100);
});

test('API rate limiting returns 429', async () => {
  const k = await ctx.other.req('POST', '/api/keys', { name: 'burst' });
  const a = api(k.body);
  const results = await Promise.all(Array.from({ length: 420 }, () => a('GET', '/api/v1/numbers')));
  assert.ok(results.some((r) => r.status === 429));
});

test('GDPR export and account deletion erase personal data', async () => {
  const ex = await ctx.other.req('GET', '/api/privacy/export');
  assert.equal(ex.status, 200);
  assert.ok(ex.body.numbers.length >= 1);
  assert.equal((await ctx.other.req('POST', '/api/privacy/delete-account', { password: 'wrong' })).status, 400);
  assert.equal((await ctx.other.req('POST', '/api/privacy/delete-account', { password: 'Sup3rSecretPass' })).status, 200);
  assert.equal(db.get().prepare("SELECT COUNT(*) n FROM users WHERE email='other@mash.test'").get().n, 0);
  assert.equal((await ctx.other.req('GET', '/api/me')).status, 401);
});

test('revoked API key stops working', async () => {
  await ctx.owner.req('DELETE', `/api/keys/${ctx.key.id}`);
  assert.equal((await ctx.api('GET', '/api/v1/messages')).status, 401);
});

test('static site and docs are served with security headers', async () => {
  for (const p of ['/', '/docs', '/privacy']) {
    const r = await fetch(base + p);
    assert.equal(r.status, 200, p);
    assert.ok(r.headers.get('content-security-policy'));
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
  }
});

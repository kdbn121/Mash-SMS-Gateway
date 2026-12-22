#!/usr/bin/env node
'use strict';
// SIM gateway device simulator. Implements the same protocol the Android companion app uses:
// pair -> heartbeat -> poll outbox -> "send" SMS -> report sent/delivered -> push inbound SMS.
// Usage: node scripts/device-sim.js --url http://localhost:8080 --code ABCD2345 [--fail-rate 0.1]
// Credit: MASHWOOD CREATIONS

class SimDevice {
  constructor({ baseUrl, failRate = 0, log = () => {} }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.failRate = failRate;
    this.log = log;
    this.token = null;
    this.phone = null;
    this.sent = [];
  }

  async call(method, path, body) {
    const res = await fetch(this.baseUrl + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `Device ${this.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(json.error || `HTTP ${res.status}`), { status: res.status, json });
    return json;
  }

  async pair(code) {
    const r = await this.call('POST', '/api/v1/device/pair', { code, device: { model: 'SimDevice', os: 'node', app: '1.0.0' } });
    this.token = r.device_token;
    this.numberId = r.number_id;
    this.log(`paired ${r.phone}`);
    return r;
  }

  heartbeat() { return this.call('POST', '/api/v1/device/heartbeat', { battery: 87, signal: 4 }); }

  // One poll cycle. Messages addressed to our own number loop back as inbound (SIM ownership proof).
  async tick({ ownNumber } = {}) {
    const { messages } = await this.call('GET', '/api/v1/device/outbox');
    for (const m of messages) {
      if (Math.random() < this.failRate) {
        await this.call('POST', `/api/v1/device/messages/${m.id}/status`, { status: 'failed', error: 'RESULT_ERROR_GENERIC_FAILURE' });
        this.log(`FAIL ${m.id}`);
        continue;
      }
      this.sent.push(m);
      await this.call('POST', `/api/v1/device/messages/${m.id}/status`, { status: 'sent' });
      await this.call('POST', `/api/v1/device/messages/${m.id}/status`, { status: 'delivered' });
      this.log(`SENT ${m.id} -> ${m.to}`);
      if (ownNumber && m.to === ownNumber) await this.receive(ownNumber, m.body);
    }
    return messages;
  }

  receive(from, body) { return this.call('POST', '/api/v1/device/inbound', { from, body, received_at: Date.now() }); }
}

module.exports = { SimDevice };

if (require.main === module) {
  const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > 0 ? process.argv[i + 1] : d; };
  const dev = new SimDevice({ baseUrl: arg('url', 'http://localhost:8080'), failRate: Number(arg('fail-rate', 0)), log: console.log });
  const own = arg('phone');
  (async () => {
    await dev.pair(arg('code'));
    setInterval(() => dev.heartbeat().catch((e) => console.error(e.message)), 30000);
    for (;;) {
      await dev.tick({ ownNumber: own }).catch((e) => console.error(e.message));
      await new Promise((r) => setTimeout(r, 3000));
    }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}

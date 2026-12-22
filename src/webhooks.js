'use strict';
// Signed outbound webhooks (status callbacks, inbound SMS forwarding). Credit: MASHWOOD CREATIONS
const crypto = require('node:crypto');
const net = require('node:net');
const config = require('./config');

function isSafeUrl(u) {
  let url;
  try { url = new URL(u); } catch { return false; }
  if (!['https:', 'http:'].includes(url.protocol)) return false;
  if (config.env === 'production') {
    if (url.protocol !== 'https:') return false;
    const h = url.hostname;
    if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return false;
    if (net.isIP(h)) {
      if (/^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(h)) return false;
      if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return false;
    }
  }
  return true;
}

async function deliver(url, secret, event, payload, attempt = 1) {
  if (!url || !isSafeUrl(url)) return { ok: false, error: 'unsafe or missing url' };
  const body = JSON.stringify({ event, data: payload, sent_at: new Date().toISOString() });
  const ts = Math.floor(Date.now() / 1000).toString();
  const sig = crypto.createHmac('sha256', secret || 'unsigned').update(`${ts}.${body}`).digest('hex');
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'MASH-SMS-GATEAWAY/1.0',
        'X-Mash-Timestamp': ts,
        'X-Mash-Signature': `sha256=${sig}`,
        'X-Mash-Event': event,
      },
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(8000),
    });
    if (res.status >= 500 && attempt < 3) throw new Error(`HTTP ${res.status}`);
    return { ok: res.ok, status: res.status };
  } catch (e) {
    if (attempt < 3) {
      await new Promise((r) => setTimeout(r, 500 * 2 ** attempt));
      return deliver(url, secret, event, payload, attempt + 1);
    }
    return { ok: false, error: e.message };
  }
}

function fire(url, secret, event, payload) {
  // Fire and forget; never blocks the request path
  deliver(url, secret, event, payload).catch(() => {});
}

module.exports = { deliver, fire, isSafeUrl };

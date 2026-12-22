'use strict';
// WhatsApp primary operational endpoint via the official Meta WhatsApp Business Cloud API.
// When WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_TOKEN are not set, runs in SANDBOX mode:
// messages are accepted and marked sent locally so flows can be tested end to end.
// Credit: MASHWOOD CREATIONS
const crypto = require('node:crypto');
const config = require('./config');

const sandboxOutbox = []; // inspected by tests and the admin view in sandbox mode

function status() {
  return {
    sender: config.whatsapp.sender,
    mode: config.whatsapp.live ? 'live' : 'sandbox',
    otpTemplate: config.whatsapp.templateName || null,
  };
}

async function send({ to, body, code }) {
  const toDigits = to.replace(/^\+/, '');
  if (!config.whatsapp.live) {
    const ref = 'wamid.SANDBOX.' + crypto.randomBytes(8).toString('hex');
    sandboxOutbox.push({ ref, to, body, at: Date.now() });
    if (sandboxOutbox.length > 500) sandboxOutbox.shift();
    return { ok: true, ref, sandbox: true };
  }
  // Business-initiated OTPs outside a 24h window must use an approved AUTHENTICATION template.
  const payload = config.whatsapp.templateName && code
    ? {
        messaging_product: 'whatsapp', to: toDigits, type: 'template',
        template: {
          name: config.whatsapp.templateName,
          language: { code: config.whatsapp.templateLang },
          components: [
            { type: 'body', parameters: [{ type: 'text', text: code }] },
            { type: 'button', sub_type: 'url', index: '0', parameters: [{ type: 'text', text: code }] },
          ],
        },
      }
    : { messaging_product: 'whatsapp', to: toDigits, type: 'text', text: { body } };

  const res = await fetch(`${config.whatsapp.apiBase}/${config.whatsapp.phoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.whatsapp.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) return { ok: false, error: json?.error?.message || `HTTP ${res.status}` };
  return { ok: true, ref: json?.messages?.[0]?.id };
}

function verifySignature(rawBody, header) {
  if (!config.whatsapp.appSecret) return !config.whatsapp.live; // sandbox accepts unsigned
  if (!header || !header.startsWith('sha256=')) return false;
  const mac = crypto.createHmac('sha256', config.whatsapp.appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(mac);
  const b = Buffer.from(header.slice(7));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Map Meta status names to gateway statuses
const STATUS_MAP = { sent: 'sent', delivered: 'delivered', read: 'delivered', failed: 'failed' };

module.exports = { send, status, verifySignature, STATUS_MAP, sandboxOutbox };

'use strict';
// MASH-SMS-GATEAWAY configuration. All secrets come from environment variables.
// Credit: MASHWOOD CREATIONS
const crypto = require('node:crypto');

function need(name, fallbackDev) {
  const v = process.env[name];
  if (v) return v;
  if (process.env.NODE_ENV === 'production') {
    throw new Error(`Missing required env var ${name}`);
  }
  return fallbackDev;
}

// In dev/test a random key is generated per process unless provided.
const devKey = crypto.randomBytes(32).toString('hex');

const config = {
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 8080),
  publicUrl: process.env.PUBLIC_URL || 'http://localhost:8080',
  dbPath: process.env.DB_PATH || './data/mash-sms.db',
  // 32-byte hex key for AES-256-GCM encryption of phone numbers and message bodies
  dataKey: need('DATA_ENCRYPTION_KEY', devKey),
  // HMAC key for blind indexes (lookup of phone numbers without decrypting)
  indexKey: need('INDEX_HMAC_KEY', devKey.split('').reverse().join('')),
  sessionSecret: need('SESSION_SECRET', devKey),
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS || 12),
  // Verification (2FA) settings
  otpLength: Number(process.env.OTP_LENGTH || 6),
  otpTtlSeconds: Number(process.env.OTP_TTL_SECONDS || 600),
  otpMaxAttempts: Number(process.env.OTP_MAX_ATTEMPTS || 5),
  // Routing
  deviceOnlineSeconds: Number(process.env.DEVICE_ONLINE_SECONDS || 90),
  maxSendAttempts: Number(process.env.MAX_SEND_ATTEMPTS || 3),
  dispatchTimeoutSeconds: Number(process.env.DISPATCH_TIMEOUT_SECONDS || 120),
  messageTtlSeconds: Number(process.env.MESSAGE_TTL_SECONDS || 900),
  // Data retention (GDPR / UK GDPR data minimisation)
  retentionDays: Number(process.env.RETENTION_DAYS || 30),
  // WhatsApp primary operational endpoint (Meta WhatsApp Business Cloud API)
  whatsapp: {
    sender: process.env.WHATSAPP_SENDER || '+447xxxxxxxxx',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    token: process.env.WHATSAPP_TOKEN || '',
    appSecret: process.env.WHATSAPP_APP_SECRET || '',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || 'mash-verify',
    templateName: process.env.WHATSAPP_OTP_TEMPLATE || '',
    templateLang: process.env.WHATSAPP_TEMPLATE_LANG || 'en_GB',
    apiBase: process.env.WHATSAPP_API_BASE || 'https://graph.facebook.com/v21.0',
  },
  rateLimit: {
    apiPerMinute: Number(process.env.RATE_API_PER_MIN || 120),
    authPerMinute: Number(process.env.RATE_AUTH_PER_MIN || 10),
    verifyPerNumberPerHour: Number(process.env.RATE_VERIFY_PER_NUMBER_HOUR || 5),
  },
};

config.whatsapp.live = Boolean(config.whatsapp.phoneNumberId && config.whatsapp.token);

module.exports = config;

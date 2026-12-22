'use strict';
// Encryption at rest (AES-256-GCM), blind indexes (HMAC-SHA256), password hashing (scrypt),
// token generation. Credit: MASHWOOD CREATIONS
const crypto = require('node:crypto');
const config = require('./config');

function keyFrom(material) {
  // Accept 64-char hex or any string (derived with SHA-256)
  if (/^[0-9a-f]{64}$/i.test(material)) return Buffer.from(material, 'hex');
  return crypto.createHash('sha256').update(material).digest();
}

const DATA_KEY = keyFrom(config.dataKey);
const INDEX_KEY = keyFrom(config.indexKey);
const SESSION_KEY = keyFrom(config.sessionSecret);

function encrypt(plain) {
  if (plain === null || plain === undefined) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', DATA_KEY, iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return 'v1:' + Buffer.concat([iv, tag, enc]).toString('base64');
}

function decrypt(blob) {
  if (!blob) return null;
  if (!blob.startsWith('v1:')) throw new Error('Unknown ciphertext version');
  const raw = Buffer.from(blob.slice(3), 'base64');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const d = crypto.createDecipheriv('aes-256-gcm', DATA_KEY, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}

function blindIndex(value) {
  return crypto.createHmac('sha256', INDEX_KEY).update(String(value)).digest('hex');
}

function sha256(v) {
  return crypto.createHash('sha256').update(String(v)).digest('hex');
}

function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

function verifyPassword(pw, stored) {
  const [alg, saltHex, hashHex] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const hash = crypto.scryptSync(pw, Buffer.from(saltHex, 'hex'), 64, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(hash, Buffer.from(hashHex, 'hex'));
}

function token(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function id(prefix) {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

function otp(length) {
  // Uniform numeric OTP using crypto.randomInt
  let s = '';
  for (let i = 0; i < length; i++) s += crypto.randomInt(0, 10);
  return s;
}

function sign(value) {
  const mac = crypto.createHmac('sha256', SESSION_KEY).update(value).digest('base64url');
  return `${value}.${mac}`;
}

function unsign(signed) {
  if (!signed || !signed.includes('.')) return null;
  const i = signed.lastIndexOf('.');
  const value = signed.slice(0, i);
  const expected = sign(value);
  const a = Buffer.from(expected);
  const b = Buffer.from(signed);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return value;
}

function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

function maskPhone(e164) {
  if (!e164) return '';
  return e164.slice(0, 3) + '*'.repeat(Math.max(0, e164.length - 7)) + e164.slice(-4);
}

module.exports = {
  encrypt, decrypt, blindIndex, sha256, hashPassword, verifyPassword,
  token, id, otp, sign, unsign, safeEqualHex, maskPhone,
};

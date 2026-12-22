'use strict';
// E.164 phone normalisation and validation. Credit: MASHWOOD CREATIONS

// Minimal country code table for routing preference (longest prefix wins)
const CC = ['1', '7', '20', '27', '30', '31', '32', '33', '34', '39', '41', '44', '49', '61', '81', '86', '91', '92', '353', '880', '971'];

function normalise(input, defaultCc = '44') {
  if (typeof input !== 'string' && typeof input !== 'number') return null;
  let s = String(input).trim().replace(/[\s\-().]/g, '');
  if (s.startsWith('00')) s = '+' + s.slice(2);
  if (s.startsWith('whatsapp:')) s = s.slice(9);
  if (/^0\d{9,10}$/.test(s)) s = '+' + defaultCc + s.slice(1); // national UK style
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return null;
  return s;
}

function countryPrefix(e164) {
  const d = e164.slice(1);
  let best = '';
  for (const c of CC) if (d.startsWith(c) && c.length > best.length) best = c;
  return best || d.slice(0, 2);
}

// UK mobile numbers are +44 7 followed by 9 digits (13 chars). Used for warnings only.
function ukMobileWarning(e164) {
  if (e164.startsWith('+44') && e164.length !== 13) {
    return 'UK numbers normally have 10 digits after +44 (e.g. +447xxxxxxxxx). Check this number.';
  }
  return null;
}

module.exports = { normalise, countryPrefix, ukMobileWarning };

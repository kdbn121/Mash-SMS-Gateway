'use strict';
// Express application factory. Credit: MASHWOOD CREATIONS
const path = require('node:path');
const express = require('express');
const config = require('./config');
const db = require('./db');
const router = require('./router');

function createApp() {
  db.get();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', process.env.TRUST_PROXY === '1' ? 1 : false);

  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    if (config.publicUrl.startsWith('https')) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    next();
  });

  app.use(express.json({ limit: '64kb', verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use(express.urlencoded({ extended: false, limit: '64kb' }));

  app.use(require('./routes/dashboard'));
  app.use(require('./routes/public-api'));

  app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], maxAge: config.env === 'production' ? '1h' : 0 }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));
  app.use((err, req, res, _next) => {
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON body' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'payload too large' });
    console.error(err);
    res.status(500).json({ error: 'internal_error' });
  });
  return app;
}

function startSweeper(ms = 5000) {
  const t = setInterval(() => { try { router.sweep(); } catch (e) { console.error('sweep', e); } }, ms);
  t.unref();
  return t;
}

module.exports = { createApp, startSweeper };

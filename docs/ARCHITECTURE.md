# Architecture

Credit: MASHWOOD CREATIONS

```
Client app / Twilio SDK --(API key)--> Express API --> Router --+--> SIM device outbox (Android gateway app)
Dashboard --(session + CSRF)--------> Express API             +--> WhatsApp Cloud API (+447xxxxxxxxx)
Android gateway --(device token)----> /api/v1/device/*  --> status reports, inbound SMS --> webhooks / forwarding
                                       |
                                  SQLite (node:sqlite), AES-256-GCM fields, HMAC blind indexes
                                       |
                                  SSE event bus --> live dashboard
```

| Module | Role |
|---|---|
| `src/config.js` | Environment configuration |
| `src/crypto.js` | AES-256-GCM, HMAC blind index, scrypt, tokens, OTP |
| `src/db.js` | Schema and transactions |
| `src/auth.js` | Sessions, CSRF, API keys, device tokens, rate limits, audit log |
| `src/router.js` | Routing, status machine, retries, failover, sweeper |
| `src/numbers.js` | Registration, pairing, SIM ownership loopback, inbound forwarding |
| `src/verify.js` | 2FA start and check |
| `src/whatsapp.js` | Meta Cloud API adapter, sandbox mode, webhook signature |
| `src/webhooks.js` | Signed outbound webhooks with retries and SSRF guard |
| `src/routes/dashboard.js` | Dashboard API, analytics, GDPR, admin, SSE |
| `src/routes/public-api.js` | REST API, device protocol, Twilio-compatible routes, WhatsApp webhook |

Full API reference: `/docs` on a running server (`public/docs.html`).

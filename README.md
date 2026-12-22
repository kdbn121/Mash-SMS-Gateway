# MASH-SMS-GATEAWAY

Self-hosted Twilio alternative. Your own SIM cards become SMS gateway endpoints, with the WhatsApp number **+447xxxxxxxxx** as the primary operational endpoint for 2-factor verification.

Credit: MASHWOOD CREATIONS

![CI](https://github.com/kdbn121/Mash-SMS-Gateway/actions/workflows/ci.yml/badge.svg)

## What is included

| Area | Implementation |
|---|---|
| Website | Landing page, dashboard (overview, numbers, messages, 2FA playground, API keys, settings, admin), API docs at `/docs`, privacy notice at `/privacy`. Responsive, no build step. |
| Auth | scrypt passwords, HttpOnly SameSite=Strict signed session cookie, CSRF token, lockout after 5 failed logins, first user becomes admin. |
| API keys | Scoped (`messages:send`, `messages:read`, `verify`, `numbers:read`, `numbers:write`), optional IP allowlist, stored hashed, revocable. |
| Number storage | AES-256-GCM encryption at rest, HMAC blind index for lookups, masked everywhere, full reveal is audit-logged. |
| SIM endpoints | Pairing code, then device token, then SIM ownership proven by loopback SMS before any traffic. |
| Routing | Country-aware, load-balanced across online SIMs, daily limits, retry on another SIM, dispatch timeout re-route, WhatsApp failover, TTL expiry. |
| 2FA Verify | Random codes stored as keyed hashes, 10 min expiry, 5 attempts, no replay, 5 per number per hour, earlier codes cancelled. |
| Inbound | SMS received on a SIM is stored encrypted, OTP auto-detected, forwarded to your webhook and/or another registered number. |
| Real-time | Server-Sent Events feed in the dashboard, per-message event trail, HMAC-signed webhooks with retries. |
| WhatsApp | Meta WhatsApp Business Cloud API adapter (text or approved OTP template), delivery receipts via signed webhook. Sandbox mode when unconfigured. |
| Twilio compatibility | `/2010-04-01/Accounts/{sid}/Messages.json` and `/v2/Services/{sid}/Verifications` + `VerificationCheck`. |
| Compliance | Consent at signup, data export, account erase (cascading), 30 day content retention scrub, audit log, security headers and CSP, SSRF guard on webhooks. |

## Run

Requires Node.js 22.5+ (uses the built-in `node:sqlite`, so no native builds). Only dependency: Express.

```bash
npm install
npm run gen-keys            # paste output into .env
cp .env.example .env        # fill values
npm start                   # http://localhost:8080
```

Docker:

```bash
docker build -t mash-sms .
docker run -d -p 8080:8080 --env-file .env -v mash-data:/app/data mash-sms
```

Put it behind HTTPS (Caddy, Nginx or a platform load balancer) and set `TRUST_PROXY=1`.

## Connect a phone

1. Dashboard, Numbers, register the SIM's number. A pairing code appears.
2. On the phone, run a gateway client that implements the device protocol (see `/docs#device`). `scripts/device-sim.js` is a working reference client:
   ```bash
   node scripts/device-sim.js --url https://sms.example.com --code ABCD2345 --phone +447xxxxxxxxx
   ```
3. The device texts itself an ownership code. When it receives it, the number turns **active** and starts carrying traffic.

## Test

```bash
npm test
```

26 end-to-end tests cover registration, login and lockout, CSRF, encryption at rest, pairing and ownership, API key scopes, SMS routing through to delivered, signed webhooks, 2FA success, brute force, expiry and rate limits, WhatsApp delivery and receipts, SIM failover to WhatsApp, queue hold, dispatch timeout re-route, inbound OTP forwarding, Twilio-compatible endpoints, SSE live status, tenant isolation, analytics, 100 concurrent sends, API rate limiting, GDPR export and deletion, key revocation and security headers.

## Going live checklist

- **WhatsApp:** check the number. `+447xxxxxxxxx` has 9 digits after +44; UK mobiles have 10 (`+447xxxxxxxxx`). Register the correct number in Meta Business Manager, then set `WHATSAPP_SENDER`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, and create an approved AUTHENTICATION template for OTPs.
- **Android app:** real SIM sending needs a phone-side client (SmsManager send and delivery intents, SMS receiver, foreground service polling the outbox). The protocol is fixed and documented; the Node simulator shows the exact calls.
- **Operator terms:** many UK consumer SIM plans prohibit application-to-person or bulk SMS. Use business plans and stay within the daily limits.
- **Scale:** rate limiting and SSE are in-process. For more than one instance, move rate limits to Redis and run the sweeper on a single node.
- **Backups:** back up `data/` and keep `DATA_ENCRYPTION_KEY` safe; without it, stored numbers cannot be decrypted.

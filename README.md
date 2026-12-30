# MASH-SMS-GATEAWAY

![Your SIM cards. Your gateway. Written in blue and orange glass](docs/media/hero.webp)

**Send texts and login codes through your own SIM cards.** A self-hosted Twilio alternative: your phones become the gateway, and WhatsApp steps in when they are off.

![CI](https://github.com/kdbn121/Mash-SMS-Gateway/actions/workflows/ci.yml/badge.svg)

<!-- film:start -->
## Watch it

https://github.com/user-attachments/assets/6868bded-e5a9-46b6-b44e-f46ab89a2d4d

Turn the sound on. 68 seconds. It is the real dashboard, used with invented numbers. [Download it in full size](https://github.com/kdbn121/Mash-SMS-Gateway/raw/main/docs/media/glass-film.mp4).

<!-- film:end -->

## See each part

| Add a SIM | Send a text |
|---|---|
| ![Typing a number, then the pairing code, then the phone goes live](docs/media/pair.webp) | ![Typing a text and watching it go from queued to delivered](docs/media/send.webp) |
| The phone types the code, texts itself to prove the SIM is yours, and goes live. | Queued, sent, delivered, live on screen. Click a text to see every step. |
| **Check a login code** | **Phones off? WhatsApp takes over** |
| ![A login code is typed in and approved](docs/media/verify.webp) | ![Both SIMs go offline and the next text leaves on WhatsApp](docs/media/failover.webp) |
| The code is random, stored only as a keyed hash, and works once. | No SIM online, so the same text leaves through the WhatsApp endpoint. |

## How a text finds its way

![Three glass signs on steel cables: SIM 1 goes first, SIM 2 steps in when it is off, WhatsApp carries the text when both are off](docs/media/route.webp)

## All of it on one screen

![The overview with traffic by day, delivery rate and live activity](docs/media/overview.webp)

The WhatsApp number **+447xxxxxxxxx** is the primary operational endpoint for 2-factor verification.

## What is included

![Six glass signs: dashboard, routing, login codes, inbox, live, moves over](docs/media/signs/inside.jpg)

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

**Download first:** [Node.js 22.5 or newer](https://nodejs.org). `npm install` gets the rest. For the Docker way: [Docker Desktop](https://www.docker.com/products/docker-desktop/).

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

![Three steps: register, pair, prove](docs/media/signs/connect.jpg)

1. Dashboard, Numbers, register the SIM's number. A pairing code appears.
2. On the phone, run a gateway client that implements the device protocol (see `/docs#device`). `scripts/device-sim.js` is a working reference client:
   ```bash
   node scripts/device-sim.js --url https://sms.example.com --code ABCD2345 --phone +447xxxxxxxxx
   ```
3. The device texts itself an ownership code. When it receives it, the number turns **active** and starts carrying traffic.

## Test

![Numbers, passwords, keys and records are locked. 26 tests](docs/media/signs/safe.jpg)

```bash
npm test
```

26 end-to-end tests cover registration, login and lockout, CSRF, encryption at rest, pairing and ownership, API key scopes, SMS routing through to delivered, signed webhooks, 2FA success, brute force, expiry and rate limits, WhatsApp delivery and receipts, SIM failover to WhatsApp, queue hold, dispatch timeout re-route, inbound OTP forwarding, Twilio-compatible endpoints, SSE live status, tenant isolation, analytics, 100 concurrent sends, API rate limiting, GDPR export and deletion, key revocation and security headers.

## Going live checklist

- **WhatsApp:** set your own sender number in `.env` (format `+447xxxxxxxxx`, 10 digits after +44). Register it in Meta Business Manager, then set `WHATSAPP_SENDER`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, and create an approved AUTHENTICATION template for OTPs.
- **Android app:** real SIM sending needs a phone-side client (SmsManager send and delivery intents, SMS receiver, foreground service polling the outbox). The protocol is fixed and documented; the Node simulator shows the exact calls.
- **Operator terms:** many UK consumer SIM plans prohibit application-to-person or bulk SMS. Use business plans and stay within the daily limits.
- **Scale:** rate limiting and SSE are in-process. For more than one instance, move rate limits to Redis and run the sweeper on a single node.
- **Backups:** back up `data/` and keep `DATA_ENCRYPTION_KEY` safe; without it, stored numbers cannot be decrypted.

## How the film is made

`demo/record.mjs` runs the real gateway, works it with a mouse and photographs every step. The glass film around it is made with the skill [`mash-tube-glass-effect-promo`](https://github.com/kdbn121/mash-mighty/tree/main/skills/mash-tube-glass-effect-promo) from [`demo/film.json`](demo/film.json).

## Licence

[MIT](LICENSE), copyright 2026 MASH (kdbn121). Free to use, change and share. Keep the copyright notice.

Credit: MASHWOOD CREATIONS

<!-- sign:start -->
![MASHWOOD CREATIONS, in fire coloured glass over broken blue glass](docs/media/signs/signature.jpg)

The glass film and signs on this page are made with [`mash-tube-glass-effect-promo`](https://github.com/kdbn121/mash-mighty/tree/main/skills/mash-tube-glass-effect-promo).
<!-- sign:end -->

# MASH-SMS-GATEAWAY

![A SIM card sending texts, with the words: your SIM cards, your SMS gateway](docs/media/hero.webp)

**Send texts and login codes through your own SIM cards.** A self-hosted Twilio alternative: your phones become the gateway, and WhatsApp steps in when they are off.

![CI](https://github.com/kdbn121/Mash-SMS-Gateway/actions/workflows/ci.yml/badge.svg)

<!-- space:start -->
## Step inside

https://github.com/user-attachments/assets/52968565-aa4d-47ca-ae8b-314ca82bd63b

Turn the sound on. 24 seconds. [Download it in full size](https://github.com/kdbn121/Mash-SMS-Gateway/raw/main/docs/media/space.mp4).

| | |
|---|---|
| ![A SIM card made of light turns in space](docs/media/space-1.webp) | ![Messages race in arcs around a globe](docs/media/space-2.webp) |
| **1. Your own SIM card**<br>Put the app on a phone you own. There is no gateway fee per message. | **2. Texts fly from your phone**<br>If one SIM is offline, the next one takes over. |
| ![The real message screen floats in space](docs/media/space-3.webp) | ![A six digit login code locks into place](docs/media/space-4.webp) |
| **3. Watch each one arrive**<br>Queued, sent, delivered: every step is on the dashboard. | **4. Login codes, sent by you**<br>Send a code and check it with two calls. |

The light shapes are drawn. The floating screen is the real one, with real clicks.

<!-- space:end -->

## Watch it

https://github.com/user-attachments/assets/e806ee04-7268-4ee8-83a4-fc8bbc6f1400

80 seconds, no sound. It is the real dashboard, used with invented numbers. [Download it in full size](https://github.com/kdbn121/Mash-SMS-Gateway/raw/main/docs/media/film.mp4).

## See each part

| Add a SIM | Send a text |
|---|---|
| ![Typing a number, then the pairing code, then the phone goes live](docs/media/pair.webp) | ![Typing a text and watching it go from queued to delivered](docs/media/send.webp) |
| The phone types the code, texts itself to prove the SIM is yours, and goes live. | Queued, sent, delivered, live on screen. Click a text to see every step. |
| **Check a login code** | **Phones off? WhatsApp takes over** |
| ![A login code is sent, arrives on a phone and is approved](docs/media/verify.webp) | ![Both SIMs go offline and the next text leaves on WhatsApp](docs/media/failover.webp) |
| The code is random, stored only as a keyed hash, and works once. | No SIM online, so the same text leaves through the WhatsApp endpoint. |

## How a text finds its way

![A text goes out on SIM 1. SIM 1 is switched off, so the next one uses SIM 2. SIM 2 is switched off too, so WhatsApp carries it](docs/media/route.webp)

## All of it on one screen

![The overview with traffic by day, delivery rate and live activity](docs/media/overview.webp)

The WhatsApp number **+447xxxxxxxxx** is the primary operational endpoint for 2-factor verification.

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

- **WhatsApp:** set your own sender number in `.env` (format `+447xxxxxxxxx`, 10 digits after +44). Register it in Meta Business Manager, then set `WHATSAPP_SENDER`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_TOKEN`, `WHATSAPP_APP_SECRET`, and create an approved AUTHENTICATION template for OTPs.
- **Android app:** real SIM sending needs a phone-side client (SmsManager send and delivery intents, SMS receiver, foreground service polling the outbox). The protocol is fixed and documented; the Node simulator shows the exact calls.
- **Operator terms:** many UK consumer SIM plans prohibit application-to-person or bulk SMS. Use business plans and stay within the daily limits.
- **Scale:** rate limiting and SSE are in-process. For more than one instance, move rate limits to Redis and run the sweeper on a single node.
- **Backups:** back up `data/` and keep `DATA_ENCRYPTION_KEY` safe; without it, stored numbers cannot be decrypted.

## How the film is made

`demo/record.mjs` runs the real gateway, works it with a mouse and photographs every step. `demo/scenes.js` holds the drawn parts.

Credit: MASHWOOD CREATIONS

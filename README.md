# Police

A B2B security layer that banks embed. It stops account takeover at the moments that matter (sending money, adding a payee, raising a limit) with two lines of defence:

1. **Prevent.** A context-bound OTP plus a device-signed intent at every commit point.
2. **Detect and divert.** When a request looks hostile, the attacker is silently moved onto a shadow ledger (nothing real moves), the real account is locked, and a signed indicator goes to a shared registry so a second bank blocks the same mule account.

Afterwards: a bank-run appeal screen lets a wrongly flagged payee be cleared, and the second bank allows it again immediately.

The client never learns whether its session is real, limited or shadow. It only gets a token and a `viewMode` of `full` or `masked`.

## Run

```bash
npm install
cp .env.example .env            # optional; DEMO_MODE=true gives safe demo defaults
npm run build                   # builds the React app into web/dist
DEMO_MODE=true npm start        # http://localhost:3000
```

| URL | What |
|---|---|
| `/wallet/` | Starry Wallet (the customer app; `/` redirects here) |
| `/console` | Police Console (admin token: `police-demo` in demo mode) |
| `/lab` | Attacker lab, split screen (only when `DEMO_MODE=true`) |

Dev with hot reload: `npm run dev:server` (port 3000) and `npm run dev:web` (port 5173, proxies `/api`).
Tests: `npm test`. Types: `npm run typecheck`. Attack scripts from the CLI: `SIM_BASE_URL=http://localhost:3000 npm run sim -- all`.

Env vars: `PORT`, `REGISTRY_SECRET`, `OTP_SECRET`, `DEMO_MODE`, `COOLING_SECONDS` (default 30), plus optional `ADMIN_TOKEN`, `DB_PATH` and `INDICATOR_DELAY_SECONDS` (default 60). Outside demo mode, unset secrets are random per boot (with a warning). The SQLite DB is in memory by default and re-seeded on every boot.

Demo logins (synthetic): `sara` (bankA, Rs. 250,000) and `bilal` (bankB), password `demo1234`. The attacker's mule account is `ACC-9981-MULE`.

## Demo walkthrough

See `docs/DEMO.md` for the 2-minute video script and the 5-minute pitch outline. Short version:

1. **Honest customer.** Open `/`, sign in as Sara (code appears in the SMS panel). Limited mode banner: balance masked, sending refused with "Verify this device to send money". Tap *Verify this device*; after the 30 s cooling period she can send. The confirmation screen shows exactly the fields her device signs; she approves, enters the OTP bound to that request, and the transfer executes.
2. **Open `/lab`.** Run **Scenario A**: stolen password and OTP, no device key. The attacker sees success; the console shows the diversion, the locked account, the shadow ledger entry, the published indicator, and bankB blocking the mule.
3. **Scenario A2** (the attacker follows the app's prompt and registers their own phone): Sara already has a verified phone, so the new one is held for approval. Adding a payee, self-approval and sending are all refused, Sara gets an SMS, and no money moves. **Scenario B1** (payee swapped after signing): honest 403, `payload_mismatch`. **Scenario B2** (a bot test-sends to every saved payee): the payee list carries no marker, one entry is a decoy, and touching it gives `honey_touch`.
4. **Appeal.** In the customer app switch to bankB, enroll Bilal's device, send to "Quick Loans Agent" (the mule): blocked with an appeal button. File the appeal, press *Clear* in the console, send again: allowed.
5. *Reset demo data* in the lab (and *Unlock* in the console) to run it again.

## How it decides

Signals. Hard: `otp_context_mismatch`, `replay`, `sig_invalid`, `payload_mismatch`, `honey_touch`. Soft: `new_device`, `network_change` (simulated by an `X-Demo-IP` header), `fast_commit` (under 20 s after login).

| Situation | Outcome |
|---|---|
| Trusted device and valid signature, no hard signal | Real execution |
| Unproven device, no hard signal | Limited mode (masked, transfers refused) |
| Exactly one hard signal, nothing else | Honest 403 and an alert, no diversion |
| Hard signal plus any second signal, on an unproven session or invalid signature | Shadow diversion |

Adding a device:

| Situation | Outcome |
|---|---|
| Customer has no trusted device | New device waits out the cooling period; customer is texted and can remove it from the app while it waits |
| Customer already has a trusted device | New device is held (`pending_approval`) and never becomes trusted by waiting; the existing phone must sign an approval record that shows the new device's id and key; customer is texted |
| Removing a device from a password session | Allowed only for a waiting device. A trusted device cannot be evicted by someone who only has the password |

The payee list has no decoy marker. A session on a trusted device is never sent the decoy; an unverified session gets it as an ordinary entry (same fields, not first). The wallet shows no payee list at all while a device is unverified.

If the verifier throws, Police degrades: transfers up to Rs. 5,000 are held for review (no money moves), anything larger or any other change is refused. It never fails open.

## Starry Wallet (`/wallet`)

A mobile wallet that talks to the real backend, with three states: sign in (password, then the code, in one card), home (balance, payees, recent activity) and a two-step send sheet. Limited mode, success and errors are inline. Run the backend and the wallet in two terminals:

```bash
npm start              # backend on :3000 (needs DEMO_MODE=true in .env for the demo panel and skip-wait)
npm run dev:wallet     # wallet on http://localhost:5174 (proxies /api to :3000; set WALLET_API to change)
```

- Sending requires a verified phone: tap *Verify this phone*, wait out the cooling period (or *Skip wait (demo only)*), then every payment is signed on the phone and approved with a code bound to that exact payment.
- The SMS code appears as a phone-style notification (from the simulated inbox); *Use code* fills it in.
- The wallet never shows shadow-ledger or session-class information. The bank's side of the story is on `/lab` (bank panel) and `/console`.
- `wallet/src/client.ts` holds every API call; `wallet/__tests__` runs that exact flow against the real server.

### Install the wallet on a phone (PWA)

`npm run build` builds both apps, and the backend serves the wallet at **`/wallet/`**. After deploying (HTTPS is required), open `https://YOUR-APP.onrender.com/wallet/` on a phone and choose **Add to Home Screen** (Chrome: menu → *Install app*; Safari: Share → *Add to Home Screen*). It opens full screen with the Starry icon.

- HTTPS is mandatory: browsers disable WebCrypto (the device key) on plain `http://` pages except `localhost`. The wallet shows a warning if it is opened insecurely.
- The service worker only caches the app shell. It never caches `/api`, so codes, balances and tokens always come from the server.
- The device key lives in the browser's storage on that phone. Clearing site data removes it, and the phone has to be verified again.

## When Police is wrong (recovery paths)

The recovery paths below are implemented and tested in the API. The redesigned Console shows only **Unlock** and appeal **Clear**; the rest are API-only (`/api/admin/...`) until their UI is restored (see the `ui-polish` branch for the earlier panels).

- **Held payments.** If the verifier fails, payments up to Rs. 5,000 are held and no money moves. `POST /api/admin/held/:id/release` applies the real transfer (refused if the account is locked or the payee is flagged); `.../reject` does not move money.
- **Review a diverted session.** In *Cases*, after staff confirm the customer's identity out of band: **Customer verified** unlocks the account and clears the indicators; **…and replay transfers** also sends the shadow transfers for real and keeps payees added in that session; **Confirm fraud** keeps the indicator and the lock. Either way the diverted session ends, and a case can only be reviewed once.
- **"Why is my account on hold?"** A customer who hits the hold message can open this screen and send a request to staff (*Customer hold requests* in the console). The wording never mentions decoys or shadow sessions.
- **Delayed indicators.** If the payee in a diverted request was already saved by the customer, the indicator is held back for `INDICATOR_DELAY_SECONDS` before other banks see it, so one odd session cannot instantly blacklist a real contact. New payees are flagged immediately.
- **Honey control and trusted devices.** A trusted device that touches the hidden control gets an honest 403, not a diversion. Trusted devices are not sent the decoy payee at all.

## Layout

`/server` API, verifier (`intent.ts`), OTP binding (`otp.ts`), router (`router.ts`), registry, shadow ledger. `/web` customer app, admin console, attacker lab. `/sim` attack scripts (also what `/lab` runs). `/docs` demo script. Tests in `server/__tests__`.

## Dependencies and disclosures

All application code was written for this project. External libraries:

- Runtime: `express`, `better-sqlite3` (optional; falls back to Node's built-in `node:sqlite`), `react`, `react-dom`, `tsx` (runs TypeScript on the server).
- Font: `@fontsource-variable/inter` (Inter Variable, SIL Open Font License 1.1). Only the Latin file is used. `npm run build` copies it to `public/fonts/` so it is self-hosted, preloaded and precached; no font CDN is contacted. On Apple devices the system font (San Francisco) is used and nothing is bundled for it.
- Build and test: `typescript`, `vite`, `@vitejs/plugin-react`, `vitest`, and the `@types/*` packages.
- Crypto is standard only: WebCrypto in the browser (ECDSA P-256, SHA-256), Node `crypto` on the server (signature verification with `dsaEncoding: 'ieee-p1363'`, HMAC-SHA256, scrypt, `randomInt`). No custom crypto.
- Synthetic data only. No external API calls. The `/sim` scripts only call the base URL they are given (`SIM_BASE_URL`, default localhost), which is this app's own API. No scanning or network tooling.
- Platform: Node 20+.

## Limits (stated plainly)

- Secure-hardware key storage is **simulated**. The key is a non-extractable WebCrypto key in IndexedDB, not a Secure Enclave, StrongBox or hardware token.
- Malware that controls the signing screen can still obtain a **genuine signature** on what the user sees. Police ties the signature to the displayed fields; it cannot tell that the user was deceived about them.
- Customers who **knowingly approve** a scam are only partly covered. Context binding and the cooling period help, but a customer who is coached into signing a real intent will pass the verifier.
- **Recovery is manual.** Reviewing a case relies on staff verifying the customer out of band; the prototype does not model that check, a password reset after confirmed fraud, or customer notification.
- **SMS is simulated.** The inbox endpoint (`/api/sms/:username`) exists only to make the demo visible: it returns 404 unless `DEMO_MODE=true`, and would not exist in production. Network-change detection is simulated with a header, and there is no login rate limiting beyond OTP attempt caps.
- **First device wins.** If the customer has never enrolled a phone, an attacker with the password and login code can enrol first. The defences are the cooling period (30 s in the demo; days in production), the SMS to the customer and the in-app removal button. Real deployments should bind the first device at onboarding, not at login.
- **Diversion can be used to lock someone out.** Anyone with the password who trips a hard signal locks the real account until staff review it. Review is manual.
- **The shared registry is not private from its members.** Indicators are HMACs of account numbers under one shared secret, so any member bank can test guesses and sign indicators. A real network needs per-bank keys, signed submissions and a quorum or review before an indicator blocks anyone.
- **The decoy only catches scripts that probe saved payees.** A human attacker on an unverified session is refused everywhere and never has to touch it.
- **Demo deployment is public.** The admin token and demo endpoints are open on the demo URL by design.
- **Legal questions need counsel**: serving decoy (shadow) sessions to suspected attackers, and sharing cross-bank flags (even as HMACs), raise liability, privacy and data-protection issues that this prototype does not resolve.

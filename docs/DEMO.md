# Demo script

Setup: `DEMO_MODE=true npm start`. Open `/` in a narrow window (customer app + SMS panel) and `/lab` in a second one. Click **Reset demo data** first.

## 2-minute video

- **0:00 Hook (10 s).** "Passwords and SMS codes get phished. Police assumes that, and makes the stolen credentials useless."
- **0:10 Honest customer (35 s).** `/`: Sara signs in, Limited mode, Verify this device, wait out the cooling period, send Rs. 5,000 to Ali. Point at the plain-language screen: "these are the exact fields her phone signs, and the OTP only works for this one payment."
- **0:45 Attack A (45 s).** `/lab`: run Scenario A. Narrate the left side ("attacker has the password and the SMS code, no device key, gets a success screen") then the right side (diversion alert, shadow ledger, account locked, Rs. saved counter).
- **1:30 Second bank (20 s).** Same run: bankB blocks the mule account from the shared registry.
- **1:50 Close (10 s).** "Bank-embeddable, nothing for the customer to learn."

## 5-minute live pitch

1. Problem (45 s): account takeover and mule accounts; authorised-push and OTP-phishing scams in Pakistan's digital banking.
2. Line 1, prevent (60 s): context-bound OTP + device-signed intent. Live: B1 swapped payee, honest 403.
3. Line 2, detect and divert (75 s): Scenario A live, then A2 (the attacker enrols their own phone: held, Sara texted), then B2 honey bot (no marker on the decoy).
4. Network effect (45 s): indicator registry, bankB block, then the appeal: file in the app, Clear in the console, bankB allows immediately.
5. Honest limits (45 s): simulated hardware keys, malware at the signing screen, coached victims, legal review needed for decoy sessions and shared flags.
6. Ask (30 s): pilot with one bank sandbox.

## Reset between runs

Lab: *Reset demo data*. If you only ran Scenario A, press *Unlock* on Sara in the console.

## Bonus: "what if the attacker just verifies the device?" (30 s, likely Q&A)

Run **Scenario A2** in the lab. If Sara already has a verified phone, a second device never becomes trusted by waiting: her phone has to sign for it, and she is texted. Be upfront about the case where she has no verified phone yet (see Limits: first device wins).

## Bonus: "what if you're wrong?" (30 s, good for Q&A)

After Scenario A, in the console: *Cases* → **Customer verified: unlock + clear** (or **…and replay transfers**). The account unlocks, the indicator clears, and bankB would allow the payee again. For a payment held by a verifier failure, use *Held payments* → Release or Reject.

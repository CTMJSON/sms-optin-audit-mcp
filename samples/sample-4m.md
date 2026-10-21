# SMS Opt-In Audit — NOT READY

**🔴 NOT READY** · 2 blockers · 2 review items

| | |
|---|---|
| **URL** | https://4mdentalimplants.com/ |
| **Brand** | 4M Dental Implant Center |
| **Use case** | MARKETING |
| **Audited** | 2026-10-21T14:16:06.577Z |
| **Registry** | v1.0.0 (verified 2026-10-21) |

## Coverage

| Page | HTTP | Forms | Phone inputs | SMS controls |
|---|---|---|---|---|
| https://4mdentalimplants.com/ | 200 | 1 | 1 | 1 |
| https://4mdentalimplants.com/privacy-policy/ | 200 | 0 | 0 | 0 |
| https://4mdentalimplants.com/terms-of-use/ | 200 | 0 | 0 | 0 |

**Checks:** 8 passed · 5 findings · 1 unknown · 4 not applicable

**Limitations**
- https://4mdentalimplants.com/: Page contains iframes; content inside them was not rendered. Treat related checks as unknown.
- https://4mdentalimplants.com/privacy-policy/: Page contains iframes; content inside them was not rendered. Treat related checks as unknown.
- https://4mdentalimplants.com/terms-of-use/: Page contains iframes; content inside them was not rendered. Treat related checks as unknown.

## Findings

### 1. WARN — SMS consent control on the live site

SMS consent appears mandatory

**Twilio code:** `30931`

- Consent has aria-required="true" (and often a visible asterisk) but no `required` attribute. Not a deterministic rejection; a human reviewer may read it as mandatory.
  - Evidence: https://4mdentalimplants.com/ (`input_2_7_1`)

### 2. FAIL — Privacy policy sharing language

Privacy policy conflicts with 10DLC non-sharing requirements

**Twilio code:** `30932` · `30908`

- Policy permits sharing with affiliates/marketing partners and has no explicit carve-out.
- Conflicting sharing language present. A compliant paragraph alone does not cure it without 'notwithstanding any other provision' language.
  - Evidence: https://4mdentalimplants.com/privacy-policy/ (`privacy-text`)
  - Evidence: https://4mdentalimplants.com/privacy-policy/

### 3. FAIL — Terms: carrier non-liability clause

Terms omit the carrier non-liability clause

**Twilio code:** `30563`

- No carrier non-liability clause (carriers not liable for delayed/undelivered messages).
  - Evidence: https://4mdentalimplants.com/terms-of-use/ (`terms-text`)

### 4. WARN — Registration: description and sample messages

Campaign description or sample messages are incomplete

**Twilio code:** no external code

- Campaign description and sample messages are both blank.

## Passed

| Check | Result |
|---|---|
| LINK-POLICIES Privacy Policy and Terms links resolve and are reachable | ✅ Privacy HTTP 200, Terms HTTP 200 |
| 30907 Campaign vetting rejection - Website URL Validation Issue | ✅ Page identifies "4M Dental Implant Center". No 30907 condition observed. |
| OPTIN-ABSENT No SMS opt-in control on the audited URL (local rule) | ✅ Phone input and SMS consent control both present and visible. |
| 30925 Campaign rejected: Opt-in must be unchecked by default; active consent required | ✅ SMS consent is unchecked at rest, including after hydration. |
| 30508 Toll Free verification rejection - Pre-selected opt-in checkbox is not allowed | ✅ Toll-free variant of the same pre-selection check. |
| 30923 Campaign rejected: Message consent cannot be required for service use | ✅ Submission is not blocked on consent. |
| 30556 SMS consent is bundled with other communication channels | ✅ Consent label is SMS-specific, not bundled with other channels. |
| 30924 Campaign rejected: Missing or non-compliant consent agreement language in opt-in flow | ✅ All four Twilio-documented elements present: message type, frequency, rates, opt-out. |

## Unknown — needs your input

These are **not** passes. Nothing was concluded.

- **30909** Campaign rejected: Message Flow or Call to Action incomplete/unverified — No message_flow supplied. This rule reads the registration field, not the crawled site.

## What to do

1. Add one dedicated SMS consent checkbox, unchecked by default.
2. Do not add the `required` attribute; users must submit without opting in.
3. Keep SMS consent separate from Terms/Privacy acceptance and from email/voice.
4. Put all four disclosures directly in the label: message type, frequency, "message and data rates may apply", and "Reply STOP".
5. Add, near the top of the policy: "Notwithstanding any other provision of this Privacy Policy, no mobile information or SMS opt-in data will be shared with third parties or affiliates for marketing or promotional purposes."
6. Revise or scope any general clause that permits sharing with advertisers, marketing partners, or affiliated companies.
7. State message frequency and include the "message and data rates may apply" line.
8. Add: "Carriers are not liable for delayed or undelivered messages."
9. Provide at least two sample messages that name the brand and include STOP.
10. Wrap template variables in [brackets].
11. Make samples match the declared use case.

---

_Findings are grouped by root cause: several Twilio codes can describe one gap, and fixing that gap clears all of them. Unknown items are never counted as passes. No carrier approval is guaranteed._
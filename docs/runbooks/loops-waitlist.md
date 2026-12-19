# Loops waitlist delivery

Owner decision, 2026-12-19: landing forms write waitlist leads to Loops. Each client has its own Loops
team (audience). reVerse leads go only to the separate "reVerse" Loops team, never to the GxG audience.
Nothing is sent and no email is sent until the owner says yes separately: the forms stay in demo mode
(`data/settings.json` → `demoMode: true`, packaged as `lib/runtime.json`), and the reVerse config below is
left empty on purpose.

## How it works

- `api/subscribe` (`src/subscribe.mjs`) validates the lead, returns `503 demo_mode` in demo mode, then
  picks delivery from the client's `profile.json` → `leadDelivery`:
  - `kind: "loops"` → `src/loops.mjs` `deliverToLoops`;
  - absent or `kind: "webhook"` → the existing `LEAD_WEBHOOK_URL` path, unchanged.
- One request per lead: `PUT https://app.loops.so/api/v1/contacts/update` (upsert by email, so a
  repeat sign-up updates the same contact). 8 s timeout, `redirect: "error"`, no retries.
  - `subscribed` is never sent. Loops subscribes new contacts by default; sending it would re-subscribe
    people who unsubscribed. No transactional or campaign send is called.
  - Loops `429`/`5xx` → `502 delivery_failed`; `4xx` or `success: false` → `502 delivery_failed`;
    missing key, list or consent version → `503 receiver_not_configured` before any request.
    Errors carry only a code, never the key or the Loops response text.
  - The baseline Loops rate limit is 10 requests/second per team; a 429 shows the visitor an error
    instead of retrying.
- On success the API answers `{ ok: true, saved: "loops" }` and the page sends a separate PostHog/GA
  event `lead_saved` (version, campaign, variant_id, source, safe UTM; never the email). It is sent only
  after the visitor accepted analytics, like every other event.

## Audience separation (enforced in code)

- `leadDelivery.apiKeyEnv` must be a client-specific `LOOPS_API_KEY_<CLIENT>` name. A shared
  `LOOPS_API_KEY` is rejected, and the adapter reads only the client's own variable — there is no fallback.
- `leadDelivery.client` must equal the profile id.
- `npm run check` fails when two client profiles name the same key variable or list variable.
- A build packages only its own client's `leadDelivery` into `lib/runtime.json`.

## Contact fields written

Default fields: `email`, `source` (`landing:<version>@<host>`), `userGroup`, `mailingLists: {<list id>: true}`.

Custom properties — **create them in the Loops team (Audience → contact properties) before switching on**,
otherwise Loops rejects the request:

| Property | Type | Value |
| --- | --- | --- |
| `waitlistConsent` | boolean | `true` |
| `waitlistConsentAt` | date | ISO time of the submit |
| `waitlistConsentVersion` | string | `leadDelivery.consentTextVersion` |
| `landingVersion` | string | landing version code |
| `landingCampaign` | string | campaign of that version |
| `landingForm` | string | `hero` or `closing` |
| `utmSource`, `utmMedium`, `utmCampaign`, `utmContent`, `utmTerm` | string | safe UTM, when present |
| `pairId` | string | bundle pair id, when `utm_content` is one |

## First live test: GxG test client on the local stand

`clients/gxg-test/profile.json` sends to a GxG test list. Its key and list come from
`LOOPS_API_KEY_GXG_TEST` and `LOOPS_LIST_GXG_TEST` (list id via env). In a local `.env` (never committed):

```
LOCAL_LEAD_CLIENT=gxg-test
LOOPS_API_KEY_GXG_TEST=<GxG test key>
LOOPS_LIST_GXG_TEST=<GxG test list id>
```

Then `npm start`, turn off demo mode locally in the studio settings (do not commit that change), open a
built page from the studio and submit your own email. The local server answers `{ ok: true, saved: "loops" }`
and the contact appears in the GxG test list. Without `LOCAL_LEAD_CLIENT` the local stand keeps writing to
`state/leads.jsonl`.

## What the owner provides for reVerse

1. The separate reVerse Loops team (created 2026-12-19) and its API key, added **by the owner** in the
   Vercel project env as `LOOPS_API_KEY_REVERSE` (Production; Preview only if wanted). Never paste it in chat.
2. The id of the waitlist mailing list in that team → `clients/reverse/profile.json`
   `leadDelivery.mailingListId`.
3. The approved consent text and its version label (e.g. `ru-2026-12-19`) →
   `leadDelivery.consentTextVersion`. The current form says: «Согласен на обработку email для приглашения
   в бета-тест.» If the text changes, change the template and the version together.
4. Whether `userGroup` `reverse-waitlist` is the wanted name.
5. The custom properties above, created in the reVerse team.
6. A separate yes to switch on.

## Switching on later

1. PR that fills `mailingListId` and `consentTextVersion` in `clients/reverse/profile.json`.
2. Owner sets `LOOPS_API_KEY_REVERSE` in Vercel.
3. After the owner's yes: set `demoMode: false` (and a real `baseUrl`), deploy, submit one test email,
   check it in the reVerse team, then announce.

Rollback: set `demoMode: true` and redeploy, or remove `leadDelivery` to go back to the webhook path.

## Emails

Nothing is emailed now, so no sending domain is configured. Any future email from Loops — including
double opt-in confirmation, welcome loops or campaigns — needs a verified sending domain in that Loops
team first, and the owner's yes.

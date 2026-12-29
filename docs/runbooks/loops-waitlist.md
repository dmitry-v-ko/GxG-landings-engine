# Loops waitlist delivery

Owner decision, 2026-12-19: landing forms write waitlist leads to Loops. Each client has its own Loops
team (audience). reVerse leads go only to the separate "reVerse" Loops team, never to the GxG audience.
Owner decision, 2026-12-24: switch reVerse on. Its leads go to the Loops team REVRS, private list
"reVerse waitlist" (`cmy1u8y5ucrp50kvcelpkhwpa`), consent text version `2026-12-24`; the contact properties below
were created in REVRS on 2026-12-24. The key `LOOPS_API_KEY_REVERSE` is a REVRS team API key kept only in the
Vercel environment of the project that serves the form. The owner's Loops plugin in Codex is an interactive agent
connection. The form runtime uses its own API key. The current reVerse configuration has `demoMode: false`.

## How it works

- The studio posts to `/api/subscribe`. Hub pages post to `/api/hub-subscribe/`.
  The client domain rewrites the Hub route to the Hub Vercel project. Both routes use
  [`src/subscribe.mjs`](../../src/subscribe.mjs), validate the lead, then return `503 demo_mode` in demo mode.
- Studio delivery comes from the client's `profile.json` and Hub delivery from the
  engine's `clients[].leadDelivery`. `kind: "loops"` uses [`deliverToLoops`](../../src/loops.mjs).
  The studio web build can use `LEAD_WEBHOOK_URL` when Loops is absent. Hub pages require Loops.
- One request per lead: `PUT https://app.loops.so/api/v1/contacts/update` (upsert by email, so a
  repeat sign-up updates the same contact). 8 s timeout, `redirect: "error"`, no retries.
  - `subscribed` is never sent. Loops subscribes new contacts by default; sending it would re-subscribe
    people who unsubscribed. No transactional or campaign send is called.
  - Loops `429`/`5xx` → `502 delivery_failed`; `4xx` or `success: false` → `502 delivery_failed`;
    missing key, list or consent version → `503 receiver_not_configured` before any request.
    Errors carry only a code, never the key or the Loops response text.
  - The baseline Loops rate limit is 10 requests/second per team; a 429 shows the visitor an error
    instead of retrying.
- On success the API answers `{ ok: true, saved: "loops", waitlist_id: "<Loops contact ID>" }`
  when Loops provides a contact ID. The page sends `lead_saved` with the safe attribution fields and
  adds `waitlist_id` to PostHog so an app registered against the same waitlist contact can be joined
  to the landing events. Analytics never
  gets `utm_term` or `utm_content`. `utm_source`, `utm_medium` and `utm_campaign` are sent only when the
  value is trusted: `utm_source` and `utm_medium` only from `data/settings.json` → `analyticsUtmValues`
  (`data-utm-known`, up to 50 distinct values); `utm_campaign` also from the page's own campaign and
  hypothesis identifiers (`data-utm-campaigns`). Any other value is sent as `other`. Channel source and medium from a Hub request stay in the link (and reach Loops) but count for
  analytics only when listed in `analyticsUtmValues`. A bundle
  pair id (`p` + 16 letters a–p in `utm_content`) is sent as `pair_id`. A Meta ad id (`ad_id`, 16–20 digits, set by `ad_id={{ad.id}}` in the ad's URL parameters) is sent as `ad_id`. Loops still receives the full UTM. It is sent only
  after the visitor accepted analytics, like every other event. With marketing consent,
  Meta Pixel emits `Lead` after the same confirmed Loops response, once per page.

## Audience separation (enforced in code)

- `leadDelivery.apiKeyEnv` must be exactly `LOOPS_API_KEY_<CLIENT>` and `mailingListIdEnv` exactly
  `LOOPS_LIST_<CLIENT>`, where `<CLIENT>` is the profile id in upper case with `-` → `_` (`gxg-test` →
  `GXG_TEST`). Swapping two clients' names fails at profile load. A shared `LOOPS_API_KEY` is rejected,
  and the adapter reads only the client's own variable — there is no fallback.
- `leadDelivery.client` must equal the profile id.
- `npm run check` fails when two client profiles name the same key variable or list variable.
- A build packages only its own client's `leadDelivery` into `api/_lib/runtime.json`.
- The local stand serves one client, chosen at start: `LOCAL_LEAD_CLIENT` (default `reverse`) picks the
  page, its consent text, its versions and its lead delivery together. A gxg-test stand has only the
  gxg-test page, and a reVerse version submitted there is refused.
- A page published through Hub (`landing.page.execute`) carries the handler at `/api/hub-subscribe/`. Its
  client config is the optional `leadDelivery` of that client in the engine config (`clients[]`), validated
  the same way at engine start. Without it the function answers `503 receiver_not_configured` before any
  transport; a Hub artifact never falls back to `LEAD_WEBHOOK_URL`.
- Demo mode for Hub publications comes from `data/settings.json`, read at each publication; anything but
  an explicit `demoMode: false` keeps it on. It reaches both the function (`503 demo_mode`) and the page
  (`data-demo`). Switching it later needs a new publication for the page text to change.
- Each Hub page is recorded at publication in `api/_lib/pages.json` as `<build>/<version>` with its
  campaign and the consent text version in force then. The function accepts only recorded pages and writes
  that page's consent version. The newest publication replaces the other `api/` files; the publisher keeps
  every earlier registry entry and refuses to change one. Pages and assets stay immutable.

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
| `utmSource`, `utmMedium`, `utmCampaign`, `utmContent`, `utmTerm` | string | UTM as sent (up to 150 chars), when present |
| `pairId` | string | bundle pair id, when `utm_content` is one |
| `adId` | string | Meta ad id from `ad_id`, when it contains 16 to 20 digits |

## First live test: GxG test client on the local stand

`clients/gxg-test/profile.json` sends to a GxG test list. Its key and list come from
`LOOPS_API_KEY_GXG_TEST` and `LOOPS_LIST_GXG_TEST` (list id via env). In a local `.env` (never committed):

```
LOCAL_LEAD_CLIENT=gxg-test
LOOPS_API_KEY_GXG_TEST=<GxG test key>
LOOPS_LIST_GXG_TEST=<GxG test list id>
```

With `LOCAL_LEAD_CLIENT=gxg-test` the stand serves the neutral gxg-test page (`clients/gxg-test/landings`,
version `live-test`), never the reVerse landing. Without `LOCAL_LEAD_CLIENT` the stand serves reVerse and
keeps writing to `state/leads.jsonl`.

### Live test (repeatable)

Use only the owner-approved test address. Never print the key; the commands below read it from the env.

1. Start the stand with the test client: put the three lines above in `.env`, run `npm start`. In the
   studio turn demo mode off (do not commit `data/settings.json`) and build the `live-test` version.
2. Open the page under an HTTPS test host. The page needs a secure context (`crypto.randomUUID`), and the
   stand accepts only its own host and origin, so the proxy rewrites both. Example with Caddy:

   ```
   # Caddyfile
   gxg-test.localhost {
     reverse_proxy 127.0.0.1:4317 {
       header_up Host 127.0.0.1:4317
       header_up Origin http://127.0.0.1:4317
     }
   }
   ```

   `caddy run --config Caddyfile`, then open `https://gxg-test.localhost/builds/<build id>/v/live-test/`.
   Analytics stays off: the build has `environment=local` and the stand runs on a local host, so no
   PostHog or GA event is sent.
3. Submit the test address with consent. Expect «Вы в списке…» and `{ ok: true, saved: "loops" }` in the
   network tab.
4. Check the contact:

   ```
   curl -s -G -H "Authorization: Bearer $LOOPS_API_KEY_GXG_TEST" \
     --data-urlencode "email=<test address>" https://app.loops.so/api/v1/contacts/find
   ```

   Expect one contact with `userGroup: "gxg-test"`, `waitlistConsentVersion: "gxg-test-1"`,
   `landingVersion: "live-test"` and `mailingLists` containing `$LOOPS_LIST_GXG_TEST: true`.
5. Check that exactly one email arrived at the test address (sent by the GxG test team's own Loops flow;
   the engine sends none). No email or more than one means that flow is not what you expect: stop.
6. Unsubscribe from the test list only (the contact stays, other lists are untouched):

   ```
   curl -s -X PUT -H "Authorization: Bearer $LOOPS_API_KEY_GXG_TEST" -H "Content-Type: application/json" \
     -d "{\"email\":\"<test address>\",\"mailingLists\":{\"$LOOPS_LIST_GXG_TEST\":false}}" \
     https://app.loops.so/api/v1/contacts/update
   ```

7. Repeat step 4 and confirm `mailingLists` is `{}`. Turn demo mode back on.

## Configure a client or rotate its key

1. Use a key from the client's Loops team. The owner sets `LOOPS_API_KEY_REVERSE` in the Vercel project
   environment serving the reVerse form. Check the specific Studio or Hub project before rotating a key.
2. Use the client's own mailing list and custom properties. Set `mailingListId`, `userGroup` and
   `consentTextVersion` in the relevant `leadDelivery` settings. Change the form text and version together.
   Hub publications record the consent version per page. Publishing a new version preserves previous entries.
3. After approval to enable collection, set `demoMode: false` with the correct `baseUrl`, publish and submit
   an authorized test address. Confirm the saved contact and attribution in the client's Loops team.

To pause collection, set `demoMode: true` and republish. A Studio web build may use its webhook path.
A Hub build with no Loops recipient fails closed with `503 receiver_not_configured`.

## Emails

On December 29, 2026, Loops verified `mail.revrs.ai` as the sending domain for the reVerse team.
A Loops test email from `test@mail.revrs.ai` reached the Gmail inbox. Gmail reported that SPF, DKIM,
and DMARC passed.

Double opt-in confirmations, welcome workflows, and campaigns still require the owner's approval.

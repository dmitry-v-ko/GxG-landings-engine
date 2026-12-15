# UTM criteria

Scope is D1 from PR34 `75faff33f42124929199cf56e003bcebaa1c6849`.
These local AC tags apply to `test/utm/`, independently of older criteria sets.

- AC-1 [test]: Given one client, when sequential new landings are created, then their persistent identities and campaigns differ (A6.1).
- AC-2 [test]: Given one durable state directory, when independent OS processes create landings without caller ordinals, then identities differ, same-key races converge and mismatched reuse conflicts (A6.2).
- AC-3 [test]: Given A/B variants and known or absent channel context, when published and republished, then the campaign is shared, content mapping is stable and distinct, URLs are usable and tracking preserves the authoritative identity and safe UTM values (A6.3).
- AC-4 [test]: Given a stored publication reservation, when retried after latest inputs move, then identity, UTM and pins remain unchanged without an unauthorized extra provider mutation (A6.4).
- AC-5 [test]: Given process A persisted a reservation and exited, when process B reads and retries without shared memory, then the filesystem mapping remains authoritative and corrupt state and unknown outcomes fail closed (A6.5).
- AC-6 [test]: Given an existing landing, when republished, then campaign and content remain stable while revision routes can change and prior live bytes, routes and overwrite fences survive (A6.6).
- AC-7 [test]: Given identical client, hypothesis and content, when explicitly created anew with a fresh key, then the new landing receives a distinct identity and campaign without any product field (A6.7).

| Tag | Accepted criterion | Automated evidence |
| --- | --- | --- |
| AC-1 / A6.1 | Sequential new landings have different persistent IDs/campaigns | identity.test.mjs |
| AC-2 / A6.2 | Independent concurrent processes allocate distinct IDs; same-key races converge and mismatches conflict | process.test.mjs |
| AC-3 / A6.3 | A/B has shared campaign, stable distinct content, usable URLs and correct tracking | identity.test.mjs, tracking.test.mjs |
| AC-4 / A6.4 | Retry retains pins/identity/UTM and cannot cause an unauthorized repeat effect | all three test files |
| AC-5 / A6.5 | Actual exited/new processes retain filesystem mappings and safe unknown-outcome handling | process.test.mjs |
| AC-6 / A6.6 | Republish keeps campaign/content and all old live bytes/routes | identity.test.mjs, process.test.mjs |
| AC-7 / A6.7 | Explicitly new identical client/hypothesis/content gets a new identity | identity.test.mjs |

There is no product field at this base. Known/absent channel context, unsafe
values, binding/canonical tampering and corrupt storage are covered by the same
tests. Real-service acceptance remains outside this synthetic implementation.

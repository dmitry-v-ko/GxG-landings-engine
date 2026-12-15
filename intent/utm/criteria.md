# UTM criteria

Scope is D1 from PR34 `75faff33f42124929199cf56e003bcebaa1c6849`.
These local AC tags apply to `test/utm/`, independently of older criteria sets.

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

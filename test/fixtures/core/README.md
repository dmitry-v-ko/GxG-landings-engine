# Core fixtures

`canonical-hash.json` is copied unchanged from GxG Hub,
`schemas/test-vectors/canonical-hash.json`, commit
`b788365420aa32a9244206fea61735e7c0acf967` (EFF-05).

`catalogue.json` is a test-only Catalogue.list() result, not production blocks.
It supplies type content schemas, variant shown fields, heading counts, media
kinds and option schemas for validation before the Astro catalogue exists.
`request.json` is a valid single-variant tool request using that catalogue.

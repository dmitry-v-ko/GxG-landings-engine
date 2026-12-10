# Profile source

`profile-source.mjs` defines the asynchronous `ProfileSource` contract and its
four error codes. `FixtureProfileSource` reads a local fixture storage root bound
to one explicit tenant; it never reads the legacy `CLIENT_PROFILES_DIR` or writes
profiles. Hub transport and permission checks belong to T10 and the MCP adapter.

```js
import { FixtureProfileSource } from './fixture-profile-source.mjs';

const source = new FixtureProfileSource({ root: '/absolute/storage', tenant: 't-pilot' });
const client = { tenant: 't-pilot', clientId: 'reverse' };
const version = await source.latest(client);
const proposed = await source.get({ ...client, version });
// Store version and proposed.checksum in the canonical intent arguments.
const approved = await source.get({ ...client, version, pinnedChecksum: proposed.checksum });
const logoBytes = await approved.files(approved.profile.logo.primary);
```

`get` validates the complete folder before returning its frozen profile and a
`files(path)` accessor. The accessor returns fresh Buffer copies of the verified
snapshot; it never reopens an unverified disk file. Perform the pinned `get`
before dispatch or publication. `latest` reads only the mutable pointer, and
never changes which explicit version a `get` reads.

The checksum is lowercase SHA-256 of sorted manifest entries, serialized as
`<lowercase file SHA-256><two spaces><relative path><LF>`. It binds every file's
name and bytes, including `profile.json`, fonts and licences; it excludes the
manifest itself. Manifest order, CRLF/LF and hexadecimal case do not affect it.
Duplicate entries, missing files, unlisted files and self-checksumming fail.
Each source instance remembers successful version checksums; a changed version
fails even without a caller pin. Cross-process immutability requires the stored
intent pin, and storage writers must still publish changes as a new version.

Only profile-referenced files and licences may be included. Paths are canonical
relative paths, with no empty, dot, hidden, backslash or encoded components.
Symlinks and special files are rejected, including parent directories and the
latest pointer. The fixture adapter is for a trusted local fixture root, not a
filesystem concurrently controlled by a hostile process; production storage
must supply immutable object reads through the Hub adapter.

Font licences are text files (.txt, .md, case-insensitive, or extensionless).
Every .svg file is checked case-insensitively, including files under fonts/.
SVG parsing accepts only the static element and attribute allowlists in
`validate-svg.mjs`, with local fragment references. CSS style attributes/elements,
animation, namespace aliases, DTDs and processing instructions are rejected.
Render accepted SVG as `img`, never inline. The adapter returns bytes and does
not render markup.

Errors carry `code` and `retryable`: missing clients/versions or another tenant
use `not_found`; invalid schema, paths or SVG use `invalid_input`; broken manifests,
file hash mismatches and changed pins use `conflict`; unreadable storage uses
`temporarily_unavailable` (the only retryable code). SVG errors name the canonical
relative file path; errors never echo file contents or native filesystem errors.
Schema closure rejects credential fields;
it cannot recognize arbitrary secrets disguised as legitimate prose or media.

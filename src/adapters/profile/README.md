# Profile source

`profile-source.mjs` defines the asynchronous `ProfileSource` contract and its
four error codes. `test/profile/fixture-profile-source.mjs` reads a local fixture storage root bound
to one explicit tenant; it never reads the legacy `CLIENT_PROFILES_DIR` or writes
profiles. `HubStorageProfileSource` reads through an injected Hub MCP client and
ticket-byte reader. Both adapters use `profile-bundle.mjs` for selectors, latest,
manifest, schema, checksum, SVG, snapshot and immutability validation.

Production chooses the source by `profileSource` in the engine config, with no
fallback. `"directory"` (the deployed default while the live Hub has no file
storage service) uses `DirectoryProfileSource`: a read-only mounted directory
per tenant (`profileDirectories: [{tenant, root}]`, absolute `root`) with one
subdirectory per client, `<root>/<client>/latest.json` and
`<root>/<client>/v<n>/`, validated by the same `profile-bundle.mjs`. It serves
only the configured clients of that tenant, resolves the configured root once
with realpath at startup, refuses symlinks, special files and paths leaving the
directory below it, and requires each opened file descriptor to match the
checked path (dev, ino); startup fails unless every configured client has its directory with a valid
`latest.json` under the trusted root; mount only the clients the engine needs, so
isolation comes from the mount. `"hub"` keeps `HubStorageProfileSource` for
later, with `storage` entries and `storageTransportModule`.

`HubStorageProfileSource`'s `clients/<id>` keys name
objects in the Hub storage space, never paths in the repository's legacy
`clients/` directory. The shared bundle validator returns a validated client ID;
each adapter owns its path construction. The local adapter lives under `test/`
and cannot be imported by production code. The AC-21 scan follows production
imports and worker URLs, rejects legacy paths and fixture dependencies, and
checks that the Hub profile dependency graph has no filesystem access.

```js
import { FixtureProfileSource } from '../../../test/profile/fixture-profile-source.mjs';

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

## Hub storage boundary (provisional)

Sources: GxG-hub `origin/main` at `b788365420aa32a9244206fea61735e7c0acf967`,
`docs/specs/file-storage-v1.md` §§2.2, 4.1–4.5 (proposal updated 2026-12-10),
`docs/specs/mcp-connector-contract-v1.md` MCC-02/04/05/08 and
`docs/specs/security-v1.md` SEC-02/05/17/26. The proposal defines read tools,
metadata and one-use download tickets, **not their exact wire schemas**.
The shapes below are an engine-side normalization contract for a local fake,
not a claim that deployed Hub implements them. Production wiring is blocked
on the Hub-side items in architecture §5 and the AC-31 stand check.

```js
import { HubStorageProfileSource } from './hub-storage-profile-source.mjs';

const source = new HubStorageProfileSource({
  tenant: 't-pilot', space: 'profiles',
  mcpUrl: 'https://hub.example/servers/landing-engine/mcp',
  config: process.env, // Reads only HUB_AGENT_TOKEN, lazily after selector validation.
  createMcpClient, readTicket, // Required deployment-owned transports; no defaults.
});
```

`createMcpClient({url, headers, principal, signal, maxResponseBytes})` returns a
connected client with `callTool({name, arguments}, undefined, {signal, timeout})`
and `close()`. The factory handles MCP initialization and applies the response
byte cap **before decoding** (including the duplicate `content` text). The
adapter also caps the serialized result after decoding. The factory's signal
lasts for the entire source operation, not just connection setup; each call
has its own shorter signal. The factory must honor cancellation, close a failed
initialization, and avoid logging headers, tool payloads or errors with secrets.
The adapter closes acquired clients, including ones that resolve after a timeout.

`HUB_AGENT_TOKEN` is sent only in the Hub client's `Authorization: Bearer` header.
Provision this token in Hub for `agent:t-pilot:landing-engine` with the read grant
on the configured space. `principal` is a factory configuration hint derived
from the configured tenant; it is **not** an identity assertion or tool argument.
ContextForge must authenticate the token (SEC-02). No `X-GxG-Identity`, tenant or
principal is manufactured in tool arguments. Only HTTPS virtual-server MCP URLs
without userinfo, query or fragment are accepted; deployment must allowlist the
configured endpoint and enforce its network policy.

Normalized MCP requests and `structuredContent` responses:

| Tool | Arguments (in addition to configured `space`) | Result |
| --- | --- | --- |
| `files.objects.search` | `path` (exact `clients/<id>/latest.json`), `limit`, optional `cursor` | Page below |
| `files.objects.list` | `prefix` (`clients/<id>/v<N>/`), `limit`, optional `cursor` | Page below |
| `files.objects.get` | `object_id` from that complete listing | `{object: metadata, ticket: string}` |

Metadata is `{id, path, size, sha256}`: canonical space-relative path, nonnegative
integer byte size and lowercase SHA-256. A page is
`{items: metadata[], next_cursor: string|null, complete: boolean, partial_reasons: [], source_refs: []}`.
This uses the MCC-04 envelope with domain-specific items. `complete` is false
while a next cursor exists and true only at the terminal page. Any partial
reason, missing page field, repeated cursor or out-of-prefix object fails closed.
Duplicate paths or IDs conflict; an empty terminal listing means `not_found`.
All pages are read before the version is used, so extra files cannot be hidden
by reading only paths mentioned in the manifest. Search must be exact, not fuzzy.

`readTicket({ticket, signal, maxBytes})` returns an async iterable of `Uint8Array`
chunks. It receives **no Hub token or client**. It must enforce cancellation and
the byte cap in its network reader, consume the ticket once, and never log or
redirect it. The production reader must bind tickets to the configured storage
data endpoint; it must not follow an arbitrary URL supplied by tool data.
The adapter verifies streamed byte count and metadata SHA-256 for **every** read,
including latest and the manifest, then verifies every payload against
`CHECKSUMS.sha256` before exposing a snapshot. Get metadata must exactly match
the listing metadata to reject changes between discovery and download. No
automatic retries, local-file fallback, direct S3 or invented ticket HTTP path
are provided. A retry starts a new operation and obtains fresh tickets.

Defaults (the optional `limits` object may only lower these ceilings):

| Limit | Default |
| --- | --- |
| `maxFileBytes` / `maxBundleBytes` | 32 MiB / 64 MiB, including manifest in the bundle |
| `maxFiles` / `maxPages` | 256 objects including manifest / 32 pages |
| `maxResponseBytes` | 256 KiB per MCP result |
| `readTimeoutMs` / `operationTimeoutMs` | 20 s per connect/tool/body read / 60 s per latest/get |
| Latest / manifest byte ceiling | 4 KiB / 256 KiB (also bounded by file limit) |
| Client cleanup deadline | 1 s, within the operation deadline |

The byte and count limits bound memory and accommodate ReVerse v1's 18 MiB video;
the 20 s call limit is below Hub's 25 s tool timeout. Reads are sequential.
Transport and malformed-envelope errors
become a fixed `temporarily_unavailable`, never including raw messages, causes,
headers or tickets. Remote `not_found`, `permission_denied` and
`resource_forbidden` become `not_found`; local limit violations are `invalid_input`,
and changed object metadata/bytes or duplicate objects are `conflict`.

`test/profile/fake-hub-storage.mjs` exercises these provisional shapes without
network. Its AC-31 tags are adapter evidence only; AC-31 remains a manual stand
criterion until real storage, grants and the approved data path are available.

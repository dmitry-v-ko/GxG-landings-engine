# ReVerse profile fixture and upload folder

`clients/reverse/` is the upload-ready directory for the shared storage's
`clients/reverse/` key prefix. Upload `v1/` unchanged, verify every entry with
`shasum -a 256 -c CHECKSUMS.sha256` from inside it, then publish `latest.json`.
No upload or production publication is performed by these tests. A change to
published v1 must become a new version folder and a new latest pointer.

The v1 bundle checksum is
`c8826079d2a1261ebada006079812bd043f9bf5621c3d449d4ec25217aa01ea8`.
The test pins this value to catch accidental fixture mutation.

Source: repository commit `1d8e76f`, `clients/reverse/profile.json`,
`landings/versions.csv` and `landings/styles/design-c-1/landing.css`.
All binaries are byte-for-byte copies of existing public assets. The folder
contains no template, JavaScript, CSS, provider binding, endpoint or credential.
The original provenance and font licence are recorded in
`clients/reverse/sources.md` at that commit; the OFL text is copied beside each
font family here.

| Profile value | Source/default |
| --- | --- |
| Identity and Russian locale | Existing client metadata |
| Tone and audience | English summaries of the seven public CSV hypotheses; no private research |
| background/surface/text/accent | `--bg` / `--surface` / `--ink` / `--accent` |
| muted/border | `--ink-60` / `--line`; alpha rounded to the nearest 8-bit hex value |
| on_accent | `--bg`, the existing button's dark foreground |
| sm/md/lg/button radii | Existing 12/20/24/100px component radii |
| glow/grain | Existing `.glow` opacity 0.45; no grain in the source, so 0 |
| Heading/body/mono | Geist 700 / Geist 400 / Geist Mono 400, normal style |
| Geist subsets | `asset13.woff2` (Cyrillic), `asset16.woff2` (Latin) |
| Geist Mono subsets | `asset18.woff2` (Cyrillic), `asset22.woff2` (Latin) |
| Logo | Original `asset00.png`; schema permits PNG as well as SVG |
| Images and video | Existing `asset01.jpg` through `asset10.mp4`, unchanged |

Media IDs describe their content. Phone screenshots are `screen`, cinematic
background photographs and the team photograph are `wide`, the film is `video`.
`wide` describes the intended block slot; original portrait images remain
uncropped and the variant controls their crop. Font bytes retain their original
variable outlines; the profile's scalar weight selects each role's default.
Review the role defaults, portrait crops, summaries and gallery rendering with
the owner before production use. Brand image rights are inherited from the
already committed public assets, not independently re-cleared in this task.

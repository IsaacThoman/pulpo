# Pulpo Office Converter

A small HTTP service around headless LibreOffice. Pulpo Files uses it to import legacy,
OpenDocument, RTF and WordPerfect files into the editors as Office Open XML, to render page
previews and PDF exports, and to rasterize EMF and WMF pictures. The code is
`packages/office-converter`; this directory builds its image.

LibreOffice (MPL-2.0) runs as a separate program in its own container; Pulpo only talks to it
over HTTP. The server's side is `apps/server/src/files/office/converter.ts` (client and health
probe) and `renditions.ts` (the `office-render` queue).

## Conversions

| From | To |
| --- | --- |
| `.doc`, `.dot`, `.rtf`, `.odt`, `.ott`, `.wpd` | `.docx`, `.pdf`, `.png` |
| `.xls`, `.xlt`, `.xlsb`, `.ods`, `.ots` | `.xlsx`, `.pdf`, `.png` |
| `.ppt`, `.pps`, `.pot`, `.odp`, `.otp` | `.pptx`, `.pdf`, `.png` |
| `.docx`, `.docm`, `.dotx`, `.dotm` | `.docx` (macros and template flag dropped), `.pdf`, `.png` |
| `.xlsx`, `.xlsm`, `.xltx`, `.xltm` | `.xlsx`, `.pdf`, `.png` |
| `.pptx`, `.pptm`, `.potx`, `.potm`, `.ppsx`, `.ppsm` | `.pptx`, `.pdf`, `.png` |
| `.emf`, `.wmf` | `.png` |

`GET /v1/formats` lists the exact pairs. A document's `.png` is its first page (a
thumbnail). A metafile's `.png` is the picture alone, at twice its natural size in CSS
pixels, capped by `maxPixels`, with a transparent background: LibreOffice would otherwise
centre it on a blank Letter page, so the service wraps it in a one-page drawing exactly the
picture's size (`src/metafile.ts`). Each format was checked with real files
(`packages/office-converter/fixtures`, sources in its README). Apple iWork files are not
supported: LibreOffice reads them with too little fidelity to edit.

Spreadsheets have no natural page count, and a sheet with a million rows would print to
tens of thousands of pages, so spreadsheet PDFs are always cut at a page limit (`maxPages`,
else `OFFICE_CONVERTER_SHEET_PAGE_LIMIT`). Pulpo asks for 200 pages for previews and 2,000
for PDF exports.

## API

- `GET /healthz`: `200 {"status":"ok","running":0,"queued":0,"libreoffice":"26.8.3.1"}` once
  LibreOffice has started, `503 {"status":"starting"}` before. Needs no token, so container
  health checks work. Pulpo's server probes it (and `/v1/formats` with the token) before it
  shows conversion in any client.
- `GET /v1/formats`: the supported `{ from, to }` pairs.
- `POST /v1/convert?from=<extension>&to=<docx|xlsx|pptx|pdf|png>`: the document's bytes as
  the body; the converted bytes come back. Optional parameters:
  - `maxPages=1..10000`: PDF only, export at most this many pages.
  - `maxPixels=1..4096` (default 2048): PNG only, the long side of a rasterized metafile.

  PDF responses carry `x-page-count: <pages>`, and `x-truncated: true` when the page limit
  may have cut the document short. Failures are JSON `{ "error": { "code", "message" } }`:

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `unsupported_conversion` | That pair is not supported |
| 400 | `invalid_request` | A parameter is out of range |
| 401 | `unauthorized` | Missing or wrong token |
| 413 | `input_too_large`, `output_too_large` | Over a size limit |
| 415 | `unexpected_content` | The bytes are not the format the extension names |
| 422 | `encrypted` | Password-protected (other than a format's default password) |
| 422 | `conversion_failed` | LibreOffice could not read it, e.g. damaged |
| 503 | `busy`, `starting` | All slots and queue places taken, or not ready; retry after `Retry-After` |
| 504 | `timeout` | The job ran out of time and was killed |

Every request except `/healthz` needs `Authorization: Bearer <OFFICE_CONVERTER_TOKEN>` when
a token is configured.

## Configuration

| Variable | Default | |
| --- | --- | --- |
| `PORT`, `HOST` | `8790`, `0.0.0.0` | |
| `OFFICE_CONVERTER_TOKEN` | none | Shared secret (32+ printable characters) the server sends |
| `OFFICE_CONVERTER_REQUIRE_TOKEN` | `false` | `true` refuses to start without a token (set in Compose) |
| `OFFICE_CONVERTER_TIMEOUT_SECONDS` | `60` | Per job; the whole process tree is killed after it |
| `OFFICE_CONVERTER_CONCURRENCY` | `3` | Jobs running at once |
| `OFFICE_CONVERTER_MAX_QUEUED` | `8` | Jobs waiting; more get `503 busy` |
| `OFFICE_CONVERTER_MAX_INPUT_MB` | `100` | |
| `OFFICE_CONVERTER_MAX_OUTPUT_MB` | `100` | |
| `OFFICE_CONVERTER_SHEET_PAGE_LIMIT` | `200` | Spreadsheet PDF pages when the request sets no `maxPages` |
| `OFFICE_CONVERTER_MEMORY_LIMIT_MB` | `4096` in the image | Address-space limit (`ulimit -v`) per job, Linux only |
| `OFFICE_CONVERTER_WORK_DIR` | `/tmp/office-converter` | Profiles and job directories |
| `OFFICE_CONVERTER_SOFFICE` | found on `PATH` or in the usual install locations | LibreOffice's `soffice` |

Pulpo's server is pointed at it with `OFFICE_CONVERTER_URL` and `OFFICE_CONVERTER_TOKEN`;
`OFFICE_CONVERTER_TIMEOUT_SECONDS` there bounds each request, queue time included, and
`OFFICE_RENDER_CONCURRENCY` how many previews the worker converts at once. Without a URL, or
while the converter fails its health probe, conversion is hidden in every client
(`officeConversionEnabled`).

## Security model

Every document is untrusted. The service assumes a hostile file may try to run code, read
other files, reach the network, or exhaust resources.

- **Import filter forced by name.** LibreOffice normally guesses a file's format from its
  content, so a `.doc` holding HTML would be imported as a web page. The service checks the
  container signature (compound file, zip, RTF, WordPerfect, EMF, WMF) and passes the one
  import filter that extension may use (`--infilter`); anything else is refused before
  LibreOffice starts.
- **One profile per job.** Each job copies a template profile into a fresh directory, with
  its own home and temporary directory, and deletes all of it afterwards. Jobs share no state.
- **Locked settings** (`src/profile.ts`): macros disabled (security level "very high", no
  trusted locations), embedded OLE/DDE content and OLE automation disabled, links from
  untrusted documents blocked (`BlockUntrustedRefererLinks`), links never updated on load in
  Writer and Calc, fields never updated on load in Writer, formulas never recalculated on load
  in Calc (so `WEBSERVICE` and friends never run), and HTTP(S) routed to a proxy on the
  discard port, so linked images or templates cannot be fetched. Startup fails if
  LibreOffice drops any of them. Tests convert documents with an on-load macro, a linked
  remote image, an external image relationship in a `.docx`, a section linked to a local
  file, RTF fields and pictures naming a local file and a URL, and a `WEBSERVICE` formula,
  and check that none of them had any effect or reached the test's server. With LibreOffice
  26.8 these hold even without the locks; the tests are the regression guard.
- **Local images are not walled off.** LibreOffice still embeds a linked local *image* (an RTF
  `INCLUDEPICTURE` naming a PNG or SVG, for example) in the output. Text files, sections,
  spreadsheet links, and DDE are not read. The container is what contains this: its file
  system holds LibreOffice, fonts, and the job's own files, nothing private, and every job
  directory has an unguessable name. Do not run the service natively on a machine whose images
  matter; a mount namespace around each job would close this but needs privileges the
  container deliberately lacks.
- **No inherited environment.** LibreOffice gets only `PATH`, `HOME`, `TMPDIR`, and `LANG`,
  never the service's token.
- **Limits.** Per-job timeout with the whole process group killed (and killed again after a
  normal exit so no helper survives), a cancelled request kills its job, a concurrency limit
  with a bounded queue, input and output size limits, a page limit on spreadsheet PDFs, a
  pixel limit on rasterized pictures, and per-job address-space, file-size and core-dump
  limits. A job that exits without writing its output fails rather than returning nothing.
- **Container.** Runs as UID 10001 under `tini` (which reaps processes orphaned by killed
  jobs), with a read-only root file system, a 1 GB tmpfs at `/tmp`, no capabilities,
  `no-new-privileges`, and memory and process limits. A request's body is read only once its
  job has a slot, so queued uploads wait in their sockets rather than in memory.
- **Network.** The service needs no network access of its own. Its DNS resolves no outside
  names (`dns: 127.0.0.1`), and Compose requires the token
  (`OFFICE_CONVERTER_REQUIRE_TOKEN=true`). Root `compose.yaml` leaves the other services'
  networks untouched for Coolify compatibility; always pair it with `compose.office.yaml`
  (`COMPOSE_FILE=compose.yaml:compose.office.yaml`, or appended to your self-hosting
  `COMPOSE_FILE`) so `office-converter` runs on an `internal: true` network shared only
  with `api` and `worker` — running it on the default network would expose unauthenticated
  internal services (Redis, SeaweedFS, Ollama) and direct-IP egress. CI runs the smoke
  test with `--network=none` under the same restrictions as Compose.

## Fonts

Office documents name fonts the container cannot ship, so it carries metric-compatible
replacements that keep line breaks and page counts: Carlito (Calibri), Caladea (Cambria),
Liberation (Arial, Times New Roman, Courier New), DejaVu, Noto (many scripts), Noto CJK, and
Noto Color Emoji. Debian has no Gelasio (Georgia) package, so Georgia falls back to another
serif. The font cache is built into the image.

## Build and test

```bash
npm test -w @pulpo/office-converter           # unit tests; conversions skipped
npm run test:soffice -w @pulpo/office-converter   # also converts with a local LibreOffice
npm run office-converter:test                 # unit tests on the image's LibreOffice, then the smoke test
```

The last one runs these:

```bash
docker build -f infra/office-converter/Dockerfile --target test .
docker build -f infra/office-converter/Dockerfile -t pulpo-office-converter:test .
docker run --rm --network=none --read-only --tmpfs /tmp:rw,nosuid,nodev,size=1g,mode=1777 \
  --cap-drop=ALL --security-opt=no-new-privileges:true --memory=2g --pids-limit=512 \
  pulpo-office-converter:test office-converter-smoke-test
```

The image requires LibreOffice 25 or newer (Debian trixie ships 26.8) and refuses to build
with an older one. The smoke test converts every fixture, checks thumbnails, metafiles, page
limits, refusals, parallel jobs and cancellation, and that no LibreOffice process or job
directory outlives its request.

On macOS, `brew install --cask libreoffice` provides the `soffice` the tests and the dev
server look for. To run the service natively for development:

```bash
npm run office-converter:dev    # http://127.0.0.1:8790, no token
```

and set `OFFICE_CONVERTER_URL=http://127.0.0.1:8790` for the server. `OFFICE_CONVERTER_TOKEN`
and the other variables above apply as usual. Remember the local-images caveat above.

The `office-converter` workflow builds and tests both architectures on pull requests that
touch the converter, and publishes `ghcr.io/isaacthoman/pulpo-office-converter` from `main`
and release tags. Pin it by digest when deploying.

## Running it

- Self-hosting: see "Office documents" in `docs/self-hosting.md`.
- Local Compose: `COMPOSE_FILE=compose.yaml:compose.override.yaml:compose.office.yaml docker compose --profile office up -d`,
  then set `OFFICE_CONVERTER_URL=http://office-converter:8790` and a shared `OFFICE_CONVERTER_TOKEN`.
- Hosted Pulpo (Coolify): not deployed yet. PR previews deploy the root `compose.yaml`; the
  `office` profile keeps the converter out of them unless `COMPOSE_PROFILES` enables it, and
  without `OFFICE_CONVERTER_URL` their server hides conversion. Keep it that way until
  previews have their own converter.

### Coolify notes

From a read-only inspection of the Coolify 4.4.7 installation (2026-11-05), recorded on the
earlier `feat-office-suite` branch:

- Production and persistent-development API and worker are independent Dockerfile
  applications attached only to the external `coolify` network. Coolify generates their
  networks from the destination; custom Docker options such as `--network` are silently
  ignored, extra destinations deploy extra copies, and a manual `docker network connect`
  disappears with the next container replacement. So they cannot simply join an internal
  converter network.
- PR previews have their own per-PR network and are not on `coolify`. Do not point previews
  at the production converter.

Recommended wiring: run the converter in the infrastructure Compose files
(`deploy/compose.{production,development}-infra.yaml`) under an `office` profile, alone on an
`internal: true` network (`pulpo-prod-office`, `pulpo-dev-office`), with
`OFFICE_CONVERTER_REQUIRE_TOKEN=true`, the image pinned by digest, and the hardening of the
root `compose.yaml` service. Next to it, run a small nginx relay pinned by digest, attached
to both `office` and `coolify` with a stable alias (`pulpo-prod-office-relay`), that forwards
only to the converter (`proxy_pass` to a fixed upstream through Docker's resolver
`127.0.0.11`, request and response buffering off, 100 MB bodies, timeouts a little above the
server's), passes the Bearer token through, and is never a general forward proxy. Point the
API **and** worker at it with `OFFICE_CONVERTER_URL=http://pulpo-prod-office-relay:8080` and
the converter's token. Nothing in this change applies that wiring; before enabling it,
check in persistent development: health, an authenticated conversion, a wrong-token refusal,
and conversion after separately redeploying converter, relay, API and worker. The earlier
branch's `infra/office-converter/README.md` holds a complete relay service definition.

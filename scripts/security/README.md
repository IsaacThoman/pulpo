# Dependency security regressions

Run `npm run test:dependency-security`. These tests also run at the start of
`npm test` and exercise the installed dependencies through their consumers.

## Plist default-export wrapper and DOM selector updates

Electron Packager, `@electron/osx-sign`, `@electron/universal`, and
`simple-plist` still request `plist ^3.x`, which is affected by
[GHSA-rwwr-mcmf-whxp](https://github.com/advisories/GHSA-rwwr-mcmf-whxp).
Published `plist` 5+ / 6+ fixes the binary plist recursion issue but removes
the default export that those consumers import. The root override selects the
local `@pulpo/plist` wrapper in `scripts/security/vendor/plist`, which depends
on `plist@^6.0.1` and re-exports both named and default exports for ESM and
CommonJS callers. Remove the wrapper once Electron Packager and `simple-plist`
adopt `plist` 5+ / 6+ natively.

For `react-native-svg`, the scoped `css-select` override selects `^7.0.0` so
`domutils` resolves to `4.1.2` (addressing
[GHSA-42h4-gpjh-8xhf](https://github.com/advisories/GHSA-42h4-gpjh-8xhf) and
[GHSA-67qx-9g9r-35qr](https://github.com/advisories/GHSA-67qx-9g9r-35qr)).
The scoped `jsdom` override selects `parse5@^8.1.1` alongside
`hast-util-from-html@2.1.0`
([GHSA-wp8c-jm64-5g84](https://github.com/advisories/GHSA-wp8c-jm64-5g84)),
and `es-toolkit` is updated to `1.54.0`
([GHSA-mc5p-3gj7-h877](https://github.com/advisories/GHSA-mc5p-3gj7-h877)).

## Withdrawn Picomatch advisory

GitHub withdrew [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf)
on November 18, 2026. npm's audit feed still reports it and marks Picomatch's
dependents high severity. The CI audit accepts that result only when it is the
sole high or critical advisory and the GitHub Advisory API confirms the
withdrawal. Remove `audit.mjs` and restore the direct
`npm audit --audit-level=high` command once npm stops reporting this advisory.

## Temporary node-gyp pin for tar 8

Published node-gyp still uses tar 7. The tar 8 extraction API takes the
download stream as an input option, so overriding tar alone breaks Node and
Electron header downloads. The scoped `@electron/rebuild` override pins the
source archive from [node-gyp PR #3396](https://github.com/nodejs/node-gyp/pull/3396).
That proposed patch adapts the download path to the tar 8 API and requires
tar 8.0.2 or later. Remove the pin once Electron Rebuild resolves a published
node-gyp release with the tar 8 migration.

## Engine.IO client WebSocket dependency

Engine.IO Client 6.6.8 still declares `ws ~8.21.0`. The scoped root override
selects `ws ^8.23.0` to address
[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr).
Remove it once the client can resolve a patched ws release on its own.

## Zod collection validation and Expo compatibility

Direct consumers now require Zod 4.6.7 or later to address
[GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5).
Oversized arrays, maps, and sets with upper size bounds are rejected before
validating their elements. Unconstrained collections still need application
limits; upgrading does not impose a universal collection-size limit.

Expo CLI 57.0.17 still requests Zod `^3.25.76`, which has no patched release.
The scoped `@expo/cli` override selects Zod `^4.6.7`. The CLI's runtime Zod
consumers use APIs supported by both major versions: devtools plugin metadata,
plugin output validation, and MCP command schema construction. Regression tests
load those actual CLI modules and cover valid and invalid metadata, text/audio/
image output, typed command parameters, command enums, strict objects, and JSON
Schema conversion. They also verify early rejection through each direct
consumer's installed Zod, synchronously and asynchronously. Recheck these paths
when Expo CLI changes, and remove the scoped override when Expo requests a
patched Zod version itself. The collection regression parses elements beyond
the upper bound against the previous Zod 4.4.3 release.

## Undici response handling

The server requires Undici `^8.12.2`; the lockfile selects 8.12.3 and updates
the existing 7.x and 6.x consumers to 7.30.1 and 6.29.1. Each remains on its
existing major version. These patches address
[GHSA-xjj6-f33q-929c](https://github.com/advisories/GHSA-xjj6-f33q-929c),
[GHSA-4qv8-2p9j-2685](https://github.com/advisories/GHSA-4qv8-2p9j-2685), and
[GHSA-f72v-6w45-q472](https://github.com/advisories/GHSA-f72v-6w45-q472).

Regression tests resolve Undici through the server, Electron downloader,
semantic-release GitHub plugin, and node-gyp. Each runs in a child process and
checks an ordinary response, then a malicious response with six content
encodings and an early connection close. The fetch rejection must be handled
without an unhandled stream error terminating the process. This follows
[upstream's regression](https://github.com/nodejs/undici/commit/07ded49).
The previous 8.10.2, 7.30.0, and 6.29.0 releases fail this crash regression.

## Electron certificate mitigation

The desktop application pins Electron 43.8.3, which includes the certificate
distrust mitigation for
[GHSA-jr5w-w6x2-84p9](https://github.com/advisories/GHSA-jr5w-w6x2-84p9).
The CI audit continues to check development dependencies because Electron is
declared as a build dependency but ships as the desktop application's runtime.

## Release-note Handlebars compiler

The lockfile updates Handlebars from 4.7.9 to 4.7.10 within
`conventional-changelog-writer`'s existing dependency range. This fixes the
critical [AST type confusion](https://github.com/advisories/GHSA-8r5x-fm3f-whwj)
and [own property check bypass](https://github.com/advisories/GHSA-p8wg-vrv2-v86f)
advisories, as well as the
[inline precompiled template embedding](https://github.com/advisories/GHSA-xw65-4hp5-5hc7)
advisory. No new override is required.

Regression tests resolve Handlebars through the changelog writer, reject a
malformed `Program.blockParams` in both compilation APIs, and verify that a
prototype's own `constructor` remains inaccessible even when prototype methods
are allowed. An integration test generates release notes through
`@semantic-release/release-notes-generator` and checks the summary and GitHub
commit/comparison links.

## Temporary braces fork

As of October 3, 2026, braces 3.0.3 is the latest published release and all
published versions are affected by
[CVE-2026-93687 / GHSA-vfj7-8cjw-p6xm](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm).
Recursive AST walkers can exhaust the call stack on deeply nested input under
the existing 10,000-character limit. This propagates through micromatch into
Metro, Expo, React Native, and semantic-release.

The root override selects the local `@pulpo/braces` fork in `vendor/braces`.
Its runtime files and MIT license are copied verbatim from
[`28d440b5dd449dbf1fe6f3506cf94ecca4d02660`](https://github.com/FSDevelop/braces/commit/28d440b5dd449dbf1fe6f3506cf94ecca4d02660),
the head of [upstream PR #72](https://github.com/micromatch/braces/pull/72).
**This is an unmerged proposed fix, not a published or maintainer-approved
release.** The fork caps brace and parenthesis nesting and caller-supplied AST
depth at 100 and rejects cyclic AST parent chains. Stricter `maxDepth` options
are honored; larger values cannot disable the cap. The source also includes
upstream's unreleased fixes for unpaired quotes and range/set expansion.
Only the package manifest is customized: a private name/version, the existing
fill-range dependency and Node requirement, and no lifecycle scripts.

The separate package identity distinguishes this reviewed source from the
vulnerable npm release, which still has version 3.0.3 even in the proposed fix.
An archive override alone continued to flag its version and downstream
consumers in npm audit. Vendoring makes the actual patched source reviewable
in this repository and works with `npm ci --ignore-scripts`; it does not rely
on suppressing advisories or patching node_modules after installation.

Regression tests resolve braces through each Metro and semantic-release
micromatch consumer. They cover 4,000-level malicious patterns, caller-supplied
ASTs, the 100/101 depth boundary, fractional and oversized limits, cyclic
parents, and ordinary expansion, escaping, and glob matching. Replace the
local fork and override with a published fixed braces release once available,
then rerun these tests and both full and production audits.

## Temporary decode-uri-component fork

As of October 30, 2026, Expo Router 57 parses deep-link and URL query strings
with query-string 7.1.3, which requests decode-uri-component `^0.2.2`. Every
0.2.x release is affected by
[GHSA-vcc3-ghjq-m6fr](https://github.com/advisories/GHSA-vcc3-ghjq-m6fr) and
[GHSA-qr28-fpjm-wq7f](https://github.com/advisories/GHSA-qr28-fpjm-wq7f).
Malformed percent-encoded runs make the fallback decoder superlinear: about
3 KB of input blocks the JavaScript thread for five seconds, and longer input
overflows the stack. The fixed 0.5.1 release is ESM-only, so query-string 7
cannot `require` it, and no Expo Router 57 release drops query-string 7.

The root override selects the local `@pulpo/decode-uri-component` fork in
`vendor/decode-uri-component`. Its decoder and MIT license are copied from the
published [0.5.1 release](https://www.npmjs.com/package/decode-uri-component/v/0.5.1).
The runtime changes are a CommonJS export and the 0.2.x conversion of `+` to a
space, which query-string 7 was written against. Well-formed input still uses
the built-in `decodeURIComponent`. For malformed runs, 0.5.1's
corrected output replaces some of 0.2.2's inconsistent output: 0.2.2 sometimes
left valid neighboring sequences encoded or decoded a sequence twice.

Regression tests resolve the decoder through Expo Router's query-string copy,
then decode malformed runs directly, through `queryString.parse`, and through
Expo Router's `getStateFromPath`. Each runs in a VM with a timeout so a
superlinear hang fails safely; the previous 0.2.2 release times out at 1,000
repetitions and overflows the stack at 20,000. They also cover the 0.2.x
decoding contract and ordinary query parsing. Replace the fork and override
when Expo Router no longer depends on query-string 7, then rerun these tests
and both full and production audits.

## Fastify multipart parser

The lockfile updates `@fastify/busboy` from 3.2.0 to 3.2.2 within
`@fastify/multipart`'s existing dependency range. This fixes
[CVE-2026-19484](https://github.com/advisories/GHSA-xjh9-v7x6-24jw) and
[CVE-2026-19481](https://github.com/advisories/GHSA-x8mw-p69m-v3mx).
Regression tests resolve the parser through Fastify multipart and exercise
ordinary and prototype-named headers with ordinary, 252-byte, and oversized
boundaries, plus a fragmented 252-byte boundary mismatch. Each parser runs in
a child process with a timeout so a synchronous
boundary-search infinite loop fails safely.

## Temporary node-forge pin

As of October 2, 2026, node-forge 1.4.0 is the latest published release and is
affected by [CVE-2026-85393 / GHSA-86w9-cpqp-85rv](https://github.com/advisories/GHSA-86w9-cpqp-85rv).
It accepts unconsumed elements in the nested DigestAlgorithm sequence during
RSA PKCS#1 v1.5 signature verification. npm reports this high-severity issue
through node-forge, @expo/cli, @expo/code-signing-certificates, expo, and
react-native-passkeys.

The root override temporarily selects the source archive for
[`ceba34402e329f0365134f23fe19898756527d65`](https://github.com/digitalbazaar/forge/commit/ceba34402e329f0365134f23fe19898756527d65)
from [upstream PR #1152](https://github.com/digitalbazaar/forge/pull/1152).
**This is an unmerged proposed fix, not a published or maintainer-approved
release.** Compared with v1.4.0, its only runtime change checks the nested
sequence's element count; the other changes are a regression test, changelog,
and prerelease version. The full commit and lockfile SHA-512 integrity pin the
archive. Installation needs neither Git nor a patch lifecycle script, including
when CI uses `npm ci --ignore-scripts`.

The regression tests resolve node-forge separately from both Expo consumers.
They reject extra nested elements with and without NULL parameters, duplicate
NULL parameters, and extra outer elements. They also accept legitimate SHA-256
signatures with and without NULL parameters, reject a mismatched digest, and
exercise Expo certificate generation, validation, and signing with independent
verification using Node's crypto API. The malformed nested cases fail against
the previously installed 1.4.0 release.

Audit results are advisory/version metadata, not proof that an unreleased
revision is secure. Keep these behavior tests even when npm audit reports no
high or critical findings. Replace the archive override with a published fixed
release when one is available, rerun the tests and both full and production
audits, and remove the override if Expo's dependency ranges resolve that release
without it. Moderate findings are outside this change's scope.

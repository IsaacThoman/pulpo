# Pulpo Mobile

Pulpo Mobile is the iOS 26 and Android member client for a Pulpo instance. It
uses Expo SDK 57, Expo Router, React Native 0.86, TanStack Query, Zustand,
SQLite, SecureStore, FileSystem, and Socket.IO. iOS uses SwiftUI and Liquid
Glass; Android uses Jetpack Compose Material 3 Expressive through `@expo/ui`,
with dynamic system colors and native fields, buttons, switches, contextual menus
and dialogs. Chat history uses the same sliding conversation layout as iOS;
folders expand inline, and model selection opens beneath the toolbar title.

Generated `ios/` and `android/` projects are intentionally ignored. Continuous
Native Generation recreates them from `app.config.ts` and the installed config
plugins.

## Apple Shortcuts

The iOS app supports Siri and eight composable Shortcuts actions for asking
questions, starting and continuing chats, finding conversations, choosing models,
returning replies, and opening the app. See [Apple Shortcuts](SHORTCUTS.md) for
workflow examples, privacy behavior, and native validation instructions.

## Local development

From the repository root, install dependencies and start the supported local
stack:

```bash
npm install
docker compose up --build -d
EXPO_PUBLIC_DEFAULT_INSTANCE_URL=http://localhost:8080 npm run dev:mobile
```

Choose an iOS 26 simulator from Expo CLI. The iOS simulator reaches the host's
Compose gateway through `localhost`. The development build permits local HTTP;
production instance switching accepts HTTPS only.

The bearer session token is placed in platform secure storage through SecureStore.
Apple Shortcuts uses a separate app-private, device-only Keychain session snapshot
that is cleared with the main session.
The active instance, preferences, cached queries, drafts, cursors, search index,
outbox, and attachment metadata are stored in namespaced SQLite tables. Cached
attachment bytes use the app cache and are evicted by the configured LRU quota.

### Open in Pulpo on iOS

Pulpo registers as an alternate document viewer for all regular file types,
including images. Select Pulpo from a source app's **Open in…** or compatible
file share menu. It opens the New Chat page and appends the file to the existing
composer without sending a message. Text, attachments, and settings already in
that draft remain intact; importing from an existing chat leaves its draft saved.

The native importer coordinates file access, keeps original bytes and filenames,
and stages a private copy while login and draft hydration finish. Files use the
normal six-attachment limit, instance upload size limit, previews, and retries.
Unknown extensions are accepted as generic files; folders and empty files are
rejected. Pending imports are isolated from account changes.

This uses iOS document opening, not a Share Extension. Availability and multiple
file delivery depend on the source app. Plain text and website shares are not
handled. A new native build is required for the document registration and local
Expo module to take effect.

### HTML attachment previews on iOS

Quick Look never runs scripts, so HTML attachments open in a sandboxed web view
instead. Each page is served with the same `SANDBOX_CSP` as the web preview
sandbox, which gives it an opaque origin with no cookies, storage, or native
bridge. Tapped links open in Safari View Controller. Pages over 10 MB, and
binaries built before the web preview, fall back to Quick Look. See
[the validation notes](e2e/html-preview-validation.md) for the security checks
and the seeded flash card example.

### iPhone Duo

On iPhone Duo, iOS 27.1 moves the status bar into a vertical bar on one side of
the screen and reserves that column in the safe area. The chat header stays
beside the column, and its temporary chat and expiration buttons stack into a
vertical capsule that hangs below the header row. The transcript and composer
run under the column, which is empty below the camera and status bar. iOS
frosts a pill behind the status bar while content passes under it. Screens
with native navigation bars keep their content out of the column, because UIKit
moves their bar buttons into it. When the device is half open, the persistent
sidebar fills the page before the fold and the chat fills the page after it.
Both keep the fold's margin clear.

The native `DisplayGeometryView` reports the vertical bar edge and the system's
reserved regions: occlusions for the camera and status bar, and divisions for
the fold. It looks these APIs up at runtime, so the module still builds with
older SDKs, and earlier systems report neither. `src/displayGeometry.ts` turns
the report into layout. Check changes to the chat layout in the iPhone Duo
simulator's closed, open, and half-open poses.

### Files and the document editor

Files screens live in `src/features/files`; [docs/files.md](../../docs/files.md#mobile)
describes how documents sync and stay on the device. Documents are edited by the
web's TipTap editor running in the native `pulpo-doc-editor` view (a
`WKWebView` on iOS, a `WebView` on Android). Markdown, documents, spreadsheets, and presentations have
separate pages in `editor/`. Run `npm run build:editor -w @pulpo/mobile` after
changing a page or its shared dependencies. Commit the small digest manifest
`src/features/files/editor/editorPages.generated.ts`. Native builds compile the
pages directly into bundle resources and reject stale manifests. Keep the
generated HTML in ignored `editor/dist/` out of Metro and git. To smoke test
with Playwright installed, run `node scripts/test-editor-pages.mjs` and
`node scripts/test-editor-pages.mjs webkit` here after building the pages.
Page and native host changes require a new native build. The local
acceptance setup (a disposable account, a gateway that can drop the connection,
and a second device editing alongside) is described in
[the Files validation notes](e2e/files-validation.md).

### Android development

Install Android Studio, an Android 17 / API 37 system image, SDK Platform 37,
Build Tools 37.0.0, and JDK 21. Set `ANDROID_HOME` to your Android SDK directory
and `JAVA_HOME` to your JDK. Start an emulator in Android Studio's Device Manager.

```bash
adb reverse tcp:8080 tcp:8080
adb reverse tcp:8081 tcp:8081
EXPO_PUBLIC_DEFAULT_INSTANCE_URL=http://localhost:8080 npm run dev:android
```

The first command forwards the local Pulpo gateway, and the second forwards
Metro. Use the actual server port if your stack runs elsewhere. If Metro does
not connect, set **Debug server host & port for device** in the development
menu to `localhost:8081`, then reload. USB Android devices support the same
forwarding workflow. `10.0.2.2` is also available on standard Android emulators.

The generated project targets API 37 and supports the Expo SDK's minimum
Android version. Material colors follow the wallpaper on Android 12+
and use the bundled Material palette on older versions. The app supports system
Back, edge-to-edge insets, keyboard resizing, rotation, and the existing wide
layout. Files open using a native Android viewer with a temporary read grant;
sharing uses Android's sharesheet with the actual attachment bytes.

Platform UI lives in `src/platform/MaterialUI.android.tsx`. Android-only view
implementations use Metro's `.android.tsx` resolution, leaving the SwiftUI
implementations available to iOS. Keep business logic, server operations, cache,
drafts, and queue state shared between platforms.

### Dictation

When the instance administrator enables Dictation and configures its Groq key,
the chat composer shows a microphone on iOS and Android. Tap to record: the
toolbar rolls away to a live loudness waveform with an elapsed timer, which turns
amber in the last 10 seconds. Tap the checkmark to insert the transcript at the
cursor, or the X to discard the recording. Selected text is replaced;
if the draft changed in the meantime, the transcript is appended to the latest
text. Review or edit the result and send it manually. Recording stops after
90 seconds. Dictation also works while editing messages and queued messages.

Microphone permission is requested on first use. Cancellation, leaving the draft,
or backgrounding the app discards the recording. Audio is temporary, never queued
for offline delivery, and removed after the attempt. Instance dictation billing
applies just as on web. Older servers without the capability flag hide the control.
Adding the native audio module requires rebuilding the app, not just updating its
JavaScript bundle. See `e2e/dictation-validation.md` for local acceptance testing.

## Configuration and validation

`EXPO_PUBLIC_DEFAULT_INSTANCE_URL` is compiled into the client. It is public
configuration, never a secret. Copy `.env.example` to `.env.local` when a
persistent local override is useful.

The build always includes `pulpo.baby` for native passkeys. The HTTPS hostname
from `EXPO_PUBLIC_DEFAULT_INSTANCE_URL` is also included. Add more native
relying-party domains with a comma-separated `PULPO_IOS_PASSKEY_DOMAINS` value
before prebuilding or signing:

```bash
PULPO_IOS_PASSKEY_DOMAINS=chat.example.com,pulpo.company.test npm run prebuild -w @pulpo/mobile
```

This generates matching `webcredentials:` associated-domain entitlements and
exposes the same allow-list to runtime selection. Each domain must serve the
Pulpo AASA document for Apple team `PX72AL9366` and bundle
`com.isaacthoman.pulpo`. Instances not compiled into the app remain supported
through the authorization-code-with-PKCE browser flow. Changing an instance's
canonical `PUBLIC_URL` hostname invalidates passkeys registered for the old
hostname.

### Android passkeys and verified links

Native Android passkeys require the app's real signing certificate and a
verified HTTPS domain. Before building, set `PULPO_ANDROID_PASSKEY_DOMAINS` to
the comma-separated hostnames configured for that signed build. On each server,
set `PULPO_ANDROID_CERTIFICATE_FINGERPRINTS` to the comma-separated SHA-256
certificate fingerprints (colon-separated or plain hex). For Google Play use
the **app signing** certificate, which differs from the upload certificate.

The API and gateway serve `/.well-known/assetlinks.json` for package
`com.isaacthoman.pulpo`. The same certificate allow-list validates Android
Credential Manager origins during native passkey ceremonies; browser passkey
origin checks remain scoped to the HTTPS site. Multiple fingerprints support
certificate rotation. With no configured certificates, the endpoint returns
an empty list and grants no app association.

Unlisted instances use the browser flow with PKCE. The default Android build
has no native-passkey domains until release signing is configured. Local HTTP
fixtures exercise password authentication; they cannot verify production
Credential Manager or HTTPS App Links.

```bash
npm run mobile:typecheck
npm test -w @pulpo/mobile
npm run mobile:export
npx expo-doctor@latest apps/mobile
```

To regenerate native projects for inspection, run `npm run prebuild -w
@pulpo/mobile`. Do not commit the generated directories.

## Quiet device deployment

From the repository root, build, install, and launch an optimized Release build
on Isaac's iPhone with:

```bash
npm run deploy:iphone
```

Routine Expo and Xcode output is written to `/tmp/pulpo-ios-deploy.log`. A
failed deployment prints only the final 80 lines. Override the defaults with
`PULPO_IOS_DEVICE`, `PULPO_IOS_CONFIGURATION`, `PULPO_INSTANCE_URL`, or
`PULPO_IOS_DEPLOY_LOG`.

The command snapshots the invoking worktree into
`~/.cache/pulpo/iphone-build/checkout` and builds there, so all worktrees reuse
the same source path, dependencies, generated iOS project, and Xcode DerivedData.
It includes tracked edits, non-ignored untracked files, and root/mobile `.env*`
files; files absent from the next worktree are removed from the snapshot.
Unchanged source files retain their build-directory timestamps. Generated output
and other ignored files are not copied. The original worktree is not modified.

The first deployment installs dependencies with `npm ci` and generates the
native project. Later deployments refresh dependencies when package manifests,
the lockfile, repository npm configuration, or Node/npm versions change, using an
incremental `npm install --no-save` so unchanged packages keep their files. This
matters because most native sources (React Native, Expo modules) are CocoaPods
path pods inside `node_modules`, and Xcode recompiles a pod whenever its files
are replaced. Expo's native fingerprint checks resolved app configuration,
native dependencies, plugins, and assets; native changes trigger a clean iOS
prebuild. The installed `ios/Pods` and `Podfile.lock` are kept across that clean
prebuild and `pod install` runs afterwards, so only pods whose spec changed are
reinstalled. The shared contracts and client-core packages are rebuilt from the
snapshot before every deployment.

Switching between worktrees whose lockfile or native inputs differ still costs
an incremental install or prebuild plus the Xcode work for what actually changed.

A process lock serializes the entire snapshot/build/install/launch sequence.
Another deployment waits without changing the active build or its log. Python 3,
Node/npm, Git, and the existing Apple build tools must be available. To choose
another persistent location, set `PULPO_IOS_BUILD_ROOT` to an empty directory
outside your source checkouts and use that same value across worktrees.

Xcode names its DerivedData directory after the workspace path, so this command
only ever produces one. Per-worktree DerivedData directories still appear when a
worktree runs an older `deploy:iphone` that builds in place, or when
`npm run ios -w @pulpo/mobile` / `expo run:ios` is run inside a worktree; those
are not removed automatically. This command does not enable ccache or modify
Xcode's global settings.

Test deployment orchestration without building or installing an app:

```bash
python3 apps/mobile/scripts/deploy-iphone_test.py
```

Set `PULPO_IOS_SIMULATOR=1` with a simulator UDID in `PULPO_IOS_DEVICE` to
install on a simulator instead. The app is launched with `simctl` rather than
`devicectl`.

## App Store screenshots

`screenshots:app-store` captures the App Store screenshot set against
pulpo.baby with a screenshot account. It runs one simulator for each App Store
Connect display category: iPhone with Dynamic Island (large and medium),
iPhone with Face ID (large and medium), iPhone with Home Button, iPhone Duo
(open), and iPad 13-inch and 11-inch in landscape.

```bash
PULPO_SCREENSHOT_EMAIL=… PULPO_SCREENSHOT_PASSWORD=… npm run screenshots:app-store -w @pulpo/mobile
```

The script:

- Reads the account's default model and favorites. The account should follow
  the instance defaults, so the screenshots show prod's current defaults. The
  script warns when the account overrides them.
- Asks the screenshot question once through the API so every device shows the
  same fresh answer. It uses a favorite other than the default (Anthropic's
  when there is one) with Agent mode, and deletes the chat from the previous
  run. The account needs a balance.
- Builds a Release simulator app through the shared build directory used by
  `deploy:iphone` (see above), then installs it fresh on each simulator.
  These simulators are named `Pulpo Screenshots <device>`. The iPad
  runs sign in in portrait and capture all screens in landscape.
- Drives the app with [agent-device](https://github.com/callstack/agent-device),
  which is installed on first use under `~/.cache/pulpo`. It captures dark-mode
  PNGs at native resolution with a 9:41 status bar into
  `apps/mobile/app-store-screenshots/<device>/` (ignored by Git).

Each device gets a sign-in screen, a new chat on the default model, the model
picker, a temporary chat, the chat list, and the answer. On iPad and the open
iPhone Duo, the chat list is always visible as a sidebar, so those devices skip
the separate chat-list shot. Use `--devices`, `--shots`, `--reuse-answer`
(skip asking again), and `--skip-build` to rerun parts. `--help` lists every
option. For sign-in screenshots alone, use `--shots 06-sign-in` without
account credentials. To use a bound agent-device command, set
`PULPO_SCREENSHOT_DEVICE_COMMAND` to its executable path and select its
simulator with `--devices`. With `--skip-build`, `PULPO_SCREENSHOT_APP`
can select a previously built app bundle.

## GitHub Actions releases

Both platforms build directly on GitHub runners using Expo prebuild and the
native toolchain. No Expo account, EAS project, or Expo cloud build is needed.
The bundle/package identifier is `com.isaacthoman.pulpo`.

The `testflight` job in `.github/workflows/release.yml` builds the semantic
release tag with Xcode and uploads it to TestFlight using the `testflight`
GitHub environment. Its Apple team is `PX72AL9366`. App Store metadata is
versioned in `store.config.json`; credentials belong in GitHub secrets.

### Android signing setup

Create a GitHub environment named `google-play` under repository Settings →
Environments. Add these environment secrets:

| Secret | Value |
| --- | --- |
| `ANDROID_UPLOAD_KEYSTORE_BASE64` | Base64-encoded Android upload keystore |
| `ANDROID_UPLOAD_STORE_PASSWORD` | Keystore password |
| `ANDROID_UPLOAD_KEY_ALIAS` | Upload key alias, such as `pulpo-upload` |
| `ANDROID_UPLOAD_KEY_PASSWORD` | Password for that key |
| `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` | Google service account JSON key; only needed for automatic uploads |

If no upload key has been registered for this app, generate one outside the
repository with JDK 21's `keytool`. If a key is already registered, reuse it.
Keep a secure backup of the keystore and passwords.

```bash
mkdir -p "$HOME/.pulpo-signing"
chmod 700 "$HOME/.pulpo-signing"
keytool -genkeypair -v -storetype JKS \
  -keystore "$HOME/.pulpo-signing/upload.keystore" \
  -alias pulpo-upload -keyalg RSA -keysize 3072 -validity 10000
chmod 600 "$HOME/.pulpo-signing/upload.keystore"
base64 < "$HOME/.pulpo-signing/upload.keystore" | \
  gh secret set ANDROID_UPLOAD_KEYSTORE_BASE64 --env google-play --repo IsaacThoman/pulpo
```

Set the other secrets in GitHub's UI or with `gh secret set NAME --env
google-play --repo IsaacThoman/pulpo`, which prompts for the value. Do not commit
keys, passwords, or service account JSON to the repository.

### First Play Store bundle

After the workflow is merged, open Actions → **Android release** → **Run
workflow**. Select the branch or tag to build, enter its app version, and leave
**Upload to Google Play internal testing** unchecked. The workflow installs
JDK 21 / SDK 37, builds the shared packages, prebuilds Android, and runs Gradle
`bundleRelease assembleRelease` together. It overrides Expo's debug signing
default and verifies both the `.aab` and universal `.apk` against the upload
certificate before saving the artifacts. APK verification uses `apksigner`.

Download the `Pulpo-<version>-Android-<versionCode>` artifact and upload its
`.aab` to Play Console → Pulpo → Testing → Internal testing. Enroll in Play App
Signing using a Google-generated app-signing key. Finish the first release
setup in Play Console before enabling the API upload action.

The app version comes from the workflow input or semantic release. Version
codes use seconds since January 1, 2024, and are regenerated for reruns. All
Android runs are serialized. If an existing Play upload used a higher version
code, adjust this scheme before uploading; Google requires increasing codes.

### Automatic uploads and releases

Enable the [Google Play Android Developer API](https://developers.google.com/android-publisher/getting_started)
in a Google Cloud project, create a service account and JSON key, then invite
its email through Play Console → Users and permissions. Grant access to Pulpo
with **View app information (read-only)** and **Release apps to testing tracks**.
Store the JSON as `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON` in `google-play`.

Run **Android release** from `main` or a release tag with upload checked to
send a new bundle to the `internal` track. When running from a tag, the version
input must match it: tag `v1.2.3` requires version `1.2.3`. Other branches can
build downloadable artifacts with upload unchecked. Keep the manual run's
status `draft` while the app's first release is being set up. Once the app is
ready for tester distribution, use `completed`.
The artifacts are saved before upload, so upload failures still leave a
downloadable signed bundle and APK.

Android uses the same automatic trigger as iOS: each new semantic release
from a push to `main` builds that exact tag, uploads to internal testing, and
attaches `Pulpo-<version>-Android.apk` plus its `.sha256` checksum to the
GitHub release alongside the desktop assets. GitHub publishing and Play upload
run independently after the build, so a Play upload failure does not block APK
publishing. Obtainium can track `https://github.com/IsaacThoman/pulpo` and install
the APK directly; the `.aab` is for Google Play.
The repository's default branch does not control this trigger, and pushes to
`dev` do not release either mobile app. Configure the `google-play` credentials
before promoting this workflow to `main`.

Automatic releases default to `completed`, making them available to internal
testers. The optional repository variable `ANDROID_RELEASE_STATUS=draft` can
hold automatic uploads as drafts during initial Play setup. Promote a tested
release to closed testing or production in Play Console.

For a manual APK publication, select the release tag in **Android release**,
enter the matching version, and enable **Attach APK to the existing GitHub
release**. The workflow verifies that the checkout matches the tag's commit;
the GitHub release must already exist. Leave that option unchecked for builds
that should only produce downloadable Actions artifacts.

GitHub APK updates must keep using the same signing key. These APKs use the
configured upload key; Google Play signs delivered APKs with its app-signing
key. If those certificates differ, Android cannot install one channel's APK
as an update to the other channel's installation. Keep a backup of the upload
key for future GitHub releases, even if the Play upload key is later reset.

For native Android passkeys, configure the server's
`PULPO_ANDROID_CERTIFICATE_FINGERPRINTS` with the **Play app-signing certificate**
SHA-256 fingerprint, then set `PULPO_ANDROID_PASSKEY_DOMAINS=pulpo.baby` in the
`google-play` environment before building. Verify `assetlinks.json` and test
passkeys and shared links with the Play-installed app. The upload certificate
is a different key. To support GitHub APK installations too, include the upload
certificate's SHA-256 fingerprint in the server allowlist. Leaving the domains
unset uses browser authentication.

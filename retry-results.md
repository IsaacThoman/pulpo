# Retry with the iOS keyboard up

Tapping **Try again** should start one version and dismiss the keyboard. In an early build the first tap on a failure or stopped response sometimes only dismissed the keyboard. The new PR revision lets Pressable handle taps inside an iOS context menu and dismisses the keyboard at touch-up.

These are debug simulator recordings. The iPhone 17 Pro ran iOS 26.5 and the iPhone 18 Pro Max ran 27.2. The isolated builds came from main `5dc39927d`, the earlier PR `e6a6ccb34` and the fix `c7b74d8a8`. The API and worker were local. A deterministic test provider held requests open, with or without an initial chunk. All devices used a disposable account.

## Taps and requests

I focused the empty composer and waited for the keyboard. The first timestamp is just before locating Try again and issuing a single tap. The second is when the simulator command returned. The request column is the time a matching POST reached the gateway. I checked the current version's response ID, HTTP result and live provider requests. When two devices pressed together, their versions belonged to different chats. Times are UTC. The elapsed time of the tap command includes locator and device overhead.

| Build | iOS | Starting state | Tap started | Tap returned | Request | Result | Capture |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Main | 26.5 | Empty failure | 04:29:20.331 | 04:29:20.921 | None | Unchanged | [Before](retry-main-empty-before.png) · [After](retry-main-empty-after.png) · [Video](retry-main-empty.mp4) |
| Main | 27.2 | Stopped | 04:29:05.920 | 04:29:06.508 | 04:29:06.423 | 202 · v4 → v5 | [Before](retry-main-stop-before.png) · [After](retry-main-stop-after.png) · [Video](retry-main-stop.mp4) |
| Main | 27.2 | Stopped | 04:29:34.643 | 04:29:35.268 | 04:29:35.162 | 202 · v5 → v6 | [Before](retry-main-stop-b-before.png) · [After](retry-main-stop-b-after.png) · [Video](retry-main-stop-b.mp4) |
| Earlier PR | 26.5 | Empty failure | 04:30:44.976 | 04:30:45.578 | None | Unchanged | [Before](retry-pr-empty-before.png) · [After](retry-pr-empty-after.png) · [Video](retry-pr-empty.mp4) |
| Earlier PR | 27.2 | Stopped | 04:30:31.222 | 04:30:31.816 | None | Unchanged | [Before](retry-pr-stop-before.png) · [After](retry-pr-stop-after.png) · [Video](retry-pr-stop.mp4) |
| Fix | 26.5 | Empty failure | 04:31:47.051 | 04:31:47.670 | 04:31:47.597 | 202 · v4 → v5 | [Before](retry-pass-empty-before.png) · [After](retry-pass-empty-after.png) · [Video](retry-pass-empty.mp4) |
| Fix | 27.2 | Stopped | 04:31:35.764 | 04:31:36.397 | 04:31:36.291 | 202 · v7 → v8 | [Before](retry-pass-stop-before.png) · [After](retry-pass-stop-after.png) · [Video](retry-pass-stop.mp4) |
| Fix | 26.5 | Empty failure | 04:32:05.277 | 04:32:05.912 | 04:32:05.809 | 202 · v5 → v6 | [Before](retry-pass-empty-b-before.png) · [After](retry-pass-empty-b-after.png) |
| Fix | 26.5 | Empty failure | 04:32:12.677 | 04:32:13.285 | 04:32:13.171 | 202 · v6 → v7 | [Before](retry-pass-empty-c-before.png) · [After](retry-pass-empty-c-after.png) |
| Fix | 26.5 | Empty failure | 04:32:20.032 | 04:32:20.651 | 04:32:20.539 | 202 · v7 → v8 | [Before](retry-pass-empty-d-before.png) · [After](retry-pass-empty-d-after.png) |
| Fix | 27.2 | Stopped | 04:32:05.279 | 04:32:05.911 | 04:32:05.809 | 202 · v8 → v9 | [Before](retry-pass-stop-b-before.png) · [After](retry-pass-stop-b-after.png) |
| Fix | 27.2 | Stopped | 04:32:13.353 | 04:32:14.028 | 04:32:13.919 | 202 · v9 → v10 | [Before](retry-pass-stop-c-before.png) · [After](retry-pass-stop-c-after.png) |
| Fix | 27.2 | Stopped | 04:32:21.476 | 04:32:22.117 | 04:32:22.002 | 202 · v10 → v11 | [Before](retry-pass-stop-d-before.png) · [After](retry-pass-stop-d-after.png) |
| Fix | 26.5 | Empty failure | 04:33:04.163 | 04:33:04.940 | 04:33:04.792 | 202 · v1 → v2 | [Before](retry-flow-26-keyboard-2.png) · [After](retry-flow-26-live-2.png) · [Video](retry-flow-26.mp4) |
| Fix | 26.5 | Stopped | 04:33:13.041 | 04:33:14.022 | 04:33:13.906 | 202 · v2 → v3 | [Before](retry-flow-26-keyboard-3.png) · [After](retry-flow-26-live-3.png) · [Video](retry-flow-26.mp4) |
| Fix | 27.2 | Stopped | 04:33:33.781 | 04:33:34.429 | 04:33:34.329 | 202 · v1 → v2 | [Before](retry-flow-27-keyboard-2.png) · [After](retry-flow-27-live-2.png) · [Video](retry-flow-27.mp4) |
| Fix | 27.2 | Stopped | 04:33:42.171 | 04:33:42.822 | 04:33:42.702 | 202 · v2 → v3 | [Before](retry-flow-27-keyboard-3.png) · [After](retry-flow-27-live-3.png) · [Video](retry-flow-27.mp4) |

- On main the empty failure needed a [second tap](retry-main-second.png). Main's two stopped-response controls worked. On the earlier PR, a second tap with the keyboard down started the [empty failure retry](retry-pr-empty-second.png) and the [stopped retry](retry-pr-stop-second.png).
- With the fix, all 12 attempts submitted one POST each. Every POST reached the gateway before the tap command returned. In the two fresh conversations the first retry created version 2, and stopping that reply and retrying with the keyboard up created version 3. The provider received four calls for these four taps. The stops left no open streams.
- [iOS 26.5 after both stops](retry-flow-26-end-3.png) · [iOS 27.2 after both stops](retry-flow-27-end-3.png). The text “Version N is streaming” is emitted by the test provider. The numeric version buttons and Stop or Try again identify the current state.


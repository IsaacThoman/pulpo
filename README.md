# iOS chat verification

Start with [two answers running together](walk-parallel.mp4), [retry with the keyboard up](walk-retry.mp4) and [the saved versions after relaunch](walk-review.mp4). Those three clips use all 11 PRs at the revisions below. The table links to the exact device state at each step. The [earlier passes](#earlier-passes) show how I found and retested the interaction bugs.

| Failed with partial text | Stopped on another phone | Edited prompt | Manually saved answer |
| --- | --- | --- | --- |
| <img width="170" src="walk-review-6.png" alt="The partial answer and a retry button"> | <img width="170" src="walk-review-5.png" alt="The cancelled version preserves the first line"> | <img width="170" src="walk-review-prompt.png" alt="Separate answer to the revised prompt"> | <img width="170" src="walk-review-7.png" alt="The manual answer ends with Bring a sketchbook"> |

## Three phones, one conversation

I used the running mobile app, a local API and worker, PostgreSQL, Redis and Socket.IO. One disposable account was open on an iPhone 17 Pro (iOS 26.5), iPhone 18 Pro Max (27.2) and iPhone 17e (27.2) in Simulator. The deterministic test provider holds individual streams open for text, failure or completion. A local proxy can hold a successful HTTP reply after the server accepts a write. The text “Version N is streaming” is fixture content and remains in the saved answer. Use the numbered controls and status notices to identify a version. Times are UTC, measured at the proxy. No paid calls or production data were used.

The **Park walk** conversation already contained three stopped versions from [the keyboard regression test](https://github.com/IsaacThoman/pulpo/blob/a10ac67f66ac0a6ffb9a42d2fbbbc767a446ded0/retry-results.md). I force-closed and reopened the app during the test. The three-digit numbers below identify live requests at the test provider.

| Action | API arrival | Provider streams still running | Device evidence |
| --- | --- | --- | --- |
| Retry v3 on the 17e | 04:35:22.509 · 202 | 421 | [v4 starts](walk-v4.png) |
| Regenerate v4 before it finishes | 04:35:28.398 · 202 | 421, 422 | [Long press and regenerate](walk-parallel.mp4) · [v5 appears](walk-v5.png) |
| Stop v5 on iOS 26.5 | 04:35:44.846 · 200 | 421 | [Before](walk-stop-before.png) · [after](walk-stop-after.png) |
| Retry on the 18 Pro Max with its keyboard open. Hold back the successful reply for 20.5 seconds | 04:35:48.268 · 202 upstream | 421, 423 | [Single tap](walk-retry.mp4) · [keyboard up](walk-retry-before.png) · [v6](walk-retry-after.png) · [iOS 26 Stop still centered](walk-retry-late.png) |
| Open the answer editor on the 17e | — | 421, 423 | [Open](walk-edit.mp4) · [append a new line](walk-write.mp4) |
| Edit the prompt to add “at dawn” on iOS 26.5 | 04:36:54.690 · 202 | 421, 423, 424 | [Edit prompt](walk-prompt.mp4) · [new prompt variant](walk-edited-prompt.png) |
| Deliver more text on v6, then save the original draft on the 17e | 04:37:13.997 · 201 | 421, 423, 424 | [Save](walk-save.mp4) · [draft just before saving](walk-late-text.png) · [saved v7](walk-saved.png) |
| Fail v6 after its third bullet | — | 421, 424 | [Watch the failure](walk-failure.mp4) · [error and Try again](walk-failed.png) |
| Complete the edited prompt, then the oldest version | — | 421, then none | [Watch the last two completions](walk-settle.mp4) |

The phones showed different local selections while work continued. The [17 Pro](walk-kept-ip26.png) stayed on “at dawn”, the [18 Pro Max](walk-kept-ip27.png) stayed on v6 with “Finish at the bakery”, and the [17e](walk-kept-ip17e.png) showed the saved v7 with “Bring a sketchbook”. After the runs finished, the phones followed the most recent shared selection, v7.

### What was saved

The API returned these rows after the last completion. The manual save matched the 88-character editor snapshot plus one line break and the 19-character sentence “Bring a sketchbook.” exactly. The 24-character bakery update only appeared on v6. Versions 4–7 share one user message. The revised prompt has its own user message.

| Response | ID prefix | Final state | Characters | Last sequence | Reopened on iOS 26.5 |
| --- | --- | --- | ---: | ---: | --- |
| v4 | `48fdc4e3` | Completed last | 110 | 8 | [Garden, towpath and gate](walk-review-4.png) |
| v5 | `f90afdd0` | Cancelled | 23 | 4 | [Partial and stopped notice](walk-review-5.png) |
| v6 | `9a6807d9` | Failed | 112 | 7 | [All three bullets and error](walk-review-6.png) |
| Second prompt | `728a3813` | Completed | 91 | 8 | [Sunrise and breakfast](walk-review-prompt.png) |
| v7 | `55fa1d44` | Manual save | 108 | 0 | [Exact editor text](walk-review-7.png) |

I relaunched all three apps and opened the chat from history. [17 Pro](walk-cold-ip26.png), [18 Pro Max](walk-cold-ip27.png) and [17e](walk-cold-ip17e.png) each showed v7. In the [16.6-second review](walk-review.mp4) I opened the keyboard, stepped back through v6, v5 and v4, switched prompts, then returned to v7. All five activation requests returned 200. No new provider call started.

## Code and checks

The local combined build included these independent PR heads over `dev` at `72c8911d3`. Main was `5dc39927d`. The integration branch was only for testing.

| PR | Revision | Main area |
| --- | --- | --- |
| [#1174](https://github.com/IsaacThoman/pulpo/pull/1174) | [`c7b74d8a8`](https://github.com/IsaacThoman/pulpo/commit/c7b74d8a8cf6fdfb8799f4fbc3442fb064530e14) | Parallel regeneration and first-tap retries |
| [#1175](https://github.com/IsaacThoman/pulpo/pull/1175) | [`13f0215d6`](https://github.com/IsaacThoman/pulpo/commit/13f0215d6c087ad714467a973a67575d465f382e) | Error and partial response recovery |
| [#1176](https://github.com/IsaacThoman/pulpo/pull/1176) | [`818feabe7`](https://github.com/IsaacThoman/pulpo/commit/818feabe74d91c49fafcf6a93b7b3c3aefaa22d4) | Editing unsent messages |
| [#1177](https://github.com/IsaacThoman/pulpo/pull/1177) | [`a8df6d3d8`](https://github.com/IsaacThoman/pulpo/commit/a8df6d3d8207485e3d81fe925a1e3f56f0453b70) | Cancellation and interrupted streams |
| [#1178](https://github.com/IsaacThoman/pulpo/pull/1178) | [`f0325fa3b`](https://github.com/IsaacThoman/pulpo/commit/f0325fa3b8b4921b5a4672e54c6e13c88bb49cc4) | Transcript position and keyboard insets |
| [#1179](https://github.com/IsaacThoman/pulpo/pull/1179) | [`86d631bc6`](https://github.com/IsaacThoman/pulpo/commit/86d631bc6e4e0f181a36deb1838d3a77f80aa681) | Shared model choices |
| [#1180](https://github.com/IsaacThoman/pulpo/pull/1180) | [`a45426ad3`](https://github.com/IsaacThoman/pulpo/commit/a45426ad3d203771300bb623885d43fe5c413d77) | Refreshes after parallel changes |
| [#1181](https://github.com/IsaacThoman/pulpo/pull/1181) | [`5d30d4d59`](https://github.com/IsaacThoman/pulpo/commit/5d30d4d59e170f50c6fe0d7b986c99d4ebbadad3) | Version taps on longer chats |
| [#1182](https://github.com/IsaacThoman/pulpo/pull/1182) | [`18987a320`](https://github.com/IsaacThoman/pulpo/commit/18987a320277e3feb4fb80cff387447739022ff7) | Multiline answer editing |
| [#1183](https://github.com/IsaacThoman/pulpo/pull/1183) | [`46d33e37b`](https://github.com/IsaacThoman/pulpo/commit/46d33e37be099621100286c9711fd3a0ca7dff6e) | Delayed request confirmation |
| [#1184](https://github.com/IsaacThoman/pulpo/pull/1184) | [`dbdd3203c`](https://github.com/IsaacThoman/pulpo/commit/dbdd3203c2a63cb5cce121636ecdb28784787b5e) | Stop symbol after retry |

- On Node 24.22.1, `npm test` passed 9,259 tests with 543 skipped by the default configuration. The mobile portion passed all 2,638 tests. Mobile TypeScript, repository lint and the shared package builds passed.
- The arm64 Release build for iOS Simulator compiled and its code signature verified. I used Debug builds for the interactive runs against the local fixture. No physical device, store signing, deployment or production inference was tested.
- Separate live service checks passed all 18 queue, fault and composer recovery cases. I also tested a hidden response failing before its first token and one completing with text. The API returned the error or completed answer after activation. The provider format and public API suites passed 25 and 48 cases respectively. The optional OpenCode binary was absent.
- No PR changes a dependency manifest or lockfile. The repository's existing Dependency audit job is red. The PRs link to their own check results. Skips and the audit are separate from the local test pass count.

## Earlier passes

These recordings show earlier combinations of the same PRs. They include problems caught before the last revisions. See the first section for the final three-phone run.

### Winter picnic and a missed retry

All eleven changes were present except for the final keyboard fix in #1174. The 17e [started and regenerated a reply](park-parallel.mp4) and [went back to the first reply as it grew](park-first-growing.png). On the 17 Pro, [Next and Stop](park-switch.mp4) selected only v2 with the keyboard open and ended its provider stream. On the 18 Pro Max the first retry tap [dismissed the keyboard](park-try.png) but sent no request. The [second tap](park-retry.mp4) started v3. A [partial failure and a single retry](park-retry-partial.mp4) on that phone started v4. [Stopping v4 and finishing v1](park-finish.mp4) left v4 selected.

A separate [empty failure under a manual edit](park-recovered.mp4) showed [the error and a retry action](park-recovered.png) when selected. See [the first-tap investigation](https://github.com/IsaacThoman/pulpo/blob/a10ac67f66ac0a6ffb9a42d2fbbbc767a446ded0/retry-results.md) and the **Park walk** run for the final fix.

### River walk on three phones

With #1174–1183 together, I delayed two successful HTTP replies by 20.5 seconds each.

- [Stop v2 during the first delay](https://raw.githubusercontent.com/IsaacThoman/pulpo/521b4884016831b82621cbf56e316e7f48cd2e80/lag-joint-regen-stop.mp4). The retry was received at 04:09:07.816 and the cancel at 04:09:11.491. Only v2 stopped. [17 Pro](river-stop-ip26.png) · [18 Pro Max](river-stop-ip27.png) · [17e](river-stop-ip17e.png).
- The 17e [opened the v1 editor and typed](river-write.mp4). The 18 Pro Max [regenerated twice while the editor was open](river-rapid.mp4), with the first reply withheld. New requests arrived at 04:09:54.861 and 04:09:59.524, 4.663 seconds apart.
- At 04:10:18.956 the 17e [saved v5](river-save.mp4) while three provider streams remained open. The [18 Pro Max kept v4](river-current-ip27.png). The two views contained different text by design.
- [Fail v4 and complete v3 then v1](river-failure.mp4). v4 preserved its [103 characters and the error](river-error.png), v3 completed with 88, v1 with 158 and v2 retained 23. The new v5 consisted of the 122 original characters followed by a line break and “Check the last departure.”, 148 characters on nine lines.
- [After reopening on the 17e](river-cold-ip17e.png), [switch through all five versions and back](river-review.mp4). All eight requests returned 200 in order. [Failed](river-review-1.png) · [completed](river-review-2.png) · [stopped](river-review-3.png) · [original](river-review-4.png) · [manual](river-review-8.png).

### Weekend ideas and the multiline editor

With #1174–1182 together, the 18 Pro Max [edited the original 115 characters](weekend-compose.mp4) as the other phone [received 44 more](weekend-arriving.mp4). [Saving](weekend-save.mp4) created a separate 150-character answer. The 17 Pro [selected v1 and regenerated](weekend-regen.mp4). The [third version failed with 82 characters](weekend-fail.mp4), then v1 finished with 210. [Review after relaunch](weekend-review.mp4) · [v1](weekend-restored1.png) · [v2](weekend-restored2.png) · [v3](weekend-restored3.png).

### City break, switching versions as they grow

These checks used #1174–1181. This pass predates the multiline editor and the later keyboard retry fix.

1. With the keyboard open on both phones I [switched between 2 and 40 turns](joint-cross.mp4) six times. The newest line stayed above the composer in all 12 samples. [A local tap](joint-keytap.mp4) closed only that phone's keyboard.
2. I [sent a fifth turn](joint-fifth.mp4) with Low effort and [regenerated with High](joint-regen.mp4) on the other phone. [Both versions updated](joint-switch-27.mp4). All eight taps returned 200 and the version buttons stayed at y=742 pt on iOS 27.2. Text lengths matched the sent chunks after every switch.
3. [Additional changes from a peer](joint-peer.mp4) left the selected 367-character partial answer and [its user prompt](joint-peer-two.png) visible. I [edited the user message](joint-edit.mp4), starting a third call. [Stopping that one](joint-stop-sunday.mp4) preserved 101 characters and left two active.
4. I [failed v2 and retried](joint-fail-retry.mp4) while v1 was live. The failed version kept its 429 characters. I then [manually edited the retry](joint-manual.mp4). Two calls stayed live through the edit. [Review the results](joint-review.mp4). The server stored 385 characters for v1, 429 for v2, 77 for v3 and 59 for the manual answer.

### Delays, refusals and simultaneous starts

Earlier combined checks during development included the following.

- [An HTTP 429 on first send](integrated-first.mp4) preserved the input. With a [12.5-second initial delay](integrated-pending.mp4), regenerating on the dots started a second call 27 ms after the first 202. [Retry and Stop during another delay](integrated-stop-retry.mp4) left the original running. [Edit while both run](integrated-edit-both.mp4) · [compare the empty, partial and stopped answers](integrated-failures.mp4).
- [Refuse the initial message with a retry waiting](integrated-refusal-race.mp4). The app explained that the original had not been sent and kept the limit notice visible. [Edit and send it](integrated-refusal-edit.mp4) went through the normal start endpoint with the chosen effort. No PATCH was sent to a nonexistent ID.
- [Regenerate from two phones](both-regen.mp4). The requests were 47 ms apart. Three provider calls were live. After stopping only the second, [send a follow-up on it](both-follow.mp4) while the others were still live. Its parent was the chosen v2.


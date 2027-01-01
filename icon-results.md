# Stop on a second device’s retry

The iOS 26.5 phone kept a clipped Stop glyph in three of four attempts on main (`5dc39927d`). Changing the identity of the SwiftUI button when its symbol changes kept all eight retries centered. The iOS 27.2 phone was a control.

1. Open a chat on the simulator and start a stream from a local deterministic provider.
2. Tap **Stop generating**. Wait 1.25 seconds and confirm Send returns.
3. Regenerate from the same account through the normal message API. Leave the phone untouched.
4. Wait 1.3 seconds after the request returns and take a screenshot. Take a second one after a further 2.05 seconds. Repeat without closing the chat.

The iPhone 17 Pro ran iOS 26.5 and the iPhone 18 Pro Max ran iOS 27.2. The PR build used `dbdd3203c`. The repeated runs used the same chat. Versions are numbered in the order that the server accepted them. These are small, targeted runs. The counts describe this test, not an estimate of how frequently the issue occurs for users.

## Measurements from the original 3× PNGs

The offsets below measure the horizontal and vertical position of the white square relative to the center of the dark circular background, in points. Positive offsets mean right and down. I found the bounds of the dark pixels (grayscale below 70) near the bottom right of the composer. I averaged the coordinates of the light pixels (at least 180) within a radius of 48.3% of the measured diameter and divided the offset by three. The white pixel counts matched at both samples. The button frame and accessible tap target stayed in place even when the square was clipped.

| Build and system | Version | First x, y | Later x, y | Light pixels | Evidence |
| --- | ---: | ---: | ---: | ---: | --- |
| Main, iOS 26.5 | 5 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-main-a-new.png) · [Later](glyph-main-a-late.png) · [Video](glyph-main-a.mp4) |
| Main, iOS 26.5 | 6 | 3.3, 2.8 | 3.3, 2.8 | 2164 | [First](glyph-main-b-new.png) · [Later](glyph-main-b-late.png) · [Video](glyph-main-b.mp4) |
| Main, iOS 26.5 | 7 | 4.4, 3.6 | 4.4, 3.6 | 2307 | [First](glyph-main-c-new.png) · [Later](glyph-main-c-late.png) · [Video](glyph-main-c.mp4) |
| Main, iOS 26.5 | 8 | 3.4, 2.8 | 3.4, 2.8 | 2197 | [First](glyph-main-d-new.png) · [Later](glyph-main-d-late.png) · [Video](glyph-main-d.mp4) |
| PR, iOS 26.5 | 11 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-a-new.png) · [Later](glyph-key-a-late.png) · [Video](glyph-key-a.mp4) |
| PR, iOS 26.5 | 12 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-b-new.png) · [Later](glyph-key-b-late.png) · [Video](glyph-key-b.mp4) |
| PR, iOS 26.5 | 13 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-c-new.png) · [Later](glyph-key-c-late.png) · [Video](glyph-key-c.mp4) |
| PR, iOS 26.5 | 14 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-d-new.png) · [Later](glyph-key-d-late.png) · [Video](glyph-key-d.mp4) |
| PR, iOS 26.5 | 15 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-e-new.png) · [Later](glyph-key-e-late.png) |
| PR, iOS 26.5 | 16 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-f-new.png) · [Later](glyph-key-f-late.png) |
| PR, iOS 26.5 | 17 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-g-new.png) · [Later](glyph-key-g-late.png) |
| PR, iOS 26.5 | 18 | -0.2, 0.3 | -0.2, 0.3 | 1583 | [First](glyph-key-h-new.png) · [Later](glyph-key-h-late.png) |
| Main, iOS 27.2 | 9 | 0.0, 0.3 | 0.0, 0.3 | 1583 | [First](glyph-main-27-a-new.png) · [Later](glyph-main-27-a-late.png) · [Video](glyph-main-27-a.mp4) |
| Main, iOS 27.2 | 10 | 0.0, 0.3 | 0.0, 0.3 | 1583 | [First](glyph-main-27-b-new.png) · [Later](glyph-main-27-b-late.png) · [Video](glyph-main-27-b.mp4) |
| PR, iOS 27.2 | 19 | 0.0, 0.3 | 0.0, 0.3 | 1583 | [First](glyph-key-27-a-new.png) · [Later](glyph-key-27-a-late.png) · [Video](glyph-key-27-a.mp4) |
| PR, iOS 27.2 | 20 | 0.0, 0.3 | 0.0, 0.3 | 1583 | [First](glyph-key-27-b-new.png) · [Later](glyph-key-27-b-late.png) · [Video](glyph-key-27-b.mp4) |

## Repeat with two iPhones

[Watch the iOS 26.5 phone throughout](glyph-cross.mp4). Both devices used the same disposable account. On the iOS 26.5 phone, the new square measured −0.2, 0.3 pt at both samples with 1,583 light pixels. The server returned 200 for both taps on Stop. No provider calls remained open at the end.

| Request arrived (UTC) | Action | Response | What the phones showed |
| --- | --- | --- | --- |
| 04:21:45.961 | Stop version 20 on iOS 26.5 | 200 | [Streaming](glyph-cross-start.png) → [stopped](glyph-cross-stopped.png). [Try again appears on iOS 27.2](glyph-cross-peer.png) |
| 04:21:49.172 | Tap Try again on iOS 27.2 | 202 | [Version 21](glyph-cross-retry.png) also has a centered Stop on iOS 26.5 [at first](glyph-cross-new.png) and [two seconds later](glyph-cross-late.png) |
| 04:21:55.228 | Tap Stop on iOS 26.5 | 200 | [Partial answer kept](glyph-cross-again.png) |


# iOS version controls

A local gateway recorded every POST to the activation route. These are all the calls from 03:10:41 through 03:15:25 UTC on January 1. Each data row maps the response ID to its position in the conversation. A second attempt outside each main recording recovered the selection. The missing taps inside those two recordings generated no requests.

## Measurements

| Phone | Version | Center of Previous before tap | Center after | Visible version after tap |
| --- | --- | ---: | ---: | --- |
| iPhone 17 Pro, iOS 26.5 | main 5dc39927d | 664 pt | 302 pt | 2 of 2 |
| iPhone 17 Pro, iOS 26.5 | 5d30d4d59 | 660 pt | 660 pt | 1 of 2 |
| iPhone 18 Pro Max, iOS 27.2 | main 5dc39927d | 742 pt | 642 pt | 2 of 2 |
| iPhone 18 Pro Max, iOS 27.2 | 5d30d4d59 | 742 pt | 742 pt | 1 of 2 |

Coordinates come from the accessibility frame on each simulator. Both sessions used the same five-turn chat with two responses to the final prompt. On iOS 26 a chunk was added before tapping Previous, then the stream was held still for at least 2.9 seconds. On iOS 27 the two versions differed in height and both streams waited throughout the pair of taps. The follow-up runs include 16 live and eight completed switches. The tests of this branch measure the visible version and its position. The separate cache change addresses stale text after switching.

## Activation results

| Recording | Time UTC | Tapped | Version requested | HTTP | Turnaround |
| --- | --- | --- | --- | ---: | ---: |
| [main-tap-26](main-tap-26.mp4) | 03:10:46.354 | Next | 2 | 200 | 6 ms |
| [main-tap-26](main-tap-26.mp4) | 03:11:03.271 | Previous (second attempt) | 1 | 200 | 7 ms |
| [main-tap-27](main-tap-27.mp4) | 03:11:12.847 | Next | 2 | 200 | 6 ms |
| [main-tap-27](main-tap-27.mp4) | 03:11:27.821 | Previous (second attempt) | 1 | 200 | 7 ms |
| [fix-tap-26](fix-tap-26.mp4) | 03:12:14.141 | Next | 2 | 200 | 7 ms |
| [fix-tap-26](fix-tap-26.mp4) | 03:12:21.070 | Previous | 1 | 200 | 6 ms |
| [fix-tap-27](fix-tap-27.mp4) | 03:12:31.998 | Next | 2 | 200 | 6 ms |
| [fix-tap-27](fix-tap-27.mp4) | 03:12:36.951 | Previous | 1 | 200 | 7 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:12:59.288 | Next | 2 | 200 | 8 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:13:01.734 | Previous | 1 | 200 | 6 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:13:04.784 | Next | 2 | 200 | 7 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:13:07.250 | Previous | 1 | 200 | 7 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:13:09.717 | Next | 2 | 200 | 7 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:13:12.167 | Previous | 1 | 200 | 7 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:13:14.617 | Next | 2 | 200 | 9 ms |
| [tap-repeat-26](tap-repeat-26.mp4) | 03:13:17.084 | Previous | 1 | 200 | 6 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:40.037 | Next | 2 | 200 | 9 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:41.767 | Previous | 1 | 200 | 10 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:44.117 | Next | 2 | 200 | 8 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:45.800 | Previous | 1 | 200 | 9 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:47.518 | Next | 2 | 200 | 8 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:49.234 | Previous | 1 | 200 | 7 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:50.968 | Next | 2 | 200 | 7 ms |
| [tap-repeat-27](tap-repeat-27.mp4) | 03:13:52.684 | Previous | 1 | 200 | 7 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:04.604 | Next | 2 | 200 | 7 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:06.334 | Previous | 1 | 200 | 7 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:08.667 | Next | 2 | 200 | 7 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:10.367 | Previous | 1 | 200 | 6 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:12.084 | Next | 2 | 200 | 6 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:13.817 | Previous | 1 | 200 | 7 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:15.550 | Next | 2 | 200 | 6 ms |
| [tap-static-27](tap-static-27.mp4) | 03:15:17.283 | Previous | 1 | 200 | 7 ms |


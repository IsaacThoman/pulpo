# Lost confirmations on iOS

## Setup

The simulator apps used the same local Pulpo API, PostgreSQL, Redis, worker, streaming fixture and HTTP proxy. The first app build was main at `5dc39927d` and the second was this PR at `e544ebdb0`. Test data belongs to a disposable account. Times are UTC on January 1, 2027. The local time displayed in the videos is UTC−5.

For each delayed write, the proxy immediately forwarded the complete request to Pulpo. It received a successful upstream status, then withheld the response headers and body for **20.5 seconds**, beyond the mobile client's **15-second** timeout. Realtime traffic continued. In the final two tests, the proxy returned the specified refusal immediately without forwarding the write. The table contains every message and response endpoint request in the test window. IDs are abbreviated and all headers and request bodies omitted.

## HTTP traffic

| UTC | Build | Request | Status | Observation |
| --- | --- | --- | ---: | --- |
| 03:49:01.836 | Main | `PATCH /api/messages/525e670a:input` | 202 | Prompt edit accepted, reply delayed. Phone 26 showed an error while 27 streamed the answer. |
| 03:49:31.550 | Main | `PATCH /api/messages/525e670a:input` | 202 | Manual retry of the identical edit on phone 26. Two provider requests were now running. |
| 03:50:10.347 | Main | `POST /api/messages/b32f8013/regenerate` | 202 | Regeneration accepted, reply delayed. Phone 27 rolled back and lost Stop. |
| 03:51:35.659 | Main | `PATCH /api/messages/d75efe7a` | 201 | Manual response edit accepted, reply delayed. Phone 27 reported a failure over the saved version. |
| 03:54:37.336 | PR | `PATCH /api/messages/95b38157:input` | 202 | Prompt edit accepted, reply delayed. Version 2 remained live and the editor closed. |
| 03:55:16.471 | PR | `POST /api/messages/5bd61ec3/regenerate` | 202 | Regeneration accepted, reply delayed. The version and Stop control remained available. |
| 03:55:44.820 | PR | `POST /api/responses/cb343cc3/cancel` | 200 | Stop on the confirmed response. The provider closed and all 52 partial characters survived. |
| 03:56:15.457 | PR | `PATCH /api/messages/23336c80` | 201 | Manual response edit accepted, reply delayed. This version has sequence zero. |
| 03:56:30.474 | PR | `GET /api/responses/0fe58e17` | 200 | The exact new ID was found. The lookup took 6 ms. |
| 03:56:49.406 | PR | `POST /api/messages/0fe58e17/regenerate` | 503 | Injected 503. |
| 03:56:49.479 | PR | `GET /api/responses/51e66a82` | 404 | No response exists for the provisional ID. The app showed the original 503 message. |
| 03:57:01.749 | PR | `POST /api/messages/0fe58e17/regenerate` | 422 | Injected 422. No extra read or write followed. |

## Provider calls

These are all the model calls for the edited text `LIVE Museum day on Friday`. Every one used the Low reasoning preset. The stream fixture assigns its own counter per distinct prompt, so the text “Version 4 is streaming” on a fresh chat is separate from the app's branch number. No subscription, GET or manual response edit generated a model request.

| Write | Provider started (UTC) | Milliseconds after write reached proxy |
| --- | --- | ---: |
| Main edit | 03:49:01.865 | 29 |
| Main retry after the alert | 03:49:31.569 | 19 |
| Main deliberate regeneration | 03:50:10.368 | 21 |
| PR edit | 03:54:37.368 | 32 |
| PR deliberate regeneration | 03:55:16.492 | 21 |

## What was stored

The iOS 26.5 simulator was an iPhone 17 Pro and 27.2 was an iPhone 18 Pro Max. Both shared this local test account. After the main retry, both live provider requests and both corresponding database records were inspected before releasing the streams. A separate deliberate regeneration was then tested on each build. The API returned these final records.

| Scenario | ID prefix | Prompt version | Answer version | Final status | Response length |
| --- | --- | ---: | ---: | --- | ---: |
| Main prompt and regeneration | `525e670a` | 1/3 | 1/1 | completed | 33 |
| Main prompt and regeneration | `bc424ab5` | 2/3 | 1/1 | completed | 68 |
| Main prompt and regeneration | `b32f8013` | 3/3 | 1/2 | completed | 33 |
| Main prompt and regeneration | `71a3a75e` | 3/3 | 2/2 | completed | 62 |
| PR prompt and regeneration | `95b38157` | 1/2 | 1/1 | completed | 33 |
| PR prompt and regeneration | `5bd61ec3` | 2/2 | 1/2 | completed | 68 |
| PR prompt and regeneration | `cb343cc3` | 2/2 | 2/2 | cancelled | 52 |
| Main manual edit | `d75efe7a` | 1/1 | 1/2 | completed | 56 |
| Main manual edit | `291dbadd` | 1/1 | 2/2 | completed | 71 |
| PR manual edit | `23336c80` | 1/1 | 1/2 | completed | 56 |
| PR manual edit | `0fe58e17` | 1/1 | 2/2 | completed | 71 |

## Limit

If the app has received no event and the same-session, same-ID lookup cannot confirm the request, the client retains the original failure. It does not automatically repeat a write. This check cannot prove whether a disconnected server may commit a write later.

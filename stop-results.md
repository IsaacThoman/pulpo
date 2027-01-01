# Stop while the HTTP reply is still in flight

The test proxy passed each write to the local Pulpo API and held its successful reply for **20.5 seconds**. The mobile HTTP timeout was 15 seconds. The stream fixture kept generating until canceled or released. All times are UTC on January 1, 2027.

## Time from input to the cancel request

The local clock was sampled immediately before looking up and pressing the Stop control and again just after that command returned. The proxy used that same clock. The interval includes automation overhead, so the precise time of the physical touch within the interval is unknown. The HTTP time below records the start of the cancel request at the proxy, independent of frame timing.

| Build and action | Device | Stop command began | Cancel reached API proxy | Stop command returned | Result |
| --- | --- | --- | --- | --- | --- |
| Earlier combined build, new chat | 17 Pro | 04:02:17.719 | 04:02:30.261 | 04:02:18.387 | 11.874 s after command returned |
| PR, new chat | 17 Pro | 04:05:43.950 | 04:05:44.548 | 04:05:44.607 | During the tap command |
| PR, follow-up | 17 Pro | 04:06:30.634 | 04:06:31.307 | 04:06:31.372 | During the tap command |
| PR, regeneration | 17e | 04:07:05.033 | 04:07:05.680 | 04:07:05.735 | During the tap command |
| Combined, regeneration | 17 Pro | 04:09:10.822 | 04:09:11.491 | 04:09:11.570 | During the tap command |

The iPhone 17 Pro ran iOS 26.5. The 17e and 18 Pro Max ran 27.2. The PR alone was at `46d33e37b`. The earlier combined build had the initial fix at `e544ebdb0`. The combined retest used all ten changes with the early event fix. No production accounts, hosted models or physical devices were used.

- In the earlier combined build, a delayed first reply held Stop until the HTTP timeout. The queue replayed the same start with the same ID a second later. Only one response was created for that ID. A separate delayed regeneration in the Coastal hike chat also held Stop for the rest of the network timeout.
- With the update, the first start, a follow-up and a regeneration each generated one request. Every Stop reached the proxy within the tap command. All three persisted the 23 characters already streamed. The new chat and follow-up each retained a single start request even past the HTTP timeout. A subsequent edit on the 17e was visible on iOS 26 and completed once.
- For a manual edit with no positive event sequence, iOS 27.2 confirmed the exact response ID by GET. A separate combined test turned off realtime and withheld the reply at the same time. A confirming GET closed the multiline editor, and the 183-character version stayed selected after reconnection.
- In the final three-phone run, two provider streams were live before Stop. Only the second was canceled. Two more deliberate regenerations reached Pulpo 4.663 seconds apart while the first reply was withheld. The original and both new versions were live together. Saving a manual edit preserved those same three streams.

## Relevant proxy events

Response IDs are abbreviated. The times in this section mark arrival of a request at the proxy, and the status column contains the upstream status. The test records through the five-version save are shown. Subsequent activation taps are covered in the combined results.
 
| UTC | Method | Path | Status |
| --- | --- | --- | ---: |
| 03:59:52.894 | POST | `/api/messages/2a6e7b49/regenerate` | 202 |
| 04:00:07.908 | POST | `/api/responses/f3da7b8d/cancel` | 200 |
| 04:01:05.280 | POST | `/api/messages/2a6e7b49/activate` | 200 |
| 04:01:33.895 | PATCH | `/api/messages/2a6e7b49` | 201 |
| 04:01:48.929 | GET | `/api/responses/34deaeae` | 200 |
| 04:02:15.258 | POST | `/api/chats/start` | 202 |
| 04:02:30.261 | POST | `/api/responses/b4ca67a1/cancel` | 200 |
| 04:02:31.273 | POST | `/api/chats/start` | 202 |
| 04:05:41.620 | POST | `/api/chats/start` | 202 |
| 04:05:44.548 | POST | `/api/responses/9c464b6e/cancel` | 200 |
| 04:06:27.976 | POST | `/api/chats/44f64748/responses` | 202 |
| 04:06:31.307 | POST | `/api/responses/670ed4eb/cancel` | 200 |
| 04:07:01.098 | POST | `/api/messages/670ed4eb/regenerate` | 202 |
| 04:07:05.680 | POST | `/api/responses/ebfab083/cancel` | 200 |
| 04:07:26.847 | PATCH | `/api/messages/ebfab083:input` | 202 |
| 04:08:03.412 | PATCH | `/api/messages/0fe58e17` | 201 |
| 04:08:18.440 | GET | `/api/responses/e2c21640` | 200 |
| 04:08:30.386 | POST | `/api/chats/start` | 202 |
| 04:09:07.816 | POST | `/api/messages/281e0fb7/regenerate` | 202 |
| 04:09:11.491 | POST | `/api/responses/c72257f9/cancel` | 200 |
| 04:09:31.211 | POST | `/api/messages/281e0fb7/activate` | 200 |
| 04:09:54.861 | POST | `/api/messages/281e0fb7/regenerate` | 202 |
| 04:09:59.524 | POST | `/api/messages/48df44f4/regenerate` | 202 |
| 04:10:18.956 | PATCH | `/api/messages/281e0fb7` | 201 |

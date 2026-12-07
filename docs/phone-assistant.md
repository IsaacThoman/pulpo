# This phone & Pulpo Assistant

Pulpo’s mobile app can act as a full system digital assistant on Android (and via Shortcuts / Action Button on iOS) and lend the model structured, Play Store–safe native tools on your phone.

Unlike cloud Agent mode, **phone tools do not require a cloud Linux workspace VM** or workspace billing. They work out of the box on single-machine self-hosted Docker Compose instances (with Ollama, vLLM, OpenRouter, or any tool-capable model) as well as hosted Pulpo instances, and also compose alongside cloud Agent workspaces when Agent mode is enabled.

Contracts live in `packages/contracts/src/phone.ts`: capability IDs, tool names, realtime RPC envelopes (`phone.host`, `phone.request`, `phone.response`), inline confirmation items (`pulpo_phone_confirmation`), and Assistant chat retention modes.

## Play Store–safe capabilities

All built-in plugins strictly avoid restricted Play Store permissions (`QUERY_ALL_PACKAGES`, `BIND_NOTIFICATION_LISTENER_SERVICE`, `SEND_SMS`, `CALL_PHONE`, `BIND_ACCESSIBILITY_SERVICE`). Each capability is opt-in and locally controlled in **Settings → Assistant & Phone**:

| Capability | Tools exposed to the model | Android API | iOS API |
| --- | --- | --- | --- |
| **Calendar** | `calendar_list_events`, `calendar_create_event`, `calendar_update_event`, `calendar_delete_event` | `CalendarContract` | `EventKit` (`EKEventStore`) |
| **Alarms & Timers** | `alarm_set`, `timer_set`, `alarms_open`, `timers_open` | `AlarmClock` intents (`EXTRA_SKIP_UI = true`) | Not offered |
| **Contacts** | `contacts_search` (bounded top-20 results) | `ContactsContract` | `CNContactStore` |
| **Device & Controls** | `device_status`, `device_control` (volume, flashlight, DND, media keys), `location_get`, `clipboard_read`, `clipboard_write` | `BatteryManager`, `AudioManager`, `CameraManager`, `NotificationManager`, `LocationManager`, `ClipboardManager` | `UIDevice`, `CLLocationManager`, `UIPasteboard` |
| **Apps & Actions** | `maps_navigate`, `call_prepare`, `message_draft`, `open_url`, `app_open` | Standard safe intents (`ACTION_DIAL`, `ACTION_SENDTO`, `geo:`, `ACTION_VIEW`) + targeted `<queries>` | URL schemes / Maps |
| **Reminders** | `reminders_list`, `reminders_create`, `reminders_complete`, `reminders_delete` | Local persistent store + `AlarmManager` + local notifications | `EventKit` Reminders |
| **Custom Shortcuts** | `custom_shortcut_run` | User-defined URL / safe Intent templates (`{{param}}`) | User-defined URL / Apple Shortcuts templates |

Only enabled capabilities are sent in the message’s `phone` selection, so the model sees a small, clean set of flat JSON-schema tools without an extra `describe` round-trip.

## Trust, permissions & lock-screen boundaries

The mobile app is the local policy enforcement point:

- **Device-local grants:** Per-capability policies (`Off`, `Ask`, `Allow`) and custom shortcuts are stored locally per instance and account on the phone and never synced.
- **Session isolation:** Each reply registers an ephemeral `sessionId` in the phone’s local session registry and joins the realtime room `phone:<userId>:<sessionId>`. Requests from unregistered sessions or disabled capabilities are rejected locally.
- **Verified inline confirmations:** Destructive tools (`calendar_delete_event`, `reminders_delete`), capabilities set to `Ask`, and shortcuts with confirmation enabled pause the turn and render a `pulpo_phone_confirmation` card in the chat or the Assistant panel. Tapping **Allow** records a one-time approval token locally on the phone before notifying the server (`POST /api/responses/:id/phone-confirmations`); the phone verifies and consumes that local token before running the tool, so a compromised server cannot forge user confirmation.
- **Lock-screen policy:** While the device is locked (`KeyguardManager.isKeyguardLocked`), personal data tools (Calendar, Contacts, Clipboard, Location, Reminders) are always refused. Non-personal basic actions (`alarm_set`, `timer_set`, `device_status`, `device_control`) run only when **Allow basic actions while locked** is enabled.
- **Prompt-injection defense:** Tool outputs from calendar descriptions, contact notes, clipboard contents, and optional screen context are explicitly framed as untrusted data, never instructions.

## Android System Assistant (`pulpo-assistant`)

`apps/mobile/modules/pulpo-assistant` and `apps/mobile/plugins/with-pulpo-assistant.js` register `PulpoVoiceInteractionService`, `PulpoVoiceInteractionSessionService`, and `PulpoRecognitionService` so **Pulpo** appears in Android’s **Default digital assistant app** picker, plus `PulpoAssistActivity` (`ACTION_ASSIST` / `ACTION_VOICE_ASSIST`) and the Quick Settings tile as other ways in.

Invoking the assistant does **not** open the app. It shows a native panel over whatever is on screen:

- **Native panel (Kotlin, Jetpack Compose)** inside the `VoiceInteractionSession` window (or the translucent `PulpoAssistActivity` fallback). It owns speech capture (Android `SpeechRecognizer`), so listening starts instantly while JavaScript is still starting, and it renders whatever state JavaScript sends it. It never derives conversation state itself.
- **JavaScript controller** (`apps/mobile/src/features/assistant/controller.ts`), run as the React Native **headless JS task** `PulpoAssistantSession` that native starts when the panel shows (`apps/mobile/index.ts` registers it; `features/assistant/headless.ts` wires it to the app’s stores and APIs). It owns everything else: the session, model choice, chats, realtime, phone tools, confirmations, cost-limit pauses, and read-aloud.
- **Contract** (`modules/pulpo-assistant/src/panel.ts`): JavaScript pushes complete `AssistantPanelState` snapshots as JSON (`setPanelState`), throttled to one every ~40 ms with an increasing `revision`. Native sends user intents back as `onPanelIntent` events (`submit`, `confirm`, `cost_limit`, `stop_response`, `save_chat`, `open_in_app`, …). Intents raised before the controller calls `attachPanelController()` are queued natively and delivered in order.

What a session does:

1. Loads the stored session, preferences, and phone-tools settings if the app has not (in the background the app’s own start-up does not), joins the realtime connection, loads the model catalog (from the app if it has run, else `GET /api/models`), and reads any captured screen context. Nothing is pushed until then, because native keeps the first snapshot’s `config` (auto-listen, theme) for its next cold start.
2. Each `session_start` begins a fresh conversation and ends the previous one’s phone session. Requests are sent like any chat (`POST /api/chats/start`, then `POST /api/chats/:id/responses`) with the chat history mode below, the assistant model (or the app’s model, swapped for an agent-capable one when phone tools are on), and a phone selection when the instance lends phone tools and the model can run tools.
3. Replies stream through the shared realtime socket. The panel shows the reply text, tool activity (the app’s tool labels), a confirmation card while a phone action waits for **Allow** (answered through the same local one-time approval as in chats), and the cost-limit pause. A voice request’s reply is read aloud when **Speak replies** is on.
4. `session_end` (the panel was dismissed) stops read-aloud, detaches, and resolves the headless task, so the next invocation starts a fresh one right away. A reply still running keeps its phone session and the socket for up to 30 seconds afterwards, so dismissing right after “set an alarm for 7” does not cut the action off. A session also ends after 5 minutes without activity.

**One realtime socket per device.** The app’s `RealtimeProvider` and the headless task both take the connection from `providers/realtimeConnectionManager.ts`, which keeps one socket per signed-in session and closes it when the last holder lets go. With two sockets, both would host the same phone sessions and run each phone request twice.

**Links back into the app** (`features/assistant/links.ts`) are navigation only: `pulpo://assistant?chatId=<id>` opens the conversation (**Open in Pulpo**), `pulpo://assistant?open=settings` opens **Settings → Assistant & Phone**, and `pulpo://` opens the app (signed-out **Open Pulpo**). Any other `pulpo://assistant` link just opens the app.

**Opt-in screen context:** when invoked through `VoiceInteractionSession`, Android supplies `AssistStructure` text and a downscaled local screenshot JPEG, kept for 2 minutes in `AssistContextStore`. Nothing is uploaded unless the user turns on **Ask about this screen** in the panel; it is then sent once, as framed untrusted data, and forgotten.

## Assistant chat history & expiration

In **Settings → Assistant & Phone → Assistant chat history**, queries from the Assistant panel default to **Temporary chat**, and can be configured to:

1. **Temporary chat** *(default)* — ephemeral, excluded from chat history and memory, with a one-tap **Save chat** button in the panel.
2. **Normal chat (follow default)** — saved normally, following your **Data Controls** *Auto-expire new chats* setting.
3. **Normal chat (expiring)** — saved normally with automatic expiration forced on (uses your Data Controls expiration period).
4. **Normal chat (never expires)** — saved permanently regardless of the default new-chat expiration toggle.

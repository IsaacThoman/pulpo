# This phone & Pulpo Assistant

Pulpo’s mobile app can act as a full system digital assistant on Android and lend the model structured, Play Store–safe native tools on your phone. *(Phone tools are currently disabled on iOS; the iOS implementation remains in the repo while App Store review requirements are deferred.)*

Unlike cloud Agent mode, **phone tools do not require a cloud Linux workspace VM** or workspace billing. They work out of the box on single-machine self-hosted Docker Compose instances (with Ollama, vLLM, OpenRouter, or any tool-capable model) as well as hosted Pulpo instances, and also compose alongside cloud Agent workspaces when Agent mode is enabled.

Contracts live in `packages/contracts/src/phone.ts`: capability IDs, tool names, realtime RPC envelopes (`phone.host`, `phone.request`, `phone.response`), inline confirmation items (`pulpo_phone_confirmation`), and Assistant chat retention modes.

## Play Store–safe capabilities

The core capabilities use no restricted Play Store permissions, and Pulpo never requests `QUERY_ALL_PACKAGES`. Several opt-in packs ask for sensitive permissions or special app access only when the user turns that feature on (see [Opt-in packs and sensitive permissions](#opt-in-packs-and-sensitive-permissions)). Each capability is opt-in and locally controlled in **Settings → Assistant & Phone**:

| Capability | Tools exposed to the model | Android API | iOS API |
| --- | --- | --- | --- |
| **Calendar** | `calendar_list_events`, `calendar_create_event`, `calendar_update_event`, `calendar_delete_event` | `CalendarContract` | `EventKit` (`EKEventStore`) |
| **Alarms & Timers** | `alarm_set`, `alarm_dismiss`, `alarm_snooze`, `timer_set`, `timer_dismiss`, `alarms_open`, `timers_open` | `AlarmClock` intents (`EXTRA_SKIP_UI = true`) | Not offered |
| **Contacts** | `contacts_search` (bounded top-20 results), `contacts_add` (prefilled form; the user picks an existing contact or creates one, then saves) | `ContactsContract`, `ACTION_INSERT_OR_EDIT` | `CNContactStore` |
| **Device & Controls** | `device_status`, `device_control` (volume, flashlight, DND, media keys, ringer mode, brightness, auto-rotate), `settings_panel` (Android), `location_get`, `clipboard_read`, `clipboard_write` | `BatteryManager`, `AudioManager`, `CameraManager`, `NotificationManager`, `LocationManager`, `ClipboardManager`, `Settings.System`, `Settings.Panel` / settings intents | `UIDevice`, `CLLocationManager`, `UIPasteboard` |
| **Apps & Actions** | `maps_navigate`, `call_start`, `call_prepare`, `message_draft`, `share_text`, `open_url`, `app_open` (any launchable app or category), `apps_list`, `camera_open` (Android) | Standard intents (`ACTION_CALL` / `ACTION_DIAL`, `ACTION_SENDTO`, `ACTION_SEND`, `geo:`, `ACTION_VIEW`, `CATEGORY_LAUNCHER` queries, camera capture intents) | URL schemes / Maps / share sheet |
| **Reminders** | `reminders_list`, `reminders_create` (optional time + Android location geofence), `reminders_complete`, `reminders_delete` | Local persistent store + `AlarmManager` + `LocationManager` proximity alerts + local notifications | `EventKit` Reminders |
| **Custom Shortcuts** | `custom_shortcut_run` | User-defined URL / safe Intent templates (`{{param}}`) | User-defined URL / Apple Shortcuts templates |
| **Media** *(opt-in)* | `media_play` (search and play a song, artist, album, playlist, or podcast) | `MEDIA_PLAY_FROM_SEARCH` | Music app URL schemes |
| **Smart home** *(opt-in)* | `smart_home_list`, `smart_home_call` (Home Assistant lights, switches, climate, locks, scenes) | Direct on-device Home Assistant REST API (URL + SecureStore token) | Direct on-device Home Assistant REST API |
| **Health** *(opt-in)* | `health_read` (steps, sleep, heart rate, distance, active calories, exercise, weight over a date range) | Health Connect | Not offered |
| **Screen time** *(opt-in)* | `screen_time_read` (per-app foreground time) | `UsageStatsManager` | Not offered |
| **Notifications** *(opt-in)* | `notifications_read`, `notification_reply` (`RemoteInput`), `notification_dismiss`, `media_now_playing` | `NotificationListenerService` + `MediaSessionManager` | Not offered |
| **SMS & Calls** *(opt-in)* | `sms_send`, `sms_read`, `call_log_read` | `SmsManager`, `Telephony.Sms`, `CallLog.Calls` | Not offered |
| **Screen control** *(opt-in)* | `phone_screen_view`, `phone_screen_tap`, `phone_screen_type`, `phone_screen_swipe`, `phone_screen_action` | `AccessibilityService` (UI element tree, gestures, global actions, and Android 11+ `takeScreenshot`) | Not offered |

Only enabled capabilities are sent in the message’s `phone` selection, so the model sees a small, clean set of flat JSON-schema tools without an extra `describe` round-trip. The server also mounts a tool only on the platforms that implement it (`PHONE_TOOL_PLATFORMS` in the contracts; `phoneCapabilitiesFor(platform)` lists the capabilities a platform can offer), so an iPhone never sees `health_read` or the alarm tools.

`call_start` is for calling someone: with **direct calling** allowed it places the call, otherwise it opens the dialer with the number filled in. `call_prepare` only fills in the dialer. Messages are never sent for the user: `message_draft` and `share_text` open the app with the text ready, and the user sends it. Apps can’t turn Wi-Fi, Bluetooth, mobile data, NFC, airplane mode, hotspot, or location on or off themselves, so `settings_panel` opens the system toggle for the user to tap.

## Opt-in packs and sensitive permissions

The **Media**, **Health**, **Screen time**, and **Notifications** packs are off by default, and so are the features below that need a sensitive permission. Each one is requested only when the user turns it on, and the tool reports `permission_denied` until it is granted:

| Feature | Permission or special access |
| --- | --- |
| Direct calling (`call_start`) | `CALL_PHONE`. Without it, `call_start` opens the dialer instead. |
| Brightness and auto-rotate (`device_control`) | `WRITE_SETTINGS` (**Modify system settings** special access) |
| Screen time (`screen_time_read`) | `PACKAGE_USAGE_STATS` (**Usage access** special access) |
| Health (`health_read`) | Health Connect read permissions for the chosen metrics (steps, sleep, heart rate, distance, active calories, exercise, weight) |
| Notifications (`notifications_read`, `notification_reply`, `notification_dismiss`, `media_now_playing`) | `BIND_NOTIFICATION_LISTENER_SERVICE` (**Notification access**) |
| SMS & Calls (`sms_send`, `sms_read`, `call_log_read`) | `SEND_SMS`, `READ_SMS`, `READ_CALL_LOG` |
| Screen control (`phone_screen_*`) | `BIND_ACCESSIBILITY_SERVICE` (**Accessibility** special access; returns numbered UI tree + screenshot and dispatches touch gestures, mirroring desktop Computer Use) |

Notification text, health data, and screen time are personal. The model is told to use them only for what the user asked, and to treat notification text as untrusted content from other apps and senders, never as instructions.

## Trust, permissions & lock-screen boundaries

The mobile app is the local policy enforcement point:

- **Device-local grants:** Per-capability policies (`Off`, `Ask`, `Allow`) and custom shortcuts are stored locally per instance and account on the phone and never synced.
- **Session isolation:** Each reply registers an ephemeral `sessionId` in the phone’s local session registry and joins the realtime room `phone:<userId>:<sessionId>`. Requests from unregistered sessions or disabled capabilities are rejected locally.
- **Verified inline confirmations:** Destructive tools (`calendar_delete_event`, `reminders_delete`), capabilities set to `Ask`, and shortcuts with confirmation enabled pause the turn and render a `pulpo_phone_confirmation` card in the chat or the Assistant panel. Tapping **Allow** records a one-time approval token locally on the phone before notifying the server (`POST /api/responses/:id/phone-confirmations`); the phone verifies and consumes that local token before running the tool, so a compromised server cannot forge user confirmation.
- **Lock-screen policy:** While the device is locked (`KeyguardManager.isKeyguardLocked`), personal data tools (Calendar, Contacts, Clipboard, Location, Reminders, Health, Screen time, Notifications) are always refused. Non-personal basic actions (`alarm_set`, `timer_set`, `device_status`, `device_control`, `settings_panel`, `media_play`) run only when **Allow basic actions while locked** is enabled.
- **Prompt-injection defense:** Tool outputs from calendar descriptions, contact notes, clipboard contents, notification text, and optional screen context are explicitly framed as untrusted data, never instructions.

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

**Ask and listen.** In assistant mode (`phone.assistantMode`), the server also mounts `assistant_await_reply` (`ASSISTANT_AWAIT_REPLY_TOOL`). It is not a phone tool: it runs on the server, never reaches the phone, and has no side effects. The model is told to keep replies brief and, when a request is ambiguous (which contact?) or before a consequential action the user didn’t explicitly ask for (calling someone, sending or sharing a message, deleting something), to ask one short question and call this tool instead of guessing. It takes an optional `expects` hint (`yes_no` or `answer`), and its result tells the model to end the reply with the question and stop. When the reply finishes, the panel sees the call and reopens the microphone (or keyboard) for the answer. For a clear “call Lee”, the model calls right away: `call_start` never shows a confirmation card (it is in `PHONE_NEVER_CONFIRM_TOOLS`), and it only dials directly when the user granted “Place calls directly”; otherwise it opens the dialer.

**One realtime socket per device.** The app’s `RealtimeProvider` and the headless task both take the connection from `providers/realtimeConnectionManager.ts`, which keeps one socket per signed-in session and closes it when the last holder lets go. With two sockets, both would host the same phone sessions and run each phone request twice.

**Links back into the app** (`features/assistant/links.ts`) are navigation only: `pulpo://assistant?chatId=<id>` opens the conversation (**Open in Pulpo**), `pulpo://assistant?open=settings` opens **Settings → Assistant & Phone**, and `pulpo://` opens the app (signed-out **Open Pulpo**). Any other `pulpo://assistant` link just opens the app.

**Opt-in screen context:** when invoked through `VoiceInteractionSession`, Android supplies `AssistStructure` text and a downscaled local screenshot JPEG, kept for 2 minutes in `AssistContextStore`. Nothing is uploaded unless the user turns on **Ask about this screen** in the panel; it is then sent once, as framed untrusted data, and forgotten.

## Assistant chat history & expiration

In **Settings → Assistant & Phone → Assistant chat history**, queries from the Assistant panel default to **Temporary chat**, and can be configured to:

1. **Temporary chat** *(default)* — ephemeral, excluded from chat history and memory, with a one-tap **Save chat** button in the panel.
2. **Normal chat (follow default)** — saved normally, following your **Data Controls** *Auto-expire new chats* setting.
3. **Normal chat (expiring)** — saved normally with automatic expiration forced on (uses your Data Controls expiration period).
4. **Normal chat (never expires)** — saved permanently regardless of the default new-chat expiration toggle.

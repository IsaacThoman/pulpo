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
- **Verified inline confirmations:** Destructive tools (`calendar_delete_event`, `reminders_delete`), capabilities set to `Ask`, and shortcuts with confirmation enabled pause the turn and render a `pulpo_phone_confirmation` card in the chat or Assistant overlay. Tapping **Allow** records a one-time approval token locally on the phone before notifying the server (`POST /api/responses/:id/phone-confirmations`); the phone verifies and consumes that local token before running the tool, so a compromised server cannot forge user confirmation.
- **Lock-screen policy:** While the device is locked (`KeyguardManager.isKeyguardLocked`), personal data tools (Calendar, Contacts, Clipboard, Location, Reminders) are always refused. Non-personal basic actions (`alarm_set`, `timer_set`, `device_status`, `device_control`) run only when **Allow basic actions while locked** is enabled.
- **Prompt-injection defense:** Tool outputs from calendar descriptions, contact notes, clipboard contents, and optional screen context are explicitly framed as untrusted data, never instructions.

## Android System Assistant (`pulpo-assistant`)

`apps/mobile/modules/pulpo-assistant` and `apps/mobile/plugins/with-pulpo-assistant.js` register:

- `PulpoVoiceInteractionService`, `PulpoVoiceInteractionSessionService`, and `PulpoRecognitionService` so **Pulpo** appears in Android’s **Default digital assistant app** picker.
- `PulpoAssistActivity` (`ACTION_ASSIST` / `ACTION_VOICE_ASSIST`) and `PulpoAssistantTileService` (Quick Settings tile) launching `pulpo://assistant`.
- **Opt-in screen context:** When invoked via `VoiceInteractionSession`, Android supplies `AssistStructure` text and a downscaled local screenshot JPEG into an ephemeral 2-minute `AssistContextStore`. Nothing is uploaded unless the user explicitly toggles **Ask about this screen** in the overlay.
- **Voice loop:** Instant on-device `SpeechRecognizer` streaming (falling back to Pulpo dictation), concise spoken-style prompt hint, and optional automatic read-aloud playback.

## Assistant chat history & expiration

In **Settings → Assistant & Phone → Assistant chat history**, queries from the Assistant overlay default to **Temporary chat**, and can be configured to:

1. **Temporary chat** *(default)* — ephemeral, excluded from chat history and memory, with a one-tap **Save chat** button in the overlay.
2. **Normal chat (follow default)** — saved normally, following your **Data Controls** *Auto-expire new chats* setting.
3. **Normal chat (expiring)** — saved normally with automatic expiration forced on (uses your Data Controls expiration period).
4. **Normal chat (never expires)** — saved permanently regardless of the default new-chat expiration toggle.

# Provider API formats

Every provider connection has an **API format**: the protocol Pulpo uses for
text generation with that provider. Pulpo builds each request in one internal
shape and translates it for the provider. Chats, Agent mode, titles, OCR,
compaction, and every public API endpoint work the same whichever format a
provider uses.

| Format | Endpoint called | Typical providers |
| --- | --- | --- |
| **OpenAI Responses** (default) | `POST {base}/responses` | OpenAI, Azure OpenAI, Fireworks, other Responses-compatible gateways |
| **OpenAI Chat Completions** | `POST {base}/chat/completions` | vLLM, Ollama, llama.cpp, Groq, OpenRouter, DeepSeek, Together, most self-hosted servers |
| **Mistral Chat Completions** | `POST {base}/chat/completions` | Mistral directly, or gateways using Mistral's native thinking chunks |
| **Anthropic Messages** | `POST {base}/messages` | Anthropic, Claude through Anthropic-compatible gateways, other providers with Anthropic-compatible endpoints |
| **Google Gemini** | `POST {base}/models/{model}:streamGenerateContent?alt=sse` | Google AI Studio (`generativelanguage.googleapis.com`), Gemini-compatible gateways |

Apply migration `0092_provider_api_format.sql` with `npm run db:migrate`.
Existing providers keep the Responses format.

## Configure a provider

Under **Admin → Providers**, choose the **API format** when adding or editing a
provider. The base URL includes the version path, as with OpenAI:

- Anthropic: `https://api.anthropic.com/v1`
- Google Gemini (AI Studio): `https://generativelanguage.googleapis.com/v1beta` with `google_gemini`
- Mistral: `https://api.mistral.ai/v1` with `mistral_chat_completions`
- A Chat Completions server such as vLLM: `http://vllm.internal:8000/v1`

The provider health check and **Refresh models** use the provider's own model
listing. For Anthropic-format providers, Pulpo sends `x-api-key` and
`anthropic-version` and follows Anthropic's model-list pagination. For Google
Gemini providers, Pulpo sends `x-goog-api-key`, follows `nextPageToken`
pagination, filters to `generateContent` models, and strips the `models/`
prefix.

Changing a provider's format takes effect for the next request. A background
generation interrupted by a worker restart resumes only on Responses
providers. Other formats regenerate the answer from the stored request.

## How requests are translated

Pulpo always sends the provider's required fields and drops options that have
no equivalent in its protocol. When a provider rejects an optional parameter
with HTTP 400 or 422 and says it is unsupported (for example `temperature`,
`reasoning_effort`, or `thinking`), Pulpo retries without it. Other request
errors, such as an invalid JSON schema, reach the caller unchanged. A Chat
Completions server that rejects `max_tokens` is retried once with
`max_completion_tokens`, and the reverse.

A stream that ends before the provider reports a finish reason is treated as a
failed generation, not a complete answer. Tokens the provider reported before
the failure are still billed.

**Responses**

- Some Responses-compatible providers, such as Fireworks and Baseten, take a
  top-level `reasoning_effort`. If a model is configured with one, Pulpo also
  sends it as `reasoning.effort`, in chats and in Agent mode, unless the model
  sets `reasoning.effort` itself. Otherwise the request would carry a second,
  different effort (Agent mode defaults to `medium`), and some providers would
  ignore `reasoning_effort: "none"`.

**Chat Completions**

- System prompts, custom instructions, memory, and the compaction summary are
  combined into one leading `system` message, because many chat templates
  accept only one.
- `reasoning.effort` becomes `reasoning_effort`. Reasoning streamed as
  `reasoning_content` or `reasoning` appears as model thinking in chats. It is
  not sent back on later turns.
- Uploaded files are sent inline. Text files become text and PDFs become `file`
  parts, so the server must support them.
- Usage is read from the final stream chunk, including cached prompt tokens and
  OpenRouter's reported `cost` when the model uses provider cost. Pulpo always
  requests it with `stream_options.include_usage`. If a server never reports
  usage, Pulpo estimates it from the request and generated text and logs
  `upstream.usage_missing`.
- On tool-calling turns, reasoning the same model produced is sent back as
  `reasoning_content`, which thinking models such as DeepSeek and Kimi require.
- In Agent mode on servers other than OpenAI's, instructions use the `system`
  role and the output limit uses `max_tokens`. `reasoning_effort` is sent only
  when the model is configured with a reasoning effort.

**Mistral Chat Completions**

- Select this format explicitly for Mistral's native API. Existing OpenAI,
  Chat Completions, and Anthropic connections retain their behavior; gateways
  that normalize Mistral to OpenAI fields should keep their existing format.
- Set `reasoning: {"effort": "high"}` or `reasoning: {"effort": "none"}` on
  the model or its presets. A rejected effort is reported rather than silently
  dropping the user's reasoning choice.
- Both string answers and ordered arrays of nested `thinking` and `text` chunks
  are translated into Pulpo's reasoning and answer events. Unsupported content
  shapes fail with an adapter error, without including content in that error.
- Thinking is stored and replayed as native assistant content on ordinary and
  tool-calling turns to the same model and format. Imported tool IDs are mapped
  consistently to Mistral's nine-character format.
- Agent mode uses Pi's native Mistral adapter, which preserves thinking and tool
  history. The configured reasoning choice also applies in Agent mode.
- No database migration is needed to select this format.

**Anthropic Messages**

- Claude models that support adaptive thinking get `thinking: {type: "adaptive"}`
  with `output_config.effort`. Older models, and other models behind an
  Anthropic-compatible endpoint, get `budget_tokens`. Effort levels the model
  does not accept fall back to the nearest one it does.
- A request that asks for a reasoning summary without an effort thinks at the
  model's default depth, unless it forces a tool. Models that think by default
  get `display: "summarized"` when Pulpo sets no other thinking configuration,
  so their reasoning appears in chats.
- Custom `temperature` and `top_p` are omitted where the model rejects them
  (Claude Opus 4.7 and later, Sonnet 5 and later, Haiku 5.5) and whenever
  thinking is on, including thinking set as a model default parameter.
  `temperature` is clamped to Anthropic's 0–1 range.
- Forced tool use (`tool_choice` `required` or a named function) is sent only
  where Anthropic allows it. Thinking is disabled for that request on models
  that think by default. Requests that ask for thinking, and models that always
  think (Opus 5.5, Sonnet 5.5, Fable), use `auto` instead.
- Thinking blocks and their signatures are stored with each answer and replayed,
  in their original order, on later turns to the same model. If the provider rejects a replayed
  signature, for example after compaction rewrites history, Pulpo retries once
  without thinking blocks.
- Enabling **Prompt caching** on a model sends top-level
  `cache_control: {type: "ephemeral"}`. Anthropic then caches the longest
  reusable prefix. Agent mode places explicit cache breakpoints. Cache reads
  and writes are billed with the model's cached-input and cache-write prices.
- PDFs and text files are sent as `document` blocks.

**Google Gemini**

- Select this format for Google AI Studio (`https://generativelanguage.googleapis.com/v1beta`)
  or native Gemini-compatible gateways. No database migration is needed.
- `reasoning.effort` maps to `thinkingConfig.thinkingLevel` on Gemini 3+, Gemini 4+,
  and Gemma 4 models, and to `thinkingConfig.thinkingBudget` on Gemini 2.5 models,
  with `includeThoughts: true` so thought summaries appear in chats. Setting
  `reasoning.effort` to `none` disables thinking on models that support it or uses
  the lowest supported thinking level/budget without thought summaries on
  always-thinking models.
- Thought summaries and `thoughtSignature` values on reasoning, text, and tool-call
  parts are stored and replayed on later turns to the same model. Unsigned
  historical tool calls from another model receive Google's
  `skip_thought_signature_validator` placeholder on Gemini 3+ models. If the
  provider rejects a replayed signature, Pulpo retries once without thinking blocks.
- PDFs, images, audio, and video attachments are sent natively as `inlineData`.
  Gemini 3+ models receive tool-returned images directly inside `functionResponse`;
  older models receive them in the user turn.
- Implicit prefix caching is handled automatically by Google AI Studio, and
  `cachedContentTokenCount` and `thoughtsTokenCount` are recorded in usage.
- Agent mode uses Pi's native Google Generative AI adapter, preserving thinking
  blocks, thought signatures, and multimodal tool results across turns.

Default parameters that are not part of the Responses API pass straight
through, so you can set provider-specific knobs on a model. Examples are
`top_k` or `repetition_penalty` for a vLLM model, or a `thinking`
configuration for a Claude model that has no reasoning effort set. They fill
only fields Pulpo leaves unset. The output limit, messages, system prompt,
and tool choice always come from Pulpo. If a provider says a
pass-through parameter is unsupported, Pulpo retries without it.

## Anthropic-compatible public API

Alongside the OpenAI-compatible endpoints, API keys can call:

| Endpoint | Purpose |
| --- | --- |
| `POST /v1/messages` | Anthropic Messages, streaming and non-streaming |
| `POST /v1/messages/count_tokens` | Estimated input tokens for a Messages request |
| `GET /v1/models` | With an `anthropic-version` header, returns Anthropic's model-list shape, including `max_input_tokens` and `max_tokens`, with `limit`, `after_id`, and `before_id` paging. Without `limit`, every model is returned |

Point an Anthropic SDK at the instance root with a Pulpo API key:

```ts
import Anthropic from '@anthropic-ai/sdk'

const client = new Anthropic({ baseURL: 'https://pulpo.example.com', apiKey: process.env.PULPO_API_KEY })
const message = await client.messages.create({
  model: 'your-model-id',
  max_tokens: 1024,
  messages: [{ role: 'user', content: 'Hello' }],
})
```

Keys are accepted in either `x-api-key` or `Authorization: Bearer`. Any catalog
model can serve these requests, whatever its provider's format. The reverse
also holds: Claude models can serve OpenAI-compatible clients.

Requests may be up to 32 MB, matching Anthropic. Streams send a `ping` event
every 15 seconds while a model is working silently.

Supported request features:

- Text, base64 or URL images, and system prompts.
- Base64 or URL PDF documents and text documents. Document URLs reach
  Responses providers directly, and Anthropic providers too unless the URL or
  title names a file type other than PDF. Chat Completions providers see a
  reference instead.
- Search results, tool references, and client-side compaction summaries, which
  are passed on as text.
- Custom tools, `tool_choice` (`auto`, `any`, `tool`, `none`), and
  `disable_parallel_tool_use`.
- `thinking` (`enabled`, `adaptive`, or `disabled`) and `output_config.effort`.
  `adaptive` without an effort uses the model's default effort. `disabled`
  turns off thinking on Anthropic providers, including thinking a model does
  by default or as a model default parameter, or uses the lowest effort on
  models that always think. Other provider formats keep the model's default
  reasoning effort.
- `output_config.format` JSON schemas, `temperature`, and `top_p`.
- `metadata.user_id`, which becomes the safety identifier.

Responses include `thinking` blocks when the request enabled thinking. Signed
and redacted thinking from an Anthropic model is always included, because it
must be sent back unchanged on the next turn. Unlike Anthropic, which leaves
unrequested thinking text empty, Pulpo includes its summary. Refusals carry
`stop_details: {type: "refusal"}`.

Accepted but ignored: `stop_sequences`, `top_k`, `service_tier`, `container`,
`context_management`, `inference_geo`, `speed`, and `cache_control`.
Anthropic-defined tools are also ignored. These are the tools declared with a
`type`, such as web search, code execution, bash, text editor, memory, and
computer use. Clients that always advertise them still work, and their custom
tools are kept. `max_tokens: 0` (cache pre-warming) generates a single token.

Rejected with HTTP 400: `mcp_servers` and file-ID sources.

Errors use Anthropic's `{"type": "error", "error": {...}}` envelope, so SDK
error classes work as usual. An unknown model returns `not_found_error` (404),
and a body that is not valid JSON returns `invalid_request_error` (400).
Upstream overloads become `overloaded_error`
(529) and rate limits become `rate_limit_error` (429), so clients back off and
retry as they would with Anthropic. `count_tokens` returns an estimate, because Pulpo
serves models with different tokenizers.

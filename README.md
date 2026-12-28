# RomanChat

**A zero-build, local-first, multi-endpoint AI chat client** — inspired by Open WebUI, written in pure HTML5, CSS3, and vanilla JavaScript (ES modules). No npm build step, no bundler, no backend server, and no runtime dependencies.

RomanChat talks directly from your browser to **Ollama**, **OpenAI-compatible providers** (OpenRouter, DeepInfra, OpenAI, vLLM, LiteLLM, LM Studio, custom gateways), or its built-in **offline demo endpoint**. It supports native tool calling (weather, web search, page reading, image generation), image attachments for vision models, and image generation. Chats, presets, folders, and endpoint configs live in your browser (IndexedDB with localStorage/memory fallbacks).

---

## Quick start

Serve the folder with any static file server. From the `RomanChat` directory:

```bash
python3 -m http.server 8000
# then open http://localhost:8000
```

That is the whole setup. There is nothing to install or compile.

> **Why a static server instead of double-clicking `index.html`?** Browsers restrict ES module imports, IndexedDB, and secure-context APIs on `file://` URLs. Any static server works (`python3 -m http.server`, `npx serve`, Caddy, nginx, etc.).

### Instant offline testing: Demo / Mock Endpoint

On first launch RomanChat creates two saved endpoints:

| Endpoint | State | What it is |
| --- | --- | --- |
| **Demo · Offline** | Enabled | A built-in mock transport at `demo://romanchat`. No network requests leave the browser. |
| **Local Ollama** | Disabled | A ready-to-enable endpoint for `http://localhost:11434`. |

The demo endpoint exposes three models:

- `atlas-8b` — general responses (explanations, comparisons, drafts, code samples)
- `atlas-thinking` — streams a collapsible **Thinking** block before the answer
- `codex-mini` — code-oriented demo replies

It streams real **OpenAI-style SSE** chunks (`data: {...}` + `[DONE]`) through the same parser used for live providers, so you can exercise streaming, stop/partial output, telemetry, copy/wrap code blocks, reasoning details, edit-and-branch, regenerate, presets, folders, and export/import with no server running.

The demo endpoint also acts as a tiny **tool-using agent**: when tools are enabled, it can request `get_weather`, `web_search`, `fetch_url`, or `generate_image` itself, then summarize the real tool result on the follow-up round. Try the welcome suggestions:
- **Check today’s weather** → calls Open-Meteo for live conditions and a 3-day forecast.
- **Generate an image** → generates a local procedural SVG illustration with no network request.
- **Search the web** → queries DuckDuckGo Instant Answer + Wikipedia.
- **Share an image** → attach, paste, or drop an image into the composer; the demo acknowledges it (connect a vision-capable model to analyze actual pixels).

You can add the demo again later via **Controls → Endpoints → Add → Offline demo (mock)**, or use **Use offline demo** on the welcome screen if no endpoints are enabled.

---

## Features

### Multi-endpoint manager

- Save multiple API points at once: local Ollama, LAN/Tailscale Ollama, OpenRouter, DeepInfra, OpenAI, custom OpenAI-compatible gateways, and the offline demo.
- Per-endpoint configuration: `id`, `name`, `kind` (`ollama` | `openai`), `baseUrl`, `apiKey`, `keyStorage`, `defaultHeaders` (JSON), `enabled`, `order`.
- Add, edit, enable/disable, reorder (up/down), test connection, and delete endpoints.
- Connection probes show latency, model count, and actionable diagnostics for CORS/network blocks, `401`, `403`, `404`, timeouts, non-JSON responses, and server errors.
- API keys are optional, masked in the UI, and never displayed after saving. Choose **session only** (kept in `sessionStorage`, cleared when the tab closes) or **saved on this device** (IndexedDB/localStorage). Use **Clear key** to remove a stored key explicitly.

### Unified model picker

- Aggregates models from every enabled endpoint, with provider badges (`Demo · Offline · atlas-8b`, `Mock Ollama · llama-think:latest`, `OpenRouter · deepseek/...`).
- Search/filter by model ID, provider, family, or context length.
- **Manual model ID fallback** for gateways that hide models or unlisted models.
- **Switch models mid-conversation** at any time. Every assistant turn records the endpoint and model that generated it, and displays them in its header and telemetry strip.
- Refreshing or testing an endpoint updates the picker automatically.

### Chat controls & presets

- System prompt plus `temperature`, `top_p`, `max_tokens` (`num_predict` for Ollama), `num_ctx` (Ollama only), and a `stream` toggle.
- Reusable presets bundling a system prompt with sampling settings. Four starters ship built in (Balanced, Precise Coder, Editorial Writer, Concise Analyst); create, apply, edit, duplicate, and delete your own. Presets apply to the current chat or, from an empty state, to new chats.
- **Regenerate** the last assistant turn (topbar button, message action, or `Alt+R`).
- **Edit & branch** from any previous user message: opens a dialog, creates a new chat from the earlier messages with your edited prompt, and generates a fresh reply. The original chat stays untouched.
- **Pin**, **archive**, rename, move to folders, and delete chats. Folders are collapsible and stored in your browser.
- Search conversations by title or message content, with All / Pinned / Archived filters.
- **Stop** mid-stream and keep partial output. Mid-stream disconnects and provider errors also preserve partial output with a clear diagnostic.
- **Telemetry strip** on every assistant turn: TTFT, tokens/sec estimate, total latency, token count, and endpoint/model tag.

How telemetry is calculated:

- **TTFT (time to first token)** — measured from request start to the first content or reasoning chunk. For non-streaming requests, the whole response arrives at once, so TTFT ≈ total latency.
- **Tokens/sec** — uses provider usage (`completion_tokens` / `eval_count`) when available; otherwise estimates `ceil(chars / 4)` and marks the value with `~`. Streaming speed uses the generation window (total minus TTFT); non-streaming uses total latency.
- **Total latency** — from request start to completion, stop, or error.

### Tools, browsing, images & vision

- **Tools tab** in the control room: enable/disable tools per chat, toggle individual tools, configure search/page-reader/image providers, and use a quick image generator that works without model tool support.
- **Native tool calling** for OpenAI-compatible (`tools` + `tool_calls` in streaming SSE and non-streaming JSON) and Ollama (`tools` + `message.tool_calls` in NDJSON/JSON). RomanChat runs an agent loop (up to 6 rounds), executes requested tools in the browser, shows a live **Tools used** trace on the assistant turn, sends results back to the model, and stops runaway loops. If a provider rejects tool definitions with a 400/422, RomanChat retries once without tools.
- **Weather (`get_weather`)** — Open-Meteo geocoding + current conditions + 3-day forecast. No API key; metric or imperial.
- **Web search (`web_search`)** — built-in DuckDuckGo Instant Answer + Wikipedia search, or point it at a SearXNG instance (`/search?format=json`). No API key for the built-in providers.
- **Read web pages (`fetch_url`)** — fetches a public `http(s)` URL and extracts readable text. Tries direct browser fetch first; if CORS or the site blocks it, falls back to a configurable reader prefix (default `https://r.jina.ai/`, or leave empty for direct-only). Localhost, private-network, link-local, and credentialed URLs are blocked.
- **Image generation (`generate_image`)** — uses the built-in procedural **local SVG illustrator** (works offline, no key) or calls an OpenAI-compatible `POST /images/generations` endpoint configured in Tools (for example DALL·E / gpt-image-1 / FLUX-style models). Generated images appear in the chat, open in a lightbox, and can be downloaded.
- **Share images with vision models** — attach up to 4 images per message via the paperclip button, clipboard paste, or drag-and-drop (PNG, JPEG, WebP, GIF; max 10 MB each). Large raster images are downscaled client-side to 1600 px and recompressed to keep storage reasonable. Images are sent as OpenAI `image_url` content parts or Ollama `images` base64 arrays, and included in conversation history for follow-up questions. Click any attachment or generated image to open the lightbox.
- **Privacy notes:** tool requests go directly from the browser to Open-Meteo, DuckDuckGo, Wikipedia, your SearXNG instance, your reader proxy, or your image endpoint. Tool results are sent to the selected model as tool output. A reader proxy sees the URLs you ask it to fetch; leave it empty if you do not want that fallback.

### Rendering & Markdown

- **XSS-safe Markdown renderer**: untrusted model text is escaped before formatting. Raw HTML is shown as text, unsafe link schemes (`javascript:`, `data:`, `vbscript:`, …) are blocked, remote images inside Markdown are not auto-loaded, and only fixed tags emitted by the renderer can appear. User attachments and explicitly generated images are rendered through validated, trusted UI elements instead of Markdown.
- Headings, paragraphs, bold/italic/strikethrough, inline code, links, autolinks, blockquotes, ordered/unordered/nested lists, task lists, tables, horizontal rules.
- **Fenced code blocks** with a language label, **Copy** button, and **Wrap** toggle. Code is never executed.
- **Collapsible reasoning/thinking blocks**: provider-emitted `reasoning_content`, `reasoning`, or Ollama `thinking` fields render in `<details>`; inline ` thinking…</think>` / `<thinking>…</thinking>` tags in content are extracted into `<details>` too (code fences are left untouched). Reasoning is expanded while streaming and collapses when finished.

### Persistence, import & export

- IndexedDB is the primary store for chats, presets, and endpoint configs, with automatic fallback to `localStorage`, then an in-memory store (shown in the sidebar footer).
- **Export workspace JSON** (sidebar → Export): chats, presets, endpoints, folders, including attached/generated image data. API keys and sensitive default headers (`Authorization`, `x-api-key`, tokens, cookies, …) are never included; benign routing headers such as `HTTP-Referer` and `X-Title` are kept.
- **Export a chat as Markdown** or **JSON** from the chat actions menu. Markdown export notes attached/generated images and links remote generated image URLs, but omits embedded image data; JSON keeps the full images.
- **Import** (sidebar → Import):
  - Workspace or chat **JSON** merges with existing data; ID collisions get fresh IDs; API keys in the file are ignored and imported endpoints start without keys.
  - **Markdown** transcripts using `## You` / `## User` and `## Assistant` headings (including RomanChat's own Markdown export, with settings, folder, and thinking blocks).
- Partial streaming responses are saved periodically; if the page closes mid-stream, the partial output is preserved and marked interrupted on reload.

### Accessibility & keyboard shortcuts

- Semantic landmarks, skip link, labelled controls, focus-visible styles, focus-trapped dialogs with Escape-to-close and focus restore, live announcements, ARIA tab/menu patterns, and `prefers-reduced-motion` support.
- CSP-friendly markup: no inline scripts, no inline styles, no inline event handlers, no external fonts.

| Action | Shortcut |
| --- | --- |
| Send message | `Enter` |
| New line in composer | `Shift+Enter` |
| New chat | `Ctrl/⌘ + Shift + O` |
| Focus chat search | `Ctrl/⌘ + K` |
| Toggle sidebar | `Ctrl/⌘ + B` |
| Open / close control room (right drawer) | `Ctrl/⌘ + ,` |
| Open model picker | `Ctrl/⌘ + M` |
| Regenerate last response | `Alt + R` |
| Shortcut help | `Ctrl/⌘ + /` or `?` |
| Close menu / drawer / dialog | `Esc` |

(On macOS, use `⌘` in place of `Ctrl`.)

---

## Endpoint configuration

### Base URL rules

RomanChat treats `baseUrl` as the **API root**:

| Kind | Example `baseUrl` | Requests made |
| --- | --- | --- |
| `ollama` | `http://localhost:11434` | `GET /api/tags`, `POST /api/chat` |
| `openai` | `https://api.openai.com/v1` | `GET /v1/models`, `POST /v1/chat/completions` |
| `openai` | `https://openrouter.ai/api/v1` | `GET /api/v1/models`, `POST /api/v1/chat/completions` |
| `openai` | `https://api.deepinfra.com/v1/openai` | `GET /v1/openai/models`, `POST /v1/openai/chat/completions` |
| `openai` | `http://localhost:8000` (no path) | `/v1` is appended → `/v1/models`, `/v1/chat/completions` |
| `openai` | `http://localhost:8080/ollama` | `GET /ollama/api/tags`, `POST /ollama/api/chat` (Ollama through a path-prefix proxy) |
| demo | `demo://romanchat` | No network request; local mock SSE/JSON |

- Missing schemes get `http://` (`localhost:11434` works).
- Do **not** include `/api/chat`, `/api/tags`, `/chat/completions`, or `/models` in the base URL; RomanChat rejects those with a hint.
- URLs with credentials (`https://user:pass@host`) are rejected — use the API key field or default headers.
- `defaultHeaders` must be a JSON object of header names to scalar values. OpenRouter templates prefill `HTTP-Referer` and `X-Title`; these are good places for gateway routing or `x-api-key` style auth. A custom `Authorization` header overrides the generated `Bearer <apiKey>` header.

### Provider request formats

**Ollama** (`kind: "ollama"`):

```json
{
  "model": "qwen3.5:9b",
  "messages": [{ "role": "system", "content": "…" }, { "role": "user", "content": "…" }],
  "stream": true,
  "options": { "temperature": 0.7, "top_p": 0.95, "num_predict": 1024, "num_ctx": 4096 }
}
```

Responses are parsed as NDJSON (`message.content`, optional `message.thinking`, final `done` object with `eval_count` / `prompt_eval_count`). Non-streaming `/api/chat` JSON is also supported.

**OpenAI-compatible** (`kind: "openai"`):

```json
{
  "model": "deepseek/deepseek-chat",
  "messages": [{ "role": "system", "content": "…" }, { "role": "user", "content": "…" }],
  "stream": true,
  "temperature": 0.7,
  "top_p": 0.95,
  "max_tokens": 1024
}
```

Streaming responses are parsed as SSE (`data: {...}\n\n`, terminated by `data: [DONE]`). The parser handles chunk boundaries, CRLF, comments/keep-alives, multi-line `data:` fields, `delta.content` (string or content-part array), `delta.reasoning_content` / `delta.reasoning` / `delta.thinking`, `usage`, and mid-stream `{"error": …}` events. If a server returns `application/json` even when streaming was requested, RomanChat falls back to parsing it as a single JSON completion. Non-streaming mode returns a single JSON response.

### API keys & the browser threat model

RomanChat has **no backend** — the browser calls your endpoints directly. That has real trade-offs:

- **Session-only keys (default)** are stored in `sessionStorage` for the current tab and never written to IndexedDB/localStorage. They disappear when the tab closes. The endpoint record persisted to IndexedDB has an empty `apiKey`.
- **Saved keys** are stored in IndexedDB (or the `localStorage` fallback) so you do not retype them. Anyone with access to this browser profile, or to DevTools while the page is open, can read or use them.
- Keys are masked in the UI (only `••••••••` and the storage mode are shown), never rendered into the page after saving, and **never included in JSON exports**. Sensitive default headers (`Authorization`, `x-api-key`, tokens, cookies) are also stripped from exports. Imports ignore any `apiKey` value in the file.
- Every request sends the key directly from this browser to the endpoint. Only use keys you are comfortable exposing to the device/browser profile. For shared machines, production, or team use, put a reverse proxy in front of providers and let it inject keys server-side (see below).

### CORS

Browsers enforce CORS on requests from `http://localhost:8000` (or wherever you serve RomanChat) to another origin. Browsers deliberately report CORS rejections and network failures the same way (`TypeError: Failed to fetch`), so RomanChat reports both as **“Connection blocked or endpoint unreachable”** and lists the likely fixes.

#### Ollama

Ollama blocks browser origins by default. Allow the origin serving RomanChat when starting Ollama:

```bash
# Recommended: allow only the origin(s) you actually use
OLLAMA_ORIGINS="http://localhost:8000,http://127.0.0.1:8000" ollama serve

# Local development only: allow any origin
OLLAMA_ORIGINS=* ollama serve
```

- If Ollama runs as a service, set `OLLAMA_ORIGINS` in its environment (for example `systemctl edit ollama` → `Environment="OLLAMA_ORIGINS=http://localhost:8000"`), then restart it.
- To reach Ollama on another machine (LAN/Tailscale), bind it with `OLLAMA_HOST=0.0.0.0:11434`, set `OLLAMA_ORIGINS` to your RomanChat origin, and make sure the firewall allows only trusted networks. **Ollama has no built-in authentication** — never expose it directly to the public internet.
- If RomanChat is served over HTTPS, it cannot call an `http://` Ollama URL directly (mixed content). Put Ollama behind an HTTPS reverse proxy instead.

#### Remote providers

OpenRouter, DeepInfra, and most hosted APIs do not accept arbitrary browser origins, and some reject browser-origin requests entirely. If a direct call fails with **“Connection blocked or endpoint unreachable”** or a CORS error in DevTools, use a same-origin reverse proxy. Some providers also send permissive CORS headers; direct calls can work, but your API key is then present in the browser.

### Same-origin reverse proxy with Caddy

Serving RomanChat and proxying APIs through one origin removes CORS, keeps API keys out of the browser, and works over HTTPS. Example `Caddyfile`:

```caddyfile
:8080 {
    root * /path/to/RomanChat
    file_server

    # Ollama: browser calls /ollama/api/... -> 127.0.0.1:11434/api/...
    handle_path /ollama/* {
        reverse_proxy 127.0.0.1:11434
    }

    # OpenAI: browser calls /openai/v1/... -> https://api.openai.com/v1/...
    # Caddy injects the key; no key is stored in RomanChat.
    handle_path /openai/* {
        reverse_proxy https://api.openai.com {
            header_up Host api.openai.com
            header_up Authorization "Bearer {env.OPENAI_API_KEY}"
        }
    }
}
```

Run it with your key in the environment:

```bash
# Ollama should allow the proxied origin:
OLLAMA_ORIGINS="http://localhost:8080" ollama serve &
OPENAI_API_KEY="sk-..." caddy run
# open http://localhost:8080
```

Then add endpoints in RomanChat:

- Ollama via proxy: kind `ollama`, base URL `http://localhost:8080/ollama` (leave API key empty).
- OpenAI via proxy: kind `openai`, base URL `http://localhost:8080/openai/v1` (leave API key empty — Caddy adds it).

Notes:

- `handle_path` strips the matched prefix before forwarding; that is why `/openai/v1/chat/completions` reaches `https://api.openai.com/v1/chat/completions`.
- For OpenRouter or DeepInfra, copy the second block, change the upstream URL/Host, and add the provider's required headers (`HTTP-Referer`, `X-Title`, etc.) via `header_up`.
- When proxying Ollama, the browser's `Origin` header must be allowed by `OLLAMA_ORIGINS` (as shown above) or overridden at the proxy.
- To expose the proxy safely beyond localhost, add TLS (Caddy does this automatically for real hostnames), authentication, and rate limits.

---

## Diagnostics & troubleshooting

Failures are shown in the endpoint card, the model picker, and the assistant turn with a title, message, provider detail (when available), and suggested fixes. Partial model output is preserved above the diagnostic.

| What you see | Likely cause | What to do |
| --- | --- | --- |
| **Connection blocked or endpoint unreachable** | CORS rejection, server down, wrong URL, or mixed content (HTTPS page → HTTP endpoint). Browsers report all of these identically. | Check the base URL and server; set `OLLAMA_ORIGINS`; use a same-origin reverse proxy; avoid HTTPS→HTTP calls. |
| **Authentication failed (401)** | Missing, wrong, or expired API key. | Edit the endpoint and enter a valid key; for proxies check `Authorization` forwarding; Ollama usually needs no key. |
| **Access forbidden (403)** | Key lacks model/region access, quota/credit issue, or gateway policy. | Check provider dashboard, model access, and proxy headers. |
| **Endpoint or model not found (404)** | Base URL wrong (missing `/v1` or `/v1/openai`, extra `/api` path, proxy path rewrite), or model ID does not exist. | Fix the API root; for Ollama use the server root; pick or enter a valid model ID. |
| **Request timed out** / **Stream timed out** | Endpoint did not respond within 20 s, or a stream stalled for 60 s without data. | Verify connectivity; try a smaller model; check reverse-proxy read timeouts; retry. |
| **Stream interrupted** | Network drop, proxy timeout, or server closed the stream early. | Partial output is kept. Retry/regenerate, check network stability or proxy buffering/timeouts. |
| **Request rejected (400)** | Model does not accept the selected parameters (for example `max_tokens` too large) or payload shape. | Read the provider detail; lower max tokens; adjust temperature/top_p; verify the model supports chat completions. |
| **Rate limited (429)** / **Provider server error (5xx)** | Provider throttling or outage. | Wait/retry, check quota, or switch to another enabled endpoint/model. |
| **Unexpected response** | Endpoint returned HTML/login page or non-JSON, or the endpoint kind does not match the server. | Check base URL/kind (`ollama` vs `openai`), proxy path rewriting, and whether a gateway login page intercepted the request. |
| **Stream error** | Provider sent an SSE/NDJSON error object or malformed stream data. | Partial output is kept. Retry, switch models, or inspect the provider detail. |
| Endpoint lists no models | `/models` unsupported/hidden, or probe failed. | Fix the probe error, or use **Use a model ID manually** in the Models tab. |

Other notes:

- **Empty model responses** are reported as an error rather than silently creating a blank turn; regenerate to retry.
- **HTTPS pages calling `http://` endpoints** are blocked by browser mixed-content rules, even if CORS is configured. Use HTTPS or localhost.
- **Streaming off**: disable **Stream responses** in Parameters for providers that do not support SSE; RomanChat parses the single JSON response instead.
- **OpenAI “reasoning” models** that only accept `max_completion_tokens` instead of `max_tokens` may need a gateway that maps the field; RomanChat sends the standard `max_tokens` control shown in the UI.

---

## Project structure

```text
RomanChat/
├── index.html          # Semantic shell, CSP meta tag, dialogs/controls markup, no inline JS/CSS
├── styles.css          # Design tokens, dark/light themes, responsive layout, components, Markdown
├── favicon.svg
├── package.json        # Only sets "type": "module" + test/start scripts; no dependencies or build
├── smoke-test.mjs      # Node built-in test runner suite (54 tests, zero dependencies)
└── src/
    ├── app.js          # UI state, controller, agent tool loop, attachments, image jobs, shortcuts
    ├── providers.js    # Endpoint registry, URL/header builders, probes, request adapters, demo agent, diagnostics
    ├── stream.js       # Unified ReadableStream reader: Ollama NDJSON + OpenAI SSE, tool-call assembly, rAF batching
    ├── render.js       # XSS-safe Markdown renderer, code blocks, reasoning/thinking details
    ├── tools.js        # Browser-side tools: weather, search, page reader, local illustrator, provider image generation
    └── storage.js      # IndexedDB + localStorage/memory fallbacks, JSON export/import, Markdown export/import
```

### Architecture notes

- **`providers.js`**
  - Endpoint templates, `normalizeBaseUrl`, `parseHeadersInput`, `buildApiUrl`, `buildHeaders`.
  - `normalizeOllamaModels`, `normalizeOpenAIModels`, `normalizeModels`, `fetchModels`, `probeEndpoint`.
  - `buildChatPayload`, `performChatRequest`, `readResponseJson`, `extractNonStreamResult`, `normalizeUsage`, `normalizeToolCalls`.
  - Multimodal payloads: OpenAI `image_url` content parts + `tool_calls`/`tool` messages; Ollama base64 `images` + object-argument `tool_calls` + `tool_name` results.
  - `classifyHttpError`, `diagnoseError`, `ProviderError`.
  - Offline demo transport: `createDemoEndpoint`, `createDemoModels`, `buildDemoReply`; streams OpenAI-style SSE (including tool-call deltas) through the real parser and acts as a small tool-calling agent when tools are supplied.
- **`stream.js`**
  - `createSSEParser`: incremental SSE parser (comments, CRLF, multi-line data, event names).
  - `readChatStream`: unified reader for `ollama` NDJSON and `openai` SSE. Supports `AbortSignal`, idle timeout, partial-output reporting on errors, reasoning deltas, usage/finish reason capture, and streaming tool-call assembly (`delta.tool_calls` / `message.tool_calls`).
  - `createTokenBatcher`: batches token callbacks to one flush per `requestAnimationFrame` (with a `setTimeout` fallback outside browsers).
  - `StreamError`: carries `code`, `detail`, and `partial` content.
- **`tools.js`**
  - `getToolSchemas`, `normalizeToolSettings`, `executeTool`.
  - `getWeather` (Open-Meteo), `webSearch` (DuckDuckGo + Wikipedia / SearXNG), `fetchUrl` (direct + reader proxy fallback, private-host blocking, HTML-to-text), `generateLocalIllustration` (deterministic procedural SVG), `generateImage` (OpenAI-compatible `/images/generations`).
- **`render.js`**
  - `escapeHtml`, `sanitizeUrl`, `extractThinking`, `renderMarkdown`, `renderReasoning`.
  - Markdown is parsed by a small scanner/tokenizer rather than by injecting pre-escaped HTML through permissive regexes. Only fixed tags emitted by the renderer appear in output.
- **`storage.js`**
  - `initStorage`: prefers IndexedDB (`romanchat-db`), falls back to `localStorage`, then memory.
  - `normalizeSettings`, `normalizePreset`, `normalizeChat`: defensive normalization; orphaned streaming messages become `error` with `STREAM_INTERRUPTED` and keep partial content.
  - `serializeExport`, `parseImportJSON`: API keys stripped/ignored.
  - `chatToMarkdown`, `parseChatMarkdown`: Markdown transcript export/import.
- **`app.js`**
  - Entry module loaded by `<script type="module" src="./src/app.js">`.
  - Streaming pipeline: `performChatRequest` → `readChatStream` → rAF batchers → DOM updates; finalization computes telemetry, saves the chat, and refreshes only the affected message.
  - Agent loop: up to 6 tool rounds per assistant turn, live tool trace updates, aggregated usage across rounds, automatic retry without tools when a provider rejects tool definitions, and partial-output preservation on stop/error.
  - Image pipeline: client-side image downscaling/compression, validated attachment storage, OpenAI/Ollama multimodal message building, image lightbox/download, quick image generator, and provider/local image tool results.
  - Modal system with focus trap, Escape/backdrop close, busy state, and focus restore.

### Security posture

- `index.html` includes a restrictive CSP meta tag: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob: https:; font-src 'self'; connect-src http: https:; …`. No inline scripts, inline styles, or inline event handlers are used.
- All model/user/imported text rendered into HTML goes through `escapeHtml` or fixed renderer output. Imported chat titles, folder names, endpoint names, model IDs, preset names, diagnostics, telemetry labels, and tool summaries are escaped.
- Links open with `target="_blank" rel="noopener noreferrer nofollow"`; only `http:`, `https:`, and `mailto:` are permitted.
- Images in Markdown are rendered as links (`[image: alt]`), never fetched automatically. User attachments are accepted only as validated `data:image/(png|jpeg|webp|gif);base64,…` URLs; generated images may also use HTTPS URLs from the configured image endpoint. Both are rendered through trusted image elements with escaped attributes, never injected HTML.
- `fetch_url` blocks localhost, private-network, link-local, Tailscale/CGNAT, `.local`, and credentialed URLs to avoid model-driven probing of local services; it is not a substitute for network-level isolation.
- Tool results are untrusted text: they are sent back to the model and displayed escaped. Models can be influenced by prompt injection from fetched pages; review tool actions and use a reader proxy/image endpoint you trust.
- Code blocks are rendered as escaped text with copy/wrap controls; nothing is executed.
- No analytics, telemetry, external fonts, CDNs, or third-party scripts. Network requests happen only for endpoints, tools, and image services you configure (plus the demo endpoint’s optional weather/search calls when you ask for them).

---

## Testing

Requires **Node.js 18+** (for the built-in test runner, `Response`, and `ReadableStream`). No packages to install.

```bash
node --test smoke-test.mjs
# or: npm test
```

The 54 tests cover:

- **HTML escaping & Markdown/XSS safety**: script/img/svg/iframe injection, unsafe link schemes, escaped code fences, safe links/autolinks, formatting, tables, lists, task lists, thinking tags vs. code fences, malformed input.
- **SSE parsing**: chunk splits, CRLF, comments, multi-line data, reasoning/content deltas, streaming tool-call assembly, usage, `[DONE]`, EOF without `[DONE]`, provider error events, malformed SSE, mid-stream network failure, `AbortController` cancellation, idle-stream timeout, partial-output preservation.
- **NDJSON (Ollama) parsing**: split lines, CRLF, thinking + content, streaming tool calls, final line without newline, usage mapping, error objects, malformed lines.
- **Token batching**: one flush per animation frame, immediate flush, cancel.
- **Provider normalization & adapters**: Ollama `/api/tags`, OpenAI `/v1/models`, dedupe, URL rules for Ollama/OpenAI/OpenRouter/DeepInfra/custom/demo, invalid URL rejection, headers JSON validation, request payload mapping, multimodal image parts and tool-call/tool-result formatting for OpenAI and Ollama, tool-call extraction, usage normalization, non-streaming extraction, HTTP/CORS/timeout diagnostics, fetch URL/header/body construction, 401 classification, timeout handling, model fetching and probing, demo SSE + JSON transports, demo agent tool-call round-trips.
- **Tools & image generation**: tool schemas/settings normalization, private URL blocking, HTML-to-text extraction, Open-Meteo weather formatting, DuckDuckGo + Wikipedia and SearXNG search/fallback, direct page fetch + reader-proxy fallback, deterministic local SVG illustration generation, OpenAI-compatible `/images/generations` success/error handling, unknown tool handling.
- **Storage & portability**: settings/preset/chat normalization, image attachment/tool-trace normalization and unsafe data rejection, orphaned stream/tool recovery, JSON export secret stripping, JSON import secret ignoring, Markdown export/import round-trip, IndexedDB/localStorage/memory fallback CRUD.

### Manual smoke test (offline)

1. `python3 -m http.server 8000`
2. Open `http://localhost:8000`.
3. Click **Generate an image** (works offline via the local SVG illustrator) and open the result in the lightbox. Then try **Check today’s weather** or **Search the web** (requires internet) to watch the demo agent call live tools.
4. Attach an image with the paperclip, clipboard paste, or drag-and-drop and send it; the demo acknowledges the attachment. Connect a vision model to analyze the pixels.
5. Open **Controls → Tools** to toggle tools, configure SearXNG / reader proxy / image endpoint + model, or use the quick image generator.
6. Open **Controls → Models**, choose `atlas-thinking`, and send a message. The **Thinking** block streams open, then collapses when done.
7. Open **Controls → Endpoints**, edit or add an endpoint, toggle it, reorder it, test it, and inspect the Security & CORS notes.
8. Try **Edit & branch**, folder creation, pin/archive, presets, export, and import.

---

## Browser support & limitations

- Modern evergreen browsers with ES modules, `ReadableStream`, `AbortController`, IndexedDB, `<details>`, and `inert` (Chrome/Edge, Firefox, Safari 15.5+). The UI is responsive down to small phone widths.
- RomanChat is a **single-user, browser-local** client. There are no accounts, server-side sync, or multi-device sync; use JSON export/import to move data.
- Tools require a model/endpoint that supports tool calling. If a provider rejects tool definitions with a 400/422, RomanChat retries once without tools; you can also turn tools off in the Tools tab. Weather, built-in search, and local illustration work without any extra key; image generation through a provider requires an OpenAI-compatible `/images/generations` endpoint and model.
- Vision (image understanding) requires a multimodal model and endpoint. The offline demo only acknowledges attachments; it cannot inspect pixels.
- Attachments: up to 4 images per message, PNG/JPEG/WebP/GIF, max 10 MB each before client-side downscaling/compression. HEIC and other formats are not decoded by the browser input filter. JSON exports include embedded image data and can be large; Markdown exports omit embedded image data.
- API keys saved on-device and direct remote calls carry browser-side exposure; use session-only keys or a reverse proxy with server-side key injection.
- `num_ctx` is sent only to Ollama endpoints; OpenAI-compatible APIs ignore it. Some reasoning models require non-standard parameter names; a gateway can translate them.
- Markdown import expects role headings (`## You`/`## User` and `## Assistant`). Markdown files without those headings are rejected with a helpful error.
- Exports include full chat content; review them before sharing. API keys are never exported.

---

## License

No license file is bundled with this project; add one before distributing if needed.

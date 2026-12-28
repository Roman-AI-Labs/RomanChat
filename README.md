<h1 align="center">RomanChat</h1>

<p align="center"><strong>Your own private AI chat workspace — no build step, no backend, no accounts. Connect straight from your browser to Ollama or any OpenAI-compatible provider.</strong></p>

<p align="center">
  <img src="https://img.shields.io/badge/stack-HTML%20%2B%20CSS%20%2B%20ES%20modules-f7df1e?style=flat" alt="HTML, CSS, and ES modules">
  <img src="https://img.shields.io/badge/build-none%20(static%20files)-brightgreen?style=flat" alt="Zero build step">
  <img src="https://img.shields.io/badge/endpoints-Ollama%20%2B%20OpenAI--compatible-blue?style=flat" alt="Ollama and OpenAI-compatible endpoints">
  <img src="https://img.shields.io/badge/tools-weather%20%C2%B7%20search%20%C2%B7%20web%20%C2%B7%20images-orange?style=flat" alt="Built-in tools: weather, search, page reading, image generation">
  <img src="https://img.shields.io/badge/license-not%20specified-lightgrey?style=flat" alt="License not specified">
</p>

## What is RomanChat?

RomanChat is a browser-based chat interface that connects to the AI models you choose. It is **local-first**: there is no RomanChat backend — your chats, presets, images, and endpoint settings stay in your browser's own storage, and prompts go straight from the tab to the model server.

An **endpoint** is simply a model server. RomanChat speaks to **Ollama** (a local model runner) and **OpenAI-compatible APIs** (hosted providers or local gateways that expose the same `/v1/chat/completions` shape). Replies stream token by token over **SSE** (Server-Sent Events) or **NDJSON** (newline-delimited JSON), two plain-text streaming formats, and are rendered with a safety-first Markdown renderer.

When you turn tools on, the model can also use your browser to check the **weather**, **search the web**, **read a web page**, or **generate an image**. You can attach images for vision-capable models too. Because the browser makes every request, model servers need to allow browser access via **CORS** (cross-origin resource sharing), and API keys live in the browser — see [Security notes](#security-notes).

Inspired by Open WebUI.

## What you get

- **One workspace, many endpoints.** Save Ollama, OpenRouter, DeepInfra, OpenAI, custom gateways, and the offline demo side by side; switch models mid-conversation and see which endpoint/model produced each reply.
- **Instant offline demo.** A built-in mock endpoint streams realistic replies (including a reasoning model) through the real SSE parser. With tools enabled it behaves like a small agent and can request weather, search, page reads, or image generation — and the local image illustrator works with no network at all.
- **Tools, browsing & images.** Native tool calling for OpenAI-compatible and Ollama endpoints, an agent loop of up to 6 rounds, a live "Tools used" trace, image attachments for vision models, and image generation through a local SVG illustrator or an OpenAI-compatible `/images/generations` endpoint.
- **Local-first persistence.** Chats, presets, and endpoint configs use **IndexedDB** (the browser's structured local database), with automatic `localStorage` and in-memory fallbacks. Folders and UI preferences use `localStorage`.
- **Useful chat controls.** System prompt, sampling settings, reusable presets, regenerate, edit-and-branch, stop with partial output preserved, pin/archive/folders, search, and JSON/Markdown export and import.
- **Safe rendering by default.** Model text is escaped before Markdown formatting; raw HTML is shown as text, unsafe link schemes are blocked, remote images in Markdown are never auto-loaded, and code is never executed.
- **Actionable errors, no hidden services.** Connection, auth, CORS, timeout, stream, and tool failures show plain-language diagnostics with suggested fixes while keeping partial output. No analytics, telemetry, external fonts, CDNs, or third-party scripts.

## How it works

```text
Browser tab (static files: index.html, styles.css, src/*.js)
   │  fetch() with optional API key / default headers
   ├── Ollama endpoint        GET /api/tags, POST /api/chat              (NDJSON)
   ├── OpenAI-compatible      GET {base}/models, POST {base}/chat/completions (SSE or JSON)
   ├── demo://romanchat       built-in mock — no network request
   └── Tools (only when you ask)
       ├── get_weather        Open-Meteo (no key)
       ├── web_search         DuckDuckGo + Wikipedia, or your SearXNG
       ├── fetch_url          direct fetch, or reader proxy fallback (default r.jina.ai)
       └── generate_image     local SVG illustrator, or your image endpoint
   │
   ▼
render.js (escape → Markdown)   storage.js (IndexedDB → localStorage → memory)
```

There is nothing to compile or install. A static file server is enough; the browser does the rest. When a model asks for a tool, RomanChat runs it in the browser, shows the result in a collapsible trace, sends the result back to the model, and lets it continue — up to 6 rounds per reply.

<details>
<summary>Project structure</summary>

```text
RomanChat/
├── index.html          # Shell, CSP meta tag, dialogs/controls (no inline JS/CSS)
├── styles.css          # Design tokens, dark/light themes, responsive layout
├── package.json        # "type": "module" + test/start scripts; no dependencies
├── smoke-test.mjs      # Node built-in test runner suite (54 tests)
└── src/
    ├── app.js          # UI state, controller, agent tool loop, attachments, shortcuts
    ├── providers.js    # URLs/headers, probes, adapters, demo agent, diagnostics
    ├── stream.js       # Ollama NDJSON + OpenAI SSE reader, tool-call assembly, cancellation
    ├── tools.js        # Weather, search, page reader, local illustrator, image generation
    ├── render.js       # XSS-safe Markdown, code blocks, reasoning details
    └── storage.js      # IndexedDB/localStorage/memory, JSON/Markdown import-export
```

</details>

## Quick start

**Prerequisites:** a modern browser, and Python 3 (or any static file server). Node.js 18+ is only needed for the test suite. Ollama is optional.

```bash
git clone https://github.com/Roman-AI-Labs/RomanChat.git
cd RomanChat
python3 -m http.server 8000
# open http://localhost:8000
```

`npm start` runs the same Python server. Any static server works (Caddy, nginx, etc.).

> **Why not open `index.html` directly?** Browsers restrict ES module imports, IndexedDB, and secure-context APIs on `file://` URLs. Serving the folder over `http://localhost` avoids those restrictions.

### Try it offline first

On first launch RomanChat creates two saved endpoints:

| Endpoint | State | What it is |
| --- | --- | --- |
| **Demo · Offline** | Enabled | Built-in mock at `demo://romanchat`. Its replies never leave the browser. |
| **Local Ollama** | Disabled | Ready-to-enable endpoint for `http://localhost:11434`. |

The demo exposes three models: `atlas-8b` (general replies), `atlas-thinking` (streams a collapsible **Thinking** block before the answer), and `codex-mini` (code-oriented replies). It streams real OpenAI-style SSE chunks (`data: {...}` + `[DONE]`) through the same parser used for live providers, so streaming, stop/partial output, telemetry, reasoning, presets, folders, images, tools, and export/import all work with no model server running.

With tools enabled, the demo also acts as a tiny tool-using agent. Try the welcome suggestions:

- **Check today's weather** — calls Open-Meteo for current conditions and a 3-day forecast.
- **Generate an image** — draws a local procedural SVG illustration with no network request.
- **Search the web** — queries DuckDuckGo Instant Answer + Wikipedia.
- **Share an image** — attach, paste, or drop an image into the composer; the demo acknowledges it (connect a vision-capable model to analyze actual pixels).

You can add the demo later via **Controls → Endpoints → Add → Offline demo (mock)**, or **Use offline demo** on the welcome screen.

## Common workflows

### 1. Chat with the offline demo

Open the welcome screen, click a suggestion (for example **Compare two approaches**), and watch the reply stream in. Switch to `atlas-thinking` in the model picker to see the **Thinking** block stream open and collapse when finished. Try **Stop**, **Regenerate**, and **Copy**/**Wrap** on a code block.

### 2. Use tools, browse, and generate images

Open **Controls → Tools**. There you can toggle tools for the current chat, enable or disable each tool, and configure providers. You can also generate an image directly from the quick image generator, even with a model that doesn't support tool calling.

| Tool | What it does | Setup |
| --- | --- | --- |
| `get_weather` | Current conditions + 3-day forecast for a place | Open-Meteo; no key |
| `web_search` | Web results for a query | Built-in DuckDuckGo + Wikipedia, or your own SearXNG (`/search?format=json`) |
| `fetch_url` | Fetch a public web page and extract readable text | Direct browser fetch, then optional reader proxy fallback (default `https://r.jina.ai/`; clear it for direct-only) |
| `generate_image` | Create an image in the chat | Built-in local SVG illustrator (offline), or an OpenAI-compatible `POST /images/generations` endpoint + model (auto mode can reuse the current OpenAI chat endpoint) |

- **Tool calling needs a capable model.** OpenAI-compatible endpoints use `tools` + `tool_calls`; Ollama uses `tools` + `message.tool_calls`. If a provider rejects tool definitions with a 400/422, RomanChat retries once without tools. You can also turn tools off in the Tools tab.
- **Tool safety:** `fetch_url` blocks localhost, private-network, link-local, Tailscale/CGNAT, `.local`, and URLs containing credentials. Generated images and attachments open in a lightbox and can be downloaded.
- **Privacy:** tool requests go directly from your browser to Open-Meteo, DuckDuckGo, Wikipedia, your SearXNG instance, your reader proxy, or your image endpoint. Tool results are sent to the selected model. A reader proxy sees the URLs you ask it to read.

### 3. Share images with a vision model

Attach up to **4 images per message** with the paperclip button, clipboard paste, or drag-and-drop. Supported formats are PNG, JPEG, WebP, and GIF, up to **10 MB each**; large raster images are downscaled client-side to 1600 px and recompressed to keep storage reasonable. Images are sent as OpenAI `image_url` content parts or Ollama base64 `images` arrays, stay in conversation history for follow-up questions, and open in a lightbox when clicked.

The offline demo only acknowledges attachments; connect a multimodal model to analyze the pixels.

### 4. Connect a local Ollama server

Ollama blocks browser origins by default, so allow the origin serving RomanChat:

```bash
OLLAMA_ORIGINS="http://localhost:8000,http://127.0.0.1:8000" ollama serve
```

Then open **Controls → Endpoints**, enable **Local Ollama** (or add one with kind `ollama` and base URL `http://localhost:11434`), click **Test**, and refresh the model picker. No API key is needed for local Ollama.

### 5. Connect a hosted OpenAI-compatible provider

Add an endpoint from the **OpenRouter**, **DeepInfra**, **OpenAI**, or **Custom OpenAI-compatible** template, paste your API key, and test the connection. Base URLs are API roots, not full routes:

| Kind | Example `baseUrl` | Requests made |
| --- | --- | --- |
| `ollama` | `http://localhost:11434` | `GET /api/tags`, `POST /api/chat` |
| `openai` | `https://api.openai.com/v1` | `GET /v1/models`, `POST /v1/chat/completions` |
| `openai` | `https://openrouter.ai/api/v1` | `GET /api/v1/models`, `POST /api/v1/chat/completions` |
| `openai` | `https://api.deepinfra.com/v1/openai` | `GET /v1/openai/models`, `POST /v1/openai/chat/completions` |
| `openai` | `http://localhost:8000` (no path) | `/v1` is appended → `/v1/models`, `/v1/chat/completions` |
| `openai` | `http://localhost:8080/ollama` | `GET /ollama/api/tags`, `POST /ollama/api/chat` (path-prefix proxy) |
| `demo` | `demo://romanchat` | No network request; local mock SSE/JSON |

Rules enforced by the endpoint editor:

- Missing schemes get `http://` (`localhost:11434` works).
- Do **not** include `/api/chat`, `/api/tags`, `/api/generate`, `/api/embed`, `/chat/completions`, `/completions`, `/responses`, or `/models` in the base URL; RomanChat rejects them with a hint.
- URLs with credentials (`https://user:pass@host`) are rejected — use the API key field or default headers.
- `defaultHeaders` must be a JSON object mapping header names to scalar values. OpenRouter templates prefill `HTTP-Referer` and `X-Title`. A custom `Authorization` header overrides the generated `Bearer <apiKey>` header.

Most hosted providers do not allow arbitrary browser origins. If a direct call fails with **“Connection blocked or endpoint unreachable”** or a CORS error in DevTools, use the reverse proxy below.

### 6. Put a same-origin reverse proxy in front (recommended for remote APIs)

Serving RomanChat and proxying APIs through one origin removes CORS, keeps API keys out of the browser, and works over HTTPS. Example `Caddyfile`:

```caddyfile
:8080 {
    root * /path/to/RomanChat
    file_server

    # Browser calls /ollama/api/... -> 127.0.0.1:11434/api/...
    handle_path /ollama/* {
        reverse_proxy 127.0.0.1:11434
    }

    # Browser calls /openai/v1/... -> https://api.openai.com/v1/...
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
OLLAMA_ORIGINS="http://localhost:8080" ollama serve &
OPENAI_API_KEY="sk-..." caddy run
# open http://localhost:8080
```

Then add endpoints in RomanChat with empty API keys:

- Ollama via proxy: kind `ollama`, base URL `http://localhost:8080/ollama`
- OpenAI via proxy: kind `openai`, base URL `http://localhost:8080/openai/v1`

`handle_path` strips the matched prefix before forwarding, so `/openai/v1/chat/completions` reaches `https://api.openai.com/v1/chat/completions`. For other providers, change the upstream URL/Host and add required headers (`HTTP-Referer`, `X-Title`, etc.) via `header_up`. When proxying Ollama, its `Origin` header must be allowed by `OLLAMA_ORIGINS` (as shown) or overridden at the proxy. If exposing the proxy beyond localhost, add TLS, authentication, and rate limits.

### 7. Reuse presets, branch a conversation, and move data

- **Presets:** four starters ship built in (Balanced, Precise Coder, Editorial Writer, Concise Analyst); create, edit, duplicate, or delete your own.
- **Edit & branch:** on any user message choose **Edit & branch** to create a new chat from the earlier messages plus your edited prompt and generate a fresh reply. The original chat is untouched.
- **Export/import:** sidebar **Export** writes workspace JSON (chats, presets, endpoints, folders) with API keys and sensitive default headers removed; attached and generated image data is included. **Import** accepts workspace/chat JSON or Markdown transcripts using `## You`/`## User` and `## Assistant` headings, up to 20 MB. Imported endpoints start without keys; ID collisions get fresh IDs. Per-chat Markdown export notes images and links remote generated image URLs but omits embedded image data; JSON chat export keeps full images.

## Configuration reference

### Chat settings

Defaults come from `src/storage.js`; values are clamped when saved.

| Setting | Default | Range / notes |
| --- | --- | --- |
| System prompt | empty | Prepended to chat messages |
| Temperature | `0.7` | `0`–`2` |
| Top P | `0.95` | `0`–`1` |
| Max tokens | `1024` | `1`–`131072`; sent as `max_tokens` (OpenAI) or `num_predict` (Ollama) |
| Context size (`num_ctx`) | `4096` | `256`–`131072`; Ollama only |
| Stream responses | on | Disable for servers without SSE/NDJSON streaming |
| Tools | on | Per-chat toggle; individual tools and providers are configured in **Controls → Tools** |

### Tool settings

| Setting | Default | Notes |
| --- | --- | --- |
| Weather / Search / Browse / Image | on | Per-tool switches in the Tools tab |
| Search provider | built-in | `builtin` (DuckDuckGo + Wikipedia) or `searxng` with a SearXNG base URL |
| Reader proxy | `https://r.jina.ai/` | Fallback when direct page fetch is blocked by CORS; empty string means direct-only |
| Image endpoint | Auto | Auto uses the current chat endpoint when it is OpenAI-compatible and an image model is set; otherwise it falls back to the local illustrator. Pick an endpoint to force it. |
| Image model | empty | Required for endpoint-based generation (for example `dall-e-3` or a FLUX model); with auto mode, setting it enables the OpenAI chat endpoint for images |

### Endpoint fields

| Field | Meaning |
| --- | --- |
| `name` | Display name in the UI |
| `kind` | `ollama` (native `/api`) or `openai` (`/v1`-style chat completions) |
| `baseUrl` | API root (see URL rules above) |
| `apiKey` | Optional; masked in the UI and never shown after saving |
| `keyStorage` | `session` (default; tab-only `sessionStorage`) or `local` (saved in IndexedDB/localStorage) |
| `defaultHeaders` | JSON object of header names to scalar values, merged into every request |
| `enabled` | Enabled endpoints are probed and appear in the unified model picker |
| `order` | Display/probe order; reorder with up/down buttons |

<details>
<summary>Provider request formats and streaming details</summary>

**Ollama** (`kind: "ollama"`):

```json
{ "model": "qwen3.5:9b",
  "messages": [{ "role": "system", "content": "…" }, { "role": "user", "content": "…" }],
  "stream": true, "options": { "temperature": 0.7, "top_p": 0.95, "num_predict": 1024, "num_ctx": 4096 } }
```

Responses are parsed as NDJSON (`message.content`, optional `message.thinking`, `message.tool_calls`, final `done` object with `eval_count` / `prompt_eval_count`). Non-streaming `/api/chat` JSON is also supported. Images are sent as base64 `images` arrays; tool results are sent back as `role: "tool"` messages.

**OpenAI-compatible** (`kind: "openai"`):

```json
{ "model": "deepseek/deepseek-chat",
  "messages": [{ "role": "system", "content": "…" }, { "role": "user", "content": "…" }],
  "stream": true, "temperature": 0.7, "top_p": 0.95, "max_tokens": 1024 }
```

Streaming responses are parsed as SSE (`data: {...}\n\n`, terminated by `data: [DONE]`). The parser handles chunk boundaries, CRLF, comments/keep-alives, multi-line `data:` fields, `delta.content` (string or content-part array), reasoning fields (`reasoning_content`, `reasoning`, `thinking`, `reasoning_text`), streaming `delta.tool_calls`, `usage`, and mid-stream `{"error": …}` events. If a server returns `application/json` even when streaming was requested, RomanChat parses it as a single JSON completion.

**Telemetry strip:** TTFT (request start → first content/reasoning chunk; ≈ total latency for non-streaming), tokens/sec (provider usage when available, otherwise `ceil(chars / 4)` marked with `~`), total latency, token count, and endpoint/model tag. **Reasoning display:** provider reasoning fields and inline ` thinking…` / `<thinking>…</thinking>` tags render in collapsible `<details>` blocks (code fences stay intact), expanded while streaming and collapsed when finished.

</details>

### Keyboard shortcuts

| Action | Shortcut |
| --- | --- |
| Send message / new line | `Enter` / `Shift+Enter` |
| New chat | `Ctrl/⌘ + Shift + O` |
| Focus chat search | `Ctrl/⌘ + K` |
| Toggle sidebar | `Ctrl/⌘ + B` |
| Open / close control room | `Ctrl/⌘ + ,` |
| Open model picker | `Ctrl/⌘ + M` |
| Regenerate last response | `Alt + R` |
| Shortcut help | `Ctrl/⌘ + /` or `?` |
| Close menu / drawer / dialog | `Esc` |

On macOS use `⌘` in place of `Ctrl`. Shortcuts are ignored while typing in a field, except `Ctrl/⌘` combinations.

## Security notes

RomanChat has **no backend** — the browser calls your endpoints and tools directly. That has real trade-offs:

- **Session-only keys (default)** live in `sessionStorage` for the current tab and are never written to IndexedDB/localStorage. They disappear when the tab closes; the persisted endpoint record has an empty `apiKey`.
- **Saved keys** are stored in IndexedDB (or the `localStorage` fallback) so you do not retype them. Anyone with access to this browser profile, or to DevTools while the page is open, can read or use them.
- Keys are masked in the UI, never rendered into the page after saving, and **never included in JSON exports**. Sensitive default headers (`Authorization`, `x-api-key`, tokens, secrets, cookies) are stripped from exports; benign routing headers such as `HTTP-Referer` and `X-Title` are kept. Imports ignore any `apiKey` in the file.
- Every request sends the key directly from this browser to the endpoint. Only use keys you are comfortable exposing to the device/browser profile. For shared machines, production, or team use, put a reverse proxy in front of providers and inject keys server-side.
- **CORS and mixed content:** browsers report CORS rejections and network failures identically (`TypeError: Failed to fetch`), so RomanChat reports both as “Connection blocked or endpoint unreachable.” An `https://` page cannot call an `http://` endpoint directly (mixed content).
- **Ollama has no built-in authentication.** If binding it beyond localhost (`OLLAMA_HOST=0.0.0.0:11434`), restrict access to trusted networks and never expose it to the public internet.
- **Untrusted model output:** `index.html` ships a restrictive CSP meta tag (`default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob: https:; connect-src http: https:; …`), with no inline scripts, styles, or event handlers. Model/user/imported text is escaped or emitted only through fixed renderer tags; links open with `target="_blank" rel="noopener noreferrer nofollow"` and only `http:`, `https:`, and `mailto:` are permitted; Markdown images become links (`[image: alt]`), never fetched automatically.
- **Images and tool results are treated carefully:** attachments must be validated `data:image/(png|jpeg|webp|gif);base64,…` URLs, generated images use validated image elements, and tool output is displayed as escaped text. Tool results are untrusted input to the model, and a fetched web page can contain prompt injection — review tool actions and only configure a reader proxy or image endpoint you trust.
- **`fetch_url` is not a network firewall.** It blocks localhost, private-network, link-local, Tailscale/CGNAT, `.local`, and credentialed URLs to reduce model-driven probing, but it is not a substitute for network-level isolation. A reader proxy sees every URL you ask it to fetch.

## Diagnostics & troubleshooting

Failures appear in the endpoint card, model picker, and assistant turn with a title, message, provider detail, and suggested fixes. Partial model output is preserved above the diagnostic.

| What you see | Likely cause | What to do |
| --- | --- | --- |
| **Connection blocked or endpoint unreachable** | CORS rejection, server down, wrong URL, or mixed content. Browsers report all identically. | Check base URL/server; set `OLLAMA_ORIGINS`; use a same-origin reverse proxy; avoid HTTPS→HTTP calls. |
| **Authentication failed (401)** / **Access forbidden (403)** | Missing/wrong/expired key, model/region access, quota, or gateway policy. | Fix the key; check provider dashboard/model access; verify proxy `Authorization` forwarding. |
| **Endpoint or model not found (404)** | Base URL wrong (missing `/v1` or `/v1/openai`, extra `/api`, proxy rewrite) or model ID missing. | Fix the API root; for Ollama use the server root; pick or enter a valid model ID. |
| **Request timed out** / **Stream timed out** | No response within 20 s, or a stream stalled for 60 s without data. | Verify connectivity; try a smaller model; check proxy read timeouts; retry. |
| **Stream interrupted** / **Stream error** | Network drop, proxy timeout, server closed early, or SSE/NDJSON error/malformed data. | Partial output is kept. Retry/regenerate; check network/proxy buffering; inspect provider detail. |
| **Request rejected (400)** | Selected parameters unsupported (e.g. `max_tokens` too large) or payload shape. | Read provider detail; lower max tokens; adjust temperature/top_p; verify chat-completions support. |
| **Rate limited (429)** / **Provider server error (5xx)** | Throttling or outage. | Wait/retry, check quota, or switch endpoint/model. |
| **Unexpected response** | HTML/login page or non-JSON, or endpoint kind mismatch. | Check base URL/kind (`ollama` vs `openai`), proxy path rewriting, and gateway login pages. |
| **Endpoint lists no models** | `/models` unsupported/hidden or probe failed. | Fix the probe error, or use **Use a model ID manually** in the Models tab. |
| **Tools fail or are ignored** | Model doesn't support tool calling, or provider rejects tool definitions. | Turn tools off or use a tool-capable model; RomanChat already retries once without tools after a 400/422. |
| **Image generation fails** | No image endpoint/model configured, or provider error. | Leave the image endpoint empty for the offline SVG illustrator, or set an OpenAI-compatible endpoint and model. |

Other notes: empty model responses are reported as an error rather than a blank turn; **Stream responses** can be turned off for providers without SSE/NDJSON; OpenAI reasoning models that require `max_completion_tokens` instead of `max_tokens` may need a gateway that maps the field.

## Testing

Requires **Node.js 18+** (built-in test runner, `Response`, `ReadableStream`). No packages to install.

```bash
node --test smoke-test.mjs
# or: npm test
```

The 54 tests cover HTML escaping and Markdown/XSS safety, SSE/NDJSON parsing (chunk splits, CRLF, comments, reasoning/usage, streaming tool calls, cancellation, idle timeout, partial output), token batching, URL/header rules, provider adapters and diagnostics, demo transports and demo agent tool round-trips, tools and image generation (private URL blocking, HTML-to-text, weather, search, page reader, local SVG illustration, image endpoint errors), storage fallbacks, and JSON/Markdown import-export with secret stripping.

For a manual check: run `python3 -m http.server 8000`, click a welcome suggestion, try **Generate an image**, attach an image, open **Controls → Tools** to toggle tools/configure providers, switch to `atlas-thinking` to see the **Thinking** block, and exercise presets, folders, and export/import.

## Browser support & limitations

- Modern evergreen browsers with ES modules, `ReadableStream`, `AbortController`, IndexedDB, `<details>`, and `inert` (Chrome/Edge, Firefox, Safari 15.5+). The UI is responsive down to small phone widths.
- RomanChat is a **single-user, browser-local** client. There are no accounts, server-side sync, or multi-device sync; use JSON export/import to move data (import files are capped at 20 MB).
- Tools require a model/endpoint that supports tool calling. Weather, built-in search, and the local illustrator work without any extra key; image generation through a provider requires an OpenAI-compatible `/images/generations` endpoint and model.
- Vision requires a multimodal model and endpoint. The offline demo only acknowledges attachments; it cannot inspect pixels.
- Attachments: up to 4 images per message, PNG/JPEG/WebP/GIF, max 10 MB each before client-side downscaling/compression. HEIC and other formats are not decoded. JSON exports include embedded image data and can be large; Markdown exports omit embedded image data.
- Saved on-device keys and direct remote calls carry browser-side exposure; use session-only keys or a reverse proxy with server-side key injection.
- `num_ctx` is sent only to Ollama endpoints; OpenAI-compatible APIs ignore it. Some reasoning models require non-standard parameter names; a gateway can translate them.
- Markdown import expects role headings (`## You`/`## User` and `## Assistant`). Exports include full chat content; review them before sharing. API keys are never exported.

## License

No license file is bundled with this project; add one before distributing if needed.

/**
 * RomanChat smoke tests — run with:
 *   node --test smoke-test.mjs
 *
 * Uses only Node's built-in test runner and assert module (no dependencies).
 * Covers SSE/NDJSON parsing, provider normalization/adapters, HTML escaping
 * and Markdown rendering, streaming cancellation/timeouts, token batching,
 * and storage export/import round-trips.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEMO_BASE_URL,
  ProviderError,
  buildApiUrl,
  buildChatPayload,
  buildDemoReply,
  buildHeaders,
  classifyHttpError,
  createDemoEndpoint,
  createDemoModels,
  diagnoseError,
  extractNonStreamResult,
  fetchModels,
  isDemoEndpoint,
  normalizeBaseUrl,
  normalizeModels,
  normalizeOllamaModels,
  normalizeOpenAIModels,
  normalizeUsage,
  parseHeadersInput,
  performChatRequest,
  probeEndpoint,
  readResponseJson,
} from './src/providers.js';
import {
  StreamError,
  createSSEParser,
  createTokenBatcher,
  readChatStream,
} from './src/stream.js';
import {
  escapeHtml,
  extractThinking,
  renderMarkdown,
  renderReasoning,
  sanitizeUrl,
} from './src/render.js';
import {
  DEFAULT_SETTINGS,
  chatToMarkdown,
  createDefaultPresets,
  createLocalStorageBackend,
  createMemoryBackend,
  initStorage,
  normalizeChat,
  normalizePreset,
  normalizeSettings,
  parseChatMarkdown,
  parseImportJSON,
  serializeExport,
} from './src/storage.js';

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

const encoder = new TextEncoder();

function sseChunk(obj) {
  return `data: ${typeof obj === 'string' ? obj : JSON.stringify(obj)}\n\n`;
}

function openaiDelta(delta, extra = {}) {
  return { choices: [{ index: 0, delta, finish_reason: null }], ...extra };
}

/**
 * Build a Response whose body yields the given text chunks, then optionally
 * errors, closes, or hangs until cancelled.
 */
function makeStreamResponse(chunks, { error = null, hang = false, onCancel = null } = {}) {
  let index = 0;
  let cancelled = false;
  let wake = null;
  let timer = null;
  const stream = new ReadableStream({
    async pull(controller) {
      if (cancelled) return;
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]));
        return;
      }
      if (error) {
        const failure = error;
        error = null;
        controller.error(failure);
        return;
      }
      if (hang) {
        await new Promise((resolve) => {
          wake = resolve;
          timer = setTimeout(resolve, 5000);
        });
        return;
      }
      controller.close();
    },
    cancel() {
      cancelled = true;
      if (timer) clearTimeout(timer);
      if (wake) wake();
      onCancel?.();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

/* -------------------------------------------------------------------------- */
/* Rendering & XSS safety                                                     */
/* -------------------------------------------------------------------------- */

test('escapeHtml escapes every HTML-significant character', () => {
  assert.equal(escapeHtml(`<img src=x onerror="alert('x')"> & more`), '&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt; &amp; more');
  assert.equal(escapeHtml(null), '');
  assert.equal(escapeHtml(undefined), '');
});

test('sanitizeUrl allows only http, https, mailto and www', () => {
  assert.equal(sanitizeUrl('https://example.com/a?b=1&c=2'), 'https://example.com/a?b=1&c=2');
  assert.equal(sanitizeUrl('http://localhost:11434'), 'http://localhost:11434');
  assert.equal(sanitizeUrl('mailto:hello@example.com'), 'mailto:hello@example.com');
  assert.equal(sanitizeUrl('www.example.com'), 'https://www.example.com');
  assert.equal(sanitizeUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeUrl('JaVaScRiPt:alert(1)'), null);
  assert.equal(sanitizeUrl('java\nscript:alert(1)'), null);
  assert.equal(sanitizeUrl('data:text/html,<script>alert(1)</script>'), null);
  assert.equal(sanitizeUrl('vbscript:msgbox(1)'), null);
  assert.equal(sanitizeUrl('//evil.example/x'), null);
  assert.equal(sanitizeUrl('/relative/path'), null);
  assert.equal(sanitizeUrl(''), null);
});

test('renderMarkdown escapes raw HTML and script payloads', () => {
  const source = [
    'Hello <script>alert("xss")</script>',
    '',
    '<img src=x onerror="alert(1)">',
    '',
    '<svg onload=alert(1)>',
    '',
    '<iframe src="https://evil.example"></iframe>',
  ].join('\n');
  const html = renderMarkdown(source);
  assert.ok(!/<script/i.test(html), 'no raw script tag');
  assert.ok(!/<img/i.test(html), 'no raw img tag');
  assert.ok(!/<svg/i.test(html), 'no raw svg tag');
  assert.ok(!/<iframe/i.test(html), 'no raw iframe tag');
  assert.ok(html.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
});

test('renderMarkdown blocks javascript/data/vbscript links and keeps safe links', () => {
  const unsafe = renderMarkdown(
    '[one](javascript:alert(1)) [two](data:text/html;base64,PHNjcmlwdD4=) [three](vbscript:msgbox(1)) [four](java&#115;cript:alert(1))',
  );
  assert.ok(!/href\s*=\s*["']?javascript:/i.test(unsafe));
  assert.ok(!/href\s*=\s*["']?data:/i.test(unsafe));
  assert.ok(!/href\s*=\s*["']?vbscript:/i.test(unsafe));
  assert.ok(unsafe.includes('md-unsafe-link'));

  const safe = renderMarkdown('[OpenAI](https://openai.com "Docs")');
  assert.ok(safe.includes('href="https://openai.com"'));
  assert.ok(safe.includes('target="_blank"'));
  assert.ok(safe.includes('rel="noopener noreferrer nofollow"'));
  assert.ok(safe.includes('title="Docs"'));
  assert.ok(safe.includes('>OpenAI</a>'));
});

test('renderMarkdown escapes HTML inside link labels and image alt text, never loads images', () => {
  const html = renderMarkdown('[<img src=x onerror=alert(1)>](https://example.com) ![<b>alt</b>](https://example.com/pic.png)');
  assert.ok(!/<img/i.test(html));
  assert.ok(!/<b>/i.test(html));
  assert.ok(html.includes('[image: &lt;b&gt;alt&lt;/b&gt;]'));
  assert.ok(html.includes('href="https://example.com/pic.png"'));
});

test('renderMarkdown supports autolinks and escapes angle-bracket HTML', () => {
  const html = renderMarkdown('See <https://example.com/docs> or <dev@example.com> and <not-a-link>.');
  assert.ok(html.includes('href="https://example.com/docs"'));
  assert.ok(html.includes('href="mailto:dev@example.com"'));
  assert.ok(html.includes('&lt;not-a-link&gt;'));
  assert.ok(!html.includes('<not-a-link>'));
});

test('renderMarkdown renders inline formatting, code spans, lists, tasks, quotes and tables', () => {
  const md = [
    '# Heading',
    '',
    'Text with **bold**, *italic*, ~~strike~~, `inline <code>`, and a bare URL https://example.com/path.',
    '',
    '- item one',
    '  - nested item',
    '- [x] done task',
    '- [ ] open task',
    '',
    '1. first',
    '2. second',
    '',
    '> quoted **text**',
    '',
    '| Name | Score |',
    '| :--- | ---: |',
    '| Ada | 10 |',
    '',
    '---',
  ].join('\n');
  const html = renderMarkdown(md);
  assert.ok(html.includes('<h1>Heading</h1>'));
  assert.ok(html.includes('<strong>bold</strong>'));
  assert.ok(html.includes('<em>italic</em>'));
  assert.ok(html.includes('<del>strike</del>'));
  assert.ok(html.includes('<code>inline &lt;code&gt;</code>'));
  assert.ok(html.includes('href="https://example.com/path"'));
  assert.ok(html.includes('<ul class="task-list">'));
  assert.ok(html.includes('<li>item one<ul><li>nested item</li></ul></li>'));
  assert.ok(html.includes('type="checkbox" disabled checked'));
  assert.ok(html.includes('<ol><li>first</li><li>second</li></ol>'));
  assert.ok(html.includes('<blockquote><p>quoted <strong>text</strong></p></blockquote>'));
  assert.ok(html.includes('<table>'));
  assert.ok(html.includes('<th class="align-right">Score</th>'));
  assert.ok(html.includes('<td class="align-right">10</td>'));
  assert.ok(html.includes('<hr>'));
});

test('renderMarkdown fenced code blocks have language labels, copy, wrap and escaped code', () => {
  const html = renderMarkdown('```js\nconst x = 1 < 2 && "</script>";\n```');
  assert.ok(html.includes('class="code-block"'));
  assert.ok(html.includes('data-lang="js"'));
  assert.ok(html.includes('<span class="code-lang">JavaScript</span>'));
  assert.ok(html.includes('data-action="copy-code"'));
  assert.ok(html.includes('data-action="toggle-wrap"'));
  assert.ok(html.includes('aria-pressed="false"'));
  assert.ok(html.includes('const x = 1 &lt; 2 &amp;&amp; &quot;&lt;/script&gt;&quot;;'));
  assert.ok(!html.includes('</script>'));

  const unclosed = renderMarkdown('~~~python\nprint("<b>hi</b>")');
  assert.ok(unclosed.includes('data-lang="python"'));
  assert.ok(unclosed.includes('Python'));
  assert.ok(unclosed.includes('print(&quot;&lt;b&gt;hi&lt;/b&gt;&quot;)'));
});

test('thinking tags become collapsible details, while code fences stay intact', () => {
  const md = [
    '<!-- not a comment -->',
    ' before',
    '',
    '```html',
    '<think>this is code, not reasoning</think>',
    '```',
    '',
    'Answer with **markdown**.',
  ].join('\n');
  const html = renderMarkdown(md);
  assert.ok(!html.includes('<think>'));
  assert.ok(html.includes('&lt;think&gt;this is code, not reasoning&lt;/think&gt;'));
  assert.ok(!html.includes('<details'));

  const withThink = renderMarkdown('visible <script>x</script> <think>secret <b>bold</b></think> final');
  assert.ok(withThink.includes('<details class="reasoning think-block">'));
  assert.ok(withThink.includes('<span class="reasoning-title">Reasoning</span>'));
  assert.ok(withThink.includes('&lt;script&gt;x&lt;/script&gt;'));
  assert.ok(withThink.includes('secret &lt;b&gt;bold&lt;/b&gt;'));
  assert.ok(!withThink.includes('<b>bold</b>'));

  const unclosed = renderMarkdown('start <thinking>still reasoning <b>unsafe</b>');
  assert.ok(unclosed.includes('<details class="reasoning think-block">'));
  assert.ok(unclosed.includes('still reasoning &lt;b&gt;unsafe&lt;/b&gt;'));

  const extracted = extractThinking('A <think>inner **thought**</think> B');
  assert.equal(extracted.reasoning, 'inner **thought**');
  assert.equal(extracted.content, 'A  B');

  const details = renderReasoning('Step <one>', { open: true, label: 'Thinking' });
  assert.ok(details.startsWith('<details class="reasoning" open>'));
  assert.ok(details.includes('Step &lt;one&gt;'));
});

test('renderMarkdown does not hang on awkward input', () => {
  const samples = [
    '',
    '   ',
    '**unclosed bold',
    '*unclosed italic',
    '`unclosed code',
    '[label](unclosed',
    '[label](https://example.com',
    '| a | b |\n| --- |',
    '- ',
    '> ',
    '1. ',
    '\u0000\u0000',
    '![alt](javascript:alert(1))',
  ];
  for (const sample of samples) {
    const html = renderMarkdown(sample);
    assert.equal(typeof html, 'string');
    assert.ok(!/<script/i.test(html));
  }
});

/* -------------------------------------------------------------------------- */
/* Provider normalization & adapters                                          */
/* -------------------------------------------------------------------------- */

test('normalizeOllamaModels normalizes /api/tags payloads and skips junk', () => {
  const models = normalizeOllamaModels({
    models: [
      {
        name: 'qwen3.5:9b',
        size: 5_000_000_000,
        modified_at: '2026-01-01T00:00:00Z',
        details: { family: 'qwen', parameter_size: '9B', quantization_level: 'Q4_K_M' },
      },
      { model: 'llama3:latest' },
      { name: 'qwen3.5:9b' },
      { name: '' },
      null,
    ],
  });
  assert.equal(models.length, 2);
  assert.deepEqual(models[0], {
    id: 'qwen3.5:9b',
    name: 'qwen3.5:9b',
    displayName: '',
    description: '',
    family: 'qwen',
    parameterSize: '9B',
    quantization: 'Q4_K_M',
    sizeBytes: 5_000_000_000,
    contextLength: null,
    modifiedAt: '2026-01-01T00:00:00Z',
    ownedBy: 'ollama',
  });
  assert.equal(models[1].id, 'llama3:latest');
  assert.deepEqual(normalizeOllamaModels(null), []);
});

test('normalizeOpenAIModels normalizes /v1/models payloads and dedupes', () => {
  const models = normalizeOpenAIModels({
    data: [
      { id: 'deepseek/deepseek-chat', name: 'DeepSeek Chat', owned_by: 'deepseek', context_length: 65536 },
      { id: 'gpt-4o-mini', owned_by: 'openai', context_window: 128000 },
      { id: 'deepseek/deepseek-chat', owned_by: 'dup' },
      { id: '' },
    ],
  });
  assert.equal(models.length, 2);
  assert.equal(models[0].id, 'deepseek/deepseek-chat');
  assert.equal(models[0].displayName, 'DeepSeek Chat');
  assert.equal(models[0].family, 'deepseek');
  assert.equal(models[0].contextLength, 65536);
  assert.equal(models[1].contextLength, 128000);
  assert.equal(normalizeModels({ kind: 'openai' }, { data: [{ id: 'a' }] })[0].id, 'a');
  assert.equal(normalizeModels({ kind: 'ollama' }, { models: [{ name: 'b' }] })[0].id, 'b');
});

test('normalizeBaseUrl handles Ollama, OpenAI, DeepInfra, custom paths and demo URLs', () => {
  assert.equal(normalizeBaseUrl('localhost:11434', 'ollama'), 'http://localhost:11434');
  assert.equal(normalizeBaseUrl('http://localhost:11434/', 'ollama'), 'http://localhost:11434');
  assert.equal(normalizeBaseUrl('https://api.openai.com', 'openai'), 'https://api.openai.com/v1');
  assert.equal(normalizeBaseUrl('https://api.openai.com/v1/', 'openai'), 'https://api.openai.com/v1');
  assert.equal(normalizeBaseUrl('https://api.deepinfra.com/v1/openai', 'openai'), 'https://api.deepinfra.com/v1/openai');
  assert.equal(normalizeBaseUrl('https://openrouter.ai/api/v1', 'openai'), 'https://openrouter.ai/api/v1');
  assert.equal(normalizeBaseUrl('https://gateway.example.com/custom/api', 'openai'), 'https://gateway.example.com/custom/api');
  assert.equal(normalizeBaseUrl('demo://whatever', 'openai'), DEMO_BASE_URL);
  assert.equal(normalizeBaseUrl('http://[::1]:11434/', 'ollama'), 'http://[::1]:11434');
});

test('normalizeBaseUrl rejects invalid or dangerous URLs', () => {
  assert.throws(() => normalizeBaseUrl('', 'ollama'), /required/i);
  assert.throws(() => normalizeBaseUrl('javascript:alert(1)', 'openai'), /http:\/\/ or https:\/\//i);
  assert.throws(() => normalizeBaseUrl('ftp://example.com', 'openai'), /http:\/\/ or https:\/\//i);
  assert.throws(() => normalizeBaseUrl('https://user:pass@example.com/v1', 'openai'), /credentials/i);
  assert.throws(() => normalizeBaseUrl('http://localhost:11434/api/chat', 'ollama'), /server root/i);
  assert.throws(() => normalizeBaseUrl('https://api.openai.com/v1/chat/completions', 'openai'), /API root/i);
  assert.throws(() => normalizeBaseUrl('https://api.openai.com/v1/models', 'openai'), /API root/i);
});

test('parseHeadersInput validates JSON objects and coerces scalar values', () => {
  assert.deepEqual(parseHeadersInput(''), {});
  assert.deepEqual(parseHeadersInput('{"X-Title":"RomanChat","X-Count":2,"X-Debug":true}'), {
    'X-Title': 'RomanChat',
    'X-Count': '2',
    'X-Debug': 'true',
  });
  assert.deepEqual(parseHeadersInput({ 'HTTP-Referer': 'http://localhost:8000' }), {
    'HTTP-Referer': 'http://localhost:8000',
  });
  assert.throws(() => parseHeadersInput('{bad json'), /valid JSON/i);
  assert.throws(() => parseHeadersInput('[1,2]'), /JSON object/i);
  assert.throws(() => parseHeadersInput('{"X-Thing":{"nested":true}}'), /string, number, or boolean/i);
  assert.throws(() => parseHeadersInput('{"Bad Header":"x"}'), /not a valid HTTP header/i);
});

test('buildApiUrl and buildHeaders match each endpoint kind', () => {
  const openai = {
    kind: 'openai',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    apiKey: 'secret',
    defaultHeaders: { 'X-Title': 'RomanChat', Authorization: 'Bearer custom' },
  };
  assert.equal(buildApiUrl(openai, 'models'), 'https://api.deepinfra.com/v1/openai/models');
  assert.equal(buildApiUrl(openai, 'chat'), 'https://api.deepinfra.com/v1/openai/chat/completions');
  const headers = buildHeaders(openai, { 'Content-Type': 'application/json' });
  assert.equal(headers.Authorization, 'Bearer custom', 'custom default header can override generated Authorization');
  assert.equal(headers['X-Title'], 'RomanChat');
  assert.equal(headers['Content-Type'], 'application/json');

  const ollama = { kind: 'ollama', baseUrl: 'http://localhost:11434/', apiKey: '', defaultHeaders: {} };
  assert.equal(buildApiUrl(ollama, 'models'), 'http://localhost:11434/api/tags');
  assert.equal(buildApiUrl(ollama, 'chat'), 'http://localhost:11434/api/chat');
  assert.equal(buildHeaders(ollama, { Accept: 'application/json' }).Authorization, undefined);

  const demo = createDemoEndpoint();
  assert.equal(isDemoEndpoint(demo), true);
  assert.equal(buildApiUrl(demo, 'chat'), DEMO_BASE_URL);
});

test('buildChatPayload maps parameters for Ollama and OpenAI-compatible APIs', () => {
  const settings = { temperature: 0.4, topP: 0.9, maxTokens: 512, numCtx: 8192, stream: true };
  const messages = [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hi' },
    { role: 'tool', content: 'ignored' },
  ];
  const ollama = buildChatPayload({ kind: 'ollama' }, { model: 'qwen3', messages, settings, stream: true });
  assert.equal(ollama.model, 'qwen3');
  assert.equal(ollama.stream, true);
  assert.equal(ollama.messages.length, 2);
  assert.deepEqual(ollama.options, { temperature: 0.4, top_p: 0.9, num_predict: 512, num_ctx: 8192 });

  const openai = buildChatPayload({ kind: 'openai' }, { model: 'gpt-x', messages, settings, stream: false });
  assert.deepEqual(openai, {
    model: 'gpt-x',
    messages: [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Hi' },
    ],
    stream: false,
    temperature: 0.4,
    top_p: 0.9,
    max_tokens: 512,
  });
  assert.equal('num_ctx' in openai, false);
});

test('normalizeUsage handles OpenAI and Ollama usage shapes', () => {
  assert.deepEqual(normalizeUsage({ prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 }), {
    promptTokens: 10,
    completionTokens: 20,
    totalTokens: 30,
  });
  assert.deepEqual(normalizeUsage({ prompt_eval_count: 7, eval_count: 11 }), {
    promptTokens: 7,
    completionTokens: 11,
    totalTokens: 18,
  });
  assert.deepEqual(normalizeUsage({ input_tokens: 3, output_tokens: 4 }), {
    promptTokens: 3,
    completionTokens: 4,
    totalTokens: 7,
  });
  assert.equal(normalizeUsage(null), null);
  assert.equal(normalizeUsage({}), null);
});

test('extractNonStreamResult normalizes OpenAI and Ollama payloads', () => {
  const openai = extractNonStreamResult('openai', {
    model: 'mock-chat',
    choices: [
      {
        finish_reason: 'stop',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }],
          reasoning_content: 'thinking',
        },
      },
    ],
    usage: { prompt_tokens: 3, completion_tokens: 5, total_tokens: 8 },
  });
  assert.equal(openai.content, 'Hello world');
  assert.equal(openai.reasoning, 'thinking');
  assert.equal(openai.finishReason, 'stop');
  assert.deepEqual(openai.usage, { promptTokens: 3, completionTokens: 5, totalTokens: 8 });

  const ollama = extractNonStreamResult('ollama', {
    model: 'llama',
    message: { role: 'assistant', content: 'Hi', thinking: 'hmm' },
    done: true,
    done_reason: 'stop',
    prompt_eval_count: 2,
    eval_count: 4,
  });
  assert.equal(ollama.content, 'Hi');
  assert.equal(ollama.reasoning, 'hmm');
  assert.deepEqual(ollama.usage, { promptTokens: 2, completionTokens: 4, totalTokens: 6 });

  assert.throws(
    () => extractNonStreamResult('openai', { error: { message: 'bad model' } }),
    (error) => error instanceof ProviderError && error.code === 'STREAM_ERROR',
  );
  assert.throws(
    () => extractNonStreamResult('openai', { choices: [] }),
    (error) => error instanceof ProviderError && error.code === 'BAD_RESPONSE',
  );
});

test('diagnoseError maps HTTP, CORS, timeout and stream failures to actionable diagnostics', () => {
  const endpoint = { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1' };
  assert.equal(diagnoseError({ code: 'AUTH', status: 401 }, endpoint).title, 'Authentication failed (401)');
  assert.equal(diagnoseError({ code: 'FORBIDDEN', status: 403 }, endpoint).title, 'Access forbidden (403)');
  assert.equal(diagnoseError({ code: 'NOT_FOUND', status: 404 }, endpoint).title, 'Endpoint or model not found (404)');
  assert.equal(diagnoseError({ code: 'TIMEOUT' }, endpoint).title, 'Request timed out');
  assert.equal(diagnoseError({ code: 'TIMEOUT' }, endpoint, { phase: 'stream' }).title, 'Stream timed out');
  assert.equal(diagnoseError({ code: 'RATE_LIMIT', status: 429 }, endpoint).title, 'Rate limited (429)');
  assert.equal(diagnoseError({ code: 'SERVER', status: 503 }, endpoint).title, 'Provider server error (503)');
  const cors = diagnoseError(new TypeError('Failed to fetch'), endpoint);
  assert.equal(cors.code, 'NETWORK_OR_CORS');
  assert.ok(cors.actions.some((action) => /OLLAMA_ORIGINS/.test(action)));
  const interrupted = diagnoseError({ code: 'STREAM_INTERRUPTED', detail: 'network error' }, endpoint);
  assert.equal(interrupted.title, 'Stream interrupted');
  assert.ok(interrupted.actions.some((action) => /partial output/i.test(action)));
});

test('classifyHttpError extracts provider messages and preserves status codes', () => {
  const endpoint = { name: 'Mock API', baseUrl: 'https://api.example.com/v1' };
  const error = classifyHttpError(401, JSON.stringify({ error: { message: 'Invalid API key supplied.' } }), endpoint);
  assert.ok(error instanceof ProviderError);
  assert.equal(error.code, 'AUTH');
  assert.equal(error.status, 401);
  assert.equal(error.diagnostic.title, 'Authentication failed (401)');
  assert.match(error.diagnostic.detail, /Invalid API key supplied/);

  const htmlError = classifyHttpError(404, '<html><body><h1>Not here</h1></body></html>', endpoint);
  assert.equal(htmlError.code, 'NOT_FOUND');
  assert.match(htmlError.diagnostic.detail, /Not here/);
  assert.ok(!htmlError.diagnostic.detail.includes('<h1>'));
});

test('performChatRequest targets the right URLs, sends auth/headers, and classifies 401', async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify({ data: [{ id: 'mock-model' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const openai = { name: 'Mock', kind: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'k-123', defaultHeaders: { 'X-Title': 'RomanChat' } };
  const request = await performChatRequest(
    openai,
    { model: 'mock-model', messages: [{ role: 'user', content: 'Hi' }], settings: { temperature: 0.2, maxTokens: 64, numCtx: 2048 }, stream: false },
    { fetchImpl: fakeFetch, timeoutMs: 1000 },
  );
  assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer k-123');
  assert.equal(calls[0].options.headers['X-Title'], 'RomanChat');
  assert.equal(calls[0].options.headers['Content-Type'], 'application/json');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.model, 'mock-model');
  assert.equal(body.stream, false);
  assert.equal(body.max_tokens, 64);
  assert.equal('num_ctx' in body, false);
  assert.equal(request.protocol, 'openai');
  request.cleanup();

  const ollama = { name: 'Ollama', kind: 'ollama', baseUrl: 'http://localhost:11434', apiKey: '', defaultHeaders: {} };
  const ollamaRequest = await performChatRequest(
    ollama,
    { model: 'qwen3', messages: [{ role: 'user', content: 'Hi' }], settings: { temperature: 0.7, maxTokens: 256, numCtx: 4096 }, stream: true },
    { fetchImpl: fakeFetch, timeoutMs: 1000 },
  );
  assert.equal(calls[1].url, 'http://localhost:11434/api/chat');
  const ollamaBody = JSON.parse(calls[1].options.body);
  assert.equal(ollamaBody.stream, true);
  assert.deepEqual(ollamaBody.options, { temperature: 0.7, num_predict: 256, num_ctx: 4096 });
  ollamaRequest.cleanup();

  const rejectingFetch = async () =>
    new Response(JSON.stringify({ error: { message: 'Invalid API key supplied.' } }), {
      status: 401,
      headers: { 'Content-Type': 'application/json' },
    });
  await assert.rejects(
    () => performChatRequest(openai, { model: 'm', messages: [], settings: {}, stream: false }, { fetchImpl: rejectingFetch, timeoutMs: 1000 }),
    (error) => error instanceof ProviderError && error.code === 'AUTH' && error.status === 401 && /Invalid API key/.test(error.diagnostic.detail),
  );
});

test('performChatRequest times out cleanly when fetch never resolves', async () => {
  const hangingFetch = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
    });
  await assert.rejects(
    () =>
      performChatRequest(
        { name: 'Slow', kind: 'openai', baseUrl: 'https://slow.example/v1', apiKey: '', defaultHeaders: {} },
        { model: 'm', messages: [], settings: {}, stream: false },
        { fetchImpl: hangingFetch, timeoutMs: 20 },
      ),
    (error) => error.code === 'TIMEOUT' && error.name === 'TimeoutError',
  );
});

test('fetchModels and probeEndpoint normalize responses and report failures', async () => {
  const endpoint = { name: 'Mock', kind: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: '', defaultHeaders: {} };
  const okFetch = async () => new Response(JSON.stringify({ data: [{ id: 'mock-a', owned_by: 'mock' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const models = await fetchModels(endpoint, { fetchImpl: okFetch, timeoutMs: 500 });
  assert.equal(models.length, 1);
  assert.equal(models[0].id, 'mock-a');

  const probe = await probeEndpoint(endpoint, { fetchImpl: okFetch, timeoutMs: 500 });
  assert.equal(probe.ok, true);
  assert.equal(probe.modelCount, 1);
  assert.equal(probe.models[0].id, 'mock-a');

  const badFetch = async () => new Response('<html>login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
  await assert.rejects(() => fetchModels(endpoint, { fetchImpl: badFetch, timeoutMs: 500 }), (error) => error instanceof ProviderError && error.code === 'BAD_RESPONSE');
  const failedProbe = await probeEndpoint(endpoint, { fetchImpl: badFetch, timeoutMs: 500 });
  assert.equal(failedProbe.ok, false);
  assert.equal(failedProbe.diagnostic.code, 'BAD_RESPONSE');

  const corsProbe = await probeEndpoint(endpoint, {
    fetchImpl: async () => {
      throw new TypeError('Failed to fetch');
    },
    timeoutMs: 500,
  });
  assert.equal(corsProbe.ok, false);
  assert.equal(corsProbe.diagnostic.code, 'NETWORK_OR_CORS');

  const demoProbe = await probeEndpoint(createDemoEndpoint());
  assert.equal(demoProbe.ok, true);
  assert.equal(demoProbe.demo, true);
  assert.equal(demoProbe.models.length, 3);
  assert.equal(createDemoModels().length, 3);
});

test('readResponseJson parses JSON, rejects non-JSON, and runs cleanup', async () => {
  let cleaned = 0;
  const payload = await readResponseJson(new Response('{"ok":true}', { status: 200 }), { cleanup: () => cleaned++ });
  assert.deepEqual(payload, { ok: true });
  assert.equal(cleaned, 1);

  await assert.rejects(
    () => readResponseJson(new Response('<html>not json</html>', { status: 200 }), { endpoint: { name: 'Mock' } }),
    (error) => error instanceof ProviderError && error.code === 'BAD_RESPONSE',
  );
});

/* -------------------------------------------------------------------------- */
/* Offline demo transport                                                     */
/* -------------------------------------------------------------------------- */

test('demo transport streams SSE content, reasoning and usage end to end', async () => {
  const endpoint = createDemoEndpoint();
  const request = await performChatRequest(
    endpoint,
    {
      model: 'atlas-thinking',
      messages: [{ role: 'user', content: 'Explain how HTTP streaming works.' }],
      settings: { ...DEFAULT_SETTINGS },
      stream: true,
    },
    { demoChunkDelayMs: 0 },
  );
  assert.equal(request.protocol, 'openai');
  assert.equal(request.demo, true);
  let content = '';
  let reasoning = '';
  const result = await readChatStream(request.response, request.protocol, {
    onContent: (text) => (content += text),
    onReasoning: (text) => (reasoning += text),
  });
  assert.equal(result.content, content);
  assert.equal(result.reasoning, reasoning);
  assert.ok(content.includes('structured first pass'));
  assert.ok(content.includes('Offline demo response'));
  assert.ok(reasoning.includes('offline demo model'));
  assert.ok(result.usage.completionTokens > 0);
  assert.equal(result.finishReason, 'stop');

  const codeReply = buildDemoReply({ model: 'atlas-8b', messages: [{ role: 'user', content: 'Write a Python retry helper' }] });
  assert.ok(codeReply.content.includes('```python'));
  assert.ok(codeReply.content.includes('retry_call'));

  const jsonRequest = await performChatRequest(
    endpoint,
    { model: 'atlas-8b', messages: [{ role: 'user', content: 'Compare REST vs GraphQL' }], settings: { ...DEFAULT_SETTINGS }, stream: false },
  );
  const json = await readResponseJson(jsonRequest.response, { cleanup: jsonRequest.cleanup });
  const parsed = extractNonStreamResult('openai', json, endpoint);
  assert.ok(parsed.content.includes('REST vs GraphQL'));
  assert.ok(parsed.usage.completionTokens > 0);
});

/* -------------------------------------------------------------------------- */
/* SSE & NDJSON parsing                                                       */
/* -------------------------------------------------------------------------- */

test('createSSEParser handles comments, CRLF, multi-line data, event names and chunk splits', () => {
  const events = [];
  const parser = createSSEParser((data, event) => events.push({ data, event }));
  const input = ': keep-alive\r\nevent: custom\r\ndata: line one\r\ndata: line two\r\n\r\ndata: {"a":1}\r\n\r\ndata: [DONE]\r\n\r\n';
  // Split into awkward 3-character chunks to stress boundary handling.
  for (let i = 0; i < input.length; i += 3) parser.push(input.slice(i, i + 3));
  parser.finish();
  assert.deepEqual(events, [
    { data: 'line one\nline two', event: 'custom' },
    { data: '{"a":1}', event: 'message' },
    { data: '[DONE]', event: 'message' },
  ]);
});

test('readChatStream parses OpenAI-style SSE split across chunks with reasoning, usage and [DONE]', async () => {
  const chunks = [
    ': ping\r\n\r\n',
    sseChunk(openaiDelta({ reasoning_content: 'First ' }, { model: 'mock-reasoner' })).slice(0, 17),
    sseChunk(openaiDelta({ reasoning_content: 'First ' }, { model: 'mock-reasoner' })).slice(17),
    sseChunk(openaiDelta({ reasoning_content: 'thought.' })),
    sseChunk(openaiDelta({ content: 'Hel' })),
    'data: {"choices":[{"index":0,"delta":{"content":"lo "},"finish_reason":null}]}\n',
    '\n',
    sseChunk(openaiDelta({ content: 'world' })),
    sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 7, total_tokens: 12 } }),
    sseChunk('[DONE]'),
    sseChunk(openaiDelta({ content: 'ignored after done' })),
  ];
  const response = makeStreamResponse(chunks);
  const contentParts = [];
  const reasoningParts = [];
  const result = await readChatStream(response, 'openai', {
    onContent: (text) => contentParts.push(text),
    onReasoning: (text) => reasoningParts.push(text),
  });
  assert.equal(contentParts.join(''), 'Hello world');
  assert.equal(reasoningParts.join(''), 'First thought.');
  assert.equal(result.content, 'Hello world');
  assert.equal(result.reasoning, 'First thought.');
  assert.equal(result.finishReason, 'stop');
  assert.equal(result.model, 'mock-reasoner');
  assert.deepEqual(result.usage, { promptTokens: 5, completionTokens: 7, totalTokens: 12 });
});

test('readChatStream handles OpenAI EOF without [DONE] and content arrays', async () => {
  const chunks = [
    sseChunk(openaiDelta({ content: [{ type: 'text', text: 'Ar' }] })),
    sseChunk(openaiDelta({ content: [{ type: 'text', text: 'ray' }] })),
    sseChunk({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }),
  ];
  const result = await readChatStream(makeStreamResponse(chunks), 'openai');
  assert.equal(result.content, 'Array');
  assert.equal(result.finishReason, 'length');
});

test('readChatStream surfaces SSE provider errors and malformed data without losing partial output', async () => {
  const errorStream = makeStreamResponse([
    sseChunk(openaiDelta({ content: 'Partial ' })),
    sseChunk({ error: { message: 'Upstream model overloaded', type: 'server_error' } }),
  ]);
  await assert.rejects(
    () => readChatStream(errorStream, 'openai'),
    (error) =>
      error instanceof StreamError &&
      error.code === 'STREAM_ERROR' &&
      /Upstream model overloaded/.test(error.message) &&
      error.partial.content === 'Partial ',
  );

  const malformed = makeStreamResponse([sseChunk(openaiDelta({ content: 'Before' })), 'data: {not-json}\n\n']);
  await assert.rejects(
    () => readChatStream(malformed, 'openai'),
    (error) => error instanceof StreamError && error.code === 'STREAM_ERROR' && error.partial.content === 'Before',
  );
});

test('readChatStream parses Ollama NDJSON with thinking, split lines, CRLF and usage', async () => {
  const line1 = JSON.stringify({ model: 'llama-think', message: { role: 'assistant', content: '', thinking: 'Consider ' }, done: false });
  const line2 = JSON.stringify({ model: 'llama-think', message: { role: 'assistant', content: 'Hello ' }, done: false });
  const line3 = JSON.stringify({ model: 'llama-think', message: { role: 'assistant', content: 'Ollama!' }, done: false });
  const line4 = JSON.stringify({ model: 'llama-think', message: { role: 'assistant', content: '' }, done: true, done_reason: 'stop', prompt_eval_count: 6, eval_count: 9 });
  const raw = `${line1}\r\n${line2}\r\n\r\n${line3}\n${line4}`; // final line has no trailing newline
  const chunks = [];
  for (let i = 0; i < raw.length; i += 13) chunks.push(raw.slice(i, i + 13));

  const contentParts = [];
  const reasoningParts = [];
  const result = await readChatStream(makeStreamResponse(chunks), 'ollama', {
    onContent: (text) => contentParts.push(text),
    onReasoning: (text) => reasoningParts.push(text),
  });
  assert.equal(reasoningParts.join(''), 'Consider ');
  assert.equal(contentParts.join(''), 'Hello Ollama!');
  assert.equal(result.content, 'Hello Ollama!');
  assert.equal(result.reasoning, 'Consider ');
  assert.equal(result.finishReason, 'stop');
  assert.equal(result.model, 'llama-think');
  assert.deepEqual(result.usage, { promptTokens: 6, completionTokens: 9, totalTokens: 15 });
});

test('readChatStream surfaces Ollama error objects and malformed NDJSON with partial output', async () => {
  const chunks = [
    `${JSON.stringify({ message: { role: 'assistant', content: 'Some text' }, done: false })}\n`,
    `${JSON.stringify({ error: 'model runner has crashed' })}\n`,
  ];
  await assert.rejects(
    () => readChatStream(makeStreamResponse(chunks), 'ollama'),
    (error) => error instanceof StreamError && error.code === 'STREAM_ERROR' && /model runner has crashed/.test(error.message) && error.partial.content === 'Some text',
  );

  await assert.rejects(
    () => readChatStream(makeStreamResponse(['{"message":{"content":"x"},"done":false}\nnot json\n']), 'ollama'),
    (error) => error instanceof StreamError && error.code === 'STREAM_ERROR' && error.partial.content === 'x',
  );
});

test('readChatStream maps mid-stream network failures to STREAM_INTERRUPTED with partial content', async () => {
  const response = makeStreamResponse([sseChunk(openaiDelta({ content: 'Kept partial' }))], {
    error: new TypeError('network error'),
  });
  await assert.rejects(
    () => readChatStream(response, 'openai'),
    (error) =>
      error instanceof StreamError &&
      error.code === 'STREAM_INTERRUPTED' &&
      error.partial.content === 'Kept partial' &&
      /network error/.test(error.detail),
  );
});

test('readChatStream supports AbortController cancellation and keeps partial output', async () => {
  const controller = new AbortController();
  let cancelCalled = false;
  const response = makeStreamResponse([sseChunk(openaiDelta({ content: 'Partial before stop' }))], {
    hang: true,
    onCancel: () => {
      cancelCalled = true;
    },
  });
  const promise = readChatStream(response, 'openai', { signal: controller.signal });
  setTimeout(() => controller.abort(), 25);
  await assert.rejects(
    () => promise,
    (error) => error instanceof StreamError && error.code === 'ABORTED' && error.partial.content === 'Partial before stop',
  );
  assert.equal(cancelCalled, true);

  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await assert.rejects(
    () => readChatStream(makeStreamResponse([]), 'openai', { signal: alreadyAborted.signal }),
    (error) => error instanceof StreamError && error.code === 'ABORTED',
  );
});

test('readChatStream enforces an idle-stream timeout with partial output', async () => {
  let cancelCalled = false;
  const response = makeStreamResponse([sseChunk(openaiDelta({ content: 'First token' }))], {
    hang: true,
    onCancel: () => {
      cancelCalled = true;
    },
  });
  await assert.rejects(
    () => readChatStream(response, 'openai', { idleTimeoutMs: 30 }),
    (error) => error instanceof StreamError && error.code === 'TIMEOUT' && error.partial.content === 'First token',
  );
  assert.equal(cancelCalled, true);
});

test('createTokenBatcher batches chunks per animation frame, flushes, and cancels', () => {
  const frames = new Map();
  let nextId = 0;
  const raf = (callback) => {
    const id = ++nextId;
    frames.set(id, callback);
    return id;
  };
  const cancelRaf = (id) => frames.delete(id);
  const flushed = [];
  const batcher = createTokenBatcher((chunk) => flushed.push(chunk), { raf, cancelRaf });

  batcher.push('Hel');
  batcher.push('lo');
  assert.equal(frames.size, 1, 'multiple pushes schedule only one frame');
  const frame = [...frames.values()][0];
  frames.clear();
  frame();
  assert.deepEqual(flushed, ['Hello']);

  batcher.push('A');
  batcher.push('B');
  batcher.flush();
  assert.deepEqual(flushed, ['Hello', 'AB']);
  assert.equal(frames.size, 0, 'flush cancels the pending frame');

  batcher.push('discarded');
  batcher.cancel();
  assert.equal(batcher.pending, '');
  batcher.flush();
  assert.deepEqual(flushed, ['Hello', 'AB']);
});

/* -------------------------------------------------------------------------- */
/* Storage, export/import & Markdown transcripts                              */
/* -------------------------------------------------------------------------- */

test('normalizeSettings clamps values and normalizePreset fills defaults', () => {
  const settings = normalizeSettings({ systemPrompt: 'Be kind', temperature: 9, topP: -2, maxTokens: 0, numCtx: 99, stream: false, presetId: ' p1 ' });
  assert.equal(settings.temperature, 2);
  assert.equal(settings.topP, 0);
  assert.equal(settings.maxTokens, 1);
  assert.equal(settings.numCtx, 256);
  assert.equal(settings.stream, false);
  assert.equal(settings.presetId, 'p1');

  const preset = normalizePreset({ name: '  ', temperature: '0.3', topP: 0.8, maxTokens: 100, numCtx: 1024, stream: false });
  assert.equal(preset.name, 'Preset 1');
  assert.equal(preset.temperature, 0.3);
  assert.equal(preset.stream, false);
  assert.equal(preset.builtin, false);
  assert.ok(preset.id.startsWith('preset_'));
  assert.equal(createDefaultPresets().length, 4);
});

test('normalizeChat preserves partial output and converts orphaned streaming messages into errors', () => {
  const chat = normalizeChat({
    id: 'chat_1',
    title: '  Orphaned  ',
    settings: { temperature: 0.5 },
    messages: [
      { id: 'u1', role: 'user', content: 'Hi' },
      { id: 'a1', role: 'assistant', content: 'Partial answer', status: 'streaming', endpointName: 'Demo', modelId: 'atlas-8b', telemetry: { ttftMs: 120, totalMs: 800, tokensPerSec: 12.5 } },
      { id: 'x', role: 'system', content: 'ignored' },
    ],
  });
  assert.equal(chat.title, 'Orphaned');
  assert.equal(chat.messages.length, 2);
  const assistant = chat.messages[1];
  assert.equal(assistant.status, 'error');
  assert.equal(assistant.content, 'Partial answer');
  assert.equal(assistant.error.code, 'STREAM_INTERRUPTED');
  assert.equal(assistant.telemetry.ttftMs, 120);
  assert.equal(assistant.settings, undefined);
});

test('serializeExport strips API keys and parseImportJSON never imports secrets', () => {
  const exported = serializeExport({
    chats: [{ id: 'c1', title: 'One', messages: [] }],
    presets: [{ id: 'p1', name: 'Preset', systemPrompt: 'Hi' }],
    endpoints: [
      {
        id: 'ep1',
        name: 'Secret endpoint',
        kind: 'openai',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'super-secret-key',
        keyStorage: 'local',
        defaultHeaders: { 'X-Title': 'RomanChat', 'X-Api-Key': 'header-secret', Authorization: 'Bearer header-token', 'X-A': '1' },
        enabled: true,
      },
    ],
    folders: ['Work', 'Work', ''],
  });
  assert.ok(!exported.includes('super-secret-key'));
  assert.ok(!exported.includes('header-secret'));
  assert.ok(!exported.includes('header-token'));
  assert.ok(!exported.includes('"apiKey"'));
  const parsedExport = JSON.parse(exported);
  assert.equal(parsedExport.app, 'RomanChat');
  assert.equal(parsedExport.endpoints[0].keyStorage, 'local');
  assert.equal('apiKey' in parsedExport.endpoints[0], false);
  assert.deepEqual(parsedExport.endpoints[0].defaultHeaders, { 'X-Title': 'RomanChat', 'X-A': '1' });
  assert.deepEqual(parsedExport.folders, ['Work']);

  const imported = parseImportJSON(JSON.stringify({
    chats: [{ id: 'c1', title: 'Imported', messages: [{ role: 'user', content: 'Hello' }] }],
    endpoints: [
      { id: 'ep1', name: 'Imported', kind: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'should-not-import', keyStorage: 'local', defaultHeaders: { 'X-Test': 'ok' } },
      { id: 'ep2', name: 'No URL' },
    ],
    folders: ['Inbox'],
  }));
  assert.equal(imported.chats.length, 1);
  assert.equal(imported.chats[0].messages[0].content, 'Hello');
  assert.equal(imported.endpoints.length, 1);
  assert.equal(imported.endpoints[0].apiKey, '');
  assert.equal(imported.endpoints[0].keyStorage, 'session');
  assert.deepEqual(imported.endpoints[0].defaultHeaders, { 'X-Test': 'ok' });
  assert.ok(imported.warnings.some((warning) => /No URL/.test(warning)));
  assert.deepEqual(imported.folders, ['Inbox']);

  assert.throws(() => parseImportJSON('not json'), /valid JSON/i);
  assert.throws(() => parseImportJSON('{"foo":"bar"}'), /No chats, presets, or endpoints/i);
  assert.throws(() => parseImportJSON('[]'), /No chats, presets, or endpoints/i);
});

test('Markdown export/import round-trips turns, reasoning, settings and folder', () => {
  const chat = normalizeChat({
    id: 'chat_roundtrip',
    title: 'Round-trip chat',
    createdAt: 1_767_225_600_000,
    updatedAt: 1_767_225_700_000,
    folder: 'Research',
    pinned: true,
    settings: { systemPrompt: '', temperature: 0.55, topP: 0.9, maxTokens: 2048, numCtx: 8192, stream: true },
    messages: [
      { id: 'm1', role: 'user', content: 'Explain **streaming**.' },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Streaming sends **chunks** over time.',
        reasoning: 'Break it into a simple analogy.',
        endpointName: 'Demo · Offline',
        modelId: 'atlas-thinking',
        status: 'complete',
        telemetry: { ttftMs: 120, totalMs: 1500, tokensPerSec: 22.5, completionTokens: 20, estimated: false, stream: true },
      },
      { id: 'm3', role: 'user', content: 'Thanks!' },
      { id: 'm4', role: 'assistant', content: 'You are welcome.', endpointName: 'Mock API', modelId: 'mock-chat', status: 'complete' },
    ],
  });

  const markdown = chatToMarkdown(chat);
  assert.ok(markdown.startsWith('# Round-trip chat'));
  assert.ok(markdown.includes('- Folder: Research'));
  assert.ok(markdown.includes('## Assistant — Demo · Offline · atlas-thinking'));
  assert.ok(markdown.includes('<summary>Thinking</summary>'));
  assert.ok(markdown.includes('*Telemetry: TTFT 120 ms · 22.5 tok/s · 1.50 s total · 20 tokens*'));

  const parsed = parseChatMarkdown(markdown, { filename: 'ignored.md' });
  assert.equal(parsed.title, 'Round-trip chat');
  assert.equal(parsed.folder, 'Research');
  assert.equal(parsed.settings.temperature, 0.55);
  assert.equal(parsed.settings.maxTokens, 2048);
  assert.equal(parsed.messages.length, 4);
  assert.equal(parsed.messages[0].content, 'Explain **streaming**.');
  assert.equal(parsed.messages[1].reasoning, 'Break it into a simple analogy.');
  assert.equal(parsed.messages[1].content, 'Streaming sends **chunks** over time.');
  assert.equal(parsed.messages[1].endpointName, 'Demo · Offline');
  assert.equal(parsed.messages[1].modelId, 'atlas-thinking');
  assert.equal(parsed.messages[3].endpointName, 'Mock API');
  assert.equal(parsed.messages[3].modelId, 'mock-chat');

  const generic = parseChatMarkdown('## User\nHello\n\n## Assistant\nHi there', { filename: 'my-chat.md' });
  assert.equal(generic.title, 'my chat');
  assert.equal(generic.messages.length, 2);
  assert.throws(() => parseChatMarkdown('just some prose without turns'), /No conversation turns/i);
});

test('storage backends provide CRUD and initStorage falls back to localStorage then memory', async () => {
  for (const backend of [createMemoryBackend(), createLocalStorageBackend(createFakeLocalStorage())]) {
    await backend.ready();
    assert.deepEqual(await backend.getAll('chats'), []);
    await backend.put('chats', { id: 'c1', title: 'One' });
    await backend.put('chats', { id: 'c2', title: 'Two' });
    await backend.put('chats', { id: 'c1', title: 'One updated' });
    const all = await backend.getAll('chats');
    assert.equal(all.length, 2);
    assert.equal((await backend.get('chats', 'c1')).title, 'One updated');
    await backend.remove('chats', 'c1');
    assert.equal((await backend.getAll('chats')).length, 1);
    await backend.clear('chats');
    assert.deepEqual(await backend.getAll('chats'), []);
  }

  const fakeStorage = createFakeLocalStorage();
  const fallback = await initStorage({ indexedDBImpl: null, localStorageImpl: fakeStorage });
  assert.equal(fallback.kind, 'localstorage');

  const blocked = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
    removeItem() {
      throw new Error('blocked');
    },
  };
  const memory = await initStorage({ indexedDBImpl: null, localStorageImpl: blocked });
  assert.equal(memory.kind, 'memory');
});

function createFakeLocalStorage() {
  const data = new Map();
  return {
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key),
  };
}

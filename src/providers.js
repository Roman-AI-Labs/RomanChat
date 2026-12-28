/**
 * RomanChat provider layer.
 *
 * Endpoint registry, URL/header builders, model normalization, health probes,
 * OpenAI-compatible + Ollama request adapters, an offline demo transport, and
 * human-readable diagnostics for the failures browsers actually surface.
 */

export const DEFAULT_TIMEOUT_MS = 20_000;
export const DEMO_BASE_URL = 'demo://romanchat';

export const ENDPOINT_TEMPLATES = [
  {
    id: 'local-ollama',
    label: 'Local Ollama',
    description: 'Ollama on this computer',
    name: 'Local Ollama',
    kind: 'ollama',
    baseUrl: 'http://localhost:11434',
    defaultHeaders: {},
  },
  {
    id: 'lan-ollama',
    label: 'LAN / Tailscale Ollama',
    description: 'Ollama on another machine',
    name: 'Ollama (LAN)',
    kind: 'ollama',
    baseUrl: 'http://100.64.0.1:11434',
    defaultHeaders: {},
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'openrouter.ai/api/v1',
    name: 'OpenRouter',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultHeaders: {
      'HTTP-Referer': 'http://localhost:8000',
      'X-Title': 'RomanChat',
    },
  },
  {
    id: 'deepinfra',
    label: 'DeepInfra',
    description: 'api.deepinfra.com/v1/openai',
    name: 'DeepInfra',
    kind: 'openai',
    baseUrl: 'https://api.deepinfra.com/v1/openai',
    defaultHeaders: {},
  },
  {
    id: 'openai',
    label: 'OpenAI',
    description: 'api.openai.com/v1',
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultHeaders: {},
  },
  {
    id: 'custom-openai',
    label: 'Custom OpenAI-compatible',
    description: 'vLLM, LiteLLM, LM Studio, a gateway…',
    name: 'Custom gateway',
    kind: 'openai',
    baseUrl: 'https://gateway.example.com/v1',
    defaultHeaders: {},
  },
  {
    id: 'demo',
    label: 'Offline demo (mock)',
    description: 'No network needed — built-in responses',
    name: 'Demo · Offline',
    kind: 'openai',
    baseUrl: DEMO_BASE_URL,
    defaultHeaders: {},
  },
];

export const DEMO_MODELS = [
  {
    id: 'atlas-8b',
    name: 'Atlas 8B',
    description: 'Fast general-purpose demo model',
    contextLength: 32_768,
    family: 'Atlas',
    parameterSize: '8B',
    ownedBy: 'romanchat-demo',
  },
  {
    id: 'atlas-thinking',
    name: 'Atlas Thinking',
    description: 'Shows a collapsible reasoning block before answering',
    contextLength: 32_768,
    family: 'Atlas',
    parameterSize: '8B',
    ownedBy: 'romanchat-demo',
    reasoning: true,
  },
  {
    id: 'codex-mini',
    name: 'Codex Mini',
    description: 'Code-focused demo model',
    contextLength: 16_384,
    family: 'Codex',
    parameterSize: '3B',
    ownedBy: 'romanchat-demo',
  },
];

/* -------------------------------------------------------------------------- */
/* Utilities                                                                  */
/* -------------------------------------------------------------------------- */

export function createId(prefix = 'id') {
  const random =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-6);
  return `${prefix}_${random}`;
}

export function estimateTokens(text) {
  const value = String(text ?? '');
  if (!value.trim()) return 0;
  return Math.max(1, Math.ceil(value.length / 4));
}

export function isDemoEndpoint(endpoint) {
  return /^demo:\/\//i.test(String(endpoint?.baseUrl ?? '').trim());
}

export function createDemoEndpoint(overrides = {}) {
  return {
    id: createId('ep'),
    name: 'Demo · Offline',
    kind: 'openai',
    baseUrl: DEMO_BASE_URL,
    apiKey: '',
    keyStorage: 'session',
    defaultHeaders: {},
    enabled: true,
    order: 0,
    createdAt: Date.now(),
    ...overrides,
  };
}

/**
 * Normalize and validate a base URL. The URL is treated as the API root:
 * - Ollama: server root, e.g. http://localhost:11434
 * - OpenAI-compatible: API root, e.g. https://api.openai.com/v1,
 *   https://api.deepinfra.com/v1/openai, or http://localhost:8000/v1.
 *   If no path is supplied, /v1 is appended.
 */
export function normalizeBaseUrl(raw, kind = 'openai') {
  let value = String(raw ?? '').trim();
  if (!value) {
    throw configError('Base URL is required.');
  }
  if (/^demo:\/\//i.test(value)) {
    return DEMO_BASE_URL;
  }
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    // Reject non-http(s) schemes written without "//" (javascript:, data:, etc.),
    // while still accepting host:port shorthand such as localhost:11434.
    const schemeOnly = /^([a-z][a-z0-9+.-]*):(.*)$/i.exec(value);
    if (schemeOnly && !/^\d+(?:\/|$)/.test(schemeOnly[2])) {
      throw configError('Base URL must use http:// or https:// (or demo:// for the offline mock).');
    }
    value = `http://${value}`;
  }

  let url;
  try {
    url = new URL(value);
  } catch {
    throw configError('Enter a valid URL, for example http://localhost:11434 or https://api.openai.com/v1.');
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw configError('Base URL must use http:// or https:// (or demo:// for the offline mock).');
  }
  if (!url.hostname) {
    throw configError('The base URL needs a hostname.');
  }
  if (url.username || url.password) {
    throw configError('Do not put credentials in the URL. Use the API key field or default headers instead.');
  }

  let path = url.pathname.replace(/\/+$/, '');

  if (kind === 'ollama') {
    if (/\/(api\/chat|api\/tags|api\/generate|api\/embed)$/i.test(path)) {
      throw configError('For Ollama, enter the server root (for example http://localhost:11434), not an /api/... route.');
    }
  } else if (kind === 'openai') {
    if (/\/(chat\/completions|completions|responses|models)$/i.test(path)) {
      throw configError('Enter the API root (for example https://api.openai.com/v1), not a /chat/completions or /models route.');
    }
    if (!path) path = '/v1';
  }

  return `${url.origin}${path}`;
}

export function parseHeadersInput(input) {
  if (input == null) return {};
  let obj = input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch (error) {
      throw configError(`Default headers must be valid JSON: ${error.message}`);
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw configError('Default headers must be a JSON object mapping header names to values.');
  }
  const headers = {};
  for (const [rawName, rawValue] of Object.entries(obj)) {
    const name = rawName.trim();
    if (!name) throw configError('Header names cannot be empty.');
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
      throw configError(`"${name}" is not a valid HTTP header name.`);
    }
    if (!['string', 'number', 'boolean'].includes(typeof rawValue)) {
      throw configError(`Header "${name}" must have a string, number, or boolean value.`);
    }
    headers[name] = String(rawValue);
  }
  return headers;
}

function configError(message) {
  const error = new Error(message);
  error.code = 'INVALID_CONFIG';
  return error;
}

function setHeader(target, name, value) {
  if (value == null) return;
  const lower = name.toLowerCase();
  for (const existing of Object.keys(target)) {
    if (existing.toLowerCase() === lower) delete target[existing];
  }
  target[name] = String(value);
}

export function buildApiUrl(endpoint, route) {
  if (isDemoEndpoint(endpoint)) return DEMO_BASE_URL;
  const kind = endpoint?.kind === 'ollama' ? 'ollama' : 'openai';
  const base = normalizeBaseUrl(endpoint?.baseUrl, kind);
  if (route === 'models') return kind === 'ollama' ? `${base}/api/tags` : `${base}/models`;
  if (route === 'chat') return kind === 'ollama' ? `${base}/api/chat` : `${base}/chat/completions`;
  throw new Error(`Unknown API route: ${route}`);
}

export function buildHeaders(endpoint, extra = {}) {
  const headers = {};
  if (endpoint?.apiKey) setHeader(headers, 'Authorization', `Bearer ${endpoint.apiKey}`);
  for (const [name, value] of Object.entries(endpoint?.defaultHeaders || {})) {
    setHeader(headers, name, value);
  }
  for (const [name, value] of Object.entries(extra || {})) {
    setHeader(headers, name, value);
  }
  return headers;
}

/* -------------------------------------------------------------------------- */
/* Errors & diagnostics                                                       */
/* -------------------------------------------------------------------------- */

export class ProviderError extends Error {
  constructor(diagnostic, { status = null, code = null, cause = null } = {}) {
    super(diagnostic?.message || 'Provider error');
    this.name = 'ProviderError';
    this.code = code || diagnostic?.code || 'UNKNOWN';
    this.status = status ?? diagnostic?.status ?? null;
    this.detail = diagnostic?.detail || '';
    this.diagnostic = diagnostic;
    if (cause) this.cause = cause;
  }
}

function errorWithCode(message, code, name = 'Error') {
  const error = new Error(message);
  error.name = name;
  error.code = code;
  return error;
}

function makeDiagnostic(code, { title, message, detail = '', actions = [], status = null }) {
  return {
    code,
    title,
    message,
    detail: String(detail || '').slice(0, 600),
    actions: actions.filter(Boolean),
    ...(status ? { status } : {}),
  };
}

function statusToCode(status) {
  if (status === 400 || status === 422) return 'BAD_REQUEST';
  if (status === 401) return 'AUTH';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 408) return 'TIMEOUT';
  if (status === 429) return 'RATE_LIMIT';
  if (status >= 500) return 'SERVER';
  return 'HTTP_ERROR';
}

function extractProviderMessage(bodyText) {
  const text = String(bodyText ?? '').trim();
  if (!text) return '';
  try {
    const data = JSON.parse(text);
    const err = data?.error;
    if (typeof err === 'string') return err;
    if (err && typeof err === 'object') {
      if (typeof err.message === 'string') return err.message;
      if (typeof err.detail === 'string') return err.detail;
    }
    if (typeof data?.message === 'string') return data.message;
    if (typeof data?.detail === 'string') return data.detail;
    if (typeof data?.error_description === 'string') return data.error_description;
  } catch {
    /* not JSON — fall through to plain-text cleanup */
  }
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

export function diagnoseError(error, endpoint = {}, { phase = 'request' } = {}) {
  if (error?.diagnostic && typeof error.diagnostic === 'object') {
    const diag = error.diagnostic;
    return { ...diag, actions: Array.isArray(diag.actions) ? [...diag.actions] : [] };
  }

  const endpointName = String(endpoint?.name || 'this endpoint');
  const baseUrl = String(endpoint?.baseUrl || '');
  const rawCode = String(error?.code || '').toUpperCase();
  const status = Number(error?.status || 0) || null;
  const errorName = String(error?.name || '');
  const detail = String(error?.detail ?? error?.cause?.message ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);

  let code = rawCode;
  if (!code || code === 'UNKNOWN' || code === 'ERROR') {
    if (errorName === 'TimeoutError') code = 'TIMEOUT';
    else if (errorName === 'AbortError') code = 'ABORTED';
    else if (status) code = statusToCode(status);
    else if (error instanceof TypeError) code = 'NETWORK_OR_CORS';
    else code = 'UNKNOWN';
  }
  if (code === 'NETWORK_ERROR' || code === 'FAILED_TO_FETCH') code = 'NETWORK_OR_CORS';

  switch (code) {
    case 'TIMEOUT':
      return makeDiagnostic('TIMEOUT', {
        title: phase === 'stream' ? 'Stream timed out' : 'Request timed out',
        message:
          phase === 'stream'
            ? `${endpointName} stopped sending data before the response finished.`
            : `No response from ${endpointName} within the timeout.`,
        detail,
        actions: [
          'Check that the endpoint is running and reachable from this device.',
          'The first token can be slow on large local models — try again or pick a smaller model.',
          'For remote APIs, confirm the base URL, proxy, and network connection.',
        ],
      });

    case 'ABORTED':
      return makeDiagnostic('ABORTED', {
        title: 'Generation stopped',
        message: 'The request was cancelled before it finished.',
        actions: [],
      });

    case 'AUTH':
      return makeDiagnostic('AUTH', {
        title: 'Authentication failed (401)',
        message: `${endpointName} rejected the API key (HTTP 401).`,
        detail,
        status: status || 401,
        actions: [
          'Check the API key for this endpoint — and make sure it belongs to this provider.',
          'For a reverse proxy, confirm the Authorization header is being forwarded.',
          'Ollama normally needs no key locally; clear an invalid key if one is set.',
        ],
      });

    case 'FORBIDDEN':
      return makeDiagnostic('FORBIDDEN', {
        title: 'Access forbidden (403)',
        message: `${endpointName} refused the request (HTTP 403).`,
        detail,
        status: status || 403,
        actions: [
          'Confirm the key has access to the selected model and region.',
          'Check account credits, quota, or gateway access policies.',
          'For a reverse proxy, verify CORS and auth headers are configured correctly.',
        ],
      });

    case 'NOT_FOUND':
      return makeDiagnostic('NOT_FOUND', {
        title: 'Endpoint or model not found (404)',
        message:
          phase === 'models'
            ? `${endpointName} has no models route at ${baseUrl}.`
            : `${endpointName} returned 404 for this request.`,
        detail,
        status: status || 404,
        actions: [
          'For OpenAI-compatible APIs, use the API root such as /v1 (DeepInfra uses /v1/openai).',
          'For Ollama, use the server root like http://localhost:11434 without /api.',
          'Check that the selected model ID exists on this endpoint.',
        ],
      });

    case 'RATE_LIMIT':
      return makeDiagnostic('RATE_LIMIT', {
        title: 'Rate limited (429)',
        message: `${endpointName} is rate-limiting requests (HTTP 429).`,
        detail,
        status: status || 429,
        actions: [
          'Wait a moment and retry.',
          'Check your plan, credits, or rate limits with the provider.',
          'Switch to another enabled endpoint or model.',
        ],
      });

    case 'BAD_REQUEST':
      return makeDiagnostic('BAD_REQUEST', {
        title: 'Request rejected (400)',
        message: `${endpointName} rejected the request parameters.`,
        detail,
        status: status || 400,
        actions: [
          'Try lowering max tokens or adjusting temperature / top_p.',
          'Verify that the model supports chat completions.',
          'Read the provider message below for model-specific limits.',
        ],
      });

    case 'SERVER':
      return makeDiagnostic('SERVER', {
        title: `Provider server error (${status || '5xx'})`,
        message: `${endpointName} returned HTTP ${status || '5xx'}.`,
        detail,
        status: status || 500,
        actions: [
          'Retry in a moment — remote providers occasionally have brief outages.',
          'Check the provider status page or local server logs.',
          'Try another enabled endpoint or model.',
        ],
      });

    case 'NETWORK_OR_CORS':
      return makeDiagnostic('NETWORK_OR_CORS', {
        title: 'Connection blocked or endpoint unreachable',
        message: `The browser could not reach ${endpointName}${baseUrl ? ` at ${baseUrl}` : ''}.`,
        detail: detail
          ? `${detail} Browsers report CORS rejections and network failures the same way.`
          : 'Browsers report CORS rejections and network failures the same way.',
        actions: [
          'Make sure the server is running and the base URL is correct.',
          'For Ollama, restart it with OLLAMA_ORIGINS set to this page’s origin (or * for local testing).',
          'Remote APIs must allow browser CORS. Use a same-origin reverse proxy (e.g. Caddy) for keys and CORS.',
          'An https:// page cannot call an http:// endpoint directly (mixed content).',
        ],
      });

    case 'STREAM_INTERRUPTED':
      return makeDiagnostic('STREAM_INTERRUPTED', {
        title: 'Stream interrupted',
        message: `The connection to ${endpointName} dropped before the response finished.`,
        detail,
        actions: [
          'Any partial output has been kept in the chat.',
          'Retry to regenerate the response.',
          'Check network stability or reverse-proxy read timeouts.',
        ],
      });

    case 'STREAM_ERROR':
      return makeDiagnostic('STREAM_ERROR', {
        title: 'Stream error',
        message: error?.message || `${endpointName} reported an error while streaming.`,
        detail,
        actions: [
          'Any partial output has been kept in the chat.',
          'Retry the request, or switch to another model or endpoint.',
          'Check the provider error detail for model-specific limits.',
        ],
      });

    case 'BAD_RESPONSE':
      return makeDiagnostic('BAD_RESPONSE', {
        title: 'Unexpected response',
        message:
          error?.message && rawCode === 'BAD_RESPONSE'
            ? error.message
            : `${endpointName} returned a response RomanChat could not read.`,
        detail,
        actions: [
          'Confirm the endpoint kind (Ollama vs OpenAI-compatible) matches the server.',
          'Check the base URL and any reverse-proxy path rewriting.',
          'Inspect the response detail below.',
        ],
      });

    case 'INVALID_CONFIG':
      return makeDiagnostic('INVALID_CONFIG', {
        title: 'Invalid endpoint configuration',
        message: error?.message || 'The endpoint configuration is incomplete.',
        detail,
        actions: ['Edit the endpoint and check its base URL, headers, and model ID.'],
      });

    case 'HTTP_ERROR':
      return makeDiagnostic('HTTP_ERROR', {
        title: `Request failed (HTTP ${status || 'error'})`,
        message: `${endpointName} returned HTTP ${status || 'error'}.`,
        detail,
        status,
        actions: ['Check the provider message below and try again.'],
      });

    default:
      return makeDiagnostic(code || 'UNKNOWN', {
        title: 'Request failed',
        message: error?.message || 'Something went wrong while contacting the endpoint.',
        detail,
        actions: ['Check the endpoint settings and try again.'],
      });
  }
}

export function classifyHttpError(status, bodyText, endpoint, { phase = 'chat' } = {}) {
  const code = statusToCode(status);
  const providerMessage = extractProviderMessage(bodyText);
  const diagnostic = diagnoseError(
    { code, status, detail: providerMessage },
    endpoint,
    { phase },
  );
  return new ProviderError(diagnostic, { status, code });
}

function badResponseError(endpoint, detail, message = null) {
  const diagnostic = makeDiagnostic('BAD_RESPONSE', {
    title: 'Unexpected response',
    message:
      message ||
      `${endpoint?.name || 'The endpoint'} returned a response RomanChat could not read.`,
    detail,
    actions: [
      'Confirm the endpoint kind (Ollama vs OpenAI-compatible) matches the server.',
      'Check the base URL and any reverse-proxy path rewriting.',
      'Inspect the response detail below.',
    ],
  });
  return new ProviderError(diagnostic, { code: 'BAD_RESPONSE' });
}

function timeoutError(timeoutMs) {
  return errorWithCode(`Request timed out after ${timeoutMs} ms.`, 'TIMEOUT', 'TimeoutError');
}

function abortedError() {
  return errorWithCode('Request aborted.', 'ABORTED', 'AbortError');
}

/* -------------------------------------------------------------------------- */
/* Model normalization & fetching                                             */
/* -------------------------------------------------------------------------- */

function dedupeModels(models) {
  const seen = new Set();
  const out = [];
  for (const model of models) {
    if (!model || !model.id || seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
  }
  return out;
}

function toPositiveNumber(value) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function normalizeOllamaModels(payload) {
  const list = Array.isArray(payload?.models)
    ? payload.models
    : Array.isArray(payload)
      ? payload
      : [];
  const models = list
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const id = String(item.name || item.model || item.id || '').trim();
      if (!id) return null;
      const details = item.details && typeof item.details === 'object' ? item.details : {};
      return {
        id,
        name: String(item.name || id),
        displayName: '',
        description: '',
        family: details.family ? String(details.family) : '',
        parameterSize: details.parameter_size ? String(details.parameter_size) : '',
        quantization: details.quantization_level ? String(details.quantization_level) : '',
        sizeBytes: toPositiveNumber(item.size),
        contextLength: null,
        modifiedAt: item.modified_at || null,
        ownedBy: 'ollama',
      };
    })
    .filter(Boolean);
  return dedupeModels(models);
}

export function normalizeOpenAIModels(payload) {
  const list = Array.isArray(payload?.data)
    ? payload.data
    : Array.isArray(payload?.models)
      ? payload.models
      : Array.isArray(payload)
        ? payload
        : [];
  const models = list
    .map((item) => {
      if (typeof item === 'string') {
        const id = item.trim();
        return id ? { id, name: id, displayName: '', description: '', family: '', parameterSize: '', quantization: '', sizeBytes: null, contextLength: null, modifiedAt: null, ownedBy: '' } : null;
      }
      if (!item || typeof item !== 'object') return null;
      const id = String(item.id || item.name || item.model || '').trim();
      if (!id) return null;
      const contextLength =
        toPositiveNumber(item.context_length) ??
        toPositiveNumber(item.context_window) ??
        toPositiveNumber(item.top_provider?.context_length) ??
        toPositiveNumber(item.max_context_length);
      const displayName =
        typeof item.name === 'string' && item.name.trim() && item.name.trim() !== id
          ? item.name.trim()
          : '';
      return {
        id,
        name: String(item.name || id),
        displayName,
        description: typeof item.description === 'string' ? item.description.trim().slice(0, 240) : '',
        family: typeof item.owned_by === 'string' ? item.owned_by : '',
        parameterSize: '',
        quantization: '',
        sizeBytes: null,
        contextLength,
        modifiedAt: item.created ? new Date(Number(item.created) * 1000).toISOString() : null,
        ownedBy: typeof item.owned_by === 'string' ? item.owned_by : '',
      };
    })
    .filter(Boolean);
  return dedupeModels(models);
}

export function normalizeModels(endpoint, payload) {
  return endpoint?.kind === 'ollama'
    ? normalizeOllamaModels(payload)
    : normalizeOpenAIModels(payload);
}

export function createDemoModels() {
  return DEMO_MODELS.map((model) => ({ ...model }));
}

async function timedFetch(
  url,
  options,
  { timeoutMs = DEFAULT_TIMEOUT_MS, signal = null, fetchImpl = globalThis.fetch, keepTimeout = false } = {},
) {
  if (typeof fetchImpl !== 'function') {
    throw errorWithCode('This environment does not provide fetch().', 'NETWORK_OR_CORS');
  }
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
  let cleaned = false;

  const onAbort = () => {
    try {
      controller.abort();
    } catch {
      /* ignore */
    }
  };
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  if (timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
  }

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (signal) signal.removeEventListener('abort', onAbort);
  };

  try {
    const response = await fetchImpl(url, { ...options, signal: controller.signal });
    if (!keepTimeout && timer) {
      clearTimeout(timer);
      timer = null;
    }
    return { response, cleanup, didTimeout: () => timedOut };
  } catch (error) {
    cleanup();
    if (timedOut) throw timeoutError(timeoutMs);
    if (signal?.aborted) throw abortedError();
    throw error;
  }
}

export async function fetchModels(endpoint, { signal = null, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  if (isDemoEndpoint(endpoint)) return createDemoModels();

  const url = buildApiUrl(endpoint, 'models');
  const headers = buildHeaders(endpoint, { Accept: 'application/json' });
  const { response, cleanup, didTimeout } = await timedFetch(
    url,
    { method: 'GET', headers },
    { timeoutMs, signal, fetchImpl, keepTimeout: true },
  );

  let text = '';
  try {
    if (!response.ok) {
      try {
        text = await response.text();
      } catch {
        text = '';
      }
      throw classifyHttpError(response.status, text, endpoint, { phase: 'models' });
    }
    text = await response.text();
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (didTimeout()) throw timeoutError(timeoutMs);
    if (signal?.aborted) throw abortedError();
    throw error;
  } finally {
    cleanup();
  }

  let payload;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw badResponseError(
      endpoint,
      `Expected JSON from ${url}, received: ${text.replace(/\s+/g, ' ').slice(0, 240)}`,
      `${endpoint?.name || 'The endpoint'} returned a non-JSON models response. Check the base URL and endpoint kind.`,
    );
  }
  if (payload == null || typeof payload !== 'object') {
    throw badResponseError(endpoint, `Expected a JSON object or array from ${url}.`);
  }
  return normalizeModels(endpoint, payload);
}

export async function probeEndpoint(endpoint, { signal = null, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {}) {
  const started = nowMs();
  if (isDemoEndpoint(endpoint)) {
    const models = createDemoModels();
    return {
      ok: true,
      latencyMs: 12,
      models,
      modelCount: models.length,
      checkedAt: Date.now(),
      demo: true,
    };
  }
  try {
    const models = await fetchModels(endpoint, { signal, timeoutMs, fetchImpl });
    return {
      ok: true,
      latencyMs: Math.max(0, Math.round(nowMs() - started)),
      models,
      modelCount: models.length,
      checkedAt: Date.now(),
    };
  } catch (error) {
    return {
      ok: false,
      latencyMs: Math.max(0, Math.round(nowMs() - started)),
      models: [],
      modelCount: 0,
      checkedAt: Date.now(),
      diagnostic: diagnoseError(error, endpoint, { phase: 'models' }),
      aborted: Boolean(signal?.aborted),
    };
  }
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

/* -------------------------------------------------------------------------- */
/* Chat payloads & non-streaming normalization                                */
/* -------------------------------------------------------------------------- */

export function buildChatPayload(endpoint, { model, messages = [], settings = {}, stream = true } = {}) {
  const cleanMessages = messages
    .filter((message) => message && ['system', 'user', 'assistant'].includes(message.role))
    .map((message) => ({ role: message.role, content: String(message.content ?? '') }));

  const finite = (value) => typeof value === 'number' && Number.isFinite(value);
  const s = settings || {};

  if (endpoint?.kind === 'ollama') {
    const options = {};
    if (finite(s.temperature)) options.temperature = s.temperature;
    if (finite(s.topP)) options.top_p = s.topP;
    if (finite(s.maxTokens) && s.maxTokens > 0) options.num_predict = Math.round(s.maxTokens);
    if (finite(s.numCtx) && s.numCtx > 0) options.num_ctx = Math.round(s.numCtx);
    const body = {
      model: String(model || ''),
      messages: cleanMessages,
      stream: Boolean(stream),
    };
    if (Object.keys(options).length) body.options = options;
    return body;
  }

  const body = {
    model: String(model || ''),
    messages: cleanMessages,
    stream: Boolean(stream),
  };
  if (finite(s.temperature)) body.temperature = s.temperature;
  if (finite(s.topP)) body.top_p = s.topP;
  if (finite(s.maxTokens) && s.maxTokens > 0) body.max_tokens = Math.round(s.maxTokens);
  return body;
}

export function normalizeUsage(usage) {
  if (!usage || typeof usage !== 'object') return null;
  const num = (value) => {
    const n = Number(value);
    return value != null && Number.isFinite(n) && n >= 0 ? n : null;
  };
  const promptTokens = num(usage.prompt_tokens) ?? num(usage.prompt_eval_count) ?? num(usage.input_tokens);
  const completionTokens = num(usage.completion_tokens) ?? num(usage.eval_count) ?? num(usage.output_tokens);
  let totalTokens = num(usage.total_tokens);
  if (totalTokens == null && (promptTokens != null || completionTokens != null)) {
    totalTokens = (promptTokens ?? 0) + (completionTokens ?? 0);
  }
  if (promptTokens == null && completionTokens == null && totalTokens == null) return null;
  return { promptTokens, completionTokens, totalTokens };
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          if (typeof part.text === 'string') return part.text;
          if (typeof part.content === 'string') return part.content;
        }
        return '';
      })
      .join('');
  }
  return content == null ? '' : String(content);
}

export function extractNonStreamResult(protocol, payload, endpoint = null) {
  if (payload && typeof payload === 'object' && payload.error) {
    const message = extractProviderMessage(JSON.stringify(payload)) || 'The provider returned an error.';
    const diagnostic = diagnoseError(
      Object.assign(new Error(message), { code: 'STREAM_ERROR', detail: '' }),
      endpoint || {},
      { phase: 'chat' },
    );
    throw new ProviderError(diagnostic, { code: 'STREAM_ERROR' });
  }
  if (!payload || typeof payload !== 'object') {
    throw badResponseError(endpoint, 'The response body was empty or not a JSON object.');
  }

  if (protocol === 'ollama') {
    const message = payload.message && typeof payload.message === 'object' ? payload.message : {};
    const content = contentToText(message.content ?? payload.response ?? '');
    const reasoning = contentToText(message.thinking ?? message.reasoning ?? '');
    const usage = normalizeUsage({
      prompt_tokens: payload.prompt_eval_count,
      completion_tokens: payload.eval_count,
    });
    return {
      content,
      reasoning,
      finishReason: payload.done_reason || 'stop',
      usage,
      model: payload.model || null,
    };
  }

  const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
  if (!choice || typeof choice !== 'object') {
    throw badResponseError(
      endpoint,
      `OpenAI-compatible payload had no choices. Keys: ${Object.keys(payload).slice(0, 8).join(', ') || '(none)'}`,
      `${endpoint?.name || 'The endpoint'} returned an unexpected chat completion payload.`,
    );
  }
  const message = choice.message && typeof choice.message === 'object' ? choice.message : {};
  const content = contentToText(message.content ?? choice.text ?? '');
  const reasoning = contentToText(
    message.reasoning_content ?? message.reasoning ?? message.thinking ?? '',
  );
  return {
    content,
    reasoning,
    finishReason: choice.finish_reason || 'stop',
    usage: normalizeUsage(payload.usage),
    model: payload.model || null,
  };
}

/**
 * Read and parse a non-streaming JSON response, respecting the request timeout
 * and cleanup handle returned by performChatRequest.
 */
export async function readResponseJson(
  response,
  { cleanup = null, didTimeout = null, signal = null, endpoint = null } = {},
) {
  try {
    const text = await response.text();
    try {
      const payload = text ? JSON.parse(text) : null;
      if (payload == null) throw new Error('empty body');
      return payload;
    } catch {
      throw badResponseError(
        endpoint,
        `Expected JSON but received: ${String(text).replace(/\s+/g, ' ').slice(0, 280) || '(empty body)'}`,
        `${endpoint?.name || 'The endpoint'} returned a non-JSON chat response. Check the base URL and endpoint kind.`,
      );
    }
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (didTimeout?.()) throw timeoutError(DEFAULT_TIMEOUT_MS);
    if (signal?.aborted) throw abortedError();
    throw error;
  } finally {
    cleanup?.();
  }
}

/* -------------------------------------------------------------------------- */
/* Offline demo transport                                                     */
/* -------------------------------------------------------------------------- */

function describeTopic(prompt) {
  let topic = String(prompt || '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(
      /^(please\s+)?(can you\s+|could you\s+|would you\s+)?(explain|describe|tell me about|what is|what are|how does|how do i|how to|write|create|build|make|show me|give me|compare|draft|summarize|help me with)\s+/i,
      '',
    )
    .replace(/[?.!]+$/, '');
  if (!topic) topic = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!topic) topic = 'your request';
  return topic.length > 92 ? `${topic.slice(0, 89).trimEnd()}…` : topic;
}

function demoNote() {
  return "\n\n---\n*Offline demo response — generated locally by RomanChat's mock endpoint. No request left your browser. Connect a real endpoint for live answers.*";
}

function chunkForStream(text, minSize, maxSize) {
  const chunks = [];
  let index = 0;
  while (index < text.length) {
    const size = minSize + ((index * 7 + 3) % (maxSize - minSize + 1));
    chunks.push(text.slice(index, index + size));
    index += size;
  }
  return chunks;
}

/**
 * Build a deterministic, offline mock answer. This is intentionally a small
 * set of useful templates rather than a pretend LLM.
 */
export function buildDemoReply({ model = 'atlas-8b', messages = [] } = {}) {
  const lastUser = [...messages].reverse().find((message) => message.role === 'user');
  const prompt = String(lastUser?.content || '').trim();
  const lower = prompt.toLowerCase();
  const lowerModel = String(model || '').toLowerCase();
  const topic = describeTopic(prompt);
  const wantsThinking = lowerModel.includes('think');

  let content = '';
  let reasoning = '';

  if (/^(hi|hello|hey|salve|hola|yo|good\s+(morning|afternoon|evening))\b[!.?\s]*$/i.test(prompt)) {
    content = [
      'Salve! Welcome to **RomanChat**.',
      '',
      'This reply came from the built-in offline demo endpoint, so you can explore the whole interface without a server or API key. Try asking me to:',
      '',
      '- **Explain a concept** — “Explain how HTTP streaming works.”',
      '- **Write some code** — “Write a Python retry helper.”',
      '- **Compare options** — “Compare REST vs GraphQL.”',
      '- **Draft an update** — “Draft a short project update for stakeholders.”',
      '',
      'When you are ready for live answers, open **Controls → Endpoints** and add Ollama, OpenRouter, DeepInfra, or any OpenAI-compatible gateway.',
    ].join('\n');
  } else if (/\b(compare|comparison|versus|vs\.?|trade-?offs?|pros and cons)\b/i.test(lower)) {
    let left = 'Option A';
    let right = 'Option B';
    const match = topic.match(/^(.*?)\s+(?:vs\.?|versus)\s+(.*?)$/i);
    if (match) {
      left = (match[1].trim() || left).slice(0, 32);
      right = (match[2].trim() || right).slice(0, 32);
    }
    content = [
      `## ${left} vs ${right}`,
      '',
      'Here is a quick decision table to frame the trade-off:',
      '',
      `| Dimension | ${left} | ${right} |`,
      '| --- | --- | --- |',
      '| Best for | Teams that value simplicity and predictable behavior | Teams that need flexibility or specialization |',
      '| Ramp-up cost | Usually lower — fewer moving parts | Usually higher — more concepts to learn and operate |',
      '| Flexibility | Good for the common path | Strong when requirements vary or scale |',
      '| Main risk | Outgrowing the simple approach | Operational complexity and decision fatigue |',
      '',
      '### How to choose',
      '',
      '1. **Write down the constraint that matters most** — delivery speed, cost, reliability, or control.',
      '2. **Prototype the riskiest path first.** A small spike beats a long debate.',
      '3. **Prefer the simpler option** unless you can name the concrete requirement that breaks it.',
      '',
      '> **Rule of thumb:** optimize for the team that has to maintain the choice six months from now.',
    ].join('\n');
  } else if (
    /\b(code|function|script|program|javascript|typescript|python|react|component|sql|query|regex|algorithm|debounce|api|debug|utility|snippet)\b/i.test(lower) ||
    lowerModel.includes('codex')
  ) {
    if (/\bpython\b|\bpy\b/.test(lower)) {
      content = [
        `Here is a dependency-free **retry helper with exponential backoff** in Python — a practical starting point for *${topic}*:`,
        '',
        '```python',
        'import random',
        'import time',
        'from collections.abc import Callable',
        'from typing import TypeVar',
        '',
        'T = TypeVar("T")',
        '',
        'def retry_call(',
        '    fn: Callable[[], T],',
        '    *,',
        '    attempts: int = 4,',
        '    base_delay: float = 0.25,',
        ') -> T:',
        '    """Call fn, retrying transient network errors with jittered backoff."""',
        '    for attempt in range(1, attempts + 1):',
        '        try:',
        '            return fn()',
        '        except (TimeoutError, ConnectionError):',
        '            if attempt == attempts:',
        '                raise',
        '            delay = base_delay * (2 ** (attempt - 1))',
        '            time.sleep(delay + random.uniform(0, 0.1))',
        '    raise AssertionError("unreachable")',
        '```',
        '',
        '**Why this shape works**',
        '',
        '- `attempts` bounds the total work, so a dead service cannot loop forever.',
        '- Jitter spreads retries out when several clients fail at the same moment.',
        '- The final exception is re-raised unchanged, keeping the caller in control.',
        '- Only transient errors are caught; programming errors surface immediately.',
      ].join('\n');
    } else if (/\breact\b|\bcomponent\b|\bjsx\b/.test(lower)) {
      content = [
        `Here is a small, accessible **React toggle component** to anchor *${topic}*:`,
        '',
        '```jsx',
        'import { useId, useState } from "react";',
        '',
        'export function Disclosure({ title, children }) {',
        '  const [open, setOpen] = useState(false);',
        '  const panelId = useId();',
        '',
        '  return (',
        '    <div className="disclosure">',
        '      <button',
        '        type="button"',
        '        aria-expanded={open}',
        '        aria-controls={panelId}',
        '        onClick={() => setOpen((value) => !value)}',
        '      >',
        '        {title} {open ? "−" : "+"}',
        '      </button>',
        '      {open && <div id={panelId}>{children}</div>}',
        '    </div>',
        '  );',
        '}',
        '```',
        '',
        '**Notes**',
        '',
        '- `aria-expanded` and `aria-controls` keep the control understandable to screen readers.',
        '- `useId` avoids colliding IDs when several disclosures render on one page.',
        '- The content mounts only while open — swap to a `hidden` attribute if you need to preserve state.',
      ].join('\n');
    } else if (/\bsql\b|\bquery\b|\bdatabase\b/.test(lower)) {
      content = [
        `Here is a readable **SQL query** pattern for *${topic}* — top customers by revenue in the last 30 days:`,
        '',
        '```sql',
        'WITH recent_orders AS (',
        '  SELECT',
        '    o.customer_id,',
        '    SUM(oi.quantity * oi.unit_price) AS revenue,',
        '    COUNT(DISTINCT o.id) AS order_count',
        '  FROM orders AS o',
        '  JOIN order_items AS oi ON oi.order_id = o.id',
        '  WHERE o.status = \'paid\'',
        '    AND o.created_at >= CURRENT_DATE - INTERVAL \'30 days\'',
        '  GROUP BY o.customer_id',
        ')',
        'SELECT',
        '  c.name,',
        '  r.revenue,',
        '  r.order_count',
        'FROM recent_orders AS r',
        'JOIN customers AS c ON c.id = r.customer_id',
        'ORDER BY r.revenue DESC',
        'LIMIT 10;',
        '```',
        '',
        '**What to check before running it**',
        '',
        '- Confirm the status value (`paid`) and timestamp column names match your schema.',
        '- Add an index on `orders(created_at, status)` if this runs often on a large table.',
        '- Use your database’s date syntax if it differs from the interval literal above.',
      ].join('\n');
    } else if (/\bregex\b|regular expression/.test(lower)) {
      content = [
        `Here is a **regex pattern** for matching ISO calendar dates (\`YYYY-MM-DD\`), framed around *${topic}*:`,
        '',
        '```js',
        'const isoDate = /^(\\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\\d|3[01])$/;',
        '',
        'isoDate.test("2026-12-27"); // true',
        'isoDate.test("2026-13-01"); // false',
        '```',
        '',
        '**How it is built**',
        '',
        '- `\\d{4}` matches the year; `(0[1-9]|1[0-2])` restricts months to `01`–`12`.',
        '- `(0[1-9]|[12]\\d|3[01])` restricts days to `01`–`31`.',
        '- It validates shape, not calendar correctness (for example `2026-02-31`). For real date logic, parse and round-trip the value.',
      ].join('\n');
    } else {
      content = [
        `Here is a clean, dependency-free **JavaScript debounce helper** — a handy pattern to adapt for *${topic}*:`,
        '',
        '```javascript',
        'export function debounce(fn, wait = 250) {',
        '  let timer;',
        '',
        '  function debounced(...args) {',
        '    clearTimeout(timer);',
        '    timer = setTimeout(() => {',
        '      timer = undefined;',
        '      fn.apply(this, args);',
        '    }, wait);',
        '  }',
        '',
        '  debounced.cancel = () => {',
        '    clearTimeout(timer);',
        '    timer = undefined;',
        '  };',
        '',
        '  return debounced;',
        '}',
        '',
        '// Usage:',
        '// const onSearch = debounce((query) => fetchResults(query), 300);',
        '// onSearch("roman"); onSearch("romanchat"); // only the last call runs',
        '```',
        '',
        '**Why this shape works**',
        '',
        '- Each call clears the previous timer, so rapid calls collapse into one.',
        '- `cancel()` is useful in cleanup hooks when a component unmounts or a new request supersedes an old one.',
        '- The demo also has Python, SQL, React, and regex examples — mention one of those for a different snippet.',
      ].join('\n');
    }
  } else if (/\b(draft|write|email|update|summary|summarize|announcement|post|message)\b/i.test(lower)) {
    content = [
      `Here is a crisp first draft for *${topic}*:`,
      '',
      '---',
      '',
      '**Subject:** Project update — momentum, risks, and next steps',
      '',
      'Hi team,',
      '',
      'Here is a short status update on where things stand this week.',
      '',
      '- **Shipped:** The core workflow is working end to end, and the first round of feedback is in.',
      '- **In progress:** We are tightening the rough edges and validating the riskiest assumptions.',
      '- **Next up:** Finish the remaining polish, run a short review, and share the result with a wider group.',
      '- **Needs a decision:** Confirm the target date and owner for the final rollout.',
      '',
      'If anything above needs more detail, reply with the area you want to unpack and I will expand it.',
      '',
      'Thanks,',
      'The project team',
      '',
      '---',
      '',
      '**To tailor it:** add real names, dates, and one concrete metric. A specific number makes an update far more credible than an adjective.',
    ].join('\n');
  } else {
    content = [
      `Here is a structured first pass on **${topic}**:`,
      '',
      '### The short version',
      '',
      `Think of *${topic}* as a system with three parts: **inputs**, a **process**, and an **outcome**. Most confusion comes from mixing up which part you are looking at.`,
      '',
      '### A useful mental model',
      '',
      '1. **Name the goal.** Write down what “working well” looks like in one sentence.',
      '2. **Find the bottleneck.** Look for the step where information, time, or attention piles up.',
      '3. **Change one variable.** Compare the result against your baseline before stacking more changes.',
      '4. **Write down the trade-off.** Every improvement costs something — speed, simplicity, money, or flexibility.',
      '',
      '> Good explanations make the boundaries clear: what is included, what is left out, and when the idea stops being useful.',
      '',
      '### Example',
      '',
      `Imagine you are explaining *${topic}* to a new teammate. Start with the outcome they will see, then walk backward through the steps that produce it. If they can predict what happens next when one input changes, the explanation is doing its job.`,
      '',
      '**Want a more specific answer?** Ask about a concrete example, a comparison, or a code snippet — the offline demo has templates for each.',
    ].join('\n');
  }

  content += demoNote();

  if (wantsThinking) {
    reasoning = [
      `The user is asking about: "${topic}".`,
      '',
      'I should keep the answer easy to scan: a short orientation, a small number of concrete points, and a clear next step. Since this is the offline demo model, I will use a built-in template instead of pretending to have live knowledge. I will also make it obvious that the response was generated locally, so nobody mistakes it for a real model answer.',
    ].join('\n');
  }

  return { content, reasoning };
}

function createDemoJsonResponse(payload) {
  const reply = buildDemoReply(payload);
  const promptTokens = estimateTokens((payload.messages || []).map((m) => m.content).join('\n'));
  const completionTokens = estimateTokens(reply.content + reply.reasoning);
  const body = {
    id: 'chatcmpl-demo',
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: payload.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: reply.content,
          ...(reply.reasoning ? { reasoning_content: reply.reasoning } : {}),
        },
        finish_reason: 'stop',
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function createDemoStreamResponse(payload, { chunkDelayMs = 16 } = {}) {
  const reply = buildDemoReply(payload);
  const encoder = new TextEncoder();
  const reasoningChunks = chunkForStream(reply.reasoning, 12, 20);
  const contentChunks = chunkForStream(reply.content, 5, 11);
  const promptTokens = estimateTokens((payload.messages || []).map((m) => m.content).join('\n'));
  const completionTokens = estimateTokens(reply.content + reply.reasoning);
  const usage = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };

  let timer = null;
  let cancelled = false;

  const stream = new ReadableStream({
    start(controller) {
      const instant = chunkDelayMs === 0;
      const initialDelay = instant ? 0 : 240;
      const stepDelay = instant ? 0 : Math.max(1, chunkDelayMs);
      const reasoningDelay = instant ? 0 : Math.max(12, Math.round(stepDelay * 0.8));
      const reasoningGap = instant ? 0 : 150;
      let phase = 'reasoning';
      let index = 0;

      const send = (data) => {
        controller.enqueue(encoder.encode(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`));
      };

      const schedule = (delay, fn) => {
        timer = setTimeout(() => {
          timer = null;
          if (cancelled) return;
          try {
            fn();
          } catch (error) {
            cancelled = true;
            try {
              controller.error(error);
            } catch {
              /* already closed */
            }
          }
        }, delay);
      };

      const step = () => {
        if (cancelled) return;
        if (phase === 'reasoning') {
          if (index < reasoningChunks.length) {
            send({
              id: 'chatcmpl-demo',
              object: 'chat.completion.chunk',
              model: payload.model,
              choices: [{ index: 0, delta: { reasoning_content: reasoningChunks[index++] }, finish_reason: null }],
            });
            schedule(reasoningDelay, step);
            return;
          }
          phase = 'content';
          index = 0;
          schedule(reasoningGap, step);
          return;
        }
        if (phase === 'content') {
          if (index < contentChunks.length) {
            send({
              id: 'chatcmpl-demo',
              object: 'chat.completion.chunk',
              model: payload.model,
              choices: [{ index: 0, delta: { content: contentChunks[index++] }, finish_reason: null }],
            });
            schedule(stepDelay, step);
            return;
          }
          phase = 'done';
          schedule(stepDelay, step);
          return;
        }
        send({
          id: 'chatcmpl-demo',
          object: 'chat.completion.chunk',
          model: payload.model,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage,
        });
        send('[DONE]');
        controller.close();
      };

      schedule(initialDelay, step);
    },
    cancel() {
      cancelled = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
  });

  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
  });
}

/* -------------------------------------------------------------------------- */
/* Chat request entry point                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Start a chat request. Returns a fetch-like response plus metadata.
 * The caller MUST call cleanup() once the response body has been consumed
 * (readChatStream/readResponseJson callers in app.js do this in finally).
 */
export async function performChatRequest(
  endpoint,
  { model, messages = [], settings = {}, stream = true } = {},
  { signal = null, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch, demoChunkDelayMs = undefined } = {},
) {
  const protocol = endpoint?.kind === 'ollama' ? 'ollama' : 'openai';
  const payload = buildChatPayload(endpoint, { model, messages, settings, stream });

  if (isDemoEndpoint(endpoint)) {
    const response = stream
      ? createDemoStreamResponse(payload, {
          ...(demoChunkDelayMs !== undefined ? { chunkDelayMs: demoChunkDelayMs } : {}),
        })
      : createDemoJsonResponse(payload);
    return {
      response,
      protocol: 'openai',
      stream: Boolean(stream),
      cleanup: () => {},
      didTimeout: () => false,
      demo: true,
    };
  }

  const url = buildApiUrl(endpoint, 'chat');
  const headers = buildHeaders(endpoint, {
    Accept: stream ? (protocol === 'ollama' ? 'application/x-ndjson' : 'text/event-stream') : 'application/json',
    'Content-Type': 'application/json',
  });

  const { response, cleanup, didTimeout } = await timedFetch(
    url,
    { method: 'POST', headers, body: JSON.stringify(payload) },
    { timeoutMs, signal, fetchImpl, keepTimeout: !stream },
  );

  if (!response.ok) {
    let text = '';
    try {
      text = await response.text();
    } catch {
      text = '';
    }
    cleanup();
    throw classifyHttpError(response.status, text, endpoint, { phase: 'chat' });
  }

  return {
    response,
    protocol,
    stream: Boolean(stream),
    cleanup,
    didTimeout,
    demo: false,
  };
}

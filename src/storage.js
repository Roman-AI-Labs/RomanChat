/**
 * RomanChat storage layer.
 *
 * IndexedDB with automatic localStorage and in-memory fallbacks for chats,
 * presets, and endpoint configs. Also handles safe JSON export/import and
 * Markdown transcript export/import.
 */

import { createId, parseHeadersInput } from './providers.js';

export const DEFAULT_SETTINGS = Object.freeze({
  systemPrompt: '',
  temperature: 0.7,
  topP: 0.95,
  maxTokens: 1024,
  numCtx: 4096,
  stream: true,
  toolsEnabled: true,
  presetId: null,
});

export const DEFAULT_PRESETS = [
  {
    id: 'preset-balanced',
    name: 'Balanced',
    description: 'Everyday helpful assistant with a calm, structured tone.',
    systemPrompt:
      'You are a helpful, clear, and accurate assistant. Ask a brief clarifying question only when the request is genuinely ambiguous. Prefer concrete examples and direct language over vague generalities.',
    temperature: 0.7,
    topP: 0.95,
    maxTokens: 1024,
    numCtx: 4096,
    stream: true,
    builtin: true,
  },
  {
    id: 'preset-coder',
    name: 'Precise Coder',
    description: 'Low-temperature answers with production-minded code and edge cases.',
    systemPrompt:
      'You are a senior software engineer. Give correct, runnable code and explain the important trade-offs briefly. Prefer standard-library solutions, handle edge cases, and call out assumptions. Do not invent APIs.',
    temperature: 0.2,
    topP: 0.9,
    maxTokens: 2048,
    numCtx: 8192,
    stream: true,
    builtin: true,
  },
  {
    id: 'preset-writer',
    name: 'Editorial Writer',
    description: 'Warmer, more expressive prose for drafting and rewriting.',
    systemPrompt:
      'You are a sharp editor and writing partner. Write with clarity, rhythm, and specificity. Avoid clichés and filler. When drafting, match the requested tone and offer one concrete way to make the piece stronger.',
    temperature: 0.85,
    topP: 0.95,
    maxTokens: 1536,
    numCtx: 4096,
    stream: true,
    builtin: true,
  },
  {
    id: 'preset-analyst',
    name: 'Concise Analyst',
    description: 'Short, evidence-first answers for decisions and comparisons.',
    systemPrompt:
      'You are a concise analyst. Lead with the bottom line, separate facts from assumptions, and surface the key trade-off. Use tables or short bullets when they improve scanability. Say “I don’t know” when the evidence is insufficient.',
    temperature: 0.3,
    topP: 0.9,
    maxTokens: 1024,
    numCtx: 8192,
    stream: true,
    builtin: true,
  },
];

export function createDefaultPresets() {
  return DEFAULT_PRESETS.map((preset) => ({ ...preset }));
}

/* -------------------------------------------------------------------------- */
/* Normalization helpers                                                      */
/* -------------------------------------------------------------------------- */

function clone(value) {
  if (value === undefined) return undefined;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch {
      /* fall through to JSON */
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function safeId(value, prefix) {
  if (typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,100}$/.test(value)) return value;
  return createId(prefix);
}

function finiteNumber(value, fallback = null) {
  const num = Number(value);
  return value != null && value !== '' && Number.isFinite(num) ? num : fallback;
}

function clampNumber(value, min, max, fallback) {
  const num = finiteNumber(value, fallback);
  return Math.min(max, Math.max(min, num));
}

function timestamp(value, fallback = Date.now()) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

export function normalizeSettings(raw, fallback = DEFAULT_SETTINGS) {
  const base = isPlainObject(fallback) ? fallback : DEFAULT_SETTINGS;
  const source = isPlainObject(raw) ? raw : {};
  return {
    systemPrompt: typeof source.systemPrompt === 'string' ? source.systemPrompt : String(base.systemPrompt ?? ''),
    temperature: clampNumber(source.temperature, 0, 2, base.temperature ?? 0.7),
    topP: clampNumber(source.topP, 0, 1, base.topP ?? 0.95),
    maxTokens: Math.round(clampNumber(source.maxTokens, 1, 131072, base.maxTokens ?? 1024)),
    numCtx: Math.round(clampNumber(source.numCtx, 256, 131072, base.numCtx ?? 4096)),
    stream: typeof source.stream === 'boolean' ? source.stream : Boolean(base.stream ?? true),
    toolsEnabled:
      typeof source.toolsEnabled === 'boolean' ? source.toolsEnabled : base.toolsEnabled !== false,
    presetId:
      typeof source.presetId === 'string' && source.presetId.trim()
        ? source.presetId.trim()
        : null,
  };
}

export function normalizePreset(raw, { index = 0 } = {}) {
  if (!isPlainObject(raw)) return null;
  const now = Date.now();
  const name = String(raw.name ?? '').trim().slice(0, 80) || `Preset ${index + 1}`;
  return {
    id: safeId(raw.id, 'preset'),
    name,
    description: String(raw.description ?? '').trim().slice(0, 240),
    systemPrompt: typeof raw.systemPrompt === 'string' ? raw.systemPrompt : '',
    temperature: clampNumber(raw.temperature, 0, 2, 0.7),
    topP: clampNumber(raw.topP, 0, 1, 0.95),
    maxTokens: Math.round(clampNumber(raw.maxTokens, 1, 131072, 1024)),
    numCtx: Math.round(clampNumber(raw.numCtx, 256, 131072, 4096)),
    stream: typeof raw.stream === 'boolean' ? raw.stream : true,
    builtin: Boolean(raw.builtin),
    createdAt: timestamp(raw.createdAt, now),
    updatedAt: timestamp(raw.updatedAt, now),
  };
}

function normalizeDiagnostic(raw) {
  if (!isPlainObject(raw)) return null;
  return {
    code: String(raw.code || 'UNKNOWN').slice(0, 40),
    title: String(raw.title || 'Request failed').slice(0, 140),
    message: String(raw.message || '').slice(0, 600),
    detail: String(raw.detail || '').slice(0, 800),
    actions: Array.isArray(raw.actions)
      ? raw.actions.filter((item) => typeof item === 'string').slice(0, 8)
      : [],
    ...(finiteNumber(raw.status) ? { status: Math.round(Number(raw.status)) } : {}),
  };
}

function normalizeTelemetry(raw) {
  if (!isPlainObject(raw)) return null;
  const out = {
    ttftMs: finiteNumber(raw.ttftMs),
    totalMs: finiteNumber(raw.totalMs),
    tokensPerSec: finiteNumber(raw.tokensPerSec),
    completionTokens: finiteNumber(raw.completionTokens),
    promptTokens: finiteNumber(raw.promptTokens),
    totalTokens: finiteNumber(raw.totalTokens),
    estimated: Boolean(raw.estimated),
    stream: raw.stream === undefined ? true : Boolean(raw.stream),
    finishReason: typeof raw.finishReason === 'string' ? raw.finishReason.slice(0, 40) : null,
  };
  if (out.ttftMs != null) out.ttftMs = Math.max(0, Math.round(out.ttftMs));
  if (out.totalMs != null) out.totalMs = Math.max(0, Math.round(out.totalMs));
  return out;
}

const IMAGE_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=\s]+$/i;
const MAX_IMAGE_DATA_URL_LENGTH = 12_000_000;

function normalizeImage(raw, { allowRemote = false } = {}) {
  if (!isPlainObject(raw)) return null;
  let dataUrl = '';
  if (typeof raw.dataUrl === 'string') {
    const trimmed = raw.dataUrl.trim();
    if (IMAGE_DATA_URL_RE.test(trimmed) && trimmed.length <= MAX_IMAGE_DATA_URL_LENGTH) {
      dataUrl = trimmed.replace(/\s+/g, '');
    }
  }
  let url = '';
  if (!dataUrl && allowRemote && typeof raw.url === 'string') {
    const trimmed = raw.url.trim();
    if (/^https:\/\/[^\s]+$/i.test(trimmed) && trimmed.length <= 2048) url = trimmed;
  }
  if (!dataUrl && !url) return null;
  const mimeMatch = dataUrl.match(/^data:(image\/[a-z0-9.+-]+);base64,/i);
  const width = finiteNumber(raw.width);
  const height = finiteNumber(raw.height);
  const size = finiteNumber(raw.size);
  const image = {
    id: safeId(raw.id, 'img'),
    ...(dataUrl ? { dataUrl } : { url }),
    name: String(raw.name || raw.alt || raw.prompt || 'image').slice(0, 120),
    alt: String(raw.alt || raw.prompt || raw.name || 'Image').slice(0, 300),
    width: width && width > 0 ? Math.round(width) : null,
    height: height && height > 0 ? Math.round(height) : null,
    size: size && size > 0 ? Math.round(size) : null,
    mimeType: mimeMatch ? mimeMatch[1] : String(raw.mimeType || 'image/*').slice(0, 60),
    local: Boolean(raw.local),
  };
  if (typeof raw.prompt === 'string' && raw.prompt.trim()) image.prompt = raw.prompt.trim().slice(0, 500);
  if (typeof raw.provider === 'string' && raw.provider.trim()) image.provider = raw.provider.trim().slice(0, 80);
  if (typeof raw.model === 'string' && raw.model.trim()) image.model = raw.model.trim().slice(0, 120);
  return image;
}

function normalizeToolTraceEntry(raw) {
  if (!isPlainObject(raw)) return null;
  const status = raw.status === 'running' ? 'running' : raw.status === 'error' || raw.ok === false ? 'error' : 'done';
  const duration = finiteNumber(raw.durationMs);
  const round = finiteNumber(raw.round);
  return {
    id: safeId(raw.id, 'tool'),
    name: String(raw.name || 'tool').slice(0, 60),
    args: isPlainObject(raw.args) ? raw.args : {},
    status,
    ok: status !== 'error',
    summary: String(raw.summary || '').slice(0, 500),
    text: typeof raw.text === 'string' ? raw.text.slice(0, 6000) : '',
    durationMs: duration != null ? Math.max(0, Math.round(duration)) : null,
    round: round != null ? Math.round(round) : null,
    imageId: typeof raw.imageId === 'string' ? raw.imageId : null,
  };
}

function normalizeMessage(raw, { index = 0, chatNow = Date.now() } = {}) {
  if (!isPlainObject(raw)) return null;
  const role = raw.role === 'assistant' ? 'assistant' : raw.role === 'user' ? 'user' : null;
  if (!role) return null;
  const message = {
    id: safeId(raw.id, 'msg'),
    role,
    content: typeof raw.content === 'string' ? raw.content : String(raw.content ?? ''),
    createdAt: timestamp(raw.createdAt, chatNow + index),
  };
  if (role === 'user') {
    const images = Array.isArray(raw.images)
      ? raw.images.map((image) => normalizeImage(image, { allowRemote: false })).filter(Boolean).slice(0, 4)
      : [];
    if (images.length) message.images = images;
  }
  if (role === 'assistant') {
    message.reasoning = typeof raw.reasoning === 'string' ? raw.reasoning : '';
    message.endpointId = typeof raw.endpointId === 'string' ? raw.endpointId : null;
    message.endpointName = typeof raw.endpointName === 'string' ? raw.endpointName : '';
    message.endpointKind = raw.endpointKind === 'ollama' ? 'ollama' : raw.endpointKind === 'openai' ? 'openai' : '';
    message.modelId = typeof raw.modelId === 'string' ? raw.modelId : '';
    message.telemetry = normalizeTelemetry(raw.telemetry);
    message.error = normalizeDiagnostic(raw.error);
    const images = Array.isArray(raw.images)
      ? raw.images.map((image) => normalizeImage(image, { allowRemote: true })).filter(Boolean).slice(0, 8)
      : [];
    if (images.length) message.images = images;
    const tools = Array.isArray(raw.tools)
      ? raw.tools.map((entry) => normalizeToolTraceEntry(entry)).filter(Boolean).slice(0, 16)
      : [];
    if (tools.length) message.tools = tools;
    let status = ['complete', 'stopped', 'error', 'streaming', 'pending'].includes(raw.status)
      ? raw.status
      : raw.error
        ? 'error'
        : 'complete';
    if (status === 'streaming' || status === 'pending') {
      // The page was closed or reloaded mid-stream. Preserve partial output.
      status = 'error';
      message.error = {
        code: 'STREAM_INTERRUPTED',
        title: 'Stream interrupted',
        message: 'This response was interrupted when the page closed. Partial output was kept.',
        detail: '',
        actions: ['Retry to regenerate the response.'],
      };
      if (message.tools) {
        message.tools = message.tools.map((entry) =>
          entry.status === 'running'
            ? { ...entry, status: 'error', ok: false, summary: 'Interrupted when the page closed.' }
            : entry,
        );
      }
    }
    message.status = status;
  }
  return message;
}

export function normalizeChat(raw, { index = 0 } = {}) {
  if (!isPlainObject(raw)) return null;
  const now = Date.now();
  const createdAt = timestamp(raw.createdAt, now);
  const updatedAt = timestamp(raw.updatedAt, createdAt);
  const rawMessages = Array.isArray(raw.messages) ? raw.messages : [];
  const messages = rawMessages
    .map((message, messageIndex) => normalizeMessage(message, { index: messageIndex, chatNow: createdAt }))
    .filter(Boolean);
  return {
    id: safeId(raw.id, 'chat'),
    title: String(raw.title ?? '').trim().slice(0, 160) || 'Untitled chat',
    createdAt,
    updatedAt,
    pinned: Boolean(raw.pinned),
    archived: Boolean(raw.archived),
    folder: typeof raw.folder === 'string' ? raw.folder.trim().slice(0, 80) : '',
    settings: normalizeSettings(raw.settings),
    messages,
  };
}

/* -------------------------------------------------------------------------- */
/* Storage backends                                                           */
/* -------------------------------------------------------------------------- */

const DB_NAME = 'romanchat-db';
const DB_VERSION = 1;
const STORES = ['chats', 'presets', 'endpoints'];

function safeGet(getter) {
  try {
    return getter();
  } catch {
    return null;
  }
}

export function createMemoryBackend(seed = {}) {
  const data = new Map();
  for (const store of STORES) data.set(store, Array.isArray(seed[store]) ? clone(seed[store]) : []);
  const ensure = (store) => {
    if (!data.has(store)) data.set(store, []);
    return data.get(store);
  };
  return {
    kind: 'memory',
    async ready() {},
    async getAll(store) {
      return clone(ensure(store));
    },
    async get(store, id) {
      return clone(ensure(store).find((item) => item?.id === id));
    },
    async put(store, value) {
      const list = ensure(store);
      const copy = clone(value);
      const index = list.findIndex((item) => item?.id === copy.id);
      if (index === -1) list.push(copy);
      else list[index] = copy;
    },
    async remove(store, id) {
      const list = ensure(store);
      const index = list.findIndex((item) => item?.id === id);
      if (index !== -1) list.splice(index, 1);
    },
    async clear(store) {
      data.set(store, []);
    },
  };
}

export function createLocalStorageBackend(localStorageImpl) {
  const prefix = 'romanchat:store:';
  const read = (store) => {
    try {
      const raw = localStorageImpl.getItem(prefix + store);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  };
  const write = (store, list) => {
    localStorageImpl.setItem(prefix + store, JSON.stringify(list));
  };
  return {
    kind: 'localstorage',
    async ready() {
      const probe = `${prefix}probe`;
      localStorageImpl.setItem(probe, '1');
      localStorageImpl.removeItem(probe);
    },
    async getAll(store) {
      return clone(read(store));
    },
    async get(store, id) {
      return clone(read(store).find((item) => item?.id === id));
    },
    async put(store, value) {
      const list = read(store);
      const copy = clone(value);
      const index = list.findIndex((item) => item?.id === copy.id);
      if (index === -1) list.push(copy);
      else list[index] = copy;
      write(store, list);
    },
    async remove(store, id) {
      write(store, read(store).filter((item) => item?.id !== id));
    },
    async clear(store) {
      write(store, []);
    },
  };
}

export function createIndexedDBBackend(indexedDBImpl) {
  let dbPromise = null;

  const open = () => {
    if (!dbPromise) {
      dbPromise = new Promise((resolve, reject) => {
        let request;
        try {
          request = indexedDBImpl.open(DB_NAME, DB_VERSION);
        } catch (error) {
          reject(error);
          return;
        }
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const store of STORES) {
            if (!db.objectStoreNames.contains(store)) {
              db.createObjectStore(store, { keyPath: 'id' });
            }
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => db.close();
          resolve(db);
        };
        request.onerror = () => reject(request.error || new Error('Could not open IndexedDB.'));
        request.onblocked = () => reject(new Error('IndexedDB open was blocked.'));
      });
    }
    return dbPromise;
  };

  const run = async (store, mode, operation) => {
    if (!STORES.includes(store)) throw new Error(`Unknown store: ${store}`);
    const db = await open();
    return new Promise((resolve, reject) => {
      let transaction;
      try {
        transaction = db.transaction(store, mode);
      } catch (error) {
        reject(error);
        return;
      }
      const objectStore = transaction.objectStore(store);
      let request;
      try {
        request = operation(objectStore);
      } catch (error) {
        reject(error);
        return;
      }
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error || request?.error || new Error('IndexedDB transaction failed.'));
      transaction.onabort = () => reject(transaction.error || new Error('IndexedDB transaction aborted.'));
    });
  };

  return {
    kind: 'indexeddb',
    async ready() {
      await open();
    },
    async getAll(store) {
      const result = await run(store, 'readonly', (objectStore) => objectStore.getAll());
      return Array.isArray(result) ? result : [];
    },
    async get(store, id) {
      return run(store, 'readonly', (objectStore) => objectStore.get(id));
    },
    async put(store, value) {
      await run(store, 'readwrite', (objectStore) => objectStore.put(clone(value)));
    },
    async remove(store, id) {
      await run(store, 'readwrite', (objectStore) => objectStore.delete(id));
    },
    async clear(store) {
      await run(store, 'readwrite', (objectStore) => objectStore.clear());
    },
  };
}

/**
 * Prefer IndexedDB, fall back to localStorage, then to an in-memory store.
 */
export async function initStorage({
  prefer = 'indexeddb',
  indexedDBImpl = safeGet(() => globalThis.indexedDB),
  localStorageImpl = safeGet(() => globalThis.localStorage),
} = {}) {
  if (prefer !== 'memory' && indexedDBImpl) {
    try {
      const backend = createIndexedDBBackend(indexedDBImpl);
      await backend.ready();
      return backend;
    } catch {
      /* IndexedDB unavailable (private mode, file://, quota) — fall through. */
    }
  }
  if (prefer !== 'memory' && localStorageImpl) {
    try {
      const backend = createLocalStorageBackend(localStorageImpl);
      await backend.ready();
      return backend;
    } catch {
      /* localStorage blocked — fall through. */
    }
  }
  return createMemoryBackend();
}

/* -------------------------------------------------------------------------- */
/* JSON export / import                                                       */
/* -------------------------------------------------------------------------- */

export class ImportError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImportError';
  }
}

const SENSITIVE_HEADER_NAME = /(^|[-_])(authorization|auth|api[-_]?key|token|secret|cookie)([-_]|$)/i;

export function serializeExport({ chats = [], presets = [], endpoints = [], folders = [] } = {}) {
  const safeEndpoints = endpoints.map((endpoint) => {
    if (!isPlainObject(endpoint)) return null;
    const { apiKey: _omitSecret, ...rest } = endpoint;
    const defaultHeaders = {};
    if (isPlainObject(rest.defaultHeaders)) {
      for (const [name, value] of Object.entries(rest.defaultHeaders)) {
        // Keep benign routing headers (HTTP-Referer, X-Title, …) but never
        // export credentials that were placed in default headers.
        if (!SENSITIVE_HEADER_NAME.test(name)) defaultHeaders[name] = value;
      }
    }
    return {
      ...rest,
      defaultHeaders,
      keyStorage: rest.keyStorage === 'local' ? 'local' : 'session',
    };
  }).filter(Boolean);

  return JSON.stringify(
    {
      app: 'RomanChat',
      version: 1,
      exportedAt: new Date().toISOString(),
      note: 'API keys are never included in exports. Re-enter keys after importing.',
      chats,
      presets,
      endpoints: safeEndpoints,
      folders: [...new Set(folders.filter((folder) => typeof folder === 'string' && folder.trim()))],
    },
    null,
    2,
  );
}

export function parseImportJSON(text) {
  let data;
  try {
    data = JSON.parse(String(text ?? '').trim());
  } catch {
    throw new ImportError('That file is not valid JSON.');
  }
  if (Array.isArray(data)) data = { chats: data };
  if (!isPlainObject(data)) {
    throw new ImportError('The import file must contain a JSON object.');
  }

  const rawChats = Array.isArray(data.chats) ? data.chats : [];
  const rawPresets = Array.isArray(data.presets) ? data.presets : [];
  const rawEndpoints = Array.isArray(data.endpoints) ? data.endpoints : [];
  if (rawChats.length === 0 && rawPresets.length === 0 && rawEndpoints.length === 0) {
    throw new ImportError('No chats, presets, or endpoints were found in this file.');
  }

  const warnings = [];
  const chats = [];
  rawChats.forEach((raw, index) => {
    const chat = normalizeChat(raw, { index });
    if (chat) chats.push(chat);
    else warnings.push(`Skipped chat #${index + 1} because it was not a valid chat object.`);
  });

  const presets = [];
  rawPresets.forEach((raw, index) => {
    const preset = normalizePreset(raw, { index });
    if (preset) presets.push(preset);
    else warnings.push(`Skipped preset #${index + 1} because it was not a valid preset object.`);
  });

  const endpoints = [];
  for (const raw of rawEndpoints) {
    if (!isPlainObject(raw)) {
      warnings.push('Skipped an endpoint because it was not an object.');
      continue;
    }
    const name = String(raw.name ?? '').trim().slice(0, 80) || 'Imported endpoint';
    const baseUrl = String(raw.baseUrl ?? '').trim();
    if (!baseUrl) {
      warnings.push(`Skipped endpoint "${name}" because it has no base URL.`);
      continue;
    }
    let defaultHeaders = {};
    try {
      defaultHeaders = parseHeadersInput(raw.defaultHeaders ?? {});
    } catch {
      warnings.push(`Default headers for "${name}" were invalid and were reset to {}.`);
    }
    endpoints.push({
      id: safeId(raw.id, 'ep'),
      name,
      kind: raw.kind === 'ollama' ? 'ollama' : 'openai',
      baseUrl,
      apiKey: '',
      keyStorage: 'session',
      defaultHeaders,
      enabled: raw.enabled !== false,
      order: 0,
      createdAt: timestamp(raw.createdAt, Date.now()),
    });
  }

  const folders = Array.isArray(data.folders)
    ? [...new Set(data.folders.filter((item) => typeof item === 'string').map((item) => item.trim()).filter(Boolean))]
    : [];

  return {
    chats,
    presets,
    endpoints,
    folders,
    warnings,
    exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : null,
  };
}

/* -------------------------------------------------------------------------- */
/* Markdown export / import                                                   */
/* -------------------------------------------------------------------------- */

function formatTelemetryMarkdown(telemetry) {
  if (!isPlainObject(telemetry)) return '';
  const parts = [];
  if (finiteNumber(telemetry.ttftMs) != null) parts.push(`TTFT ${Math.round(telemetry.ttftMs)} ms`);
  if (finiteNumber(telemetry.tokensPerSec) != null) {
    parts.push(`${telemetry.estimated ? '~' : ''}${Number(telemetry.tokensPerSec).toFixed(1)} tok/s`);
  }
  if (finiteNumber(telemetry.totalMs) != null) {
    const total = telemetry.totalMs < 1000 ? `${Math.round(telemetry.totalMs)} ms` : `${(telemetry.totalMs / 1000).toFixed(2)} s`;
    parts.push(`${total} total`);
  }
  if (finiteNumber(telemetry.completionTokens) != null) {
    parts.push(`${telemetry.estimated ? '~' : ''}${Math.round(telemetry.completionTokens)} tokens`);
  }
  return parts.length ? `*Telemetry: ${parts.join(' · ')}*` : '';
}

export function chatToMarkdown(chat) {
  if (!isPlainObject(chat)) return '';
  const title = String(chat.title || 'Untitled chat').replace(/\s+/g, ' ').trim();
  const settings = normalizeSettings(chat.settings);
  const lines = [`# ${title}`, ''];
  lines.push(`- Created: ${new Date(timestamp(chat.createdAt)).toISOString()}`);
  lines.push(`- Updated: ${new Date(timestamp(chat.updatedAt)).toISOString()}`);
  if (chat.folder) lines.push(`- Folder: ${String(chat.folder).replace(/\s+/g, ' ').trim()}`);
  if (chat.pinned) lines.push('- Pinned: yes');
  if (chat.archived) lines.push('- Archived: yes');
  lines.push(
    `- Settings: temperature ${settings.temperature} · top_p ${settings.topP} · max_tokens ${settings.maxTokens} · num_ctx ${settings.numCtx} · stream ${settings.stream ? 'on' : 'off'} · tools ${settings.toolsEnabled ? 'on' : 'off'}`,
  );
  lines.push('', '---', '');

  const messages = Array.isArray(chat.messages) ? chat.messages : [];
  for (const message of messages) {
    if (!isPlainObject(message)) continue;
    if (message.role === 'user') {
      lines.push('## You', '');
      const images = Array.isArray(message.images) ? message.images : [];
      for (const image of images) {
        lines.push(`*[Attached image: ${String(image.name || image.alt || 'image').replace(/\s+/g, ' ').trim()} — image data omitted from Markdown export]*`, '');
      }
      lines.push(String(message.content ?? ''), '');
      continue;
    }
    if (message.role !== 'assistant') continue;
    const endpoint = String(message.endpointName || '').trim();
    const model = String(message.modelId || '').trim();
    const meta = [endpoint, model].filter(Boolean).join(' · ');
    lines.push(`## Assistant${meta ? ` — ${meta}` : ''}`, '');
    const reasoning = String(message.reasoning || '').trim();
    if (reasoning) {
      lines.push('<details>', '<summary>Thinking</summary>', '', reasoning, '', '</details>', '');
    }
    const tools = Array.isArray(message.tools) ? message.tools : [];
    if (tools.length) {
      lines.push('**Tools used:**', '');
      for (const tool of tools) {
        lines.push(
          `- \`${String(tool.name || 'tool')}\` — ${tool.ok === false || tool.status === 'error' ? 'error' : 'ok'}${tool.summary ? `: ${String(tool.summary).replace(/\s+/g, ' ').trim()}` : ''}`,
        );
      }
      lines.push('');
    }
    const content = String(message.content ?? '').trimEnd();
    if (content) lines.push(content, '');
    if (message.error && isPlainObject(message.error)) {
      lines.push(`> **${String(message.error.title || 'Error')}:** ${String(message.error.message || '')}`, '');
    }
    const images = Array.isArray(message.images) ? message.images : [];
    for (const image of images) {
      const alt = String(image.alt || image.prompt || 'Generated image').replace(/\s+/g, ' ').trim();
      if (image.url) lines.push(`![${alt}](${image.url})`, '');
      else lines.push(`*[Generated image: ${alt} — image data omitted from Markdown export]*`, '');
    }
    const telemetry = formatTelemetryMarkdown(message.telemetry);
    if (telemetry) lines.push(telemetry, '');
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()}\n`;
}

/**
 * Import a Markdown transcript. Understands RomanChat's own export format and
 * generic transcripts that use "## You" / "## Assistant" headings.
 */
export function parseChatMarkdown(markdown, { filename = 'Imported chat' } = {}) {
  const text = String(markdown ?? '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  let title = '';
  let folder = '';
  const settings = { ...DEFAULT_SETTINGS };

  const firstRoleIndex = lines.findIndex((line) => /^##\s+(You|User|Assistant)(?:\s+[—–-]\s+.*)?\s*$/i.test(line));
  const headerEnd = firstRoleIndex === -1 ? lines.length : firstRoleIndex;
  for (let i = 0; i < headerEnd; i++) {
    const line = lines[i];
    if (!title) {
      const heading = /^#\s+(.+?)\s*$/.exec(line);
      if (heading) title = heading[1].trim();
    }
    const folderMatch = /^-\s+Folder:\s*(.+?)\s*$/.exec(line);
    if (folderMatch) folder = folderMatch[1].trim().slice(0, 80);
    const settingsMatch =
      /^-\s+Settings:\s*temperature\s+([\d.]+)\s*·\s*top_p\s+([\d.]+)\s*·\s*max_tokens\s+(\d+)\s*·\s*num_ctx\s+(\d+)\s*·\s*stream\s+(on|off)(?:\s*·\s*tools\s+(on|off))?/i.exec(
        line,
      );
    if (settingsMatch) {
      settings.temperature = clampNumber(settingsMatch[1], 0, 2, 0.7);
      settings.topP = clampNumber(settingsMatch[2], 0, 1, 0.95);
      settings.maxTokens = Math.round(clampNumber(settingsMatch[3], 1, 131072, 1024));
      settings.numCtx = Math.round(clampNumber(settingsMatch[4], 256, 131072, 4096));
      settings.stream = settingsMatch[5].toLowerCase() === 'on';
      if (settingsMatch[6]) settings.toolsEnabled = settingsMatch[6].toLowerCase() === 'on';
    }
  }

  if (!title) {
    title = String(filename || 'Imported chat').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Imported chat';
  }

  const messages = [];
  let current = null;
  const pushCurrent = () => {
    if (!current) return;
    const raw = current.lines.join('\n').replace(/^\n+|\n+$/g, '');
    if (current.role === 'user') {
      if (raw.trim()) {
        messages.push({ id: createId('msg'), role: 'user', content: raw, createdAt: Date.now() });
      }
    } else {
      let content = raw;
      let reasoning = '';
      const detailsMatch = /^<details>\s*<summary>\s*(?:Thinking|Reasoning)\s*<\/summary>\s*([\s\S]*?)\s*<\/details>\s*/i.exec(content);
      if (detailsMatch) {
        reasoning = detailsMatch[1].trim();
        content = content.slice(detailsMatch[0].length);
      }
      content = content.replace(/\n?\*Telemetry:[^\n]*\*\s*$/i, '').trim();
      const meta = current.meta || '';
      const lastSeparator = meta.lastIndexOf(' · ');
      const endpoint = lastSeparator === -1 ? '' : meta.slice(0, lastSeparator).trim();
      const model = lastSeparator === -1 ? meta.trim() : meta.slice(lastSeparator + 3).trim();
      if (content || reasoning) {
        messages.push({
          id: createId('msg'),
          role: 'assistant',
          content,
          reasoning,
          endpointId: null,
          endpointName: endpoint,
          endpointKind: '',
          modelId: model,
          createdAt: Date.now(),
          status: 'complete',
          telemetry: null,
          error: null,
        });
      }
    }
    current = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const heading = /^##\s+(You|User|Assistant)(?:\s+[—–-]\s+(.*?))?\s*$/i.exec(line);
    if (heading) {
      pushCurrent();
      const role = heading[1].toLowerCase() === 'assistant' ? 'assistant' : 'user';
      current = { role, meta: (heading[2] || '').trim(), lines: [] };
      continue;
    }
    if (current) current.lines.push(line);
  }
  pushCurrent();

  if (messages.length === 0) {
    throw new ImportError('No conversation turns were found in this Markdown file. Use headings like “## You” and “## Assistant”.');
  }

  return normalizeChat({
    id: createId('chat'),
    title,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    pinned: false,
    archived: false,
    folder,
    settings,
    messages,
  });
}

export { safeId, clone as cloneData };

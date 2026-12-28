/**
 * RomanChat application controller.
 *
 * Zero-build ES module entry point. Owns UI state, IndexedDB/localStorage
 * persistence, endpoint management, streaming chat generation, presets,
 * folders, import/export, keyboard shortcuts, and accessible dialogs.
 */

import {
  DEFAULT_TIMEOUT_MS,
  DEMO_BASE_URL,
  ENDPOINT_TEMPLATES,
  createId,
  isDemoEndpoint,
  normalizeBaseUrl,
  parseHeadersInput,
  probeEndpoint,
  performChatRequest,
  readResponseJson,
  extractNonStreamResult,
  diagnoseError,
  estimateTokens,
  ProviderError,
} from './providers.js';
import { readChatStream, createTokenBatcher, StreamError } from './stream.js';
import { escapeHtml, renderMarkdown, renderReasoning } from './render.js';
import {
  TOOL_LABELS,
  executeTool,
  getToolSchemas,
  normalizeToolSettings,
} from './tools.js';
import {
  initStorage,
  createMemoryBackend,
  DEFAULT_SETTINGS,
  createDefaultPresets,
  normalizeSettings,
  normalizePreset,
  normalizeChat,
  serializeExport,
  parseImportJSON,
  chatToMarkdown,
  parseChatMarkdown,
  cloneData,
} from './storage.js';

/* -------------------------------------------------------------------------- */
/* Constants & icons                                                          */
/* -------------------------------------------------------------------------- */

const UI_KEY = 'romanchat:ui:v1';
const SESSION_KEY_PREFIX = 'romanchat:key:';
const STREAM_IDLE_TIMEOUT_MS = 60_000;
const CONNECT_TIMEOUT_MS = DEFAULT_TIMEOUT_MS;
const FALLBACK_MODEL = 'atlas-8b';

const SUGGESTIONS = [
  "What's the weather in Rome? Include current conditions and a 3-day forecast.",
  'Generate a landscape image of a Roman temple at sunset.',
  'Compare REST vs GraphQL with a trade-off table and a practical recommendation.',
  'Search the web for the history of the Roman aqueducts.',
];

const MAX_AGENT_ROUNDS = 6;
const MAX_IMAGES_PER_MESSAGE = 4;
const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;

const ICONS = {
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M18 6 6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  'folder-plus': '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M12 11v6M9 14h6"/>',
  pin: '<path d="M12 17v5"/><path d="M9 3h6l-1 6 3 3v2H7v-2l3-3z"/>',
  archive: '<rect x="3" y="4" width="18" height="4" rx="1"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  sliders: '<path d="M4 6h10M18 6h2M4 12h2M10 12h10M4 18h10M18 18h2"/><circle cx="16" cy="6" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="16" cy="18" r="2"/>',
  send: '<path d="M12 19V5M6 11l6-6 6 6"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>',
  refresh: '<path d="M20 11a8 8 0 0 0-14.9-3M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.9 3M20 20v-4h-4"/>',
  rotate: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="m5 12 4.5 4.5L19 7"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4z"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9a5 5 0 0 1-5 5H6"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  download: '<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 21h16"/>',
  keyboard: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>',
  shield: '<path d="M12 3 4 6v6c0 4.4 3.4 8.2 8 9 4.6-.8 8-4.6 8-9V6z"/><path d="m9 12 2 2 4-4"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h6M11 16.5h6"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  'chevron-up': '<path d="m6 15 6-6 6 6"/>',
  'arrow-up': '<path d="M12 19V5M6 11l6-6 6 6"/>',
  'arrow-down': '<path d="M12 5v14M6 13l6 6 6-6"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 13.2 8.2-8.2M16 6l2 2M13 9l2 2"/>',
  'alert-triangle': '<path d="M10.3 3.9 2.5 17.4A2 2 0 0 0 4.2 20h15.6a2 2 0 0 0 1.7-2.6L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
  'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/>',
  'x-circle': '<circle cx="12" cy="12" r="9"/><path d="m15 9-6 6M9 9l6 6"/>',
  sparkles: '<path d="m12 3 1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/><path d="m5 15 .6 1.4L7 17l-1.4.6L5 19l-.6-1.4L3 17l1.4-.6z"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H8l-5 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  'book-open': '<path d="M2 5h6a4 4 0 0 1 4 4v11a3 3 0 0 0-3-3H2z"/><path d="M22 5h-6a4 4 0 0 0-4 4v11a3 3 0 0 1 3-3h7z"/>',
  code: '<path d="m8 6-6 6 6 6M16 6l6 6-6 6M14 4l-4 16"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16"/>',
  'file-text': '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h6"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  'eye-off': '<path d="M3 3l18 18"/><path d="M10.6 5.2A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.2M6.6 6.6C3.8 8.5 2 12 2 12s3.5 7 10 7a9.9 9.9 0 0 0 5.4-1.6"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M7 3v6h8V3M7 21v-7h10v7"/>',
  temple: '<path d="M3 8.5 12 3l9 5.5"/><path d="M5 8.5h14"/><path d="M6.5 11.5v6M10.2 11.5v6M13.8 11.5v6M17.5 11.5v6"/><path d="M4.5 20.5h15M3 22.5h18"/>',
  'check-square': '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m8 12 3 3 5-6"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 4.2 1.8c-.9.7-1.7 1.2-1.7 2.7M12 17h.01"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/>',
  paperclip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  wrench: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.1-2.1z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
  'cloud-sun': '<path d="M12 2v2M4.9 4.9l1.4 1.4M2 12h2M19 12h1"/><path d="M8 12a4 4 0 0 1 7.5-2"/><path d="M17 18H7a3 3 0 1 1 .7-5.9A5 5 0 0 1 17 14a2 2 0 0 1 0 4z"/>',
};

/* -------------------------------------------------------------------------- */
/* State & DOM references                                                     */
/* -------------------------------------------------------------------------- */

const state = {
  storage: null,
  endpoints: [],
  presets: [],
  chats: [],
  currentChatId: null,
  selection: null,
  status: new Map(),
  models: new Map(),
  probeSeq: new Map(),
  streaming: null,
  pendingImages: [],
  modal: null,
  stickToBottom: true,
  modelSearch: '',
  chatSearch: '',
  collapsedFolders: new Set(),
  saveTimers: new Map(),
  storageErrorShown: false,
  sessionKeyFallback: new Map(),
  ui: {
    theme: 'dark',
    sidebarCollapsed: false,
    sidebarOpen: false,
    drawerOpen: false,
    drawerTab: 'endpoints',
    currentChatId: null,
    selection: null,
    draftSettings: { ...DEFAULT_SETTINGS },
    folders: [],
    collapsedFolders: [],
    seeded: false,
    chatFilter: 'all',
    manualEndpointId: null,
    tools: { ...normalizeToolSettings({}) },
  },
};

const els = {};

function cacheEls() {
  const byId = (id) => document.getElementById(id);
  Object.assign(els, {
    app: byId('app'),
    sidebar: byId('sidebar'),
    sidebarOverlay: byId('sidebar-overlay'),
    drawerOverlay: byId('drawer-overlay'),
    brandHome: byId('brand-home'),
    sidebarCloseBtn: byId('sidebar-close-btn'),
    sidebarToggleBtn: byId('sidebar-toggle-btn'),
    newChatBtn: byId('new-chat-btn'),
    chatSearch: byId('chat-search'),
    chatSearchClear: byId('chat-search-clear'),
    filterRow: document.querySelector('.filter-row'),
    newFolderBtn: byId('new-folder-btn'),
    chatList: byId('chat-list'),
    themeToggle: byId('theme-toggle'),
    importBtn: byId('import-btn'),
    exportBtn: byId('export-btn'),
    shortcutsBtn: byId('shortcuts-btn'),
    importFile: byId('import-file'),
    storageNoteText: byId('storage-note-text'),
    storageNote: byId('storage-note'),
    chatTitle: byId('chat-title'),
    chatStateBadge: byId('chat-state-badge'),
    modelChip: byId('model-chip'),
    modelChipText: byId('model-chip-text'),
    regenerateBtn: byId('regenerate-btn'),
    chatMenuBtn: byId('chat-menu-btn'),
    chatMenu: byId('chat-menu'),
    chatMenuPinLabel: byId('chat-menu-pin-label'),
    chatMenuArchiveLabel: byId('chat-menu-archive-label'),
    drawerToggleBtn: byId('drawer-toggle-btn'),
    chatScroll: byId('chat-scroll'),
    welcome: byId('welcome'),
    welcomeStatus: byId('welcome-status'),
    welcomeAlert: byId('welcome-alert'),
    welcomeAddEndpoint: byId('welcome-add-endpoint'),
    welcomeOpenModels: byId('welcome-open-models'),
    welcomeTools: byId('welcome-tools'),
    welcomeShortcuts: byId('welcome-shortcuts'),
    suggestions: byId('suggestions'),
    messages: byId('messages'),
    jumpLatest: byId('jump-latest'),
    composerForm: byId('composer-form'),
    composerInput: byId('composer-input'),
    composerAttachments: byId('composer-attachments'),
    imageFileInput: byId('image-file-input'),
    attachImageBtn: byId('attach-image-btn'),
    composerModelBtn: byId('composer-model-btn'),
    composerModelText: byId('composer-model-text'),
    composerHint: byId('composer-hint'),
    stopBtn: byId('stop-btn'),
    sendBtn: byId('send-btn'),
    drawer: byId('drawer'),
    drawerCloseBtn: byId('drawer-close-btn'),
    drawerTabs: document.querySelector('.drawer-tabs'),
    tabEndpoints: byId('tab-endpoints'),
    tabModels: byId('tab-models'),
    tabParameters: byId('tab-parameters'),
    tabPresets: byId('tab-presets'),
    tabTools: byId('tab-tools'),
    panelEndpoints: byId('panel-endpoints'),
    panelModels: byId('panel-models'),
    panelParameters: byId('panel-parameters'),
    panelPresets: byId('panel-presets'),
    panelTools: byId('panel-tools'),
    tabCountEndpoints: byId('tab-count-endpoints'),
    tabCountModels: byId('tab-count-models'),
    tabCountPresets: byId('tab-count-presets'),
    addEndpointBtn: byId('add-endpoint-btn'),
    endpointsList: byId('endpoints-list'),
    refreshModelsBtn: byId('refresh-models-btn'),
    modelSearch: byId('model-search'),
    modelsList: byId('models-list'),
    manualModelForm: byId('manual-model-form'),
    manualEndpoint: byId('manual-endpoint'),
    manualModelId: byId('manual-model-id'),
    paramsScope: byId('params-scope'),
    paramsPresetSelect: byId('params-preset-select'),
    paramSystemPrompt: byId('param-system-prompt'),
    paramSystemCount: byId('param-system-count'),
    paramTemperature: byId('param-temperature'),
    paramTemperatureNum: byId('param-temperature-num'),
    paramTemperatureValue: byId('param-temperature-value'),
    paramTopP: byId('param-top-p'),
    paramTopPNum: byId('param-top-p-num'),
    paramTopPValue: byId('param-top-p-value'),
    paramMaxTokens: byId('param-max-tokens'),
    paramNumCtx: byId('param-num-ctx'),
    paramStream: byId('param-stream'),
    paramsSavePresetBtn: byId('params-save-preset-btn'),
    paramsResetBtn: byId('params-reset-btn'),
    addPresetBtn: byId('add-preset-btn'),
    presetsList: byId('presets-list'),
    toolsChatEnabled: byId('tools-chat-enabled'),
    toolWeatherEnabled: byId('tool-weather-enabled'),
    toolSearchEnabled: byId('tool-search-enabled'),
    toolBrowseEnabled: byId('tool-browse-enabled'),
    toolImageEnabled: byId('tool-image-enabled'),
    toolsSearchProvider: byId('tools-search-provider'),
    toolsSearxngField: byId('tools-searxng-field'),
    toolsSearxngUrl: byId('tools-searxng-url'),
    toolsReaderProxy: byId('tools-reader-proxy'),
    toolsImageEndpoint: byId('tools-image-endpoint'),
    toolsImageModel: byId('tools-image-model'),
    toolsImageHint: byId('tools-image-hint'),
    quickImageForm: byId('quick-image-form'),
    quickImagePrompt: byId('quick-image-prompt'),
    quickImageAspect: byId('quick-image-aspect'),
    quickImageBtn: byId('quick-image-btn'),
    securityLink1: byId('security-link-1'),
    securityLink2: byId('security-link-2'),
    modalRoot: byId('modal-root'),
    toasts: byId('toasts'),
    announcer: byId('sr-announcer'),
  });
}

/* -------------------------------------------------------------------------- */
/* Small helpers                                                              */
/* -------------------------------------------------------------------------- */

function icon(name, className = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="icon${className ? ` ${className}` : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    const name = el.dataset.icon;
    if (name) el.innerHTML = icon(name);
  });
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

function isMobile() {
  return window.matchMedia('(max-width: 960px)').matches;
}

function isMac() {
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
}

function modKeyLabel() {
  return isMac() ? '⌘' : 'Ctrl';
}

function clamp(value, min, max, fallback = min) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function truncate(text, max = 60) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function formatTime(timestamp) {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatRelativeTime(timestamp) {
  const date = new Date(timestamp);
  const diff = Date.now() - date.getTime();
  if (!Number.isFinite(diff) || diff < 0) return 'just now';
  const seconds = Math.floor(diff / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString([], { month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

function formatDuration(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  return `${seconds >= 10 ? seconds.toFixed(1) : seconds.toFixed(2)} s`;
}

function formatMs(ms) {
  if (ms == null || !Number.isFinite(ms)) return '—';
  return `${Math.round(ms)} ms`;
}

function formatContextLength(value) {
  if (!value) return '';
  if (value >= 1000) {
    const k = value / 1024;
    return `${k >= 100 ? Math.round(k) : k.toFixed(k >= 10 ? 0 : 1)}k ctx`;
  }
  return `${value} ctx`;
}

function formatBytes(bytes) {
  if (!bytes || !Number.isFinite(bytes)) return '';
  const gb = bytes / (1024 ** 3);
  if (gb >= 1) return `${gb.toFixed(1)} GB`;
  return `${Math.round(bytes / (1024 ** 2))} MB`;
}

function deriveTitle(text) {
  const cleaned = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' code ')
    .replace(/[#>*`~\[\]()]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? truncate(cleaned, 52) : 'New chat';
}

function deepClone(value) {
  return cloneData(value);
}

function announce(message) {
  if (!els.announcer) return;
  els.announcer.textContent = '';
  window.setTimeout(() => {
    els.announcer.textContent = message;
  }, 30);
}

function safeFilename(name, fallback = 'romanchat') {
  const cleaned = String(name || '')
    .replace(/[^\w.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function isTypingTarget(target) {
  return (
    target instanceof HTMLElement &&
    (target.tagName === 'INPUT' ||
      target.tagName === 'TEXTAREA' ||
      target.tagName === 'SELECT' ||
      target.isContentEditable)
  );
}

function findEndpoint(id) {
  return state.endpoints.find((endpoint) => endpoint.id === id) || null;
}

function findChat(id) {
  return state.chats.find((chat) => chat.id === id) || null;
}

function currentChat() {
  return findChat(state.currentChatId);
}

function currentSettings() {
  const chat = currentChat();
  return chat ? chat.settings : state.ui.draftSettings;
}

const STARTER_PRESET_ORDER = ['preset-balanced', 'preset-coder', 'preset-writer', 'preset-analyst'];

function sortPresets() {
  state.presets.sort((a, b) => {
    const ai = STARTER_PRESET_ORDER.indexOf(a.id);
    const bi = STARTER_PRESET_ORDER.indexOf(b.id);
    if (ai !== -1 || bi !== -1) return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
    return (a.createdAt || 0) - (b.createdAt || 0);
  });
}

/* -------------------------------------------------------------------------- */
/* Toasts                                                                     */
/* -------------------------------------------------------------------------- */

function toast(message, { type = 'info', title = '', duration = 3800 } = {}) {
  if (!els.toasts) return;
  const iconName =
    type === 'success' ? 'check-circle' : type === 'error' ? 'x-circle' : type === 'warning' ? 'alert-triangle' : 'info';
  const node = document.createElement('div');
  node.className = `toast toast-${type}`;
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const iconWrap = document.createElement('span');
  iconWrap.className = 'toast-icon';
  iconWrap.innerHTML = icon(iconName);

  const body = document.createElement('div');
  body.className = 'toast-body';
  if (title) {
    const strong = document.createElement('strong');
    strong.className = 'toast-title';
    strong.textContent = title;
    body.appendChild(strong);
  }
  const messageNode = document.createElement('span');
  messageNode.className = 'toast-message';
  messageNode.textContent = message;
  body.appendChild(messageNode);

  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast-close';
  close.setAttribute('aria-label', 'Dismiss notification');
  close.innerHTML = icon('x');

  node.append(iconWrap, body, close);
  els.toasts.appendChild(node);
  while (els.toasts.children.length > 4) els.toasts.firstElementChild.remove();

  let timer = null;
  const remove = () => {
    if (timer) window.clearTimeout(timer);
    node.classList.add('is-leaving');
    window.setTimeout(() => node.remove(), 190);
  };
  close.addEventListener('click', remove);
  timer = window.setTimeout(remove, Math.max(1500, duration));
  node.addEventListener('mouseenter', () => {
    if (timer) window.clearTimeout(timer);
    timer = null;
  });
  node.addEventListener('mouseleave', () => {
    if (!node.isConnected) return;
    timer = window.setTimeout(remove, 1800);
  });
}

/* -------------------------------------------------------------------------- */
/* Preferences & session keys                                                 */
/* -------------------------------------------------------------------------- */

function loadPrefs() {
  const defaults = {
    theme: 'dark',
    sidebarCollapsed: false,
    currentChatId: null,
    selection: null,
    draftSettings: { ...DEFAULT_SETTINGS },
    folders: [],
    collapsedFolders: [],
    seeded: false,
    drawerTab: 'endpoints',
    chatFilter: 'all',
    manualEndpointId: null,
    tools: { ...normalizeToolSettings({}) },
  };
  let raw = null;
  try {
    raw = JSON.parse(window.localStorage.getItem(UI_KEY) || 'null');
  } catch {
    raw = null;
  }
  if (!raw || typeof raw !== 'object') return defaults;

  const selection =
    raw.selection &&
    typeof raw.selection === 'object' &&
    typeof raw.selection.endpointId === 'string' &&
    typeof raw.selection.modelId === 'string'
      ? { endpointId: raw.selection.endpointId, modelId: raw.selection.modelId, manual: Boolean(raw.selection.manual) }
      : null;

  return {
    theme: raw.theme === 'light' ? 'light' : 'dark',
    sidebarCollapsed: Boolean(raw.sidebarCollapsed),
    currentChatId: typeof raw.currentChatId === 'string' ? raw.currentChatId : null,
    selection,
    draftSettings: normalizeSettings(raw.draftSettings),
    folders: Array.isArray(raw.folders)
      ? [...new Set(raw.folders.filter((f) => typeof f === 'string').map((f) => f.trim().slice(0, 80)).filter(Boolean))]
      : [],
    collapsedFolders: Array.isArray(raw.collapsedFolders)
      ? raw.collapsedFolders.filter((f) => typeof f === 'string')
      : [],
    seeded: Boolean(raw.seeded),
    drawerTab: ['endpoints', 'models', 'parameters', 'presets', 'tools'].includes(raw.drawerTab) ? raw.drawerTab : 'endpoints',
    chatFilter: ['all', 'pinned', 'archived'].includes(raw.chatFilter) ? raw.chatFilter : 'all',
    manualEndpointId: typeof raw.manualEndpointId === 'string' ? raw.manualEndpointId : null,
    tools: normalizeToolSettings(raw.tools),
  };
}

function savePrefs() {
  try {
    window.localStorage.setItem(
      UI_KEY,
      JSON.stringify({
        theme: state.ui.theme,
        sidebarCollapsed: state.ui.sidebarCollapsed,
        currentChatId: state.ui.currentChatId,
        selection: state.ui.selection,
        draftSettings: state.ui.draftSettings,
        folders: state.ui.folders,
        collapsedFolders: state.ui.collapsedFolders,
        seeded: state.ui.seeded,
        drawerTab: state.ui.drawerTab,
        chatFilter: state.ui.chatFilter,
        manualEndpointId: state.ui.manualEndpointId,
        tools: state.ui.tools,
      }),
    );
  } catch {
    /* Preferences are best-effort; the app still works in memory. */
  }
}

function readSessionKey(id) {
  try {
    return window.sessionStorage.getItem(SESSION_KEY_PREFIX + id) || '';
  } catch {
    return state.sessionKeyFallback.get(id) || '';
  }
}

function writeSessionKey(id, key) {
  state.sessionKeyFallback.set(id, key);
  try {
    if (key) window.sessionStorage.setItem(SESSION_KEY_PREFIX + id, key);
    else window.sessionStorage.removeItem(SESSION_KEY_PREFIX + id);
  } catch {
    /* fall back to memory */
  }
}

function removeSessionKey(id) {
  state.sessionKeyFallback.delete(id);
  try {
    window.sessionStorage.removeItem(SESSION_KEY_PREFIX + id);
  } catch {
    /* ignore */
  }
}

function setSelection(selection) {
  state.selection = selection;
  state.ui.selection = selection;
  savePrefs();
}

function setCurrentChatId(id) {
  state.currentChatId = id;
  state.ui.currentChatId = id;
  savePrefs();
}

/* -------------------------------------------------------------------------- */
/* Theme                                                                      */
/* -------------------------------------------------------------------------- */

function applyTheme() {
  const theme = state.ui.theme === 'light' ? 'light' : 'dark';
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#f4f0e9' : '#0e0f11');
  if (els.themeToggle) {
    const target = theme === 'dark' ? 'light' : 'dark';
    els.themeToggle.innerHTML = `${icon(theme === 'dark' ? 'sun' : 'moon')}<span>Theme</span>`;
    els.themeToggle.setAttribute('aria-label', `Switch to ${target} theme`);
    els.themeToggle.title = `Switch to ${target} theme`;
  }
}

function toggleTheme() {
  state.ui.theme = state.ui.theme === 'dark' ? 'light' : 'dark';
  savePrefs();
  applyTheme();
  announce(`Switched to ${state.ui.theme} theme`);
}

/* -------------------------------------------------------------------------- */
/* Workspace loading & endpoints persistence                                  */
/* -------------------------------------------------------------------------- */

function createStarterEndpoints() {
  const now = Date.now();
  return [
    {
      id: 'ep_demo',
      name: 'Demo · Offline',
      kind: 'openai',
      baseUrl: DEMO_BASE_URL,
      apiKey: '',
      keyStorage: 'session',
      defaultHeaders: {},
      enabled: true,
      order: 0,
      createdAt: now,
    },
    {
      id: 'ep_local_ollama',
      name: 'Local Ollama',
      kind: 'ollama',
      baseUrl: 'http://localhost:11434',
      apiKey: '',
      keyStorage: 'session',
      defaultHeaders: {},
      enabled: false,
      order: 1,
      createdAt: now + 1,
    },
  ];
}

function normalizeHeaders(raw) {
  const headers = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return headers;
  for (const [name, value] of Object.entries(raw)) {
    if (typeof name === 'string' && ['string', 'number', 'boolean'].includes(typeof value)) {
      headers[name] = String(value);
    }
  }
  return headers;
}

function hydrateEndpoint(raw, index) {
  const id = typeof raw?.id === 'string' && raw.id ? raw.id : createId('ep');
  const keyStorage = raw?.keyStorage === 'local' || (raw?.keyStorage == null && raw?.apiKey) ? 'local' : 'session';
  const apiKey = keyStorage === 'session' ? readSessionKey(id) : typeof raw?.apiKey === 'string' ? raw.apiKey : '';
  return {
    id,
    name: String(raw?.name || 'Unnamed endpoint').trim().slice(0, 80) || 'Unnamed endpoint',
    kind: raw?.kind === 'ollama' ? 'ollama' : 'openai',
    baseUrl: String(raw?.baseUrl || '').trim(),
    apiKey,
    keyStorage,
    defaultHeaders: normalizeHeaders(raw?.defaultHeaders),
    enabled: raw?.enabled !== false,
    order: Number.isFinite(Number(raw?.order)) ? Number(raw.order) : index,
    createdAt: Number.isFinite(Number(raw?.createdAt)) ? Number(raw.createdAt) : Date.now(),
  };
}

function sortEndpoints() {
  state.endpoints.sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.createdAt ?? 0) - (b.createdAt ?? 0));
  state.endpoints.forEach((endpoint, index) => {
    endpoint.order = index;
  });
}

async function persistEndpointRecord(endpoint) {
  const record = {
    ...endpoint,
    defaultHeaders: { ...(endpoint.defaultHeaders || {}) },
  };
  if (endpoint.keyStorage === 'session') {
    if (endpoint.apiKey) writeSessionKey(endpoint.id, endpoint.apiKey);
    else removeSessionKey(endpoint.id);
    record.apiKey = '';
  } else {
    removeSessionKey(endpoint.id);
    record.apiKey = endpoint.apiKey || '';
  }
  await state.storage.put('endpoints', record);
}

async function loadWorkspace() {
  try {
    state.storage = await initStorage();
  } catch {
    state.storage = createMemoryBackend();
  }

  const readAll = async () => {
    const [rawChats, rawPresets, rawEndpoints] = await Promise.all([
      state.storage.getAll('chats'),
      state.storage.getAll('presets'),
      state.storage.getAll('endpoints'),
    ]);
    return { rawChats, rawPresets, rawEndpoints };
  };

  let data;
  try {
    data = await readAll();
  } catch {
    state.storage = createMemoryBackend();
    data = { rawChats: [], rawPresets: [], rawEndpoints: [] };
    toast('Browser storage was unavailable — running in memory only. Chats will not persist after reload.', {
      type: 'warning',
      title: 'Ephemeral session',
      duration: 6500,
    });
  }

  const { rawChats, rawPresets, rawEndpoints } = data;
  state.chats = rawChats.map((chat, index) => normalizeChat(chat, { index })).filter(Boolean);
  state.presets = rawPresets.map((preset, index) => normalizePreset(preset, { index })).filter(Boolean);
  sortPresets();

  let needsSeed = !state.ui.seeded;
  if (needsSeed) {
    if (rawPresets.length === 0) {
      state.presets = createDefaultPresets();
      await Promise.all(state.presets.map((preset) => state.storage.put('presets', preset)));
    }
    if (rawEndpoints.length === 0) {
      state.endpoints = createStarterEndpoints();
      for (const endpoint of state.endpoints) {
        try {
          await persistEndpointRecord(endpoint);
        } catch {
          /* memory storage or quota errors surface elsewhere */
        }
      }
    } else {
      state.endpoints = rawEndpoints.map((endpoint, index) => hydrateEndpoint(endpoint, index));
    }
    state.ui.seeded = true;
    savePrefs();
  } else {
    state.endpoints = rawEndpoints.map((endpoint, index) => hydrateEndpoint(endpoint, index));
  }

  sortEndpoints();

  // Current chat restoration
  if (state.ui.currentChatId && findChat(state.ui.currentChatId)) {
    state.currentChatId = state.ui.currentChatId;
  } else {
    state.currentChatId = null;
    state.ui.currentChatId = null;
    savePrefs();
  }

  // Selection restoration (validated later once models are known)
  if (state.ui.selection) {
    state.selection = { ...state.ui.selection };
  }

  // Restore draft settings + preset references
  state.ui.draftSettings = normalizeSettings(state.ui.draftSettings);
  const presetIds = new Set(state.presets.map((preset) => preset.id));
  if (state.ui.draftSettings.presetId && !presetIds.has(state.ui.draftSettings.presetId)) {
    state.ui.draftSettings.presetId = null;
  }
  for (const chat of state.chats) {
    if (chat.settings.presetId && !presetIds.has(chat.settings.presetId)) {
      chat.settings.presetId = null;
      queueChatSave(chat, 50);
    }
  }

  syncFolders();
  updateStorageNote();
}

function updateStorageNote() {
  const kind = state.storage?.kind || 'memory';
  const text =
    kind === 'indexeddb'
      ? 'Local-first · IndexedDB'
      : kind === 'localstorage'
        ? 'Local-first · localStorage fallback'
        : 'Ephemeral · memory only';
  if (els.storageNoteText) els.storageNoteText.textContent = text;
  if (els.storageNote) {
    els.storageNote.title =
      kind === 'indexeddb'
        ? 'Chats, presets, and saved endpoint configs are stored in this browser with IndexedDB.'
        : kind === 'localstorage'
          ? 'IndexedDB was unavailable, so RomanChat fell back to localStorage.'
          : 'Browser storage is blocked. Everything lasts until this tab is closed.';
    els.storageNote.classList.toggle('is-warning', kind === 'memory');
  }
}

function syncFolders() {
  const merged = [];
  const seen = new Set();
  const add = (folder) => {
    const value = String(folder || '').trim().slice(0, 80);
    if (!value || seen.has(value)) return;
    seen.add(value);
    merged.push(value);
  };
  for (const folder of state.ui.folders) add(folder);
  for (const chat of state.chats) add(chat.folder);
  state.ui.folders = merged;
  const collapsed = new Set((state.ui.collapsedFolders || []).filter((folder) => seen.has(folder)));
  state.collapsedFolders = collapsed;
  state.ui.collapsedFolders = [...collapsed];
  savePrefs();
}

/* -------------------------------------------------------------------------- */
/* Chat persistence                                                           */
/* -------------------------------------------------------------------------- */

async function saveChatRecord(chat) {
  if (!chat || !state.chats.includes(chat)) return;
  try {
    await state.storage.put('chats', chat);
  } catch (error) {
    if (!state.storageErrorShown) {
      state.storageErrorShown = true;
      toast('Could not save this chat to browser storage. Your changes are still in this tab.', {
        type: 'error',
        title: 'Storage error',
        message: error?.message || '',
        duration: 6000,
      });
    }
  }
}

function queueChatSave(chat, delay = 350) {
  if (!chat) return;
  const existing = state.saveTimers.get(chat.id);
  if (existing) window.clearTimeout(existing);
  const timer = window.setTimeout(() => {
    state.saveTimers.delete(chat.id);
    saveChatRecord(chat);
  }, delay);
  state.saveTimers.set(chat.id, timer);
}

async function flushChatSave(chat) {
  if (!chat) return;
  const existing = state.saveTimers.get(chat.id);
  if (existing) {
    window.clearTimeout(existing);
    state.saveTimers.delete(chat.id);
  }
  await saveChatRecord(chat);
}

function scheduleStreamingSave(chat) {
  if (!chat || state.saveTimers.has(chat.id)) return;
  const timer = window.setTimeout(() => {
    state.saveTimers.delete(chat.id);
    saveChatRecord(chat);
  }, 800);
  state.saveTimers.set(chat.id, timer);
}

/* -------------------------------------------------------------------------- */
/* Endpoint probing & selection                                               */
/* -------------------------------------------------------------------------- */

function getSelectedEndpoint() {
  if (!state.selection) return null;
  const endpoint = findEndpoint(state.selection.endpointId);
  return endpoint && endpoint.enabled ? endpoint : null;
}

function getAggregatedModels() {
  const list = [];
  for (const endpoint of state.endpoints) {
    if (!endpoint.enabled) continue;
    for (const model of state.models.get(endpoint.id) || []) {
      list.push({ ...model, endpointId: endpoint.id, endpointName: endpoint.name, endpointKind: endpoint.kind, isDemo: isDemoEndpoint(endpoint) });
    }
  }
  return list;
}

function ensureSelection() {
  let selection = state.selection ? { ...state.selection } : null;
  const selectedEndpoint = selection ? state.endpoints.find((endpoint) => endpoint.id === selection.endpointId && endpoint.enabled) : null;
  if (!selectedEndpoint) selection = null;

  if (selection && !selection.manual) {
    const models = state.models.get(selection.endpointId) || [];
    const loading = Boolean(state.status.get(selection.endpointId)?.loading);
    if (!models.some((model) => model.id === selection.modelId) && !loading) {
      selection = null;
    }
  }

  if (!selection) {
    for (const endpoint of state.endpoints) {
      if (!endpoint.enabled) continue;
      const models = state.models.get(endpoint.id) || [];
      if (models.length) {
        const preferred = isDemoEndpoint(endpoint) ? models.find((model) => model.id === FALLBACK_MODEL) : null;
        selection = { endpointId: endpoint.id, modelId: (preferred || models[0]).id, manual: false };
        break;
      }
    }
  }

  const changed =
    (selection?.endpointId || null) !== (state.selection?.endpointId || null) ||
    (selection?.modelId || null) !== (state.selection?.modelId || null) ||
    Boolean(selection?.manual) !== Boolean(state.selection?.manual);
  if (changed) setSelection(selection);
  return selection;
}

async function refreshEndpoint(endpointId, { announceResult = false } = {}) {
  const endpoint = findEndpoint(endpointId);
  if (!endpoint) return null;

  const token = (state.probeSeq.get(endpointId) || 0) + 1;
  state.probeSeq.set(endpointId, token);

  if (!endpoint.enabled) {
    state.status.set(endpointId, { loading: false, ok: null, latencyMs: null, error: null, checkedAt: null });
    ensureSelection();
    renderEndpointsList();
    renderModelsPanel();
    renderTopbar();
    renderWelcome();
    updateComposerState();
    return null;
  }

  const previous = state.status.get(endpointId);
  state.status.set(endpointId, {
    loading: true,
    ok: previous?.ok ?? null,
    latencyMs: previous?.latencyMs ?? null,
    error: null,
    checkedAt: previous?.checkedAt ?? null,
  });
  renderEndpointsList();
  renderModelsPanel();
  renderTopbar();
  renderWelcome();
  updateComposerState();

  let result;
  try {
    result = await probeEndpoint(endpoint, { timeoutMs: CONNECT_TIMEOUT_MS });
  } catch (error) {
    result = {
      ok: false,
      latencyMs: 0,
      models: [],
      modelCount: 0,
      checkedAt: Date.now(),
      diagnostic: diagnoseError(error, endpoint, { phase: 'models' }),
    };
  }

  if (state.probeSeq.get(endpointId) !== token) return result;
  const stillThere = findEndpoint(endpointId);
  if (!stillThere || !stillThere.enabled) return result;

  if (result.ok) {
    state.models.set(endpointId, result.models || []);
    state.status.set(endpointId, {
      loading: false,
      ok: true,
      latencyMs: result.latencyMs,
      error: null,
      checkedAt: result.checkedAt,
      demo: Boolean(result.demo),
    });
  } else {
    state.models.set(endpointId, []);
    state.status.set(endpointId, {
      loading: false,
      ok: false,
      latencyMs: result.latencyMs,
      error: result.diagnostic || null,
      checkedAt: result.checkedAt,
    });
  }

  ensureSelection();
  renderEndpointsList();
  renderModelsPanel();
  renderTopbar();
  renderWelcome();
  updateComposerState();

  if (announceResult) {
    if (result.ok) {
      toast(`${result.latencyMs} ms · ${result.modelCount} model${result.modelCount === 1 ? '' : 's'}`, {
        type: 'success',
        title: `Connected to ${endpoint.name}`,
      });
    } else {
      toast(result.diagnostic?.message || 'The endpoint could not be reached.', {
        type: 'error',
        title: result.diagnostic?.title || 'Connection failed',
        duration: 5500,
      });
    }
  }
  return result;
}

async function refreshAllModels({ announceResult = false } = {}) {
  const enabled = state.endpoints.filter((endpoint) => endpoint.enabled);
  if (enabled.length === 0) {
    if (announceResult) toast('Add or enable an endpoint first.', { type: 'warning', title: 'No enabled endpoints' });
    ensureSelection();
    renderEndpointsList();
    renderModelsPanel();
    renderTopbar();
    renderWelcome();
    updateComposerState();
    return;
  }

  els.refreshModelsBtn.classList.add('is-spinning');
  await Promise.all(enabled.map((endpoint) => refreshEndpoint(endpoint.id)));
  els.refreshModelsBtn.classList.remove('is-spinning');

  if (announceResult) {
    const online = enabled.filter((endpoint) => state.status.get(endpoint.id)?.ok).length;
    const failed = enabled.length - online;
    if (failed === 0) {
      toast(`Refreshed ${online} endpoint${online === 1 ? '' : 's'} · ${getAggregatedModels().length} models`, {
        type: 'success',
        title: 'Model list updated',
      });
    } else {
      toast(`${online} online, ${failed} failed. Open Endpoints for diagnostics.`, {
        type: 'warning',
        title: 'Some endpoints need attention',
        duration: 5000,
      });
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Sidebar rendering                                                          */
/* -------------------------------------------------------------------------- */

function chatItemHTML(chat) {
  const active = chat.id === state.currentChatId;
  const title = escapeHtml(chat.title || 'Untitled chat');
  const count = chat.messages.length;
  const meta = `${escapeHtml(formatRelativeTime(chat.updatedAt))} · ${count} message${count === 1 ? '' : 's'}${chat.archived ? ' · Archived' : ''}`;
  const pinLabel = `${chat.pinned ? 'Unpin' : 'Pin'} ${chat.title || 'chat'}`;
  const archiveLabel = `${chat.archived ? 'Unarchive' : 'Archive'} ${chat.title || 'chat'}`;
  return `<div class="chat-item${active ? ' is-active' : ''}" data-chat-id="${escapeHtml(chat.id)}">
    <button type="button" class="chat-open" data-action="open-chat" data-chat-id="${escapeHtml(chat.id)}" title="${title}">
      <span class="chat-item-title">${chat.pinned ? icon('pin', 'icon-sm') : ''}<span class="chat-item-title-text">${title}</span></span>
      <span class="chat-item-meta">${meta}</span>
    </button>
    <div class="chat-item-actions">
      <button type="button" class="chat-action${chat.pinned ? ' is-on' : ''}" data-action="toggle-pin" data-chat-id="${escapeHtml(chat.id)}" aria-label="${escapeHtml(pinLabel)}" aria-pressed="${chat.pinned}" title="${escapeHtml(pinLabel)}">${icon('pin')}</button>
      <button type="button" class="chat-action${chat.archived ? ' is-on' : ''}" data-action="toggle-archive" data-chat-id="${escapeHtml(chat.id)}" aria-label="${escapeHtml(archiveLabel)}" aria-pressed="${chat.archived}" title="${escapeHtml(archiveLabel)}">${icon('archive')}</button>
    </div>
  </div>`;
}

function navSectionHTML(title, items, { iconName = null, folder = null } = {}) {
  const collapsible = folder !== null;
  const collapsed = collapsible && state.collapsedFolders.has(folder);
  const count = `<span class="section-count">${items.length}</span>`;
  let head;
  if (collapsible) {
    head = `<button type="button" class="nav-section-head" data-action="toggle-folder" data-folder="${escapeHtml(folder)}" aria-expanded="${!collapsed}">
      ${icon('chevron-down', 'section-chevron')}${icon('folder')}<span class="section-name">${escapeHtml(folder)}</span>${count}
    </button>`;
  } else {
    head = `<div class="nav-section-head">${iconName ? icon(iconName) : ''}<span class="section-name">${escapeHtml(title)}</span>${count}</div>`;
  }
  let body = '';
  if (!collapsed) {
    if (items.length) {
      body = `<div class="nav-section-items">${items.map(chatItemHTML).join('')}</div>`;
    } else if (folder !== null) {
      const chatsInFolder = state.chats.filter((chat) => chat.folder === folder);
      if (chatsInFolder.length > 0 && chatsInFolder.every((chat) => chat.pinned && !chat.archived)) {
        body = '<p class="folder-empty">Pinned chats in this folder appear above.</p>';
      } else if (chatsInFolder.length === 0) {
        body = `<p class="folder-empty">Empty folder — move a chat here from its menu. <button type="button" class="link-btn folder-remove-btn" data-action="remove-folder" data-folder="${escapeHtml(folder)}">Remove</button></p>`;
      } else {
        body = '<p class="folder-empty">No active chats here right now.</p>';
      }
    }
  }
  return `<section class="nav-section${collapsed ? ' is-collapsed' : ''}">${head}${body}</section>`;
}

function chatListEmptyHTML(title, text) {
  return `<div class="chat-list-empty">${icon('message')}<div><strong>${escapeHtml(title)}</strong><br>${escapeHtml(text)}</div></div>`;
}

function renderSidebar() {
  if (!els.chatList) return;
  const filter = state.ui.chatFilter;
  const query = state.chatSearch.trim();
  const lowerQuery = query.toLowerCase();

  const nonArchived = state.chats.filter((chat) => !chat.archived);
  const archived = state.chats.filter((chat) => chat.archived);
  const pinnedActive = nonArchived.filter((chat) => chat.pinned);
  const counts = {
    all: nonArchived.length,
    pinned: pinnedActive.length,
    archived: archived.length,
  };

  els.filterRow.querySelectorAll('.filter-chip').forEach((chip) => {
    const key = chip.dataset.filter;
    chip.setAttribute('aria-pressed', String(key === filter));
    const countEl = chip.querySelector('[data-count]');
    if (countEl) countEl.textContent = String(counts[key] ?? 0);
  });
  els.chatSearchClear.hidden = !query;

  const matches = (chat) =>
    !lowerQuery ||
    chat.title.toLowerCase().includes(lowerQuery) ||
    chat.messages.some((message) => String(message.content || '').toLowerCase().includes(lowerQuery));
  const byUpdated = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0);
  let html = '';

  if (query) {
    let list = state.chats.filter(matches);
    if (filter === 'archived') list = list.filter((chat) => chat.archived);
    else if (filter === 'pinned') list = list.filter((chat) => chat.pinned && !chat.archived);
    else list = list.filter((chat) => !chat.archived);
    list.sort(byUpdated);
    html = list.length
      ? navSectionHTML('Results', list, { iconName: 'search' })
      : chatListEmptyHTML('No matches', `No conversations match “${query}”.`);
  } else if (filter === 'archived') {
    const list = [...archived].sort(byUpdated);
    html = list.length
      ? navSectionHTML('Archived', list, { iconName: 'archive' })
      : chatListEmptyHTML('Nothing archived', 'Archived chats stay out of the way until you need them.');
  } else if (filter === 'pinned') {
    const list = [...pinnedActive].sort(byUpdated);
    html = list.length
      ? navSectionHTML('Pinned', list, { iconName: 'pin' })
      : chatListEmptyHTML('No pinned chats', 'Pin a conversation to keep it at the top of your library.');
  } else {
    const sections = [];
    if (pinnedActive.length) {
      sections.push(navSectionHTML('Pinned', [...pinnedActive].sort(byUpdated), { iconName: 'pin' }));
    }
    const folders = [...new Set([...state.ui.folders, ...state.chats.map((chat) => chat.folder).filter(Boolean)])];
    let visibleChats = pinnedActive.length;
    for (const folder of folders) {
      const items = nonArchived.filter((chat) => !chat.pinned && chat.folder === folder).sort(byUpdated);
      visibleChats += items.length;
      sections.push(navSectionHTML(folder, items, { folder }));
    }
    const unfiled = nonArchived.filter((chat) => !chat.pinned && !chat.folder).sort(byUpdated);
    visibleChats += unfiled.length;
    if (unfiled.length) {
      sections.push(navSectionHTML(folders.length ? 'Unfiled' : 'Recent', unfiled, { iconName: 'message' }));
    }
    if (visibleChats === 0) {
      sections.push(chatListEmptyHTML('No conversations yet', 'Start a new chat or try one of the suggestions on the welcome screen.'));
    }
    html = sections.join('');
  }

  els.chatList.innerHTML = html;
}

/* -------------------------------------------------------------------------- */
/* Welcome & topbar rendering                                                 */
/* -------------------------------------------------------------------------- */

function renderWelcome() {
  if (!els.welcomeStatus) return;
  const endpoint = getSelectedEndpoint();
  const enabled = state.endpoints.filter((item) => item.enabled);
  let statusHtml = '';
  let alertHtml = '';

  if (endpoint && state.selection) {
    const demo = isDemoEndpoint(endpoint);
    statusHtml = `<span class="welcome-status-chip">
      <span class="model-chip-dot${demo ? ' is-demo' : ''}" aria-hidden="true"></span>
      <span>Ready on <strong>${escapeHtml(endpoint.name)}</strong></span>
      <span class="model-chip-sep" aria-hidden="true">·</span>
      <span><strong>${escapeHtml(state.selection.modelId)}</strong></span>
    </span>`;
  } else if (enabled.length === 0) {
    statusHtml = `<span class="welcome-status-chip"><span class="model-chip-dot is-empty" aria-hidden="true"></span><span>No endpoints enabled</span></span>`;
    alertHtml = `<span>${icon('alert-triangle')} Add an endpoint to start chatting, or enable the built-in offline demo.</span>
      <button type="button" class="btn btn-sm btn-primary" data-welcome-action="add-endpoint">Add endpoint</button>
      <button type="button" class="btn btn-sm" data-welcome-action="add-demo">Use offline demo</button>`;
  } else {
    const loading = enabled.some((item) => state.status.get(item.id)?.loading);
    const anyModels = enabled.some((item) => (state.models.get(item.id) || []).length > 0);
    if (loading) {
      statusHtml = `<span class="welcome-status-chip"><span class="model-chip-dot is-demo" aria-hidden="true"></span><span>Discovering models from ${enabled.length} endpoint${enabled.length === 1 ? '' : 's'}…</span></span>`;
    } else if (anyModels) {
      statusHtml = `<span class="welcome-status-chip"><span class="model-chip-dot is-empty" aria-hidden="true"></span><span>Models are available — pick one to begin.</span></span>`;
    } else {
      statusHtml = `<span class="welcome-status-chip"><span class="model-chip-dot is-empty" aria-hidden="true"></span><span>No models discovered yet</span></span>`;
      alertHtml = `<span>${icon('alert-triangle')} None of your enabled endpoints returned models. Check their status, or enter a model ID manually.</span>
        <button type="button" class="btn btn-sm btn-primary" data-welcome-action="open-models">Open model picker</button>
        <button type="button" class="btn btn-sm" data-welcome-action="retry-models">Retry</button>`;
    }
  }

  els.welcomeStatus.innerHTML = statusHtml;
  els.welcomeAlert.hidden = !alertHtml;
  els.welcomeAlert.innerHTML = alertHtml;
}

function renderModelChip() {
  const endpoint = getSelectedEndpoint();
  const dots = [els.modelChip?.querySelector('.model-chip-dot'), els.composerModelBtn?.querySelector('.model-chip-dot')].filter(Boolean);
  if (!endpoint || !state.selection) {
    els.modelChip.classList.add('is-empty');
    els.modelChipText.innerHTML = '<span class="model-chip-model">Choose model</span>';
    els.modelChip.setAttribute('aria-label', 'Choose a model');
    els.composerModelText.textContent = 'Choose model';
    els.composerModelBtn.title = 'Choose a model';
    dots.forEach((dot) => {
      dot.classList.remove('is-demo');
      dot.classList.add('is-empty');
    });
    return;
  }
  const demo = isDemoEndpoint(endpoint);
  els.modelChip.classList.remove('is-empty');
  els.modelChipText.innerHTML = `<span class="model-chip-endpoint">${escapeHtml(endpoint.name)}</span><span class="model-chip-sep" aria-hidden="true">·</span><span class="model-chip-model">${escapeHtml(state.selection.modelId)}</span>`;
  els.modelChip.setAttribute('aria-label', `Change model. Current: ${endpoint.name} · ${state.selection.modelId}`);
  els.composerModelText.textContent = state.selection.modelId;
  els.composerModelBtn.title = `Current model: ${endpoint.name} · ${state.selection.modelId} — click to change`;
  dots.forEach((dot) => {
    dot.classList.remove('is-empty');
    dot.classList.toggle('is-demo', demo);
  });
}

function canRegenerate() {
  const chat = currentChat();
  if (!chat || state.streaming) return false;
  const last = chat.messages[chat.messages.length - 1];
  return Boolean(last && last.role === 'assistant');
}

function renderTopbar() {
  const chat = currentChat();
  els.chatTitle.textContent = chat ? chat.title : 'New conversation';
  els.chatStateBadge.hidden = !(chat && chat.archived);
  document.title = chat ? `${chat.title} · RomanChat` : 'RomanChat — Multi-endpoint AI chat';
  els.chatMenuBtn.disabled = !chat;
  els.regenerateBtn.disabled = !canRegenerate();
  els.chatMenuPinLabel.textContent = chat?.pinned ? 'Unpin chat' : 'Pin chat';
  els.chatMenuArchiveLabel.textContent = chat?.archived ? 'Unarchive chat' : 'Archive chat';
  renderModelChip();
}

/* -------------------------------------------------------------------------- */
/* Conversation rendering                                                     */
/* -------------------------------------------------------------------------- */

function contextBarHTML(chat) {
  const prompt = String(chat.settings.systemPrompt || '').trim();
  if (!prompt) return '';
  const preset = state.presets.find((item) => item.id === chat.settings.presetId);
  const label = preset ? `Preset · ${preset.name}` : 'System prompt';
  return `<div class="context-bar">
    <span class="context-label">${icon('sparkles')}<span>${escapeHtml(label)}</span></span>
    <span class="context-text">${escapeHtml(prompt)}</span>
    <button type="button" class="context-edit" data-action="open-params">Edit</button>
  </div>`;
}

function diagnosticHTML(error) {
  if (!error) return '';
  const actions = Array.isArray(error.actions) ? error.actions : [];
  return `<div class="diagnostic" role="alert">
    <div class="diagnostic-head">${icon('alert-triangle')}<span>${escapeHtml(error.title || 'Request failed')}</span></div>
    ${error.message ? `<p>${escapeHtml(error.message)}</p>` : ''}
    ${error.detail ? `<div class="diagnostic-detail">${escapeHtml(error.detail)}</div>` : ''}
    ${actions.length ? `<ul class="diagnostic-actions">${actions.map((action) => `<li>${escapeHtml(action)}</li>`).join('')}</ul>` : ''}
  </div>`;
}

function telemetryHTML(message) {
  const t = message.telemetry;
  const streaming = message.status === 'streaming';
  const endpointName = message.endpointName || 'endpoint';
  const modelId = message.modelId || 'unknown';
  let html = `<div class="telemetry"><span class="telemetry-model"><span class="status-dot${streaming ? ' is-testing' : ' is-online'}" aria-hidden="true"></span>${escapeHtml(endpointName)} · <strong>${escapeHtml(modelId)}</strong></span>`;
  if (t) {
    const ttftText = t.ttftMs != null ? formatMs(t.ttftMs) : '—';
    const tpsHtml =
      t.tokensPerSec != null
        ? `${t.estimated ? '<span class="telemetry-est">~</span>' : ''}<strong>${Number(t.tokensPerSec).toFixed(1)}</strong>`
        : '<strong>—</strong>';
    html += `<span class="telemetry-item">TTFT <strong>${escapeHtml(ttftText)}</strong></span>`;
    html += `<span class="telemetry-sep" aria-hidden="true">·</span><span class="telemetry-item">${tpsHtml} tok/s</span>`;
    if (t.totalMs != null) {
      html += `<span class="telemetry-sep" aria-hidden="true">·</span><span class="telemetry-item">Total <strong>${escapeHtml(formatDuration(t.totalMs))}</strong></span>`;
    }
    if (t.completionTokens != null && t.completionTokens > 0) {
      html += `<span class="telemetry-sep" aria-hidden="true">·</span><span class="telemetry-item">${t.estimated ? '~' : ''}<strong>${Math.round(t.completionTokens)}</strong> tokens</span>`;
    }
  }
  if (streaming) {
    html += `<span class="telemetry-status"><span class="status-dot" aria-hidden="true"></span>streaming</span>`;
  }
  html += '</div>';
  return html;
}

function toolIconName(name) {
  if (name === 'get_weather') return 'cloud-sun';
  if (name === 'web_search') return 'globe';
  if (name === 'fetch_url') return 'book-open';
  if (name === 'generate_image') return 'image';
  return 'wrench';
}

function summarizeToolArgs(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (name === 'get_weather') return args.location ? String(args.location) : '';
  if (name === 'web_search') return args.query ? `“${truncate(args.query, 64)}”` : '';
  if (name === 'fetch_url') return truncate(args.url || '', 76);
  if (name === 'generate_image') return truncate(args.prompt || '', 76);
  try {
    return truncate(JSON.stringify(args), 76);
  } catch {
    return '';
  }
}

function toolTraceHTML(message, { streaming = false } = {}) {
  const tools = Array.isArray(message.tools) ? message.tools : [];
  if (!tools.length) return '';
  const running = tools.some((tool) => tool.status === 'running');
  const title = running ? 'Using tools…' : `Tools used · ${tools.length}`;
  const items = tools
    .map((tool) => {
      const meta = TOOL_LABELS[tool.name] || tool.name || 'Tool';
      const argsText = summarizeToolArgs(tool.name, tool.args);
      const status = tool.status === 'running' ? 'running' : tool.ok === false || tool.status === 'error' ? 'error' : 'done';
      const statusIcon =
        status === 'running'
          ? '<span class="tool-spinner" aria-hidden="true"></span>'
          : icon(status === 'error' ? 'x-circle' : 'check-circle');
      const summaryText = tool.summary || (status === 'running' ? 'Running…' : status === 'error' ? 'Failed' : 'Done');
      return `<li class="tool-item is-${status}">
        <span class="tool-item-status" aria-hidden="true">${statusIcon}</span>
        <div class="tool-item-main">
          <div class="tool-item-head">
            <strong>${escapeHtml(meta)}</strong>
            ${argsText ? `<span class="tool-item-args">${escapeHtml(argsText)}</span>` : ''}
            ${tool.durationMs != null ? `<span class="tool-item-time">${escapeHtml(formatDuration(tool.durationMs))}</span>` : ''}
          </div>
          <p class="tool-item-summary">${escapeHtml(summaryText)}</p>
        </div>
      </li>`;
    })
    .join('');
  return `<details class="tool-trace"${streaming || running ? ' open' : ''}>
    <summary>
      <span class="tool-trace-icon" aria-hidden="true">${icon('wrench')}</span>
      <span class="tool-trace-title">${escapeHtml(title)}</span>
      <span class="tool-trace-hint">${running ? 'working' : 'click to expand'}</span>
    </summary>
    <ol class="tool-list">${items}</ol>
  </details>`;
}

function imageSrc(image) {
  return String(image?.dataUrl || image?.url || '');
}

function userImagesHTML(message) {
  const images = Array.isArray(message.images) ? message.images.filter((image) => imageSrc(image)) : [];
  if (!images.length) return '';
  return `<div class="msg-images">${images
    .map(
      (image) =>
        `<button type="button" class="msg-image-btn" data-action="open-image" data-message-id="${escapeHtml(message.id)}" data-image-id="${escapeHtml(image.id)}" title="Open image: ${escapeHtml(image.alt || image.name || 'Attached image')}"><img src="${escapeHtml(imageSrc(image))}" alt="${escapeHtml(image.alt || image.name || 'Attached image')}" loading="lazy"></button>`,
    )
    .join('')}</div>`;
}

function generatedImagesHTML(message) {
  const images = Array.isArray(message.images) ? message.images.filter((image) => imageSrc(image)) : [];
  if (!images.length) return '';
  return `<div class="msg-images generated-images">${images
    .map((image) => {
      const captionBits = [];
      if (image.provider) captionBits.push(`<strong>${escapeHtml(image.provider)}</strong>`);
      if (image.model) captionBits.push(escapeHtml(image.model));
      if (image.prompt) captionBits.push(escapeHtml(truncate(image.prompt, 140)));
      return `<figure class="generated-figure">
        <button type="button" class="msg-image-btn" data-action="open-image" data-message-id="${escapeHtml(message.id)}" data-image-id="${escapeHtml(image.id)}" title="Open generated image"><img src="${escapeHtml(imageSrc(image))}" alt="${escapeHtml(image.alt || image.prompt || 'Generated image')}" loading="lazy"></button>
        ${captionBits.length ? `<figcaption class="generated-caption">${captionBits.join(' · ')}</figcaption>` : ''}
      </figure>`;
    })
    .join('')}</div>`;
}

function userActionsHTML(message) {
  const copyDisabled = !String(message.content || '').trim() ? ' disabled' : '';
  return `<div class="msg-actions">
    <button type="button" class="msg-action" data-action="copy-message"${copyDisabled} title="Copy message text">${icon('copy')}<span>Copy</span></button>
    <button type="button" class="msg-action" data-action="edit-branch" title="Edit this message and branch into a new chat">${icon('branch')}<span>Edit &amp; branch</span></button>
  </div>`;
}

function assistantMainHTML(chat, message, index, { streaming = false } = {}) {
  const isStreaming = streaming || message.status === 'streaming';
  const isLast = index === chat.messages.length - 1;
  const modelLabel = message.modelId || 'Assistant';
  const tools = Array.isArray(message.tools) ? message.tools : [];
  const toolRunning = tools.some((tool) => tool.status === 'running');
  let body = '';

  if (tools.length) {
    body += toolTraceHTML(message, { streaming: isStreaming });
  }

  if (message.reasoning) {
    body += renderReasoning(message.reasoning, { open: isStreaming, label: 'Thinking' });
  }

  if (message.content) {
    if (message.status === 'error') {
      body += `<div class="partial-badge">${icon('alert-triangle')}<span>Partial response</span></div>`;
    }
    body += `<div class="markdown">${renderMarkdown(message.content)}</div>`;
  }

  if (isStreaming) {
    if (message.content) {
      body += '<span class="stream-caret" aria-hidden="true"></span>';
    } else {
      const label = toolRunning ? 'Using tools…' : message.reasoning ? 'Writing answer…' : 'Thinking…';
      body += `<div class="typing"><span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${label}</span></div>`;
    }
  }

  body += generatedImagesHTML(message);

  if (message.status === 'error' && message.error) {
    body += diagnosticHTML(message.error);
  }

  if (message.status === 'stopped') {
    body += `<div class="stopped-note">${icon('stop')}<span>${message.content || message.reasoning || message.images?.length ? 'Generation stopped — partial output kept.' : 'Stopped before any output.'}</span></div>`;
  }

  const copyDisabled = !message.content ? ' disabled' : '';
  const regenDisabled = state.streaming ? ' disabled' : '';
  const actions = `<div class="msg-actions">
    <button type="button" class="msg-action" data-action="copy-message"${copyDisabled} title="Copy response text">${icon('copy')}<span>Copy</span></button>
    ${isLast ? `<button type="button" class="msg-action" data-action="regenerate"${regenDisabled} title="Regenerate this response">${icon('refresh')}<span>Regenerate</span></button>` : ''}
  </div>`;

  return `<header class="msg-head">
      <span class="msg-author">${escapeHtml(modelLabel)}</span>
      ${message.endpointName ? `<span class="msg-provider">${escapeHtml(message.endpointName)}</span>` : ''}
      <time class="msg-time" datetime="${new Date(message.createdAt).toISOString()}">${escapeHtml(formatTime(message.createdAt))}</time>
    </header>
    <div class="msg-content"><div class="msg-content-slot">${body}</div></div>
    ${telemetryHTML(message)}
    ${actions}`;
}

function messageHTML(chat, message, index) {
  if (message.role === 'user') {
    const imagesHtml = userImagesHTML(message);
    const contentHtml = String(message.content || '').trim()
      ? `<div class="msg-content markdown">${renderMarkdown(message.content)}</div>`
      : '';
    return `<article class="message message-user" data-message-id="${escapeHtml(message.id)}" data-message-index="${index}">
      <div class="msg-avatar msg-avatar-user" aria-hidden="true">Y</div>
      <div class="msg-main">
        <header class="msg-head">
          <span class="msg-author">You</span>
          <time class="msg-time" datetime="${new Date(message.createdAt).toISOString()}">${escapeHtml(formatTime(message.createdAt))}</time>
        </header>
        ${imagesHtml}
        ${contentHtml}
        ${userActionsHTML(message)}
      </div>
    </article>`;
  }
  return `<article class="message message-assistant" data-message-id="${escapeHtml(message.id)}" data-message-index="${index}">
    <div class="msg-avatar msg-avatar-assistant" aria-hidden="true">${icon('temple')}</div>
    <div class="msg-main">${assistantMainHTML(chat, message, index, { streaming: message.status === 'streaming' })}</div>
  </article>`;
}

function isNearBottom() {
  const scroller = els.chatScroll;
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 130;
}

function scrollToBottom() {
  els.chatScroll.scrollTop = els.chatScroll.scrollHeight;
  state.stickToBottom = true;
  els.jumpLatest.hidden = true;
}

function updateJumpButton() {
  const chat = currentChat();
  const hasMessages = Boolean(chat && chat.messages.length);
  els.jumpLatest.hidden = !hasMessages || isNearBottom();
}

function renderConversation({ stick = true } = {}) {
  const chat = currentChat();
  const hasMessages = Boolean(chat && chat.messages.length);
  els.welcome.hidden = hasMessages;
  renderWelcome();

  if (!hasMessages) {
    els.messages.innerHTML = '';
    els.jumpLatest.hidden = true;
    state.stickToBottom = true;
    els.chatScroll.scrollTop = 0;
    return;
  }

  let html = contextBarHTML(chat);
  chat.messages.forEach((message, index) => {
    html += messageHTML(chat, message, index);
  });
  els.messages.innerHTML = html;

  if (stick) {
    state.stickToBottom = true;
    window.requestAnimationFrame(() => scrollToBottom());
  } else {
    updateJumpButton();
  }
}

function refreshMessageElement(chat, messageId) {
  const index = chat.messages.findIndex((message) => message.id === messageId);
  if (index === -1) return;
  const message = chat.messages[index];
  const article = Array.from(els.messages.querySelectorAll('.message-assistant')).find(
    (node) => node.dataset.messageId === messageId,
  );
  if (!article) {
    renderConversation({ stick: state.stickToBottom });
    return;
  }
  const main = article.querySelector('.msg-main');
  if (main) {
    main.innerHTML = assistantMainHTML(chat, message, index, { streaming: message.status === 'streaming' });
  }
  article.dataset.messageIndex = String(index);
}

/* -------------------------------------------------------------------------- */
/* Composer state                                                             */
/* -------------------------------------------------------------------------- */

function autoGrowComposer() {
  if (!els.composerInput) return;
  const width = els.composerInput.clientWidth || 680;
  const charsPerLine = Math.max(26, Math.floor(width / 8.1));
  const lines = String(els.composerInput.value || '')
    .split('\n')
    .reduce((total, line) => total + Math.max(1, Math.ceil((line.length + 1) / charsPerLine)), 0);
  els.composerInput.rows = Math.min(8, Math.max(1, lines));
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the image file.'));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode the image file.'));
    image.src = src;
  });
}

async function prepareImageAttachment(file) {
  const allowed = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
  if (!allowed.includes(file.type)) {
    throw new Error(`${file.name || 'That file'} is not a supported image (use PNG, JPEG, WebP, or GIF).`);
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    throw new Error(`${file.name || 'That image'} is larger than 10 MB.`);
  }
  const original = await readFileAsDataUrl(file);
  const image = await loadImageElement(original);
  let width = image.naturalWidth || image.width;
  let height = image.naturalHeight || image.height;
  let dataUrl = original;
  let mimeType = file.type;
  let size = file.size;

  const maxDimension = 1600;
  const needsResize =
    file.type !== 'image/gif' &&
    (Math.max(width, height) > maxDimension || file.size > 1_400_000 || original.length > 2_000_000);
  if (needsResize) {
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const context = canvas.getContext('2d');
    if (context) {
      context.drawImage(image, 0, 0, targetWidth, targetHeight);
      const outputMime = file.type === 'image/png' ? 'image/webp' : 'image/jpeg';
      let output = '';
      try {
        output = canvas.toDataURL(outputMime, 0.86);
      } catch {
        output = '';
      }
      if (output.startsWith('data:image/')) {
        const mimeMatch = output.match(/^data:(image\/[a-z0-9.+-]+);/i);
        dataUrl = output;
        mimeType = mimeMatch ? mimeMatch[1] : outputMime;
        width = targetWidth;
        height = targetHeight;
        const comma = output.indexOf(',');
        size = Math.max(0, Math.round((output.length - comma - 1) * 0.75));
      }
    }
  }

  return {
    id: createId('img'),
    name: (file.name || 'pasted-image').slice(0, 120),
    mimeType,
    dataUrl,
    width,
    height,
    size,
  };
}

function renderComposerAttachments() {
  if (!els.composerAttachments) return;
  const images = state.pendingImages;
  els.composerAttachments.hidden = images.length === 0;
  els.composerAttachments.innerHTML = images
    .map(
      (image) =>
        `<div class="attachment-chip">
          <img src="${escapeHtml(image.dataUrl)}" alt="${escapeHtml(image.name)}">
          <span class="attachment-chip-name">${escapeHtml(image.name)}</span>
          <button type="button" class="attachment-remove" data-action="remove-pending-image" data-image-id="${escapeHtml(image.id)}" aria-label="Remove ${escapeHtml(image.name)}" title="Remove image">${icon('x')}</button>
        </div>`,
    )
    .join('');
  if (els.attachImageBtn) {
    els.attachImageBtn.setAttribute(
      'aria-label',
      images.length ? `Attach images (${images.length} of ${MAX_IMAGES_PER_MESSAGE} attached)` : 'Attach images',
    );
    els.attachImageBtn.disabled = images.length >= MAX_IMAGES_PER_MESSAGE;
  }
}

async function addPendingImages(fileList) {
  const files = Array.from(fileList || []);
  if (files.length === 0) return;
  const remaining = MAX_IMAGES_PER_MESSAGE - state.pendingImages.length;
  if (remaining <= 0) {
    toast(`You can attach up to ${MAX_IMAGES_PER_MESSAGE} images per message.`, { type: 'warning' });
    return;
  }
  const accepted = files.slice(0, remaining);
  if (files.length > remaining) {
    toast(`Only ${remaining} more image${remaining === 1 ? '' : 's'} can be attached to this message.`, { type: 'warning' });
  }
  for (const file of accepted) {
    if (state.pendingImages.length >= MAX_IMAGES_PER_MESSAGE) break;
    try {
      const attachment = await prepareImageAttachment(file);
      state.pendingImages.push(attachment);
    } catch (error) {
      toast(error?.message || 'Could not attach that image.', { type: 'error', title: 'Image not attached' });
    }
  }
  renderComposerAttachments();
  autoGrowComposer();
  updateComposerState();
}

function removePendingImage(imageId) {
  state.pendingImages = state.pendingImages.filter((image) => image.id !== imageId);
  renderComposerAttachments();
  updateComposerState();
}

function clipboardImageFiles(event) {
  const clipboard = event.clipboardData;
  if (!clipboard) return [];
  const files = [];
  for (const item of Array.from(clipboard.items || [])) {
    if (item.kind === 'file' && item.type.startsWith('image/')) {
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (files.length === 0) {
    for (const file of Array.from(clipboard.files || [])) {
      if (file.type.startsWith('image/')) files.push(file);
    }
  }
  return files;
}

function updateComposerState() {
  if (!els.composerForm) return;
  const streaming = state.streaming;
  const chat = currentChat();
  const streamingHere = Boolean(streaming && chat && streaming.chatId === chat.id);
  const hasEndpoint = Boolean(getSelectedEndpoint());
  const hasText = Boolean(els.composerInput.value.trim());
  const imageCount = state.pendingImages.length;
  const hasContent = hasText || imageCount > 0;

  els.stopBtn.hidden = !streaming;
  els.sendBtn.hidden = Boolean(streaming);
  els.composerForm.classList.toggle('is-streaming', Boolean(streaming));
  if (!streaming) els.stopBtn.disabled = false;

  if (streaming) {
    els.composerInput.placeholder = streamingHere ? 'Streaming response…' : 'Streaming in another chat…';
    els.composerHint.textContent = streamingHere
      ? 'Generating — press Stop to cancel and keep partial output.'
      : 'A response is still streaming in another chat.';
  } else {
    els.composerInput.placeholder = hasEndpoint ? 'Message RomanChat…' : 'Choose a model, then write a message…';
    els.composerHint.textContent =
      imageCount > 0
        ? `${imageCount} image${imageCount === 1 ? '' : 's'} attached · Enter to send`
        : 'Enter to send · Shift+Enter for newline';
  }
  els.sendBtn.disabled = Boolean(streaming) || !hasContent || !hasEndpoint;
}

/* -------------------------------------------------------------------------- */
/* Endpoint manager rendering                                                 */
/* -------------------------------------------------------------------------- */

function endpointStatusInfo(endpoint) {
  if (!endpoint.enabled) return { state: 'disabled', dot: 'is-disabled', label: 'Disabled' };
  const status = state.status.get(endpoint.id);
  if (!status) return { state: 'idle', dot: '', label: 'Not checked yet' };
  if (status.loading) return { state: 'testing', dot: 'is-testing', label: 'Testing connection…' };
  if (status.ok) {
    const demo = isDemoEndpoint(endpoint);
    const models = state.models.get(endpoint.id) || [];
    return {
      state: 'online',
      dot: demo ? 'is-demo' : 'is-online',
      label: `Online · ${status.latencyMs ?? 0} ms · ${models.length} model${models.length === 1 ? '' : 's'}`,
    };
  }
  if (status.ok === false && status.error) return { state: 'error', dot: 'is-offline', label: 'Unreachable' };
  return { state: 'idle', dot: '', label: 'Waiting…' };
}

function endpointKeyNote(endpoint) {
  if (!endpoint.apiKey) return `${icon('key')}<span>No API key</span>`;
  return `${icon('key')}<span>•••••••• · ${endpoint.keyStorage === 'session' ? 'session only' : 'saved on device'}</span>`;
}

function endpointErrorHTML(error) {
  if (!error) return '';
  const actions = Array.isArray(error.actions) ? error.actions : [];
  return `<div class="endpoint-error">
    <strong>${escapeHtml(error.title || 'Connection failed')}</strong>
    <span>${escapeHtml(error.message || '')}</span>
    ${actions.length ? `<details class="diag-details"><summary>How to fix</summary><ul>${actions.map((action) => `<li>${escapeHtml(action)}</li>`).join('')}</ul></details>` : ''}
  </div>`;
}

function endpointCardHTML(endpoint, index, total) {
  const info = endpointStatusInfo(endpoint);
  const kind = endpoint.kind === 'ollama' ? 'ollama' : 'openai';
  const demo = isDemoEndpoint(endpoint);
  const status = state.status.get(endpoint.id);
  const isTesting = info.state === 'testing';
  const errorHTML = info.state === 'error' ? endpointErrorHTML(status?.error) : '';
  const keyNote = endpointKeyNote(endpoint);
  const statusText = escapeHtml(info.label);
  const name = escapeHtml(endpoint.name);
  const url = escapeHtml(endpoint.baseUrl);
  const toggleLabel = `${endpoint.enabled ? 'Disable' : 'Enable'} ${endpoint.name}`;

  return `<article class="endpoint-card${endpoint.enabled ? '' : ' is-disabled'}" data-endpoint-id="${escapeHtml(endpoint.id)}">
    <div class="endpoint-top">
      <div class="endpoint-order">
        <button type="button" class="order-btn" data-endpoint-action="move-up" data-endpoint-id="${escapeHtml(endpoint.id)}" aria-label="Move ${name} up" title="Move up"${index === 0 ? ' disabled' : ''}>${icon('chevron-up')}</button>
        <button type="button" class="order-btn" data-endpoint-action="move-down" data-endpoint-id="${escapeHtml(endpoint.id)}" aria-label="Move ${name} down" title="Move down"${index === total - 1 ? ' disabled' : ''}>${icon('chevron-down')}</button>
      </div>
      <div class="endpoint-info">
        <div class="endpoint-name-row">
          <span class="endpoint-name">${name}</span>
          <span class="kind-badge kind-${demo ? 'demo' : kind}">${demo ? 'Demo' : kind === 'ollama' ? 'Ollama' : 'OpenAI'}</span>
        </div>
        <span class="endpoint-url" title="${url}">${url}</span>
      </div>
      <label class="switch" title="${escapeHtml(toggleLabel)}">
        <input type="checkbox" data-endpoint-toggle data-endpoint-id="${escapeHtml(endpoint.id)}" aria-label="${escapeHtml(toggleLabel)}"${endpoint.enabled ? ' checked' : ''}>
        <span class="switch-track" aria-hidden="true"></span>
      </label>
    </div>
    <div class="endpoint-meta-row">
      <span class="endpoint-status is-${info.state}"><span class="status-dot ${info.dot}" aria-hidden="true"></span>${statusText}</span>
      <span class="key-note">${keyNote}</span>
    </div>
    ${errorHTML}
    <div class="endpoint-actions">
      <button type="button" class="btn btn-sm" data-endpoint-action="test" data-endpoint-id="${escapeHtml(endpoint.id)}"${isTesting || !endpoint.enabled ? ' disabled' : ''}>${icon('refresh')}<span>${isTesting ? 'Testing…' : 'Test'}</span></button>
      <button type="button" class="btn btn-sm" data-endpoint-action="edit" data-endpoint-id="${escapeHtml(endpoint.id)}">${icon('edit')}<span>Edit</span></button>
      <button type="button" class="btn btn-sm btn-ghost-danger" data-endpoint-action="delete" data-endpoint-id="${escapeHtml(endpoint.id)}" aria-label="Delete ${name}" title="Delete endpoint">${icon('trash')}<span>Delete</span></button>
    </div>
  </article>`;
}

function renderEndpointsList() {
  if (!els.endpointsList) return;
  if (state.endpoints.length === 0) {
    els.endpointsList.innerHTML = `<div class="empty-state">
      <span class="empty-state-icon">${icon('server')}</span>
      <strong>No endpoints yet</strong>
      <span>Add Ollama, OpenRouter, DeepInfra, a custom OpenAI-compatible gateway, or the offline demo.</span>
      <button type="button" class="btn btn-primary btn-sm" data-action="add-endpoint">${icon('plus')}<span>Add endpoint</span></button>
    </div>`;
  } else {
    els.endpointsList.innerHTML = state.endpoints
      .map((endpoint, index) => endpointCardHTML(endpoint, index, state.endpoints.length))
      .join('');
  }
  updateDrawerCounts();
}

/* -------------------------------------------------------------------------- */
/* Models panel rendering                                                     */
/* -------------------------------------------------------------------------- */

function modelMatchesQuery(model, endpoint, query) {
  if (!query) return true;
  const haystack = [
    model.id,
    model.name,
    model.displayName,
    model.description,
    model.family,
    model.ownedBy,
    endpoint.name,
    endpoint.kind,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
}

function miniDiagnosticHTML(error) {
  if (!error) return '';
  return `<div class="mini-diagnostic">
    ${icon('alert-triangle')}
    <div>
      <strong>${escapeHtml(error.title || 'Connection failed')}</strong>
      <span>${escapeHtml(error.message || '')}</span>
      <div class="mini-diagnostic-actions">
        <button type="button" class="btn btn-sm" data-action="retry-endpoint">${icon('refresh')}<span>Retry</span></button>
        <button type="button" class="btn btn-sm" data-action="open-endpoints-tab">Endpoint settings</button>
      </div>
    </div>
  </div>`;
}

function modelOptionHTML(model, endpoint, { manual = false } = {}) {
  const activeExact =
    state.selection && state.selection.endpointId === endpoint.id && state.selection.modelId === model.id;
  const subParts = [];
  if (manual) subParts.push('Manual model ID');
  if (model.displayName) subParts.push(escapeHtml(model.displayName));
  if (model.family && model.family !== 'ollama') subParts.push(escapeHtml(model.family));
  if (model.parameterSize) subParts.push(escapeHtml(model.parameterSize));
  if (model.quantization) subParts.push(escapeHtml(model.quantization));
  if (model.contextLength) subParts.push(escapeHtml(formatContextLength(model.contextLength)));
  if (model.sizeBytes) subParts.push(escapeHtml(formatBytes(model.sizeBytes)));
  const title = model.description || model.displayName || model.id;
  return `<button type="button" class="model-option${activeExact ? ' is-active' : ''}" data-action="select-model" data-model-endpoint="${escapeHtml(endpoint.id)}" data-model-id="${escapeHtml(model.id)}" data-model-manual="${manual ? 'true' : 'false'}" title="${escapeHtml(title)}">
    <span class="model-option-main">
      <span class="model-option-id">${escapeHtml(model.id)}</span>
      ${subParts.length ? `<span class="model-option-sub">${subParts.join('<span aria-hidden="true">·</span>')}</span>` : ''}
    </span>
    ${activeExact ? `<span class="model-option-check">${icon('check')}<span>Active</span></span>` : ''}
  </button>`;
}

function renderModelsList() {
  if (!els.modelsList) return;
  const query = state.modelSearch.trim().toLowerCase();
  const enabled = state.endpoints.filter((endpoint) => endpoint.enabled);

  if (enabled.length === 0) {
    els.modelsList.innerHTML = `<div class="empty-state">
      <span class="empty-state-icon">${icon('server')}</span>
      <strong>No enabled endpoints</strong>
      <span>Add an endpoint or enable one in the Endpoints tab to discover models.</span>
      <button type="button" class="btn btn-primary btn-sm" data-action="open-endpoints-tab">${icon('plus')}<span>Open endpoints</span></button>
    </div>`;
    return;
  }

  let html = '';
  for (const endpoint of enabled) {
    const status = state.status.get(endpoint.id);
    const models = state.models.get(endpoint.id) || [];
    const loading = Boolean(status?.loading);
    const demo = isDemoEndpoint(endpoint);
    const endpointMatches = !query || endpoint.name.toLowerCase().includes(query) || endpoint.kind.toLowerCase().includes(query);
    const filtered = models.filter((model) => modelMatchesQuery(model, endpoint, query));
    const manualSelected =
      state.selection &&
      state.selection.manual &&
      state.selection.endpointId === endpoint.id &&
      !models.some((model) => model.id === state.selection.modelId)
        ? { id: state.selection.modelId }
        : null;
    const showManual = manualSelected && (!query || manualSelected.id.toLowerCase().includes(query) || endpointMatches);

    if (query && !endpointMatches && filtered.length === 0 && !showManual && !(loading && !models.length)) continue;

    const dotClass = loading
      ? 'is-testing'
      : status?.ok
        ? demo
          ? 'is-demo'
          : 'is-online'
        : status?.ok === false
          ? 'is-offline'
          : '';
    const meta = loading
      ? models.length
        ? 'Refreshing…'
        : 'Loading…'
      : status?.ok
        ? `${status.latencyMs ?? 0} ms · ${models.length} model${models.length === 1 ? '' : 's'}`
        : status?.ok === false
          ? 'Unavailable'
          : 'Not checked';

    html += `<section class="model-group" data-model-group="${escapeHtml(endpoint.id)}">
      <header class="model-group-head">
        <span class="status-dot ${dotClass}" aria-hidden="true"></span>
        <span class="model-group-title">${escapeHtml(endpoint.name)}</span>
        <span class="kind-badge kind-${demo ? 'demo' : endpoint.kind === 'ollama' ? 'ollama' : 'openai'}">${demo ? 'Demo' : endpoint.kind === 'ollama' ? 'Ollama' : 'OpenAI'}</span>
        <span class="model-group-meta">${escapeHtml(meta)}</span>
      </header>`;

    if (loading && models.length === 0) {
      html += `<div class="model-skeleton" aria-label="Loading models"><div class="skeleton-line"></div><div class="skeleton-line"></div><div class="skeleton-line"></div></div>`;
    } else if (status?.ok === false && status.error && !loading) {
      html += miniDiagnosticHTML(status.error);
    } else if (!models.length && !showManual) {
      html += `<div class="model-empty-note">No models were reported by this endpoint. You can still enter a model ID manually below.</div>`;
    } else {
      if (showManual) html += modelOptionHTML({ ...manualSelected, description: 'Manual model ID' }, endpoint, { manual: true });
      if (filtered.length) {
        html += `<div class="model-group-options">${filtered.map((model) => modelOptionHTML(model, endpoint)).join('')}</div>`;
      } else if (!showManual && query) {
        html += `<div class="model-empty-note">No models on ${escapeHtml(endpoint.name)} match “${escapeHtml(query)}”.</div>`;
      }
    }
    html += '</section>';
  }

  if (!html) {
    html = `<div class="empty-state">
      <span class="empty-state-icon">${icon('search')}</span>
      <strong>No matching models</strong>
      <span>Nothing matches “${escapeHtml(state.modelSearch.trim())}”. Try another filter, or enter a model ID manually below.</span>
    </div>`;
  }
  els.modelsList.innerHTML = html;
}

function renderModelsPanel() {
  if (!els.modelsList) return;
  const enabled = state.endpoints.filter((endpoint) => endpoint.enabled);

  let manualId = state.ui.manualEndpointId;
  if (!enabled.some((endpoint) => endpoint.id === manualId)) {
    manualId = getSelectedEndpoint()?.id || enabled[0]?.id || '';
    state.ui.manualEndpointId = manualId || null;
    savePrefs();
  }
  els.manualEndpoint.innerHTML = enabled.length
    ? enabled
        .map(
          (endpoint) =>
            `<option value="${escapeHtml(endpoint.id)}"${endpoint.id === manualId ? ' selected' : ''}>${escapeHtml(endpoint.name)}</option>`,
        )
        .join('')
    : '<option value="">No enabled endpoints</option>';
  els.manualEndpoint.disabled = enabled.length === 0;
  els.manualModelId.disabled = enabled.length === 0;
  const manualSubmit = els.manualModelForm.querySelector('button[type="submit"]');
  if (manualSubmit) manualSubmit.disabled = enabled.length === 0;

  const anyLoading = enabled.some((endpoint) => state.status.get(endpoint.id)?.loading);
  els.refreshModelsBtn.classList.toggle('is-spinning', anyLoading);
  renderModelsList();
  updateDrawerCounts();
}

function updateDrawerCounts() {
  if (!els.tabCountEndpoints) return;
  els.tabCountEndpoints.textContent = String(state.endpoints.length);
  els.tabCountModels.textContent = String(getAggregatedModels().length);
  els.tabCountPresets.textContent = String(state.presets.length);
}

/* -------------------------------------------------------------------------- */
/* Parameters & presets rendering                                             */
/* -------------------------------------------------------------------------- */

function populatePresetSelect(selectedId) {
  const exists = selectedId && state.presets.some((preset) => preset.id === selectedId);
  els.paramsPresetSelect.innerHTML = [
    '<option value="">Custom settings</option>',
    ...state.presets.map(
      (preset) =>
        `<option value="${escapeHtml(preset.id)}"${exists && preset.id === selectedId ? ' selected' : ''}>${escapeHtml(preset.name)}</option>`,
    ),
  ].join('');
  if (!exists) els.paramsPresetSelect.value = '';
}

function updatePresetSelectionUI() {
  const settings = currentSettings();
  const activeId = settings.presetId && state.presets.some((preset) => preset.id === settings.presetId) ? settings.presetId : '';
  if (els.paramsPresetSelect) {
    if (els.paramsPresetSelect.options.length !== state.presets.length + 1) populatePresetSelect(activeId);
    else els.paramsPresetSelect.value = activeId;
  }
  els.presetsList.querySelectorAll('[data-preset-card-id]').forEach((card) => {
    const active = card.dataset.presetCardId === activeId;
    card.classList.toggle('is-active', active);
    const badge = card.querySelector('[data-preset-active-badge]');
    if (badge) badge.hidden = !active;
  });
}

function syncParamsPanel() {
  if (!els.paramSystemPrompt) return;
  const chat = currentChat();
  const settings = currentSettings();
  els.paramsScope.textContent = chat ? `“${truncate(chat.title || 'Untitled chat', 36)}”` : 'new chats';

  els.paramSystemPrompt.value = settings.systemPrompt;
  els.paramSystemCount.textContent = `${settings.systemPrompt.length} chars`;

  els.paramTemperature.value = String(settings.temperature);
  els.paramTemperatureNum.value = settings.temperature.toFixed(2);
  els.paramTemperatureValue.textContent = settings.temperature.toFixed(2);

  els.paramTopP.value = String(settings.topP);
  els.paramTopPNum.value = settings.topP.toFixed(2);
  els.paramTopPValue.textContent = settings.topP.toFixed(2);

  els.paramMaxTokens.value = String(settings.maxTokens);
  els.paramNumCtx.value = String(settings.numCtx);
  els.paramStream.checked = settings.stream;

  populatePresetSelect(settings.presetId);
  updatePresetSelectionUI();
  if (els.toolsChatEnabled) syncToolsPanel();
}

function updateActiveSettings(patch, { clearPreset = true } = {}) {
  const chat = currentChat();
  const base = chat ? chat.settings : state.ui.draftSettings;
  const next = { ...base, ...patch };
  if (clearPreset && !('presetId' in patch)) next.presetId = null;
  const normalized = normalizeSettings(next);
  if (chat) {
    chat.settings = normalized;
    queueChatSave(chat, 350);
  }
  state.ui.draftSettings = { ...normalized };
  savePrefs();
  updatePresetSelectionUI();
}

function applyPreset(presetId, { silent = false } = {}) {
  const preset = state.presets.find((item) => item.id === presetId);
  if (!preset) return;
  const chat = currentChat();
  const next = normalizeSettings({
    systemPrompt: preset.systemPrompt,
    temperature: preset.temperature,
    topP: preset.topP,
    maxTokens: preset.maxTokens,
    numCtx: preset.numCtx,
    stream: preset.stream,
    toolsEnabled: chat ? chat.settings.toolsEnabled !== false : state.ui.draftSettings.toolsEnabled !== false,
    presetId: preset.id,
  });
  if (chat) {
    chat.settings = next;
    queueChatSave(chat, 80);
  }
  state.ui.draftSettings = { ...next };
  savePrefs();
  syncParamsPanel();
  if (chat && state.currentChatId === chat.id) {
    renderConversation({ stick: state.stickToBottom });
  }
  if (!silent) {
    toast(chat ? 'Controls updated for this chat.' : 'New chats will start with this preset.', {
      type: 'success',
      title: `Applied “${preset.name}”`,
    });
  }
}

function resetSettingsToDefaults() {
  const chat = currentChat();
  const next = normalizeSettings({ ...DEFAULT_SETTINGS, presetId: null });
  if (chat) {
    chat.settings = next;
    queueChatSave(chat, 80);
  }
  state.ui.draftSettings = { ...next };
  savePrefs();
  syncParamsPanel();
  toast('System prompt and sampling settings were reset to defaults.', { type: 'info', title: 'Defaults restored' });
}

function presetCardHTML(preset) {
  const settings = currentSettings();
  const active = settings.presetId === preset.id;
  const prompt = String(preset.systemPrompt || '').trim();
  return `<article class="preset-card${active ? ' is-active' : ''}" data-preset-card-id="${escapeHtml(preset.id)}">
    <div class="preset-head">
      <div class="preset-name-row">
        <span class="preset-name">${escapeHtml(preset.name)}</span>
        <span class="badge-active" data-preset-active-badge${active ? '' : ' hidden'}>Active</span>
        ${preset.builtin ? '<span class="badge-builtin">Starter</span>' : ''}
      </div>
    </div>
    ${preset.description ? `<p class="preset-desc">${escapeHtml(preset.description)}</p>` : ''}
    <div class="chip-row">
      <span class="chip">temp ${Number(preset.temperature).toFixed(2)}</span>
      <span class="chip">top_p ${Number(preset.topP).toFixed(2)}</span>
      <span class="chip">max ${preset.maxTokens}</span>
      <span class="chip">ctx ${preset.numCtx}</span>
      <span class="chip">${preset.stream ? 'stream on' : 'stream off'}</span>
    </div>
    <div class="preset-prompt${prompt ? '' : ' is-empty'}">${prompt ? escapeHtml(prompt) : 'No system prompt — uses the model’s default behavior.'}</div>
    <div class="preset-actions">
      <button type="button" class="btn btn-primary btn-sm" data-preset-action="apply" data-preset-id="${escapeHtml(preset.id)}">${icon('check')}<span>Apply</span></button>
      <button type="button" class="btn btn-sm" data-preset-action="edit" data-preset-id="${escapeHtml(preset.id)}">${icon('edit')}<span>Edit</span></button>
      <button type="button" class="btn btn-sm" data-preset-action="duplicate" data-preset-id="${escapeHtml(preset.id)}">${icon('copy')}<span>Duplicate</span></button>
      <button type="button" class="btn btn-sm btn-ghost-danger" data-preset-action="delete" data-preset-id="${escapeHtml(preset.id)}" aria-label="Delete preset ${escapeHtml(preset.name)}" title="Delete preset">${icon('trash')}<span>Delete</span></button>
    </div>
  </article>`;
}

function renderPresetsList() {
  if (!els.presetsList) return;
  if (state.presets.length === 0) {
    els.presetsList.innerHTML = `<div class="empty-state">
      <span class="empty-state-icon">${icon('sparkles')}</span>
      <strong>No presets yet</strong>
      <span>Create a preset to reuse a system prompt and sampling settings across chats.</span>
      <button type="button" class="btn btn-primary btn-sm" data-preset-action="restore">${icon('rotate')}<span>Restore starter presets</span></button>
    </div>`;
  } else {
    els.presetsList.innerHTML = state.presets.map(presetCardHTML).join('');
  }
  updateDrawerCounts();
  updatePresetSelectionUI();
}

/* -------------------------------------------------------------------------- */
/* Tools panel, quick image generation & image lightbox                       */
/* -------------------------------------------------------------------------- */

function currentToolSettings() {
  return normalizeToolSettings(state.ui.tools);
}

function updateToolsImageHint() {
  if (!els.toolsImageHint) return;
  const config = currentToolSettings();
  const selected = els.toolsImageEndpoint.value;
  const chatEndpoint = getSelectedEndpoint();
  let hint = '';

  if (selected === 'local') {
    hint = 'Uses the built-in procedural SVG illustrator. No network request or API key.';
  } else if (selected) {
    const endpoint = state.endpoints.find((item) => item.id === selected);
    if (!endpoint) {
      hint = 'The selected image endpoint is missing or disabled. Choose another one or use the built-in illustrator.';
    } else if (isDemoEndpoint(endpoint)) {
      hint = 'Demo endpoint: uses the built-in procedural SVG illustrator. No network request.';
    } else if (endpoint.kind === 'ollama') {
      hint = 'Ollama endpoints do not provide an image generation API. Choose an OpenAI-compatible endpoint or the built-in illustrator.';
    } else if (config.imageModel) {
      hint = `Calls POST ${endpoint.baseUrl.replace(/\/+$/, '')}/images/generations with model “${config.imageModel}”.`;
    } else {
      hint = 'Enter an image model (for example dall-e-3 or a FLUX model) to call this endpoint.';
    }
  } else if (chatEndpoint && isDemoEndpoint(chatEndpoint)) {
    hint = 'Auto: the current chat endpoint is the offline demo, so the built-in local SVG illustrator is used.';
  } else if (chatEndpoint && chatEndpoint.kind === 'openai' && config.imageModel) {
    hint = `Auto: uses the chat endpoint (${chatEndpoint.name}) with model “${config.imageModel}”.`;
  } else {
    hint = 'Auto: uses the chat endpoint with the image model above when it is OpenAI-compatible; otherwise it falls back to the built-in local SVG illustrator.';
  }
  els.toolsImageHint.textContent = hint;
}

function syncToolsPanel() {
  if (!els.toolsChatEnabled) return;
  const config = currentToolSettings();
  const settings = currentSettings();
  els.toolsChatEnabled.checked = settings.toolsEnabled !== false;
  els.toolWeatherEnabled.checked = config.weather;
  els.toolSearchEnabled.checked = config.search;
  els.toolBrowseEnabled.checked = config.browse;
  els.toolImageEnabled.checked = config.image;
  els.toolsSearchProvider.value = config.searchProvider;
  els.toolsSearxngUrl.value = config.searxngUrl;
  els.toolsSearxngField.hidden = config.searchProvider !== 'searxng';
  els.toolsReaderProxy.value = config.readerProxy;

  const enabledEndpoints = state.endpoints.filter((endpoint) => endpoint.enabled);
  const selected = config.imageEndpointId;
  const validSelected =
    selected === 'local' || enabledEndpoints.some((endpoint) => endpoint.id === selected) ? selected : '';
  if (validSelected !== selected) {
    state.ui.tools.imageEndpointId = validSelected;
    savePrefs();
  }
  els.toolsImageEndpoint.innerHTML = [
    '<option value="">Auto (same as chat)</option>',
    '<option value="local">Built-in local illustration</option>',
    ...enabledEndpoints.map(
      (endpoint) =>
        `<option value="${escapeHtml(endpoint.id)}">${escapeHtml(endpoint.name)}${isDemoEndpoint(endpoint) ? ' (local demo art)' : endpoint.kind === 'ollama' ? ' (no image API)' : ''}</option>`,
    ),
  ].join('');
  els.toolsImageEndpoint.value = validSelected;
  els.toolsImageModel.value = config.imageModel;
  updateToolsImageHint();
}

async function handleQuickImageSubmit(event) {
  event.preventDefault();
  if (state.streaming) {
    toast('Wait for the current response to finish, or stop it first.', { type: 'warning' });
    return;
  }
  const prompt = els.quickImagePrompt.value.trim();
  if (!prompt) {
    els.quickImagePrompt.focus();
    toast('Describe the image you want to generate.', { type: 'warning' });
    return;
  }
  const aspect = els.quickImageAspect.value || 'square';
  els.quickImagePrompt.value = '';
  await runQuickImageGeneration(prompt, aspect);
}

function finalizeImageJob(chat, assistant, streamCtx, startedAt) {
  if (state.streaming === streamCtx) state.streaming = null;
  const totalMs = Math.max(0, Math.round(nowMs() - startedAt));
  assistant.telemetry = {
    ttftMs: null,
    totalMs,
    tokensPerSec: null,
    completionTokens: null,
    promptTokens: null,
    totalTokens: null,
    estimated: false,
    stream: false,
    finishReason: assistant.status === 'complete' ? 'stop' : null,
  };
  chat.updatedAt = Date.now();
  if (state.currentChatId === chat.id) {
    refreshMessageElement(chat, assistant.id);
    if (state.stickToBottom) scrollToBottom();
    else updateJumpButton();
  }
  renderSidebar();
  renderTopbar();
  renderWelcome();
  updateComposerState();
  flushChatSave(chat);
}

async function runQuickImageGeneration(prompt, aspect) {
  if (state.streaming) return;
  let chat = currentChat();
  if (!chat) {
    chat = createChatObject();
    state.chats.push(chat);
    setCurrentChatId(chat.id);
  }
  if (chat.archived) chat.archived = false;
  if (chat.messages.length === 0) chat.title = truncate(`Image: ${prompt}`, 56);

  const userMessage = {
    id: createId('msg'),
    role: 'user',
    content: `Generate an image: ${prompt}`,
    createdAt: Date.now(),
  };
  const toolEntry = {
    id: createId('tool'),
    name: 'generate_image',
    args: { prompt, aspect },
    status: 'running',
    ok: false,
    summary: 'Generating image…',
    text: '',
    durationMs: null,
    round: 1,
    imageId: null,
  };
  const assistant = {
    id: createId('msg'),
    role: 'assistant',
    content: '',
    reasoning: '',
    createdAt: Date.now(),
    endpointId: null,
    endpointName: 'Image generation',
    endpointKind: '',
    modelId: '',
    status: 'streaming',
    telemetry: null,
    error: null,
    images: [],
    tools: [toolEntry],
  };
  chat.messages.push(userMessage, assistant);
  chat.updatedAt = Date.now();

  const controller = new AbortController();
  const startedAt = nowMs();
  const streamCtx = {
    chatId: chat.id,
    messageId: assistant.id,
    controller,
    startedAt,
    firstTokenAt: null,
    content: '',
    reasoning: '',
    usage: null,
    finishReason: null,
    settings: { stream: false },
    kind: 'image',
  };
  state.streaming = streamCtx;
  state.stickToBottom = true;
  renderSidebar();
  renderTopbar();
  renderConversation({ stick: true });
  updateComposerState();
  closeMobileSidebar();
  closeDrawer({ restoreFocus: false });
  await flushChatSave(chat);

  try {
    const result = await executeTool(
      'generate_image',
      { prompt, aspect },
      {
        signal: controller.signal,
        endpoint: getSelectedEndpoint(),
        endpoints: state.endpoints,
        toolSettings: state.ui.tools,
      },
    );
    toolEntry.durationMs = Math.max(0, Math.round(nowMs() - startedAt));
    toolEntry.ok = Boolean(result.ok);
    toolEntry.status = result.ok ? 'done' : 'error';
    toolEntry.summary = result.summary || (result.ok ? 'Image generated' : 'Image generation failed');
    toolEntry.text = result.text || '';
    if (!result.ok) {
      assistant.status = 'error';
      assistant.error = {
        code: 'IMAGE_GENERATION_FAILED',
        title: 'Image generation failed',
        message: result.error || 'The image could not be generated.',
        detail: '',
        actions: ['Check Tools → Image generation settings, or choose the built-in local illustration generator.'],
      };
    } else {
      const image = result.image;
      const imageId = createId('img');
      assistant.images = [
        {
          id: imageId,
          ...(image.dataUrl ? { dataUrl: image.dataUrl } : {}),
          ...(image.url ? { url: image.url } : {}),
          name: truncate(prompt, 80),
          alt: image.alt || `Generated image: ${prompt}`,
          width: image.width || null,
          height: image.height || null,
          mimeType: image.mimeType || 'image/png',
          prompt,
          provider: image.provider || 'Image generation',
          model: image.model || '',
          local: Boolean(image.local),
        },
      ];
      toolEntry.imageId = imageId;
      assistant.endpointName = image.provider || 'Image generation';
      assistant.modelId = image.model || (image.local ? 'local-art' : 'image-model');
      assistant.content = `Generated an image for: **${prompt.replace(/\*\*/g, '')}**`;
      assistant.status = 'complete';
      assistant.error = null;
    }
    finalizeImageJob(chat, assistant, streamCtx, startedAt);
  } catch (error) {
    toolEntry.durationMs = Math.max(0, Math.round(nowMs() - startedAt));
    const aborted = controller.signal.aborted || error?.code === 'ABORTED' || error?.name === 'AbortError';
    toolEntry.status = 'error';
    toolEntry.ok = false;
    toolEntry.summary = aborted ? 'Cancelled.' : error?.message || 'Image generation failed.';
    assistant.status = aborted ? 'stopped' : 'error';
    if (!aborted) {
      assistant.error = {
        code: 'IMAGE_GENERATION_FAILED',
        title: 'Image generation failed',
        message: error?.message || 'The image could not be generated.',
        detail: '',
        actions: ['Check Tools → Image generation settings, or choose the built-in local illustration generator.'],
      };
    }
    finalizeImageJob(chat, assistant, streamCtx, startedAt);
  } finally {
    if (state.streaming === streamCtx) state.streaming = null;
    if (els.stopBtn) els.stopBtn.disabled = false;
    updateComposerState();
    renderTopbar();
  }
}

function downloadImage(image) {
  const src = imageSrc(image);
  if (!src) return;
  const mime = image.mimeType && image.mimeType !== 'image/*' ? image.mimeType : 'image/png';
  const extensions = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
  };
  const extension = extensions[mime] || 'png';
  const base = safeFilename(image.prompt || image.name || image.alt || 'romanchat-image', 'romanchat-image');
  const link = document.createElement('a');
  link.href = src;
  link.download = `${base}.${extension}`;
  if (/^https?:/i.test(src)) {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function openImageModal(image) {
  const src = imageSrc(image);
  if (!src) return;
  const isGenerated = Boolean(image.prompt || image.provider);
  const subtitle = [image.provider, image.model].filter(Boolean).join(' · ') || image.name || '';
  const meta = [
    image.width && image.height ? `${image.width} × ${image.height}` : '',
    image.size ? formatBytes(image.size) : '',
    image.mimeType && image.mimeType !== 'image/*' ? image.mimeType : '',
  ]
    .filter(Boolean)
    .join(' · ');
  openModal({
    title: isGenerated ? 'Generated image' : 'Image preview',
    eyebrow: 'Image',
    subtitle,
    size: 'lg',
    bodyHTML: `<div class="lightbox-wrap"><img class="lightbox-image" src="${escapeHtml(src)}" alt="${escapeHtml(image.alt || image.name || 'Image')}"></div>
      ${image.prompt ? `<p class="lightbox-prompt">${escapeHtml(image.prompt)}</p>` : ''}
      ${meta ? `<p class="form-hint">${escapeHtml(meta)}</p>` : ''}`,
    submitLabel: 'Close',
    hideCancel: true,
    extraFooterHTML: `<button type="button" class="btn" id="image-download-btn">${icon('download')}<span>Download</span></button>`,
    onMount(modal) {
      modal.form.querySelector('#image-download-btn')?.addEventListener('click', () => downloadImage(image));
    },
  });
}

/* -------------------------------------------------------------------------- */
/* Drawer tabs & overlays                                                     */
/* -------------------------------------------------------------------------- */

function activateTab(tab, { focus = false } = {}) {
  const allowed = ['endpoints', 'models', 'parameters', 'presets', 'tools'];
  const next = allowed.includes(tab) ? tab : 'endpoints';
  state.ui.drawerTab = next;
  savePrefs();
  const tabMap = {
    endpoints: els.tabEndpoints,
    models: els.tabModels,
    parameters: els.tabParameters,
    presets: els.tabPresets,
    tools: els.tabTools,
  };
  const panelMap = {
    endpoints: els.panelEndpoints,
    models: els.panelModels,
    parameters: els.panelParameters,
    presets: els.panelPresets,
    tools: els.panelTools,
  };
  for (const name of allowed) {
    const selected = name === next;
    const tabEl = tabMap[name];
    const panelEl = panelMap[name];
    tabEl.setAttribute('aria-selected', String(selected));
    tabEl.tabIndex = selected ? 0 : -1;
    panelEl.hidden = !selected;
  }
  if (next === 'endpoints') renderEndpointsList();
  else if (next === 'models') renderModelsPanel();
  else if (next === 'parameters') syncParamsPanel();
  else if (next === 'presets') renderPresetsList();
  else if (next === 'tools') syncToolsPanel();
  if (focus) tabMap[next].focus();
}

function renderDrawer() {
  activateTab(state.ui.drawerTab);
}

function syncOverlayDom() {
  const mobile = isMobile();
  const sidebarCollapsed = !mobile && Boolean(state.ui.sidebarCollapsed);
  const sidebarOpen = mobile && Boolean(state.ui.sidebarOpen);
  const drawerOpen = Boolean(state.ui.drawerOpen);

  els.app.classList.toggle('sidebar-collapsed', sidebarCollapsed);
  els.app.classList.toggle('sidebar-open', sidebarOpen);
  els.app.classList.toggle('drawer-open', drawerOpen);

  els.sidebarOverlay.hidden = !sidebarOpen;
  els.drawerOverlay.hidden = !(mobile && drawerOpen);

  els.sidebarToggleBtn.setAttribute('aria-expanded', String(mobile ? sidebarOpen : !sidebarCollapsed));
  els.drawerToggleBtn.setAttribute('aria-expanded', String(drawerOpen));
  els.drawerToggleBtn.setAttribute('aria-label', drawerOpen ? 'Close control room' : 'Open control room');

  els.sidebar.inert = mobile ? !sidebarOpen : sidebarCollapsed;
  els.sidebar.setAttribute('aria-hidden', String(mobile ? !sidebarOpen : sidebarCollapsed));
  els.drawer.inert = !drawerOpen;
  els.drawer.setAttribute('aria-hidden', String(!drawerOpen));
}

function toggleSidebar() {
  if (isMobile()) {
    state.ui.sidebarOpen = !state.ui.sidebarOpen;
    if (state.ui.sidebarOpen) state.ui.drawerOpen = false;
  } else {
    state.ui.sidebarCollapsed = !state.ui.sidebarCollapsed;
    savePrefs();
  }
  syncOverlayDom();
}

function openMobileSidebar() {
  if (!isMobile()) return;
  state.ui.sidebarOpen = true;
  state.ui.drawerOpen = false;
  syncOverlayDom();
}

function closeMobileSidebar() {
  if (!state.ui.sidebarOpen) return;
  state.ui.sidebarOpen = false;
  syncOverlayDom();
}

function openDrawer(tab = null, { focusSearch = false } = {}) {
  if (tab) state.ui.drawerTab = tab;
  state.ui.drawerOpen = true;
  if (isMobile()) state.ui.sidebarOpen = false;
  savePrefs();
  syncOverlayDom();
  renderDrawer();
  window.requestAnimationFrame(() => {
    if (!state.ui.drawerOpen || state.modal) return;
    if (focusSearch && state.ui.drawerTab === 'models') {
      els.modelSearch.focus();
      els.modelSearch.select();
    } else {
      const activeTab = els.drawerTabs.querySelector('[aria-selected="true"]');
      if (activeTab) activeTab.focus({ preventScroll: true });
    }
  });
}

function closeDrawer({ restoreFocus = true } = {}) {
  if (!state.ui.drawerOpen) return;
  state.ui.drawerOpen = false;
  syncOverlayDom();
  if (restoreFocus) els.drawerToggleBtn.focus({ preventScroll: true });
}

function toggleDrawer() {
  if (state.ui.drawerOpen) closeDrawer();
  else openDrawer();
}

/* -------------------------------------------------------------------------- */
/* Modal system                                                               */
/* -------------------------------------------------------------------------- */

function openModal({
  title,
  eyebrow = '',
  subtitle = '',
  size = '',
  bodyHTML = '',
  submitLabel = 'Save',
  cancelLabel = 'Cancel',
  onSubmit = null,
  danger = false,
  hideCancel = false,
  extraFooterHTML = '',
  onMount = null,
  onClose = null,
  initialFocus = null,
}) {
  if (state.modal) closeModal({ restoreFocus: false, silent: true });
  closeChatMenu();

  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const root = els.modalRoot;
  const cancelHtml = hideCancel ? '' : `<button type="button" class="btn" data-modal-cancel>${escapeHtml(cancelLabel)}</button>`;
  root.innerHTML = `<div class="modal-backdrop" data-modal-backdrop>
    <div class="modal${size ? ` modal-${escapeHtml(size)}` : ''}" role="dialog" aria-modal="true" aria-labelledby="modal-title" tabindex="-1">
      <form class="modal-form" id="modal-form" novalidate>
        <header class="modal-head">
          <div class="modal-head-main">
            ${eyebrow ? `<p class="eyebrow">${escapeHtml(eyebrow)}</p>` : ''}
            <h2 class="modal-title" id="modal-title">${escapeHtml(title || '')}</h2>
            ${subtitle ? `<p class="modal-sub">${escapeHtml(subtitle)}</p>` : ''}
          </div>
          <button type="button" class="btn btn-icon btn-ghost modal-close" data-modal-cancel aria-label="Close dialog" title="Close">${icon('x')}</button>
        </header>
        <div class="modal-body">${bodyHTML}</div>
        <p class="modal-error" data-modal-error role="alert" hidden></p>
        <footer class="modal-foot">
          ${extraFooterHTML}
          ${cancelHtml}
          <button type="submit" class="${danger ? 'btn btn-danger' : 'btn btn-primary'}" data-modal-submit>${escapeHtml(submitLabel)}</button>
        </footer>
      </form>
    </div>
  </div>`;

  const backdrop = root.querySelector('[data-modal-backdrop]');
  const modalEl = root.querySelector('.modal');
  const form = root.querySelector('#modal-form');
  const errorEl = root.querySelector('[data-modal-error]');
  const submitBtn = root.querySelector('[data-modal-submit]');
  const cancelButtons = Array.from(root.querySelectorAll('[data-modal-cancel]'));

  const api = {
    el: modalEl,
    form,
    busy: false,
    previousFocus,
    onClose,
    setError(message) {
      errorEl.textContent = message || '';
      errorEl.hidden = !message;
      if (message) errorEl.scrollIntoView({ block: 'nearest' });
    },
    setBusy(busy) {
      api.busy = Boolean(busy);
      submitBtn.disabled = api.busy;
      cancelButtons.forEach((button) => {
        button.disabled = api.busy;
      });
      submitBtn.textContent = api.busy ? 'Working…' : submitLabel;
    },
    setSubmitLabel(label) {
      submitBtn.textContent = label;
    },
    close(options = {}) {
      closeModal(options);
    },
  };

  const focusables = () => {
    const selector =
      'button:not([disabled]):not([hidden]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(modalEl.querySelectorAll(selector)).filter(
      (node) => !node.hidden && (node.offsetWidth > 0 || node.offsetHeight > 0 || node.getClientRects().length > 0),
    );
  };

  const keyHandler = (event) => {
    if (state.modal !== api) return;
    if (event.key === 'Escape') {
      if (api.busy) return;
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key === 'Tab') {
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        modalEl.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey) {
        if (document.activeElement === first || !modalEl.contains(document.activeElement)) {
          event.preventDefault();
          last.focus();
        }
      } else if (document.activeElement === last || !modalEl.contains(document.activeElement)) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (api.busy) return;
    if (typeof onSubmit !== 'function') {
      closeModal();
      return;
    }
    api.setError('');
    api.setBusy(true);
    try {
      const result = await onSubmit(api);
      if (result !== false && state.modal === api) closeModal();
    } catch (error) {
      if (state.modal === api) api.setError(error?.message || 'Something went wrong. Please try again.');
    } finally {
      if (state.modal === api) api.setBusy(false);
    }
  });

  cancelButtons.forEach((button) => {
    button.addEventListener('click', () => {
      if (!api.busy) closeModal();
    });
  });

  backdrop.addEventListener('mousedown', (event) => {
    if (event.target === backdrop && !api.busy) closeModal();
  });

  document.addEventListener('keydown', keyHandler, true);
  api.keyHandler = keyHandler;
  state.modal = api;
  els.app.inert = true;
  onMount?.(api);

  const focusTarget =
    (initialFocus ? modalEl.querySelector(initialFocus) : null) ||
    modalEl.querySelector('[autofocus]') ||
    modalEl.querySelector('.modal-body input:not([type="hidden"]):not([disabled]), .modal-body textarea:not([disabled]), .modal-body select:not([disabled])') ||
    submitBtn;
  if (focusTarget && typeof focusTarget.focus === 'function') {
    focusTarget.focus({ preventScroll: true });
    if (focusTarget instanceof HTMLInputElement && focusTarget.type !== 'checkbox' && focusTarget.type !== 'radio') {
      try {
        focusTarget.select();
      } catch {
        /* ignore */
      }
    }
  }
  return api;
}

function closeModal({ restoreFocus = true, silent = false } = {}) {
  const api = state.modal;
  if (!api) return;
  state.modal = null;
  document.removeEventListener('keydown', api.keyHandler, true);
  els.modalRoot.innerHTML = '';
  els.app.inert = false;
  if (!silent) api.onClose?.();
  if (restoreFocus && api.previousFocus && document.contains(api.previousFocus) && !api.previousFocus.disabled) {
    api.previousFocus.focus({ preventScroll: true });
  }
}

/* -------------------------------------------------------------------------- */
/* Modal flows                                                                */
/* -------------------------------------------------------------------------- */

function updateEndpointUrlHint(form) {
  const kind = form.querySelector('#ep-kind').value;
  const url = form.querySelector('#ep-url').value.trim();
  const hint = form.querySelector('#ep-url-hint');
  if (!hint) return;
  if (/^demo:\/\//i.test(url)) {
    hint.textContent = 'Offline demo endpoint: replies are generated locally and streamed as OpenAI-style SSE. No network requests are made.';
  } else if (kind === 'ollama') {
    hint.textContent = 'Ollama server root, e.g. http://localhost:11434. RomanChat calls /api/tags and /api/chat.';
  } else {
    hint.textContent = 'API root, e.g. https://api.openai.com/v1 or https://api.deepinfra.com/v1/openai. If you omit the path, /v1 is appended.';
  }
}

function openEndpointModal(editId = null, templateId = null) {
  const existing = editId ? findEndpoint(editId) : null;
  const isEdit = Boolean(existing);
  const templatesById = new Map(ENDPOINT_TEMPLATES.map((template) => [template.id, template]));
  const initialTemplateId = !isEdit ? (templatesById.has(templateId) ? templateId : 'local-ollama') : null;
  const template = initialTemplateId ? templatesById.get(initialTemplateId) : null;
  const kind = existing?.kind || template?.kind || 'ollama';
  const name = existing?.name || template?.name || '';
  const baseUrl = existing?.baseUrl || template?.baseUrl || '';
  const headersText = JSON.stringify(existing?.defaultHeaders || template?.defaultHeaders || {}, null, 2);
  const enabled = existing ? existing.enabled : true;
  const sessionOnly = existing ? existing.keyStorage === 'session' : true;
  const existingHasKey = Boolean(existing?.apiKey);

  const templateHTML = !isEdit
    ? `<div class="form-field">
        <span class="form-label">Start from a template</span>
        <div class="template-row" role="group" aria-label="Endpoint templates">
          ${ENDPOINT_TEMPLATES.map(
            (item) =>
              `<button type="button" class="template-chip" data-template="${escapeHtml(item.id)}" aria-pressed="${item.id === initialTemplateId}" title="${escapeHtml(item.description)}">${escapeHtml(item.label)}</button>`,
          ).join('')}
        </div>
      </div>`
    : '';

  const bodyHTML = `${templateHTML}
    <div class="form-field">
      <label class="form-label" for="ep-name">Display name</label>
      <input id="ep-name" class="input" type="text" maxlength="80" value="${escapeHtml(name)}" placeholder="e.g. Local Ollama" autocomplete="off">
    </div>
    <div class="form-row">
      <div class="form-field">
        <label class="form-label" for="ep-kind">Endpoint kind</label>
        <select id="ep-kind" class="select">
          <option value="ollama"${kind === 'ollama' ? ' selected' : ''}>Ollama (native /api)</option>
          <option value="openai"${kind === 'openai' ? ' selected' : ''}>OpenAI-compatible (/v1)</option>
        </select>
      </div>
      <div class="form-field">
        <label class="form-label" for="ep-url">Base URL</label>
        <input id="ep-url" class="input" type="url" inputmode="url" value="${escapeHtml(baseUrl)}" placeholder="http://localhost:11434" autocomplete="off" spellcheck="false">
      </div>
    </div>
    <p class="form-hint" id="ep-url-hint"></p>

    <div class="form-field">
      <label class="form-label" for="ep-key">API key <span class="field-tag">optional</span></label>
      <div class="input-group">
        <input id="ep-key" class="input" type="password" value="" placeholder="${existingHasKey ? '••••••••••••  Leave blank to keep the current key' : 'Paste an API key (not needed for local Ollama)'}" autocomplete="new-password" spellcheck="false" aria-describedby="ep-key-status">
        <button type="button" class="btn btn-icon" id="ep-key-reveal" aria-label="Show API key" title="Show API key">${icon('eye')}</button>
        ${existingHasKey ? `<button type="button" class="btn" id="ep-key-clear">Clear key</button>` : ''}
      </div>
      <div class="key-status" id="ep-key-status"></div>
      <label class="modal-check-row" for="ep-session-only">
        <input type="checkbox" id="ep-session-only"${sessionOnly ? ' checked' : ''}>
        <span>Session only — keep the key in this tab and never write it to IndexedDB/localStorage.
          <span class="check-hint">Uncheck to save the key on this device. Session keys disappear when the tab closes.</span>
        </span>
      </label>
    </div>

    <div class="form-field">
      <label class="form-label" for="ep-headers">Default headers <span class="field-tag">JSON</span></label>
      <textarea id="ep-headers" class="textarea" rows="3" placeholder='{ "X-Title": "RomanChat" }' spellcheck="false">${escapeHtml(headersText)}</textarea>
      <p class="form-hint">Optional JSON object merged into every request (for example OpenRouter’s <code>HTTP-Referer</code> and <code>X-Title</code>).</p>
    </div>

    <label class="modal-check-row" for="ep-enabled">
      <input type="checkbox" id="ep-enabled"${enabled ? ' checked' : ''}>
      <span>Enable this endpoint
        <span class="check-hint">Enabled endpoints are probed for models and appear in the unified model picker.</span>
      </span>
    </label>

    <div class="modal-callout">
      ${icon('shield')}
      <div><strong>Keys &amp; CORS:</strong> RomanChat calls endpoints directly from your browser. Remote servers must allow this page’s origin via CORS, and any key entered here is visible to anyone with access to this browser profile (or DevTools). For shared machines or production use, point RomanChat at a reverse proxy that injects keys and serves CORS headers.</div>
    </div>`;

  let clearKey = false;

  openModal({
    title: isEdit ? 'Edit endpoint' : 'Add endpoint',
    eyebrow: isEdit ? existing.name : 'Endpoint manager',
    subtitle: isEdit ? 'Update connection details, credentials, and headers.' : 'Connect Ollama, an OpenAI-compatible provider, a custom gateway, or the offline demo.',
    size: 'lg',
    bodyHTML,
    submitLabel: isEdit ? 'Save changes' : 'Add endpoint',
    initialFocus: '#ep-name',
    onMount(modal) {
      const form = modal.form;
      const nameInput = form.querySelector('#ep-name');
      const kindSelect = form.querySelector('#ep-kind');
      const urlInput = form.querySelector('#ep-url');
      const headersInput = form.querySelector('#ep-headers');
      const enabledInput = form.querySelector('#ep-enabled');
      const keyInput = form.querySelector('#ep-key');
      const keyReveal = form.querySelector('#ep-key-reveal');
      const keyClear = form.querySelector('#ep-key-clear');
      const keyStatus = form.querySelector('#ep-key-status');
      const sessionInput = form.querySelector('#ep-session-only');

      const updateKeyStatus = () => {
        let text = '';
        let warn = false;
        const typed = keyInput.value.trim();
        if (typed) {
          text = existingHasKey && !clearKey
            ? 'A new key will replace the current one when you save.'
            : `New key will be stored ${sessionInput.checked ? 'for this tab only' : 'on this device'}.`;
        } else if (clearKey) {
          text = 'The current key will be removed when you save.';
          warn = true;
        } else if (existingHasKey) {
          text = existing.keyStorage === 'session'
            ? 'Session-only key is set for this tab. It is never displayed here.'
            : 'A key is saved on this device. It is never displayed here.';
        } else {
          text = 'No API key set.';
        }
        keyStatus.innerHTML = `${icon('key')}<span>${escapeHtml(text)}</span>`;
        keyStatus.classList.toggle('is-warn', warn);
      };

      const updateHint = () => updateEndpointUrlHint(form);
      updateHint();
      updateKeyStatus();

      if (!isEdit) {
        form.querySelectorAll('[data-template]').forEach((button) => {
          button.addEventListener('click', () => {
            const selected = templatesById.get(button.dataset.template);
            if (!selected) return;
            nameInput.value = selected.name;
            kindSelect.value = selected.kind;
            urlInput.value = selected.baseUrl;
            headersInput.value = JSON.stringify(selected.defaultHeaders || {}, null, 2);
            enabledInput.checked = true;
            form.querySelectorAll('[data-template]').forEach((item) => {
              item.setAttribute('aria-pressed', String(item === button));
            });
            updateHint();
            updateKeyStatus();
          });
        });
      }

      kindSelect.addEventListener('change', updateHint);
      urlInput.addEventListener('input', updateHint);
      keyInput.addEventListener('input', updateKeyStatus);
      sessionInput.addEventListener('change', updateKeyStatus);
      keyReveal.addEventListener('click', () => {
        const showing = keyInput.type === 'text';
        keyInput.type = showing ? 'password' : 'text';
        keyReveal.innerHTML = icon(showing ? 'eye' : 'eye-off');
        keyReveal.setAttribute('aria-label', showing ? 'Show API key' : 'Hide API key');
        keyReveal.title = showing ? 'Show API key' : 'Hide API key';
        keyInput.focus();
      });
      keyClear?.addEventListener('click', () => {
        clearKey = true;
        keyInput.value = '';
        updateKeyStatus();
        keyInput.focus();
      });
    },
    async onSubmit(modal) {
      const form = modal.form;
      const nameValue = form.querySelector('#ep-name').value.trim();
      if (!nameValue) throw new Error('Give this endpoint a display name.');
      const kindValue = form.querySelector('#ep-kind').value === 'ollama' ? 'ollama' : 'openai';
      const rawUrl = form.querySelector('#ep-url').value.trim();
      if (!rawUrl) throw new Error('Base URL is required.');
      let normalizedUrl;
      try {
        normalizedUrl = normalizeBaseUrl(rawUrl, kindValue);
      } catch (error) {
        throw new Error(error.message);
      }
      let defaultHeaders;
      try {
        defaultHeaders = parseHeadersInput(form.querySelector('#ep-headers').value);
      } catch (error) {
        throw new Error(error.message);
      }

      const typedKey = form.querySelector('#ep-key').value.trim();
      let apiKey = existing?.apiKey || '';
      if (typedKey) apiKey = typedKey;
      else if (clearKey) apiKey = '';
      const keyStorage = form.querySelector('#ep-session-only').checked ? 'session' : 'local';
      const enabledValue = form.querySelector('#ep-enabled').checked;

      const saved = {
        id: existing?.id || createId('ep'),
        name: nameValue,
        kind: kindValue,
        baseUrl: normalizedUrl,
        apiKey,
        keyStorage,
        defaultHeaders,
        enabled: enabledValue,
        order: existing ? existing.order : state.endpoints.length,
        createdAt: existing?.createdAt || Date.now(),
      };

      const connectionChanged =
        !existing ||
        existing.baseUrl !== saved.baseUrl ||
        existing.kind !== saved.kind ||
        (existing.apiKey || '') !== saved.apiKey ||
        JSON.stringify(existing.defaultHeaders || {}) !== JSON.stringify(saved.defaultHeaders || {});
      const wasEnabled = existing?.enabled ?? false;
      const shouldRefresh = saved.enabled && (connectionChanged || !wasEnabled);

      if (existing) {
        const index = state.endpoints.findIndex((endpoint) => endpoint.id === existing.id);
        if (index !== -1) state.endpoints[index] = saved;
        else state.endpoints.push(saved);
      } else {
        state.endpoints.push(saved);
      }
      state.endpoints.forEach((endpoint, index) => {
        endpoint.order = index;
      });

      try {
        await persistEndpointRecord(saved);
      } catch (error) {
        throw new Error(`Could not save endpoint: ${error?.message || 'storage error'}`);
      }

      if (shouldRefresh) {
        state.models.delete(saved.id);
        refreshEndpoint(saved.id).catch(() => {});
      } else if (!saved.enabled) {
        state.probeSeq.set(saved.id, (state.probeSeq.get(saved.id) || 0) + 1);
        state.status.delete(saved.id);
      }

      ensureSelection();
      renderEndpointsList();
      renderModelsPanel();
      renderTopbar();
      renderWelcome();
      updateComposerState();
      toast(saved.enabled ? 'Endpoint saved — checking models…' : 'Endpoint saved (disabled).', {
        type: 'success',
        title: saved.name,
      });
    },
  });
}

function openDeleteEndpointModal(endpointId) {
  const endpoint = findEndpoint(endpointId);
  if (!endpoint) return;
  openModal({
    title: 'Delete endpoint?',
    eyebrow: 'Endpoint manager',
    size: 'sm',
    submitLabel: 'Delete endpoint',
    danger: true,
    initialFocus: '.modal-foot [data-modal-cancel]',
    bodyHTML: `<p class="danger-copy">Delete <strong>${escapeHtml(endpoint.name)}</strong> from this browser? Chats keep their historical endpoint and model tags, and any stored API key for this endpoint is removed. This cannot be undone.</p>`,
    async onSubmit() {
      state.probeSeq.set(endpoint.id, (state.probeSeq.get(endpoint.id) || 0) + 1);
      state.endpoints = state.endpoints.filter((item) => item.id !== endpoint.id);
      state.endpoints.forEach((item, index) => {
        item.order = index;
      });
      state.models.delete(endpoint.id);
      state.status.delete(endpoint.id);
      removeSessionKey(endpoint.id);
      try {
        await state.storage.remove('endpoints', endpoint.id);
      } catch (error) {
        throw new Error(`Could not delete endpoint: ${error?.message || 'storage error'}`);
      }
      ensureSelection();
      renderAll();
      toast('Endpoint deleted. Chats that used it are unchanged.', { type: 'info', title: endpoint.name });
    },
  });
}

function openRenameChatModal(chat) {
  openModal({
    title: 'Rename chat',
    eyebrow: 'Conversation',
    size: 'sm',
    submitLabel: 'Save name',
    bodyHTML: `<div class="form-field">
      <label class="form-label" for="rename-chat-input">Chat title</label>
      <input id="rename-chat-input" class="input" type="text" maxlength="120" value="${escapeHtml(chat.title)}" autocomplete="off">
    </div>`,
    async onSubmit(modal) {
      const value = modal.form.querySelector('#rename-chat-input').value.trim();
      if (!value) throw new Error('The chat title cannot be empty.');
      chat.title = value.slice(0, 120);
      await flushChatSave(chat);
      renderSidebar();
      renderTopbar();
      syncParamsPanel();
      toast('Chat renamed.', { type: 'success' });
    },
  });
}

function openMoveChatModal(chat) {
  const folders = [...new Set([...state.ui.folders, ...state.chats.map((item) => item.folder).filter(Boolean)])];
  const currentIndex = folders.indexOf(chat.folder);
  const options = [
    `<option value="none"${!chat.folder ? ' selected' : ''}>No folder</option>`,
    ...folders.map(
      (folder, index) =>
        `<option value="folder:${index}"${index === currentIndex ? ' selected' : ''}>${escapeHtml(folder)}</option>`,
    ),
    '<option value="new">＋ New folder…</option>',
  ].join('');
  openModal({
    title: 'Move to folder',
    eyebrow: chat.title,
    size: 'sm',
    submitLabel: 'Move chat',
    bodyHTML: `<div class="form-field">
        <label class="form-label" for="move-folder-select">Folder</label>
        <select id="move-folder-select" class="select">${options}</select>
      </div>
      <div class="form-field" id="new-folder-field" hidden>
        <label class="form-label" for="move-folder-new">New folder name</label>
        <input id="move-folder-new" class="input" type="text" maxlength="60" placeholder="e.g. Research" autocomplete="off">
      </div>`,
    onMount(modal) {
      const select = modal.form.querySelector('#move-folder-select');
      const field = modal.form.querySelector('#new-folder-field');
      const input = modal.form.querySelector('#move-folder-new');
      select.addEventListener('change', () => {
        const isNew = select.value === 'new';
        field.hidden = !isNew;
        if (isNew) input.focus();
      });
    },
    async onSubmit(modal) {
      const select = modal.form.querySelector('#move-folder-select');
      const newInput = modal.form.querySelector('#move-folder-new');
      let target = '';
      if (select.value === 'new') {
        target = newInput.value.trim().slice(0, 60);
        if (!target) throw new Error('Enter a name for the new folder.');
        if (!state.ui.folders.includes(target)) state.ui.folders.push(target);
      } else if (select.value.startsWith('folder:')) {
        const index = Number(select.value.slice('folder:'.length));
        target = folders[index] || '';
      }
      chat.folder = target;
      syncFolders();
      await flushChatSave(chat);
      renderSidebar();
      toast(target ? `Moved to “${target}”.` : 'Removed from its folder.', { type: 'success' });
    },
  });
}

function openNewFolderModal() {
  openModal({
    title: 'New folder',
    eyebrow: 'Library',
    size: 'sm',
    submitLabel: 'Create folder',
    bodyHTML: `<div class="form-field">
      <label class="form-label" for="new-folder-input">Folder name</label>
      <input id="new-folder-input" class="input" type="text" maxlength="60" placeholder="e.g. Research" autocomplete="off">
      <p class="form-hint">Folders group chats in the sidebar. Move a chat into a folder from its “Chat actions” menu.</p>
    </div>`,
    async onSubmit(modal) {
      const value = modal.form.querySelector('#new-folder-input').value.trim().slice(0, 60);
      if (!value) throw new Error('Enter a folder name.');
      if (state.ui.folders.includes(value)) throw new Error('A folder with that name already exists.');
      state.ui.folders.push(value);
      savePrefs();
      renderSidebar();
      toast(`Folder “${value}” created.`, { type: 'success' });
    },
  });
}

function openDeleteChatModal(chatId) {
  const chat = findChat(chatId);
  if (!chat) return;
  if (state.streaming?.chatId === chatId) {
    toast('Stop the response before deleting this chat.', { type: 'warning', title: 'Generation in progress' });
    return;
  }
  openModal({
    title: 'Delete chat?',
    eyebrow: 'Conversation',
    size: 'sm',
    submitLabel: 'Delete chat',
    danger: true,
    initialFocus: '.modal-foot [data-modal-cancel]',
    bodyHTML: `<p class="danger-copy">Delete <strong>${escapeHtml(chat.title || 'Untitled chat')}</strong> and its ${chat.messages.length} message${chat.messages.length === 1 ? '' : 's'}? This cannot be undone.</p>`,
    async onSubmit() {
      const pending = state.saveTimers.get(chat.id);
      if (pending) {
        window.clearTimeout(pending);
        state.saveTimers.delete(chat.id);
      }
      state.chats = state.chats.filter((item) => item.id !== chat.id);
      try {
        await state.storage.remove('chats', chat.id);
      } catch (error) {
        throw new Error(`Could not delete chat: ${error?.message || 'storage error'}`);
      }
      if (state.currentChatId === chat.id) {
        const next = [...state.chats].filter((item) => !item.archived).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
        setCurrentChatId(next ? next.id : null);
        state.stickToBottom = true;
      }
      syncFolders();
      renderAll();
      toast('Chat deleted.', { type: 'info' });
    },
  });
}

function openEditBranchModal(messageIndex) {
  const chat = currentChat();
  if (!chat) return;
  const message = chat.messages[messageIndex];
  if (!message || message.role !== 'user') return;
  if (state.streaming) {
    toast('Stop the current response before branching.', { type: 'warning', title: 'Generation in progress' });
    return;
  }
  if (!getSelectedEndpoint()) {
    toast('Choose a model before branching into a new chat.', { type: 'warning', title: 'No model selected' });
    openDrawer('models', { focusSearch: true });
    return;
  }

  openModal({
    title: 'Edit & branch',
    eyebrow: 'New conversation',
    size: 'md',
    submitLabel: 'Branch & send',
    cancelLabel: 'Cancel',
    bodyHTML: `<div class="form-field">
        <label class="form-label" for="branch-text">Your edited message</label>
        <textarea id="branch-text" class="textarea" rows="6">${escapeHtml(message.content)}</textarea>
        <p class="form-hint">Creates a new chat from the messages before this point, then regenerates the answer with your edited prompt. The original chat is left untouched.</p>
      </div>`,
    async onSubmit(modal) {
      const text = modal.form.querySelector('#branch-text').value.trim();
      if (!text) throw new Error('The edited message cannot be empty.');
      if (!getSelectedEndpoint()) throw new Error('Choose a model before branching into a new chat.');
      const priorMessages = chat.messages.slice(0, messageIndex).map((item) => deepClone(item));
      const newChat = {
        id: createId('chat'),
        title: truncate(`${chat.title || 'Chat'} · branch`, 80),
        createdAt: Date.now(),
        updatedAt: Date.now(),
        pinned: false,
        archived: false,
        folder: chat.folder || '',
        settings: normalizeSettings(chat.settings),
        messages: [
          ...priorMessages,
          {
            id: createId('msg'),
            role: 'user',
            content: text,
            createdAt: Date.now(),
            ...(Array.isArray(message.images) && message.images.length
              ? { images: deepClone(message.images) }
              : {}),
          },
        ],
      };
      state.chats.push(newChat);
      setCurrentChatId(newChat.id);
      state.stickToBottom = true;
      syncFolders();
      await flushChatSave(newChat);
      modal.close();
      renderAll();
      toast('Branched into a new chat. Generating a fresh response…', { type: 'info', title: 'Branch created' });
      generateAssistant(newChat).catch(() => {});
      return false;
    },
  });
}

function openPresetModal({ presetId = null, fromCurrent = false } = {}) {
  const existing = presetId ? state.presets.find((preset) => preset.id === presetId) : null;
  const current = normalizeSettings(currentSettings());
  const activePreset = state.presets.find((preset) => preset.id === current.presetId);
  const seed = existing
    ? existing
    : fromCurrent
      ? {
          name: activePreset ? `${activePreset.name} copy` : 'My preset',
          description: '',
          systemPrompt: current.systemPrompt,
          temperature: current.temperature,
          topP: current.topP,
          maxTokens: current.maxTokens,
          numCtx: current.numCtx,
          stream: current.stream,
        }
      : {
          name: '',
          description: '',
          systemPrompt: '',
          temperature: 0.7,
          topP: 0.95,
          maxTokens: 1024,
          numCtx: 4096,
          stream: true,
        };

  const bodyHTML = `
    <div class="form-row">
      <div class="form-field">
        <label class="form-label" for="preset-name">Preset name</label>
        <input id="preset-name" class="input" type="text" maxlength="80" value="${escapeHtml(seed.name)}" placeholder="e.g. Research assistant" autocomplete="off">
      </div>
      <div class="form-field">
        <label class="form-label" for="preset-description">Description <span class="field-tag">optional</span></label>
        <input id="preset-description" class="input" type="text" maxlength="200" value="${escapeHtml(seed.description || '')}" placeholder="What is this preset for?" autocomplete="off">
      </div>
    </div>
    <div class="form-field">
      <label class="form-label" for="preset-system-prompt">System prompt</label>
      <textarea id="preset-system-prompt" class="textarea" rows="5" placeholder="Give the model a role, rules, or context…">${escapeHtml(seed.systemPrompt || '')}</textarea>
    </div>
    <div class="form-row">
      <div class="form-field">
        <label class="form-label" for="preset-temperature">Temperature</label>
        <input id="preset-temperature" class="input" type="number" min="0" max="2" step="0.05" value="${Number(seed.temperature).toFixed(2)}" inputmode="decimal">
      </div>
      <div class="form-field">
        <label class="form-label" for="preset-top-p">Top P</label>
        <input id="preset-top-p" class="input" type="number" min="0" max="1" step="0.01" value="${Number(seed.topP).toFixed(2)}" inputmode="decimal">
      </div>
    </div>
    <div class="form-row">
      <div class="form-field">
        <label class="form-label" for="preset-max-tokens">Max tokens</label>
        <input id="preset-max-tokens" class="input" type="number" min="1" max="131072" step="1" value="${Math.round(Number(seed.maxTokens))}" inputmode="numeric">
      </div>
      <div class="form-field">
        <label class="form-label" for="preset-num-ctx">Context window <span class="field-tag">Ollama</span></label>
        <input id="preset-num-ctx" class="input" type="number" min="256" max="131072" step="256" value="${Math.round(Number(seed.numCtx))}" inputmode="numeric">
      </div>
    </div>
    <label class="modal-check-row" for="preset-stream">
      <input type="checkbox" id="preset-stream"${seed.stream ? ' checked' : ''}>
      <span>Stream responses by default<span class="check-hint">Turn off to request a single JSON response.</span></span>
    </label>`;

  openModal({
    title: existing ? 'Edit preset' : 'New preset',
    eyebrow: existing ? existing.name : 'Presets & system prompts',
    subtitle: 'A preset bundles a system prompt with sampling controls.',
    size: 'lg',
    submitLabel: existing ? 'Save preset' : 'Create preset',
    bodyHTML,
    async onSubmit(modal) {
      const form = modal.form;
      const nameValue = form.querySelector('#preset-name').value.trim().slice(0, 80);
      if (!nameValue) throw new Error('Give this preset a name.');
      const temperature = Number(form.querySelector('#preset-temperature').value);
      const topP = Number(form.querySelector('#preset-top-p').value);
      const maxTokens = Number(form.querySelector('#preset-max-tokens').value);
      const numCtx = Number(form.querySelector('#preset-num-ctx').value);
      if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error('Temperature must be between 0 and 2.');
      if (!Number.isFinite(topP) || topP < 0 || topP > 1) throw new Error('Top P must be between 0 and 1.');
      if (!Number.isFinite(maxTokens) || maxTokens < 1 || maxTokens > 131072) throw new Error('Max tokens must be between 1 and 131072.');
      if (!Number.isFinite(numCtx) || numCtx < 256 || numCtx > 131072) throw new Error('Context window must be between 256 and 131072.');
      const now = Date.now();
      const preset = normalizePreset({
        id: existing?.id || createId('preset'),
        name: nameValue,
        description: form.querySelector('#preset-description').value.trim(),
        systemPrompt: form.querySelector('#preset-system-prompt').value,
        temperature,
        topP,
        maxTokens,
        numCtx,
        stream: form.querySelector('#preset-stream').checked,
        builtin: existing?.builtin || false,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
      });
      try {
        await state.storage.put('presets', preset);
      } catch (error) {
        throw new Error(`Could not save preset: ${error?.message || 'storage error'}`);
      }
      if (existing) {
        const index = state.presets.findIndex((item) => item.id === existing.id);
        if (index !== -1) state.presets[index] = preset;
        else state.presets.push(preset);
      } else {
        state.presets.push(preset);
      }
      if (!existing && fromCurrent) {
        const chat = currentChat();
        if (chat) {
          chat.settings = normalizeSettings({ ...chat.settings, presetId: preset.id });
          queueChatSave(chat, 80);
        }
        state.ui.draftSettings = normalizeSettings({ ...state.ui.draftSettings, presetId: preset.id });
        savePrefs();
      }
      renderPresetsList();
      syncParamsPanel();
      toast(
        existing
          ? 'Preset updated. Apply it from the Presets tab to use the new values.'
          : fromCurrent
            ? 'Preset created from your current controls and linked to this scope.'
            : 'Preset created. Apply it from the Presets tab or the Parameters tab.',
        { type: 'success', title: existing ? `Saved “${preset.name}”` : `Created “${preset.name}”` },
      );
    },
  });
}

function openDeletePresetModal(presetId) {
  const preset = state.presets.find((item) => item.id === presetId);
  if (!preset) return;
  openModal({
    title: 'Delete preset?',
    eyebrow: 'Presets',
    size: 'sm',
    submitLabel: 'Delete preset',
    danger: true,
    initialFocus: '.modal-foot [data-modal-cancel]',
    bodyHTML: `<p class="danger-copy">Delete <strong>${escapeHtml(preset.name)}</strong>? Chats using it keep their current system prompt and sampling values, but will no longer be linked to this preset.</p>`,
    async onSubmit() {
      state.presets = state.presets.filter((item) => item.id !== presetId);
      try {
        await state.storage.remove('presets', presetId);
      } catch (error) {
        throw new Error(`Could not delete preset: ${error?.message || 'storage error'}`);
      }
      for (const chat of state.chats) {
        if (chat.settings.presetId === presetId) {
          chat.settings = { ...chat.settings, presetId: null };
          queueChatSave(chat, 80);
        }
      }
      if (state.ui.draftSettings.presetId === presetId) {
        state.ui.draftSettings = { ...state.ui.draftSettings, presetId: null };
        savePrefs();
      }
      renderPresetsList();
      syncParamsPanel();
      toast('Preset deleted. Existing chat settings were kept.', { type: 'info' });
    },
  });
}

async function duplicatePreset(presetId) {
  const preset = state.presets.find((item) => item.id === presetId);
  if (!preset) return;
  const now = Date.now();
  const copy = normalizePreset({
    ...preset,
    id: createId('preset'),
    name: truncate(`${preset.name} copy`, 80),
    builtin: false,
    createdAt: now,
    updatedAt: now,
  });
  try {
    await state.storage.put('presets', copy);
  } catch (error) {
    toast(error?.message || 'Could not duplicate the preset.', { type: 'error', title: 'Storage error' });
    return;
  }
  state.presets.push(copy);
  renderPresetsList();
  syncParamsPanel();
  toast(`Created “${copy.name}”.`, { type: 'success' });
}

async function restoreStarterPresets() {
  const existingIds = new Set(state.presets.map((preset) => preset.id));
  const missing = createDefaultPresets().filter((preset) => !existingIds.has(preset.id));
  if (missing.length === 0) {
    toast('All starter presets are already available.', { type: 'info' });
    return;
  }
  try {
    for (const preset of missing) {
      await state.storage.put('presets', preset);
      state.presets.push(preset);
    }
  } catch (error) {
    toast(error?.message || 'Could not restore starter presets.', { type: 'error', title: 'Storage error' });
    return;
  }
  renderPresetsList();
  syncParamsPanel();
  toast(`Restored ${missing.length} starter preset${missing.length === 1 ? '' : 's'}.`, { type: 'success' });
}

function openShortcutsModal() {
  const mod = modKeyLabel();
  const rows = [
    ['Send message', ['Enter']],
    ['New line in message', ['Shift', 'Enter']],
    ['New chat', [mod, 'Shift', 'O']],
    ['Focus chat search', [mod, 'K']],
    ['Toggle sidebar', [mod, 'B']],
    ['Open / close control room', [mod, ',']],
    ['Open model picker', [mod, 'M']],
    ['Regenerate last response', ['Alt', 'R']],
    ['Show this shortcut list', [mod, '/']],
    ['Close menu, drawer, or dialog', ['Esc']],
  ];
  const bodyHTML = `<div class="shortcut-list">
    ${rows
      .map(
        ([label, keys]) =>
          `<div class="shortcut-row"><span>${escapeHtml(label)}</span><span class="shortcut-keys">${keys.map((key) => `<kbd>${escapeHtml(key)}</kbd>`).join('')}</span></div>`,
      )
      .join('')}
  </div>
  <p class="form-hint">Shortcuts are ignored while typing in a field, except <kbd>${escapeHtml(mod)}</kbd> combinations. On macOS use ⌘ in place of Ctrl.</p>`;
  openModal({
    title: 'Keyboard shortcuts',
    eyebrow: 'Move faster',
    size: 'md',
    bodyHTML,
    submitLabel: 'Close',
    hideCancel: true,
  });
}

function openSecurityModal() {
  const bodyHTML = `<div class="security-copy">
    <p><strong>RomanChat runs entirely in your browser.</strong> There is no RomanChat backend: prompts travel straight from this tab to the endpoints you configure.</p>

    <h3>1. CORS is enforced by your browser</h3>
    <p>Ollama rejects browser origins by default. Start it with this page’s origin allowed (use your real host and port):</p>
    <pre class="code-snippet">OLLAMA_ORIGINS="http://localhost:8000,http://127.0.0.1:8000" ollama serve</pre>
    <p>For local development only, <code>OLLAMA_ORIGINS=*</code> also works. Remote providers must send CORS headers for this origin; when they do not, browsers hide the real error and RomanChat reports “Connection blocked or endpoint unreachable”.</p>

    <h3>2. API keys in the browser</h3>
    <ul>
      <li><strong>Session only</strong> (default): kept in <code>sessionStorage</code> for this tab and never written to IndexedDB. It disappears when the tab closes.</li>
      <li><strong>Saved on this device</strong>: stored in IndexedDB (or the localStorage fallback) so you do not retype it. Anyone with access to this browser profile can read or use it through DevTools.</li>
      <li>Keys are masked in the UI and are never included in JSON exports.</li>
      <li>Every request sends the key directly from this browser to the endpoint. Only use keys you are comfortable exposing to this device.</li>
    </ul>

    <h3>3. Safer pattern: same-origin reverse proxy</h3>
    <p>Serve RomanChat and proxy model APIs through one origin (for example with Caddy). The browser talks only to your proxy, CORS disappears, and the proxy can inject keys server-side.</p>
    <pre class="code-snippet">:8080 {
    root * /path/to/RomanChat
    file_server

    handle_path /ollama/* {
        reverse_proxy 127.0.0.1:11434
    }

    handle_path /openai/* {
        reverse_proxy https://api.openai.com {
            header_up Host api.openai.com
            header_up Authorization "Bearer {env.OPENAI_API_KEY}"
        }
    }
}</pre>
    <p>Run <code>caddy run</code>, open <code>http://localhost:8080</code>, and add endpoints such as <code>http://localhost:8080/ollama</code> (Ollama) or <code>http://localhost:8080/openai/v1</code> (OpenAI-compatible). When proxying Ollama, allow the proxied origin in <code>OLLAMA_ORIGINS</code> or override the forwarded <code>Origin</code> header at the proxy.</p>

    <h3>4. Untrusted model output</h3>
    <p>Model text is escaped before Markdown formatting: raw HTML is shown as text, unsafe link schemes are blocked, and remote images are not auto-loaded. Code blocks are displayed as text and never executed.</p>
  </div>`;
  openModal({
    title: 'Security, CORS & API keys',
    eyebrow: 'Read me',
    size: 'lg',
    bodyHTML,
    submitLabel: 'Close',
    hideCancel: true,
  });
}

/* -------------------------------------------------------------------------- */
/* Chat management                                                            */
/* -------------------------------------------------------------------------- */

function createChatObject({ title = 'New chat', settings = null } = {}) {
  const now = Date.now();
  return {
    id: createId('chat'),
    title,
    createdAt: now,
    updatedAt: now,
    pinned: false,
    archived: false,
    folder: '',
    settings: normalizeSettings(settings || state.ui.draftSettings),
    messages: [],
  };
}

async function newChat({ focus = true } = {}) {
  const existing = currentChat();
  if (existing && !existing.archived && existing.messages.length === 0) {
    closeMobileSidebar();
    if (focus) els.composerInput.focus();
    return;
  }
  const chat = createChatObject();
  state.chats.push(chat);
  setCurrentChatId(chat.id);
  state.stickToBottom = true;
  closeMobileSidebar();
  if (isMobile()) closeDrawer({ restoreFocus: false });
  renderAll();
  await flushChatSave(chat);
  if (focus) els.composerInput.focus();
  announce('New chat started');
}

function openChat(chatId) {
  const chat = findChat(chatId);
  if (!chat) return;
  closeMobileSidebar();
  if (isMobile() && state.ui.drawerOpen) closeDrawer({ restoreFocus: false });
  if (state.currentChatId === chatId) return;
  setCurrentChatId(chatId);
  state.stickToBottom = true;
  renderSidebar();
  renderTopbar();
  renderConversation({ stick: true });
  syncParamsPanel();
  updateComposerState();
  announce(`Opened ${chat.title || 'chat'}`);
}

async function togglePin(chatId) {
  const chat = findChat(chatId);
  if (!chat) return;
  chat.pinned = !chat.pinned;
  await flushChatSave(chat);
  renderSidebar();
  renderTopbar();
  toast(chat.pinned ? 'Pinned to the top of your library.' : 'Unpinned.', { type: 'info', title: chat.pinned ? 'Chat pinned' : 'Chat unpinned' });
}

async function toggleArchive(chatId) {
  const chat = findChat(chatId);
  if (!chat) return;
  chat.archived = !chat.archived;
  await flushChatSave(chat);
  renderSidebar();
  renderTopbar();
  toast(
    chat.archived
      ? 'Hidden from All and Pinned. Find it under Archived.'
      : 'Restored to your library.',
    { type: 'info', title: chat.archived ? 'Chat archived' : 'Chat restored' },
  );
}

function toggleFolder(folder) {
  if (state.collapsedFolders.has(folder)) state.collapsedFolders.delete(folder);
  else state.collapsedFolders.add(folder);
  state.ui.collapsedFolders = [...state.collapsedFolders];
  savePrefs();
  renderSidebar();
}

function removeFolder(folder) {
  const inUse = state.chats.some((chat) => chat.folder === folder);
  if (inUse) {
    toast('Move or delete the chats in this folder before removing it.', { type: 'warning' });
    return;
  }
  state.ui.folders = state.ui.folders.filter((item) => item !== folder);
  state.collapsedFolders.delete(folder);
  state.ui.collapsedFolders = [...state.collapsedFolders];
  savePrefs();
  renderSidebar();
  toast(`Folder “${folder}” removed.`, { type: 'info' });
}

/* -------------------------------------------------------------------------- */
/* Model selection                                                            */
/* -------------------------------------------------------------------------- */

function selectModel(endpointId, modelId, manual = false) {
  const endpoint = findEndpoint(endpointId);
  if (!endpoint || !endpoint.enabled) {
    toast('Enable this endpoint before selecting its models.', { type: 'warning' });
    return;
  }
  const id = String(modelId || '').trim();
  if (!id) {
    toast('Enter a model ID first.', { type: 'warning' });
    return;
  }
  const models = state.models.get(endpointId) || [];
  const isManual = Boolean(manual) && !models.some((model) => model.id === id);
  setSelection({ endpointId, modelId: id, manual: isManual });
  renderTopbar();
  renderModelsPanel();
  renderWelcome();
  updateComposerState();
  if (isMobile()) closeDrawer({ restoreFocus: false });
  toast(isManual ? 'Manual model ID selected. If the endpoint rejects it, check the exact model name.' : 'Future messages will use this model.', {
    type: 'success',
    title: `Using ${id} · ${endpoint.name}`,
    duration: isManual ? 4800 : 3000,
  });
  announce(`Model changed to ${id} on ${endpoint.name}`);
}

function handleManualModelSubmit(event) {
  event.preventDefault();
  const endpointId = els.manualEndpoint.value;
  if (!endpointId) {
    toast('Add or enable an endpoint first.', { type: 'warning' });
    openDrawer('endpoints');
    return;
  }
  const id = els.manualModelId.value.trim();
  if (!id) {
    els.manualModelId.focus();
    toast('Enter a model ID to use.', { type: 'warning' });
    return;
  }
  selectModel(endpointId, id, true);
  els.manualModelId.value = '';
}

/* -------------------------------------------------------------------------- */
/* Endpoint actions                                                           */
/* -------------------------------------------------------------------------- */

async function toggleEndpointEnabled(endpointId, enabled) {
  const endpoint = findEndpoint(endpointId);
  if (!endpoint) return;
  endpoint.enabled = Boolean(enabled);
  try {
    await persistEndpointRecord(endpoint);
  } catch (error) {
    endpoint.enabled = !endpoint.enabled;
    toast(error?.message || 'Could not update the endpoint.', { type: 'error', title: 'Storage error' });
    renderEndpointsList();
    return;
  }
  if (!endpoint.enabled) {
    state.probeSeq.set(endpoint.id, (state.probeSeq.get(endpoint.id) || 0) + 1);
    state.status.delete(endpoint.id);
    ensureSelection();
    renderEndpointsList();
    renderModelsPanel();
    renderTopbar();
    renderWelcome();
    updateComposerState();
    toast(`${endpoint.name} is now disabled and hidden from the model picker.`, { type: 'info' });
  } else {
    toast(`${endpoint.name} enabled — checking connection…`, { type: 'info' });
    await refreshEndpoint(endpoint.id);
  }
}

async function moveEndpoint(endpointId, delta) {
  const index = state.endpoints.findIndex((endpoint) => endpoint.id === endpointId);
  if (index === -1) return;
  const target = index + delta;
  if (target < 0 || target >= state.endpoints.length) return;
  const [item] = state.endpoints.splice(index, 1);
  state.endpoints.splice(target, 0, item);
  state.endpoints.forEach((endpoint, order) => {
    endpoint.order = order;
  });
  try {
    await Promise.all(state.endpoints.map((endpoint) => persistEndpointRecord(endpoint)));
  } catch (error) {
    toast(error?.message || 'Could not save the new endpoint order.', { type: 'error', title: 'Storage error' });
  }
  renderEndpointsList();
  renderModelsPanel();
  announce('Endpoint order updated');
}

async function addDemoEndpoint() {
  const existing = state.endpoints.find((endpoint) => isDemoEndpoint(endpoint));
  if (existing) {
    if (!existing.enabled) await toggleEndpointEnabled(existing.id, true);
    selectModel(existing.id, FALLBACK_MODEL, false);
    return;
  }
  const demo = {
    id: createId('ep'),
    name: 'Demo · Offline',
    kind: 'openai',
    baseUrl: DEMO_BASE_URL,
    apiKey: '',
    keyStorage: 'session',
    defaultHeaders: {},
    enabled: true,
    order: state.endpoints.length,
    createdAt: Date.now(),
  };
  state.endpoints.push(demo);
  try {
    await persistEndpointRecord(demo);
  } catch (error) {
    state.endpoints = state.endpoints.filter((endpoint) => endpoint.id !== demo.id);
    toast(error?.message || 'Could not add the demo endpoint.', { type: 'error', title: 'Storage error' });
    return;
  }
  await refreshEndpoint(demo.id);
  selectModel(demo.id, FALLBACK_MODEL, false);
  toast('Offline demo enabled. No network requests are made.', { type: 'success', title: 'Demo ready' });
}

/* -------------------------------------------------------------------------- */
/* Export / import                                                            */
/* -------------------------------------------------------------------------- */

function downloadTextFile(filename, text, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function exportWorkspaceJSON() {
  const json = serializeExport({
    chats: state.chats,
    presets: state.presets,
    endpoints: state.endpoints,
    folders: state.ui.folders,
  });
  downloadTextFile(`romanchat-workspace-${dateStamp()}.json`, json, 'application/json;charset=utf-8');
  toast('Workspace exported. API keys were excluded.', { type: 'success', title: 'JSON export ready' });
}

function exportChatMarkdown(chat) {
  const markdown = chatToMarkdown(chat);
  downloadTextFile(`${safeFilename(chat.title, 'romanchat-chat')}.md`, markdown, 'text/markdown;charset=utf-8');
  toast('Chat exported as Markdown.', { type: 'success', title: 'Markdown export ready' });
}

function exportChatJSON(chat) {
  const json = serializeExport({ chats: [chat], presets: [], endpoints: [], folders: [] });
  downloadTextFile(`${safeFilename(chat.title, 'romanchat-chat')}.json`, json, 'application/json;charset=utf-8');
  toast('Chat exported as JSON.', { type: 'success', title: 'JSON export ready' });
}

function uniqueId(existingIds, prefix) {
  let id = createId(prefix);
  while (existingIds.has(id)) id = createId(prefix);
  existingIds.add(id);
  return id;
}

async function handleImportFile(event) {
  const input = event.target;
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  if (file.size > 20 * 1024 * 1024) {
    toast('That file is larger than 20 MB. Split it into smaller exports first.', { type: 'error', title: 'File too large' });
    return;
  }
  let text;
  try {
    text = await file.text();
  } catch (error) {
    toast(error?.message || 'The file could not be read.', { type: 'error', title: 'Import failed' });
    return;
  }

  const trimmed = text.trim();
  const looksLikeMarkdown = /\.(md|markdown)$/i.test(file.name) || (!trimmed.startsWith('{') && !trimmed.startsWith('['));
  try {
    if (looksLikeMarkdown) {
      const chat = parseChatMarkdown(text, { filename: file.name });
      state.chats.push(chat);
      await state.storage.put('chats', chat);
      setCurrentChatId(chat.id);
      state.stickToBottom = true;
      syncFolders();
      renderAll();
      toast(`Imported “${chat.title}” with ${chat.messages.length} message${chat.messages.length === 1 ? '' : 's'}.`, {
        type: 'success',
        title: 'Markdown chat imported',
      });
      return;
    }

    const data = parseImportJSON(text);
    const warnings = [...data.warnings];
    const chatIds = new Set(state.chats.map((chat) => chat.id));
    const presetIds = new Set(state.presets.map((preset) => preset.id));
    const endpointIds = new Set(state.endpoints.map((endpoint) => endpoint.id));
    let importedChats = 0;
    let importedPresets = 0;
    let importedEndpoints = 0;
    let firstImportedChat = null;

    for (const rawChat of data.chats) {
      const chat = normalizeChat(rawChat);
      if (!chat) continue;
      if (chatIds.has(chat.id)) chat.id = uniqueId(chatIds, 'chat');
      else chatIds.add(chat.id);
      state.chats.push(chat);
      await state.storage.put('chats', chat);
      importedChats++;
      if (!firstImportedChat) firstImportedChat = chat;
    }

    for (const rawPreset of data.presets) {
      const preset = normalizePreset(rawPreset);
      if (!preset) continue;
      if (presetIds.has(preset.id)) preset.id = uniqueId(presetIds, 'preset');
      else presetIds.add(preset.id);
      state.presets.push(preset);
      await state.storage.put('presets', preset);
      importedPresets++;
    }

    for (const rawEndpoint of data.endpoints) {
      let baseUrl;
      try {
        baseUrl = normalizeBaseUrl(rawEndpoint.baseUrl, rawEndpoint.kind);
      } catch (error) {
        warnings.push(`Skipped endpoint “${rawEndpoint.name}”: ${error.message}`);
        continue;
      }
      const endpoint = {
        id: rawEndpoint.id,
        name: rawEndpoint.name,
        kind: rawEndpoint.kind,
        baseUrl,
        apiKey: '',
        keyStorage: 'session',
        defaultHeaders: normalizeHeaders(rawEndpoint.defaultHeaders),
        enabled: rawEndpoint.enabled !== false,
        order: state.endpoints.length,
        createdAt: rawEndpoint.createdAt || Date.now(),
      };
      if (endpointIds.has(endpoint.id)) endpoint.id = uniqueId(endpointIds, 'ep');
      else endpointIds.add(endpoint.id);
      state.endpoints.push(endpoint);
      await persistEndpointRecord(endpoint);
      importedEndpoints++;
    }

    for (const folder of data.folders) {
      if (!state.ui.folders.includes(folder)) state.ui.folders.push(folder);
    }
    sortEndpoints();
    sortPresets();
    syncFolders();

    if (firstImportedChat) {
      setCurrentChatId(firstImportedChat.id);
      state.stickToBottom = true;
    }
    savePrefs();
    ensureSelection();
    renderAll();
    if (importedEndpoints > 0 && state.endpoints.some((endpoint) => endpoint.enabled)) {
      refreshAllModels().catch(() => {});
    }
    const summaryParts = [];
    if (importedChats) summaryParts.push(`${importedChats} chat${importedChats === 1 ? '' : 's'}`);
    if (importedPresets) summaryParts.push(`${importedPresets} preset${importedPresets === 1 ? '' : 's'}`);
    if (importedEndpoints) summaryParts.push(`${importedEndpoints} endpoint${importedEndpoints === 1 ? '' : 's'}`);
    const summary = summaryParts.length ? summaryParts.join(', ') : 'nothing new';
    const note = importedEndpoints
      ? 'API keys are never imported — re-enter them in Endpoints.'
      : warnings[0] || 'Your existing data was kept and merged.';
    toast(summaryParts.length ? `Imported ${summary}. ${note}` : 'Nothing could be imported.', {
      type: warnings.length || summaryParts.length === 0 ? 'warning' : 'success',
      title: 'Import complete',
      duration: 5600,
    });
    if (warnings.length > 1) {
      toast(warnings.slice(1, 3).join(' '), { type: 'warning', title: 'Import notes', duration: 5600 });
    }
  } catch (error) {
    toast(error?.message || 'That file could not be imported.', {
      type: 'error',
      title: 'Import failed',
      duration: 5600,
    });
  }
}

/* -------------------------------------------------------------------------- */
/* Chat menu                                                                  */
/* -------------------------------------------------------------------------- */

function openChatMenu() {
  if (!currentChat()) return;
  els.chatMenu.hidden = false;
  els.chatMenuBtn.setAttribute('aria-expanded', 'true');
  const first = els.chatMenu.querySelector('.menu-item');
  if (first) first.focus({ preventScroll: true });
}

function closeChatMenu({ restoreFocus = false } = {}) {
  if (!els.chatMenu || els.chatMenu.hidden) return;
  els.chatMenu.hidden = true;
  els.chatMenuBtn.setAttribute('aria-expanded', 'false');
  if (restoreFocus) els.chatMenuBtn.focus({ preventScroll: true });
}

function toggleChatMenu() {
  if (els.chatMenu.hidden) openChatMenu();
  else closeChatMenu({ restoreFocus: true });
}

function handleChatMenuAction(action) {
  const chat = currentChat();
  closeChatMenu({ restoreFocus: true });
  if (!chat) return;
  if (action === 'rename') openRenameChatModal(chat);
  else if (action === 'move') openMoveChatModal(chat);
  else if (action === 'pin') togglePin(chat.id);
  else if (action === 'archive') toggleArchive(chat.id);
  else if (action === 'export-md') exportChatMarkdown(chat);
  else if (action === 'export-json') exportChatJSON(chat);
  else if (action === 'delete') openDeleteChatModal(chat.id);
}

/* -------------------------------------------------------------------------- */
/* Streaming generation                                                       */
/* -------------------------------------------------------------------------- */

function buildApiMessages(chat) {
  const messages = [];
  const systemPrompt = String(chat.settings.systemPrompt || '').trim();
  if (systemPrompt) messages.push({ role: 'system', content: systemPrompt });
  for (const message of chat.messages) {
    if (message.role === 'user') {
      const text = String(message.content || '');
      const images = Array.isArray(message.images)
        ? message.images.filter((image) => image && (image.dataUrl || image.url))
        : [];
      if (text.trim() || images.length) {
        messages.push({ role: 'user', content: text, ...(images.length ? { images } : {}) });
      }
    } else if (message.role === 'assistant') {
      if (String(message.content || '').trim()) messages.push({ role: 'assistant', content: message.content });
    }
  }
  return messages;
}

function mergeUsageTotals(aggregate, usage) {
  if (!usage) return aggregate;
  aggregate.present = true;
  for (const key of ['promptTokens', 'completionTokens', 'totalTokens']) {
    if (usage[key] != null) aggregate[key] = (aggregate[key] ?? 0) + usage[key];
  }
  return aggregate;
}

function parseToolArguments(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

function toolOutputForModel(name, result) {
  const text = String(result?.text || result?.error || '').trim();
  return (text || `Tool ${name} returned no output.`).slice(0, 12_000);
}

function toolErrorDiagnostic(error, fallback = 'Tool failed.') {
  return {
    code: 'TOOL_ERROR',
    title: 'Tool failed',
    message: error?.message || fallback,
    detail: '',
    actions: ['Check the Tools tab settings, or turn the tool off and try again.'],
  };
}

function emptyResponseError(endpoint) {
  const error = new Error(`${endpoint?.name || 'The endpoint'} returned an empty response.`);
  error.code = 'BAD_RESPONSE';
  error.detail = 'The model completed without sending any content or reasoning tokens.';
  return error;
}

function computeLiveTelemetry(streamCtx) {
  const elapsed = Math.max(0, nowMs() - streamCtx.startedAt);
  const ttft = streamCtx.firstTokenAt != null ? Math.max(0, streamCtx.firstTokenAt - streamCtx.startedAt) : null;
  const tokens = estimateTokens(`${streamCtx.content || ''}${streamCtx.reasoning || ''}`);
  let tps = null;
  if (tokens > 0) {
    const generationMs = ttft != null && elapsed - ttft >= 25 ? elapsed - ttft : elapsed;
    tps = generationMs > 0 ? tokens / (generationMs / 1000) : null;
  }
  return {
    ttftMs: ttft != null ? Math.round(ttft) : null,
    totalMs: Math.round(elapsed),
    tokensPerSec: tps != null ? Math.round(tps * 10) / 10 : null,
    completionTokens: tokens,
    promptTokens: null,
    totalTokens: null,
    estimated: true,
    stream: Boolean(streamCtx.settings?.stream),
    finishReason: null,
  };
}

function applyStreamChunk(kind, chunk) {
  const ctx = state.streaming;
  if (!ctx) return;
  const chat = findChat(ctx.chatId);
  if (!chat) return;
  const message = chat.messages.find((item) => item.id === ctx.messageId);
  if (!message) return;
  if (kind === 'content') ctx.content += chunk;
  else ctx.reasoning += chunk;
  message.content = ctx.content;
  message.reasoning = ctx.reasoning;
  if (state.currentChatId === chat.id) {
    message.telemetry = computeLiveTelemetry(ctx);
    refreshMessageElement(chat, message.id);
    if (state.stickToBottom) scrollToBottom();
    else updateJumpButton();
  }
  scheduleStreamingSave(chat);
}

function finalizeStream(chat, assistant, streamCtx, { status, error = null }) {
  // Clear the active-stream marker before rendering the final message so
  // actions (Regenerate, Send) render in their enabled, non-streaming state.
  if (state.streaming === streamCtx) state.streaming = null;
  assistant.content = streamCtx.content;
  assistant.reasoning = streamCtx.reasoning;
  assistant.status = status;
  assistant.error = error;

  const totalMs = Math.max(0, nowMs() - streamCtx.startedAt);
  const ttftMs = streamCtx.firstTokenAt != null ? Math.max(0, streamCtx.firstTokenAt - streamCtx.startedAt) : null;
  const usage = streamCtx.usage && streamCtx.usage.present ? streamCtx.usage : null;
  let completionTokens = usage?.completionTokens ?? null;
  const estimated = completionTokens == null;
  if (completionTokens == null) {
    const text = `${assistant.content || ''}${assistant.reasoning || ''}`;
    completionTokens = text.trim() ? estimateTokens(text) : 0;
  }
  let tokensPerSec = null;
  if (completionTokens > 0) {
    const generationMs = ttftMs != null && totalMs - ttftMs >= 25 ? totalMs - ttftMs : totalMs;
    tokensPerSec = generationMs > 0 ? completionTokens / (generationMs / 1000) : null;
  }

  assistant.telemetry = {
    ttftMs: ttftMs != null ? Math.round(ttftMs) : null,
    totalMs: Math.round(totalMs),
    tokensPerSec: tokensPerSec != null ? Math.round(tokensPerSec * 10) / 10 : null,
    completionTokens: Math.round(completionTokens),
    promptTokens: usage?.promptTokens ?? null,
    totalTokens: usage?.totalTokens ?? null,
    estimated,
    stream: Boolean(streamCtx.settings?.stream),
    finishReason: streamCtx.finishReason || null,
  };

  chat.updatedAt = Date.now();

  if (state.currentChatId === chat.id) {
    refreshMessageElement(chat, assistant.id);
    if (state.stickToBottom) scrollToBottom();
    else updateJumpButton();
  }
  renderSidebar();
  renderTopbar();
  renderWelcome();
  updateComposerState();
  flushChatSave(chat);
}

async function generateAssistant(chat) {
  if (state.streaming) {
    toast('A response is already streaming. Stop it before sending another message.', { type: 'warning' });
    return;
  }
  const endpoint = getSelectedEndpoint();
  const selection = state.selection;
  if (!endpoint || !selection) {
    toast('Choose a model first.', { type: 'warning', title: 'No model selected' });
    openDrawer('models', { focusSearch: true });
    return;
  }

  const settings = normalizeSettings(chat.settings);
  const apiMessages = buildApiMessages(chat);
  const startedAt = nowMs();
  const toolSettings = currentToolSettings();
  const toolSchemas = settings.toolsEnabled !== false ? getToolSchemas(toolSettings) : [];
  let toolsForRequest = toolSchemas.length ? toolSchemas : null;

  const assistant = {
    id: createId('msg'),
    role: 'assistant',
    content: '',
    reasoning: '',
    createdAt: Date.now(),
    endpointId: endpoint.id,
    endpointName: endpoint.name,
    endpointKind: endpoint.kind,
    modelId: selection.modelId,
    status: 'streaming',
    telemetry: {
      ttftMs: null,
      totalMs: 0,
      tokensPerSec: null,
      completionTokens: null,
      promptTokens: null,
      totalTokens: null,
      estimated: false,
      stream: settings.stream,
      finishReason: null,
    },
    error: null,
    tools: [],
  };
  chat.messages.push(assistant);
  chat.updatedAt = Date.now();

  const controller = new AbortController();
  const usageTotals = { present: false, promptTokens: null, completionTokens: null, totalTokens: null };
  const streamCtx = {
    chatId: chat.id,
    messageId: assistant.id,
    controller,
    startedAt,
    firstTokenAt: null,
    content: '',
    reasoning: '',
    usage: usageTotals,
    finishReason: null,
    responseModel: null,
    settings,
  };

  const contentBatcher = createTokenBatcher((chunk) => applyStreamChunk('content', chunk));
  const reasoningBatcher = createTokenBatcher((chunk) => applyStreamChunk('reasoning', chunk));

  state.streaming = streamCtx;
  state.stickToBottom = true;
  renderSidebar();
  renderTopbar();
  renderConversation({ stick: true });
  updateComposerState();
  announce(`Generating response with ${selection.modelId} on ${endpoint.name}`);
  await flushChatSave(chat);

  let cleanup = null;

  try {
    for (let round = 1; round <= MAX_AGENT_ROUNDS; round += 1) {
      let roundContent = '';
      let roundReasoning = '';

      let request;
      try {
        request = await performChatRequest(
          endpoint,
          {
            model: selection.modelId,
            messages: apiMessages,
            settings,
            stream: settings.stream,
            tools: toolsForRequest,
          },
          { signal: controller.signal, timeoutMs: CONNECT_TIMEOUT_MS },
        );
      } catch (error) {
        const detail = `${error?.message || ''} ${error?.detail || ''} ${error?.diagnostic?.message || ''} ${error?.diagnostic?.detail || ''}`;
        const status = Number(error?.status || error?.diagnostic?.status || 0);
        const toolRejected =
          Boolean(toolsForRequest) &&
          [400, 422].includes(status) &&
          /\b(tool|tools|function|functions)\b/i.test(detail);
        if (!toolRejected) throw error;
        // Compatibility fallback: some models/gateways reject tool definitions.
        toolsForRequest = null;
        streamCtx.toolsUnsupported = true;
        toast('This model rejected tool definitions, so RomanChat retried without tools. You can turn tools off in the Tools tab.', {
          type: 'warning',
          title: 'Tools not supported by this model',
          duration: 5200,
        });
        request = await performChatRequest(
          endpoint,
          { model: selection.modelId, messages: apiMessages, settings, stream: settings.stream, tools: null },
          { signal: controller.signal, timeoutMs: CONNECT_TIMEOUT_MS },
        );
      }
      cleanup = request.cleanup;

      const contentType = String(request.response.headers.get('content-type') || '').toLowerCase();
      const treatAsJson = !settings.stream || contentType.includes('application/json');
      let result;

      if (treatAsJson) {
        const payload = await readResponseJson(request.response, {
          cleanup,
          didTimeout: request.didTimeout,
          signal: controller.signal,
          endpoint,
        });
        cleanup = null;
        if (controller.signal.aborted) {
          throw new StreamError('Generation stopped.', 'ABORTED');
        }
        result = extractNonStreamResult(request.protocol, payload, endpoint);
        const hasPayload =
          String(result.content || '').trim() ||
          String(result.reasoning || '').trim() ||
          (Array.isArray(result.toolCalls) && result.toolCalls.length > 0);
        if (!hasPayload) throw emptyResponseError(endpoint);
        if ((result.content || result.reasoning) && streamCtx.firstTokenAt == null) {
          streamCtx.firstTokenAt = nowMs();
        }
        streamCtx.content += result.content || '';
        streamCtx.reasoning += result.reasoning || '';
        assistant.content = streamCtx.content;
        assistant.reasoning = streamCtx.reasoning;
        roundContent = result.content || '';
        roundReasoning = result.reasoning || '';
        mergeUsageTotals(usageTotals, result.usage);
        streamCtx.usage = usageTotals;
        streamCtx.finishReason = result.finishReason || 'stop';
        streamCtx.responseModel = result.model || null;
        if (roundContent || roundReasoning) {
          assistant.telemetry = computeLiveTelemetry(streamCtx);
          if (state.currentChatId === chat.id) {
            refreshMessageElement(chat, assistant.id);
            if (state.stickToBottom) scrollToBottom();
            else updateJumpButton();
          }
        }
      } else {
        const contentStart = streamCtx.content.length;
        const reasoningStart = streamCtx.reasoning.length;
        const streamed = await readChatStream(request.response, request.protocol, {
          signal: controller.signal,
          idleTimeoutMs: STREAM_IDLE_TIMEOUT_MS,
          onContent: (text) => {
            if (streamCtx.firstTokenAt == null) streamCtx.firstTokenAt = nowMs();
            contentBatcher.push(text);
          },
          onReasoning: (text) => {
            if (streamCtx.firstTokenAt == null) streamCtx.firstTokenAt = nowMs();
            reasoningBatcher.push(text);
          },
        });
        cleanup?.();
        cleanup = null;
        contentBatcher.flush();
        reasoningBatcher.flush();
        const appliedContent = streamCtx.content.slice(contentStart);
        if (streamed.content && appliedContent !== streamed.content) {
          streamCtx.content = streamCtx.content.slice(0, contentStart) + streamed.content;
          assistant.content = streamCtx.content;
        }
        roundContent = streamed.content || appliedContent;
        const appliedReasoning = streamCtx.reasoning.slice(reasoningStart);
        if (streamed.reasoning && appliedReasoning !== streamed.reasoning) {
          streamCtx.reasoning = streamCtx.reasoning.slice(0, reasoningStart) + streamed.reasoning;
          assistant.reasoning = streamCtx.reasoning;
        }
        roundReasoning = streamed.reasoning || appliedReasoning;
        result = streamed;
        mergeUsageTotals(usageTotals, streamed.usage);
        streamCtx.usage = usageTotals;
        streamCtx.finishReason = streamed.finishReason || 'stop';
        streamCtx.responseModel = streamed.model || null;
      }

      const toolCalls = Array.isArray(result.toolCalls) ? result.toolCalls : [];
      if (toolCalls.length === 0) {
        if (!String(streamCtx.content || '').trim() && !String(streamCtx.reasoning || '').trim()) {
          throw emptyResponseError(endpoint);
        }
        finalizeStream(chat, assistant, streamCtx, { status: 'complete' });
        return;
      }

      if (!toolsForRequest) {
        // The model returned tool calls even though no tools were offered.
        if (!String(streamCtx.content || '').trim() && !String(streamCtx.reasoning || '').trim()) {
          throw emptyResponseError(endpoint);
        }
        finalizeStream(chat, assistant, streamCtx, { status: 'complete' });
        return;
      }

      if (round >= MAX_AGENT_ROUNDS) {
        finalizeStream(chat, assistant, streamCtx, {
          status: 'error',
          error: {
            code: 'TOOL_LIMIT',
            title: 'Tool limit reached',
            message: `The model kept requesting tools after ${MAX_AGENT_ROUNDS} rounds, so RomanChat stopped the loop.`,
            detail: '',
            actions: ['Ask a narrower question, or turn tools off in the Tools tab.'],
          },
        });
        return;
      }

      const toolHistory = [];
      for (const call of toolCalls) {
        const args = parseToolArguments(call.arguments);
        const traceEntry = {
          id: createId('tool'),
          name: call.name,
          args,
          status: 'running',
          ok: false,
          summary: 'Running…',
          text: '',
          durationMs: null,
          round,
          imageId: null,
        };
        assistant.tools.push(traceEntry);
        assistant.telemetry = computeLiveTelemetry(streamCtx);
        if (state.currentChatId === chat.id) {
          refreshMessageElement(chat, assistant.id);
          if (state.stickToBottom) scrollToBottom();
          else updateJumpButton();
        }
        scheduleStreamingSave(chat);

        const toolStarted = nowMs();
        try {
          const toolResult = await executeTool(call.name, args, {
            signal: controller.signal,
            endpoint,
            endpoints: state.endpoints,
            toolSettings: state.ui.tools,
          });
          traceEntry.durationMs = Math.max(0, Math.round(nowMs() - toolStarted));
          traceEntry.ok = Boolean(toolResult.ok);
          traceEntry.status = toolResult.ok ? 'done' : 'error';
          traceEntry.summary = toolResult.summary || (toolResult.ok ? 'Done' : 'Tool failed');
          traceEntry.text = String(toolResult.text || toolResult.error || '').slice(0, 6000);
          if (toolResult.ok && toolResult.image) {
            const generated = toolResult.image;
            const imageId = createId('img');
            if (!Array.isArray(assistant.images)) assistant.images = [];
            assistant.images.push({
              id: imageId,
              ...(generated.dataUrl ? { dataUrl: generated.dataUrl } : {}),
              ...(generated.url ? { url: generated.url } : {}),
              name: truncate(args.prompt || 'generated-image', 80),
              alt: generated.alt || `Generated image: ${args.prompt || 'image'}`,
              width: generated.width || null,
              height: generated.height || null,
              mimeType: generated.mimeType || 'image/png',
              prompt: generated.prompt || args.prompt || '',
              provider: generated.provider || 'Image generation',
              model: generated.model || '',
              local: Boolean(generated.local),
            });
            traceEntry.imageId = imageId;
          }
          toolHistory.push({ call, output: toolOutputForModel(call.name, toolResult) });
        } catch (error) {
          traceEntry.durationMs = Math.max(0, Math.round(nowMs() - toolStarted));
          traceEntry.status = 'error';
          traceEntry.ok = false;
          if (controller.signal.aborted || error?.code === 'ABORTED' || error?.name === 'AbortError') {
            traceEntry.summary = 'Cancelled.';
            throw error;
          }
          const message = error?.message || 'Tool failed.';
          traceEntry.summary = message;
          traceEntry.text = `Tool error: ${message}`;
          toolHistory.push({ call, output: `Tool error: ${message}` });
        }
        assistant.telemetry = computeLiveTelemetry(streamCtx);
        if (state.currentChatId === chat.id) {
          refreshMessageElement(chat, assistant.id);
          if (state.stickToBottom) scrollToBottom();
          else updateJumpButton();
        }
        scheduleStreamingSave(chat);
      }

      apiMessages.push({
        role: 'assistant',
        content: roundContent || '',
        tool_calls: toolCalls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments || '{}' },
        })),
      });
      for (const { call, output } of toolHistory) {
        if (endpoint.kind === 'ollama') {
          apiMessages.push({ role: 'tool', tool_name: call.name, content: output });
        } else {
          apiMessages.push({ role: 'tool', tool_call_id: call.id, content: output });
        }
      }
      // Continue to the next model round with the tool results in context.
    }
  } catch (error) {
    contentBatcher.flush();
    reasoningBatcher.flush();
    cleanup?.();
    cleanup = null;
    const aborted = controller.signal.aborted || error?.code === 'ABORTED' || error?.name === 'AbortError';
    for (const tool of assistant.tools || []) {
      if (tool.status === 'running') {
        tool.status = 'error';
        tool.ok = false;
        tool.summary = aborted ? 'Cancelled.' : 'Interrupted.';
      }
    }
    if (error?.partial) {
      if (typeof error.partial.content === 'string' && error.partial.content.length > streamCtx.content.length) {
        streamCtx.content = error.partial.content;
      }
      if (typeof error.partial.reasoning === 'string' && error.partial.reasoning.length > streamCtx.reasoning.length) {
        streamCtx.reasoning = error.partial.reasoning;
      }
    }
    if (aborted) {
      finalizeStream(chat, assistant, streamCtx, { status: 'stopped' });
      announce('Generation stopped');
    } else {
      const diagnostic = diagnoseError(error, endpoint, { phase: settings.stream ? 'stream' : 'chat' });
      finalizeStream(chat, assistant, streamCtx, { status: 'error', error: diagnostic });
      if (state.currentChatId !== chat.id) {
        toast(diagnostic.message, { type: 'error', title: diagnostic.title, duration: 5000 });
      }
      announce(`Response failed: ${diagnostic.title}`);
    }
  } finally {
    contentBatcher.cancel();
    reasoningBatcher.cancel();
    if (state.streaming === streamCtx) state.streaming = null;
    if (els.stopBtn) els.stopBtn.disabled = false;
    updateComposerState();
    renderTopbar();
    if (state.currentChatId === chat.id) {
      renderWelcome();
      updateJumpButton();
    }
  }
}
function stopGeneration() {
  const ctx = state.streaming;
  if (!ctx) return;
  els.stopBtn.disabled = true;
  ctx.controller.abort();
  announce('Stopping generation');
}

async function regenerateLast() {
  if (state.streaming) {
    toast('Stop the current response before regenerating.', { type: 'warning' });
    return;
  }
  const chat = currentChat();
  if (!chat) return;
  const last = chat.messages[chat.messages.length - 1];
  if (!last || last.role !== 'assistant') return;
  if (!getSelectedEndpoint()) {
    toast('Choose a model first.', { type: 'warning', title: 'No model selected' });
    openDrawer('models', { focusSearch: true });
    return;
  }
  chat.messages.pop();
  chat.updatedAt = Date.now();
  state.stickToBottom = true;
  renderConversation({ stick: true });
  renderSidebar();
  renderTopbar();
  updateComposerState();
  await flushChatSave(chat);
  await generateAssistant(chat);
}

async function sendUserMessage(text, { images = [] } = {}) {
  let chat = currentChat();
  let created = false;
  if (!chat) {
    chat = createChatObject();
    state.chats.push(chat);
    setCurrentChatId(chat.id);
    created = true;
  }
  if (chat.archived) {
    chat.archived = false;
    toast('This chat was restored from the archive so you can continue it.', { type: 'info' });
  }
  const attached = Array.isArray(images)
    ? images.slice(0, MAX_IMAGES_PER_MESSAGE).map((image) => ({ ...image }))
    : [];
  if (chat.messages.length === 0) {
    chat.title = text
      ? deriveTitle(text)
      : attached.length
        ? truncate(`Image: ${attached[0].name || 'shared image'}`, 52)
        : 'New chat';
  }
  const userMessage = {
    id: createId('msg'),
    role: 'user',
    content: text,
    createdAt: Date.now(),
    ...(attached.length ? { images: attached } : {}),
  };
  chat.messages.push(userMessage);
  chat.updatedAt = Date.now();
  els.composerInput.value = '';
  state.pendingImages = [];
  renderComposerAttachments();
  autoGrowComposer();
  state.stickToBottom = true;
  if (created) syncFolders();
  renderSidebar();
  renderTopbar();
  renderConversation({ stick: true });
  updateComposerState();
  await flushChatSave(chat);
  await generateAssistant(chat);
}

function handleComposerSubmit(event) {
  event.preventDefault();
  if (state.streaming) return;
  const text = els.composerInput.value.trim();
  const images = state.pendingImages.slice();
  if (!text && images.length === 0) {
    updateComposerState();
    return;
  }
  if (!getSelectedEndpoint()) {
    toast('Choose a model before sending a message.', { type: 'warning', title: 'No model selected' });
    openDrawer('models', { focusSearch: true });
    return;
  }
  sendUserMessage(text, { images }).catch((error) => {
    toast(error?.message || 'Could not send the message.', { type: 'error', title: 'Send failed' });
  });
}

/* -------------------------------------------------------------------------- */
/* Message actions                                                            */
/* -------------------------------------------------------------------------- */

async function copyText(text) {
  const value = String(text ?? '');
  try {
    if (navigator.clipboard?.writeText && window.isSecureContext) {
      await navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* fall through to execCommand */
  }
  try {
    const helper = document.createElement('textarea');
    helper.value = value;
    helper.setAttribute('readonly', '');
    helper.className = 'clipboard-proxy';
    document.body.appendChild(helper);
    helper.select();
    const ok = document.execCommand('copy');
    helper.remove();
    return ok;
  } catch {
    return false;
  }
}

function flashCopied(button, labelNode) {
  if (!button) return;
  button.classList.add('is-copied');
  const original = labelNode ? labelNode.textContent : null;
  if (labelNode) labelNode.textContent = 'Copied';
  window.setTimeout(() => {
    if (!button.isConnected) return;
    button.classList.remove('is-copied');
    if (labelNode && original != null) labelNode.textContent = original;
  }, 1500);
}

async function handleMessagesClick(event) {
  const target = event.target.closest('[data-action]');
  if (!target || !els.messages.contains(target)) return;
  const action = target.dataset.action;

  if (action === 'open-image') {
    const article = target.closest('.message');
    const chat = currentChat();
    if (!article || !chat) return;
    const message = chat.messages.find((item) => item.id === article.dataset.messageId);
    const image = Array.isArray(message?.images)
      ? message.images.find((item) => item.id === target.dataset.imageId)
      : null;
    if (image) openImageModal(image);
    return;
  }

  if (action === 'copy-code') {
    const block = target.closest('.code-block');
    const code = block?.querySelector('code')?.textContent ?? '';
    const ok = await copyText(code);
    if (ok) {
      target.classList.add('is-copied');
      target.textContent = 'Copied!';
      window.setTimeout(() => {
        if (!target.isConnected) return;
        target.classList.remove('is-copied');
        target.textContent = 'Copy';
      }, 1500);
    } else {
      toast('Clipboard access was blocked. Select the code and copy it manually.', { type: 'error' });
    }
    return;
  }

  if (action === 'toggle-wrap') {
    const block = target.closest('.code-block');
    if (!block) return;
    const wrapped = block.classList.toggle('is-wrapped');
    target.setAttribute('aria-pressed', String(wrapped));
    target.textContent = wrapped ? 'Unwrap' : 'Wrap';
    return;
  }

  if (action === 'open-params') {
    openDrawer('parameters');
    return;
  }

  if (action === 'regenerate') {
    regenerateLast();
    return;
  }

  const article = target.closest('.message');
  const chat = currentChat();
  if (!article || !chat) return;
  const messageId = article.dataset.messageId;
  const message = chat.messages.find((item) => item.id === messageId);
  if (!message) return;

  if (action === 'copy-message') {
    const ok = await copyText(message.content || '');
    if (ok) {
      const labelNode = target.querySelector('span');
      flashCopied(target, labelNode);
      announce('Copied message to clipboard');
    } else {
      toast('Clipboard access was blocked. Select the text and copy it manually.', { type: 'error' });
    }
    return;
  }

  if (action === 'edit-branch') {
    const index = chat.messages.findIndex((item) => item.id === messageId);
    if (index !== -1) openEditBranchModal(index);
  }
}

/* -------------------------------------------------------------------------- */
/* Keyboard shortcuts                                                         */
/* -------------------------------------------------------------------------- */

function updateShortcutLabels() {
  const kbd = els.newChatBtn?.querySelector('.new-chat-kbd');
  if (kbd) kbd.textContent = isMac() ? '⌘⇧O' : 'Ctrl⇧O';
  if (els.composerHint) {
    // The hint text is static; shortcuts modal shows platform-specific keys.
  }
}

function handleGlobalKeydown(event) {
  if (state.modal) return;
  const mod = event.ctrlKey || event.metaKey;
  const key = String(event.key || '').toLowerCase();
  const typing = isTypingTarget(event.target);

  if (mod && !event.altKey && key === 'k') {
    event.preventDefault();
    if (isMobile() && !state.ui.sidebarOpen) openMobileSidebar();
    els.chatSearch.focus();
    els.chatSearch.select();
    return;
  }
  if (mod && event.shiftKey && !event.altKey && (event.code === 'KeyO' || key === 'o')) {
    event.preventDefault();
    newChat();
    return;
  }
  if (mod && !event.shiftKey && !event.altKey && key === 'b') {
    event.preventDefault();
    toggleSidebar();
    return;
  }
  if (mod && !event.shiftKey && !event.altKey && key === ',') {
    event.preventDefault();
    toggleDrawer();
    return;
  }
  if (mod && !event.shiftKey && !event.altKey && key === 'm') {
    event.preventDefault();
    openDrawer('models', { focusSearch: true });
    return;
  }
  if (mod && !event.altKey && key === '/') {
    event.preventDefault();
    openShortcutsModal();
    return;
  }
  if (event.altKey && !mod && !event.shiftKey && key === 'r' && !typing) {
    event.preventDefault();
    regenerateLast();
    return;
  }
  if (!mod && !event.altKey && event.key === '?' && !typing) {
    event.preventDefault();
    openShortcutsModal();
    return;
  }
  if (event.key === 'Escape') {
    if (!els.chatMenu.hidden) {
      event.preventDefault();
      closeChatMenu({ restoreFocus: true });
      return;
    }
    if (state.ui.drawerOpen) {
      event.preventDefault();
      closeDrawer();
      return;
    }
    if (isMobile() && state.ui.sidebarOpen) {
      event.preventDefault();
      closeMobileSidebar();
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Rendering all                                                              */
/* -------------------------------------------------------------------------- */

function renderAll() {
  renderSidebar();
  renderTopbar();
  renderConversation({ stick: state.stickToBottom });
  syncParamsPanel();
  renderPresetsList();
  renderEndpointsList();
  renderModelsPanel();
  syncToolsPanel();
  updateComposerState();
  syncOverlayDom();
}

/* -------------------------------------------------------------------------- */
/* Event binding                                                              */
/* -------------------------------------------------------------------------- */

function bindEvents() {
  // Sidebar
  els.brandHome.addEventListener('click', () => newChat());
  els.sidebarCloseBtn.addEventListener('click', closeMobileSidebar);
  els.sidebarToggleBtn.addEventListener('click', toggleSidebar);
  els.newChatBtn.addEventListener('click', () => newChat());
  els.chatSearch.addEventListener('input', () => {
    state.chatSearch = els.chatSearch.value;
    renderSidebar();
  });
  els.chatSearchClear.addEventListener('click', () => {
    els.chatSearch.value = '';
    state.chatSearch = '';
    renderSidebar();
    els.chatSearch.focus();
  });
  els.filterRow.addEventListener('click', (event) => {
    const chip = event.target.closest('.filter-chip');
    if (!chip) return;
    state.ui.chatFilter = chip.dataset.filter;
    savePrefs();
    renderSidebar();
  });
  els.newFolderBtn.addEventListener('click', openNewFolderModal);
  els.chatList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-action]');
    if (!button) return;
    const action = button.dataset.action;
    if (action === 'toggle-folder') {
      toggleFolder(button.dataset.folder || '');
      return;
    }
    if (action === 'remove-folder') {
      removeFolder(button.dataset.folder || '');
      return;
    }
    const chatId = button.dataset.chatId || button.closest('.chat-item')?.dataset.chatId;
    if (!chatId) return;
    if (action === 'open-chat') openChat(chatId);
    else if (action === 'toggle-pin') togglePin(chatId);
    else if (action === 'toggle-archive') toggleArchive(chatId);
  });
  els.themeToggle.addEventListener('click', toggleTheme);
  els.importBtn.addEventListener('click', () => els.importFile.click());
  els.importFile.addEventListener('change', handleImportFile);
  els.exportBtn.addEventListener('click', exportWorkspaceJSON);
  els.shortcutsBtn.addEventListener('click', openShortcutsModal);
  els.sidebarOverlay.addEventListener('click', closeMobileSidebar);

  // Topbar
  els.modelChip.addEventListener('click', () => openDrawer('models', { focusSearch: true }));
  els.regenerateBtn.addEventListener('click', () => regenerateLast());
  els.chatMenuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleChatMenu();
  });
  els.chatMenu.addEventListener('click', (event) => {
    const item = event.target.closest('[data-menu-action]');
    if (!item) return;
    handleChatMenuAction(item.dataset.menuAction);
  });
  els.chatMenu.addEventListener('keydown', (event) => {
    const items = Array.from(els.chatMenu.querySelectorAll('.menu-item'));
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeChatMenu({ restoreFocus: true });
      return;
    }
    if (event.key === 'Tab') {
      closeChatMenu();
      return;
    }
    const currentIndex = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[(currentIndex + 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[(currentIndex - 1 + items.length) % items.length]?.focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0]?.focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1]?.focus();
    }
  });
  document.addEventListener('click', (event) => {
    if (!els.chatMenu.hidden && !event.target.closest('.menu-wrap')) closeChatMenu();
  });
  els.drawerToggleBtn.addEventListener('click', toggleDrawer);

  // Welcome
  els.suggestions.addEventListener('click', (event) => {
    const card = event.target.closest('[data-suggestion]');
    if (!card) return;
    const index = Number(card.dataset.suggestion);
    const prompt = SUGGESTIONS[index];
    if (!prompt) return;
    if (state.streaming) {
      toast('Wait for the current response to finish, or stop it first.', { type: 'warning' });
      return;
    }
    if (!getSelectedEndpoint()) {
      toast('Choose a model first, then try a suggestion.', { type: 'warning', title: 'No model selected' });
      openDrawer('models', { focusSearch: true });
      return;
    }
    els.composerInput.value = prompt;
    autoGrowComposer();
    sendUserMessage(prompt, { images: state.pendingImages.slice() }).catch((error) => {
      toast(error?.message || 'Could not send the suggestion.', { type: 'error', title: 'Send failed' });
    });
  });
  els.welcomeAddEndpoint.addEventListener('click', () => {
    openDrawer('endpoints');
    openEndpointModal();
  });
  els.welcomeOpenModels.addEventListener('click', () => openDrawer('models', { focusSearch: true }));
  els.welcomeTools.addEventListener('click', () => openDrawer('tools'));
  els.welcomeShortcuts.addEventListener('click', openShortcutsModal);
  els.welcomeAlert.addEventListener('click', (event) => {
    const button = event.target.closest('[data-welcome-action]');
    if (!button) return;
    const action = button.dataset.welcomeAction;
    if (action === 'add-endpoint') {
      openDrawer('endpoints');
      openEndpointModal();
    } else if (action === 'add-demo') {
      addDemoEndpoint();
    } else if (action === 'open-models') {
      openDrawer('models', { focusSearch: true });
    } else if (action === 'retry-models') {
      refreshAllModels({ announceResult: true });
    }
  });

  // Scrolling
  els.chatScroll.addEventListener('scroll', () => {
    const near = isNearBottom();
    state.stickToBottom = near;
    const chat = currentChat();
    els.jumpLatest.hidden = !(chat && chat.messages.length) || near;
  });
  els.jumpLatest.addEventListener('click', scrollToBottom);

  // Messages
  els.messages.addEventListener('click', handleMessagesClick);

  // Composer
  els.composerForm.addEventListener('submit', handleComposerSubmit);
  els.composerInput.addEventListener('input', () => {
    autoGrowComposer();
    updateComposerState();
  });
  els.composerInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      if (state.streaming) return;
      if (!els.composerInput.value.trim() && state.pendingImages.length === 0) return;
      els.composerForm.requestSubmit();
    }
  });
  els.composerInput.addEventListener('paste', (event) => {
    const files = clipboardImageFiles(event);
    if (files.length) {
      event.preventDefault();
      addPendingImages(files);
    }
  });
  els.composerForm.addEventListener('dragover', (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    els.composerForm.classList.add('is-dragover');
  });
  els.composerForm.addEventListener('dragleave', (event) => {
    if (event.target === els.composerForm || !els.composerForm.contains(event.relatedTarget)) {
      els.composerForm.classList.remove('is-dragover');
    }
  });
  els.composerForm.addEventListener('drop', (event) => {
    const files = Array.from(event.dataTransfer?.files || []).filter((file) => file.type.startsWith('image/'));
    els.composerForm.classList.remove('is-dragover');
    if (files.length) {
      event.preventDefault();
      addPendingImages(files);
      els.composerInput.focus();
    }
  });
  els.attachImageBtn.addEventListener('click', () => els.imageFileInput.click());
  els.imageFileInput.addEventListener('change', () => {
    const files = Array.from(els.imageFileInput.files || []);
    els.imageFileInput.value = '';
    if (files.length) addPendingImages(files);
  });
  els.composerAttachments.addEventListener('click', (event) => {
    const removeButton = event.target.closest('[data-action="remove-pending-image"]');
    if (!removeButton) return;
    removePendingImage(removeButton.dataset.imageId);
  });
  els.composerModelBtn.addEventListener('click', () => openDrawer('models', { focusSearch: true }));
  els.stopBtn.addEventListener('click', stopGeneration);

  // Drawer
  els.drawerCloseBtn.addEventListener('click', () => closeDrawer());
  els.drawerOverlay.addEventListener('click', () => closeDrawer({ restoreFocus: false }));
  els.drawerTabs.addEventListener('click', (event) => {
    const tab = event.target.closest('[role="tab"]');
    if (!tab) return;
    activateTab(tab.dataset.tab);
  });
  els.drawerTabs.addEventListener('keydown', (event) => {
    const tabs = Array.from(els.drawerTabs.querySelectorAll('[role="tab"]'));
    const index = tabs.indexOf(document.activeElement);
    if (index === -1) return;
    let next = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    activateTab(tabs[next].dataset.tab, { focus: true });
  });

  // Endpoints panel
  els.addEndpointBtn.addEventListener('click', () => openEndpointModal());
  els.securityLink1.addEventListener('click', openSecurityModal);
  els.securityLink2.addEventListener('click', openSecurityModal);
  els.endpointsList.addEventListener('click', (event) => {
    const addButton = event.target.closest('[data-action="add-endpoint"]');
    if (addButton) {
      openEndpointModal();
      return;
    }
    const button = event.target.closest('[data-endpoint-action]');
    if (!button) return;
    const id = button.dataset.endpointId;
    const action = button.dataset.endpointAction;
    if (action === 'test') refreshEndpoint(id, { announceResult: true });
    else if (action === 'edit') openEndpointModal(id);
    else if (action === 'delete') openDeleteEndpointModal(id);
    else if (action === 'move-up') moveEndpoint(id, -1);
    else if (action === 'move-down') moveEndpoint(id, 1);
  });
  els.endpointsList.addEventListener('change', (event) => {
    const toggle = event.target.closest('[data-endpoint-toggle]');
    if (!toggle) return;
    toggleEndpointEnabled(toggle.dataset.endpointId, toggle.checked);
  });

  // Models panel
  els.refreshModelsBtn.addEventListener('click', () => refreshAllModels({ announceResult: true }));
  els.modelSearch.addEventListener('input', () => {
    state.modelSearch = els.modelSearch.value;
    renderModelsList();
  });
  els.modelsList.addEventListener('click', (event) => {
    const option = event.target.closest('[data-action="select-model"]');
    if (option) {
      selectModel(option.dataset.modelEndpoint, option.dataset.modelId, option.dataset.modelManual === 'true');
      return;
    }
    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) return;
    if (actionButton.dataset.action === 'retry-endpoint') {
      const group = actionButton.closest('[data-model-group]');
      if (group?.dataset.modelGroup) refreshEndpoint(group.dataset.modelGroup, { announceResult: true });
    } else if (actionButton.dataset.action === 'open-endpoints-tab') {
      activateTab('endpoints');
    }
  });
  els.manualModelForm.addEventListener('submit', handleManualModelSubmit);
  els.manualEndpoint.addEventListener('change', () => {
    state.ui.manualEndpointId = els.manualEndpoint.value || null;
    savePrefs();
  });

  // Parameters panel
  els.paramsPresetSelect.addEventListener('change', () => {
    const value = els.paramsPresetSelect.value;
    if (!value) {
      updateActiveSettings({ presetId: null }, { clearPreset: false });
      return;
    }
    applyPreset(value);
  });
  els.paramSystemPrompt.addEventListener('input', () => {
    els.paramSystemCount.textContent = `${els.paramSystemPrompt.value.length} chars`;
    updateActiveSettings({ systemPrompt: els.paramSystemPrompt.value });
  });
  bindRangePair(els.paramTemperature, els.paramTemperatureNum, els.paramTemperatureValue, 'temperature', 0, 2);
  bindRangePair(els.paramTopP, els.paramTopPNum, els.paramTopPValue, 'topP', 0, 1);
  bindIntegerInput(els.paramMaxTokens, 'maxTokens', 1, 131072);
  bindIntegerInput(els.paramNumCtx, 'numCtx', 256, 131072);
  els.paramStream.addEventListener('change', () => updateActiveSettings({ stream: els.paramStream.checked }));
  els.paramsSavePresetBtn.addEventListener('click', () => openPresetModal({ fromCurrent: true }));
  els.paramsResetBtn.addEventListener('click', resetSettingsToDefaults);

  // Presets panel
  els.addPresetBtn.addEventListener('click', () => openPresetModal());
  els.presetsList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-preset-action]');
    if (!button) return;
    const action = button.dataset.presetAction;
    const presetId = button.dataset.presetId;
    if (action === 'restore') restoreStarterPresets();
    else if (action === 'apply') applyPreset(presetId);
    else if (action === 'edit') openPresetModal({ presetId });
    else if (action === 'duplicate') duplicatePreset(presetId);
    else if (action === 'delete') openDeletePresetModal(presetId);
  });

  // Tools panel
  els.toolsChatEnabled.addEventListener('change', () => {
    updateActiveSettings({ toolsEnabled: els.toolsChatEnabled.checked }, { clearPreset: false });
  });
  for (const [element, key] of [
    [els.toolWeatherEnabled, 'weather'],
    [els.toolSearchEnabled, 'search'],
    [els.toolBrowseEnabled, 'browse'],
    [els.toolImageEnabled, 'image'],
  ]) {
    element.addEventListener('change', () => {
      state.ui.tools = normalizeToolSettings({ ...state.ui.tools, [key]: element.checked });
      savePrefs();
    });
  }
  els.toolsSearchProvider.addEventListener('change', () => {
    state.ui.tools = normalizeToolSettings({ ...state.ui.tools, searchProvider: els.toolsSearchProvider.value });
    savePrefs();
    syncToolsPanel();
  });
  els.toolsSearxngUrl.addEventListener('input', () => {
    state.ui.tools = normalizeToolSettings({ ...state.ui.tools, searxngUrl: els.toolsSearxngUrl.value.trim() });
    savePrefs();
  });
  els.toolsReaderProxy.addEventListener('input', () => {
    state.ui.tools = normalizeToolSettings({ ...state.ui.tools, readerProxy: els.toolsReaderProxy.value.trim() });
    savePrefs();
  });
  els.toolsImageEndpoint.addEventListener('change', () => {
    state.ui.tools = normalizeToolSettings({ ...state.ui.tools, imageEndpointId: els.toolsImageEndpoint.value });
    savePrefs();
    updateToolsImageHint();
  });
  els.toolsImageModel.addEventListener('input', () => {
    state.ui.tools = normalizeToolSettings({ ...state.ui.tools, imageModel: els.toolsImageModel.value.trim() });
    savePrefs();
    updateToolsImageHint();
  });
  els.quickImageForm.addEventListener('submit', handleQuickImageSubmit);

  // Global
  document.addEventListener('keydown', handleGlobalKeydown);
  window.addEventListener('resize', () => {
    if (!isMobile()) state.ui.sidebarOpen = false;
    syncOverlayDom();
    autoGrowComposer();
  });
  window.addEventListener('beforeunload', () => {
    if (state.streaming) {
      try {
        state.streaming.controller.abort();
      } catch {
        /* ignore */
      }
    }
  });
}

function bindRangePair(rangeEl, numberEl, valueEl, key, min, max) {
  rangeEl.addEventListener('input', () => {
    const value = clamp(rangeEl.value, min, max, min);
    numberEl.value = value.toFixed(2);
    valueEl.textContent = value.toFixed(2);
    updateActiveSettings({ [key]: value });
  });
  numberEl.addEventListener('input', () => {
    if (numberEl.value === '') return;
    const raw = Number(numberEl.value);
    if (!Number.isFinite(raw)) return;
    const value = clamp(raw, min, max, min);
    rangeEl.value = String(value);
    valueEl.textContent = value.toFixed(2);
    updateActiveSettings({ [key]: value });
  });
  numberEl.addEventListener('change', () => {
    const raw = Number(numberEl.value);
    const fallback = currentSettings()[key] ?? min;
    const value = numberEl.value === '' || !Number.isFinite(raw) ? fallback : clamp(raw, min, max, fallback);
    numberEl.value = value.toFixed(2);
    rangeEl.value = String(value);
    valueEl.textContent = value.toFixed(2);
    updateActiveSettings({ [key]: value });
  });
}

function bindIntegerInput(inputEl, key, min, max) {
  inputEl.addEventListener('input', () => {
    if (inputEl.value === '') return;
    const raw = Number(inputEl.value);
    if (!Number.isFinite(raw)) return;
    if (raw < min || raw > max) return;
    updateActiveSettings({ [key]: Math.round(raw) });
  });
  inputEl.addEventListener('change', () => {
    const raw = Number(inputEl.value);
    const fallback = currentSettings()[key] ?? min;
    const value = inputEl.value === '' || !Number.isFinite(raw) ? fallback : clamp(Math.round(raw), min, max, fallback);
    inputEl.value = String(value);
    updateActiveSettings({ [key]: value });
  });
}

/* -------------------------------------------------------------------------- */
/* Boot                                                                       */
/* -------------------------------------------------------------------------- */

async function init() {
  cacheEls();
  hydrateIcons();
  state.ui = loadPrefs();
  state.ui.sidebarOpen = false;
  state.ui.drawerOpen = false;
  state.ui.tools = normalizeToolSettings(state.ui.tools);
  state.pendingImages = [];
  renderComposerAttachments();
  state.collapsedFolders = new Set(state.ui.collapsedFolders || []);
  applyTheme();
  updateShortcutLabels();
  bindEvents();

  await loadWorkspace();

  renderAll();
  updateComposerState();

  // Probe enabled endpoints after the first paint so the shell is usable immediately.
  if (state.endpoints.some((endpoint) => endpoint.enabled)) {
    refreshAllModels().catch(() => {});
  } else {
    ensureSelection();
    renderTopbar();
    renderWelcome();
    renderModelsPanel();
    updateComposerState();
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init, { once: true });
} else {
  init();
}

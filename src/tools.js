/**
 * RomanChat browser-side tools.
 *
 * Tools run entirely in the browser and are offered to models through native
 * function/tool calling (OpenAI-compatible + Ollama), or through the built-in
 * demo agent. Every tool is CORS-friendly and needs no extra API key:
 *
 *  - get_weather      Open-Meteo geocoding + forecast
 *  - web_search       DuckDuckGo Instant Answer + Wikipedia, or a SearXNG URL
 *  - fetch_url        direct fetch when CORS allows, optional reader proxy fallback
 *  - generate_image   built-in procedural SVG art, or an OpenAI-compatible
 *                     /images/generations endpoint configured in Tools
 */

import {
  ProviderError,
  buildHeaders,
  classifyHttpError,
  isDemoEndpoint,
  normalizeBaseUrl,
} from './providers.js';

export const TOOL_LABELS = Object.freeze({
  get_weather: 'Weather',
  web_search: 'Web search',
  fetch_url: 'Read page',
  generate_image: 'Image generation',
});

export const DEFAULT_TOOL_SETTINGS = Object.freeze({
  weather: true,
  search: true,
  browse: true,
  image: true,
  searchProvider: 'builtin',
  searxngUrl: '',
  readerProxy: 'https://r.jina.ai/',
  imageEndpointId: '',
  imageModel: '',
});

export function normalizeToolSettings(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  return {
    weather: source.weather !== false,
    search: source.search !== false,
    browse: source.browse !== false,
    image: source.image !== false,
    searchProvider: source.searchProvider === 'searxng' ? 'searxng' : 'builtin',
    searxngUrl: typeof source.searxngUrl === 'string' ? source.searxngUrl.trim() : '',
    readerProxy:
      source.readerProxy === undefined || source.readerProxy === null
        ? DEFAULT_TOOL_SETTINGS.readerProxy
        : String(source.readerProxy).trim(),
    imageEndpointId: typeof source.imageEndpointId === 'string' ? source.imageEndpointId : '',
    imageModel: typeof source.imageModel === 'string' ? source.imageModel.trim() : '',
  };
}

export function getToolSchemas(enabled = {}) {
  const list = [];
  if (enabled.weather !== false) {
    list.push({
      type: 'function',
      function: {
        name: 'get_weather',
        description:
          'Get current weather conditions and a 3-day forecast for a city or place. Use this whenever the user asks about weather, temperature, rain, snow, wind, or forecast.',
        parameters: {
          type: 'object',
          properties: {
            location: { type: 'string', description: 'City or place name, e.g. "Rome" or "Austin, Texas".' },
            units: {
              type: 'string',
              enum: ['metric', 'imperial'],
              description: 'Temperature units. Defaults to metric (°C, km/h).',
            },
          },
          required: ['location'],
        },
      },
    });
  }
  if (enabled.search !== false) {
    list.push({
      type: 'function',
      function: {
        name: 'web_search',
        description:
          'Search the web for current information, facts, or news. Returns titles, snippets, and URLs from DuckDuckGo and Wikipedia (or your configured SearXNG instance).',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search query.' },
            max_results: { type: 'integer', minimum: 1, maximum: 8, description: 'How many results to return (default 5).' },
          },
          required: ['query'],
        },
      },
    });
  }
  if (enabled.browse !== false) {
    list.push({
      type: 'function',
      function: {
        name: 'fetch_url',
        description:
          'Read a public web page and return its readable text. Use this after a search or when the user shares a URL and asks what it says.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'Public http(s) URL to read.' },
            max_chars: { type: 'integer', minimum: 500, maximum: 12000, description: 'Maximum characters to return (default 6000).' },
          },
          required: ['url'],
        },
      },
    });
  }
  if (enabled.image !== false) {
    list.push({
      type: 'function',
      function: {
        name: 'generate_image',
        description:
          'Generate an image from a text prompt and show it to the user. Uses the image endpoint/model configured in Tools, or the built-in local illustration generator.',
        parameters: {
          type: 'object',
          properties: {
            prompt: { type: 'string', description: 'Detailed description of the image to create.' },
            aspect: { type: 'string', enum: ['square', 'landscape', 'portrait'], description: 'Image shape (default square).' },
            style: { type: 'string', description: 'Optional style hint, e.g. watercolor, cinematic, pixel art.' },
          },
          required: ['prompt'],
        },
      },
    });
  }
  return list;
}

/* -------------------------------------------------------------------------- */
/* Shared helpers                                                             */
/* -------------------------------------------------------------------------- */

class ToolRequestError extends Error {
  constructor(message, code = 'REQUEST') {
    super(message);
    this.name = 'ToolRequestError';
    this.code = code;
  }
}

function toolError(prefix, error) {
  const message = error?.message || String(error || 'Unknown error');
  const errorText = `${prefix}: ${message}`;
  return { ok: false, error: errorText, summary: message, text: `Tool error — ${errorText}` };
}

function truncateText(text, max) {
  const value = String(text ?? '').trim();
  if (value.length <= max) return value;
  return `${value.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

async function fetchText(
  url,
  { method = 'GET', headers = {}, body = null, signal = null, timeoutMs = 20_000, fetchImpl = globalThis.fetch } = {},
) {
  if (typeof fetchImpl !== 'function') {
    throw new ToolRequestError('This browser does not provide fetch().', 'NETWORK');
  }
  const controller = new AbortController();
  let timedOut = false;
  let timer = null;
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
  timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, Math.max(1, timeoutMs));
  try {
    const response = await fetchImpl(url, {
      method,
      headers,
      body,
      signal: controller.signal,
      redirect: 'follow',
    });
    const text = await response.text();
    return { response, text };
  } catch (error) {
    if (timedOut) {
      throw new ToolRequestError(`The request timed out after ${Math.max(1, Math.round(timeoutMs / 1000))}s.`, 'TIMEOUT');
    }
    if (signal?.aborted) throw new ToolRequestError('Cancelled by the user.', 'ABORTED');
    if (error?.name === 'AbortError') throw new ToolRequestError('The request was aborted.', 'ABORTED');
    if (error instanceof TypeError) {
      throw new ToolRequestError('Network or CORS error — the browser could not reach the service.', 'NETWORK');
    }
    throw new ToolRequestError(error?.message || 'Request failed.', 'REQUEST');
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function parseJsonOrThrow(text, label) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new ToolRequestError(`${label} returned a non-JSON response.`, 'BAD_RESPONSE');
  }
}

const ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
};

export function decodeHtmlEntities(text) {
  return String(text ?? '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity) => {
    const key = entity.toLowerCase();
    if (key.startsWith('#x')) {
      const code = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    if (key.startsWith('#')) {
      const code = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : match;
    }
    return Object.prototype.hasOwnProperty.call(ENTITY_MAP, key) ? ENTITY_MAP[key] : match;
  });
}

export function stripHtml(text) {
  return decodeHtmlEntities(
    String(text ?? '')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

export function htmlToReadableText(html, maxChars = 6000) {
  const raw = String(html ?? '');
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(raw);
  const title = titleMatch ? decodeHtmlEntities(stripHtml(titleMatch[1])).trim() : '';
  let body = raw
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section|\/article|\/blockquote|\/pre)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  body = decodeHtmlEntities(body)
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .replace(/\n{2,}/g, '\n\n')
    .trim();
  const truncated = body.length > maxChars;
  return { title, text: body.slice(0, maxChars), truncated };
}

export function isPrivateHostname(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '::1' || host === '::' || host === '0.0.0.0') return true;
  if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  if (/^(fc|fd|fe80:)/i.test(host)) return true;
  return false;
}

export function validatePublicUrl(raw) {
  let url;
  try {
    url = new URL(String(raw ?? '').trim());
  } catch {
    return { ok: false, error: 'That is not a valid URL.' };
  }
  if (!['http:', 'https:'].includes(url.protocol)) {
    return { ok: false, error: 'Only http:// and https:// URLs can be read.' };
  }
  if (url.username || url.password) {
    return { ok: false, error: 'URLs with embedded credentials are not allowed.' };
  }
  if (isPrivateHostname(url.hostname)) {
    return { ok: false, error: 'Local, private-network, and link-local URLs are blocked for safety.' };
  }
  return { ok: true, url: url.toString() };
}

/* -------------------------------------------------------------------------- */
/* Weather (Open-Meteo)                                                       */
/* -------------------------------------------------------------------------- */

const WMO_WEATHER = {
  0: 'Clear sky',
  1: 'Mainly clear',
  2: 'Partly cloudy',
  3: 'Overcast',
  45: 'Fog',
  48: 'Depositing rime fog',
  51: 'Light drizzle',
  53: 'Moderate drizzle',
  55: 'Dense drizzle',
  56: 'Light freezing drizzle',
  57: 'Dense freezing drizzle',
  61: 'Slight rain',
  63: 'Moderate rain',
  65: 'Heavy rain',
  66: 'Light freezing rain',
  67: 'Heavy freezing rain',
  71: 'Slight snow',
  73: 'Moderate snow',
  75: 'Heavy snow',
  77: 'Snow grains',
  80: 'Slight rain showers',
  81: 'Moderate rain showers',
  82: 'Violent rain showers',
  85: 'Slight snow showers',
  86: 'Heavy snow showers',
  95: 'Thunderstorm',
  96: 'Thunderstorm with slight hail',
  99: 'Thunderstorm with heavy hail',
};

export function weatherCodeLabel(code) {
  return WMO_WEATHER[Number(code)] || 'Unknown conditions';
}

function unitSymbols(units) {
  return units === 'imperial'
    ? { temp: '°F', wind: 'mph', precip: 'in' }
    : { temp: '°C', wind: 'km/h', precip: 'mm' };
}

export async function getWeather(
  { location, units = 'metric' } = {},
  { signal = null, fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {},
) {
  const placeQuery = String(location ?? '').trim();
  if (!placeQuery) {
    return toolError('Weather lookup failed', new Error('A location (city or place) is required.'));
  }
  const unitSystem = units === 'imperial' ? 'imperial' : 'metric';
  const symbols = unitSymbols(unitSystem);

  try {
    const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(placeQuery)}&count=1&language=en&format=json`;
    const geoResult = await fetchText(geoUrl, {
      headers: { Accept: 'application/json' },
      signal,
      timeoutMs,
      fetchImpl,
    });
    if (!geoResult.response.ok) {
      throw new ToolRequestError(`Open-Meteo geocoding returned HTTP ${geoResult.response.status}.`, 'HTTP');
    }
    const geo = parseJsonOrThrow(geoResult.text, 'Open-Meteo geocoding');
    const place = Array.isArray(geo?.results) ? geo.results[0] : null;
    if (!place) {
      return toolError(
        'Weather lookup failed',
        new Error(`No place named “${placeQuery}” was found. Try a nearby larger city or include the country.`),
      );
    }

    const latitude = Number(place.latitude);
    const longitude = Number(place.longitude);
    const params = new URLSearchParams({
      latitude: String(latitude),
      longitude: String(longitude),
      current:
        'temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
      timezone: 'auto',
      forecast_days: '3',
    });
    if (unitSystem === 'imperial') {
      params.set('temperature_unit', 'fahrenheit');
      params.set('wind_speed_unit', 'mph');
      params.set('precipitation_unit', 'inch');
    }

    const forecastUrl = `https://api.open-meteo.com/v1/forecast?${params.toString()}`;
    const forecastResult = await fetchText(forecastUrl, {
      headers: { Accept: 'application/json' },
      signal,
      timeoutMs,
      fetchImpl,
    });
    if (!forecastResult.response.ok) {
      throw new ToolRequestError(`Open-Meteo forecast returned HTTP ${forecastResult.response.status}.`, 'HTTP');
    }
    const forecast = parseJsonOrThrow(forecastResult.text, 'Open-Meteo forecast');
    const current = forecast?.current || {};
    const daily = forecast?.daily || {};
    const placeName = [place.name, place.admin1, place.country].filter(Boolean).join(', ');
    const currentLabel = weatherCodeLabel(current.weather_code);
    const lines = [
      `Weather for ${placeName} (${latitude.toFixed(2)}, ${longitude.toFixed(2)})`,
      '',
      `Current: ${current.temperature_2m}${symbols.temp} (feels like ${current.apparent_temperature}${symbols.temp}), ${currentLabel.toLowerCase()}, humidity ${current.relative_humidity_2m}%, wind ${current.wind_speed_10m} ${symbols.wind}, precipitation ${current.precipitation} ${symbols.precip}.`,
    ];
    const days = Array.isArray(daily.time) ? daily.time : [];
    if (days.length) {
      lines.push('', 'Forecast:');
      days.forEach((date, index) => {
        const code = Array.isArray(daily.weather_code) ? daily.weather_code[index] : null;
        const low = Array.isArray(daily.temperature_2m_min) ? daily.temperature_2m_min[index] : null;
        const high = Array.isArray(daily.temperature_2m_max) ? daily.temperature_2m_max[index] : null;
        const rain = Array.isArray(daily.precipitation_probability_max)
          ? daily.precipitation_probability_max[index]
          : null;
        lines.push(
          `- ${date}: ${weatherCodeLabel(code).toLowerCase()}, ${low}${symbols.temp} to ${high}${symbols.temp}${rain != null ? `, precipitation chance ${rain}%` : ''}`,
        );
      });
    }
    lines.push('', 'Source: Open-Meteo (open-meteo.com)');
    const text = lines.join('\n');
    const summary = `${place.name}: ${current.temperature_2m}${symbols.temp}, ${currentLabel.toLowerCase()}`;
    return {
      ok: true,
      text,
      summary,
      data: { place, current, daily, units: unitSystem },
      sources: [{ title: 'Open-Meteo', url: 'https://open-meteo.com/' }],
    };
  } catch (error) {
    if (error?.code === 'ABORTED') throw error;
    return toolError('Weather lookup failed', error);
  }
}

/* -------------------------------------------------------------------------- */
/* Web search (DuckDuckGo Instant Answer + Wikipedia, or SearXNG)             */
/* -------------------------------------------------------------------------- */

function normalizeResultUrl(raw) {
  try {
    const url = new URL(String(raw || ''));
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch {
    return '';
  }
}

async function duckDuckGoSearch(query, limit, { signal, fetchImpl, timeoutMs }) {
  const url = `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`;
  const { response, text } = await fetchText(url, {
    headers: { Accept: 'application/json' },
    signal,
    timeoutMs,
    fetchImpl,
  });
  if (!response.ok) throw new ToolRequestError(`DuckDuckGo returned HTTP ${response.status}.`, 'HTTP');
  const data = parseJsonOrThrow(text, 'DuckDuckGo');
  const results = [];
  if (data?.AbstractText) {
    results.push({
      title: data.Heading || `DuckDuckGo: ${query}`,
      url: normalizeResultUrl(data.AbstractURL) || 'https://duckduckgo.com/',
      snippet: stripHtml(data.AbstractText),
      source: 'DuckDuckGo',
    });
  }
  if (data?.Answer) {
    results.push({
      title: `Instant answer: ${query}`,
      url: normalizeResultUrl(data.AbstractURL) || 'https://duckduckgo.com/',
      snippet: stripHtml(data.Answer),
      source: 'DuckDuckGo',
    });
  }
  const flatten = (topics) => {
    for (const item of Array.isArray(topics) ? topics : []) {
      if (item && Array.isArray(item.Topics)) flatten(item.Topics);
      else if (item && item.Text) {
        results.push({
          title: stripHtml(item.Text).split(' - ')[0].slice(0, 120) || 'Related topic',
          url: normalizeResultUrl(item.FirstURL) || 'https://duckduckgo.com/',
          snippet: stripHtml(item.Text),
          source: 'DuckDuckGo',
        });
      }
    }
  };
  flatten(data?.RelatedTopics);
  return results.slice(0, limit);
}

async function wikipediaSearch(query, limit, { signal, fetchImpl, timeoutMs }) {
  const params = new URLSearchParams({
    action: 'query',
    list: 'search',
    srsearch: query,
    srlimit: String(limit),
    format: 'json',
    origin: '*',
  });
  const url = `https://en.wikipedia.org/w/api.php?${params.toString()}`;
  const { response, text } = await fetchText(url, {
    headers: { Accept: 'application/json' },
    signal,
    timeoutMs,
    fetchImpl,
  });
  if (!response.ok) throw new ToolRequestError(`Wikipedia returned HTTP ${response.status}.`, 'HTTP');
  const data = parseJsonOrThrow(text, 'Wikipedia');
  const hits = Array.isArray(data?.query?.search) ? data.query.search : [];
  return hits.slice(0, limit).map((hit) => ({
    title: String(hit.title || 'Wikipedia article'),
    url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(hit.title || '').replace(/ /g, '_'))}`,
    snippet: stripHtml(hit.snippet || ''),
    source: 'Wikipedia',
  }));
}

function searxngSearchUrl(baseUrl, query) {
  let base = String(baseUrl || '').trim();
  if (!base) throw new ToolRequestError('No SearXNG URL is configured.', 'CONFIG');
  if (!/^https?:\/\//i.test(base)) base = `https://${base}`;
  const url = new URL(base);
  if (!['http:', 'https:'].includes(url.protocol)) throw new ToolRequestError('SearXNG URL must use http:// or https://.', 'CONFIG');
  if (!/\/search\/?$/i.test(url.pathname)) url.pathname = `${url.pathname.replace(/\/+$/, '')}/search`;
  url.searchParams.set('q', query);
  url.searchParams.set('format', 'json');
  url.searchParams.set('categories', 'general');
  return url.toString();
}

async function searxngSearch(baseUrl, query, limit, { signal, fetchImpl, timeoutMs }) {
  const url = searxngSearchUrl(baseUrl, query);
  const { response, text } = await fetchText(url, {
    headers: { Accept: 'application/json' },
    signal,
    timeoutMs,
    fetchImpl,
  });
  if (!response.ok) throw new ToolRequestError(`SearXNG returned HTTP ${response.status}.`, 'HTTP');
  const data = parseJsonOrThrow(text, 'SearXNG');
  const results = (Array.isArray(data?.results) ? data.results : [])
    .map((item) => ({
      title: stripHtml(item.title || '') || normalizeResultUrl(item.url) || 'Result',
      url: normalizeResultUrl(item.url),
      snippet: stripHtml(item.content || item.snippet || '').slice(0, 340),
      source: 'SearXNG',
    }))
    .filter((item) => item.url);
  return results.slice(0, limit);
}

export async function webSearch(
  { query, max_results = 5 } = {},
  { signal = null, settings = {}, fetchImpl = globalThis.fetch, timeoutMs = 15_000 } = {},
) {
  const q = String(query ?? '').trim();
  if (!q) return toolError('Search failed', new Error('A search query is required.'));
  const limit = Math.min(8, Math.max(1, Number.parseInt(max_results, 10) || 5));
  const toolSettings = normalizeToolSettings(settings);
  const warnings = [];

  if (toolSettings.searchProvider === 'searxng' && toolSettings.searxngUrl) {
    try {
      const results = await searxngSearch(toolSettings.searxngUrl, q, limit, { signal, fetchImpl, timeoutMs });
      if (results.length) {
        return formatSearchResponse(q, results, ['SearXNG'], warnings);
      }
      warnings.push('SearXNG returned no results, so the built-in search was used.');
    } catch (error) {
      if (error?.code === 'ABORTED') throw error;
      warnings.push(`SearXNG failed (${error.message}), so the built-in search was used.`);
    }
  }

  const settled = await Promise.allSettled([
    duckDuckGoSearch(q, limit, { signal, fetchImpl, timeoutMs }),
    wikipediaSearch(q, limit, { signal, fetchImpl, timeoutMs }),
  ]);
  const results = [];
  const sources = [];
  const seen = new Set();
  const addResults = (items, source) => {
    let used = false;
    for (const item of items) {
      if (!item.url || seen.has(item.url)) continue;
      seen.add(item.url);
      results.push(item);
      used = true;
      if (results.length >= limit) break;
    }
    if (used) sources.push(source);
  };
  for (const [index, outcome] of settled.entries()) {
    const name = index === 0 ? 'DuckDuckGo' : 'Wikipedia';
    if (outcome.status === 'fulfilled') addResults(outcome.value, name);
    else {
      if (outcome.reason?.code === 'ABORTED') throw outcome.reason;
      warnings.push(`${name} failed (${outcome.reason?.message || 'unavailable'}).`);
    }
  }
  if (results.length === 0) {
    return toolError(
      'Search failed',
      new Error(warnings.join(' ') || 'No results were returned.'),
    );
  }
  return formatSearchResponse(q, results, sources, warnings);
}

function formatSearchResponse(query, results, sources, warnings) {
  const lines = [`Search results for “${query}”:`, ''];
  results.forEach((result, index) => {
    lines.push(`${index + 1}. ${result.title} [${result.source}]`);
    if (result.snippet) lines.push(`   ${result.snippet}`);
    lines.push(`   ${result.url}`, '');
  });
  if (warnings.length) lines.push(`Notes: ${warnings.join(' ')}`, '');
  lines.push(`Sources: ${sources.join(', ')}`);
  return {
    ok: true,
    summary: `${results.length} result${results.length === 1 ? '' : 's'} for “${truncateText(query, 46)}”`,
    text: lines.join('\n').trim(),
    data: { results },
    sources: results.map((result) => ({ title: result.title, url: result.url })),
  };
}

/* -------------------------------------------------------------------------- */
/* Page reader                                                                */
/* -------------------------------------------------------------------------- */

export function buildReaderProxyUrl(proxy, targetUrl) {
  const base = String(proxy || '').trim();
  if (!base) return '';
  if (base.includes('{url}')) return base.replace('{url}', targetUrl);
  return `${base.replace(/\/+$/, '')}/${targetUrl}`;
}

export async function fetchUrl(
  { url, max_chars = 6000 } = {},
  { signal = null, settings = {}, fetchImpl = globalThis.fetch, timeoutMs = 20_000 } = {},
) {
  const checked = validatePublicUrl(url);
  if (!checked.ok) return toolError('Page read failed', new Error(checked.error));
  const toolSettings = normalizeToolSettings(settings);
  const maxChars = Math.min(12_000, Math.max(500, Number.parseInt(max_chars, 10) || 6000));
  let directError = '';

  try {
    const { response, text } = await fetchText(checked.url, {
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,application/json;q=0.8,*/*;q=0.5',
      },
      signal,
      timeoutMs,
      fetchImpl,
    });
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    const binary = /^(image|audio|video)\/|application\/pdf|application\/octet-stream/.test(contentType);
    if (response.ok && !binary) {
      const looksHtml = contentType.includes('html') || /<html|<body|<article|<main|<p[\s>]/i.test(text);
      if (looksHtml) {
        const readable = htmlToReadableText(text, maxChars);
        const title = readable.title || checked.url;
        const header = `Page: ${title}\nURL: ${checked.url}\nFetched via: direct browser fetch\n\n`;
        return {
          ok: true,
          summary: `Read “${truncateText(title, 50)}” (${readable.text.length} chars)`,
          text: `${header}${readable.text}${readable.truncated ? '\n\n[Content truncated]' : ''}`,
          data: { url: checked.url, title, via: 'direct', truncated: readable.truncated },
          sources: [{ title, url: checked.url }],
        };
      }
      const plain = text.trim().slice(0, maxChars);
      if (plain) {
        return {
          ok: true,
          summary: `Read ${checked.url} (${plain.length} chars)`,
          text: `URL: ${checked.url}\nFetched via: direct browser fetch\n\n${plain}${text.trim().length > maxChars ? '\n\n[Content truncated]' : ''}`,
          data: { url: checked.url, title: checked.url, via: 'direct', truncated: text.trim().length > maxChars },
          sources: [{ title: checked.url, url: checked.url }],
        };
      }
      directError = 'The page returned no readable text.';
    } else if (response.ok && binary) {
      directError = `Unsupported content type (${contentType.split(';')[0]}).`;
    } else {
      directError = `Direct fetch returned HTTP ${response.status}${contentType ? ` (${contentType.split(';')[0]})` : ''}.`;
    }
  } catch (error) {
    if (error?.code === 'ABORTED') throw error;
    directError = error?.message || 'Direct fetch failed.';
  }

  const proxy = toolSettings.readerProxy;
  if (proxy) {
    try {
      const proxyUrl = buildReaderProxyUrl(proxy, checked.url);
      const parsedProxy = new URL(proxyUrl);
      if (!['http:', 'https:'].includes(parsedProxy.protocol)) {
        throw new ToolRequestError('Reader proxy URL must use http:// or https://.', 'CONFIG');
      }
      const { response, text } = await fetchText(proxyUrl, {
        headers: { Accept: 'text/plain' },
        signal,
        timeoutMs: Math.max(timeoutMs, 30_000),
        fetchImpl,
      });
      if (!response.ok) throw new ToolRequestError(`Reader proxy returned HTTP ${response.status}.`, 'HTTP');
      const clean = text.trim();
      if (!clean) throw new ToolRequestError('Reader proxy returned an empty page.', 'BAD_RESPONSE');
      const clipped = clean.slice(0, maxChars);
      const title = (/^Title:\s*(.+)$/im.exec(clean) || [])[1]?.trim() || checked.url;
      return {
        ok: true,
        summary: `Read “${truncateText(title, 50)}” via reader proxy`,
        text: `Page: ${title}\nURL: ${checked.url}\nFetched via: reader proxy (${proxy}) because direct browser access failed (${directError})\n\n${clipped}${clean.length > maxChars ? '\n\n[Content truncated]' : ''}`,
        data: { url: checked.url, title, via: 'reader-proxy', truncated: clean.length > maxChars },
        sources: [{ title, url: checked.url }],
      };
    } catch (error) {
      if (error?.code === 'ABORTED') throw error;
      return toolError(
        'Page read failed',
        new Error(`${checked.url} — direct fetch: ${directError} Reader proxy: ${error.message}`),
      );
    }
  }

  return toolError(
    'Page read failed',
    new Error(`${checked.url} — ${directError} Tip: many sites block browser CORS; configure a reader proxy in Tools.`),
  );
}

/* -------------------------------------------------------------------------- */
/* Image generation                                                           */
/* -------------------------------------------------------------------------- */

function hashString(text) {
  let hash = 2166136261;
  const value = String(text || '');
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function toBase64Utf8(text) {
  if (typeof btoa === 'function') {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
  }
  return Buffer.from(text, 'utf8').toString('base64');
}

const LOCAL_PALETTES = {
  sunset: { sky: ['#2b1b4d', '#c65f4a', '#f6b26b'], sun: '#ffe2a8', far: '#6b3f66', mid: '#3b2a55', near: '#1f1938', accent: '#ffd28a' },
  ocean: { sky: ['#0b2545', '#1d6f8f', '#7fc8d8'], sun: '#fff1c1', far: '#17506b', mid: '#0f3d58', near: '#082a40', accent: '#9be7f2' },
  forest: { sky: ['#0f2f2b', '#1f6f5c', '#8fcf9a'], sun: '#f7efc0', far: '#235c4e', mid: '#17473c', near: '#0d2f29', accent: '#d7f0b2' },
  night: { sky: ['#070b1d', '#1a2352', '#4b3f8f'], sun: '#f3edd2', far: '#262c5c', mid: '#1a1f45', near: '#0c1027', accent: '#f4d78a' },
  city: { sky: ['#120d2b', '#5b2a86', '#ef7c8e'], sun: '#ffd9a0', far: '#2a1c4f', mid: '#1b1437', near: '#0d0a1f', accent: '#61e4ff' },
  roman: { sky: ['#2c1a14', '#a24b32', '#efb36b'], sun: '#ffe6ad', far: '#7b4336', mid: '#573027', near: '#2a1713', accent: '#ffd48a' },
};

export function generateLocalIllustration(prompt, aspect = 'square', style = '') {
  const cleanPrompt = String(prompt ?? '').trim() || 'a calm abstract landscape';
  const shape = ['square', 'landscape', 'portrait'].includes(aspect) ? aspect : 'square';
  const dimensions = shape === 'landscape' ? [1024, 640] : shape === 'portrait' ? [768, 1024] : [1024, 1024];
  const [width, height] = dimensions;
  const lower = `${cleanPrompt} ${style}`.toLowerCase();
  const seed = hashString(`${cleanPrompt}|${shape}|${style}`);
  const rand = mulberry32(seed);

  let scene = 'hills';
  let palette = LOCAL_PALETTES.sunset;
  if (/\b(space|galaxy|cosmos|planet|stars?|nebula|astronaut|sci-?fi)\b/.test(lower)) {
    scene = 'space';
    palette = LOCAL_PALETTES.night;
  } else if (/\b(ocean|sea|beach|wave|island|coast|harbor|harbour|sail)\b/.test(lower)) {
    scene = 'ocean';
    palette = LOCAL_PALETTES.ocean;
  } else if (/\b(forest|tree|wood|jungle|mountain|meadow|valley|lake|nature|garden)\b/.test(lower)) {
    scene = 'forest';
    palette = LOCAL_PALETTES.forest;
  } else if (/\b(city|skyline|urban|cyberpunk|neon|street|tokyo|metropolis)\b/.test(lower)) {
    scene = 'city';
    palette = LOCAL_PALETTES.city;
  } else if (/\b(roman|rome|temple|column|classical|colosseum|aqueduct|empire|ancient|marble)\b/.test(lower)) {
    scene = 'roman';
    palette = LOCAL_PALETTES.roman;
  } else if (/\b(night|moon|midnight|dark|star|dusk)\b/.test(lower)) {
    scene = 'space';
    palette = LOCAL_PALETTES.night;
  }

  const horizon = Math.round(height * (0.56 + rand() * 0.08));
  const sunX = Math.round(width * (0.2 + rand() * 0.6));
  const sunY = Math.round(height * (0.2 + rand() * 0.2));
  const sunRadius = Math.round(Math.min(width, height) * (0.075 + rand() * 0.035));
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`);
  parts.push(
    `<defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${palette.sky[0]}"/><stop offset="0.55" stop-color="${palette.sky[1]}"/><stop offset="1" stop-color="${palette.sky[2]}"/></linearGradient><radialGradient id="glow" cx="0.5" cy="0.5" r="0.5"><stop offset="0" stop-color="${palette.sun}" stop-opacity="0.55"/><stop offset="1" stop-color="${palette.sun}" stop-opacity="0"/></radialGradient><linearGradient id="ground" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${palette.mid}"/><stop offset="1" stop-color="${palette.near}"/></linearGradient></defs>`,
  );
  parts.push(`<rect width="${width}" height="${height}" fill="url(#sky)"/>`);

  const starCount = scene === 'space' || scene === 'city' ? 70 : 22;
  for (let i = 0; i < starCount; i++) {
    const x = Math.round(rand() * width);
    const y = Math.round(rand() * horizon * 0.9);
    const r = +(0.6 + rand() * 1.9).toFixed(1);
    parts.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="#fff" opacity="${(0.25 + rand() * 0.6).toFixed(2)}"/>`);
  }

  parts.push(`<circle cx="${sunX}" cy="${sunY}" r="${sunRadius * 3.4}" fill="url(#glow)"/>`);
  parts.push(`<circle cx="${sunX}" cy="${sunY}" r="${sunRadius}" fill="${palette.sun}"/>`);

  if (scene === 'space') {
    const px = Math.round(width * (0.68 + rand() * 0.12));
    const py = Math.round(height * (0.28 + rand() * 0.12));
    const pr = Math.round(Math.min(width, height) * 0.13);
    parts.push(`<circle cx="${px}" cy="${py}" r="${pr}" fill="${palette.far}"/>`);
    parts.push(`<ellipse cx="${px}" cy="${py}" rx="${Math.round(pr * 1.9)}" ry="${Math.round(pr * 0.42)}" fill="none" stroke="${palette.accent}" stroke-width="7" opacity="0.75" transform="rotate(-18 ${px} ${py})"/>`);
    parts.push(`<path d="M0 ${horizon + 50} Q ${width * 0.25} ${horizon - 90} ${width * 0.5} ${horizon + 10} T ${width} ${horizon - 40} L ${width} ${height} L 0 ${height} Z" fill="url(#ground)"/>`);
  } else if (scene === 'city') {
    let x = -20;
    let index = 0;
    while (x < width + 40) {
      const bw = Math.round(38 + rand() * 86);
      const bh = Math.round(height * (0.12 + rand() * 0.3));
      const top = horizon - bh;
      parts.push(`<rect x="${x}" y="${top}" width="${bw}" height="${height - top}" fill="${index % 2 ? palette.mid : palette.far}"/>`);
      for (let wy = top + 18; wy < height - 24; wy += 26) {
        for (let wx = x + 12; wx < x + bw - 12; wx += 22) {
          if (rand() > 0.42) {
            parts.push(`<rect x="${wx}" y="${wy}" width="9" height="12" fill="${rand() > 0.75 ? palette.accent : palette.accent}" opacity="${(0.35 + rand() * 0.55).toFixed(2)}"/>`);
          }
        }
      }
      x += bw + Math.round(4 + rand() * 10);
      index++;
    }
    parts.push(`<rect y="${height - 70}" width="${width}" height="70" fill="${palette.near}" opacity="0.8"/>`);
  } else if (scene === 'ocean') {
    for (let layer = 0; layer < 4; layer++) {
      const baseY = horizon + Math.round((height - horizon) * (0.08 + layer * 0.2));
      const amp = Math.round(14 + rand() * 24 + layer * 6);
      const color = [palette.far, palette.mid, palette.near, '#051a2b'][layer];
      let d = `M0 ${baseY}`;
      for (let x = 0; x <= width; x += 64) {
        d += ` Q ${x + 32} ${baseY + (rand() > 0.5 ? -amp : amp)} ${x + 64} ${baseY}`;
      }
      d += ` L ${width} ${height} L 0 ${height} Z`;
      parts.push(`<path d="${d}" fill="${color}" opacity="${(0.72 + layer * 0.07).toFixed(2)}"/>`);
    }
    parts.push(`<path d="M0 ${horizon} L ${width} ${horizon}" stroke="${palette.accent}" stroke-width="3" opacity="0.35"/>`);
  } else if (scene === 'roman') {
    const baseY = Math.round(height * 0.86);
    const cx = Math.round(width * 0.5);
    const templeW = Math.round(Math.min(width * 0.62, height * 0.62));
    const left = cx - Math.round(templeW / 2);
    const top = baseY - Math.round(templeW * 0.42);
    parts.push(`<rect y="${horizon}" width="${width}" height="${height - horizon}" fill="url(#ground)"/>`);
    parts.push(`<path d="M ${left - 24} ${top + 52} L ${cx} ${top - 8} L ${left + templeW + 24} ${top + 52} Z" fill="${palette.near}" opacity="0.92"/>`);
    parts.push(`<rect x="${left - 16}" y="${top + 52}" width="${templeW + 32}" height="18" fill="${palette.far}"/>`);
    const cols = 6;
    for (let i = 0; i < cols; i++) {
      const colX = left + Math.round((templeW / (cols - 1)) * i) - 9;
      parts.push(`<rect x="${colX}" y="${top + 76}" width="18" height="${baseY - top - 110}" fill="${palette.accent}" opacity="0.82"/>`);
      parts.push(`<rect x="${colX - 6}" y="${top + 72}" width="30" height="12" fill="${palette.far}"/>`);
      parts.push(`<rect x="${colX - 6}" y="${baseY - 40}" width="30" height="12" fill="${palette.far}"/>`);
    }
    parts.push(`<rect x="${left - 30}" y="${baseY - 28}" width="${templeW + 60}" height="18" fill="${palette.near}"/>`);
    parts.push(`<rect x="${left - 52}" y="${baseY - 10}" width="${templeW + 104}" height="14" fill="${palette.near}" opacity="0.9"/>`);
  } else {
    // Layered hills / forest
    const layers = [
      { color: palette.far, base: horizon + 10, amp: 110, step: 190 },
      { color: palette.mid, base: horizon + 90, amp: 90, step: 230 },
      { color: palette.near, base: height - 70, amp: 70, step: 280 },
    ];
    layers.forEach((layer, index) => {
      let d = `M0 ${height} L0 ${layer.base + Math.round(rand() * 40)}`;
      for (let x = 0; x <= width + layer.step; x += layer.step) {
        const peakX = x + layer.step / 2;
        const peakY = layer.base - Math.round(layer.amp * (0.4 + rand() * 0.6));
        d += ` Q ${peakX} ${peakY} ${x + layer.step} ${layer.base + Math.round(rand() * 30)}`;
      }
      d += ` L ${width} ${height} Z`;
      parts.push(`<path d="${d}" fill="${layer.color}" opacity="${(0.86 + index * 0.05).toFixed(2)}"/>`);
      if (scene === 'forest' && index < 2) {
        for (let t = 0; t < 9; t++) {
          const tx = Math.round(rand() * width);
          const ty = layer.base + Math.round(rand() * 26);
          const th = 34 + Math.round(rand() * 38);
          parts.push(`<path d="M ${tx} ${ty - th} L ${tx + th * 0.32} ${ty} L ${tx - th * 0.32} ${ty} Z" fill="${index === 0 ? palette.mid : palette.near}" opacity="0.9"/>`);
        }
      }
    });
  }

  // Soft foreground vignette and accent arc
  parts.push(`<rect width="${width}" height="${height}" fill="none" stroke="#000" stroke-opacity="0.18" stroke-width="28"/>`);
  if (rand() > 0.45) {
    parts.push(`<path d="M ${Math.round(width * 0.12)} ${Math.round(height * 0.82)} Q ${Math.round(width * 0.5)} ${Math.round(height * 0.62)} ${Math.round(width * 0.88)} ${Math.round(height * 0.82)}" fill="none" stroke="${palette.accent}" stroke-width="5" opacity="0.28" stroke-linecap="round"/>`);
  }
  parts.push('</svg>');
  const svg = parts.join('');
  const dataUrl = `data:image/svg+xml;base64,${toBase64Utf8(svg)}`;
  return {
    ok: true,
    summary: `Local illustration: ${truncateText(cleanPrompt, 52)}`,
    text: `Image generated with RomanChat's built-in local illustration generator and displayed to the user. Prompt: "${cleanPrompt}". Aspect: ${shape}${style ? `. Style: ${style}` : ''}. This is a procedural SVG illustration, not a photorealistic image.`,
    image: {
      dataUrl,
      alt: `Generated illustration: ${cleanPrompt}`,
      prompt: cleanPrompt,
      width,
      height,
      mimeType: 'image/svg+xml',
      provider: 'RomanChat local illustration',
      model: 'local-art',
      local: true,
    },
    sources: [],
  };
}

function imageSizeForAspect(aspect) {
  if (aspect === 'landscape') return { size: '1792x1024', width: 1792, height: 1024 };
  if (aspect === 'portrait') return { size: '1024x1792', width: 1024, height: 1792 };
  return { size: '1024x1024', width: 1024, height: 1024 };
}

function resolveImageTarget(toolSettings, ctx) {
  const endpoints = Array.isArray(ctx.endpoints) ? ctx.endpoints : [];
  const chatEndpoint = ctx.endpoint || null;
  const configuredId = toolSettings.imageEndpointId;
  const model = toolSettings.imageModel.trim();

  if (configuredId) {
    const target = endpoints.find((endpoint) => endpoint.id === configuredId && endpoint.enabled) || null;
    if (!target) {
      return { error: 'The image endpoint chosen in Tools → Image generation is missing or disabled.' };
    }
    if (isDemoEndpoint(target)) return { local: true };
    if (target.kind !== 'openai') {
      return { error: 'Ollama endpoints cannot generate images. Choose an OpenAI-compatible endpoint or the built-in local illustration generator.' };
    }
    if (!model) return { error: 'Set an image model in Tools → Image generation (for example dall-e-3 or a FLUX model).' };
    return { target, model };
  }

  // Auto mode: use the chat endpoint for real OpenAI-compatible image models
  // when configured; otherwise fall back to the built-in local illustrator.
  if (chatEndpoint && !isDemoEndpoint(chatEndpoint) && chatEndpoint.kind === 'openai' && model) {
    return { target: chatEndpoint, model };
  }
  return { local: true };
}

export async function generateImage(
  { prompt, aspect = 'square', style = '' } = {},
  ctx = {},
) {
  const cleanPrompt = String(prompt ?? '').trim();
  if (!cleanPrompt) return toolError('Image generation failed', new Error('A prompt is required.'));
  const shape = ['square', 'landscape', 'portrait'].includes(aspect) ? aspect : 'square';
  const cleanStyle = String(style ?? '').trim().slice(0, 160);
  const toolSettings = normalizeToolSettings(ctx.toolSettings || ctx.settings || {});
  const resolved = resolveImageTarget(toolSettings, ctx);

  if (resolved.error) return toolError('Image generation failed', new Error(resolved.error));
  if (resolved.local) {
    try {
      return generateLocalIllustration(cleanPrompt, shape, cleanStyle);
    } catch (error) {
      return toolError('Image generation failed', error);
    }
  }

  const { target, model } = resolved;
  const { signal = null, fetchImpl = globalThis.fetch, timeoutMs = 90_000 } = ctx;
  const fullPrompt = cleanStyle ? `${cleanPrompt}. Style: ${cleanStyle}` : cleanPrompt;
  const { size, width, height } = imageSizeForAspect(shape);

  try {
    const base = normalizeBaseUrl(target.baseUrl, 'openai');
    const url = `${base}/images/generations`;
    const headers = buildHeaders(target, { 'Content-Type': 'application/json', Accept: 'application/json' });
    const { response, text } = await fetchText(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model, prompt: fullPrompt, n: 1, size }),
      signal,
      timeoutMs,
      fetchImpl,
    });
    if (!response.ok) {
      let providerMessage = text;
      try {
        const parsed = JSON.parse(text);
        providerMessage = JSON.stringify(parsed);
      } catch {
        /* keep raw text */
      }
      const providerError = classifyHttpError(response.status, providerMessage, target, { phase: 'image' });
      throw new Error(`${providerError.diagnostic.title}: ${providerError.diagnostic.message}${providerError.diagnostic.detail ? ` — ${providerError.diagnostic.detail}` : ''}`);
    }
    const payload = parseJsonOrThrow(text, target.name || 'Image endpoint');
    if (payload?.error) {
      const message = typeof payload.error === 'string' ? payload.error : payload.error.message || JSON.stringify(payload.error);
      throw new Error(`Provider error: ${message}`);
    }
    const raw =
      (Array.isArray(payload?.data) && payload.data[0]) ||
      (Array.isArray(payload?.images) && payload.images[0]) ||
      (Array.isArray(payload?.output) && payload.output[0]) ||
      null;
    let dataUrl = '';
    let remoteUrl = '';
    if (typeof raw === 'string') {
      if (/^data:image\//i.test(raw)) dataUrl = raw;
      else if (/^https?:\/\//i.test(raw)) remoteUrl = raw;
    } else if (raw && typeof raw === 'object') {
      if (typeof raw.b64_json === 'string' && raw.b64_json) {
        dataUrl = `data:image/png;base64,${raw.b64_json}`;
      } else if (typeof raw.data_url === 'string' && /^data:image\//i.test(raw.data_url)) {
        dataUrl = raw.data_url;
      } else if (typeof raw.url === 'string' && /^https?:\/\//i.test(raw.url)) {
        remoteUrl = raw.url;
      } else if (typeof raw.image === 'string') {
        if (/^data:image\//i.test(raw.image)) dataUrl = raw.image;
        else if (/^https?:\/\//i.test(raw.image)) remoteUrl = raw.image;
      }
    }
    if (!dataUrl && !remoteUrl) {
      throw new Error('The image endpoint returned no image data (expected data[0].b64_json, data[0].url, or images[0]).');
    }
    if (!dataUrl && !/^https:\/\//i.test(remoteUrl)) {
      throw new Error('The image endpoint returned an insecure http:// image URL. Use an HTTPS endpoint or a b64_json response.');
    }
    const providerName = target.name || 'Image endpoint';
    return {
      ok: true,
      summary: `Generated image via ${providerName} · ${model}`,
      text: `Image generated with ${providerName} (model: ${model}) and displayed to the user. Prompt: "${cleanPrompt}". Aspect: ${shape}.`,
      image: {
        ...(dataUrl ? { dataUrl } : {}),
        ...(remoteUrl ? { url: remoteUrl } : {}),
        alt: `Generated image: ${cleanPrompt}`,
        prompt: cleanPrompt,
        width,
        height,
        mimeType: dataUrl ? (dataUrl.match(/^data:(image\/[a-z0-9.+-]+);/i) || [])[1] || 'image/png' : 'image/*',
        provider: providerName,
        model,
        local: false,
      },
      sources: [],
    };
  } catch (error) {
    if (error?.code === 'ABORTED') throw error;
    return toolError('Image generation failed', error);
  }
}

/* -------------------------------------------------------------------------- */
/* Dispatcher                                                                 */
/* -------------------------------------------------------------------------- */

export async function executeTool(name, args, ctx = {}) {
  const input = args && typeof args === 'object' ? args : {};
  try {
    if (name === 'get_weather') return await getWeather(input, ctx);
    if (name === 'web_search') return await webSearch(input, ctx);
    if (name === 'fetch_url') return await fetchUrl(input, ctx);
    if (name === 'generate_image') return await generateImage(input, ctx);
    return toolError('Tool error', new Error(`Unknown tool "${name}".`));
  } catch (error) {
    if (error?.code === 'ABORTED') throw error;
    return toolError(`${TOOL_LABELS[name] || name} failed`, error);
  }
}

export { ProviderError };

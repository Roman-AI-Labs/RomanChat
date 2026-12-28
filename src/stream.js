/**
 * RomanChat streaming layer.
 *
 * A unified ReadableStream reader for:
 *  - Ollama NDJSON streams (/api/chat)
 *  - OpenAI-style Server-Sent Events (data: {...}\n\n ... data: [DONE])
 *
 * Includes AbortSignal cancellation, idle-stream timeouts, partial-output
 * reporting on failure, and a requestAnimationFrame token batcher.
 */

import { normalizeToolCalls, normalizeUsage } from './providers.js';

export class StreamError extends Error {
  constructor(message, code = 'STREAM_ERROR', { detail = '', cause = null, partial = null, status = null } = {}) {
    super(message);
    this.name = 'StreamError';
    this.code = code;
    this.detail = detail;
    this.cause = cause;
    this.partial = partial;
    this.status = status;
  }
}

/* -------------------------------------------------------------------------- */
/* rAF token batching                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Batch string chunks and deliver them at most once per animation frame.
 * Falls back to setTimeout(16) outside the browser (or in tests).
 */
export function createTokenBatcher(onFlush, { raf = null, cancelRaf = null } = {}) {
  const rafFn =
    typeof raf === 'function'
      ? raf
      : typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame.bind(globalThis)
        : null;
  const cafFn =
    typeof cancelRaf === 'function'
      ? cancelRaf
      : rafFn && typeof globalThis.cancelAnimationFrame === 'function' && raf == null
        ? globalThis.cancelAnimationFrame.bind(globalThis)
        : clearTimeout;
  const scheduleFrame = rafFn || ((callback) => setTimeout(callback, 16));

  let buffer = '';
  let scheduled = false;
  let frame = null;

  const fire = () => {
    scheduled = false;
    frame = null;
    if (!buffer) return;
    const chunk = buffer;
    buffer = '';
    onFlush(chunk);
  };

  return {
    push(text) {
      if (text == null || text === '') return;
      buffer += String(text);
      if (!scheduled) {
        scheduled = true;
        frame = scheduleFrame(fire);
      }
    },
    flush() {
      if (scheduled) {
        try {
          cafFn(frame);
        } catch {
          /* ignore */
        }
        scheduled = false;
        frame = null;
      }
      if (buffer) {
        const chunk = buffer;
        buffer = '';
        onFlush(chunk);
      }
    },
    cancel() {
      if (scheduled) {
        try {
          cafFn(frame);
        } catch {
          /* ignore */
        }
      }
      scheduled = false;
      frame = null;
      buffer = '';
    },
    get pending() {
      return buffer;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* SSE parser                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Incremental Server-Sent Events parser. Handles chunk boundaries, CRLF,
 * comments, multi-line data fields, and event names. `onData(data, eventName)`
 * is called once per dispatched event.
 */
export function createSSEParser(onData) {
  let buffer = '';
  let dataLines = [];
  let eventName = null;

  const dispatch = () => {
    if (dataLines.length === 0) {
      eventName = null;
      return;
    }
    const data = dataLines.join('\n');
    const name = eventName || 'message';
    dataLines = [];
    eventName = null;
    onData(data, name);
  };

  const processLine = (rawLine) => {
    let line = rawLine;
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return; // comment / keep-alive
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    // id / retry are ignored — each chat request is independent.
  };

  return {
    push(chunk) {
      if (!chunk) return;
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        processLine(line);
      }
    },
    finish() {
      if (buffer.length) {
        const line = buffer;
        buffer = '';
        processLine(line);
      }
      dispatch();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Stream readers                                                             */
/* -------------------------------------------------------------------------- */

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
  return '';
}

function errorMessageFrom(error) {
  if (typeof error === 'string') return error;
  if (error && typeof error === 'object') {
    if (typeof error.message === 'string') return error.message;
    if (typeof error.detail === 'string') return error.detail;
    try {
      return JSON.stringify(error).slice(0, 300);
    } catch {
      /* ignore */
    }
  }
  return 'The provider reported an error while streaming.';
}

/**
 * Consume a streaming chat response.
 *
 * @param {Response} response
 * @param {'ollama'|'openai'} protocol
 * @param {object} handlers
 * @param {(text: string) => void} [handlers.onContent]
 * @param {(text: string) => void} [handlers.onReasoning]
 * @param {(result: object) => void} [handlers.onDone]
 * @param {AbortSignal} [handlers.signal]
 * @param {number} [handlers.idleTimeoutMs] - abort if no bytes arrive for this long (0 = off)
 * @returns {Promise<{content: string, reasoning: string, finishReason: string, usage: object|null, model: string|null}>}
 */
export async function readChatStream(response, protocol, handlers = {}) {
  const { onContent, onReasoning, onDone, signal = null, idleTimeoutMs = 0 } = handlers;

  if (protocol !== 'ollama' && protocol !== 'openai') {
    throw new StreamError(`Unsupported stream protocol: ${protocol}`, 'STREAM_ERROR');
  }

  const reader = response?.body?.getReader?.();
  if (!reader) {
    throw new StreamError(
      'The response did not include a readable body.',
      'BAD_RESPONSE',
      { detail: 'response.body is empty — the endpoint or proxy returned no stream.' },
    );
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let finishReason = null;
  let usage = null;
  let model = null;
  let ollamaToolCalls = [];
  const streamingToolCalls = new Map();
  let idleTimer = null;
  let idleTimedOut = false;
  let sawDoneMarker = false;
  let endedByDone = false;

  const partial = () => ({ content, reasoning });

  const emitContent = (text) => {
    if (!text) return;
    content += text;
    onContent?.(text);
  };
  const emitReasoning = (text) => {
    if (!text) return;
    reasoning += text;
    onReasoning?.(text);
  };

  const handleOllamaLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line) return;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new StreamError('The endpoint sent malformed NDJSON.', 'STREAM_ERROR', {
        detail: `Could not parse: ${line.slice(0, 180)}`,
        partial: partial(),
      });
    }
    if (!parsed || typeof parsed !== 'object') return;
    if (parsed.error) {
      throw new StreamError(errorMessageFrom(parsed.error), 'STREAM_ERROR', {
        detail: errorMessageFrom(parsed.error),
        partial: partial(),
      });
    }
    if (parsed.model) model = String(parsed.model);
    const message = parsed.message && typeof parsed.message === 'object' ? parsed.message : {};
    const thinking = contentToText(message.thinking ?? message.reasoning ?? parsed.thinking ?? '');
    const text = contentToText(message.content ?? parsed.response ?? '');
    if (thinking) emitReasoning(thinking);
    if (text) emitContent(text);
    const rawToolCalls = Array.isArray(message.tool_calls)
      ? message.tool_calls
      : Array.isArray(parsed.tool_calls)
        ? parsed.tool_calls
        : [];
    for (const rawCall of rawToolCalls) {
      const normalized = normalizeToolCalls([rawCall])[0];
      if (!normalized) continue;
      normalized.id = rawCall?.id || `call_ollama_${ollamaToolCalls.length + 1}`;
      ollamaToolCalls.push(normalized);
    }
    if (parsed.done === true) {
      finishReason = parsed.done_reason ? String(parsed.done_reason) : finishReason || 'stop';
      const normalized = normalizeUsage({
        prompt_tokens: parsed.prompt_eval_count,
        completion_tokens: parsed.eval_count,
      });
      if (normalized) usage = normalized;
    }
  };

  const processNdjson = (final) => {
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      handleOllamaLine(line);
    }
    if (final && buffer.trim()) {
      const line = buffer;
      buffer = '';
      handleOllamaLine(line);
    }
  };

  const handleOpenAIEvent = (data, eventName) => {
    const raw = data.trim();
    if (!raw) return;
    if (raw === '[DONE]') {
      sawDoneMarker = true;
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new StreamError('The endpoint sent malformed SSE data.', 'STREAM_ERROR', {
        detail: `Could not parse: ${raw.slice(0, 180)}`,
        partial: partial(),
      });
    }
    if (parsed == null || typeof parsed !== 'object') return;
    if (parsed.error) {
      const message = errorMessageFrom(parsed.error);
      throw new StreamError(message, 'STREAM_ERROR', {
        detail: message,
        partial: partial(),
      });
    }
    if (eventName === 'error') {
      const message = errorMessageFrom(parsed);
      throw new StreamError(message, 'STREAM_ERROR', { detail: message, partial: partial() });
    }
    if (parsed.model) model = String(parsed.model);
    const normalizedUsage = normalizeUsage(parsed.usage);
    if (normalizedUsage) usage = normalizedUsage;

    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
    if (!choice || typeof choice !== 'object') return;
    const delta = choice.delta && typeof choice.delta === 'object' ? choice.delta : choice.message && typeof choice.message === 'object' ? choice.message : {};

    const reasoningText = contentToText(
      delta.reasoning_content ?? delta.reasoning ?? delta.thinking ?? delta.reasoning_text ?? '',
    );
    const contentText = contentToText(delta.content ?? choice.text ?? '');
    if (reasoningText) emitReasoning(reasoningText);
    if (contentText) emitContent(contentText);

    const rawToolCalls = Array.isArray(delta.tool_calls)
      ? delta.tool_calls
      : Array.isArray(choice.tool_calls)
        ? choice.tool_calls
        : [];
    for (const partial of rawToolCalls) {
      if (!partial || typeof partial !== 'object') continue;
      const index = Number.isInteger(partial.index) ? partial.index : streamingToolCalls.size;
      let accumulator = streamingToolCalls.get(index);
      if (!accumulator) {
        accumulator = { id: '', name: '', arguments: '' };
        streamingToolCalls.set(index, accumulator);
      }
      if (partial.id) accumulator.id = String(partial.id);
      const fn = partial.function && typeof partial.function === 'object' ? partial.function : partial;
      if (typeof fn.name === 'string' && fn.name) accumulator.name += fn.name;
      const argsPart = fn.arguments;
      if (typeof argsPart === 'string') accumulator.arguments += argsPart;
      else if (argsPart && typeof argsPart === 'object') {
        try {
          accumulator.arguments += JSON.stringify(argsPart);
        } catch {
          /* ignore malformed argument fragment */
        }
      }
    }
    // Legacy OpenAI function_call deltas
    if (delta.function_call && typeof delta.function_call === 'object') {
      const index = 0;
      let accumulator = streamingToolCalls.get(index);
      if (!accumulator) {
        accumulator = { id: '', name: '', arguments: '' };
        streamingToolCalls.set(index, accumulator);
      }
      if (typeof delta.function_call.name === 'string') accumulator.name += delta.function_call.name;
      if (typeof delta.function_call.arguments === 'string') accumulator.arguments += delta.function_call.arguments;
    }

    if (choice.finish_reason != null && choice.finish_reason !== '') {
      finishReason = String(choice.finish_reason);
    }
  };

  const sse = createSSEParser(handleOpenAIEvent);

  const clearIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
  };
  const armIdle = () => {
    if (!(idleTimeoutMs > 0)) return;
    clearIdle();
    idleTimer = setTimeout(() => {
      idleTimedOut = true;
      try {
        reader.cancel('idle-timeout').catch(() => {});
      } catch {
        /* ignore */
      }
    }, idleTimeoutMs);
  };
  const onAbort = () => {
    try {
      reader.cancel('aborted').catch(() => {});
    } catch {
      /* ignore */
    }
  };

  if (signal) {
    if (signal.aborted) {
      try {
        await reader.cancel('aborted');
      } catch {
        /* ignore */
      }
      try {
        reader.releaseLock();
      } catch {
        /* ignore */
      }
      throw new StreamError('Generation stopped.', 'ABORTED', { partial: partial() });
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    armIdle();
    while (true) {
      if (signal?.aborted) {
        throw new StreamError('Generation stopped.', 'ABORTED', { partial: partial() });
      }
      const { value, done } = await reader.read();
      if (done) break;
      armIdle();
      if (value) {
        buffer += decoder.decode(value, { stream: true });
      }
      if (protocol === 'ollama') {
        processNdjson(false);
      } else {
        sse.push(buffer);
        buffer = '';
        if (sawDoneMarker) {
          endedByDone = true;
          try {
            reader.cancel('done').catch(() => {});
          } catch {
            /* ignore */
          }
          break;
        }
      }
    }

    if (!endedByDone) {
      const tail = decoder.decode();
      if (tail) buffer += tail;
      if (protocol === 'ollama') {
        processNdjson(true);
      } else {
        sse.push(buffer);
        buffer = '';
        if (!sawDoneMarker) sse.finish();
      }
    }

    if (signal?.aborted) {
      throw new StreamError('Generation stopped.', 'ABORTED', { partial: partial() });
    }
    if (idleTimedOut) {
      throw new StreamError('The stream stalled before the response finished.', 'TIMEOUT', {
        detail: `No data received for ${idleTimeoutMs} ms.`,
        partial: partial(),
      });
    }
  } catch (error) {
    if (error instanceof StreamError) {
      if (!error.partial) error.partial = partial();
      else error.partial = partial();
      throw error;
    }
    if (signal?.aborted) {
      throw new StreamError('Generation stopped.', 'ABORTED', { partial: partial(), cause: error });
    }
    if (idleTimedOut) {
      throw new StreamError('The stream stalled before the response finished.', 'TIMEOUT', {
        detail: `No data received for ${idleTimeoutMs} ms.`,
        partial: partial(),
        cause: error,
      });
    }
    throw new StreamError('The connection dropped before the response finished.', 'STREAM_INTERRUPTED', {
      detail: String(error?.message || error || ''),
      partial: partial(),
      cause: error,
    });
  } finally {
    clearIdle();
    if (signal) signal.removeEventListener('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }

  const finalizedToolCalls = [];
  if (protocol === 'openai' && streamingToolCalls.size > 0) {
    const ordered = [...streamingToolCalls.entries()].sort((a, b) => a[0] - b[0]);
    for (const [, accumulator] of ordered) {
      if (!accumulator.name) continue;
      finalizedToolCalls.push({
        id: accumulator.id || `call_${finalizedToolCalls.length + 1}`,
        name: accumulator.name,
        arguments: accumulator.arguments || '{}',
      });
    }
  }
  const toolCalls = protocol === 'ollama' ? ollamaToolCalls : finalizedToolCalls;
  const result = {
    content,
    reasoning,
    toolCalls,
    finishReason: finishReason || (toolCalls.length ? 'tool_calls' : 'stop'),
    usage,
    model,
  };
  onDone?.(result);
  return result;
}

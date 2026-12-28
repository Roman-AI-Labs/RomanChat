/**
 * RomanChat rendering layer.
 *
 * XSS-safe Markdown renderer. Untrusted text is never inserted as HTML:
 * every raw character passes through escapeHtml() (or a fixed, trusted tag
 * emitted by this module). Links are scheme-checked, raw HTML is escaped,
 * remote images are not auto-loaded, and provider reasoning is wrapped in
 * collapsible <details> blocks.
 */

const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => HTML_ESCAPES[char]);
}

export function escapeAttr(value) {
  return escapeHtml(value);
}

/**
 * Allow only http(s) and mailto links. Everything else (javascript:, data:,
 * vbscript:, control characters, protocol-relative URLs) is rejected.
 */
export function sanitizeUrl(raw) {
  if (raw == null) return null;
  let url = String(raw).trim();
  // Strip ASCII control characters and all whitespace; browsers ignore some of
  // these inside schemes (e.g. "java\nscript:"), so remove them before checking.
  url = url.replace(/[\u0000-\u0020\u007f]+/g, '');
  if (!url) return null;
  if (url.startsWith('//')) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url);
  if (scheme) {
    const name = scheme[1].toLowerCase();
    if (name !== 'http' && name !== 'https' && name !== 'mailto') return null;
    return url;
  }
  if (/^www\./i.test(url)) return `https://${url}`;
  return null;
}

const LANGUAGE_LABELS = {
  js: 'JavaScript',
  javascript: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  tsx: 'TSX',
  py: 'Python',
  python: 'Python',
  sh: 'Bash',
  bash: 'Bash',
  zsh: 'Shell',
  shell: 'Shell',
  console: 'Shell',
  json: 'JSON',
  jsonc: 'JSON',
  html: 'HTML',
  xml: 'XML',
  css: 'CSS',
  scss: 'SCSS',
  sql: 'SQL',
  md: 'Markdown',
  markdown: 'Markdown',
  yaml: 'YAML',
  yml: 'YAML',
  toml: 'TOML',
  c: 'C',
  h: 'C',
  cpp: 'C++',
  'c++': 'C++',
  cs: 'C#',
  csharp: 'C#',
  java: 'Java',
  kotlin: 'Kotlin',
  kt: 'Kotlin',
  go: 'Go',
  golang: 'Go',
  rs: 'Rust',
  rust: 'Rust',
  rb: 'Ruby',
  ruby: 'Ruby',
  php: 'PHP',
  swift: 'Swift',
  diff: 'Diff',
  patch: 'Diff',
  http: 'HTTP',
  graphql: 'GraphQL',
  gql: 'GraphQL',
  dockerfile: 'Dockerfile',
  docker: 'Dockerfile',
  text: 'Plain text',
  txt: 'Plain text',
  plaintext: 'Plain text',
};

/* -------------------------------------------------------------------------- */
/* Thinking / reasoning extraction                                            */
/* -------------------------------------------------------------------------- */

function normalizeSource(source) {
  return String(source ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\u0000/g, '');
}

/**
 * Split text into normal and <think>…</think> / <thinking>…</thinking>
 * segments while leaving fenced code blocks untouched. An unclosed thinking
 * tag (common while a response is still streaming) consumes to the end.
 */
function extractThinkSegments(raw) {
  const segments = [];
  let text = '';
  let i = 0;
  const n = raw.length;

  while (i < n) {
    const atLineStart = i === 0 || raw[i - 1] === '\n';
    if (atLineStart) {
      const lineEnd = raw.indexOf('\n', i);
      const line = raw.slice(i, lineEnd === -1 ? n : lineEnd);
      const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) {
        const fenceChar = fence[1][0];
        const fenceLen = fence[1].length;
        let j = lineEnd === -1 ? n : lineEnd + 1;
        while (j < n) {
          const nextEnd = raw.indexOf('\n', j);
          const nextLine = raw.slice(j, nextEnd === -1 ? n : nextEnd);
          j = nextEnd === -1 ? n : nextEnd + 1;
          const close = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(nextLine);
          if (close && close[1][0] === fenceChar && close[1].length >= fenceLen) break;
        }
        text += raw.slice(i, j);
        i = j;
        continue;
      }
    }

    if (raw[i] === '<') {
      const open = /^<\s*(think|thinking)\b[^>]*>/i.exec(raw.slice(i));
      if (open) {
        if (text) {
          segments.push({ type: 'text', content: text });
          text = '';
        }
        const afterOpen = i + open[0].length;
        const closeRe = new RegExp(`<\\s*\\/\\s*${open[1]}\\s*>`, 'i');
        const closeMatch = closeRe.exec(raw.slice(afterOpen));
        if (closeMatch) {
          const end = afterOpen + closeMatch.index;
          segments.push({ type: 'think', content: raw.slice(afterOpen, end) });
          i = end + closeMatch[0].length;
        } else {
          segments.push({ type: 'think', content: raw.slice(afterOpen) });
          i = n;
        }
        continue;
      }
    }

    text += raw[i];
    i++;
  }

  if (text) segments.push({ type: 'text', content: text });
  return segments;
}

/**
 * Pull inline <think>/<thinking> blocks out of text.
 * @returns {{reasoning: string, content: string}}
 */
export function extractThinking(source) {
  const segments = extractThinkSegments(normalizeSource(source));
  const reasoning = segments
    .filter((segment) => segment.type === 'think')
    .map((segment) => segment.content.trim())
    .filter(Boolean)
    .join('\n\n');
  const content = segments
    .filter((segment) => segment.type === 'text')
    .map((segment) => segment.content)
    .join('')
    .trim();
  return { reasoning, content };
}

/* -------------------------------------------------------------------------- */
/* Inline Markdown                                                            */
/* -------------------------------------------------------------------------- */

function findClosingMarker(text, from, marker, single = false) {
  let index = from;
  while (index < text.length) {
    index = text.indexOf(marker, index);
    if (index === -1) return -1;
    // Escaped marker (\*)?
    let backslashes = 0;
    for (let j = index - 1; j >= 0 && text[j] === '\\'; j--) backslashes++;
    if (backslashes % 2 === 1) {
      index += marker.length;
      continue;
    }
    if (single) {
      if (text[index - 1] === marker || text[index + 1] === marker) {
        index += marker.length;
        continue;
      }
      if (marker === '_' && /[A-Za-z0-9]/.test(text[index + 1] || '')) {
        index++;
        continue;
      }
    }
    return index;
  }
  return -1;
}

function parseLinkAt(text, start) {
  if (text[start] !== '[') return null;
  let j = start + 1;
  let depth = 0;
  for (; j < text.length; j++) {
    const ch = text[j];
    if (ch === '\\') {
      j++;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      if (depth === 0) break;
      depth--;
    }
  }
  if (j >= text.length || text[j] !== ']' || text[j + 1] !== '(') return null;

  let k = j + 2;
  let parenDepth = 0;
  for (; k < text.length; k++) {
    const ch = text[k];
    if (ch === '\\') {
      k++;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') {
      if (parenDepth === 0) break;
      parenDepth--;
    }
  }
  if (k >= text.length || text[k] !== ')') return null;

  const inside = text.slice(j + 2, k).trim();
  if (!inside) return null;
  let url = '';
  let title = '';
  if (inside.startsWith('<')) {
    const close = inside.indexOf('>');
    if (close === -1) return null;
    url = inside.slice(1, close);
  } else {
    const match = /^(\S+?)(?:\s+(?:"([^"]*)"|'([^']*)'|\(([^)]*)\)))?$/.exec(inside);
    if (!match) return null;
    url = match[1];
    title = match[2] ?? match[3] ?? match[4] ?? '';
  }
  return { label: text.slice(start + 1, j), url, title, end: k + 1 };
}

function stripTrailingUrlPunctuation(url) {
  let out = url;
  const pairs = { ')': '(', ']': '[', '}': '{' };
  while (out.length > 0) {
    const last = out[out.length - 1];
    if (/[.,;:!?]/.test(last)) {
      out = out.slice(0, -1);
      continue;
    }
    if (pairs[last]) {
      const open = pairs[last];
      const opens = out.split(open).length - 1;
      const closes = out.split(last).length - 1;
      if (closes > opens) {
        out = out.slice(0, -1);
        continue;
      }
    }
    break;
  }
  return out;
}

function anchor(url, labelHtml, title = '') {
  const safe = sanitizeUrl(url);
  if (!safe) return null;
  const titleAttr = title ? ` title="${escapeHtml(title)}"` : '';
  return `<a href="${escapeHtml(safe)}"${titleAttr} target="_blank" rel="noopener noreferrer nofollow">${labelHtml}</a>`;
}

function renderInline(source) {
  const text = String(source ?? '');
  let out = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    const ch = text[i];

    // Backslash escapes
    if (ch === '\\' && i + 1 < n && /[\\`*_{}\[\]()#+\-.!~|>]/.test(text[i + 1])) {
      out += escapeHtml(text[i + 1]);
      i += 2;
      continue;
    }

    // Inline code
    if (ch === '`') {
      let run = 1;
      while (i + run < n && text[i + run] === '`') run++;
      const fence = '`'.repeat(run);
      const close = text.indexOf(fence, i + run);
      if (close !== -1) {
        let code = text.slice(i + run, close);
        if (code.length > 1 && code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '') {
          code = code.slice(1, -1);
        }
        out += `<code>${escapeHtml(code)}</code>`;
        i = close + run;
        continue;
      }
      out += escapeHtml(fence);
      i += run;
      continue;
    }

    // Image syntax: never auto-load remote images (privacy + tracking pixels).
    if (ch === '!' && text[i + 1] === '[') {
      const parsed = parseLinkAt(text, i + 1);
      if (parsed) {
        const alt = parsed.label || 'image';
        const label = `[image: ${alt}]`;
        const linked = anchor(parsed.url, escapeHtml(label), parsed.title);
        out += linked || `<span class="md-image-alt">${escapeHtml(label)}</span>`;
        i = parsed.end;
        continue;
      }
    }

    // Links [label](url)
    if (ch === '[') {
      const parsed = parseLinkAt(text, i);
      if (parsed) {
        const labelHtml = renderInline(parsed.label || parsed.url);
        const linked = anchor(parsed.url, labelHtml, parsed.title);
        out += linked || `<span class="md-unsafe-link" title="Link blocked for safety">${labelHtml}</span>`;
        i = parsed.end;
        continue;
      }
    }

    // Angle autolinks <https://…>, <mailto:…>, <name@example.com>; all other
    // '<' characters are escaped as text.
    if (ch === '<') {
      const close = text.indexOf('>', i + 1);
      if (close !== -1) {
        const inner = text.slice(i + 1, close).trim();
        const isUrl = /^(https?:\/\/|mailto:)[^\s<>]+$/i.test(inner);
        const isEmail = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(inner);
        if (isUrl || isEmail) {
          const href = isEmail && !/^mailto:/i.test(inner) ? `mailto:${inner}` : inner;
          const linked = anchor(href, escapeHtml(inner));
          if (linked) {
            out += linked;
            i = close + 1;
            continue;
          }
        }
      }
      out += '&lt;';
      i++;
      continue;
    }

    // Bare URLs
    if ((ch === 'h' || ch === 'H') && /^https?:\/\//i.test(text.slice(i, i + 8))) {
      const prev = i > 0 ? text[i - 1] : '';
      if (!prev || !/[A-Za-z0-9_/]/.test(prev)) {
        const match = /^https?:\/\/[^\s<>"'`]+/i.exec(text.slice(i));
        if (match) {
          const trimmed = stripTrailingUrlPunctuation(match[0]);
          if (trimmed.length > 8) {
            const linked = anchor(trimmed, escapeHtml(trimmed));
            if (linked) {
              out += linked;
              i += trimmed.length;
              continue;
            }
          }
        }
      }
    }

    // Strong **text** / __text__
    if ((ch === '*' || ch === '_') && text[i + 1] === ch) {
      const marker = ch + ch;
      if (ch === '_' && i > 0 && /[A-Za-z0-9]/.test(text[i - 1])) {
        out += marker;
        i += 2;
        continue;
      }
      const close = findClosingMarker(text, i + 2, marker);
      if (close !== -1) {
        const inner = text.slice(i + 2, close);
        if (inner.trim()) {
          out += `<strong>${renderInline(inner)}</strong>`;
          i = close + 2;
          continue;
        }
      }
      out += marker;
      i += 2;
      continue;
    }

    // Strikethrough ~~text~~
    if (ch === '~' && text[i + 1] === '~') {
      const close = findClosingMarker(text, i + 2, '~~');
      if (close !== -1) {
        const inner = text.slice(i + 2, close);
        if (inner.trim()) {
          out += `<del>${renderInline(inner)}</del>`;
          i = close + 2;
          continue;
        }
      }
      out += '~~';
      i += 2;
      continue;
    }

    // Emphasis *text* / _text_
    if (ch === '*' || ch === '_') {
      if (ch === '_') {
        const before = i > 0 ? text[i - 1] : '';
        const after = text[i + 1] || '';
        if (/[A-Za-z0-9]/.test(before) || /[A-Za-z0-9]/.test(after)) {
          out += '_';
          i++;
          continue;
        }
      }
      const close = findClosingMarker(text, i + 1, ch, true);
      if (close !== -1) {
        const inner = text.slice(i + 1, close);
        if (inner.trim() && !/^\s/.test(inner) && !/\s$/.test(inner)) {
          out += `<em>${renderInline(inner)}</em>`;
          i = close + 1;
          continue;
        }
      }
      out += escapeHtml(ch);
      i++;
      continue;
    }

    out += escapeHtml(ch);
    i++;
  }

  return out;
}

/* -------------------------------------------------------------------------- */
/* Block Markdown                                                             */
/* -------------------------------------------------------------------------- */

function parseFenceOpen(line) {
  const match = /^\s{0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  if (match[1][0] === '`' && match[2].includes('`')) return null;
  return {
    char: match[1][0],
    length: match[1].length,
    lang: match[2].trim().split(/\s+/)[0] || '',
  };
}

function isFenceClose(line, fence) {
  const match = /^\s{0,3}(`{3,}|~{3,})\s*$/.exec(line);
  return Boolean(match && match[1][0] === fence.char && match[1].length >= fence.length);
}

function renderCodeBlock(code, lang) {
  const rawLang = String(lang || '').trim().replace(/^\{?\.?/, '').replace(/\}?$/, '');
  const key = rawLang.toLowerCase();
  const label = rawLang ? LANGUAGE_LABELS[key] || rawLang : 'Plain text';
  const safeClass = rawLang.replace(/[^A-Za-z0-9_+-]/g, '');
  const codeText = String(code ?? '').replace(/\n$/, '');
  return [
    `<div class="code-block" data-lang="${escapeHtml(rawLang)}">`,
    '<div class="code-head">',
    `<span class="code-lang">${escapeHtml(label)}</span>`,
    '<div class="code-actions">',
    '<button type="button" class="code-action" data-action="copy-code" title="Copy code to clipboard">Copy</button>',
    '<button type="button" class="code-action" data-action="toggle-wrap" aria-pressed="false" title="Toggle line wrapping">Wrap</button>',
    '</div>',
    '</div>',
    `<pre tabindex="0"><code${safeClass ? ` class="language-${safeClass}"` : ''}>${escapeHtml(codeText)}</code></pre>`,
    '</div>',
  ].join('');
}

function matchList(line) {
  const match = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)(.*)$/.exec(line);
  if (!match) return null;
  return {
    indent: countIndent(match[1]),
    ordered: /\d/.test(match[2]),
    start: Number.parseInt(match[2], 10) || 1,
    content: match[4],
  };
}

function countIndent(line) {
  let count = 0;
  for (const ch of line) {
    if (ch === ' ') count++;
    else if (ch === '\t') count += 4;
    else break;
  }
  return count;
}

function dedentLine(line, amount) {
  let removed = 0;
  let index = 0;
  while (index < line.length && removed < amount) {
    if (line[index] === ' ') {
      removed++;
      index++;
    } else if (line[index] === '\t') {
      removed += 4;
      index++;
    } else {
      break;
    }
  }
  return line.slice(index);
}

function splitTableRow(line) {
  let text = line.trim();
  if (text.startsWith('|')) text = text.slice(1);
  if (text.endsWith('|')) text = text.slice(0, -1);
  const cells = [];
  let current = '';
  let escaped = false;
  for (const ch of text) {
    if (escaped) {
      current += ch === '|' ? '|' : `\\${ch}`;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (escaped) current += '\\';
  cells.push(current.trim());
  return cells;
}

function isTableStart(lines, index) {
  if (index + 1 >= lines.length) return false;
  const header = lines[index];
  const separator = lines[index + 1];
  if (!header.includes('|') || !separator.includes('-')) return false;
  const headCells = splitTableRow(header);
  const sepCells = splitTableRow(separator);
  if (headCells.length === 0 || headCells.length !== sepCells.length) return false;
  return sepCells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function renderTable(lines, start) {
  const headerCells = splitTableRow(lines[start]);
  const sepCells = splitTableRow(lines[start + 1]);
  const alignments = sepCells.map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return '';
  });
  const alignClass = (index) => {
    const align = alignments[index];
    return align ? ` class="align-${align}"` : '';
  };

  let i = start + 2;
  const rows = [];
  while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
    rows.push(splitTableRow(lines[i]));
    i++;
  }

  const headHtml = headerCells
    .map((cell, index) => `<th${alignClass(index)}>${renderInline(cell)}</th>`)
    .join('');
  const bodyHtml = rows
    .map((row) => {
      const cells = headerCells
        .map((_, index) => `<td${alignClass(index)}>${renderInline(row[index] ?? '')}</td>`)
        .join('');
      return `<tr>${cells}</tr>`;
    })
    .join('');

  return {
    html: `<div class="table-wrap"><table><thead><tr>${headHtml}</tr></thead>${bodyHtml ? `<tbody>${bodyHtml}</tbody>` : ''}</table></div>`,
    next: i,
  };
}

function renderList(lines, start) {
  const first = matchList(lines[start]);
  const baseIndent = first.indent;
  const ordered = first.ordered;
  const items = [];
  let current = null;
  let i = start;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j >= lines.length) break;
      const next = matchList(lines[j]);
      const nextIndent = countIndent(lines[j]);
      if (next && next.indent >= baseIndent && next.indent <= baseIndent + 1 && next.ordered === ordered) {
        i = j;
        continue;
      }
      if (current && nextIndent >= baseIndent + 2) {
        i = j;
        continue;
      }
      break;
    }

    const marker = matchList(line);
    if (marker) {
      if (marker.indent <= baseIndent + 1) {
        if (marker.indent < baseIndent || marker.ordered !== ordered) break;
        current = { first: marker.content, extra: [] };
        items.push(current);
        i++;
        continue;
      }
      if (!current) break;
      current.extra.push(dedentLine(line, baseIndent + 2));
      i++;
      continue;
    }

    const indent = countIndent(line);
    if (current) {
      if (indent >= baseIndent + 2) {
        current.extra.push(dedentLine(line, baseIndent + 2));
        i++;
        continue;
      }
      if (!isBlockStart(lines, i)) {
        current.first += `\n${line.trim()}`;
        i++;
        continue;
      }
    }
    break;
  }

  const hasTask = items.some((item) => /^\[[ xX]\]\s+/.test(item.first));
  const itemHtml = items
    .map((item) => {
      let firstText = item.first;
      let task = null;
      const firstLine = firstText.split('\n')[0];
      const taskMatch = /^\[([ xX])\]\s+(.*)$/.exec(firstLine);
      if (taskMatch) {
        task = taskMatch[1].toLowerCase() === 'x';
        firstText = taskMatch[2] + firstText.slice(firstLine.length);
      }
      const firstHtml = firstText
        .split('\n')
        .map((part) => renderInline(part))
        .join('<br>');
      const checkbox = task === null ? '' : `<input type="checkbox" disabled${task ? ' checked' : ''} aria-label="${task ? 'Completed task' : 'Incomplete task'}">`;
      let extraHtml = '';
      if (item.extra.length) {
        let startExtra = 0;
        let endExtra = item.extra.length;
        while (startExtra < endExtra && !item.extra[startExtra].trim()) startExtra++;
        while (endExtra > startExtra && !item.extra[endExtra - 1].trim()) endExtra--;
        if (startExtra < endExtra) extraHtml = renderBlocks(item.extra.slice(startExtra, endExtra));
      }
      const cls = task === null ? '' : ' class="task-item"';
      return `<li${cls}>${checkbox}${firstHtml}${extraHtml}</li>`;
    })
    .join('');

  const tag = ordered ? 'ol' : 'ul';
  const attrs = [
    !ordered && hasTask ? ' class="task-list"' : '',
    ordered && first.start !== 1 ? ` start="${first.start}"` : '',
  ].join('');
  return { html: `<${tag}${attrs}>${itemHtml}</${tag}>`, next: i };
}

function isBlockStart(lines, index) {
  if (index >= lines.length) return false;
  const line = lines[index];
  if (!line.trim()) return true;
  if (parseFenceOpen(line)) return true;
  if (/^\s{0,3}#{1,6}\s+/.test(line)) return true;
  if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) return true;
  if (/^\s{0,3}>\s?/.test(line)) return true;
  if (matchList(line)) return true;
  if (isTableStart(lines, index)) return true;
  return false;
}

function renderBlocks(lines) {
  let html = '';
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) {
      i++;
      continue;
    }

    const fence = parseFenceOpen(line);
    if (fence) {
      const codeLines = [];
      let j = i + 1;
      let closed = false;
      while (j < lines.length) {
        if (isFenceClose(lines[j], fence)) {
          closed = true;
          j++;
          break;
        }
        codeLines.push(lines[j]);
        j++;
      }
      void closed;
      html += renderCodeBlock(codeLines.join('\n'), fence.lang);
      i = j;
      continue;
    }

    const heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = heading[1].length;
      html += `<h${level}>${renderInline(heading[2])}</h${level}>`;
      i++;
      continue;
    }

    if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      html += '<hr>';
      i++;
      continue;
    }

    if (/^\s{0,3}>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      html += `<blockquote>${renderBlocks(quoteLines)}</blockquote>`;
      continue;
    }

    if (isTableStart(lines, i)) {
      const table = renderTable(lines, i);
      html += table.html;
      i = table.next;
      continue;
    }

    if (matchList(line)) {
      const list = renderList(lines, i);
      html += list.html;
      i = list.next;
      continue;
    }

    const paragraph = [];
    while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
      paragraph.push(lines[i].trim());
      i++;
    }
    if (paragraph.length === 0) {
      // Safety valve: never stall on an unexpected block-like line.
      html += `<p>${renderInline(line.trim())}</p>`;
      i++;
    } else {
      html += `<p>${paragraph.map((part) => renderInline(part)).join('<br>')}</p>`;
    }
  }

  return html;
}

/* -------------------------------------------------------------------------- */
/* Public rendering API                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Render collapsible provider reasoning / thinking text.
 */
export function renderReasoning(text, { open = false, label = 'Thinking', className = 'reasoning' } = {}) {
  const body = String(text ?? '').trim();
  if (!body) return '';
  return [
    `<details class="${escapeHtml(className)}"${open ? ' open' : ''}>`,
    `<summary><span class="reasoning-title">${escapeHtml(label)}</span><span class="reasoning-hint">click to expand</span></summary>`,
    `<div class="reasoning-body markdown">${renderMarkdown(body)}</div>`,
    '</details>',
  ].join('');
}

/**
 * Render Markdown to a safe HTML string. All untrusted input is escaped before
 * formatting; only fixed tags emitted here can appear in the result.
 */
export function renderMarkdown(source) {
  const raw = normalizeSource(source);
  if (!raw.trim()) return '';
  const segments = extractThinkSegments(raw);
  let html = '';
  for (const segment of segments) {
    if (segment.type === 'think') {
      const body = segment.content.trim();
      if (body) {
        html += renderReasoning(body, { open: false, label: 'Reasoning', className: 'reasoning think-block' });
      }
    } else if (segment.content.trim()) {
      html += renderBlocks(segment.content.split('\n'));
    }
  }
  return html;
}

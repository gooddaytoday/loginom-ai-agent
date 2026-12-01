const sensitiveKey = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|password|passwd|token|cookie|authorization|private[_-]?key)(?:$|[_-])/i;
const forbiddenKey = /^(?:reasoning|reasoning_content|reasoning_details|codex_reasoning_items|system_prompt|systemPrompt|developer_prompt|browser_profile|binary|base64)$/i;
const marker = '[redacted]';
const usageCounters = new Set(['input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens', 'total_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'cached_tokens', 'reasoning_tokens']);
const secretField = key => sensitiveKey.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
const quotedBoundary = String.raw`(?=[^\S\r\n]*(?:[;\r\n]|$))`;
const passwordAssignment = String.raw`(?<![?&#])\bpassword\b["']?[^\S\r\n]*=`;
// Shared text also guards source code and cell text, where `pwd` is an ordinary
// identifier; only native diagnostics treat a bare `pwd` as a driver password.
const textDriverAssignment = String.raw`(${passwordAssignment})[^\S\r\n]*`;
const quotedDriverValues = [
  new RegExp(String.raw`(?:"(?:[^"]|"")*"(?!")|'(?:[^']|'')*'(?!'))` + quotedBoundary, 'y'),
  new RegExp(String.raw`(?:"(?:\\[^\r\n]|""|[^"\\\r\n])*"(?!")|'(?:\\[^\r\n]|''|[^'\\\r\n])*'(?!'))` + quotedBoundary, 'y'),
];
const otherDriverValue = /\{(?:[^}]|}})*(?:}(?!})|$)|[^;\r\n]*/y;

// Native Loginom text has no reliable quoting. Each sensitive span ends at the
// farthest boundary its class allows; a closing quote counts only when the rest
// of the bounded line stays balanced for the same quote family.
const closers = {'"': '"', "'": "'", '`': '`', '‘': '’', '‚': '’‘', '‛': '’', '“': '”', '„': '“”', '‟': '”', '«': '»',
  '‹': '›', '’': '’', '”': '”', '»': '«', '(': ')', '[': ']', '{': '}', '<': '>'};
const textQuotes = '"\'`‘‚‛“„‟«‹’”»';
// Private-use stand-in for a known value during the native pass; it is part of
// any value or path around it and becomes the marker afterwards.
const knownMark = '';
const pathRoot = String.raw`(?<![\p{L}\p{N}_.~$%@\\/-])(?:file:(?:\\?\/)+|[a-z]:[\\/]|(?<!:)[\\/]{2}[^\s\\/]|\\(?:users|documents and settings)[\\/]|\/[^\s\\/]+\/|~[\p{L}\p{N}_.-]*\/)`;
const authHeader = '(?:(?:proxy-)?authorization|(?:set-)?cookie)';
const authHeaderKey = new RegExp(`^${authHeader}$`, 'i');
const authorityName = String.raw`(?<![\p{L}\p{N}_.%+/-])[\p{L}\p{N}_.%+-]+`;
const authorityHost = String.raw`(?:[a-z0-9]|\[[0-9a-f:])`;
const connectionAddress = '(?:server|host(?:[ _]?name)?|addr(?:ess)?|network[ _]address|data[ _]source)';
const connectionAddressKey = new RegExp(`^${connectionAddress}$`, 'i');
const nativeSpan = new RegExp([
  String.raw`(?<scheme>(?<![a-z0-9+.-])[a-z0-9+.-]+)(?::(?:\\?\/){2}|%3a%2f%2f)`,
  `(?<path>${pathRoot})`,
  String.raw`(?<oracle>${authorityName}/(?:"[^"\r\n]*"|(?<oracleBare>[^\s:/@\\]+))@(?<oracleEasy>/{2})?${authorityHost})`,
  String.raw`(?<![?&#\p{L}\p{N}_-])(?<key>${connectionAddress}|[a-z][a-z0-9_-]*|пароль|токен|секретный ключ)(?:(?<keyQuote>\\?"|')(?:\s|\\[nrt])*|[^\S\r\n]*)(?<separator>=>|:=|[:=])`,
  // Consume just one character when a speculative name is not an authority;
  // a sensitive field can still start inside it, for example cfg.masterKey.
  String.raw`(?=(?<colonUser>${authorityName}):)[\s\S]`,
  String.raw`(?<query>[?&#][^\s?&#=]+=)`,
].join('|'), 'giu');
const nextPathRoot = new RegExp(pathRoot, 'giu');
const fileContext = /(?<![\p{L}\p{N}_])(?:files?|файл(?:[аеуы]|ами?|ах|ов|ом)?)[^\S\r\n]+["'`«‘“]?$/iu;
const fileNameTail = /[\p{L}\p{N}_.-]*\.[a-z][a-z0-9]{0,7}(?=$|[\s"',;)\]»’”]|[.:](?:\s|$))/iyu;
const driverKey = /(?:password|passwd|pwd)$|^(?:pass|пароль)$/i;
const nativeCredentialKey = key => secretField(key) || driverKey.test(key) ||
  /(?:token|secret)$|(?:api|access|account|master|secret|private|subscription|signing|encryption)[_-]?key$|^(?:credentials?|session[_-]?id|signature|токен|секретный ключ)$/i.test(key);
// The base recognizes arbitrary *Key fields and can start a field after a hyphen.
const legacyNativeField = /(?:^|-)(?:[a-z][a-z0-9_]*key|sessionid|signature)$/i;
const relationalKey = /^(?:primary|foreign)[_-]?key$/i;
const horizontalSpace = /[^\S\r\n]*/y;
const whitespace = /\s*/y;
const escapedJsonSpace = /(?:\s|\\[nrt])*/y;
const skipSpace = (raw, start, pattern) => {
  pattern.lastIndex = start;
  pattern.test(raw);
  return pattern.lastIndex;
};
const wordChar = char => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const inWord = (raw, index) => wordChar(raw[index - 1]) && wordChar(raw[index + 1]);
const firstMatch = (raw, from, end, pattern) => {
  if (from >= end) return end;
  pattern.lastIndex = 0;
  const match = pattern.exec(raw.slice(from, end));
  return match ? from + match.index : end;
};
const lineEnd = (raw, from) => firstMatch(raw, from, raw.length, /[\r\n]/g);

const oauthField = (value, key) => /^(?:access|refresh)$/i.test(key) &&
  (value.type === 'oauth' || ('access' in value && 'refresh' in value));
const secretParam = key => secretField(key) || /^(?:pwd|key|sig|signature|auth|credential)$/i.test(key);

function redactQuery(text) {
  const hash = text.indexOf('#');
  const query = hash < 0 ? text : text.slice(0, hash);
  const suffix = hash < 0 ? '' : text.slice(hash);
  return query.replace(/([?&])([^?&=]+)=([^&]*)/g, (entry, separator, key) => {
    const decoded = new URLSearchParams(key + '=').keys().next().value;
    return decoded && secretParam(decoded) ? separator + key + '=%5Bredacted%5D' : entry;
  }) + suffix;
}

// The first match consumes either an entire URL/query or an inline assignment.
const fields = [
  /https?:\/\/[^\s<>"'`]+/,
  /(?:пароль|токен|секретный ключ)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&]+)/,
  /\b(?:[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)|api[_-]?key|password|passwd|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&]+)/,
];
const bareQuery = /[?&][\w%.-]+=[^\s<>"'`]+/;
const driverFieldPattern = new RegExp([fields[0].source, textDriverAssignment].join('|'), 'gi');
const logDriverFieldPattern = new RegExp([fields[0].source, bareQuery.source, textDriverAssignment].join('|'), 'gi');
const fieldPattern = new RegExp(fields.map(field => field.source).join('|'), 'gi');
const logFieldPattern = new RegExp([fields[0], bareQuery, ...fields.slice(1)].map(field => field.source).join('|'), 'gi');

function redactDriverPasswords(raw, logQueries) {
  const search = logQueries ? logDriverFieldPattern : driverFieldPattern;
  search.lastIndex = 0;
  let output = '', copiedUntil = 0, match;
  while ((match = search.exec(raw))) {
    const assignment = match[1];
    if (!assignment) continue;
    search.lastIndex = driverValueEnd(raw, search.lastIndex);
    output += raw.slice(copiedUntil, match.index) + (/^pwd\b/i.test(assignment) ? marker : assignment + ' ' + marker);
    copiedUntil = search.lastIndex;
  }
  return output + raw.slice(copiedUntil);
}

function driverValueEnd(raw, start, endOfLine = from => lineEnd(raw, from), findCloser = closingQuote.bind(null, raw)) {
  const quoted = raw[start] === '"' || raw[start] === "'";
  let longestEnd = -1;
  for (const parser of quoted ? quotedDriverValues : [otherDriverValue]) {
    parser.lastIndex = start;
    if (parser.test(raw)) longestEnd = Math.max(longestEnd, parser.lastIndex);
  }
  // Drivers do not quote with typographic marks, but a separator inside them
  // still must not end the masked value. An unclosed mark hides the rest.
  if (!quoted && textQuotes.includes(raw[start])) {
    const close = findCloser(raw[start], start + 1, endOfLine(start));
    longestEnd = close < 0 ? raw.length : Math.max(longestEnd, close + 1);
  }
  return longestEnd < 0 ? raw.length : longestEnd;
}

// One left-to-right pass over native text: each recognizer consumes its whole
// span, so no later rule sees a secret that an earlier rule already cut.
function maskNative(raw) {
  const paths = [...raw.matchAll(nextPathRoot)];
  const quotedPaths = paths.filter(path => closers[raw[path.index - 1]]);
  let pathIndex = 0, quotedPathIndex = 0, lineBreak = -1, addressEnd = -1;
  const newlines = /[\r\n]/g;
  // A quoted or braced connection property after a semicolon starts a new value.
  const userInfoStop = /[\s/@\\]|;(?=[a-z][a-z0-9_-]*(?:=>|:=|[:=])(?:["{]|'[^'\s]*[ \t]))/gi;
  const userInfoHost = new RegExp(`(?:/{2})?${authorityHost}`, 'iy');
  let userInfoLimit = -1;
  const quoteCache = new Map();

  function userInfoHostEnd(start, name, field, bound) {
    if (!name || raw[start + name.length] !== ':' || authHeaderKey.test(name)) return undefined;
    const value = start + name.length + 1;
    if (field && textQuotes.includes(raw[value] ?? ' ')) return undefined;
    // Retry a later name in the same run without scanning the suffix again.
    if (userInfoLimit < value) userInfoLimit = firstMatch(raw, value, raw.length, userInfoStop);
    if (userInfoLimit === value || userInfoLimit >= bound || raw[userInfoLimit] !== '@') return undefined;
    userInfoHost.lastIndex = userInfoLimit + 1;
    return userInfoHost.test(raw) && userInfoHost.lastIndex <= bound ? userInfoHost.lastIndex : undefined;
  }

  function endOfLine(start) {
    if (lineBreak < start) {
      newlines.lastIndex = start;
      lineBreak = newlines.exec(raw)?.index ?? raw.length;
    }
    return lineBreak;
  }

  function nextPath(from, quoted) {
    if (quoted) {
      while (quotedPaths[quotedPathIndex]?.index < from) quotedPathIndex++;
      return quotedPaths[quotedPathIndex];
    }
    while (paths[pathIndex]?.index < from) pathIndex++;
    return paths[pathIndex];
  }

  function findCloser(opener, from, bound, escape = false) {
    const key = (escape ? '\\' : '') + opener + bound;
    let candidates = quoteCache.get(key);
    if (!candidates) {
      candidates = quoteCandidates(raw, opener, from, bound, escape);
      quoteCache.set(key, candidates);
    }
    while (candidates.at(-1) < from) candidates.pop();
    return candidates.at(-1) ?? -1;
  }

  // Inside quotes, a path can include unquoted paths but stops before the next
  // quoted path. Outside quotes, any next path or line break ends the span.
  function pathEnd(start, rootEnd) {
    const end = endOfLine(start);
    const opener = raw[start - 1];
    const quoted = Boolean(closers[opener]);
    const next = nextPath(rootEnd, quoted);
    const bound = next && next.index < end ? next.index - (closers[raw[next.index - 1]] ? 1 : 0) : end;
    const close = quoted ? findCloser(opener, start, bound) : -1;
    return close < 0 ? bound : close;
  }

  function withInnerPath(from, end) {
    const inner = nextPath(from, false);
    return inner && inner.index < end ? Math.max(end, pathEnd(inner.index, inner.index + inner[0].length)) : end;
  }

  function urlEnd(start, matchEnd, bound) {
    const end = Math.min(endOfLine(start), bound);
    const space = firstMatch(raw, matchEnd, end, /\s/g);
    const opener = raw[start - 1];
    const close = closers[opener] ? findCloser(opener, matchEnd, end) : -1;
    if (close < 0) return space;
    const after = firstMatch(raw, close, end, /\s/g);
    return /^[^\p{L}\p{N}&=?#%+/\\@~_-]*$/u.test(raw.slice(close + 1, after)) ? close : Math.max(space, after);
  }

  function valueEnd(start, stop) {
    if (raw.startsWith(marker, start)) return start + marker.length;
    const opener = raw[start];
    const end = endOfLine(start);
    if (start >= end || !textQuotes.includes(opener)) return firstMatch(raw, start, end, stop);
    const escape = opener === '"' || opener === "'";
    const close = findCloser(opener, start + 1, end, escape);
    if (close >= 0) return Math.max(firstMatch(raw, start, end, stop), close + 1);
    // A continuation is part of the quoted secret until its closer.
    for (let index = end + 1; index < raw.length; index++) {
      if (closers[opener].includes(raw[index]) && !wordChar(raw[index + 1]) && !(escape && escapedQuote(raw, index))) return index + 1;
    }
    return raw.length;
  }

  nativeSpan.lastIndex = 0;
  let output = '', copied = 0, match;
  while ((match = nativeSpan.exec(raw))) {
    let start = match.index;
    const matchEnd = nativeSpan.lastIndex;
    const {path, scheme, oracle, oracleBare, oracleEasy, query, key, keyQuote, separator, colonUser} = match.groups;
    // Find the driver property boundary before interpreting anything inside its value.
    if (start >= addressEnd && key && !keyQuote && separator === '=' && connectionAddressKey.test(key)) {
      const value = skipSpace(raw, matchEnd, horizontalSpace);
      const pathStart = closers[raw[value]] ? value + 1 : value;
      // An absolute path can include a semicolon in its name.
      if (nextPath(pathStart, false)?.index !== pathStart) {
        addressEnd = driverValueEnd(raw, value, endOfLine, findCloser);
      }
      continue;
    }
    const bound = start < addressEnd ? addressEnd : raw.length;
    if (matchEnd > bound) {
      nativeSpan.lastIndex = bound;
      continue;
    }
    const field = key && (nativeCredentialKey(key) || legacyNativeField.test(key) && !relationalKey.test(key));
    const driverAssignment = field && driverKey.test(key) && (separator.includes('=') || /pwd$/i.test(key));
    const hostEnd = driverAssignment ? undefined : userInfoHostEnd(start, colonUser ?? key, field, bound);
    let replacement, end;
    if (scheme) {
      const offset = scheme.search(/\b[a-z]/iu);
      if (offset < 0) continue;
      start += offset;
    }
    if (path || scheme && /^file:/i.test(raw.slice(start, start + 5))) {
      replacement = '[путь скрыт]';
      end = pathEnd(start, matchEnd);
    } else if (scheme || oracle || hostEnd !== undefined) {
      // The unquoted Oracle short form is ambiguous in a file diagnostic.
      if (oracleBare && !oracleEasy && fileContext.test(raw.slice(Math.max(0, start - 24), start)) &&
          /^[\p{L}\p{N}_.-]+$/u.test(oracleBare)) {
        fileNameTail.lastIndex = matchEnd;
        if (fileNameTail.test(raw)) continue;
      }
      replacement = '[URL скрыт]';
      const authorityEnd = hostEnd ?? matchEnd;
      end = withInnerPath(scheme ? start + 1 : authorityEnd, urlEnd(start, authorityEnd, bound));
    } else if (query) {
      const param = new URLSearchParams(query.slice(1)).keys().next().value;
      if (!param || !(secretParam(param) || nativeCredentialKey(param) || /^code$/i.test(param))) continue;
      replacement = query + marker;
      end = withInnerPath(matchEnd, valueEnd(matchEnd, /[\s&#]/g));
    } else {
      if (!field) continue;
      const escapedJson = keyQuote === '\\"';
      let beforeQuote = start - 2;
      if (keyQuote === '"' && raw[start - 1] === '"') {
        while (beforeQuote >= 0 && /\s/.test(raw[beforeQuote])) beforeQuote--;
      }
      const json = separator === ':' && (escapedJson || keyQuote === '"' && /[{,]/.test(raw[beforeQuote] ?? ''));
      const header = !keyQuote && authHeaderKey.test(key);
      const driver = !json && driverAssignment;
      const value = skipSpace(raw, matchEnd, escapedJson ? escapedJsonSpace : driver ? horizontalSpace : whitespace);
      if (!json && /^token$/i.test(key) && separator === ':' &&
          /\b(?:un)?expected[ \t]+$/i.test(raw.slice(Math.max(0, start - 24), start)) &&
          /^(['"])[\p{P}\p{S}]\1/u.test(raw.slice(value, value + 4))) continue;
      replacement = raw.slice(start, matchEnd) + ' ' + marker;
      if (json && raw.startsWith(keyQuote, start - keyQuote.length)) {
        replacement = raw.slice(start, matchEnd) + ' ' + keyQuote + marker + keyQuote;
        end = jsonValueEnd(raw, value, keyQuote);
      } else if (driver) {
        if (/^pwd$/i.test(key)) replacement = marker;
        end = driverValueEnd(raw, value, endOfLine, findCloser);
      } else if (header) {
        end = endOfLine(value);
      } else {
        end = withInnerPath(value, valueEnd(value, /\s/g));
      }
    }
    output += raw.slice(copied, start) + replacement;
    copied = nativeSpan.lastIndex = Math.min(Math.max(end, matchEnd), bound);
  }
  return output + raw.slice(copied);
}

// A JSON escape layer uses one backslash for a delimiter and three for an
// embedded quote. A run of four backslashes encodes a literal backslash.
function jsonValueEnd(raw, start, quote) {
  function stringEnd(from) {
    const remainder = quote === '"' ? 0 : 1;
    for (let index = from + quote.length; index < raw.length; index++) {
      const runStart = index;
      while (raw[index] === '\\') index++;
      if (raw[index] === '"' && (index - runStart) % (remainder ? 4 : 2) === remainder) return index + 1;
    }
    return raw.length;
  }
  if (raw.startsWith(quote, start)) return stringEnd(start);
  if (raw[start] !== '[' && raw[start] !== '{') {
    const stop = quote === '"' ? /[\s,}\]]/g : /[\s,}\]]|\\[nrt]/g;
    stop.lastIndex = start;
    return stop.exec(raw)?.index ?? raw.length;
  }
  let depth = 0;
  for (let index = start; index < raw.length; index++) {
    if (raw.startsWith(quote, index)) index = stringEnd(index) - 1;
    else if (raw[index] === '[' || raw[index] === '{') depth++;
    else if ((raw[index] === ']' || raw[index] === '}') && --depth === 0) return index + 1;
  }
  return raw.length;
}

function closingQuote(raw, opener, from, bound) {
  return quoteCandidates(raw, opener, from, bound).at(-1) ?? -1;
}

function escapedQuote(raw, index) {
  let start = index;
  while (raw[start - 1] === '\\') start--;
  return (index - start) % 2 !== 0;
}

// A reverse scan tracks the number of openings the suffix needs to avoid an
// unmatched closer. Cache candidates per quote family and line or path bound.
function quoteCandidates(raw, opener, from, bound, escape) {
  const close = closers[opener];
  const candidates = [];
  let required = 0;
  for (let index = bound - 1; index >= from; index--) {
    const char = raw[index];
    const opens = char === opener, closes = close.includes(char);
    if (!opens && !closes || inWord(raw, index) || escape && escapedQuote(raw, index)) continue;
    if (closes && !required && !wordChar(raw[index + 1])) candidates.push(index);
    // A symmetric quote opens after a non-word before text and closes after text.
    const openLike = opens && (!closes || !wordChar(raw[index - 1]) && /\S/.test(raw[index + 1] ?? ' '));
    const closeLike = closes && (!opens || /\S/.test(raw[index - 1] ?? ' ') && !wordChar(raw[index + 1]));
    required = openLike && !closeLike ? Math.max(0, required - 1) : required + 1;
  }
  return candidates;
}

function redactPrivateKeys(raw) {
  const open = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/g;
  const close = /-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g;
  let output = '', copied = 0, begin;
  while ((begin = open.exec(raw))) {
    close.lastIndex = open.lastIndex;
    if (!close.test(raw)) break;
    output += raw.slice(copied, begin.index) + marker;
    copied = open.lastIndex = close.lastIndex;
  }
  return output + raw.slice(copied);
}

function redactNativeJwt(raw) {
  const segments = /[A-Za-z0-9_-]+/g;
  const tail = /\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/y;
  let output = '', copied = 0, segment;
  // Check each segment once, even when it contains many possible JWT prefixes.
  while ((segment = segments.exec(raw))) {
    const prefix = segment[0].search(/\beyJ(?=[A-Za-z0-9_-])/);
    if (prefix < 0) continue;
    tail.lastIndex = segments.lastIndex;
    if (!tail.test(raw)) continue;
    output += raw.slice(copied, segment.index + prefix) + '[секрет скрыт]';
    copied = segments.lastIndex = tail.lastIndex;
  }
  return output + raw.slice(copied);
}

export function createRedactor(knownValues = [], {logQueries = false, sanitizeNativeErrors = false} = {}) {
  const known = new Set(knownValues.filter(value => typeof value === 'string' && value.length >= 4));
  const shortKnown = knownValues.filter(value => typeof value === 'string' && value.length > 0 && value.length < 4);
  const scalar = value => JSON.isRawJSON(value) ? JSON.parse(value.rawJSON) : value;
  // Exact known values go first, before any pattern can split one of them.
  function replaceKnown(raw, replacement = marker) {
    let value = raw;
    for (const secret of [...known].sort((a, b) => b.length - a.length)) {
      for (const variant of new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])) {
        value = value.replaceAll(variant, replacement);
      }
    }
    return value;
  }
  function tokens(value, headers = true) {
    const masked = redactPrivateKeys(value)
      .replace(/\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,})\b|AIza[A-Za-z0-9_-]{35}/g, marker)
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, marker);
    const withHeaders = headers ? masked.replace(/\b(?:Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+/gi,
      match => match.split(':', 1)[0] + ': ' + marker) : masked;
    return withHeaders.replace(/data:(?:image|audio|video|application)\/[^\s"']+/gi, '[binary omitted]');
  }
  function text(raw) {
    const value = tokens(redactDriverPasswords(replaceKnown(raw), logQueries));
    return value.replace(logQueries ? logFieldPattern : fieldPattern, part => {
      if (part[0] === '?' || part[0] === '&') return redactQuery(part);
      if (!/^https?:\/\//i.test(part)) return part.replace(/([:=])\s*[\s\S]*$/, '$1 ' + marker);
      try {
        const query = part.indexOf('?');
        const hash = part.indexOf('#');
        const hasQuery = query >= 0 && (hash < 0 || query < hash);
        const url = new URL(hasQuery ? part.slice(0, query) : part);
        if (url.username || url.password) { url.username = ''; url.password = ''; }
        const result = url.href + (hasQuery ? redactQuery(part.slice(query)) : '');
        return result.replace(/#[\s\S]*$/, fragment => /token|password|secret|key|auth|pwd=/i.test(fragment) ? '#' + marker : fragment);
      } catch { return '[URL omitted: invalid]'; }
    });
  }
  function nativeText(raw) {
    if(shortKnown.some(value=>raw.includes(value)||raw.includes(encodeURIComponent(value))||raw.includes(JSON.stringify(value).slice(1,-1))))
      return '[сообщение скрыто]';
    // maskNative already covers URLs, queries, driver passwords and key fields.
    // An auth scheme token goes first, as part of any key value around it.
    const schemed = replaceKnown(raw, knownMark).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, knownMark);
    return redactNativeJwt(tokens(maskNative(schemed).replaceAll(knownMark, marker), false))
      .trim().slice(0, 1000).trimEnd() || '[сообщение скрыто]';
  }
  function collect(value, depth = 0) {
    if (depth > 40) throw new Error('Redaction nesting limit');
    if (typeof value === 'string' && /^[\s]*[\[{]/.test(value)) {
      try { collect(JSON.parse(value), depth + 1); } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      return;
    }
    if (!value || typeof value !== 'object') return;
    if (/password|secret|token|api.key|пароль/i.test(String(value.element || value.name || ''))) {
      for (const item of [value.text, value.value]) if (typeof item === 'string' && item.length >= 4) known.add(item);
    }
    for (const [key, item] of Object.entries(value)) {
      if ((secretField(key) || (logQueries && oauthField(value, key)) || usageCounters.has(key)) && typeof item === 'string' && item.length >= 4) known.add(item);
      else if (!forbiddenKey.test(key)) collect(item, depth + 1);
    }
  }
  function clean(value, seen = new Set(), depth = 0, preserveJsonText = false) {
    if (depth > 40) throw new Error('Redaction nesting limit');
    if (typeof value === 'string') {
      if (/^[\s]*[\[{]/.test(value)) {
        try {
          const cleaned=JSON.stringify(clean(JSON.parse(value, (key, item, context) =>
            typeof item === 'number' ? JSON.rawJSON(context.source) : item), seen, depth + 1, preserveJsonText));
          // Keep lossless JSON text when only insignificant whitespace differs.
          // Duplicate keys, noncanonical escapes or any redaction still use the
          // cleaned serialization, so discarded input cannot escape redaction.
          return preserveJsonText&&value.replace(/"(?:\\.|[^"\\])*"|[ \t\r\n]+/g,part=>part[0]==='"'?part:'')===cleaned?value:cleaned;
        }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      }
      return text(value);
    }
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value !== 'object' || seen.has(value)) throw new Error('Unsupported redaction input');
    if (JSON.isRawJSON(value) && typeof scalar(value) === 'number') return value;
    seen.add(value);
    try {
      if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[binary omitted]';
      if (['system', 'developer'].includes(value.role) || ['analysis', 'summary'].includes(value.channel)) return { omitted: 'non-visible instructions or reasoning' };
      if (Array.isArray(value)) return value.map(item => clean(item, seen, depth + 1, preserveJsonText));
      if (['image', 'audio', 'video', 'image_url', 'input_image', 'resource'].includes(value.type)) return { type: 'text', text: '[binary artifact omitted]' };
      if ((/password|secret|token|api.key|пароль/i.test(String(scalar(value.element) || scalar(value.name) || '')))
          && ('text' in value || 'value' in value)) return { redacted: 'credential input' };
      const result = Object.create(null);
      for (const [key, item] of Object.entries(value)) {
        if (forbiddenKey.test(key)) continue;
        if (usageCounters.has(key)) {
          const count = scalar(item);
          result[key] = count === null || (Number.isSafeInteger(count) && count >= 0) ? item : marker;
        }
        else if (secretField(key) || (logQueries && oauthField(value, key))) result[key] = marker;
        // A native failure and its native copy keep the nativeText form, so the
        // journal returns an already sanitized failure unchanged.
        else if (sanitizeNativeErrors && typeof item === 'string' && (key === 'error_details' || key === 'message'
            && (value.kind === 'error' || value.code === 'NODE_EXECUTION_FAILED' || /^(?:loginom|native)_/.test(value.source))))
          result[key] = nativeText(item);
        else if (['code', 'command', 'cmd'].includes(key) && typeof item === 'string'
            && /password|passwd|cookie|authorization|private.?key/i.test(item)) result[key] = '[credential operation omitted]';
        else result[key] = clean(item, seen, depth + 1, preserveJsonText);
      }
      return result;
    } finally { seen.delete(value); }
  }
  return { redact(value, {preserveJsonText = false} = {}) {
    try { collect(value); return clean(value, new Set(), 0, preserveJsonText); }
    catch { return { type: 'redaction_failure', omitted: true, reason: 'Content omitted because redaction could not complete' }; }
  }, prime(value) { collect(value); }, text, nativeText };
}

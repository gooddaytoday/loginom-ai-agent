const sensitiveKey = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|password|passwd|token|cookie|authorization|private[_-]?key)(?:$|[_-])/i;
const forbiddenKey = /^(?:reasoning|reasoning_content|reasoning_details|codex_reasoning_items|system_prompt|systemPrompt|developer_prompt|browser_profile|binary|base64)$/i;
const marker = '[redacted]';
const usageCounters = new Set(['input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens', 'total_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'cached_tokens', 'reasoning_tokens']);
const secretField = key => sensitiveKey.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
const quotedBoundary = String.raw`(?=[^\S\r\n]*(?:[;\r\n]|$))`;
const passwordAssignment = String.raw`(?<![?&#])\bpassword\b["']?[^\S\r\n]*=`;
const driverAssignment = String.raw`(\bpwd\b["']?[^\S\r\n]*[:=]|${passwordAssignment})[^\S\r\n]*`;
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
const nativeKey = String.raw`(?<![?&#\p{L}\p{N}_])(?:[a-z][a-z0-9_]*(?:key|token|secret|password)|api[_-]?key|passwd|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|token|secret|sessionid|signature)(?![\p{L}\p{N}_])["']?\s*[:=]\s*|(?:пароль|токен|секретный ключ)\s*[:=]\s*`;
const nativeSpan = new RegExp([
  String.raw`(?<url>\b(?!file:)[a-z][a-z0-9+.-]*(?::(?:\\?\/){2}|%3a%2f%2f))`,
  `(?<path>${pathRoot})`,
  `(?<driver>${driverAssignment})`,
  `(?<field>${nativeKey})`,
  String.raw`(?<query>[?&#][^\s?&#=]+=)`,
].join('|'), 'giu');
const nextPathRoot = new RegExp(pathRoot, 'giu');
const wordChar = char => char !== undefined && /[\p{L}\p{N}]/u.test(char);
const inWord = (raw, index) => wordChar(raw[index - 1]) && wordChar(raw[index + 1]);
const firstMatch = (raw, from, end, pattern) => {
  const index = raw.slice(from, end).search(pattern);
  return index < 0 ? end : from + index;
};
const lineEnd = (raw, from) => firstMatch(raw, from, raw.length, /[\r\n]/);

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

const jsonMembers = value => value && typeof value === 'object' && !JSON.isRawJSON(value)
  ? (Array.isArray(value) ? 0 : Object.keys(value).length) + Object.values(value).reduce((count, item) => count + jsonMembers(item), 0) : 0;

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

function driverValueEnd(raw, start) {
  const quoted = raw[start] === '"' || raw[start] === "'";
  let longestEnd = -1;
  for (const parser of quoted ? quotedDriverValues : [otherDriverValue]) {
    parser.lastIndex = start;
    if (parser.test(raw)) longestEnd = Math.max(longestEnd, parser.lastIndex);
  }
  // Drivers do not quote with typographic marks, but a separator inside them
  // still must not end the masked value. An unclosed mark hides the rest.
  if (!quoted && textQuotes.includes(raw[start])) {
    const close = closingQuote(raw, raw[start], start + 1, lineEnd(raw, start));
    longestEnd = close < 0 ? raw.length : Math.max(longestEnd, close + 1);
  }
  return longestEnd < 0 ? raw.length : longestEnd;
}

// One left-to-right pass over native text: each recognizer consumes its whole
// span, so no later rule sees a secret that an earlier rule already cut.
function maskNative(raw) {
  nativeSpan.lastIndex = 0;
  let output = '', copied = 0, match;
  while ((match = nativeSpan.exec(raw))) {
    const span = nativeMask(raw, match, nativeSpan.lastIndex);
    if (!span) continue;
    output += raw.slice(copied, match.index) + span.text;
    copied = nativeSpan.lastIndex = Math.max(span.end, nativeSpan.lastIndex);
  }
  return output + raw.slice(copied);
}

function nativeMask(raw, match, matchEnd) {
  const group = match.groups;
  if (group.path) return {text: '[путь скрыт]', end: pathEnd(raw, match.index, matchEnd)};
  if (group.driver) return {text: /^pwd/i.test(group.driver) ? marker : group.driver.trimEnd() + ' ' + marker,
    end: driverValueEnd(raw, matchEnd)};
  if (group.url) return {text: '[URL скрыт]', end: withInnerPath(raw, match.index + 1, urlEnd(raw, match.index))};
  if (group.field) return {text: group.field.replace(/([:=])\s*$/, '$1 ') + marker,
    end: withInnerPath(raw, matchEnd, valueEnd(raw, matchEnd, /\s/))};
  const key = new URLSearchParams(group.query.slice(1)).keys().next().value;
  if (!key || !secretParam(key)) return undefined;
  return {text: group.query + marker, end: withInnerPath(raw, matchEnd, valueEnd(raw, matchEnd, /[\s&#]/))};
}

// A URL runs to whitespace. Inside quotes it runs to the matching closer; text
// glued to that closer, other than punctuation, still belongs to the URL.
function urlEnd(raw, start) {
  const end = lineEnd(raw, start), space = firstMatch(raw, start, end, /\s/);
  const opener = closers[raw[start - 1]] ? raw[start - 1] : undefined;
  const close = opener ? closingQuote(raw, opener, start, end) : -1;
  if (close < 0) return space;
  const after = firstMatch(raw, close, end, /\s/);
  return /^[^\p{L}\p{N}&=?#%+/\\@~_-]*$/u.test(raw.slice(close + 1, after)) ? close : Math.max(space, after);
}

// An absolute path runs to the end of its line or to the next path. Inside
// quotes it ends at the matching closer when one is found before the next
// quoted path; an unquoted path inside the quotes is part of this one.
function pathEnd(raw, start, rootEnd) {
  const end = lineEnd(raw, start), opener = closers[raw[start - 1]] ? raw[start - 1] : undefined;
  nextPathRoot.lastIndex = rootEnd;
  let bound = end, match;
  while ((match = nextPathRoot.exec(raw)) && match.index < end) {
    const quoted = closers[raw[match.index - 1]] !== undefined;
    if (!opener || quoted) { bound = quoted ? match.index - 1 : match.index; break; }
  }
  if (!opener) return bound;
  const close = closingQuote(raw, opener, start, bound);
  return close < 0 ? bound : close;
}

// A secret value runs to `stop`; a quoted one also through its closer, and an
// unclosed one to the end of its line. A value that arrived already masked ends
// at its marker, so text sanitized twice keeps the same punctuation; known values
// replaced in this call carry `knownMark` instead and never end a value early.
function valueEnd(raw, start, stop) {
  if (raw.startsWith(marker, start)) return start + marker.length;
  const end = lineEnd(raw, start), plain = firstMatch(raw, start, end, stop);
  if (start >= end || !textQuotes.includes(raw[start])) return plain;
  const close = closingQuote(raw, raw[start], start + 1, end);
  return close < 0 ? end : Math.max(plain, close + 1);
}

// A path inside a URL or value, such as an unencoded file parameter, keeps the path rule.
function withInnerPath(raw, from, end) {
  nextPathRoot.lastIndex = from;
  const inner = nextPathRoot.exec(raw);
  return inner && inner.index < end ? Math.max(end, pathEnd(raw, inner.index, nextPathRoot.lastIndex)) : end;
}

// Apostrophes inside words never close. A closer must end a token and leave the
// rest of the bounded line balanced, so an apostrophe followed by more of the
// path, such as `Teachers' Notes\x'`, leaves an unmatched closer behind it.
function closingQuote(raw, opener, from, bound) {
  for (let index = from; index < bound; index++) {
    if (closers[opener].includes(raw[index]) && !inWord(raw, index) && !wordChar(raw[index + 1])
      && balancedTail(raw, opener, index + 1, bound)) return index;
  }
  return -1;
}

function balancedTail(raw, opener, from, bound) {
  const close = closers[opener];
  let depth = 0;
  for (let index = from; index < bound; index++) {
    const char = raw[index];
    const opens = char === opener, closes = close.includes(char);
    if (!opens && !closes || inWord(raw, index)) continue;
    // A symmetric quote opens after a non-word before text and closes after text.
    // An ambiguous one, such as `)'.`, counts as a closer: the farther boundary wins.
    const openLike = opens && (!closes || !wordChar(raw[index - 1]) && /\S/.test(raw[index + 1] ?? ' '));
    const closeLike = closes && (!opens || /\S/.test(raw[index - 1] ?? ' ') && !wordChar(raw[index + 1]));
    if (openLike && !closeLike) depth++;
    else if (depth) depth--;
    else return false;
  }
  return true;
}

function omitWorkspaceUiText(ui) {
  const blockerLists=['dialogs','messages','masks'];
  if(!Array.isArray(ui?.elements)||!blockerLists.every(key=>Array.isArray(ui[key])))return ui;
  const clean={...ui},blockerRefs=new Set();
  for(const key of blockerLists) {
    clean[key]=ui[key].map(item=>{
      if(!item||typeof item!=='object'||Array.isArray(item)||JSON.isRawJSON(item))return item;
      if(typeof item.ref==='string')blockerRefs.add(item.ref);
      const {title,text,error_toast,...facts}=item;
      if(error_toast&&typeof error_toast==='object') {
        const {caption,message,...toastFacts}=error_toast;
        facts.error_toast=toastFacts;
      }
      return facts;
    });
  }
  // The workspace also lists dialog controls and blocker elements as labelled
  // controls. Retain their structure and field values, but omit those labels.
  clean.elements=ui.elements.map(element=>{
    if(!element || (element.scope!=='dialog'&&!blockerRefs.has(element.ref)))return element;
    const {label,...facts}=element;
    if(element.signature) {
      const {label,...signature}=element.signature;
      facts.signature=signature;
    }
    return facts;
  });
  return clean;
}

const calculatorValidationCode='WIZARD_CALCULATOR_VALIDATION_FAILED';
const calculatorDialogDismissed='wizard_calculator_preview_error_dismissed';
const calculatorDialogSource='loginom_calculator_preview_error_dialog';
const omitMessage=value=>typeof value?.message==='string'?{...value,message:marker}:value;
function omitWorkspaceUiField(record,key,value) {
  if(key==='ui')return omitWorkspaceUiText(value);
  if(key==='message' && typeof value==='string'
    && (record.source===calculatorDialogSource || record.event===calculatorDialogDismissed
      || record.cause?.code===calculatorValidationCode))return marker;
  if(key==='cause' && value?.code===calculatorValidationCode)return omitMessage(value);
  if(key!=='error' && key!=='trace')return value;
  // The compact calculator rollback proof retains event names and refs but
  // omits the validation event's source. The dismissal still binds its text.
  const nativeDialog=record.output?.wizard?.calculator_validation?.source===calculatorDialogSource
    || Array.isArray(record.trace) && record.trace.some(entry=>entry?.event===calculatorDialogDismissed);
  if(nativeDialog && key==='error' && value?.code===calculatorValidationCode)return omitMessage(value);
  if(nativeDialog && key==='trace' && Array.isArray(value))
    return value.map(entry=>entry?.event==='wizard_calculator_validation_failed'?omitMessage(entry):entry);
  return value;
}

export function createRedactor(knownValues = [], {logQueries = false, sanitizeNativeErrors = false} = {}) {
  const known = new Set(knownValues.filter(value => typeof value === 'string' && value.length >= 4));
  const shortKnown = knownValues.filter(value => typeof value === 'string' && value.length > 0 && value.length < 4)
    .flatMap(secret => [secret, JSON.stringify(secret).slice(1, -1),
      ...(secret.isWellFormed() ? [encodeURIComponent(secret)] : [])]);
  const hasShortKnown = raw => shortKnown.some(secret => raw.includes(secret));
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
  function tokens(value) {
    return value.replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g, marker)
      .replace(/\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,})\b|AIza[A-Za-z0-9_-]{35}/g, marker)
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, marker)
      .replace(/\b(?:Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+/gi, match => match.split(':', 1)[0] + ': ' + marker)
      .replace(/data:(?:image|audio|video|application)\/[^\s"']+/gi, '[binary omitted]');
  }
  function text(raw, preserveUnredacted = false) {
    const value = tokens(redactDriverPasswords(replaceKnown(raw), logQueries));
    return value.replace(logQueries ? logFieldPattern : fieldPattern, part => {
      if (part[0] === '?' || part[0] === '&') return redactQuery(part);
      if (!/^https?:\/\//i.test(part)) return part.replace(/([:=])\s*[\s\S]*$/, '$1 ' + marker);
      try {
        const query = part.indexOf('?');
        const hash = part.indexOf('#');
        const hasQuery = query >= 0 && (hash < 0 || query < hash);
        const url = new URL(hasQuery ? part.slice(0, query) : part);
        const parsed = url.href + (hasQuery ? part.slice(query) : '');
        if (url.username || url.password) { url.username = ''; url.password = ''; }
        const result = (url.href + (hasQuery ? redactQuery(part.slice(query)) : ''))
          .replace(/#[\s\S]*$/, fragment => /token|password|secret|key|auth|pwd=/i.test(fragment) ? '#' + marker : fragment);
        // Node output cells keep the original URL when nothing was removed.
        return preserveUnredacted && result === parsed ? part : result;
      } catch { return '[URL omitted: invalid]'; }
    });
  }
  function nativeText(raw) {
    if(hasShortKnown(raw))
      return '[сообщение скрыто]';
    // maskNative already covers URLs, queries, driver passwords and key fields.
    // An auth scheme token goes first, as part of any key value around it.
    const schemed = replaceKnown(raw, knownMark).replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, knownMark);
    return tokens(maskNative(schemed).replaceAll(knownMark, marker))
      .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,'[секрет скрыт]')
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'')
      .trim().slice(0,1000)||'[сообщение скрыто]';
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
  function clean(value, seen, depth, options) {
    if (depth > 40) throw new Error('Redaction nesting limit');
    if (typeof value === 'string') {
      // Check the whole string first, including passwords that are themselves valid JSON.
      if (shortKnown.includes(value)) return marker;
      if (/^[\s]*[\[{"]/.test(value)) {
        try {
          const parsed=JSON.parse(value, (key, item, context) =>
            typeof item === 'number' ? JSON.rawJSON(context.source) : item);
          if (typeof parsed === 'string') {
            return shortKnown.includes(parsed) || known.has(parsed) ? marker : text(value, options.preserveUnredacted);
          }
          const cleaned=JSON.stringify(clean(parsed, seen, depth + 1, {...options, parsedJson:true}));
          // Keep lossless JSON text when only insignificant whitespace differs.
          // Duplicate keys, noncanonical escapes or any redaction still use the
          // cleaned serialization, so discarded input cannot escape redaction.
          if(options.preserveJsonText&&value.replace(/"(?:\\.|[^"\\])*"|[ \t\r\n]+/g,part=>part[0]==='"'?part:'')===cleaned)return value;
          // Node output cells also keep escapes when nothing was removed. Every
          // member colon must survive parsing, so no duplicate key hid a value.
          return options.preserveUnredacted&&cleaned===JSON.stringify(parsed)
            &&jsonMembers(parsed)===value.replace(/"(?:\\.|[^"\\])*"/g,'').split(':').length-1?value:cleaned;
        }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      }
      return text(value, options.preserveUnredacted);
    }
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value !== 'object' || seen.has(value)) throw new Error('Unsupported redaction input');
    if (JSON.isRawJSON(value) && typeof scalar(value) === 'number') return value;
    seen.add(value);
    try {
      if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[binary omitted]';
      if (['system', 'developer'].includes(value.role) || ['analysis', 'summary'].includes(value.channel)) return { omitted: 'non-visible instructions or reasoning' };
      if (Array.isArray(value)) return value.map(item => clean(item, seen, depth + 1, options));
      if (['image', 'audio', 'video', 'image_url', 'input_image', 'resource'].includes(value.type)) return { type: 'text', text: '[binary artifact omitted]' };
      if ((/password|secret|token|api.key|пароль/i.test(String(scalar(value.element) || scalar(value.name) || '')))
          && ('text' in value || 'value' in value)) return { redacted: 'credential input' };
      const result = Object.create(null);
      for (const [key, raw] of Object.entries(value)) {
        if (forbiddenKey.test(key)) continue;
        // Parsed JSON keys are user data. Short matches hide the full key.
        const maskedKey = options.parsedJson && hasShortKnown(key) ? marker : replaceKnown(key);
        let outputKey = maskedKey;
        if (maskedKey !== key) {
          // Keep the value of every field, including any original key matching the mask.
          for (let suffix = 2; Object.hasOwn(value, outputKey) || Object.hasOwn(result, outputKey); suffix++) {
            outputKey = `${maskedKey} (${suffix})`;
          }
        }
        const item=options.omitWorkspaceUiText?omitWorkspaceUiField(value,key,raw):raw;
        if (usageCounters.has(key)) {
          const count = scalar(item);
          result[outputKey] = count === null || (Number.isSafeInteger(count) && count >= 0) ? item : marker;
        }
        else if (secretField(key) || (logQueries && oauthField(value, key))) result[outputKey] = marker;
        // A native failure and its native copy keep the nativeText form, so the
        // journal returns an already sanitized failure unchanged.
        else if (sanitizeNativeErrors && typeof item === 'string' && (key === 'error_details' || key === 'message'
            && (value.kind === 'error' || value.code === 'NODE_EXECUTION_FAILED' || /^(?:loginom|native)_/.test(value.source))))
          result[outputKey] = nativeText(item);
        else if (['code', 'command', 'cmd'].includes(key) && typeof item === 'string'
            && /password|passwd|cookie|authorization|private.?key/i.test(item)) result[outputKey] = '[credential operation omitted]';
        else result[outputKey] = clean(item, seen, depth + 1, options);
      }
      return result;
    } finally { seen.delete(value); }
  }
  return { redact(value, options = {}) {
    try { collect(value); return clean(value, new Set(), 0, options); }
    catch { return { type: 'redaction_failure', omitted: true, reason: 'Content omitted because redaction could not complete' }; }
  }, prime(value) { collect(value); }, text, nativeText };
}

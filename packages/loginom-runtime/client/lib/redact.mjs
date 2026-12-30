const sensitiveKey = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|password|passwd|token|cookies?|authorization|private[_-]?key)(?:$|[_-])/i;
const forbiddenKey = /^(?:reasoning|reasoning_content|reasoning_details|codex_reasoning_items|system_prompt|systemPrompt|developer_prompt|browser_profile|binary|base64)$/i;
const marker = '[redacted]';
const credentialOperation = /password|passwd|cookie|authorization|private.?key/i;
const omittedCredentialOperation = '[credential operation omitted]';
const exceptionIdentifier = /^[A-Z][A-Z0-9_]{1,100}$/;
const providerToken = /\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,})\b|AIza[A-Za-z0-9_-]{35}/g;
const authToken = /\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi;
const headerValue = /\b(?:Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+/gi;
const binaryValue = /data:(?:image|audio|video|application)\/[^\s"']+/gi;
const maskHeader = value => value.split(':', 1)[0] + ': ' + marker;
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
const basePathRoot = String.raw`(?<![\p{L}\p{N}_.~$%@\\/-])(?:file:(?:\\?\/)+|[a-z]:[\\/]|(?<!:)[\\/]{2}[^\s\\/]|\\(?:users|documents and settings)[\\/]|\/[^\s\\/]+\/|~[\p{L}\p{N}_.-]*\/)`;
const pathRoot = String.raw`(?<![\p{L}\p{N}_.~$%@\\/-])(?<!\[путь скрыт\])(?:file:(?:\\?\/)+|[a-z]:[\\/]|(?<!:)[\\/]{2}[^\s\\/]|\\(?:users|documents and settings)[\\/]|\/(?=[^\s\\/]+\/|[\p{L}\p{N}_.~-])|~[\p{L}\p{N}_.-]*\/)`;
const nativeKey = String.raw`(?<![?&#\p{L}\p{N}_])(?:[a-z][a-z0-9_]*(?:key|token|secret|password)|api[_-]?key|passwd|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|token|secret|sessionid|signature)(?![\p{L}\p{N}_])["']?\s*[:=]\s*|(?:пароль|токен|секретный ключ)\s*[:=]\s*`;
const baseNativeSpan = new RegExp([
  `(?<path>${basePathRoot})`,
  `(?<driver>${driverAssignment})`,
  `(?<field>${nativeKey})`,
  String.raw`(?<query>[?&#][^\s?&#=]+=)`,
].join('|'), 'giu');
const authHeader = '(?:(?:proxy-)?authorization|(?:set-)?cookie)';
const authHeaderKey = new RegExp(`^${authHeader}$`, 'i');
const authorityName = String.raw`(?<![\p{L}\p{N}_.%+/-])[\p{L}\p{N}_.%+-]+`;
const authorityHost = String.raw`(?:[a-z0-9]|\[[0-9a-f:])`;
const connectionAddress = '(?:server|host(?:[ _]?name)?|addr(?:ess)?|network[ _]address|data[ _]source)';
const connectionAddressKey = new RegExp(`^${connectionAddress}$`, 'i');
const additionalNativeSpan = new RegExp([
  String.raw`(?<scheme>(?<![a-z0-9+.-])[a-z0-9+.-]+)(?::(?:\\?\/){2}|%3a%2f%2f)`,
  `(?<path>${pathRoot})`,
  String.raw`(?<oracle>${authorityName}/(?:"[^"\r\n]*"|(?<oracleBare>[^\s:/@\\]+))@(?<oracleEasy>/{2})?${authorityHost})`,
  String.raw`(?<![?&#\p{L}\p{N}_-])(?<key>${connectionAddress}|[a-z][a-z0-9_-]*|пароль|токен|секретный ключ)(?:(?<keyQuote>\\?"|')(?:\s|\\[nrt])*|[^\S\r\n]*)(?<separator>=>|:=|[:=])`,
  // Consume just one character when a speculative name is not an authority;
  // a sensitive field can still start inside it, for example cfg.masterKey.
  String.raw`(?=(?<colonUser>${authorityName}):)[\s\S]`,
  String.raw`(?<query>[?&#][^\s?&#=]+=)`,
].join('|'), 'giu');
const nextPathRoot = new RegExp(basePathRoot, 'giu');
const pathSeparator = /[\\/]/;
const pathStop = /[\s,;:|()[\]{}<>"`«»‹›“”']/g;
const simpleUnquotedDirectory = /^(?:file:)?[\\/]*(?:[a-z]:)?[\p{L}\p{M}\p{N}_.%+~\\/-]*$/iu;
const fileUriSuffix = /[?#]/g;
const urlHostLabel = String.raw`(?:[\p{L}\p{N}_-]|\[redacted\])+`;
const urlAuthority = new RegExp(
  String.raw`^(?<userInfo>[^/?#\\@]*@)?(?:\[[a-f\d:.]*:[a-f\d:.]+\]|\[::\]|${urlHostLabel}(?:\.${urlHostLabel})*\.?)` +
  String.raw`(?::\d+)?(?=$|[\s\\/?#"'\];,)|}>»’”])`, 'iu');
const encodedUrlDelimiter = /%(?:2f|3f|23)/gi;
const fileContext = /(?<![\p{L}\p{N}_])(?:files?|файл(?:[аеуы]|ами?|ах|ов|ом)?|не удалось открыть)[^\S\r\n]+["'`«‘“„]?$/iu;
const fileNameTail = /[\p{L}\p{N}_.-]*\.[a-z][a-z0-9]{0,7}(?=$|[\s"',;)\]»’”“]|[.:](?:\s|$))/iyu;
const driverKey = /(?:password|passwd|pwd)$|^(?:pass|пароль)$/i;
const nativeCredentialKey = key => secretField(key) || driverKey.test(key) ||
  /(?:token|secret)$|(?:api|access|account|master|secret|private|subscription|signing|encryption)[_-]?key$|^(?:credentials?|session[_-]?id|signature|токен|секретный ключ)$/i.test(key);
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
const secretParam = key => secretField(key) || /^(?:pwd|key|sig|signature|auth|credential|session(?:[_-]?id)?|sid)$/i.test(key);

function* queryEdits(text, offset) {
  const hash = text.indexOf('#');
  const query = hash < 0 ? text : text.slice(0, hash);
  for (const match of query.matchAll(/([?&])([^?&=]+)=([^&]*)/g)) {
    const key = match[2];
    const decoded = new URLSearchParams(key + '=').keys().next().value;
    if (decoded && secretParam(decoded))
      yield {start:offset+match.index+key.length+2,end:offset+match.index+match[0].length,replacement:'%5Bredacted%5D'};
  }
}

// The first match consumes either an entire URL/query or an inline assignment.
const fields = [
  /https?:\/\/[^\s<>"'`]+/,
  /(?:пароль|токен|секретный ключ)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&]+)/,
  /\b(?:[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)|api[_-]?key|password|passwd|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&]+)/,
];
const bareQuery = /[?&][\w%.-]+=[^\s<>"'`]+/;
const httpUrlPattern = new RegExp(fields[0].source, 'gi');
const driverFieldPattern = new RegExp([fields[0].source, textDriverAssignment].join('|'), 'gi');
const logDriverFieldPattern = new RegExp([fields[0].source, bareQuery.source, textDriverAssignment].join('|'), 'gi');
const fieldPattern = new RegExp(fields.map(field => field.source).join('|'), 'gi');
const logFieldPattern = new RegExp([fields[0], bareQuery, ...fields.slice(1)].map(field => field.source).join('|'), 'gi');

const jsonMembers = value => value && typeof value === 'object' && !JSON.isRawJSON(value)
  ? (Array.isArray(value) ? 0 : Object.keys(value).length) + Object.values(value).reduce((count, item) => count + jsonMembers(item), 0) : 0;

function* driverPasswordEdits(raw, logQueries) {
  const search = logQueries ? logDriverFieldPattern : driverFieldPattern;
  search.lastIndex = 0;
  let match;
  while ((match = search.exec(raw))) {
    const assignment = match[1];
    if (!assignment) continue;
    search.lastIndex = driverValueEnd(raw, search.lastIndex);
    if (/^pwd\b/i.test(assignment)) yield {start:match.index,end:search.lastIndex,replacement:marker};
    else yield {start:match.index+assignment.length,end:search.lastIndex,replacement:' '+marker};
  }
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

function nativeScanBounds(raw) {
  const paths = [...raw.matchAll(nextPathRoot)];
  const quotedPaths = paths.filter(path => closers[raw[path.index - 1]]);
  let pathIndex = 0, quotedPathIndex = 0, lineBreak = -1;
  const newlines = /[\r\n]/g;
  const quoteCache = new Map();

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
  function pathBounds(start, rootEnd, boundEnd = raw.length) {
    const end = Math.min(endOfLine(start), boundEnd);
    const opener = raw[start - 1];
    const quoted = Boolean(closers[opener]);
    const next = nextPath(rootEnd, quoted);
    const bound = next && next.index < end ? next.index - (closers[raw[next.index - 1]] ? 1 : 0) : end;
    const close = quoted ? findCloser(opener, start, bound) : -1;
    return {end:close < 0 ? bound : close, close};
  }

  function pathEdits(start, rootEnd, boundEnd = raw.length) {
    const fileUri = /^file:/i.test(raw.slice(start,start + 5));
    const opener = raw[start - 1];
    const quoted = Boolean(closers[opener]);
    const lineLimit = Math.min(endOfLine(start), boundEnd);
    const legacy = quoted ? pathBounds(start, rootEnd, boundEnd) : {end:lineLimit,close:-1};
    // An embedded path can make the base mask continue beyond the URI's quote.
    const ambiguous = quoted && (legacy.close < 0 || fileUri && findCloser(opener, rootEnd, lineLimit) > legacy.end);
    const end = fileUri && ambiguous ? lineLimit : legacy.end;
    const hidden = {end, edits:[{start,end,replacement:'[путь скрыт]'}]};
    if (ambiguous) return hidden;

    // Locate the basename inside the protected span. A file URI tail is never a path component.
    const pathLimit = fileUri ? firstMatch(raw, rootEnd, end, fileUriSuffix) : end;
    const path = raw.slice(start, pathLimit);
    const last = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    if (last < 0 || last + 1 >= path.length || last === 1 && pathSeparator.test(path[0])) return hidden;

    const nameStart = start + last + 1;
    const directory = raw.slice(start, nameStart);
    if (fileUri && /^file:(?:\\?\/){2}$/i.test(directory)) return hidden;
    // In free text a slash after a space can be part of a diagnostic or another path.
    // Keep the entire span hidden when the absolute directory cannot be established.
    if (!quoted && !simpleUnquotedDirectory.test(directory)) return hidden;
    const nameEnd = quoted ? pathLimit : firstMatch(raw, nameStart, pathLimit, fileUri ? /\s/ : pathStop);
    if (nameStart === nameEnd || /^\.{1,2}$/.test(raw.slice(nameStart, nameEnd))) return hidden;

    const edits = [{start,end:nameStart,replacement:'[путь скрыт]'+path[last],pathPrefix:true}];
    if (nameEnd < end) edits.push({start:nameEnd,end,replacement:''});
    return {end, edits};
  }

  function withInnerPath(from, end) {
    const inner = nextPath(from, false);
    return inner && inner.index < end ? Math.max(end, pathBounds(inner.index, inner.index + inner[0].length).end) : end;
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

  return {endOfLine, nextPath, findCloser, pathEdits, withInnerPath, urlEnd};
}

function isOrdinaryToken(raw, start, key, separator, value) {
  return /^token$/i.test(key) && separator === ':' &&
    /\b(?:un)?expected[ \t]+$/i.test(raw.slice(Math.max(0, start - 24), start)) &&
    /^(['"])[\p{P}\p{S}]\1/u.test(raw.slice(value, value + 4));
}

// Ordinary diagnostics can keep a verified identifier prefix. The legacy scan
// still claims the rest of its span, including adjacent fields in compact JSON.
function ordinaryNativePrefix(raw, start, key, separator, value, end, jsonDelimiter) {
  const contents = raw.slice(value,end);
  if (raw[start - 1] !== '-' && relationalKey.test(key)) {
    if (jsonDelimiter) {
      const prefix = contents.match(/^"[\p{L}_][\p{L}\p{N}_.-]*"(?:\s*,\s*"(?:primary|foreign)[_-]?key"\s*:\s*"[\p{L}_][\p{L}\p{N}_.-]*")*(\}?)/iu);
      if (!prefix) return 0;
      // Only a wholly relational object keeps its own closing brace.
      return prefix[0].length - (jsonDelimiter === ',' ? prefix[1].length : 0);
    }
    return contents.match(/^[\p{L}_][\p{L}\p{N}_.-]*(?=$|[\s;,}\]])(?:;(?=$|\s))?/u)?.[0].length ?? 0;
  }
  if (isOrdinaryToken(raw, start, key, separator, value)) {
    return contents.match(/^(['"])[\p{P}\p{S}]\1/u)?.[0].length ?? 0;
  }
  return 0;
}

// Look for the base scheme delimiter once per run of scheme characters. A
// failed delimiter search from each hyphen in a long run is quadratic.
function nextBaseUrl(raw) {
  const runs = raw.matchAll(/[a-z0-9+.-]+/giu);
  const delimiter = /(?::(?:\\?\/){2}|%3a%2f%2f)/iy;
  let run, url, schemeEnd, end;
  return from => {
    while (true) {
      if (url?.start >= from) return url;
      if (!run || from >= schemeEnd) {
        do {
          run = runs.next().value;
          if (!run) return undefined;
          schemeEnd = run.index + run[0].length;
          delimiter.lastIndex = schemeEnd;
        } while (schemeEnd <= from || !delimiter.test(raw));
        end = delimiter.lastIndex;
      }
      for (let start = Math.max(run.index, from); start < schemeEnd; start++) {
        if (/[a-z]/iu.test(raw[start]) && !/\w/iu.test(raw[start - 1] ?? '') &&
            !/^file:/i.test(raw.slice(start, start + 5))) {
          return url = {start, value: end, groups: {url:true}};
        }
      }
      run = undefined;
    }
  };
}

function nativeUrlEdits(raw, start, authorityStart, end) {
  // Encoded separators delimit a wholly escaped URL, but can be data in raw userinfo.
  const authorityBound = /^%3a%2f%2f$/i.test(raw.slice(authorityStart - 9, authorityStart))
    ? firstMatch(raw, authorityStart, end, encodedUrlDelimiter) : end;
  const match = urlAuthority.exec(raw.slice(authorityStart, authorityBound));
  if (!match) return [{start,end,replacement:'[URL скрыт]'}];
  const userInfoEnd = authorityStart + (match.groups.userInfo?.length ?? 0);
  const hostEnd = authorityStart + match[0].length;
  return [
    ...userInfoEnd > authorityStart ? [{start:authorityStart,end:userInfoEnd,replacement:''}] : [],
    ...hostEnd < end ? [{start:hostEnd,end,replacement:''}] : [],
  ];
}

// Keep the migration scanner's matching order, name grammar and value stops.
// Store edits in source coordinates so an extension can mask a continuation
// without having to reconstruct a discarded quote or separator from a marker.
function baseNativeEdits(raw) {
  const {endOfLine, findCloser, pathEdits, withInnerPath, urlEnd} = nativeScanBounds(raw);
  const edits = [];
  function valueEnd(start, stop) {
    if (raw.startsWith(marker, start)) return start + marker.length;
    const end = endOfLine(start), plain = firstMatch(raw, start, end, stop);
    if (start >= end || !textQuotes.includes(raw[start])) return plain;
    const close = findCloser(raw[start], start + 1, end);
    return close < 0 ? end : Math.max(plain, close + 1);
  }
  const nextUrl = nextBaseUrl(raw);
  let from = 0, fieldMatch;
  while (from < raw.length) {
    if (fieldMatch === undefined || fieldMatch && fieldMatch.index < from) {
      baseNativeSpan.lastIndex = from;
      fieldMatch = baseNativeSpan.exec(raw);
    }
    const urlMatch = nextUrl(from);
    if (!fieldMatch && !urlMatch) break;
    const {start, value, groups} = urlMatch && (!fieldMatch || urlMatch.start <= fieldMatch.index) ? urlMatch : {
      start:fieldMatch.index, value:fieldMatch.index + fieldMatch[0].length, groups:fieldMatch.groups,
    };
    const {path, url, driver, field, query} = groups;
    from = value;
    let end, replacement, maskStart = start;
    if (path) {
      const {end, edits: pathMasks} = pathEdits(start, value);
      edits.push(...pathMasks);
      from = end;
      continue;
    } else if (url) {
      end = withInnerPath(start + 1, urlEnd(start, start, raw.length));
      edits.push(...nativeUrlEdits(raw, start, value, end));
      from = Math.max(end, value);
      continue;
    } else if (driver) {
      const bare = /^pwd/i.test(driver);
      if (!bare) maskStart = start + driver.trimEnd().length;
      replacement = bare ? marker : ' ' + marker;
      end = driverValueEnd(raw, value, endOfLine, findCloser);
    } else if (field) {
      const name = field.match(/^[^"'=:]+/)?.[0].trim();
      const separator = field.trimEnd().at(-1);
      const quote = separator === ':' && field.trimEnd().slice(0, -1).trimEnd().endsWith('"');
      // Check the whole property name even if the base matched a suffix.
      let keyStart = start;
      if (quote) while (/[\p{L}\p{N}_-]/u.test(raw[keyStart - 1] ?? '')) keyStart--;
      const jsonDelimiter = quote && raw[keyStart - 1] === '"' &&
        /([{,])\s*$/u.exec(raw.slice(Math.max(0, keyStart - 64), keyStart - 1))?.[1];
      end = withInnerPath(value, valueEnd(value, /\s/));
      const ordinary = ordinaryNativePrefix(raw, start, name, separator, value, end, jsonDelimiter);
      maskStart = ordinary ? value + ordinary : start + field.trimEnd().length;
      replacement = jsonDelimiter && !ordinary ? ' "' + marker + '"' : ' ' + marker;
    } else {
      const key = new URLSearchParams(query.slice(1)).keys().next().value;
      if (!key || !secretParam(key)) continue;
      maskStart = value;
      replacement = marker;
      end = withInnerPath(value, valueEnd(value, /[\s&#]/));
    }
    from = Math.max(end, value);
    if (maskStart < from) edits.push({start:maskStart, end:from, replacement});
  }
  return edits;
}

function additionalNativeEdits({raw,tokens}) {
  const {endOfLine, nextPath, findCloser, pathEdits, withInnerPath, urlEnd} = nativeScanBounds(raw);
  // A quoted or braced connection property after a semicolon starts a new value.
  const userInfoStop = /[\s/@\\]|;(?=[a-z][a-z0-9_-]*(?:=>|:=|[:=])(?:["{]|'[^'\s]*[ \t]))/gi;
  const userInfoHost = new RegExp(`(?:/{2})?${authorityHost}`, 'iy');
  let userInfoLimit = -1, addressEnd = -1;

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

  additionalNativeSpan.lastIndex = 0;
  const edits = [];
  let match, tokenIndex = 0;
  while ((match = additionalNativeSpan.exec(raw))) {
    let start = match.index;
    while (tokens[tokenIndex]?.end <= start) tokenIndex++;
    const masked = tokens[tokenIndex];
    if (masked && masked.start <= start) {
      additionalNativeSpan.lastIndex = masked.end;
      continue;
    }
    const matchEnd = additionalNativeSpan.lastIndex;
    let maskStart;
    const {path, scheme, oracle, oracleBare, oracleEasy, query, key, keyQuote, separator, colonUser} = match.groups;
    // Find the driver property boundary before interpreting anything inside its value.
    if (start >= addressEnd && key && !keyQuote && separator === '=' && connectionAddressKey.test(key)) {
      const value = skipSpace(raw, matchEnd, horizontalSpace);
      const pathStart = closers[raw[value]] ? value + 1 : value;
      // An absolute path can include a semicolon in its name.
      if (nextPath(pathStart, false)?.index !== pathStart) {
        addressEnd = driverValueEnd(raw, value, endOfLine, findCloser);
        const closer = closers[raw[value]];
        if (closer && addressEnd > value + 1 && closer.includes(raw[addressEnd - 1])) addressEnd--;
      }
      continue;
    }
    const bound = start < addressEnd ? addressEnd : raw.length;
    if (matchEnd > bound) {
      additionalNativeSpan.lastIndex = bound;
      continue;
    }
    const field = key && nativeCredentialKey(key);
    const driverAssignment = field && driverKey.test(key) && (separator.includes('=') || /pwd$/i.test(key));
    const hostEnd = driverAssignment ? undefined : userInfoHostEnd(start, colonUser ?? key, field, bound);
    let replacement, end;
    if (scheme) {
      const offset = scheme.search(/\b[a-z]/iu);
      if (offset < 0) continue;
      start += offset;
    }
    if (path || scheme && /^file:/i.test(raw.slice(start, start + 5))) {
      const {end, edits: pathMasks} = pathEdits(start, matchEnd, bound);
      additionalNativeSpan.lastIndex = Math.max(end, matchEnd);
      edits.push(...pathMasks);
      continue;
    }
    if (scheme || oracle || hostEnd !== undefined) {
      // The unquoted Oracle short form is ambiguous in a file diagnostic.
      if (oracleBare && !oracleEasy && fileContext.test(raw.slice(Math.max(0, start - 24), start)) &&
          /^[\p{L}\p{N}_.-]+$/u.test(oracleBare)) {
        fileNameTail.lastIndex = matchEnd;
        if (fileNameTail.test(raw)) continue;
      }
      replacement = '[URL скрыт]';
      const authorityEnd = hostEnd ?? matchEnd;
      // An absolute path inside quoted Oracle userinfo can extend the legacy mask.
      end = withInnerPath(scheme || oracle ? start + 1 : authorityEnd, urlEnd(start, authorityEnd, bound));
      if (scheme) {
        additionalNativeSpan.lastIndex = Math.min(Math.max(end, matchEnd), bound);
        edits.push(...nativeUrlEdits(raw, start, authorityEnd, additionalNativeSpan.lastIndex));
        continue;
      }
    } else if (query) {
      const param = new URLSearchParams(query.slice(1)).keys().next().value;
      if (!param || !(secretParam(param) || nativeCredentialKey(param) || /^code$/i.test(param))) continue;
      maskStart = matchEnd;
      replacement = marker;
      end = withInnerPath(matchEnd, valueEnd(matchEnd, /[\s&#]/g));
    } else {
      const escapedJson = keyQuote === '\\"';
      let beforeQuote = start - 2;
      if (keyQuote === '"' && raw[start - 1] === '"') {
        while (beforeQuote >= 0 && /\s/.test(raw[beforeQuote])) beforeQuote--;
      }
      const json = separator === ':' && (escapedJson || keyQuote === '"' && /[{,]/.test(raw[beforeQuote] ?? ''));
      const quotedJsonKey = json && raw.startsWith(keyQuote, start - keyQuote.length);
      if (!field && !(quotedJsonKey && /^auth$/i.test(key))) continue;
      const header = !keyQuote && authHeaderKey.test(key);
      const driver = !json && driverAssignment;
      const value = skipSpace(raw, matchEnd, escapedJson ? escapedJsonSpace : driver ? horizontalSpace : whitespace);
      if (!json && isOrdinaryToken(raw, start, key, separator, value)) continue;
      maskStart = matchEnd;
      replacement = ' ' + marker;
      if (quotedJsonKey) {
        replacement = ' ' + keyQuote + marker + keyQuote;
        end = jsonValueEnd(raw, value, keyQuote);
      } else if (driver) {
        if (/^pwd$/i.test(key)) { maskStart = start; replacement = marker; }
        end = driverValueEnd(raw, value, endOfLine, findCloser);
      } else if (header) {
        end = endOfLine(value);
      } else {
        end = withInnerPath(value, valueEnd(value, /\s/g));
      }
    }
    additionalNativeSpan.lastIndex = Math.min(Math.max(end, matchEnd), bound);
    edits.push({start:maskStart ?? start, end:additionalNativeSpan.lastIndex, replacement});
  }
  return edits;
}

// Merge every protected position. If the first part was deleted, an adjacent
// secret can still supply its marker (for example, in place of a URL host).
function unionNativeIntervals(...passes) {
  const merged = [];
  for (const edit of passes.flat().sort((a,b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && (edit.start < last.end || edit.start === last.end && !last.pathPrefix)) {
      if (!last.replacement && edit.start === last.end) last.replacement = edit.replacement;
      last.end = Math.max(last.end, edit.end);
    } else merged.push({...edit});
  }
  return merged;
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

function* privateKeySpans(raw) {
  const open = /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/g;
  const close = /-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g;
  let begin;
  while ((begin = open.exec(raw))) {
    close.lastIndex = open.lastIndex;
    if (!close.test(raw)) break;
    yield {start:begin.index, end:close.lastIndex, replacement:marker};
    open.lastIndex = close.lastIndex;
  }
}

function* jwtSpans(raw) {
  const segments = /[A-Za-z0-9_-]+/g;
  const tail = /\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/y;
  let segment;
  // Check each segment once, even when it contains many possible JWT prefixes.
  while ((segment = segments.exec(raw))) {
    const prefix = segment[0].search(/\beyJ(?=[A-Za-z0-9_-])/);
    if (prefix < 0) continue;
    tail.lastIndex = segments.lastIndex;
    if (!tail.test(raw)) continue;
    yield {start:segment.index + prefix, end:tail.lastIndex, replacement:'[секрет скрыт]'};
    segments.lastIndex = tail.lastIndex;
  }
}

function renderEdits(raw, edits) {
  let output = '', copied = 0;
  for (const {start,end,replacement} of edits) {
    output += raw.slice(copied, start) + replacement;
    copied = end;
  }
  return output + raw.slice(copied);
}

function replacementEdit(raw, replacement, offset, preserveEdges) {
  let start = 0, end = raw.length, limit = replacement.length;
  if (preserveEdges) {
    while (start < end && start < limit && raw[start] === replacement[start]) start++;
    while (end > start && limit > start && raw[end-1] === replacement[limit-1]) { end--; limit--; }
  }
  return {start:offset+start,end:offset+end,replacement:replacement.slice(start,limit)};
}

// URL serialization can lowercase letters, escape UTF-8 bytes and add a slash.
function* urlHeadEdits(raw, normalized, offset) {
  if (raw === normalized) return;
  const before = percentDecoded(raw), after = percentDecoded(normalized);
  const left = before.text.toLowerCase(), right = after.text.toLowerCase();
  const padded = normalized.endsWith('/') && after.text.length === before.text.length+1 && right === left + '/';
  const spelling = padded ? normalized.slice(0,-1) : normalized;
  if (padded || before.text.length === after.text.length && left === right) {
    const project = (index, end) => after.sourceIndex(before.decodedIndex(index, end), end);
    yield {start:offset,end:offset+raw.length,replacement:spelling,project};
    if (padded) yield {start:offset+raw.length,end:offset+raw.length,replacement:'/'};
  } else yield replacementEdit(raw,normalized,offset,true);
}

function* urlNormalizationEdits(raw, normalized, offset) {
  const parts = /^(https?:[/\\]{2,})([^/\\]*)(.*)$/i;
  const before = parts.exec(raw), after = parts.exec(normalized);
  if (!before || !after) {
    yield* urlHeadEdits(raw, normalized, offset);
    return;
  }
  const [,scheme, authority, path] = before;
  const [,schemeAfter, authorityAfter, pathAfter] = after;
  const hostParts = value => {
    const hostStart = value.lastIndexOf('@') + 1;
    const portStart = value.indexOf(':', Math.max(hostStart, value.lastIndexOf(']') + 1));
    const hostEnd = portStart === -1 ? value.length : portStart;
    return [value.slice(0,hostStart),value.slice(hostStart,hostEnd),value.slice(hostEnd)];
  };
  // Keep the host's coordinates even when canonicalization also drops user
  // info or a default port, or rewrites part of the path.
  const source = [scheme, ...hostParts(authority), path];
  const target = [schemeAfter, ...hostParts(authorityAfter), pathAfter];
  for (let index = 0; index < source.length; index++) {
    yield* urlHeadEdits(source[index], target[index], offset);
    offset += source[index].length;
  }
}

// Only technical text and exported logs guess credentials by name. In formulas, source code and data cells a name such
// as `monthKey`, `token` or `password` is ordinary, and masking its value broke scenario building (owner, 22.12.2026).
function* textFieldEdits(raw, {logQueries, credentialNames}, preserveUnredacted, normalizedURLs) {
  for (const match of raw.matchAll(logQueries ? logFieldPattern : credentialNames ? fieldPattern : httpUrlPattern)) {
    const part = match[0], offset = match.index;
    if (part[0] === '?' || part[0] === '&') {
      yield* queryEdits(part, offset);
      continue;
    }
    if (!/^https?:\/\//i.test(part)) {
      yield replacementEdit(part, part.replace(/([:=])\s*[\s\S]*$/, '$1 ' + marker), offset, true);
      continue;
    }
    const query = part.indexOf('?'), hash = part.indexOf('#');
    const hasQuery = query >= 0 && (hash < 0 || query < hash);
    let url;
    try { url = new URL(hasQuery ? part.slice(0, query) : part); }
    catch {
      yield replacementEdit(part, '[URL omitted: invalid]', offset, false);
      continue;
    }
    const parsed = url.href;
    url.username = ''; url.password = '';
    const href = url.href;
    const fragment = hasQuery ? hash < 0 ? '' : part.slice(hash) : url.hash;
    const hideFragment = /token|password|secret|key|auth|pwd=/i.test(fragment);
    const queryMasks = hasQuery ? [...queryEdits(part.slice(query), offset+query)] : [];
    // Node output keeps the original URL if nothing was removed.
    if (preserveUnredacted && href === parsed && !hideFragment &&
      queryMasks.every(edit=>raw.slice(edit.start,edit.end)===edit.replacement)) continue;
    const head = part.slice(0, hasQuery ? query : hash < 0 ? part.length : hash);
    const normalized = href.split('#', 1)[0];
    if (head !== normalized) normalizedURLs?.add(normalized);
    yield* urlNormalizationEdits(head,normalized,offset);
    yield* queryMasks;
    if (hash >= 0) {
      const original = part.slice(hash);
      const replacement = hideFragment ? '#' + marker : hasQuery ? original : href.slice(normalized.length);
      if (!hideFragment && original !== replacement) normalizedURLs?.add(normalized);
      yield replacementEdit(original,replacement,offset+hash,true);
    }
  }
}

// Token recognizers see the result of the base field pass. Record its source
// coordinates so a later extension cannot cut a PEM footer or another boundary
// and make the earlier mask disappear.
function baseNativePlan(raw) {
  const fields = baseNativeEdits(raw);
  const offsets = [];
  let visible = '', copied = 0;
  for (const edit of fields) {
    visible += raw.slice(copied, edit.start);
    const from = visible.length;
    visible += edit.replacement;
    offsets.push({from, to:visible.length, start:edit.start, end:edit.end});
    copied = edit.end;
  }
  visible += raw.slice(copied);
  function sourceIndex(index, last) {
    let low = 0, high = offsets.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (offsets[mid].from <= index) low = mid + 1;
      else high = mid;
    }
    const offset = offsets[low - 1];
    if (!offset) return index;
    if (index >= offset.to) return offset.end + index - offset.to;
    return last ? offset.end - 1 : offset.start;
  }
  const regexSpans = (pattern, replacement, prefix = () => 0) => Array.from(visible.matchAll(pattern), match => ({
    start:match.index + prefix(match[0]), end:match.index + match[0].length, replacement,
  }));
  const headerPrefix = value => value.indexOf(':') + 1;
  const tokens = [...privateKeySpans(visible), ...regexSpans(providerToken, marker),
    ...regexSpans(authToken, marker), ...regexSpans(headerValue, ' ' + marker, headerPrefix),
    ...regexSpans(binaryValue, '[binary omitted]'), ...jwtSpans(visible)]
    .map(edit => ({...edit, start:sourceIndex(edit.start, false), end:sourceIndex(edit.end - 1, true) + 1}))
    .sort((a,b) => a.start - b.start);
  return {raw, fields, tokens};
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

function encodedKnownPattern(secret) {
  if (!secret.isWellFormed()) return undefined;
  // Each scalar can appear literally or as its UTF-8 bytes. Both forms
  // consume the original spelling, so the native intervals keep source offsets.
  const pattern = Array.from(secret, character => {
    const escaped = encodeURIComponent(character);
    const encoded = escaped === character ? '%' + character.charCodeAt(0).toString(16).toUpperCase() : escaped;
    const bytes = encoded.replace(/[A-F]/g, hex => '[' + hex + hex.toLowerCase() + ']');
    return '(?:' + RegExp.escape(character) + '|' + bytes + ')';
  }).join('');
  return new RegExp(pattern, 'g');
}

function casePatterns(variants) {
  return [...new Set(variants)].filter(Boolean).map(variant=>[variant,new RegExp(RegExp.escape(variant),'giu')]);
}

function* caseMatches(raw, patterns, includeExact = false) {
  for (const [variant, pattern] of patterns) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(raw))) {
      if (includeExact || match[0] !== variant) yield match;
      // Start after the first scalar to visit overlapping occurrences.
      pattern.lastIndex = match.index + (raw.codePointAt(match.index) > 0xffff ? 2 : 1);
    }
  }
}

export function* caseVariantEdits(raw, variants, includeExact = false) {
  for (const match of caseMatches(raw,casePatterns(variants),includeExact))
    yield {start:match.index,end:match.index + match[0].length,replacement:marker};
}

export function createCaseByteMatcher(variants) {
  const patterns = casePatterns(variants);
  return function* matchBytes(bytes) {
    // Locate the actual bytes of each matched spelling. Malformed UTF-8 in
    // the surrounding stream must neither shift offsets nor be re-encoded.
    const spellings = new Set(Array.from(caseMatches(bytes.toString('utf8'),patterns),match=>match[0]));
    for (const spelling of spellings) {
      const needle = Buffer.from(spelling);
      for (let start=bytes.indexOf(needle); start>=0; start=bytes.indexOf(needle,start+1))
        yield {start,end:start+needle.length};
    }
  };
}

// Carry additional masks through the portions of the original text that the
// existing policy copies. The existing scanners still see their original input.
export function trackedRedaction(value, additional = []) {
  let pending = unionNativeIntervals(additional);
  function apply(edits) {
    if (!pending.length) {
      value = renderEdits(value, edits);
      return;
    }
    let output = '', cursor = 0, index = 0;
    const projected = [];
    function copy(end, spelling = value.slice(cursor, end), project = index => index) {
      while (pending[index]?.start < end) {
        const edit = pending[index];
        const start = Math.max(cursor, edit.start);
        const stop = Math.min(end, edit.end);
        if (start < stop)
          projected.push({...edit,start:output.length+project(start-cursor,false),end:output.length+project(stop-cursor,true)});
        if (edit.end > end) break;
        index++;
      }
      output += spelling;
    }
    for (const edit of edits) {
      copy(edit.start);
      cursor = edit.start;
      if (edit.project) copy(edit.end, edit.replacement, edit.project);
      else output += edit.replacement;
      cursor = edit.end;
    }
    copy(value.length);
    value = output;
    pending = projected;
  }
  return {
    get value() { return value; },
    apply,
    add(edits) { pending = unionNativeIntervals(pending, edits); },
    replace(pattern, replace, preserveEdges = false) {
      if (!pending.length) {
        value = value.replaceAll(pattern, replace);
        return;
      }
      const edits = [];
      value.replaceAll(pattern, (match, ...args) => {
        const replacement = replace(match, ...args);
        const offset = args.at(typeof args.at(-1) === 'object' ? -3 : -2);
        if (match !== replacement) edits.push(replacementEdit(match,replacement,offset,preserveEdges));
        return replacement;
      });
      apply(edits);
    },
    finish() { return renderEdits(value, unionNativeIntervals(pending)); },
  };
}

export function maskKnownValues(raw, variants) {
  const text = trackedRedaction(raw, [...caseVariantEdits(raw, variants)]);
  for (const variant of variants) text.replace(variant, () => marker);
  return text.finish();
}

function percentDecoded(raw) {
  const offsets = [];
  let removed = 0;
  // Decode one UTF-8 scalar at a time, keeping source coordinates for the mask.
  const text = raw.replace(/%(?:[0-7][\da-f]|[cd][\da-f]%[89ab][\da-f]|e[\da-f](?:%[89ab][\da-f]){2}|f[0-4](?:%[89ab][\da-f]){3})/gi, (bytes, start) => {
    try {
      const character = decodeURIComponent(bytes);
      const read = {start,end:start+bytes.length}, decoded = {start:start-removed,end:start-removed+character.length};
      removed += bytes.length - character.length;
      offsets.push({read,decoded});
      return character;
    } catch { return bytes; }
  });
  function project(index, end, from, to) {
    let low = 0, high = offsets.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (offsets[mid][from].end <= index) low = mid + 1;
      else high = mid;
    }
    const inside = offsets[low];
    if (inside?.[from].start < index) return end ? inside[to].end : inside[to].start;
    const prior = offsets[low-1];
    return prior ? index + prior[to].end - prior[from].end : index;
  }
  return { text,
    sourceIndex: (index, end) => project(index, end, 'decoded', 'read'),
    decodedIndex: (index, end) => project(index, end, 'read', 'decoded'),
  };
}

function* encodedCaseVariantEdits(raw, values, includeExact = false) {
  if (!raw.includes('%')) return;
  const decoded = percentDecoded(raw);
  if (raw === decoded.text) return;
  for (const edit of caseVariantEdits(decoded.text, values, includeExact)) {
    const start = decoded.sourceIndex(edit.start, false), end = decoded.sourceIndex(edit.end, true);
    if (end - start > edit.end - edit.start) yield {...edit,start,end};
  }
}

const knownSpellings = value => [value, JSON.stringify(value).slice(1, -1)];

// Browser and driver errors can quote a connection string, so credentials named in them stay masked.
export const technicalText = (redactor, value) => {
  const owner = redactor ?? createRedactor();
  return (owner.technicalText ?? owner.text)(value);
};

export function createRedactor(knownValues = [], {
  logQueries = false, sanitizeNativeErrors = false, includeShortKnownValues = false, maskKnownNumbers = false, extraMask,
} = {}) {
  const minKnownLength = includeShortKnownValues ? 1 : 4;
  const known = new Set(knownValues.filter(value => typeof value === 'string' && value.length >= minKnownLength));
  const shortValues = knownValues.filter(value => typeof value === 'string' && value.length > 0 && value.length < 4);
  const shortKnown = shortValues.flatMap(secret => [...knownSpellings(secret),
    ...(secret.isWellFormed() ? [encodeURIComponent(secret)] : [])]);
  const shortEncoded = shortValues.map(encodedKnownPattern).filter(Boolean);
  const hasShortKnown = raw => shortKnown.some(secret => raw.includes(secret))
    || shortEncoded.some(pattern => raw.search(pattern) >= 0)
    || shortKnown.length > 0 &&
      (!caseVariantEdits(raw, shortKnown).next().done || !encodedCaseVariantEdits(raw, shortValues).next().done);
  const shortWhole = shortKnown.map(value => new RegExp('^' + RegExp.escape(value) + '$', 'iu'));
  const isShortWhole = value => shortKnown.includes(value) || shortWhole.some(pattern => pattern.test(value));
  const knownCaseEdits = (raw, extra = [], includeExact = false) => [
    ...caseVariantEdits(raw, [...Array.from(known, knownSpellings).flat(), ...extra], includeExact),
    ...(known.size ? encodedCaseVariantEdits(raw, known, includeExact) : []),
  ];
  const addedEdits = raw => [...(known.size ? knownCaseEdits(raw) : []), ...(extraMask?.edits(raw) ?? [])];
  const scalar = value => JSON.isRawJSON(value) ? JSON.parse(value.rawJSON) : value;
  function maskNumber(value, number) {
    if (!maskKnownNumbers || typeof number !== 'number') return value;
    const canonical = String(number).toLowerCase();
    const source = JSON.isRawJSON(value) ? value.rawJSON.toLowerCase() : canonical;
    for (const secret of known) {
      const literal = secret.toLowerCase();
      if (canonical.includes(literal) || source.includes(literal)) return marker;
    }
    return value;
  }
  // Exact known values go first, before any pattern can split one of them.
  function replaceKnown(text, replacement = marker, secrets = known) {
    const replace = match => replacement === knownMark ? knownMark.repeat(match.length) : replacement;
    for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
      for (const variant of new Set(knownSpellings(secret))) {
        text.replace(variant, replace);
      }
      const pattern = text.value.includes('%') && encodedKnownPattern(secret);
      if (pattern) text.replace(pattern, replace);
    }
  }
  function text(raw, preserveUnredacted = false, insideJSON = false, credentialNames = logQueries) {
    const mode = {logQueries, credentialNames};
    const cleaned = trackedRedaction(raw, addedEdits(raw));
    replaceKnown(cleaned);
    if (credentialNames) cleaned.apply(driverPasswordEdits(cleaned.value, logQueries));
    cleaned.apply(privateKeySpans(cleaned.value));
    cleaned.replace(providerToken, () => marker);
    cleaned.replace(authToken, () => marker);
    cleaned.replace(headerValue, maskHeader, true);
    cleaned.replace(binaryValue, () => '[binary omitted]');
    // A case variant can itself contain a password label or URL delimiter.
    // Finish the existing scans before masking that text.
    const normalizedURLs = known.size ? new Set() : undefined;
    cleaned.apply(textFieldEdits(cleaned.value, mode, preserveUnredacted, normalizedURLs));
    // Disjoint URL rewrites can discard the source positions of text that
    // survived. Match again on the canonical URL, alongside projected masks.
    if (normalizedURLs?.size) {
      for (const {0:url, index} of cleaned.value.matchAll(httpUrlPattern)) {
        if (!normalizedURLs.has(url.split(/[?#]/, 1)[0])) continue;
        const markers = [...url.matchAll(/\[redacted\]|%5Bredacted%5D/g)];
        const edits = knownCaseEdits(url, [], true).filter(edit => !markers.some(mark =>
          edit.start >= mark.index && edit.end <= mark.index + mark[0].length));
        cleaned.add(edits.map(edit => ({...edit,start:index+edit.start,end:index+edit.end})));
      }
    }
    extraMask?.apply(cleaned, insideJSON);
    const masked = cleaned.finish();
    // Apply the usual invalid-URL fallback if a new mask lands in an authority.
    // Results and their journal acknowledgements then use the same representation.
    return masked !== cleaned.value && /https?:\/\/[^\s/?#]*\[redacted\]/i.test(masked)
      ? renderEdits(masked, textFieldEdits(masked, mode, preserveUnredacted)) : masked;
  }
  function nativeIntervals(raw, {secrets = known} = {}) {
    if(hasShortKnown(raw))
      return [{start:0,end:raw.length,replacement:'[сообщение скрыто]'}];
    // Keep source offsets while shielding known values and schemes for both scanners.
    const baseline = trackedRedaction(raw);
    replaceKnown(baseline, knownMark, secrets);
    const schemed = baseline.value
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, match=>knownMark.repeat(match.length));
    const prepared = Array.from(schemed.matchAll(/+/g), match=>({
      start:match.index,end:match.index + match[0].length,replacement:marker,
    }));
    const base = baseNativePlan(schemed);
    const edits = unionNativeIntervals(base.tokens,additionalNativeEdits(base),base.fields,prepared,addedEdits(raw));
    // Keep metadata outside the protected URL token across a second pass.
    for (const edit of edits) if (!edit.replacement && raw[edit.end] === ';') edit.replacement = ' ';
    return edits;
  }
  function nativeText(raw, options) {
    return renderEdits(raw, nativeIntervals(raw, options))
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, 1000).trimEnd() || '[сообщение скрыто]';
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
      if (isShortWhole(value)) return marker;
      if (/^[\s]*[\[{"]/.test(value)) {
        if (extraMask && (known.has(value) || addedEdits(value).some(edit=>edit.start===0 && edit.end===value.length))) return marker;
        try {
          const parsed=JSON.parse(value, (key, item, context) =>
            typeof item === 'number' ? JSON.rawJSON(context.source) : item);
          if (typeof parsed === 'string') {
            if (extraMask) {
              const cleaned = text(parsed, options.preserveUnredacted, true);
              return cleaned === parsed ? value : JSON.stringify(cleaned);
            }
            return isShortWhole(parsed) || known.has(parsed) || addedEdits(parsed).some(edit=>edit.start===0 && edit.end===parsed.length)
              ? marker : text(value, options.preserveUnredacted);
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
      return text(value, options.preserveUnredacted, true);
    }
    if (typeof value === 'number') return maskNumber(value, value);
    if (value == null || typeof value === 'boolean') return value;
    if (typeof value !== 'object' || seen.has(value)) throw new Error('Unsupported redaction input');
    if (JSON.isRawJSON(value)) {
      const number = scalar(value);
      if (typeof number === 'number') return maskNumber(value, number);
    }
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
        if (key === 'preparation_error' && value === options.preparationErrorOwner) {
          if (typeof raw?.stage !== 'string' || typeof raw.message !== 'string') continue;
          const secrets = new Set(known);
          for (const secret of [...known, ...shortValues]) {
            const numeric = Number(secret);
            if (secret.trim() && !Number.isNaN(numeric)) secrets.add(String(numeric));
          }
          const nativeOptions = {secrets};
          const code = scalar(raw.code);
          const codeText = typeof code === 'number' ? String(code) : code;
          // Keep the numeric form only for small status codes and errno values.
          const safeNumber = Number.isSafeInteger(code) && Math.abs(code) < 100_000
            && (!JSON.isRawJSON(raw.code) || raw.code.rawJSON === codeText);
          let maskedCode = marker;
          if (code !== marker && (typeof code === 'string' || safeNumber)) {
            maskedCode = credentialOperation.test(codeText) && !exceptionIdentifier.test(codeText)
              ? omittedCredentialOperation : nativeText(codeText,nativeOptions);
          }
          result[key] = {
            stage: nativeText(raw.stage,nativeOptions),
            code: safeNumber && maskedCode === codeText ? code : maskedCode,
            message: nativeText(raw.message,nativeOptions).split('\nCall log:', 1)[0].trimEnd(),
          };
          continue;
        }
        // Parsed JSON keys are user data. Short matches hide the full key.
        const keyText = trackedRedaction(key, addedEdits(key));
        replaceKnown(keyText);
        extraMask?.apply(keyText, true);
        const maskedKey = options.parsedJson && hasShortKnown(key) ? marker : keyText.finish();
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
          result[outputKey] = count === null || (Number.isSafeInteger(count) && count >= 0) ? maskNumber(item, count) : marker;
        }
        else if (secretField(key) || (logQueries && oauthField(value, key))) result[outputKey] = marker;
        // A native failure and its native copy keep the nativeText form, so the
        // journal returns an already sanitized failure unchanged.
        else if ((options.sanitizeNativeErrors ?? sanitizeNativeErrors) && typeof item === 'string' && (key === 'error_details' || key === 'message'
            && (value.kind === 'error' || value.code === 'NODE_EXECUTION_FAILED'
              // D48b: a redacted copy holds null-prototype objects; a source object (a full import proof) is not a tag.
              || typeof value.source === 'string' && /^(?:loginom|native)_/.test(value.source))))
          result[outputKey] = nativeText(item);
        else if (['code', 'command', 'cmd'].includes(key) && typeof item === 'string'
            && credentialOperation.test(item)) result[outputKey] = omittedCredentialOperation;
        else result[outputKey] = clean(item, seen, depth + 1, options);
      }
      return result;
    } finally { seen.delete(value); }
  }
  return { redact(value, options = {}) {
    try { collect(value); return clean(value, new Set(), 0, options); }
    catch { return { type: 'redaction_failure', omitted: true, reason: 'Content omitted because redaction could not complete' }; }
  }, prime(value) { collect(value); }, snapshot() {
    // A copy that redacts with the values learned so far, unaffected by later writes.
    return createRedactor([...knownValues, ...known],
      { logQueries, sanitizeNativeErrors, includeShortKnownValues, maskKnownNumbers, extraMask });
  }, text, technicalText: raw => text(raw, false, false, true), nativeText, nativeIntervals,
  maskKnownCases(raw, extra) { return renderEdits(raw, unionNativeIntervals(knownCaseEdits(raw, extra))); } };
}

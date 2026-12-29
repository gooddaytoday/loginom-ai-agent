const forbiddenKey = /^(?:reasoning|reasoning_content|reasoning_details|codex_reasoning_items|system_prompt|systemPrompt|developer_prompt|browser_profile|binary|base64)$/i;
const marker = '[redacted]';
const usageCounters = new Set(['input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens', 'total_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'cached_tokens', 'reasoning_tokens']);

// Self-contained so Studio can sanitize native text before it leaves the page.
export function createTextRedactor(known = new Set()) {
  const marker = '[redacted]';
  const sensitiveKey = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|password|passwd|pwd|token|cookie|authorization|private[_-]?key|user[_-]?code)(?:$|[_-])/i;
  const secretField = key => sensitiveKey.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
  // Match the REST validator's credential headers and the AWS signing fields.
  const httpToken = /[!#$%&'*+.^_`|~\w-]/.source;
  const headerName = `(?:proxy-)?authorization|(?:set-)?cookie|api[_-]?key|x-amz-(?:credential|signature)|` +
    `(?:${httpToken}{0,127}-)?(?:api[_-]?key|token|secret|password|auth)(?:-${httpToken}{0,127})?`;
  const sensitiveHeader = new RegExp(`^(?:${headerName})$`, 'i');
  const credentialParam = /(?:^|[_-])(?:auth|key|sig|signature|credential)(?:$|[_-])/i;
  const sensitiveUrlParameter = key => /^(?:oauth[_-]?|user_)?code$/i.test(key) || secretField(key) || sensitiveHeader.test(key)
    || credentialParam.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
  // Diagnostics can qualify headers with dotted paths or separate them with pipes.
  const headerStart = String.raw`(?:(?<!${httpToken})|(?<=[.|]))`;
  const headerField = String.raw`${headerStart}(?:${headerName})[ \t]*:`;
  const header = String.raw`${headerField}[ \t]*[^\r\n]+`;
  const urlPrefix = /https?:\/\//i;
  const quotedUrlPrefix = `["']?${urlPrefix.source}`;
  const urlBoundary = /[\s<>"`]/;
  const atUrlTokenEnd = (value, pos) => pos === value.length || urlBoundary.test(value[pos]);
  const urlPunctuation = /^[;,.)\]}|]+$/;
  const urlDelimiter = /[;,|)\]}]/;
  const urlListSeparator = /[;,.)\]}([{|]/;
  const urlListField = /^[\w.-]+[ \t]*[:=][ \t]*$/;
  const stickyUrlPrefix = new RegExp(urlPrefix.source, 'iy');
  const odataParen = /\((?:[^()'/?#\s<>"`]|'[^()'/?#\s<>"`]*')*\)/y;
  const labeledHeader = String.raw`(?:${headerStart}|(?<=[&']))(?:${headerName})["']?`;
  const odbcName = /(?:password|passwd|pwd)["']?[ \t]*/.source;
  const odbcKey = String.raw`${odbcName}[:=][ \t]*(?![ \t])`;
  const inlineOdbcField = String.raw`(?<![\w-])${odbcKey}`;
  // A doubled delimiter is data. If no single closing delimiter remains, hide the rest of the line.
  const braced = /\{(?:[^}\r\n]|\}\})*\}(?!\})/.source;
  const quoted = /"(?:\\.|""|[^"\\\r\n])*"(?!")|'(?:\\.|''|[^'\\\r\n])*'(?!')/.source;
  const delimited = String.raw`${braced}|${quoted}|["'{][^\r\n]*`;
  const credentialName = String.raw`(?:${labeledHeader}|пароль|токен|секретный ключ|\b(?:[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)|passwd|pwd|access[_-]?token|refresh[_-]?token|client[_-]?secret|user[_-]?code)\b["']?)\s*`;
  const credentialField = `${credentialName}[:=]`;
  // Match field names and separators even when whitespace puts the value outside the URL token.
  const diagnosticField = new RegExp(`${headerField}|${inlineOdbcField}|${credentialField}`, 'i');
  const maxHeaderNameLength = 2 * 127 + '-password-'.length;
  const qualifiedFieldStart = String.raw`["']?(?:[\w.-]{1,${maxHeaderNameLength}}\.)?`;
  const stickyDiagnosticField = new RegExp(`${qualifiedFieldStart}(?:${diagnosticField.source})`, 'iy');
  const stickyDiagnosticColonField = new RegExp(`${qualifiedFieldStart}(?:${headerField}|${odbcName}:|${credentialName}:)`, 'iy');
  // Keep literal pipes in unquoted credentials unless a URL or field starts after them.
  const sensitivePipeField = String.raw`["']?(?:${diagnosticField.source})`;
  const pipeField = String.raw`(?:${sensitivePipeField}|[\w.-]{1,64}["']?[ \t]*[:=])`;
  // An HTTP field name can contain a pipe. Prefer the later boundary if its suffix is itself sensitive.
  const plain = String.raw`(?:[^\s,;}&|]|&(?![\w.-]{1,64}=)|\|(?!(?:${quotedUrlPrefix}|(?=${pipeField})(?!${httpToken}{0,${maxHeaderNameLength}}\|${sensitivePipeField}))))`;
  const odbc = String.raw`(?:^|[;\r\n])[ \t]*${odbcKey}(?:${delimited}|(${plain}*))` +
    String.raw`|${inlineOdbcField}(?:${delimited}|(${plain}*))`;
  const fieldEnd = /[;\r\n]/g;
  const nextBoundary = new RegExp(String.raw`[;"'\r\n]|[^\w-](?=${odbcKey}|${credentialField}|${headerField}|${quotedUrlPrefix})`, 'gi');
  // Consume unclosed values through EOL so subsequent matches never rescan their contents.
  const lineEnd = /(?=\r|\n|$)/.source;
  const escaped = String.raw`\\(?:[^\r\n]|${lineEnd})`;
  const credential = String.raw`${credentialField}\s*(?:\{(?:[^}\r\n]|\}\})*(?:\}|${lineEnd})|"(?:${escaped}|[^"\\\r\n])*(?:"|${lineEnd})|'(?:${escaped}|[^'\\\r\n])*(?:'|${lineEnd})|${plain}+)`;
  const binary = /data:(?:image|audio|video|application)\/[^\s"']+/i;
  const diagnosticParts = new RegExp(`(${urlPrefix.source})|(${header}|${odbc}|${credential})|${binary.source}`, 'gi');
  const connectionDiagnostic = /\bREST(?:[ _-]+(?:connection|reference|сервис)|\s*:)|\bconnection[._ -]ref(?:erence)?\b|;Graph;https?:\/\/|;pnlConnections[;_]/i;
  function text(raw, connection = false) {
    let value = raw;
    const stripConnectionUrls = raw.includes('://') && (connection || connectionDiagnostic.test(raw));
    if (stripConnectionUrls) {
      // Remove each connection URL's path before credential fields are scanned.
      const prefixes = new RegExp(urlPrefix.source, 'gi');
      let cursor = 0, stripped = '';
      for (let match; (match = prefixes.exec(raw));) {
        if (atUrlTokenEnd(raw, prefixes.lastIndex)) continue;
        let end = scanUrlEnd(raw, match.index, raw[match.index - 1] === "'");
        // Keep escapes before quotes for the credential scanner that runs next.
        if (raw[end] === '"' || raw[end] === "'") {
          while (end > prefixes.lastIndex && raw[end - 1] === '\\') end--;
        }
        stripped += raw.slice(cursor, match.index);
        try { stripped += new URL(raw.slice(match.index, end)).origin+'/'; }
        catch { stripped += '[URL omitted: invalid]'; }
        cursor = prefixes.lastIndex = end;
      }
      value = stripped + raw.slice(cursor);
    }
    for (const secret of [...known].sort((a, b) => b.length - a.length)) {
      for (const variant of new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])) {
        value = value.replaceAll(variant, marker);
      }
    }
    value = value.replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g, marker)
      .replace(/\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,})\b/g, marker)
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.~-]+/gi, marker);
    // Every diagnosticParts alternative requires a colon or equals sign.
    if (!value.includes(':') && !value.includes('=')) return value;
    let cursor = 0, result = '';
    diagnosticParts.lastIndex = 0;
    for (let part; (part = diagnosticParts.exec(value));) {
      const [match, matchedUrlPrefix, field, lineOdbcUnquoted, inlineOdbcUnquoted] = part;
      result += value.slice(cursor, part.index);
      const unquoted = lineOdbcUnquoted ?? inlineOdbcUnquoted;
      if (unquoted !== undefined) {
        // Stop looking for a semicolon or embedded quote at the next assignment.
        nextBoundary.lastIndex = diagnosticParts.lastIndex;
        const boundary = nextBoundary.exec(value);
        if (/["']/.test(unquoted) || /^["']/.test(boundary?.[0] ?? '')) {
          fieldEnd.lastIndex = diagnosticParts.lastIndex;
          diagnosticParts.lastIndex = fieldEnd.exec(value)?.index ?? value.length;
        } else {
          diagnosticParts.lastIndex = boundary?.index ?? value.length;
        }
      }
      if (matchedUrlPrefix) {
        const singleQuoted = value[part.index - 1] === "'";
        const end = scanUrlEnd(value, part.index, singleQuoted, stripConnectionUrls);
        const reachedTokenEnd = atUrlTokenEnd(value, end);
        // A bare scheme can be the invalid input shown by the REST wizard.
        result += reachedTokenEnd && end === diagnosticParts.lastIndex ? match
          : redactUrl(value.slice(part.index, end), singleQuoted && reachedTokenEnd);
        // Resume at the quote so trailing assignments go through the diagnostic scanner.
        diagnosticParts.lastIndex = end;
      } else {
        result += field ? match.replace(/([:=])\s*[\s\S]*$/, '$1 ' + marker) : '[binary omitted]';
      }
      cursor = diagnosticParts.lastIndex;
    }
    return result + value.slice(cursor);
  }
  function urlStartsAt(value, pos) {
    stickyUrlPrefix.lastIndex = pos;
    return stickyUrlPrefix.test(value);
  }
  function scanUrlEnd(value, start, singleQuoted, connectionUrlsStripped = false) {
    // Apostrophes inside the authority's userinfo are data.
    let pos = start + (value[start + 4] === ':' ? 7 : 8);
    for (let authority = pos; authority < value.length && !/[/?#\s<>"`]/.test(value[authority]); authority++) {
      if (value[authority] === '@') pos = authority + 1;
    }
    let inQuery = false;
    while (pos < value.length && !urlBoundary.test(value[pos])) {
      const ch = value[pos];
      if (ch === '?' || ch === '#') inQuery = true;
      if (ch === '(') {
        // OData keys may contain quoted literals followed by commas or parentheses.
        odataParen.lastIndex = pos;
        if (odataParen.test(value)) {
          pos = odataParen.lastIndex;
          continue;
        }
      }
      if (urlDelimiter.test(ch)) {
        let probe = pos + 1;
        while (probe < value.length && urlListSeparator.test(value[probe])) probe++;
        if (urlStartsAt(value, probe) || (value[probe] === "'" && urlStartsAt(value, probe + 1))) return pos;
        // A semicolon in an original path can introduce a matrix parameter, so only split at colon fields there.
        const field = inQuery || ch !== ';' || connectionUrlsStripped ? stickyDiagnosticField : stickyDiagnosticColonField;
        field.lastIndex = probe;
        if (field.test(value)) return pos;
        pos = probe;
        continue;
      }
      pos++;
      if (ch !== "'") continue;
      const quote = pos - 1;
      const next = value[pos];
      if (singleQuoted && atUrlTokenEnd(value, pos)) return quote;
      if (!urlPunctuation.test(next)) continue;

      let end = pos;
      while (end < value.length && !urlBoundary.test(value[end]) && value[end] !== "'" && !urlStartsAt(value, end)) end++;
      const tail = value.slice(pos, end);
      const reachedTokenEnd = atUrlTokenEnd(value, end);
      if (!reachedTokenEnd && (value[end] !== "'" || urlStartsAt(value, end + 1))) {
        let fieldStart = pos;
        while (fieldStart < end && urlListSeparator.test(value[fieldStart])) fieldStart++;
        if (fieldStart === end) return quote;
        // A credential assignment immediately after the quote belongs to the diagnostic scanner.
        if (diagnosticField.exec(tail)?.index === fieldStart - pos) return quote;
        // A period can also start a field name.
        if (fieldStart > pos + 1 && value[fieldStart - 1] === '.') fieldStart--;
        if (urlListField.test(value.slice(fieldStart, end))) return quote;

        // Keep ambiguous text in the first URL and leave the separators for the next URL.
        while (end > pos && urlListSeparator.test(value[end - 1])) end--;
        return end;
      }
      if (diagnosticField.test(tail)) return quote;
      if (reachedTokenEnd) {
        // Keep ambiguous suffixes inside the URL through the token boundary.
        return (singleQuoted ? urlPunctuation.test(tail) : tail === ';') ? quote : end;
      }
      // Revisit only the next apostrophe, never the gap already scanned.
      pos = end;
    }
    return pos;
  }
  // URLSearchParams uses form encoding, including spaces as "+" and escaped "! ' ( ) ~".
  const formEscapes = {'%20': '+', '!': '%21', "'": '%27', '(': '%28', ')': '%29', '~': '%7E'};
  const formEncode = value => encodeURIComponent(value).replace(/%20|[!'()~]/g, match => formEscapes[match]);
  function redactUrl(urlText, preserveApostrophes) {
    try {
      const url = new URL(urlText);
      for (const part of url.pathname.split('/')) {
        if (secretField(decodeURIComponent(part))) return url.origin+'/';
        for (const [, key] of part.matchAll(/;([^;=]+)=/g)) {
          if (sensitiveUrlParameter(decodeURIComponent(key).replace(/^["']|["']$/g, ''))) return url.origin+'/';
        }
      }
      if (url.username || url.password) { url.username = ''; url.password = ''; }
      const query = [];
      let changed = false;
      for (const [key, item] of url.searchParams) {
        const updated = sensitiveUrlParameter(key) ? marker : item.replace(/\b(?:Bearer|Basic)\s+[^\s,;&}#]+/gi, marker);
        changed ||= updated !== item;
        query.push(formEncode(key) + '=' + formEncode(updated));
      }
      if (changed) url.search = query.join('&');
      if (url.hash) {
        let fragment = url.hash;
        try { fragment = decodeURIComponent(url.hash); } catch { /* Keep raw fragment when percent-encoding is invalid. */ }
        if (fragment.split(/[^\w-]+/).some(sensitiveUrlParameter)
          || /\b(?:Bearer|Basic)(?:\s|%20)+[^\s,;&}#]+/i.test(fragment)) url.hash = marker;
      }
      const href = url.href;
      // Keep adjacent prose punctuation when URL parsing only encoded its apostrophe.
      if (preserveApostrophes && href !== urlText &&
          href === urlText.replace(/\?[^#]*/, query => query.replaceAll("'", '%27'))) return urlText;
      return href;
    } catch { return '[URL omitted: invalid]'; }
  }
  return {text, secretField};
}

export function createRedactor(knownValues = []) {
  const known = new Set(knownValues.filter(value => typeof value === 'string' && value.length >= 4));
  const {text, secretField} = createTextRedactor(known);
  const scalar = value => JSON.isRawJSON(value) ? JSON.parse(value.rawJSON) : value;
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
      if ((secretField(key) || usageCounters.has(key)) && typeof item === 'string' && item.length >= 4) known.add(item);
      else if (!forbiddenKey.test(key)) collect(item, depth + 1);
    }
  }
  function clean(value, seen = new Set(), depth = 0, preserveJsonText = false, connection = false) {
    if (depth > 40) throw new Error('Redaction nesting limit');
    if (typeof value === 'string') {
      if (/^[\s]*[\[{]/.test(value)) {
        try {
          const cleaned=JSON.stringify(clean(JSON.parse(value, (key, item, context) =>
            typeof item === 'number' ? JSON.rawJSON(context.source) : item), seen, depth + 1, preserveJsonText, connection));
          // Keep lossless JSON text when only insignificant whitespace differs.
          // Duplicate keys, noncanonical escapes or any redaction still use the
          // cleaned serialization, so discarded input cannot escape redaction.
          return preserveJsonText&&value.replace(/"(?:\\.|[^"\\])*"|[ \t\r\n]+/g,part=>part[0]==='"'?part:'')===cleaned?value:cleaned;
        }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      }
      return text(value, connection);
    }
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value !== 'object' || seen.has(value)) throw new Error('Unsupported redaction input');
    if (JSON.isRawJSON(value) && typeof scalar(value) === 'number') return value;
    seen.add(value);
    try {
      if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[binary omitted]';
      if (['system', 'developer'].includes(value.role) || ['analysis', 'summary'].includes(value.channel)) return { omitted: 'non-visible instructions or reasoning' };
      if (Array.isArray(value)) return value.map(item => clean(item, seen, depth + 1, preserveJsonText, connection));
      if (['image', 'audio', 'video', 'image_url', 'input_image', 'resource'].includes(value.type)) return { type: 'text', text: '[binary artifact omitted]' };
      if ((/password|secret|token|api.key|пароль/i.test(String(scalar(value.element) || scalar(value.name) || '')))
          && ('text' in value || 'value' in value)) return { redacted: 'credential input' };
      const result = Object.create(null);
      const connectionContext = connection || value.provider === 'rest'
        || [value.type,value.icon].includes('bg-vendor-icon-restclientconnection');
      for (const [key, item] of Object.entries(value)) {
        if (forbiddenKey.test(key)) continue;
        if (usageCounters.has(key)) {
          const count = scalar(item);
          result[key] = count === null || (Number.isSafeInteger(count) && count >= 0) ? item : marker;
        }
        else if (secretField(key)) result[key] = marker;
        else if (['code', 'command', 'cmd'].includes(key) && typeof item === 'string'
            && /password|passwd|cookie|authorization|private.?key/i.test(item)) result[key] = '[credential operation omitted]';
        else result[key] = clean(item, seen, depth + 1, preserveJsonText, connectionContext);
      }
      return result;
    } finally { seen.delete(value); }
  }
  return { redact(value, {preserveJsonText = false} = {}) {
    try { collect(value); return clean(value, new Set(), 0, preserveJsonText); }
    catch { return { type: 'redaction_failure', omitted: true, reason: 'Content omitted because redaction could not complete' }; }
  }, prime(value) { collect(value); }, text };
}

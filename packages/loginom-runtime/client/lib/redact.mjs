const forbiddenKey = /^(?:reasoning|reasoning_content|reasoning_details|codex_reasoning_items|system_prompt|systemPrompt|developer_prompt|browser_profile|binary|base64)$/i;
const marker = '[redacted]';
const usageCounters = new Set(['input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens', 'total_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'cached_tokens', 'reasoning_tokens']);

// Self-contained so Studio can sanitize native text before it leaves the page.
export function createTextRedactor(known = new Set()) {
  const marker = '[redacted]';
  const sensitiveKey = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|password|passwd|pwd|token|cookie|authorization|private[_-]?key)(?:$|[_-])/i;
  const secretField = key => sensitiveKey.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
  // Match the REST validator's credential headers and the AWS signing fields.
  const httpToken = /[!#$%&'*+.^_`|~\w-]/.source;
  const headerName = `(?:proxy-)?authorization|(?:set-)?cookie|api[_-]?key|x-amz-(?:credential|signature)|` +
    `(?:${httpToken}{0,127}-)?(?:api-?key|token|secret|password|auth)(?:-${httpToken}{0,127})?`;
  const sensitiveHeader = new RegExp(`^(?:${headerName})$`, 'i');
  const credentialParam = /(?:^|[_-])(?:auth|key|sig|signature|credential)(?:$|[_-])/i;
  const sensitiveUrlParameter = key => /^(?:oauth[_-]?|user_)?code$/i.test(key) || secretField(key) || sensitiveHeader.test(key)
    || credentialParam.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
  // Diagnostics can qualify the header with a dotted field path.
  const headerStart = String.raw`(?:(?<!${httpToken})|(?<=\.))`;
  const headerField = String.raw`${headerStart}(?:${headerName})[ \t]*:`;
  const header = String.raw`${headerField}[ \t]*[^\r\n]+`;
  // Treat URLs as units so a free-text replacement cannot split their query.
  const url = /https?:\/\/[^\s<>"`]+/i;
  const labeledHeader = String.raw`(?:${headerStart}|(?<=[&']))(?:${headerName})["']?`;
  const odbcKey = /(?:password|passwd|pwd)["']?[ \t]*[:=][ \t]*(?![ \t])/.source;
  const inlineOdbcField = String.raw`(?<![\w-])${odbcKey}`;
  // A doubled delimiter is data. If no single closing delimiter remains, hide the rest of the line.
  const braced = /\{(?:[^}\r\n]|\}\})*\}(?!\})/.source;
  const quoted = /"(?:\\.|""|[^"\\\r\n])*"(?!")|'(?:\\.|''|[^'\\\r\n])*'(?!')/.source;
  const delimited = String.raw`${braced}|${quoted}|["'{][^\r\n]*`;
  const plain = /(?:[^\s,;}&]|&(?![\w.-]+=))/.source;
  const odbc = String.raw`(?:^|[;\r\n])[ \t]*${odbcKey}(?:${delimited}|[^;\r\n]+)` +
    String.raw`|${inlineOdbcField}(?:${delimited}|(${plain}*))`;
  const fieldEnd = /[;\r\n]/g;
  const nextBoundary = new RegExp(String.raw`[;"'\r\n]|[^\w-](?=${odbcKey})`, 'gi');
  const credentialField = String.raw`(?:${labeledHeader}|пароль|токен|секретный ключ|\b(?:[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)|passwd|pwd|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b["']?)\s*[:=]`;
  const credential = String.raw`${credentialField}\s*(?:\{(?:[^}\r\n]|\}\})*\}|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|${plain}+)`;
  // Match field names and separators even when whitespace puts the value outside the URL token.
  const diagnosticField = new RegExp(`${headerField}|${inlineOdbcField}|${credentialField}`, 'i');
  const binary = /data:(?:image|audio|video|application)\/[^\s"']+/i;
  const diagnosticParts = new RegExp(`(${url.source})|(${header}|${odbc}|${credential})|${binary.source}`, 'gi');
  const connectionDiagnostic = /\bREST(?:[ _-]+(?:connection|reference|сервис)|\s*:)|\bconnection[._ -]ref(?:erence)?\b|;Graph;https?:\/\/|;pnlConnections[;_]/i;
  function text(raw, connection = false) {
    let value = raw;
    if (raw.includes('://') && (connection || connectionDiagnostic.test(raw))) {
      // Consume the whole connection URL before credential patterns can split its path.
      value = value.replace(new RegExp(url.source, 'gi'), (rawUrl, index) => {
        const end = quotedUrlEnd(rawUrl, raw[index - 1] === "'");
        try { return new URL(rawUrl.slice(0, end)).origin+'/' + rawUrl.slice(end); }
        catch { return '[URL omitted: invalid]' + rawUrl.slice(end); }
      });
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
      const [match, urlText, field, unquoted] = part;
      result += value.slice(cursor, part.index);
      if (unquoted !== undefined) {
        // Stop looking for a semicolon or embedded quote at the next assignment.
        // This keeps password=one pwd="two;three" separate and scans each gap once.
        nextBoundary.lastIndex = diagnosticParts.lastIndex;
        const boundary = nextBoundary.exec(value);
        if (/["']/.test(unquoted) || /^["']/.test(boundary?.[0] ?? '')) {
          fieldEnd.lastIndex = diagnosticParts.lastIndex;
          diagnosticParts.lastIndex = fieldEnd.exec(value)?.index ?? value.length;
        } else if (boundary && !/[\r\n]/.test(boundary[0])) {
          diagnosticParts.lastIndex = boundary.index;
        }
      }
      if (urlText) {
        const singleQuoted = value[part.index - 1] === "'";
        const end = quotedUrlEnd(urlText, singleQuoted);
        result += redactUrl(urlText.slice(0, end), singleQuoted && end === urlText.length);
        // Resume at the quote so trailing assignments go through the diagnostic scanner.
        diagnosticParts.lastIndex = part.index + end;
      } else {
        result += field ? match.replace(/([:=])\s*[\s\S]*$/, '$1 ' + marker) : '[binary omitted]';
      }
      cursor = diagnosticParts.lastIndex;
    }
    return result + value.slice(cursor);
  }
  function quotedUrlEnd(urlText, singleQuoted) {
    // Apostrophes inside URL userinfo and parameter values can be literal data.
    const userinfoEnd = /^https?:\/\/[^/?#]*@/i.exec(urlText)?.[0].length ?? 0;
    const suffix = urlText.slice(userinfoEnd);
    if (singleQuoted) {
      const lastQuote = suffix.lastIndexOf("'");
      // OData key expressions can contain quoted literals followed by commas or parentheses.
      for (const part of suffix.matchAll(/\((?:[^()'/?#]|'[^()'/?#]*')*\)|(')(?=[;,.)\]}]|$)/g)) {
        if (!part[1]) continue;
        const afterQuote = part.index + 1;
        if (part.index === lastQuote && /^[;,.)\]}]*$/.test(suffix.slice(afterQuote))) return userinfoEnd + part.index;
        if (suffix[afterQuote] !== ';' && suffix[afterQuote] !== ',') continue;
        // Check each gap between apostrophes at most once. A field beyond the
        // next apostrophe cannot end the URL at this one.
        const nextQuote = suffix.indexOf("'", afterQuote);
        const tail = suffix.slice(afterQuote, nextQuote < 0 ? suffix.length : nextQuote);
        if (diagnosticField.test(tail)) return userinfoEnd + part.index;
      }
      return urlText.length;
    }
    const boundary = suffix.indexOf("';");
    if (boundary < 0) return urlText.length;
    const tail = suffix.slice(boundary + 1);
    return tail === ';' || diagnosticField.test(tail) ? userinfoEnd + boundary : urlText.length;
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
          if (sensitiveUrlParameter(decodeURIComponent(key))) return url.origin+'/';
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

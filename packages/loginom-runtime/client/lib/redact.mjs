const sensitiveKey = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|password|passwd|token|cookie|authorization|private[_-]?key)(?:$|[_-])/i;
const forbiddenKey = /^(?:reasoning|reasoning_content|reasoning_details|codex_reasoning_items|system_prompt|systemPrompt|developer_prompt|browser_profile|binary|base64)$/i;
const marker = '[redacted]';
const usageCounters = new Set(['input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens', 'total_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'cached_tokens', 'reasoning_tokens']);
const secretField = key => sensitiveKey.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
const oauthField = (value, key) => /^(?:access|refresh)$/i.test(key) &&
  (value.type === 'oauth' || ('access' in value && 'refresh' in value));
const secretParam = key => secretField(key) || /^(?:key|sig|signature|auth|credential)$/i.test(key);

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
const fieldPattern = new RegExp(fields.map(field => field.source).join('|'), 'gi');
const logFieldPattern = new RegExp([fields[0], bareQuery, ...fields.slice(1)].map(field => field.source).join('|'), 'gi');

const jsonMembers = value => value && typeof value === 'object' && !JSON.isRawJSON(value)
  ? (Array.isArray(value) ? 0 : Object.keys(value).length) + Object.values(value).reduce((count, item) => count + jsonMembers(item), 0) : 0;

export function createRedactor(knownValues = [], {logQueries = false} = {}) {
  const known = new Set(knownValues.filter(value => typeof value === 'string' && value.length >= 4));
  const scalar = value => JSON.isRawJSON(value) ? JSON.parse(value.rawJSON) : value;
  function text(raw, preserveUnredacted = false) {
    let value = raw;
    for (const secret of [...known].sort((a, b) => b.length - a.length)) {
      for (const variant of new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])) {
        value = value.replaceAll(variant, marker);
      }
    }
    value = value.replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g, marker)
      .replace(/\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,})\b|AIza[A-Za-z0-9_-]{35}/g, marker)
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, marker)
      .replace(/\b(?:Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+/gi, match => match.split(':', 1)[0] + ': ' + marker)
      .replace(/data:(?:image|audio|video|application)\/[^\s"']+/gi, '[binary omitted]');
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
          .replace(/#[\s\S]*$/, fragment => /token|password|secret|key|auth/i.test(fragment) ? '#' + marker : fragment);
        // Node output cells keep the original URL when nothing was removed.
        return preserveUnredacted && result === parsed ? part : result;
      } catch { return '[URL omitted: invalid]'; }
    });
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
  function clean(value, seen = new Set(), depth = 0, preserveJsonText = false, preserveUnredacted = false) {
    if (depth > 40) throw new Error('Redaction nesting limit');
    if (typeof value === 'string') {
      if (/^[\s]*[\[{]/.test(value)) {
        try {
          const parsed=JSON.parse(value, (key, item, context) =>
            typeof item === 'number' ? JSON.rawJSON(context.source) : item);
          const cleaned=JSON.stringify(clean(parsed, seen, depth + 1, preserveJsonText, preserveUnredacted));
          // Keep lossless JSON text when only insignificant whitespace differs.
          // Duplicate keys, noncanonical escapes or any redaction still use the
          // cleaned serialization, so discarded input cannot escape redaction.
          if(preserveJsonText&&value.replace(/"(?:\\.|[^"\\])*"|[ \t\r\n]+/g,part=>part[0]==='"'?part:'')===cleaned)return value;
          // Node output cells also keep escapes when nothing was removed. Every
          // member colon must survive parsing, so no duplicate key hid a value.
          return preserveUnredacted&&cleaned===JSON.stringify(parsed)
            &&jsonMembers(parsed)===value.replace(/"(?:\\.|[^"\\])*"/g,'').split(':').length-1?value:cleaned;
        }
        catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      }
      return text(value, preserveUnredacted);
    }
    if (value == null || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value !== 'object' || seen.has(value)) throw new Error('Unsupported redaction input');
    if (JSON.isRawJSON(value) && typeof scalar(value) === 'number') return value;
    seen.add(value);
    try {
      if (Buffer.isBuffer(value) || value instanceof Uint8Array) return '[binary omitted]';
      if (['system', 'developer'].includes(value.role) || ['analysis', 'summary'].includes(value.channel)) return { omitted: 'non-visible instructions or reasoning' };
      if (Array.isArray(value)) return value.map(item => clean(item, seen, depth + 1, preserveJsonText, preserveUnredacted));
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
        else if (['code', 'command', 'cmd'].includes(key) && typeof item === 'string'
            && /password|passwd|cookie|authorization|private.?key/i.test(item)) result[key] = '[credential operation omitted]';
        else result[key] = clean(item, seen, depth + 1, preserveJsonText, preserveUnredacted);
      }
      return result;
    } finally { seen.delete(value); }
  }
  return { redact(value, {preserveJsonText = false, preserveUnredacted = false} = {}) {
    try { collect(value); return clean(value, new Set(), 0, preserveJsonText, preserveUnredacted); }
    catch { return { type: 'redaction_failure', omitted: true, reason: 'Content omitted because redaction could not complete' }; }
  }, prime(value) { collect(value); }, text };
}

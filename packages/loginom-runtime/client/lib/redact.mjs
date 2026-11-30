const sensitiveKey = /(?:^|[_-])(?:api[_-]?key|access[_-]?key|secret|password|passwd|token|cookie|authorization|private[_-]?key)(?:$|[_-])/i;
const forbiddenKey = /^(?:reasoning|reasoning_content|reasoning_details|codex_reasoning_items|system_prompt|systemPrompt|developer_prompt|browser_profile|binary|base64)$/i;
const marker = '[redacted]';
const usageCounters = new Set(['input_tokens', 'output_tokens', 'prompt_tokens', 'completion_tokens', 'total_tokens',
  'cache_read_tokens', 'cache_write_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'cached_tokens', 'reasoning_tokens']);
const secretField = key => sensitiveKey.test(key.replace(/([a-z])([A-Z])/g, '$1_$2'));
const driverPassword = new RegExp([
  String.raw`(?:\bpwd\b["']?[^\S\r\n]*[:=]|(?<![?&#])(\bpassword\b["']?[^\S\r\n]*=))[^\S\r\n]*`,
  String.raw`(?:\{(?:[^}]|}})*(?:}(?!})|$)`,
  String.raw`|"(?:\\[^\r\n]|""|[^"\\\r\n])*\\?(?:"(?!")[^;\r\n]*|(?=[\r\n]|$))`,
  String.raw`|'(?:\\[^\r\n]|''|[^'\\\r\n])*\\?(?:'(?!')[^;\r\n]*|(?=[\r\n]|$))`,
  String.raw`|[^;\r\n]*)`,
].join(''), 'gi');

export function createRedactor(knownValues = [], { sanitizeNativeErrors = false } = {}) {
  const known = new Set(knownValues.filter(value => typeof value === 'string' && value.length >= 4));
  const shortKnown = knownValues.filter(value => typeof value === 'string' && value.length > 0 && value.length < 4);
  const scalar = value => JSON.isRawJSON(value) ? JSON.parse(value.rawJSON) : value;
  function text(raw) {
    let value = raw.replace(driverPassword,
      (_match, passwordAssignment) => passwordAssignment ? passwordAssignment + ' ' + marker : marker);
    for (const secret of [...known].sort((a, b) => b.length - a.length)) {
      for (const variant of new Set([secret, encodeURIComponent(secret), JSON.stringify(secret).slice(1, -1)])) {
        value = value.replaceAll(variant, marker);
      }
    }
    value = value.replace(/-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z ]+ )?PRIVATE KEY-----/g, marker)
      .replace(/\b(?:sk-(?:or-v1-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{16,}|glpat-[A-Za-z0-9_-]{12,})\b/g, marker)
      .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9+/_=.-]+/gi, marker)
      .replace(/(?:пароль|токен|секретный ключ)\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&]+)/gi,
        match => match.replace(/([:=])\s*[\s\S]*$/, '$1 ' + marker))
      .replace(/\b(?:Cookie|Set-Cookie|Authorization)\s*:\s*[^\r\n]+/gi, match => match.split(':', 1)[0] + ': ' + marker)
      .replace(/\b(?:[A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD)|api[_-]?key|password|passwd|access[_-]?token|refresh[_-]?token|client[_-]?secret)\b["']?\s*[:=]\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}&]+)/gi,
        match => match.replace(/([:=])\s*[\s\S]*$/, '$1 ' + marker))
      .replace(/https?:\/\/[^\s<>"'`]+/gi, rawUrl => {
        try {
          const url = new URL(rawUrl);
          if (url.username || url.password) { url.username = ''; url.password = ''; }
          for (const key of [...url.searchParams.keys()]) {
            if (secretField(key) || /^(?:key|sig|signature|auth|credential)$/i.test(key)) url.searchParams.set(key, marker);
          }
          if (url.hash && /token|password|secret|key|auth/i.test(url.hash)) url.hash = marker;
          return url.href;
        } catch { return '[URL omitted: invalid]'; }
      })
      .replace(/data:(?:image|audio|video|application)\/[^\s"']+/gi, '[binary omitted]');
    return value;
  }
  function nativeText(raw) {
    if(shortKnown.some(value=>raw.includes(value)||raw.includes(encodeURIComponent(value))||raw.includes(JSON.stringify(value).slice(1,-1))))
      return '[сообщение скрыто]';
    return text(raw)
      .replace(/\b[a-z][a-z0-9+.-]*(?::\/\/|%3a%2f%2f)[^\s<>"'`]+/gi,'[URL скрыт]')
      .replace(/(["'`])(?:[a-z]:[\\/]|\\\\|~?\/)[^\r\n]*?\1/gi,'$1[путь скрыт]$1')
      .replace(/«(?:[a-z]:[\\/]|\\\\|~?\/)[^\r\n»]*»/gi,'«[путь скрыт]»')
      .replace(/“(?:[a-z]:[\\/]|\\\\|~?\/)[^\r\n”]*”/gi,'“[путь скрыт]”')
      .replace(/(^|[\s'"`«“(=:\[])(?:[a-z]:[\\/]|\\\\|~?\/)[^\r\n<>"`»”|;\]]+/gi,'$1[путь скрыт]')
      .replace(/\b(?:token|secret|sessionid|signature)\b["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}&]+)/gi,'[секрет скрыт]')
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
      if ((secretField(key) || usageCounters.has(key)) && typeof item === 'string' && item.length >= 4) known.add(item);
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
        else if (secretField(key)) result[key] = marker;
        else if (sanitizeNativeErrors && typeof item === 'string' && (key === 'error_details' || key === 'message' && value.kind === 'error'))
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

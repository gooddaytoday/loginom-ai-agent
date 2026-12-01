import assert from 'node:assert/strict';

// Run the pinned base sanitizer with a source offset for every copied code
// unit. Its own matchers and boundaries select the edits. Generated markers
// carry no source offset, so repeated text cannot confuse the oracle.
class Coverage {
  constructor(raw) {
    this.text = raw;
    this.offsets = Array.from({length:raw.length}, (_,index) => index);
    this.masked = Buffer.alloc(raw.length);
  }

  apply(edits) {
    let text = '', copied = 0;
    const offsets = [];
    for (const {start,end,replacement,prefix = 0} of edits) {
      text += this.text.slice(copied,start) + replacement;
      for (let index = copied; index < start + prefix; index++) offsets.push(this.offsets[index]);
      for (let index = start + prefix; index < end; index++) {
        const offset = this.offsets[index];
        if (offset >= 0) this.masked[offset] = 1;
      }
      for (let index = prefix; index < replacement.length; index++) offsets.push(-1);
      copied = end;
    }
    text += this.text.slice(copied);
    for (let index = copied; index < this.text.length; index++) offsets.push(this.offsets[index]);
    this.text = text;
    this.offsets = offsets;
    return this;
  }

  replaceAll(needle, replacement) {
    const edits = [];
    for (let start = this.text.indexOf(needle); start >= 0; start = this.text.indexOf(needle,start + needle.length)) {
      edits.push({start,end:start + needle.length,replacement});
    }
    return this.apply(edits);
  }

  replace(pattern, replacement) {
    return this.apply(Array.from(this.text.matchAll(pattern), match => {
      const value = match[0], start = match.index;
      if (typeof replacement === 'function') {
        return {start,end:start + value.length,replacement:replacement(value),prefix:value.indexOf(':') + 1};
      }
      return {start,end:start + value.length,replacement};
    }));
  }
}

export async function baseCoverage(source, knownValue) {
  function hook(before, after) {
    assert.ok(source.includes(before), 'Update the coverage hook for the selected base revision');
    source = source.replace(before, () => after);
  }
  hook('function maskNative(raw) {', 'function maskNative(raw, edits) {');
  const copy = '    output += raw.slice(copied, match.index) + span.text;';
  hook(copy, [copy,
    '    if (edits) {',
    '      const {field, driver, query} = match.groups;',
    '      const label = field || query || (driver && !/^pwd/i.test(driver) ? driver : "");',
    '      edits.push({start:match.index, end:Math.max(span.end,nativeSpan.lastIndex),',
    '        replacement:span.text, prefix:label.trimEnd().length});',
    '    }',
  ].join('\n'));
  hook('function nativeText(raw) {', 'function nativeText(raw, coverage) {');
  hook('const schemed = replaceKnown(raw, knownMark)', 'const schemed = replaceKnown(coverage ?? raw, knownMark)');
  hook('return tokens(maskNative(schemed).replaceAll(knownMark, marker))',
    'const edits = coverage ? [] : undefined;\n    const masked = maskNative(coverage?.text ?? schemed, edits);\n' +
    '    const result = tokens((coverage ? coverage.apply(edits) : masked).replaceAll(knownMark, marker))');
  const controls = '      .replace(/[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]/g,\'\')';
  hook(controls, '    if (coverage) return coverage;\n    return result\n' + controls);
  const upstream = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
  const redact = upstream.createRedactor([knownValue]).nativeText;
  return raw => {
    const coverage = redact(raw,new Coverage(raw));
    const text = coverage.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g,'').trim().slice(0,1000);
    assert.equal(text || '[сообщение скрыто]',redact(raw),'Tracing must preserve the baseline output');
    return coverage.masked;
  };
}

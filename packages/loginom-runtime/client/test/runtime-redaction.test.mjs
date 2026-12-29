import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createRedactor, createTextRedactor } from '../lib/redact.mjs';
import { diagnosticTailCases, oauthCodeFields, quotedUrlDiagnostics, runtimeBoundaryDiagnostics } from './support/quoted-url-diagnostics.mjs';

test('redacts ODBC braced and unquoted pwd/password values without leaking tails', () => {
  const redactor = createTextRedactor();
  const cases = [
    ['Driver={ODBC};Server=db;Uid=sa;Pwd={example password};', 'example password', 'password};'],
    ['Driver={ODBC};Server=db;Uid=sa;Password={a b c};', 'a b c', 'b c};'],
    ['Driver={ODBC};Server=db;Uid=sa;Pwd={a}}b c};', 'a}}b c', '}}b c};'],
    ['Driver={ODBC};Server=db;Uid=sa;Pwd=example phrase;', 'example phrase', 'phrase;'],
    ['Driver={ODBC};Server=db;Uid=sa;Pwd=example&phrase', 'example&phrase', '&phrase'],
  ];
  for (const [input, secret, tail] of cases) {
    const cleaned = redactor.text(input);
    assert.ok(!cleaned.includes(secret), `leaked secret in ${cleaned}`);
    assert.ok(!cleaned.includes(tail), `leaked tail in ${cleaned}`);
    assert.match(cleaned, /\[redacted\]/, `missing marker in ${cleaned}`);
    assert.ok(cleaned.startsWith('Driver={ODBC};Server=db;Uid=sa;'), `altered prefix in ${cleaned}`);
  }
  assert.equal(
    redactor.text('options password=topsecret pwd="fake value" Bearer fake~token'),
    'options password= [redacted] pwd= [redacted] [redacted]',
  );
  assert.equal(
    redactor.text('status=500&X-Amz-Signature=fake-fragment-signature&keep=42'),
    'status=500&X-Amz-Signature= [redacted]&keep=42',
  );
});

test('redacts a braced ODBC password after whitespace through the closing brace', () => {
  const {text} = createTextRedactor();
  assert.equal(text('Password= {abc;fixture};Server=db'), 'Password= [redacted];Server=db');
  assert.equal(text('Uid=sa;PWD = {abc}};fixture};Server=db'), 'Uid=sa;PWD = [redacted];Server=db');
});

test('redacts quoted ODBC values with doubled quotes and embedded semicolons', () => {
  const {text} = createTextRedactor();
  assert.equal(text('options password=one phrase pwd="two;fixture"'), 'options password= [redacted] pwd= [redacted]');
  assert.equal(text('options password=one pwd="two;fixture"'), 'options password= [redacted] pwd= [redacted]');
  assert.equal(text('Pwd = "abc"";fixture";Server=db'), 'Pwd = [redacted];Server=db');
  assert.equal(text("Password=\t'abc'';fixture';Server=db"), 'Password= [redacted];Server=db');
});

test('unterminated ODBC values hide the rest of their line, including escaped delimiters', () => {
  const {text} = createTextRedactor();
  for (const value of ['{abc;fixture', '{abc}};fixture', '"abc;fixture', "'abc;fixture", '"abc"";fixture']) {
    assert.equal(text('Uid=sa;Pwd = ' + value + '\r\nstatus=500'), 'Uid=sa;Pwd = [redacted]\r\nstatus=500');
  }
});

test('an embedded quote never ends an unquoted ODBC value at a space or comma', () => {
  const {text} = createTextRedactor();
  assert.equal(text('Password=ab"cd tail'), 'Password= [redacted]');
  assert.equal(text("ODBC: PWD = ab cd'fixture"), 'ODBC: PWD = [redacted]');
  assert.equal(text("ODBC: PWD = ab'cd,tail"), 'ODBC: PWD = [redacted]');
});

test('masking a known prefix does not expose the rest of an ODBC value', () => {
  const {text} = createTextRedactor(new Set(['example']));
  assert.equal(text("Uid=sa;Pwd=example a'b;Server=db"), 'Uid=sa;Pwd= [redacted];Server=db');
});

test('redacts URL matrix params, camelCase/snake_case credential params, and encoded Bearer/Basic tokens', () => {
  const redactor = createTextRedactor();
  const matrix = redactor.text('https://example.invalid/v1;authKey=fixture-val/items');
  assert.equal(matrix, 'https://example.invalid/');
  assert.ok(!matrix.includes('fixture-val'));

  const params = redactor.text('https://example.invalid/items?authKey=fixture1&user_auth=fixture2&my_key=fixture3&page=1');
  assert.doesNotMatch(params, /fixture1|fixture2|fixture3/);
  assert.match(params, /[?&]page=1(?:$|[&#])/);

  const bearer = redactor.text('https://example.invalid/items?q=Bearer%20fixture-bearer&page=1#Bearer%20fixture-hash');
  assert.doesNotMatch(bearer, /fixture-bearer|fixture-hash/);
  assert.match(bearer, /[?&]page=1(?:$|[&#])/);
  assert.ok(bearer.endsWith('#[redacted]'), `unexpected bearer fragment in ${bearer}`);

  const basic = redactor.text('https://example.invalid/items?q=Basic%20Zml4dHVyZQ==&page=1#Basic%20Zml4dHVyZQ==');
  assert.ok(!basic.includes('Zml4dHVyZQ=='), `leaked basic token in ${basic}`);
  assert.match(basic, /[?&]page=1(?:$|[&#])/);
  assert.ok(basic.endsWith('#[redacted]'), `unexpected basic fragment in ${basic}`);

  const safe = 'https://example.invalid/items?page=1&format=demo#section-2';
  assert.equal(redactor.text(safe), safe);
});

test('inline ODBC passwords can contain equals signs before an embedded quote', () => {
  const {text} = createTextRedactor();
  assert.equal(text('ODBC: PWD = x=y"fixture tail'), 'ODBC: PWD = [redacted]');
  assert.equal(text('ODBC: PWD = x=pwd=y"fixture tail'), 'ODBC: PWD = [redacted]');
  assert.equal(text("details passwd=x=y'fixture,tail\nstatus=500"), 'details passwd= [redacted]\nstatus=500');
});

test('repeated inline Pwd assignments without semicolons stay fast', t => {
  const {text} = createTextRedactor();
  text('log Pwd=x '.repeat(100));
  const times = [9000, 18000, 36000].map(length => {
    const input = 'log ' + 'Pwd=x '.repeat(length / 6);
    const samples = Array.from({length: 3}, () => {
      const start = performance.now();
      const cleaned = text(input);
      const elapsed = performance.now() - start;
      assert.doesNotMatch(cleaned, /Pwd=x/);
      return elapsed;
    });
    const median = samples.sort((a, b) => a - b)[1];
    t.diagnostic(length + ' characters: ' + median.toFixed(2) + ' ms');
    return median;
  });
  assert.ok(times.every(time => time < 50) && times[2] < 8 * times[0] + 10);
});

test('pwd is sensitive in URL queries, matrix parameters and fragments', () => {
  const {text} = createTextRedactor();
  const base = 'https://example.invalid/login';
  assert.equal(text(base + '?pwd=fixture&page=1'), base + '?pwd=%5Bredacted%5D&page=1');
  assert.equal(text(base + ';PWD=fixture'), 'https://example.invalid/');
  assert.equal(text(base + '#pwd=fixture'), base + '#[redacted]');
});

test('large queries redact in linear time and preserve every non-sensitive parameter', t => {
  const {text} = createTextRedactor();
  const base = 'https://example.invalid/view?';
  text(base + 'page=1&token=FIXTURE');
  const times = [5000, 10000].map(count => {
    const query = Array.from({length: count - 1}, (_, index) => 'p' + index + '=value').join('&');
    const input = base + query + '&token=FIXTURE';
    const expected = base + query + '&token=%5Bredacted%5D';
    const samples = Array.from({length: 3}, () => {
      const start = performance.now();
      const cleaned = text(input);
      const elapsed = performance.now() - start;
      assert.equal(cleaned, expected);
      return elapsed;
    });
    const median = samples.sort((a, b) => a - b)[1];
    t.diagnostic(count + ' query parameters: ' + median.toFixed(2) + ' ms');
    return median;
  });
  assert.ok(times.every(time => time < 50) && times[1] < 3 * times[0] + 10);
});

test('query redaction uses form encoding without a global URLSearchParams', () => {
  const {text} = runInNewContext('(' + createTextRedactor.toString() + ')()', {URL});
  const base = 'https://example.invalid/view?';
  const query = 'q=one%20two%2B%21%27%28%29~*&q=%E2%9C%93&%21~=+&empty&token=FIXTURE&token=FIXTURE2';
  const expected = new URLSearchParams(query);
  expected.set('token', '[redacted]');
  expected.append('token', '[redacted]');
  assert.equal(text(base + query), base + expected);
  assert.equal(text(base + 'q=one%20two~&empty'), base + 'q=one%20two~&empty');
});

test('pwd fields are redacted in objects and serialized JSON', () => {
  assert.equal(createRedactor().redact({pwd: 'HIDDENVALUE'}).pwd, '[redacted]');
  assert.equal(createRedactor().redact('{"pwd":"HIDDENVALUE"}'), '{"pwd":"[redacted]"}');
});

test('OAuth user codes are redacted in objects, nested JSON strings, and repeated text', () => {
  const expected = {...oauthCodeFields, user_code: '[redacted]', userCode: '[redacted]', 'user-code': '[redacted]'};
  const input = {
    detail: 'OAuth returned FIXTUREVALUE, FIXTURE2, FIXTURE3',
    payload: oauthCodeFields,
    nested: JSON.stringify({payload: JSON.stringify(oauthCodeFields)}),
  };
  assert.equal(JSON.stringify(createRedactor().redact(input)), JSON.stringify({
    detail: 'OAuth returned [redacted], [redacted], [redacted]',
    payload: expected,
    nested: JSON.stringify({payload: JSON.stringify(expected)}),
  }));
});

test('URL redaction distinguishes credential names from harmless word fragments', () => {
  const {text} = createTextRedactor();
  const base = 'https://example.invalid/view';
  for (const suffix of ['?country_code=FI#design', ';country_code=FI#monkey', '?design=1#assignment']) {
    assert.equal(text(base + suffix), base + suffix);
  }
  for (const name of ['token', 'password', 'passwd', 'secret', 'key', 'auth', 'sig', 'signature',
    'credential', 'cookie', 'code', 'user_code', 'accessToken', 'auth_code', 'X-Amz-Signature']) {
    assert.equal(text(base + '?'+name+'=fixture'), base + '?'+name+'=%5Bredacted%5D');
    assert.equal(text(base + ';'+name+'=fixture'), 'https://example.invalid/');
    assert.equal(text(base + '#/login?'+name+'=fixture'), base + '#[redacted]');
  }
});

test('apostrophes in URL userinfo do not expose credentials or consume surrounding quotes', () => {
  const {text} = createTextRedactor();
  const safe = 'https://example.invalid/view';
  for (const userinfo of ["demo:ab'cd", "demo:ab';pwd=fixture", "o'brien:a!$&'()*+,;=b", 'demo:ab%27cd']) {
    const input = 'https://' + userinfo + '@example.invalid/view';
    assert.equal(text(input), safe);
    assert.equal(text("open '" + input + "' now"), "open '" + safe + "' now");
  }
  assert.equal(text("'" + safe + "?pwd=fixture'"), "'" + safe + "?pwd=%5Bredacted%5D'");
});

test('apostrophes in URL parameters do not expose credentials or consume surrounding quotes', () => {
  const {text} = createTextRedactor();
  const origin = 'https://example.invalid';
  const login = origin + '/login';
  const redacted = login + '?pwd=%5Bredacted%5D';

  assert.equal(text("request failed " + login + "?pwd=ab'cdEF"), 'request failed ' + redacted);
  assert.equal(text(login + "#pwd=ab'cdEF"), login + '#[redacted]');
  assert.equal(text(origin + "/v1;pwd=ab'cdEF/items"), origin + '/');
  assert.equal(text(login + "?password=ab'cdEF&page=1"), login + '?password=%5Bredacted%5D&page=1');
  assert.equal(text("prefix " + origin + "/x?access_token=aa'bb suffix"), 'prefix ' + origin + '/x?access_token=%5Bredacted%5D suffix');
  assert.equal(text(login + '?pwd=ab%27cdEF'), redacted);
  for (const punctuation of ['', '.', ',']) {
    assert.equal(text("open '" + login + "?pwd=ab'cdEF'" + punctuation), "open '" + redacted + "'" + punctuation);
    assert.equal(text("open '" + login + "?pwd=fixture'" + punctuation), "open '" + redacted + "'" + punctuation);
  }
  assert.equal(text(`open "${login}?pwd=ab'cdEF", then retry`), `open "${redacted}", then retry`);
  assert.equal(text(`open "${login}?pwd=fixture".`), `open "${redacted}".`);
});

for (const [name, input, expected] of quotedUrlDiagnostics) {
  test('diagnostic text preserves boundaries: ' + name, () => {
    assert.equal(createTextRedactor().text(input), expected);
    assert.equal(createRedactor().redact({detail: input}).detail, expected);
  });
}

for (const [name, input, expected, connectionExpected = expected] of diagnosticTailCases) {
  test('diagnostic tail redaction: ' + name, () => {
    const {text} = createTextRedactor();
    assert.equal(text(input), expected, 'text');
    assert.equal(text(input, true), connectionExpected, 'connection mode');
  });
}

for (const [name, input, expected, connectionExpected = expected] of runtimeBoundaryDiagnostics) {
  test('runtime boundary redaction: ' + name, () => {
    const {text} = createTextRedactor();
    assert.equal(text(input), expected, 'text');
    assert.equal(text(input, true), connectionExpected, 'connection mode');
    const cleaned = createRedactor().redact({diagnostic: input, connection: {provider: 'rest', label: input}});
    assert.equal(cleaned.diagnostic, expected, 'structured diagnostic');
    assert.equal(cleaned.connection.label, connectionExpected, 'structured connection');
  });
}

test('structured diagnostics redact an API key after a pipe-separated quoted URL', () => {
  const diagnostic = "'https://example.invalid/view?page=1'|api_key=FIXTUREVALUE";
  assert.equal(createRedactor().redact({diagnostic}).diagnostic,
    "'https://example.invalid/view?page=1'|api_key= [redacted]");
});

test('pipe-separated URLs and long unquoted credential values scale linearly', t => {
  const {text} = createTextRedactor();
  const url = "'https://example.invalid/a?page=1'";
  for (const [name, inputFor, expectedFor] of [
    ['URLs', count => Array(count).fill(url + '|api_key=part1|part2').join('|'),
      count => Array(count).fill(url + '|api_key= [redacted]').join('|')],
    ['literal pipes', count => 'api_key=a' + '|b'.repeat(count), () => 'api_key= [redacted]'],
  ]) {
    text(inputFor(800));
    const times = [400, 800, 1600, 3200].map(count => {
      const input = inputFor(count);
      let cleaned;
      const samples = Array.from({length: 7}, () => {
        const start = performance.now();
        cleaned = text(input);
        return performance.now() - start;
      });
      const median = samples.sort((a, b) => a - b)[3];
      t.diagnostic(`${count} ${name}: ${median.toFixed(3)} ms`);
      assert.ok(cleaned === expectedFor(count), `${count} ${name}: unexpected redaction`);
      return median;
    });
    assert.ok(times[3] < 12 * times[0] + 2, `${name}: superlinear scaling`);
  }
});

test('compact URL lists with trailing credential fields scale linearly', t => {
  const {text} = createTextRedactor();
  const url = "'https://example.invalid/activate?user_code=FIXTURE1&page=1'";
  const entry = url + ';refresh_token=FIXTUREVALUE';
  const expectedEntries = [
    url.replace('FIXTURE1', '%5Bredacted%5D'),
    "'https://example.invalid/'",
  ].map(item => item + ';refresh_token= [redacted]');
  for (const [mode, connection] of [['text', false], ['connection', true]]) {
    const expectedEntry = expectedEntries[Number(connection)];
    text(Array(100).fill(entry).join(','), connection);
    const outputs = [200, 400, 800].map(count => {
      const input = Array(count).fill(entry).join(',');
      let cleaned;
      const samples = Array.from({length: 7}, () => {
        const start = performance.now();
        cleaned = text(input, connection);
        return performance.now() - start;
      });
      const median = samples.sort((a, b) => a - b)[3];
      t.diagnostic(mode + ', ' + count + ' compact URLs: ' + median.toFixed(2) + ' ms');
      return {count, cleaned, median};
    });
    for (const {count, cleaned} of outputs) {
      assert.equal(cleaned, Array(count).fill(expectedEntry).join(','));
    }
    // Quadrupling the input should take about four times as long, with room for timer noise.
    assert.ok(outputs[2].median < 6 * outputs[0].median, mode + ' scaling exceeded 6x');
  }
});

test('pipe-separated URL lists with unclosed credentials scale linearly', t => {
  const {text} = createTextRedactor();
  for (const delimiter of ['{', '"', "'"]) {
    const entry = "'https://example.invalid/view?user_code=FIXTURE1&page=1'|api_key=" + delimiter + 'unclosed';
    // Keep later quote delimiters inside the first value so it stays unclosed.
    const tailEntry = delimiter === '{' ? entry : entry.replaceAll(delimiter, '\\' + delimiter);
    const inputFor = count => entry + ('|' + tailEntry).repeat(count - 1);
    for (const [mode, connection] of [['text', false], ['connection', true]]) {
      const expectedUrl = connection ? 'https://example.invalid/'
        : 'https://example.invalid/view?user_code=%5Bredacted%5D&page=1';
      const expected = "'" + expectedUrl + "'|api_key= [redacted]";
      text(inputFor(800), connection);
      const results = [400, 800, 1600, 3200].map(count => {
        const input = inputFor(count);
        let cleaned;
        const samples = Array.from({length: 7}, () => {
          const start = performance.now();
          cleaned = text(input, connection);
          return performance.now() - start;
        });
        const median = samples.sort((a, b) => a - b)[3];
        t.diagnostic(`${mode}, unclosed ${delimiter}, ${count} URLs: ${median.toFixed(3)} ms`);
        return {count, cleaned, median};
      });
      // The eightfold size increase should be linear, with room for timer and regex stack noise.
      assert.ok(results[3].median < 12 * results[0].median + 2, `${mode}, unclosed ${delimiter}: superlinear scaling`);
      for (const {count, cleaned} of results) {
        assert.ok(cleaned === expected, `${mode}, unclosed ${delimiter}, ${count} URLs: expected one redacted field`);
      }
    }
  }
});

test('bare URL schemes remain visible in validation diagnostics', () => {
  const {text} = createTextRedactor();
  for (const input of ['http://', 'draft HTTPS:// is incomplete', 'draft "http://"']) {
    assert.equal(text(input), input);
    assert.equal(text(input, true), input);
  }
});

test('repeated apostrophes and semicolons in a quoted URL stay fast', t => {
  const {text} = createTextRedactor();
  const base = "'https://example.invalid/view";
  text(base + "';".repeat(1000) + "'");
  const times = [5000, 10000].map(count => {
    const input = base + "';".repeat(count) + "'";
    const samples = Array.from({length: 3}, () => {
      const start = performance.now();
      const cleaned = text(input);
      const elapsed = performance.now() - start;
      assert.equal(cleaned, input);
      return elapsed;
    });
    const median = samples.sort((a, b) => a - b)[1];
    t.diagnostic(count + ' apostrophe-semicolon pairs: ' + median.toFixed(2) + ' ms');
    return median;
  });
  assert.ok(times.every(time => time < 50) && times[1] < 3 * times[0] + 10);
});

test('REST diagnostics preserve trailing credential fields for redaction', () => {
  const {text} = createTextRedactor();
  for (const [input, expected] of [
    ["'https://example.invalid/view?page=1';X-Api-Key: FIXTUREVALUE",
      "'https://example.invalid/';X-Api-Key: [redacted]"],
    ["https://example.invalid/view?page=1';token=FIXTUREVALUE",
      "https://example.invalid/';token= [redacted]"],
  ]) {
    const label = 'REST connection-ref label: ';
    assert.equal(text(label + input), label + expected);
    assert.equal(text(input, true), expected);
  }
});

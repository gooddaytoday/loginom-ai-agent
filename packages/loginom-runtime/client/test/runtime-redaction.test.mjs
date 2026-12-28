import test from 'node:test';
import assert from 'node:assert/strict';
import { createTextRedactor } from '../lib/redact.mjs';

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

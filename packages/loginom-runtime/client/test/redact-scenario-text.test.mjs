import test from 'node:test';
import assert from 'node:assert/strict';
import {createRedactor} from '../lib/redact.mjs';
import {prepareJavascriptSourceDelivery} from '../lib/javascript-source-read.mjs';

// Owner decision 22.12.2026: a name in a formula, source code or data cell is never taken for a credential.
const texts=['IF(MonthKey = 202612, DayNet, 0)','const monthKey = row.a;','{MonthKey: 5}','month_key: int = 5','PRODUCT_KEY = 7',
  'const token = lexer.next();','let password = cells[3];','api_key = "column"','токен = 5','Password=opaque;UID=reader'];
test('names in formulas, code and cells are not masked',()=>{
  for(const text of texts){
    const redactor=createRedactor();
    assert.equal(redactor.text(text),text);
    assert.deepEqual({...redactor.redact({formula:text})},{formula:text});
    assert.equal(redactor.text('202612 opaque column'),'202612 opaque column');
  }
});
test('real credentials stay masked in the same texts',()=>{
  const redactor=createRedactor(['connection-api-key-value']);
  for(const [text,secret] of [['const a = "connection-api-key-value";','connection-api-key-value'],['x = "sk-abcdefghijklmnop1234"','sk-abcdefghijklmnop1234'],
    ['Authorization: Bearer abc.def-123','abc.def-123'],['https://user:pw-value@example.com/a','pw-value'],['https://example.com/a?token=url-value','url-value']])
    assert.ok(!redactor.text(text).includes(secret),text);
  assert.equal(redactor.redact({password:'field-value'}).password,'[redacted]');
});
test('technical errors, logs and exported diagnostics still mask credentials by name',()=>{
  const message='socket reset Password=opaque;UID=reader and clientKey=opaque-key';
  for(const cleaned of [createRedactor().technicalText(message),createRedactor([],{logQueries:true}).text(message)]){
    assert.ok(!/opaque/.test(cleaned),cleaned);assert.match(cleaned,/socket reset/);
  }
});
test('a JavaScript source with ordinary names and links is delivered exactly',()=>{
  const owner={document_id:'d',workflow_id:'w',node_id:'n',operation_id:'o',ui_epoch:0};
  const source='// see https://loginom.ru and https://Example.com/Docs\nconst monthKey = row.a;\nlet token = 1, password = 2;\n';
  assert.equal(prepareJavascriptSourceDelivery({source,owner,redactor:createRedactor()}).chunks.join(''),source);
});

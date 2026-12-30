import test from 'node:test';
import assert from 'node:assert/strict';
import {continuousFieldHint} from '../lib/continuous-field.mjs';
const fields=[{name:'Amount',type:'integer',data_kind:'Дискретный'},{name:'Price',type:'real',data_kind:'Непрерывный'},{name:'City',type:'string',data_kind:'Дискретный'}];
test('a refused discrete number names its kind and the step that fixes it; the others name only their cause',()=>{
 assert.equal(continuousFieldHint(['Price'],fields),'');
 const hint=continuousFieldHint(['Price','Amount','City','Gone'],fields);
 assert.match(hint,/^ \(Amount: Дискретный, City: string, Gone: no such input field\)\. Set data_kind "Непрерывный" upstream: transform\.reform_columns/);
 assert.match(hint,/\[\{"field":\{"kind":"input_field","name":"Amount"\},"data_kind":"Непрерывный"\}\]/);
 assert.equal(continuousFieldHint(['City'],fields),' (City: string)');
});

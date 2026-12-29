import test from 'node:test';
import assert from 'node:assert/strict';
import {replacementMisfits,checkInputReplacement} from '../lib/input-replacement-check.mjs';

const column=(name,type='integer')=>({name,type}),field=(name,usage_type,source=name,type='integer')=>({name,type,usage_type,...(source?{source:{name:source}}:{})});
const port=(...target_fields)=>({autosync:true,target_fields});
const used=port(field('Region',6,'Region','string'),field('M2',7),field('M4',7),field('M1',0));

test('a source fits when it has every column the node uses, whatever else it has or lacks',()=>{
 for(const fields of [[column('Region','string'),column('M1'),column('M2'),column('M4')],[column('M4'),column('M2'),column('New'),column('Region','string')]])
  assert.deepEqual(replacementMisfits({port:used,fields}),{missing:[],retyped:[],unknown:[]});
});
test('a used column that is missing or has another type is named',()=>{
 assert.deepEqual(replacementMisfits({port:used,fields:[column('Region','string'),column('M1'),column('M4','string')]}),{missing:['M2'],retyped:['M4 (integer, there string)'],unknown:[]});
});
test('a field renamed in the port is looked up by its source, and named as the node calls it',()=>{
 const renamed=port(field('Month',7,'M2'),field('Id',6,'Region','string'));
 assert.deepEqual(replacementMisfits({port:renamed,fields:[column('Region','string'),column('M2')],wanted:['Id','Month']}),{missing:[],retyped:[],unknown:[]});
 assert.deepEqual(replacementMisfits({port:renamed,fields:[column('Region','string'),column('Month')]}).missing,['Month']);
});
test('new settings may name new columns of the source, but no others',()=>{
 const fields=[column('Region','string'),column('M2'),column('M4'),column('M9')];
 assert.deepEqual(replacementMisfits({port:used,fields,wanted:['Region','M9','M7']}).unknown,['M7']);
 assert.deepEqual(replacementMisfits({port:{...used,autosync:false},fields,wanted:['Region','M9']}).unknown,['M9'],'without synchronisation the port does not take new columns');
});

const run=(fields,{wanted,drops=false}={})=>{
 const nodeApply={target_preflight_effect_possible:undefined},calls=[];
 const options={operation:{nodeApply}},config={readPresentInput:async()=>{calls.push('input');if(drops)nodeApply.target_preflight_effect_possible=true;return used;},
  preflightSource:async(_o,_c,_f,request)=>{calls.push('source');await request.inspect({preview:{fields}});return {verified:true};}};
 return {calls,nodeApply,result:checkInputReplacement(options,{},config,{input:{},label:'collapse',source:'Продажи',wanted,route:'THE ROUTE'})};
};
test('the present input is read before the new source, and a fitting one passes',async()=>{
 const f=run([column('Region','string'),column('M2'),column('M4')],{drops:true});
 assert.deepEqual(await f.result,{verified:true});assert.deepEqual(f.calls,['input','source']);assert.equal(f.nodeApply.target_preflight_effect_possible,undefined);
});
test('a source that does not fit is refused by name, with the way out and the dropped result',async()=>{
 await assert.rejects(run([column('Region','string'),column('M4')]).result,e=>/«Продажи» has no «M2», which this node uses\. The link was not replaced and the settings are unchanged\. THE ROUTE$/.test(e.message));
 await assert.rejects(run([column('Region','string'),column('M4')],{drops:true}).result,/dropped the calculated result of this node: execute it again/);
 await assert.rejects(run([column('Region','string'),column('M2'),column('M4')],{wanted:['M8']}).result,/has no «M8», named in this request\..*NEW operation_id\.$/);
});
test('a look into the present input that broke off keeps its effect in doubt, a refusal after its confirmed close does not',async()=>{
 for(const [error,after] of [[Error('lost'),true],[Object.assign(Error('unreadable'),{nodePhaseRefusal:{status:'NOT_APPLIED'}}),undefined]]){
  const nodeApply={},config={readPresentInput:async()=>{nodeApply.target_preflight_effect_possible=true;throw error;},preflightSource:()=>assert.fail('the source is not read')};
  await assert.rejects(checkInputReplacement({operation:{nodeApply}},{},config,{}),error);assert.equal(nodeApply.target_preflight_effect_possible,after);
 }
});

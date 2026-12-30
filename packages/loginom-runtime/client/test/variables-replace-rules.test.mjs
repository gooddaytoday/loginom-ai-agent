import test from 'node:test';
import assert from 'node:assert/strict';
import {validateVariablesReplaceParameters,resolveVariablesReplaceParameters} from '../lib/variables-replace-parameters.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {configureVariablesReplace} from '../lib/variables-replace-procedure.mjs';
const rule=(name,type,extra)=>({variable:{kind:'input_variable',name},type,pairs:[],other:'keep',...extra});
const rules=[rule('Color','string',{pairs:[{from:'red',to:'blue'}],case_sensitive:false}),
 rule('Code','string',{regex_pairs:[{pattern:'^Ab-[0-9]+$',replacement:'matched'}],case_sensitive:true}),
 rule('Amount','real',{pairs:[{from:1.2,to:2.5}],precision:0.1}),rule('Other','string',{other:'null',case_sensitive:true})];
const request={target:{kind:'existing',type:'variables.replace',ref:{document_id:'d',workflow_id:'w',node_id:'n'}},inputs:[],variable_inputs:[],mappings:[],mode:'rules',parameters:{},finish:'execute',read:{ports:[],variable_ports:[0]}};
test('rules accepts native match controls and null-only rule, exact remains strict',()=>{
 assert.doesNotThrow(()=>validateVariablesReplaceParameters({rules},'rules',request));
 for(const r of rules)assert.throws(()=>validateVariablesReplaceParameters({rules:[r]},'exact',request));
 assert.deepEqual(resolveVariablesReplaceParameters({rules},rules.map(r=>({name:r.variable.name,type:r.type})),[],'rules'),rules);
});
test('rules refuses mixed groups, coercion, captures, invalid precision and unsupported policies before UI',()=>{
 for(const r of [{...rules[1],pairs:[{from:'a',to:'b'}]}, {...rules[1],type:'integer'},
  {...rules[1],regex_pairs:[{pattern:'a',replacement:'$1'}]}, {...rules[1],regex_pairs:[{pattern:'',replacement:'x'}]},
  {...rules[2],precision:-1},{...rules[2],precision:Infinity},{...rules[2],pairs:[{from:true,to:2.5}]},
  {...rules[3],other:'value'},{...rules[0],precision:0},{...rules[0],pairs:[{from:'red',to:'x'},{from:'RED',to:'y'}]}])
  assert.throws(()=>validateVariablesReplaceParameters({rules:[r]},'rules',request),JSON.stringify(r));
});
test('registered rules uses the production handler and preserves settings on unchanged execute',()=>{
 const handlers=createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'}).nodeApplyHandlers;
 assert.ok(handlers.get('variables.replace').modes.includes('rules'));
 assert.equal(isUnchangedTransformExecution(request),true);
});
test('native rule readback ignores JSON object key order in model requests',async()=>{
 const owner={verified:true,surface:'wizard',document_id:'d',workflow_id:'w',node_id:'n'};
 const rule={variable:{name:'Other',kind:'input_variable'},type:'string',pairs:[],case_sensitive:true,other:'null'};
 const page={waitForTimeout:async()=>{},locator:()=>assert.fail('No gesture needed for this saved rule')};
 const state={verified:true,inventory_complete:true,node_context:owner,selected:'Other',
  input_fields:[{name:'Other',label:'Other',type:'string',mode:'manual'}],pairs:[],other:{mode:'null'},case_sensitive:true};
 const result=await configureVariablesReplace(page,{binding:{workflow_ref:{prefix:'MF;TF'}},mode:'rules',
  parameters:{rules:[rule]},new_node:false,finish:'close',deadline:Date.now()+5000},async()=>owner,async()=>state);
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(result.configuration.rules,[rule]);
});

test('exact patch runs on a node saved with rules settings and keeps the unlisted regex rule',async()=>{
 const owner={verified:true,surface:'wizard',document_id:'d',workflow_id:'w',node_id:'n'},base='MF;TF;WizrdMCF;ReplaceVariablesWizard;';
 const typed=value=>({type:'string',value});
 const tables={
  Color:{pairs:[{record_id:'c0',collection_id:0,index:0,from:typed('red'),to:typed('blue')}],other:{mode:'keep'},case_sensitive:false},
  Code:{pairs:[{record_id:'r0',collection_id:1,index:0,from:typed('^Ab-[0-9]+$'),to:typed('matched')}],other:{mode:'null'},case_sensitive:true},
 };
 const state={verified:true,inventory_complete:true,node_context:owner,editor_open:false,
  input_fields:['Color','Code'].map(name=>({record_id:name,name,label:name,type:'string',mode:'manual'}))};
 let target;
 const show=name=>Object.assign(state,{selected:name},tables[name]);show('Code');
 const locate=(_page,tid)=>({waitFor:async()=>{},locator:()=>({count:async()=>1,press:async()=>{},
  fill:async value=>{state.pairs.at(-1)[tid.includes('ReplaceEditor-1')?'to':'from']=typed(value);}})});
 const page={waitForTimeout:async()=>{},evaluate:async(_fn,arg)=>{target=arg.tid;return {x:1,y:1};},mouse:{click:async()=>{
  const at=target.startsWith(base)?target.slice(base.length):target;
  if(at.startsWith('colInputData_'))show(at.slice('colInputData_'.length));
  else if(at.startsWith('colReplaceDelete_'))state.pairs=[];
  else if(at.endsWith('AddButton'))state.pairs=[{record_id:'new',collection_id:0,index:0,from:typed(''),to:typed('')}];
  else if(at.startsWith('colReplaceValue_'))state.editor_open=true;
  else if(at==='roweditorbuttons;update')state.editor_open=false;
  else if(at==='chkCaseSensitivity;DisplayEl')state.case_sensitive=!state.case_sensitive;
  else assert.fail('Unexpected gesture '+at);
  tables[state.selected]={pairs:state.pairs,other:state.other,case_sensitive:state.case_sensitive};
 }}};
 const exact=rule('Color','string',{pairs:[{from:'red',to:'green'}],case_sensitive:true});
 validateVariablesReplaceParameters({rules:[exact]},'exact',request);
 const result=await configureVariablesReplace(page,{binding:{workflow_ref:{prefix:'MF;TF'}},mode:'exact',parameters:{rules:[exact]},new_node:false,finish:'close',deadline:Date.now()+20000},
  async()=>owner,async()=>structuredClone(state),undefined,locate,async()=>{});
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(result.configuration.rules,[exact,
  rule('Code','string',{regex_pairs:[{pattern:'^Ab-[0-9]+$',replacement:'matched'}],other:'null',case_sensitive:true})]);
});

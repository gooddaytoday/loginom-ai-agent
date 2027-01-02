import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {NODE_TYPES,validateNodeTargetRequest} from '../lib/node-contracts.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {validateConditionParameters} from '../lib/control-condition-parameters.mjs';
import {conditionConfigurationReadback} from '../lib/control-condition-readback.mjs';
import {readConditionOutputs,verifiedConditionBranches} from '../lib/control-condition-node.mjs';
import {configureCondition} from '../lib/control-condition-procedure.mjs';
import {readOutputContext} from '../lib/node-output-context.mjs';

const ref=node=>({document_id:'d',workflow_id:'w',node_id:node});
const workflow_ref={workflow_id:'w',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'x',label:'Сценарий'}]};
const ports={kind:'new',type:'control.condition'};
const existing={kind:'existing',type:'control.condition',ref:ref('c')};
const branch={name:'Detailed',variable:'Mode',operator:'=',value:1};
const request=(target,extra={})=>({document_id:'d',workflow_ref,target,inputs:[],finish:'done',...extra});

test('Condition registers an observed native type with a table input, two branch outputs and variables',()=>{
 const t=NODE_TYPES['control.condition'];
 assert.equal(t.icon_class,'bg-vendor-icon-condition');
 assert.equal(t.palette_group,'Управление');
 assert.deepEqual([t.tabular_inputs,t.tabular_outputs,t.variable_inputs,t.variable_outputs],[1,2,1,2]);
 assert.deepEqual(t.modes,['ports','variable_branch']);
 // An existing configured Condition accepts its table link at input 0 only.
 validateNodeTargetRequest({document_id:'d',workflow_ref,target:existing,inputs:[{source:ref('s'),output:0,input:0}]});
 assert.throws(()=>validateNodeTargetRequest({document_id:'d',workflow_ref,target:existing,inputs:[{source:ref('s'),output:0,input:1}]}),/does not exist/);
 const handler=createCandidateNodeSupport({}).nodeApplyHandlers.get('control.condition');
 assert.deepEqual(handler.modes,['ports','variable_branch']);
 assert.equal(handler.parameter_schema.properties.branches.maxItems,1);
});

test('ports creates the inputs of a new unlinked Condition only',()=>{
 validateConditionParameters({},'ports',request(ports));
 for(const [p,r,message] of [
  [{branches:[branch]},request(ports),/parameters \{\}/],
  [{},request(existing),/NEW Condition/],
  [{},request(ports,{inputs:[{source:ref('s'),output:0,input:0}]}),/no links yet/],
  [{},request(ports,{finish:'execute'}),/finish done/],
 ])assert.throws(()=>validateConditionParameters(p,'ports',r),message);
});

test('variable_branch accepts one variable equality branch and refuses unsupported shapes before mutation',()=>{
 const linked=request(existing,{finish:'execute',inputs:[{source:ref('t'),output:0,input:0}],variable_inputs:[{source:ref('v'),output:4,input:0,kind:'variables'}]});
 validateConditionParameters({branches:[branch]},'variable_branch',linked);
 validateConditionParameters({branches:[{...branch,value:'North'}]},'variable_branch',linked);
 for(const [p,message] of [
  [{branches:[branch,{...branch,name:'Second'}]},/exactly one user branch/],
  [{branches:[{...branch,operator:'>'}]},/only operator =/],
  [{branches:[{...branch,aggregation:'sum'}]},/branch name/],
  [{branches:[{...branch,name:'Иначе'}]},/not Иначе/],
  [{branches:[{...branch,value:true}]},/integer or single-line string/],
  [{branches:[branch],debug:'else'},/unsupported parameter/],
 ])assert.throws(()=>validateConditionParameters(p,'variable_branch',linked),message);
 assert.throws(()=>validateConditionParameters({branches:[branch]},'variable_branch',request(ports)),/existing Condition/);
 assert.throws(()=>validateConditionParameters({branches:[branch]},'variable_branch',{...linked,inputs:[{source:ref('t'),output:0,input:1}]}),/input 0/);
});

test('re-execution after an upstream variable change stays in the Condition handler to report branch activity',()=>{
 const rerun={target:existing,finish:'execute',mode:'variable_branch',inputs:[],mappings:[],parameters:{}};
 assert.equal(isUnchangedTransformExecution(rerun),false);
 validateConditionParameters({},'variable_branch',rerun);
 assert.throws(()=>validateConditionParameters({},'variable_branch',{...rerun,finish:'done'}),/exactly one user branch/);
 assert.throws(()=>validateConditionParameters({},'variable_branch',{...rerun,variable_inputs:[{source:ref('v'),output:4,input:0,kind:'variables'}]}),/exactly one user branch/);
});

const owner={verified:true,document_id:'d',workflow_id:'w',node_id:'c',surface:'wizard',tid:'MF;TF-1;WizrdMCF'};
const configuration={verified:true,mode:'variable_branch',node_context:owner,debug_mode:false,
 ports:[{index:0,kind:'table',name:'',label:'Порт1',pass_to_output:true},{index:1,kind:'variables',name:'',label:'Порт2',pass_to_output:true}],
 branches:[{index:0,name:'Detailed'}],conditions:[{index:0,variable:'Mode',relation:'=',value:1}]};
const phases=c=>[{phase:'configure',status:'verified',receipt_id:'op:configure',value:{verified:true,cleanup_complete:true,configuration:c,validation:{status:'accepted_by_loginom_next',node_context:owner}}},
 {phase:'finish',status:'verified',receipt_id:'op:finish',value:{verified:true,cleanup_complete:true,settings_applied:true,mode:'execute',node_context:owner}}];

test('readback names each branch output port and the built-in Иначе',()=>{
 const r=conditionConfigurationReadback({node:ref('c'),phases:phases(configuration),operation_id:'op'});
 assert.deepEqual(r.branches,[{name:'Detailed',output_port:0,conditions:[{variable:'Mode',relation:'=',value:1}]},{name:'Иначе',output_port:1,conditions:null}]);
 assert.deepEqual(r.inputs.map(i=>[i.kind,i.port]),[['table',0],['variables',0]]);
 for(const bad of [{...configuration,debug_mode:true},{...configuration,branches:[...configuration.branches,{index:1,name:'B'}]},
  {...configuration,ports:[configuration.ports[0],{...configuration.ports[1],pass_to_output:false}]}])
  assert.throws(()=>conditionConfigurationReadback({node:ref('c'),phases:phases(bad),operation_id:'op'}),/required/);
});

const g0='00000000-0000-0000-0000-000000000001',g1='00000000-0000-0000-0000-000000000002';
const nodeCtx={verified:true,document_id:'d',workflow_id:'w',node_id:'c',surface:'graph',tid:'MF;TF-1;Graph;Cond'};
const condPort=(index,active,extra={})=>({index,native_index:index*2,port_guid:index===0?g0:g1,label:['Detailed','Иначе'][index]+' - Порт1',active,
 native_status:active?1:2,port_icon:active?'output_table_active.svg':'output_table_warning.svg',table_state:active?'active':'partial_warning',...extra});
const condOutputs=ports=>({verified:true,surface:'graph',node_context:nodeCtx,ports});

async function observeFromDom(specs){
 const binding={document_id:'d',workflow_ref:{workflow_id:'w',prefix:'MF;TF-1',tab_tid:'MF;TF-1',navigation_path:[{tid:'x',label:'Сценарий'}]},node:{document_id:'d',workflow_id:'w',node_id:'c'}};
 const elements=new Map(),el=tid=>{const e={getAttribute:k=>k==='data-tid'?tid:null,contains:x=>e.children?.includes(x)};elements.set(tid,e);return e;};
 const nodeCell={},stateByCell=new Map(),portEntries=specs.map((spec,i)=>{
  const nativeIndex=spec.native_index??i*2,pGuid=spec.port_guid??(i===0?g0:g1),pCell={};
  const portEl=el(nodeCtx.tid+';Output_Data-'+nativeIndex);
  portEl.querySelectorAll=()=>[{getAttribute:k=>k==='href'?spec.href:k==='xlink:href'?spec.xlinkHref??null:null}];
  stateByCell.set(pCell,{shape:{node:portEl}});
  return {FGuid:pGuid,FCell:pCell,FDisplayName:spec.label??['Detailed','Иначе'][i]+' - Порт1',FStatus:spec.status};
 });
 const graphNode={FGuid:'c',FCell:nodeCell,FPorts:[{FCollection:portEntries}]};
 const d={FNodes:{FCollection:[graphNode]},FmxGraph:{container:{contains:e=>[...elements.values()].includes(e)},getSelectionCells:()=>[nodeCell],view:{getState:cell=>stateByCell.get(cell)}}};
 const model={FDiagram:d};
 const document={querySelectorAll:q=>{const tid=JSON.parse(q.slice(10,-1)),e=elements.get(tid),matches=e?[e]:[];return {length:matches.length,...matches,[Symbol.iterator]:function*(){yield*matches;}};}};
 const context=vm.createContext({document,bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:model}})}}}}}}}});
 const page={evaluate:(fn,arg)=>structuredClone(vm.runInContext('('+fn.toString()+')('+JSON.stringify(arg)+')',context))};
 return readOutputContext(page,binding,async()=>({...nodeCtx}));
}

test('reports which branch executed and refuses to read the blocked branch port',async()=>{
 const reads=[];
 let seenIdentity=null;
 const channel={observe:async({ready,confirmIdentity})=>{const s={node_outputs:condOutputs([condPort(0,false),condPort(1,true)])};
   assert.equal(ready(s),true);seenIdentity=confirmIdentity?.(s);return s;},
  readOutputPort:async({port})=>{reads.push(port);return {output:{port,port_guid:port===0?g0:g1,execution_id:'e',sample_complete:true,schema:[{name:'OrderID',type:'integer'}]}};}};
 const ctx={node:ref('c'),execution:{execution_id:'e'},receipt_id:'r',portExecution:{}};
 const out=await readConditionOutputs(channel,{ports:[1],sample_rows:10,require_exact_numbers:false},ctx);
 assert.deepEqual(out.ports.map(p=>[p.port,p.schema[0].index]),[[1,0]]);
 assert.deepEqual(out.branch_activity,[{port:0,label:'Detailed - Порт1',executed:false},{port:1,label:'Иначе - Порт1',executed:true}]);
 assert.ok(Array.isArray(seenIdentity)&&seenIdentity.length===2);
 await assert.rejects(readConditionOutputs(channel,{ports:[0],sample_rows:10,require_exact_numbers:false},ctx),/did not execute/);
 assert.deepEqual(reads,[1]);
});

test('reads branch ports only when exactly one branch is active and the other is proven blocked',async()=>{
 const states=active=>({node_outputs:condOutputs(active.map((a,index)=>condPort(index,a)))});
 const channel=sequence=>({observe:async({ready})=>{const s=sequence.find(s=>ready(s));if(!s)throw Error('observation timed out');return s;},
  readOutputPort:async({port})=>({output:{port,port_guid:port===0?g0:g1,execution_id:'e',sample_complete:true,schema:[{name:'OrderID',type:'integer'}]}})});
 const ctx={node:ref('c'),execution:{execution_id:'e'},receipt_id:'r',portExecution:{}},read={ports:[1],sample_rows:10,require_exact_numbers:false};
 const out=await readConditionOutputs(channel([states([false,false]),states([false,true])]),read,ctx);
 assert.deepEqual(out.branch_activity.map(b=>b.executed),[false,true]);
 for(const bad of [[true,true],[false,false],[false,true,false]])
  await assert.rejects(readConditionOutputs(channel([states(bad)]),read,ctx),/timed out/);
});

test('DOM-to-readConditionOutputs accepts proven active+warning pairs in both orders and waits past unknown',async()=>{
 for(const [specs,want] of [
  [[{href:'/output_table_active.svg',status:1},{href:'/output_table_warning.svg',status:2}],[true,false]],
  [[{href:'/output_table_warning.svg',status:2},{href:'/output_table_active.svg',status:1}],[false,true]],
  [[{href:'/output_table_active_no_automapping.svg',status:1},{href:'/output_table_warning_no_automapping.svg',status:2}],[true,false]],
 ]){
  const obs=await observeFromDom(specs);
  const readPort=want.indexOf(true);
  const channel={observe:async({ready})=>{assert.equal(ready({node_outputs:obs}),true);return {node_outputs:obs};},
   readOutputPort:async({port})=>({output:{port,port_guid:port===0?g0:g1,execution_id:'e',sample_complete:true,schema:[{name:'OrderID',type:'integer'}]}})};
  const out=await readConditionOutputs(channel,{ports:[readPort],sample_rows:10,require_exact_numbers:false},{node:ref('c'),execution:{execution_id:'e'},receipt_id:'r',portExecution:{}});
  assert.deepEqual(out.branch_activity.map(b=>b.executed),want);
 }
 const unknownObs=await observeFromDom([{href:'/output_table_active.svg',status:1},{href:'/unknown.svg',status:1}]);
 const settledObs=await observeFromDom([{href:'/output_table_active.svg',status:1},{href:'/output_table_warning.svg',status:2}]);
 const seen=[];
 const channel={observe:async({ready})=>{for(const s of [{node_outputs:unknownObs},{node_outputs:settledObs}])seen.push(ready(s));return {node_outputs:settledObs};},
  readOutputPort:async({port})=>({output:{port,port_guid:g0,execution_id:'e',sample_complete:true,schema:[{name:'OrderID',type:'integer'}]}})};
 const out=await readConditionOutputs(channel,{ports:[0],sample_rows:10,require_exact_numbers:false},{node:ref('c'),execution:{execution_id:'e'},receipt_id:'r',portExecution:{}});
 assert.deepEqual(seen,[false,true]);
 assert.deepEqual(out.branch_activity.map(b=>b.executed),[true,false]);
});

for(const [name,specs] of [
 ['missing href and xlink:href',[{href:'/output_table_active.svg',status:1},{href:null,status:2}]],
 ['unknown icon with FStatus=1',[{href:'/output_table_active.svg',status:1},{href:'/unknown.svg',status:1}]],
 ['unknown icon with FStatus=2',[{href:'/output_table_active.svg',status:1},{href:'/unknown.svg',status:2}]],
 ['warning icon with FStatus=1',[{href:'/output_table_active.svg',status:1},{href:'/output_table_warning.svg',status:1}]],
 ['active icon with FStatus=2',[{href:'/output_table_active.svg',status:2},{href:'/output_table_warning.svg',status:2}]],
 ['inactive icon',[{href:'/output_table_active.svg',status:1},{href:'/output_table_inactive.svg',status:0}]],
 ['error icon',[{href:'/output_table_active.svg',status:1},{href:'/output_table_error.svg',status:3}]],
 ['hover icon',[{href:'/output_table_active.svg',status:1},{href:'/output_table_hover.svg',status:0}]],
])test('DOM-to-readConditionOutputs refuses '+name+' as blocked proof',async()=>{
 const obs=await observeFromDom(specs);
 assert.equal(verifiedConditionBranches(obs,ref('c')),null);
 const channel={observe:async({ready})=>{assert.equal(ready({node_outputs:obs}),false);throw Error('observation timed out');},
  readOutputPort:async()=>{throw Error('must not read');}};
 await assert.rejects(readConditionOutputs(channel,{ports:[0],sample_rows:10,require_exact_numbers:false},{node:ref('c'),execution:{execution_id:'e'},receipt_id:'r',portExecution:{}}),/timed out/);
});

test('verifiedConditionBranches rejects malformed, duplicate, tree, and foreign-context ports',()=>{
 const base=condOutputs([condPort(0,true),condPort(1,false)]);
 assert.equal(verifiedConditionBranches({verified:true,surface:'graph',ports:[{index:0,label:'A',active:true},{index:1,label:'B',active:false}]},ref('c')),null);
 assert.equal(verifiedConditionBranches(condOutputs([condPort(0,true),condPort(1,false,{port_guid:g0})]),ref('c')),null);
 assert.equal(verifiedConditionBranches(condOutputs([condPort(0,true),condPort(1,false,{port_guid:''})]),ref('c')),null);
 assert.equal(verifiedConditionBranches(condOutputs([condPort(1,true,{port_guid:g0}),condPort(1,false,{port_guid:g1})]),ref('c')),null);
 assert.equal(verifiedConditionBranches(condOutputs([condPort(0,true),condPort(1,false,{kind:'tree'})]),ref('c')),null);
 assert.equal(verifiedConditionBranches({...base,node_context:{...nodeCtx,node_id:'other'}},ref('c')),null);
 assert.equal(verifiedConditionBranches({...base,node_context:{...nodeCtx,workflow_id:'other'}},ref('c')),null);
 assert.equal(verifiedConditionBranches({...base,node_context:{...nodeCtx,document_id:'other'}},ref('c')),null);
});

test('readConditionOutputs rejects swapped port_guid or mismatched execution_id from readOutputPort',async()=>{
 const channel=(guid,execId)=>({observe:async({ready})=>{const s={node_outputs:condOutputs([condPort(0,false),condPort(1,true)])};assert.equal(ready(s),true);return s;},
  readOutputPort:async({port})=>({output:{port,port_guid:guid,execution_id:execId,sample_complete:true,schema:[{name:'OrderID',type:'integer'}]}})});
 const ctx={node:ref('c'),execution:{execution_id:'e'},receipt_id:'r',portExecution:{}},read={ports:[1],sample_rows:10,require_exact_numbers:false};
 await assert.rejects(readConditionOutputs(channel(g0,'e'),read,ctx),/port_guid|identity|differs/i);
 await assert.rejects(readConditionOutputs(channel(g1,'other'),read,ctx),/execution/i);
});

// configureCondition with a scripted wizard: native stores load after the page
// is shown. As observed live (run 1794590461778939609, journal :1118), a reopened
// wizard never resolves the saved row's field object against the editor list.
function wizard({text='Порт2.Mode',value=1,emptyReads=2}={}){
 const log=[],ui={page:'ports',editor:false,reads:0,editorReads:0};
 const options=[['*',false],['OrderID',false],['Amount',false],['Mode',true]].map(([name,variable],i)=>({record_id:'f'+i,name,variable,socket_guid:variable?'v':'t',data_type:1}));
 const read=()=>{
  ui.reads++;
  if(ui.page==='ports')return {verified:true,page:'ports',error:null,ports:ui.reads<=emptyReads?[]:[
   {index:0,record_id:'1',kind:'table',name:'',label:'Порт1',pass_to_output:true},{index:1,record_id:'2',kind:'variables',name:'',label:'Порт2',pass_to_output:true}]};
  if(ui.page==='done')return {verified:true,page:'done',error:null};
  if(ui.editor)ui.editorReads++;
  const loaded=ui.editor&&ui.editorReads>emptyReads;
  return {verified:true,page:'branches',error:null,branches:[{index:0,record_id:'b',name:'Detailed',active_in_debug:false}],selected_branch:0,debug_mode:false,
   conditions:ui.reads<=emptyReads+3?[]:[{index:0,record_id:'c',field_text:text,field:null,
    data_type:1,aggregation:0,relation:'=',value,or:false,case_sensitive:false}],
   field_options:ui.editor?(loaded?options:[]):null};
 };
 const locator=selector=>({click:async()=>{log.push(['click',selector]);
   if(selector.includes(';btnNext'))ui.page=ui.page==='ports'?'branches':'done';
   if(selector.includes('colField_0'))ui.editor=true;},
  dblclick:async()=>log.push(['dblclick',selector]),count:async()=>1,first(){return this;},waitFor:async()=>{}});
 const page={locator,waitForTimeout:async()=>{},evaluate:async(fn,arg)=>fn===read?read(arg):true,
  keyboard:{press:async key=>{log.push(['press',key]);if(key==='Escape')ui.editor=false;},type:async text=>log.push(['type',text])}};
 const readNode=async()=>({verified:true,surface:'wizard',document_id:'d',workflow_id:'w',node_id:'c'});
 return {log,run:()=>configureCondition(page,{mode:'variable_branch',parameters:{},binding:{workflow_ref:{prefix:'MF;TF-1'}},deadline:Date.now()+3000},readNode,read)};
}

test('re-execution {} waits for loaded stores and matches the saved field cell to an input variable read-only',async()=>{
 const w=wizard(),r=await w.run();
 assert.equal(r.status,'SUCCEEDED',r.error);
 assert.deepEqual(r.configuration.conditions,[{index:0,variable:'Mode',relation:'=',value:1}]);
 assert.deepEqual(r.configuration.ports.map(p=>p.kind),['table','variables']);
 // Opened the editor list, chose nothing, cancelled with Escape.
 assert.ok(w.log.some(([a,s])=>a==='click'&&s.includes('celleditor;cbx;trg_picker')));
 assert.equal(w.log.some(([a,s])=>a==='click'&&s.includes('boundlist')),false);
 assert.deepEqual(w.log.filter(([a])=>a==='press'||a==='type'),[['press','Escape'],['press','Escape']]);
});

for(const [name,options,message] of [
 ['a table field',{text:'Порт1.Amount'},/"Порт1.Amount" is not exactly one input variable/],
 ['a variable name on the table port',{text:'Порт1.Mode'},/"Порт1.Mode" is not exactly one input variable/],
 ['an unrendered field cell',{text:null},/null is not exactly one input variable/],
 ['an unsupported stored value',{value:'unsupported'},/not one variable = value branch/],
])test('re-execution {} refuses '+name+' without changing the node',async()=>{
 const w=wizard(options),r=await w.run();
 // Refused on the branches page: nothing typed or chosen, Done never reached.
 assert.equal(r.verified,false);assert.match(r.error,message);
 assert.equal(w.log.some(([a,s])=>a==='type'||s?.includes('boundlist')),false);
 assert.equal(w.log.filter(([,s])=>s?.includes(';btnNext')).length,1);
});

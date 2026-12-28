import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {withSourceActivation} from '../lib/source-activation.mjs';
import {fixture as runtimeFixture,request as runtimeRequest} from './support/node-pending-release-fixture.mjs';

// Live 2026-12-28, Loginom 7.4.2: two integer expressions of a calculator became real. Every node below that used them stopped with
// «Порт "Входной источник данных" не настроен», the last one at the very end of the work; only the previous type brought them back.
// The columns below are those of the saved package: a used column has a role and keeps its type, an unused one has none.
const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const code={boolean:1,datetime:2,real:3,integer:4,string:5};
const role={none:0,active:3,group:6,value:7};
const A={PaidAsOf:'integer',PaidOnDue:'integer',Num:'string'};
const group=['G','transform.group_data',{PaidAsOf:['integer','value'],PaidOnDue:['integer','value'],Num:['string','group']}];

// below: [id, type, columns of its input, options]; each stands under A unless `under` names another node.
function fixture({below=[group],outputs=A,request={},read='native'}={}){
 const nodes=[{ref:ref('A'),type:request.type??'transform.calculator',label:'A',locked:false},
  ...below.map(([id,type,,o={}])=>({ref:ref(id),type,label:id,locked:false,...(o.boundary?{boundary_role:'output'}:{})}))];
 const links=below.filter(([,,,o={}])=>o.linked!==false).map(([id,,,o={}])=>({source:o.under??'A',output:0,target:id,input:0}));
 const parameters={document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:request.type??'transform.calculator',ref:ref('A')},inputs:[],mappings:[],
  mode:'expression',finish:'execute',parameters:request.parameters??{expressions:['PaidAsOf','PaidOnDue'].map(name=>({target:{kind:'existing',name},type:request.to??'real'}))},...request.rest};
 const live=new Set(),native={reads:0},$S={};
 const proxy=o=>{const p={$S,dispose:async()=>{assert.ok(live.delete(p),'released twice');},...o};live.add(p);return p;};
 const list=items=>()=>proxy({get_Count:async()=>items.length,getItem:async i=>items[i]()});
 const column=([name,[type,usage='none']])=>()=>proxy({get_Name:async()=>name,get_DisplayName:async()=>'Столбец '+name,get_DataType:async()=>code[type],get_UsageType:async()=>role[usage]});
 const shapes=new Map(nodes.map(n=>[n.ref.node_id,{FGuid:n.ref.node_id}]));
 for(const [id,,columns,o={}] of below){
  const source=Object.entries(o.source??(o.under?{}:outputs)).map(([name,type])=>[name,[type]]);
  shapes.get(id).data={$S,get_Component:async()=>proxy({get_Engine:async()=>proxy({QueryInterface:async()=>proxy({get_ExprColumns:async()=>list((o.expressions??[]).map(name=>column([name,['real']])))()})})})};
  shapes.get(id).port={parent:shapes.get(id),FType:0,FSubType:1,data:{$S,get_Socket:async()=>proxy({QueryInterface:async i=>{
   assert.equal(i,'tuned');if(columns===null)throw Error('no such interface');
   return proxy({get_TuneDataSource:async()=>proxy({get_ColumnDefs:async()=>list(Object.entries(columns).map(column))(),
    get_InputDataSource:async()=>{if(o.source===null)throw Error('no source');return proxy({get_ColumnDefs:async()=>list(source.map(column))()});}})});
  }})}};
 }
 const FLinks={FCollection:links.map(l=>({FSourcePort:{parent:shapes.get(l.source)},FTargetPort:shapes.get(l.target).port}))};
 const card={Controller:{FController:{FDiagram:{FNodes:{FCollection:[...shapes.values()]},FLinks}}}};
 const page={evaluate:async(fn,arg)=>structuredClone(await vm.runInNewContext('('+fn+')',{Promise,bg:{IBGTuneDataSourceSocket:'tuned',IBGCalcData:'calculator',
  app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}}}})(arg))};
 const execute=async text=>{
  native.reads++;assert.match(text,/readInputColumns/,'nothing but the model of the nodes is read');
  if(read==='lost')throw Error('Browser reply lost');
  return vm.runInNewContext('('+text+')')(page);
 };
 const operation={id:'apply',parameters,nodeApply:{},nodeTargetAdapter:{observe:async()=>structuredClone({nodes,links,foreign_links:[]})}};
 const options={operation,execute,now:Date.now,onRecord:async e=>e,receiptOptions:()=>assert.fail('no gesture')};
 const checked=[];
 const run=async()=>{
  await withSourceActivation({beforeTarget:async()=>{checked.push('driver');return {verified:true};}},options,{targetOrigin:'http://localhost',targetBuild:'7.4.2'}).beforeTarget({deadline:Date.now()+60000});
  assert.deepEqual(checked,['driver']);assert.equal(live.size,0,'every proxy is released');
  return {warnings:operation.nodeApply.below_warnings??[],reads:native.reads};
 };
 const refused=async()=>{
  const error=await run().then(value=>assert.fail('not refused: '+JSON.stringify(value)),e=>e);
  assert.ok(error.nodePhaseRefusal,error.stack);assert.deepEqual(checked,[],'refused before the driver');assert.equal(live.size,0);
  const {instruction,...refusal}=error.nodePhaseRefusal;
  assert.deepEqual(refusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
  assert.ok(error.message.endsWith(instruction)&&error.message.length<=1000,error.message);
  return error.message;
 };
 return {run,refused,options,operation};
}
const silent=async f=>{const {warnings}=await f.run();assert.deepEqual(warnings,[]);};

test('another type of a calculator field that nodes below use is refused before anything is done',async()=>{
 const message=await fixture({below:[group,['Поля','transform.reform_columns',{PaidAsOf:['integer','active'],PaidOnDue:['integer']}]]}).refused();
 assert.match(message,/PaidAsOf \(integer → real\) in «G», «Поля»; PaidOnDue \(integer → real\) in «G»\./);
 assert.match(message,/не настроен.*Nothing was changed/);
 assert.match(message,/NEW expression.*set each node named above to the new field/);
 assert.match(message,/remove_inputs/);assert.match(message,/NEW operation_id/);
});

test('a change that takes nothing from the nodes below goes on without a word',async()=>{
 // Nothing below; the same type; a column nobody uses takes the new type itself.
 await silent(fixture({below:[]}));
 await silent(fixture({request:{to:'integer'}}));
 await silent(fixture({below:[['G','transform.group_data',{PaidAsOf:['integer'],PaidOnDue:['integer'],Num:['string','group']}]]}));
 await silent(fixture({below:[['Пустой','transform.group_data',{}]]}));
 // The way out for one who replaces those nodes: they are taken off first.
 await silent(fixture({below:[[...group,{linked:false}]]}));
 // A formula alone, or a new expression, reads nothing at all.
 for(const parameters of [{expressions:[{target:{kind:'existing',name:'PaidAsOf'},formula:'Paid'}]},
  {expressions:[{target:{kind:'new'},name:'PaidAsOf_real',label:'x',type:'real',formula:'Paid',replace:false}]}])
  assert.deepEqual(await fixture({request:{parameters}}).run(),{warnings:[],reads:0});
});

test('a column is matched by its own name before the name of its source',async()=>{
 await silent(fixture({request:{type:'imports.text',parameters:{source:{},settings:{columns:[
  {source_name:'PaidAsOf',name:'Other',type:'real'},{source_name:'Third',name:'PaidAsOf',type:'integer'}]}}}}));
});

test('a copy that is broken already can be mended, and its other edits are not held up',async()=>{
 const broken={PaidAsOf:'real',PaidOnDue:'real',Num:'string'};
 await silent(fixture({outputs:broken,request:{to:'integer'}}));
 await silent(fixture({outputs:broken,request:{to:'real'}}));
 // The present type could not be read, or a source that has not run yet shows no columns: the saved one in the node below decides.
 for(const source of [null,{}])assert.match(await fixture({below:[[...group,{source}]]}).refused(),/«G»/);
});

test('a field that goes on through nodes that only pass it is followed to the node that uses it',async()=>{
 const pass=(type,o={})=>[['Мимо',type,{Num:['string','active']},o],[...group,{under:'Мимо',source:A}]];
 for(const type of ['transform.sorting','transform.filter_data','transform.calculator'])
  assert.match(await fixture({below:pass(type)}).refused(),/«G»/,type);
 // A calculator may put its own field in the place of this one, and a Join may take the field from its other input.
 for(const [type,o] of [['transform.calculator',{expressions:['PaidAsOf','PaidOnDue']}],['transform.join_data',{}]]){
  const {warnings}=await fixture({below:pass(type,o)}).run();
  assert.equal(warnings.length,1,type);assert.match(warnings[0],/PaidAsOf.*«G».*previous type/);
 }
 // In a copy just opened the calculator between them has not run: it gives only the fields it makes and those in its formulas (live 2026-12-28).
 const waiting=source=>[['Мимо','transform.calculator',{Num:['string'],Paid:['integer','active']},{expressions:['Доля']}],[...group,{under:'Мимо',source}]];
 assert.match(await fixture({below:waiting({'Доля':'real',Paid:'integer'})}).refused(),/PaidAsOf \(integer → real\).*«G»/);
 // One that has run and does not give the field has left it out: that is not certain.
 assert.equal((await fixture({below:waiting({'Доля':'real',Paid:'integer',Num:'string'})}).run()).warnings.length,1);
 // What a grouping gives is its own field, whatever its name.
 await silent(fixture({below:pass('transform.group_data')}));
});

test('a use that cannot be established is a warning, not a refusal',async()=>{
 for(const f of [fixture({read:'lost'}),fixture({below:[['G','transform.group_data',null]]}),
  fixture({below:[['G','control.supernode',{PaidAsOf:['integer'],PaidOnDue:['integer']}]]}),
  fixture({below:[['G','control.supernode_output',{PaidAsOf:['integer'],PaidOnDue:['integer']},{boundary:true}]]})]){
  const {warnings}=await f.run();
  assert.equal(warnings.length,1);assert.match(warnings[0],/PaidAsOf \(real\).*PaidOnDue \(real\).*«G»/);assert.match(warnings[0],/previous type/);
 }
});

for(const [name,type,parameters,route] of [
 ['an Import of a text','imports.text',{source:{},settings:{columns:[{source_name:'PaidAsOf',name:'PaidAsOf',label:'x',type:'real'}]}},/calculator/],
 ['an Import column named by its header only','imports.text',{source:{},settings:{columns:[{source_name:'Столбец PaidAsOf',type:'real'}]}},/calculator/],
 ['an Import of a book','imports.excel',{source:{},excel:{columns:[{name:'PaidAsOf',label:'x',type:'real'},{name:'Num',label:'x',type:'string'}]}},/calculator/],
 ['«Параметры полей»','transform.reform_columns',{changes:[{field:{kind:'configured_field',name:'PaidAsOf'},type:'real'}]},/calculator/],
 ['a replacement in place','transform.replace_columns',{output_mode:'replace',rules:[{field:{kind:'input_field',name:'PaidAsOf'},type:'integer',result_type:'real'}]},/calculator/],
 ['an expression put in the place of an input field','transform.calculator',{expressions:[{target:{kind:'new'},name:'PaidAsOf',label:'x',type:'real',formula:'1',replace:true}]},/NEW expression/],
 ['the declared columns of a script','programming.javascript',{schema_mode:'declared',columns:[{name:'PaidAsOf',type:'real'},{name:'Num',type:'string'}]},/NEW column/],
])test('the same holds for '+name,async()=>{
 const message=await fixture({request:{type,parameters}}).refused();
 assert.match(message,/PaidAsOf \(integer → real\) in «G»\./);assert.doesNotMatch(message,/PaidOnDue|Num/);assert.match(message,route);
});

test('a type that cannot move at its place names both ways: keep it, or make the nodes below anew',async()=>{
 const message=await fixture({request:{type:'imports.text',parameters:{source:{},settings:{columns:[{name:'PaidAsOf',type:'real'}]}}}}).refused();
 assert.match(message,/Keep the type.*new transform\.calculator behind this node.*replace_existing:true/);
 assert.match(message,/made anew.*remove_inputs.*delete.*repeat this request.*create them/);
});

test('a replacement whose output mode the request leaves out is only a warning: it may add a field instead',async()=>{
 const {warnings}=await fixture({request:{type:'transform.replace_columns',parameters:{rules:[{field:{kind:'input_field',name:'PaidAsOf'},type:'integer',result_type:'string'}]}}}).run();
 assert.match(warnings.join(),/PaidAsOf \(string\).*«G»/);
});

// Through the whole step: the refusal and its next request, and the warning of a step that went on.
for(const read of ['native','lost'])test('the reply of the step names the nodes below: '+read,async()=>{
 const f=fixture({read}),r=runtimeFixture({type:'transform.calculator'});
 const graph={complete:true,interaction_ready:true,...await f.operation.nodeTargetAdapter.observe(),document_id:'doc',workflow_ref:workflow};
 for(const n of graph.nodes)Object.assign(n,{position:{x:64,y:64},inputs:[0],outputs:[0]});
 Object.assign(r.adapter,{observe:async()=>structuredClone(graph),verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref:workflow})});
 r.drivers.beforeTarget=ctx=>withSourceActivation({},{...f.options,operation:r.context().operation},{targetOrigin:'http://localhost',targetBuild:'7.4.2'}).beforeTarget(ctx);
 const {workflow_ref,target,parameters}=f.operation.parameters;
 r.runtime.startNodeApply({...runtimeRequest(),workflow_ref,target,parameters});
 const {outcome}=await r.runtime.waitNodeApply('apply',{timeoutMs:1000});
 if(read==='native'){
  assert.deepEqual([outcome.status,outcome.effect_possible,outcome.cleanup_complete],['NOT_APPLIED',false,true],JSON.stringify(outcome.error));
  assert.match(outcome.error.message,/PaidAsOf \(integer → real\) in «G»/);assert.match(outcome.output.next_step.instruction,/NEW expression/);
  assert.equal(r.runtime.hasUnsettledWork(),false);assert.ok(!r.calls.includes('open'));
  return;
 }
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));
 assert.equal(outcome.output.warnings.filter(w=>/PaidAsOf \(real\).*«G»/.test(w)).length,1,JSON.stringify(outcome.output.warnings));
});

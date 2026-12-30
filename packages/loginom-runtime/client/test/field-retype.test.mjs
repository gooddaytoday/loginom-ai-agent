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
const code={boolean:1,datetime:2,real:3,integer:4,string:5,variant:6};
const role={none:0,excluded:1,useless:2,active:3,group:6,value:7};
const A={PaidAsOf:'integer',PaidOnDue:'integer',Num:'string'};
const group=['G','transform.group_data',{PaidAsOf:['integer','value'],PaidOnDue:['integer','value'],Num:['string','group']}];

// below: [id, type, columns of its input, options]; each stands under A unless `under` names another node. A column is
// [type, role, label]. outputs: what A gives now, null when that cannot be read; made: the columns in the settings of A itself;
// into: the columns of A's own input. latency: the price of one round trip in milliseconds of the page's own clock.
function fixture({below=[group],outputs=A,request={},read='native',made,into,latency=0}={}){
 const type=request.type??'transform.calculator',nodes=[{ref:ref('S'),type:'imports.text',label:'S',locked:false},{ref:ref('A'),type,label:'A',locked:false},
  ...below.map(([id,type,,o={}])=>({ref:ref(id),type,label:id,locked:false,...(o.boundary?{boundary_role:'output'}:{})}))];
 const placed=[...into?[['A',type,into,{under:'S',source:null}]]:[],...below];
 const links=placed.filter(([,,,o={}])=>o.linked!==false).map(([id,,,o={}])=>({source:o.under??'A',output:0,target:id,input:0}));
 const parameters={document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type,ref:ref('A')},inputs:[],mappings:[],
  mode:'expression',finish:'execute',parameters:request.parameters??{expressions:['PaidAsOf','PaidOnDue'].map(name=>({target:{kind:'existing',name},type:request.to??'real'}))},...request.rest};
 const live=new Set(),native={reads:0},$S={},clock={now:0,turn:null};
 // Everything asked in one turn of the page comes back together, one round trip later.
 const trip=()=>latency?clock.turn??=new Promise(done=>setImmediate(()=>{clock.now+=latency;clock.turn=null;done();})):undefined;
 const proxy=o=>{const p={$S,...Object.fromEntries(Object.entries(o).map(([k,f])=>[k,async(...a)=>{await trip();return f(...a);}])),
  dispose:async()=>{assert.ok(live.delete(p),'released twice');await trip();}};live.add(p);return p;};
 const list=items=>()=>proxy({get_Count:async()=>items.length,getItem:async i=>items[i]()});
 const column=([name,spec])=>{const [type,usage='none',label='Столбец '+name]=[spec].flat();
  return ()=>proxy({get_Name:async()=>name,get_DisplayName:async()=>label,get_DataType:async()=>code[type],get_UsageType:async()=>role[usage]});};
 const given=(columns={})=>Object.entries(columns).map(([name,spec])=>{const [type,label]=[spec].flat();return column([name,[type,'none',...label?[label]:[]]]);});
 const engine=(calculator,columns)=>({get_Component:async()=>proxy({get_Engine:async()=>proxy({QueryInterface:async i=>{
  if(!columns)throw Error('no such interface');
  assert.equal(i,calculator?'calculator':'tuning');return proxy({[calculator?'get_ExprColumns':'get_ColumnDefs']:async()=>list(given(columns))()});}})})});
 const shapes=new Map(nodes.map(n=>[n.ref.node_id,{FGuid:n.ref.node_id,data:{$S}}]));
 Object.assign(shapes.get('A').data,engine(type==='transform.calculator',made));
 for(const [id,type,columns,o={}] of placed){
  const source=o.source===undefined?o.under?{}:outputs:o.source;
  if(id!=='A')Object.assign(shapes.get(id).data,engine(true,type==='transform.calculator'?Object.fromEntries((o.expressions??[]).map(name=>[name,'real'])):undefined));
  shapes.get(id).port={parent:shapes.get(id),FType:0,FSubType:1,data:{$S,get_Socket:async()=>proxy({QueryInterface:async i=>{
   assert.equal(i,'tuned');if(columns===null)throw Error('no such interface');
   return proxy({get_TuneDataSource:async()=>proxy({get_ColumnDefs:async()=>list(Object.entries(columns).map(column))(),
    get_InputDataSource:async()=>{if(source===null)throw Error('no source');return proxy({get_ColumnDefs:async()=>list(given(source))()});}})});
  }})}};
 }
 const FLinks={FCollection:links.map(l=>({FSourcePort:{parent:shapes.get(l.source)},FTargetPort:shapes.get(l.target).port}))};
 const card={Controller:{FController:{FDiagram:{FNodes:{FCollection:[...shapes.values()]},FLinks}}}};
 const page={evaluate:async(fn,arg)=>structuredClone(await vm.runInNewContext('('+fn+')',{Promise,...(latency?{Date:{now:()=>clock.now}}:{}),
  bg:{IBGTuneDataSourceSocket:'tuned',IBGCalcData:'calculator',IBGModelColumnDefsTunningEngine:'tuning',
  app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}}}})(arg))};
 const execute=async(text,{timeout})=>{
  native.reads++;assert.match(text,/readInputColumns/,'nothing but the model of the nodes is read');
  if(read==='lost')throw Error('Browser reply lost');
  const from=clock.now,value=await vm.runInNewContext('('+text+')')(page);
  if(clock.now-from>timeout)throw Error('Browser reply came too late');
  return value;
 };
 const operation={id:'apply',parameters,nodeApply:{},nodeTargetAdapter:{observe:async()=>structuredClone({nodes,links,foreign_links:[]})}};
 const options={operation,execute,now:Date.now,onRecord:async e=>e,receiptOptions:()=>assert.fail('no gesture')};
 const checked=[];
 const run=async()=>{
  // The sources of A itself are another check's work.
  const drivers=withSourceActivation({beforeTarget:async()=>{checked.push('driver');return {verified:true};}},{...options,operation:into?{...operation,
   nodeTargetAdapter:{observe:async()=>{const graph=await operation.nodeTargetAdapter.observe();return observed++?{...graph,links:graph.links.filter(l=>l.target!=='A')}:graph;}}}:operation},
   {targetOrigin:'http://localhost',targetBuild:'7.4.2'});let observed=0;
  await drivers.beforeTarget({deadline:Date.now()+60000});
  assert.deepEqual(checked,['driver']);assert.equal(live.size,0,'every proxy is released');
  return {warnings:operation.nodeApply.below_warnings??[],reads:native.reads,spent:clock.now};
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
const silent=async(f,reads)=>{const value=await f.run();assert.deepEqual(value.warnings,[]);if(reads!==undefined)assert.equal(value.reads,reads);};
const warned=async(f,words)=>{const {warnings}=await f.run();assert.equal(warnings.length,1,'not warned');assert.match(warnings[0],words);assert.match(warnings[0],/previous type/);};
const text=(columns,o={})=>({type:'imports.text',parameters:{source:{},settings:{columns}},...o});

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
 for(const role of ['excluded','useless'])await silent(fixture({below:[['G','transform.group_data',{PaidAsOf:['integer',role],PaidOnDue:['integer',role]}]]}));
 // The way out for one who replaces those nodes: they are taken off first.
 await silent(fixture({below:[[...group,{linked:false}]]}));
 // A formula alone, or a new expression, reads nothing at all.
 for(const parameters of [{expressions:[{target:{kind:'existing',name:'PaidAsOf'},formula:'Paid'}]},
  {expressions:[{target:{kind:'new'},name:'PaidAsOf_real',label:'x',type:'real',formula:'Paid',replace:false}]}])
  await silent(fixture({request:{parameters}}),0);
});

test('a column is matched by its own name before the name of its source',async()=>{
 await silent(fixture({request:{type:'imports.text',parameters:{source:{},settings:{columns:[
  {source_name:'PaidAsOf',name:'Other',type:'real'},{source_name:'Third',name:'PaidAsOf',type:'integer'}]}}}}));
});

test('a copy that is broken already can be mended, and its other edits are not held up',async()=>{
 const broken={PaidAsOf:'real',PaidOnDue:'real',Num:'string'};
 await silent(fixture({outputs:broken,request:{to:'integer'}}));
 await silent(fixture({outputs:broken,request:{to:'real'}}));
 // What A gives cannot be read, or A has not run yet and gives nothing: its own settings say the type, and without them nothing is certain.
 for(const outputs of [null,{}]){
  assert.match(await fixture({outputs,made:{PaidAsOf:'integer',PaidOnDue:'integer'}}).refused(),/«G»/);
  await silent(fixture({outputs,made:broken,request:{to:'real'}}));
  await warned(fixture({outputs}),/PaidAsOf \(real\).*«G»/);
 }
});

test('a request that repeats the present types asks for nothing, whatever stands below',async()=>{
 // A saved copy whose type was changed before: the import gives a real Amount, the calculator below has not run, «G» holds the integer one.
 const outputs={Amount:'real',Paid:'integer'},below=[['C','transform.calculator',{Paid:['integer','active']},{expressions:['Доля'],source:undefined}],
  ['G','transform.group_data',{Amount:['integer','group']},{under:'C',source:{'Доля':'real',Paid:'integer'}}]];
 const all=[{name:'Amount',label:'x',type:'real'},{name:'Paid',label:'x',type:'integer'}];
 for(const request of [text(all),{type:'imports.excel',parameters:{source:{},excel:{columns:all}}}]){
  await silent(fixture({outputs,below,request}),1);
  // Another column of the same request is still looked at.
  assert.match(await fixture({outputs,below,request:JSON.parse(JSON.stringify(request).replace('"integer"','"string"'))}).refused(),/Paid \(integer → string\) in «C»\./);
 }
 for(const type of ['transform.reform_columns','control.supernode'])
  await silent(fixture({made:{PaidAsOf:'integer',PaidOnDue:'integer'},request:{to:'integer'},below:[['Мимо',type,null],[...group,{under:'Мимо'}]]}),1);
});

test('a column named by its header is the one that carries this header above, not any column with such a label below',async()=>{
 const outputs={Summa:['integer','Сумма']},request=type=>text([{source_name:'Сумма',type}]);
 const below=[['C','transform.calculator',{},{expressions:['AmountReal']}],['G','transform.group_data',{AmountReal:['real','value','Сумма']},{under:'C',source:{AmountReal:['real','Сумма']}}]];
 await silent(fixture({outputs,below,request:request('integer')}));
 await silent(fixture({outputs,below,request:request('string')}));
 assert.match(await fixture({outputs,below:[['G','transform.group_data',{Summa:['integer','value','Сумма']}]],request:request('real')}).refused(),/Summa \(integer → real\) in «G»\./);
 // Nothing above carries it: the column was given another label, so any used one of another type may be meant.
 await warned(fixture({outputs:{Summa:['integer','Итого']},below:[['G','transform.group_data',{Summa:['integer','value','Итого']}]],request:request('real')}),/«G»/);
});

test('a field that goes on through nodes that only pass it is followed to the node that uses it',async()=>{
 const pass=(type,o={})=>[['Мимо',type,{Num:['string','active']},o],[...group,{under:'Мимо',source:A}]];
 for(const type of ['transform.sorting','transform.filter_data','control.condition','transform.calculator'])
  assert.match(await fixture({below:pass(type)}).refused(),/«G»/,type);
 // Whether it can be read itself or not: a «Условие» makes its inputs in its own way.
 for(const type of ['transform.sorting','transform.filter_data','control.condition'])
  assert.match(await fixture({below:[['Мимо',type,null],[...group,{under:'Мимо',source:A}]]}).refused(),/in «G»;.*in «G»\./,type);
 await warned(fixture({below:[['Мимо','transform.calculator',null],[...group,{under:'Мимо',source:A}]]}),/«Мимо», «G»/);
 // A calculator may put its own field in the place of this one, and a Join may take the field from its other input.
 for(const [type,o] of [['transform.calculator',{expressions:['PaidAsOf','PaidOnDue']}],['transform.join_data',{}]]){
  const {warnings}=await fixture({below:pass(type,o)}).run();
  assert.equal(warnings.length,1,type);assert.match(warnings[0],/PaidAsOf.*«G».*previous type/);
 }
 // These give the columns of their input beside their own, but may rename or convert one.
 for(const type of ['transform.reform_columns','preprocessing.smoothing','preprocessing.binning','preprocessing.coarse_classes','preprocessing.elim_outlier',
  'datamining.clustering','datamining.lin_regression','datamining.log_regression','bg-vendor-icon-unknown'])await warned(fixture({below:pass(type)}),/PaidAsOf.*«G»/);
 // One that makes another type of it feeds «G» its own column: what «G» holds was lost before.
 await silent(fixture({below:[['Мимо','transform.reform_columns',{Num:['string','active']}],[...group,{under:'Мимо',source:{PaidAsOf:'string',PaidOnDue:'string',Num:'string'}}]]}));
 // In a copy just opened the calculator between them has not run: it gives only the fields it makes and those in its formulas (live 2026-12-28).
 const waiting=source=>[['Мимо','transform.calculator',{Num:['string'],Paid:['integer','active']},{expressions:['Доля']}],[...group,{under:'Мимо',source}]];
 assert.match(await fixture({below:waiting({'Доля':'real',Paid:'integer'})}).refused(),/PaidAsOf \(integer → real\).*«G»/);
 // One that has run and does not give the field has left it out: that is not certain.
 assert.equal((await fixture({below:waiting({'Доля':'real',Paid:'integer',Num:'string'})}).run()).warnings.length,1);
 // What a grouping or a script gives is its own field, whatever its name.
 for(const type of ['transform.group_data','transform.cross_table','programming.python'])await silent(fixture({below:pass(type)}));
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

test('«Параметры полей» are asked by the input name, and the nodes below hold the output one',async()=>{
 const into={PaidAsOf:['integer','active'],Num:['string','active']},request=(name,type='real')=>({type:'transform.reform_columns',parameters:{changes:[{field:{kind:'input_field',name},type}]}});
 const g=(name,type)=>[['G','transform.group_data',{[name]:[type,'value']}]];
 // The names agree, also when only the label was changed here.
 for(const outputs of [{PaidAsOf:'integer',Num:'string'},{PaidAsOf:['integer','Оплачено'],Num:'string'}]){
  assert.match(await fixture({into,outputs,below:g('PaidAsOf','integer'),request:request('PaidAsOf')}).refused(),/PaidAsOf \(integer → real\) in «G»\..*Keep the type/);
  await silent(fixture({into,outputs,below:g('PaidAsOf','integer'),request:request('PaidAsOf','integer')}));
 }
 // Renamed here, names exchanged, or its own input unread: which output it is cannot be told.
 await warned(fixture({into,outputs:{Summa:['integer','Столбец PaidAsOf'],Num:'string'},below:g('Summa','integer'),request:request('PaidAsOf')}),/Summa \(real\).*«G»/);
 await silent(fixture({into,outputs:{Summa:['integer','Столбец PaidAsOf'],Num:'string'},below:g('Summa','integer'),request:request('PaidAsOf','integer')}));
 const swapped={A:['string','Столбец B'],B:['integer','Столбец A']};
 for(const own of [{A:['integer'],B:['string']},undefined])await warned(fixture({into:own,outputs:swapped,below:g('A','string'),request:request('A')}),/A \(real\).*«G»/);
});

test('what the node gives now can be only a part, or carry other names than its settings',async()=>{
 const change=(name,o={})=>fixture({below:[['G','transform.group_data',{[name]:['integer','value'],Num:['string','group']}]],request:text([{name:'Amount',type:'real'}]),...o});
 // An import that has not run gives a part: its settings name the rest. If they cannot be read either, it is not established.
 assert.match(await change('Amount',{outputs:{Num:'string'},made:{Amount:'integer',Num:'string'}}).refused(),/Amount \(integer → real\) in «G»\./);
 await warned(change('Amount',{outputs:{Num:'string'}}),/Amount \(real\).*«G»/);
 // The output of the import renames the column.
 await warned(change('Total',{outputs:{Total:'integer',Num:'string'},made:{Amount:'integer',Num:'string'}}),/Total \(real\).*«G»/);
 // An expression that is not given at all, an intermediate one, is not confused with what is.
 await silent(fixture({request:{parameters:{expressions:[{target:{kind:'existing',name:'Helper'},type:'string'}]}}}));
 // A column that is new here takes nothing from anyone.
 await silent(change('Other',{outputs:{Other:'integer',Num:'string'},made:{Other:'integer',Num:'string'}}));
 // «Параметры полей» with their own input unread: only the column of that name is in question.
 await silent(change('Other',{outputs:{Amount:'integer',Other:'integer',Num:'string'},request:{type:'transform.reform_columns',parameters:{changes:[{field:{kind:'input_field',name:'Amount'},type:'real'}]}}}));
});

test('a node below that holds the column under a name of its own is a warning',async()=>{
 // Live: a column that lost its type gets a second one, COL9, with the label of the source; a person can also rename a column in the input.
 for(const columns of [{COL9:['integer','value','Столбец PaidAsOf']},{Kept:['integer','value','Своё']}])
  await warned(fixture({into:{Paid:['integer','active']},made:{PaidAsOf:'integer',PaidOnDue:'integer'},below:[['G','transform.group_data',columns]]}),/PaidAsOf \(real\).*«G»/);
 // One of another type, or without a role, cannot be it.
 await silent(fixture({below:[['G','transform.group_data',{Kept:['string','value'],COL9:['integer','none','Столбец PaidAsOf']}]]}));
 // A calculator that has not run yet gives only what it makes: the other columns below come through it from its input.
 await silent(fixture({into:{Paid:['integer','active']},made:{PaidAsOf:'integer',PaidOnDue:'integer'},outputs:{PaidAsOf:'integer',PaidOnDue:'integer',Paid:'integer'},
  below:[['G','transform.group_data',{Amount:['integer','group']}]]}));
});

test('a replacement is judged by the columns it gives',async()=>{
 const rule=(o={})=>({field:{kind:'input_field',name:'Paid'},type:'integer',...o}),request=(rules,output_mode)=>({type:'transform.replace_columns',parameters:{...(output_mode?{output_mode}:{}),rules}});
 const run=(outputs,columns,rules,mode)=>fixture({outputs,below:[['G','transform.group_data',columns]],request:request(rules,mode)});
 const kept=rule({result_type:'boolean',other:{mode:'keep'}});
 // Boolean beside the kept values is a Variant.
 await silent(run({Paid:'variant',Paid_Replaced:'boolean'},{Paid:['variant','value']},[kept],'replace'));
 assert.match(await run({Paid:'integer'},{Paid:['integer','value']},[kept],'replace').refused(),/Paid \(integer → variant\)/);
 // Added beside: the field itself keeps its type, the added one changes.
 const both={Paid:'integer',Paid_Replace:'string',Paid_Replaced:'boolean'};
 await silent(run(both,{Paid:['integer','value']},[rule({result_type:'real'})],'add'));
 assert.match(await run(both,{Paid_Replace:['string','value']},[rule({result_type:'real'})],'add').refused(),/Paid_Replace \(string → real\)/);
 // The mode is left out: the columns it gives now show which one is saved.
 assert.match(await run(both,{Paid_Replace:['string','value']},[rule({result_type:'real'})]).refused(),/Paid_Replace \(string → real\)/);
 await silent(run(both,{Paid:['integer','value']},[rule({result_type:'real'})]));
 assert.match(await run({Paid:'string',Paid_Replaced:'boolean'},{Paid:['string','value']},[rule({result_type:'real'})]).refused(),/Paid \(string → real\)/);
 await warned(run({Paid:'integer'},{Paid:['integer','value']},[rule({result_type:'string'})]),/Paid \(string\).*«G»/);
});

test('a name that another column takes over is a change of its type',async()=>{
 const old={target:{kind:'existing',name:'PaidAsOf'},name:'PaidAsOfOld'},fresh=type=>({target:{kind:'new'},name:'PaidAsOf',label:'x',type,formula:'Paid',replace:false});
 const run=(...expressions)=>fixture({request:{parameters:{expressions}}});
 assert.match(await run(old,fresh('real')).refused(),/PaidAsOf \(integer → real\) in «G»\./);
 await silent(run(old,fresh('integer')));
 // Two that exchange their names, without a word about types.
 const swap=(a,b)=>({target:{kind:'existing',name:a},name:b}),g=[['G','transform.group_data',{A:['integer','value']}]];
 assert.match(await fixture({outputs:{A:'integer',B:'string'},below:g,request:{parameters:{expressions:[swap('A','B'),swap('B','A')]}}}).refused(),/A \(integer → string\) in «G»\./);
 assert.match(await fixture({outputs:{A:'integer',B:'string'},below:g,request:text([{source_name:'A',name:'Old'},{source_name:'B',name:'A'}])}).refused(),/A \(integer → string\) in «G»\./);
});

test('wide tables on a slow server are read in time, and what was read is not lost',async()=>{
 const wide=o=>({...Object.fromEntries(Array.from({length:100},(_,i)=>['F'+i,o])),PaidAsOf:o,PaidOnDue:o}),types=wide('integer'),below=['G','H','K'].map(id=>[id,'transform.group_data',wide(['integer','value'])]);
 assert.match(await fixture({latency:100,outputs:types,below}).refused(),/«G», «H», «K»/);
 // The same types again: one link says it all.
 assert.ok((await fixture({latency:100,outputs:types,below,request:{to:'integer'}}).run()).spent<4000);
 // Beyond any time: the columns that came first are facts, the rest is not established.
 const huge={PaidAsOf:['integer','value'],...Object.fromEntries(Array.from({length:900},(_,i)=>['F'+i,['integer','value']]))};
 assert.match(await fixture({latency:100,outputs:types,below:[['G','transform.group_data',huge],group.with(0,'H')]}).refused(),/PaidAsOf \(integer → real\) in «G»/);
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

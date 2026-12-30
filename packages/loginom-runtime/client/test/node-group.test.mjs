import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {prepareNodeTarget,inspectNodeTarget,verifyNodeTargetEffect} from '../lib/node-target.mjs';
import {planNodeGroup,nodeGroupProblem,nodeGroupRecalculation} from '../lib/node-group.mjs';
import {validateNodeTargetRequest} from '../lib/node-contracts.mjs';
import {mutateGraph} from '../lib/node-target-browser.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {nodeApiTools,dispatchNodeApi} from '../lib/node-api.mjs';
import {userNodeTool,createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {createStepRetry} from '../lib/step-retry.mjs';

const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const copy=value=>structuredClone(value);

// Recorded in Loginom 7.4.2: «Продажи → Сумма → Отбор, Группы», «Сумма» and «Отбор» collapsed. «Отбор» has no consumer there.
const recorded=JSON.parse(readFileSync(new URL('./fixtures/node-group.json',import.meta.url),'utf8'));
const native=graph=>({...graph,workflow_ref:workflow,nodes:graph.nodes.map(({id,...node})=>({ref:ref(id),...node}))});
const sum='6b882de6-8b7f-4bd8-8276-11006f5cb8ee',chosen='e9a6c845-0b37-446b-9a15-7d22d188e403';

// «Продажи → Отбор → Сумма → Итог», «Сумма → Группы», «Цены → Сумма» by the variables of the scenario.
const type={sales:'imports.text',filter:'transform.filter_data',sum:'transform.calculator',total:'transform.sorting',groups:'transform.group_data',file:'exports.text',vars:'variables.user'};
const label={sales:'Продажи',filter:'Отбор',sum:'Сумма',total:'Итог',groups:'Группы',file:'Файл',vars:'Переменные сценария'};
const chain=()=>({complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,foreign_links:[],
 nodes:Object.keys(type).map((id,i)=>({ref:ref(id),type:type[id],label:label[id],position:{x:96+160*i,y:96},inputs:['sales','vars'].includes(id)?[]:[0],
  outputs:['file','vars'].includes(id)?[]:[0],locked:false,dom_epoch:10+i,other_ports:[]})),
 links:[['sales','filter'],['filter','sum'],['sum','total'],['sum','groups'],['total','file']].map(([source,target])=>({source,output:0,target,input:0})),
 variable_links:[{source:'vars',output:4,target:'sum',input:0,kind:'variables',source_port_guid:'v4',target_port_guid:'sv'}]});

// What Loginom does: one port for each outer source and for each inner output that somebody takes.
function collapse(graph,ids,caption='Подмодель',block='block') {
 const {inputs,outputs}=planNodeGroup(graph,ids),inside=id=>ids.includes(id),outer=e=>!inside(e.source)&&!inside(e.target),next=copy(graph);
 next.nodes=[...next.nodes.filter(n=>!inside(n.ref.node_id)),{ref:ref(block),type:'control.supernode',label:caption,position:{x:400,y:96},inputs:inputs.filter(p=>p.kind==='table').map((_,i)=>i),
  outputs:outputs.map((_,i)=>i),locked:false,dom_epoch:99,other_ports:[]}];
 const place=(list,kind)=>list.filter(p=>p.kind===kind);
 next.links=[...next.links.filter(outer),...place(inputs,'table').map((p,i)=>({source:p.source,output:p.output,target:block,input:i})),
  ...outputs.flatMap((p,i)=>p.targets.map(end=>({source:block,output:i,...end})))];
 next.variable_links=[...next.variable_links.filter(outer),...place(inputs,'variables').map((p,i)=>({source:p.source,output:p.output,target:block,input:i,kind:'variables',source_port_guid:'v4',target_port_guid:'bv'+i}))];
 if(next.foreign_links.length){const kept=next.foreign_links.flatMap((_,i)=>outer(next.foreign_link_ends[i])?[i]:[]);
  next.foreign_link_ends=kept.map(i=>next.foreign_link_ends[i]);next.foreign_links=kept.map(i=>next.foreign_links[i]);if(!kept.length)delete next.foreign_link_ends;}
 return next;
}
const vendor={'imports.text':'ImportTextFile','transform.filter_data':'FilterData','transform.calculator':'CalcData','transform.sorting':'SortData','transform.group_data':'GroupData','imports.database':'DBImport'};
function inside(graph,ids) {
 const plan=planNodeGroup(graph,ids),of=id=>graph.nodes.find(n=>n.ref.node_id===id).type;
 const port=(direction,p,i)=>direction+p.kind+i,number=list=>list.map((p,i)=>[p,list.slice(0,i).filter(q=>q.kind===p.kind).length]);
 return {nodes:[...ids.map(guid=>({guid,vendor:'IBG'+(vendor[of(guid)]??'Unknown')+'ComponentVendor'})),{guid:'in',vendor:'IBGModelInputComponentVendor'},{guid:'out',vendor:'IBGModelOutputComponentVendor'},{guid:'v',vendor:'IBGModelVariablesComponentVendor'}],
  links:[...plan.inner.map(e=>[e.source,'o',e.target,'i']),...number(plan.inputs).flatMap(([p,i])=>p.targets.map(end=>['in',port('input',p,i),end.target,'i'])),...number(plan.outputs).map(([p,i])=>[p.source,'o','out',port('output',p,i)])],
  ports:[...number(plan.inputs).map(([p,i])=>({direction:'input',kind:p.kind,guid:port('input',p,i)})),...number(plan.outputs).map(([p,i])=>({direction:'output',kind:p.kind,guid:port('output',p,i)}))],
  bodies:{block:ids.map(id=>'IBG'+(vendor[of(id)]??'Unknown')+'ComponentVendor')},computed:['sales','vars']};
}
const request=(ids,caption='Расчёт сумм')=>({document_id:'doc',workflow_ref:workflow,target:{kind:'group',refs:ids.map(ref),label:caption},inputs:[]});

function fixture(ids=['filter','sum'],{change=()=>{},press,reading,rename,native,references}={}) {
 let graph=chain(),pressed=ids,at;change(graph);
 const calls=[],receipts=new Map(),before=copy(graph);
 const adapter={observe:async()=>copy(graph),preflight:async()=>assert.fail('collapsing has no create preflight'),positionMatches:()=>assert.fail('collapsing never matches positions'),
  reconcile:async effect=>{const receipt=receipts.get(effect.id);return {completed:!!receipt,verified:['SUCCEEDED','AMBIGUOUS'].includes(receipt?.status),cleanup_complete:receipt?.cleanup_complete===true,receipt};},
  readNodeGroup:async id=>{calls.push(id?'read':'references');const pointed=references?.(!!id);
   return {...(!id?{nodes:[],links:[],ports:[],bodies:{},computed:[]}:reading?reading():inside(at,pressed)),references:pointed===undefined?[]:pointed};},observeNativeLinks:async()=>native?.(graph)??null,
  mutate:async effect=>{
   calls.push(effect.kind);
   if(effect.kind==='rename'){if(rename)return rename(effect);graph.nodes.find(n=>n.ref.node_id===effect.parameters.ref.node_id).label=effect.parameters.label;}
   else{pressed=effect.parameters.refs.map(r=>r.node_id);at=graph;graph=press?press(graph):collapse(graph,pressed);}
   const receipt={status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};receipts.set(effect.id,receipt);return receipt;
  }};
 const operation={id:'group',deadline:Date.now()+10000},record=async e=>e;
 return {adapter,operation,calls,receipts,get graph(){return graph;},set graph(value){graph=value;},before,
  run:(r=request(ids))=>prepareNodeTarget({request:r,operation,adapter,record}),inspect:(r=request(ids))=>inspectNodeTarget({request:r,operation,adapter,record,deadline:Date.now()+10000})};
}

test('the recorded native collapse is proved by the graph and by the inside of the submodel',()=>{
 const before=native(recorded.before),after=native(recorded.after),effect={kind:'group_nodes',parameters:{refs:[ref(sum),ref(chosen)]},before};
 // The recording collapsed a node without a consumer; the product refuses such a choice, so give it one on both sides.
 assert.throws(()=>planNodeGroup(before,[sum,chosen],'Блок'),/Leave «Отбор» out of the submodel: nothing takes its output.*Nothing was changed/);
 const end=before.nodes.find(n=>n.label==='Группы').ref.node_id,block=after.nodes.find(n=>n.type==='control.supernode');
 before.nodes.push({...copy(before.nodes.find(n=>n.label==='Группы')),ref:ref('end'),label:'Конец'});before.links.push({source:chosen,output:0,target:'end',input:0});
 after.nodes.push(copy(before.nodes.at(-1)));block.outputs=[0,1];after.links.push({source:block.ref.node_id,output:1,target:'end',input:0});
 const proof=verifyNodeTargetEffect(effect,after);
 assert.equal(proof.node_id,block.ref.node_id);assert.deepEqual(proof.outputs.map(p=>[p.port,p.source,p.targets[0].target]),[[0,sum,end],[1,chosen,'end']]);
 const inner=copy(recorded.inside);inner.ports.push({direction:'output',kind:'table',guid:'second'});inner.links.push([chosen,'4ba0e2c2',recorded.inside.nodes.find(n=>/ModelOutput/.test(n.vendor)).guid,'second']);
 assert.equal(nodeGroupProblem(effect,proof,inner),null);
 // Loginom keeps the repaint epoch of the canvas and does not move the rest.
 assert.equal(before.dom_epoch,after.dom_epoch);
});

test('collapses the chosen nodes, names the submodel and says where each port leads',async()=>{
 const f=fixture(),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(result.phase,'target_grouped');assert.deepEqual(f.calls,['group_nodes','read','rename']);
 assert.equal(result.node.ref.node_id,'block');assert.equal(result.node.label,'Расчёт сумм');assert.equal(result.node.type,'control.supernode');
 assert.deepEqual(result.nodes,[{node_id:'filter',type:'transform.filter_data',label:'Отбор'},{node_id:'sum',type:'transform.calculator',label:'Сумма'}]);
 assert.deepEqual(result.ports,[
  {direction:'input',port:0,kind:'table',from:{node_id:'sales',label:'Продажи',output:0},to:[{node_id:'filter',label:'Отбор',input:0}]},
  {direction:'input',port:0,kind:'variables',from:{node_id:'vars',label:'Переменные сценария',output:4},to:[{node_id:'sum',label:'Сумма',input:0}]},
  {direction:'output',port:0,kind:'table',from:{node_id:'sum',label:'Сумма',output:0},to:[{node_id:'total',label:'Итог',input:0},{node_id:'groups',label:'Группы',input:0}]}]);
 assert.equal(result.executed,false);assert.equal(result.package_saved,false);
 const again=await f.run();assert.equal(again.replayed,true);assert.equal(f.calls.length,3);
});

const add=(g,id,kind,caption,links=[])=>{g.nodes.push({ref:ref(id),type:kind,label:caption,position:{x:96,y:300},inputs:[0],outputs:[0],locked:false,dom_epoch:50,other_ports:[]});
 g.links.push(...links.map(([source,target])=>({source,output:0,target,input:0})));};
const foreign=(g,tid,source,target)=>{(g.foreign_link_ends??=[]).push(source&&{source,target});g.foreign_links.push('MF;TF-1;Graph;'+tid);};
for(const [name,ids,change,pattern,caption] of [
 ['an unchosen node between the chosen ones',['filter','total'],()=>{},/«Сумма» stands between the chosen nodes.*Add it/],
 ['a path that leaves the group by variables',['filter','sum'],g=>{add(g,'mid','variables.calculator','Ставка',[['filter','mid']]);g.variable_links.push({source:'mid',output:0,target:'sum',input:1,kind:'variables'});},/«Ставка» stands between/],
 ['a result without a consumer',['sum','groups'],()=>{},/Leave «Группы» out of the submodel: nothing takes its output/],
 ['an export',['total','file'],()=>{},/Leave «Файл» out.*export/],
 ['an SQL script',['sum','sql'],g=>add(g,'sql','bg-vendor-icon-sqlscript','Скрипт',[['sum','sql'],['sql','total']]),/Leave «Скрипт» out/],
 ['the scenario variables',['vars','sum'],()=>{},/Leave «Переменные сценария» out.*variables input by itself/],
 ['another submodel',['sum','sub'],g=>add(g,'sub','control.supernode','Блок',[['sum','sub'],['sub','total']]),/Leave «Блок» out/],
 ['a loop',['sum','loop'],g=>add(g,'loop','bg-vendor-icon-loop','Цикл',[['sum','loop'],['loop','total']]),/Leave «Цикл» out/],
 ['a reference node',['sum','link'],g=>add(g,'link','bg-vendor-icon-referencenode','Узел-ссылка',[['sum','link'],['link','total']]),/Leave «Узел-ссылка» out/],
 ['a busy node',['filter','sum'],g=>{g.nodes[1].locked=true;},/«Отбор» is locked or executing/],
 ['an absent node',['filter','gone'],()=>{},/not in the open scenario: gone/],
 ['a graph that is not ready',['filter','sum'],g=>{g.interaction_ready=false;},/not ready/],
 ['the inside of a submodel',['filter','sum'],g=>{g.nodes[0].boundary_role='input';},/inside a submodel is not supported.*direction:"leave"/],
 ['a connection over the border',['filter','sum'],g=>{add(g,'pg','bg-vendor-icon-postgresunidacdbconnection','↶PostgreSQL');foreign(g,'↶PostgreSQL|Output_Connection-0|Отбор|Input_Connection-0','pg','filter');},/lose the connection «↶PostgreSQL» → «Отбор».*Add «↶PostgreSQL»/],
 ['an execution order over the border',['filter','sum'],g=>foreign(g,'Сумма|Output_Order|Группы|Input_Order','sum','groups'),/execution order «Сумма» → «Группы».*both nodes or neither/],
 ['a link whose nodes are unknown',['filter','sum'],g=>foreign(g,'A|Output_X|B|Input_X',null),/link whose nodes could not be read/],
 ['a control link over the border',['filter','sum'],g=>{g.variable_links[0].kind='control';},/variables link «Переменные сценария» → «Сумма» cannot cross/],
 ['variables that leave the group',['filter','sum'],g=>g.variable_links.push({source:'filter',output:0,target:'total',input:0,kind:'variables'}),/variables link «Отбор» → «Итог» cannot cross/],
 ['a data tree over the border',['filter','sum'],g=>{g.nodes[0].output_kinds=['tree'];},/data tree link «Продажи» → «Отбор»/],
 ['a taken name',['filter','sum'],()=>{},/already called «Итог»/,'Итог'],
 ['more than eight ports',['filter','sum'],g=>{for(const i of [1,2,3,4,5,6]){add(g,'in'+i,'imports.text','Вход '+i);g.links.push({source:'in'+i,output:0,target:'sum',input:i});}},/8 inputs and 1 outputs, and more than 8/],
])test('refuses before any gesture: '+name,async()=>{
 const f=fixture(ids,{change}),before=copy(f.graph),result=await f.run(request(ids,caption));
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));assert.equal(result.partial_effect,false);assert.equal(result.cleanup_complete,true);
 assert.match(result.error,pattern);assert.match(result.error,/Nothing was changed/);assert.deepEqual(f.calls.filter(call=>call!=='references'),[]);assert.deepEqual(f.graph,before);
});

// Seen in Loginom 7.4.2: a reference and «Выполнение узла» keep their node when it moves into a submodel and back, also in the
// saved package. The only trap is a reference between the chosen nodes: the submodel would wait for itself.
const pointing=g=>add(g,'link','bg-vendor-icon-referencenode','↶Отбор',[['link','total']]);
test('a node that others refer to moves into a submodel, and the references are checked after it',async()=>{
 const f=fixture(['filter','sum'],{change:pointing,references:()=>[{source:'filter',target:'link'}]}),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(f.calls.filter(call=>['references','read'].includes(call)),['references','read']);
 // Without such nodes nothing more is read.
 const plain=fixture();assert.equal((await plain.run()).status,'SUCCEEDED');assert.ok(!plain.calls.includes('references'));
});
test('a reference that leads elsewhere after the collapse is told, the press is not repeated',async()=>{
 const f=fixture(['filter','sum'],{change:pointing,references:after=>[{source:after?'sales':'filter',target:'link'}]}),result=await f.run();
 assert.equal(result.status,'FAILED',JSON.stringify(result));assert.match(result.error,/«↶Отбор» refers to another node now/);
});
for(const [name,change,references,pattern] of [
 ['stands between the chosen nodes',g=>add(g,'link','bg-vendor-icon-referencenode','↶Отбор',[['link','sum']]),()=>[{source:'filter',target:'link'}],/«↶Отбор» refers to the chosen nodes and feeds them.*wait for itself/],
 ['may refer to the inside of a submodel below',g=>{add(g,'sub','control.supernode','Блок',[['sum','sub'],['sub','total']]);add(g,'link','bg-vendor-icon-referencenode','↶Шаг',[['link','sum']]);},()=>[{source:'unseen',target:'link'}],/«↶Шаг» refers to the chosen nodes/],
 ['could not be read',pointing,()=>null,/«↶Отбор» refers to another node, and which one could not be read/],
])test('refuses before any gesture: a reference that '+name,async()=>{
 const f=fixture(['filter','sum'],{change,references}),before=copy(f.graph),result=await f.run();
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));assert.match(result.error,pattern);assert.match(result.error,/Nothing was changed/);assert.deepEqual(f.graph,before);
});
test('a connection above the chosen nodes and a submodel below them make no trap',async()=>{
 const change=g=>{add(g,'pg','bg-vendor-icon-postgresunidacdbconnection','↶PostgreSQL');foreign(g,'↶PostgreSQL|Output_Connection-0|Продажи|Input_Connection-0','pg','sales');
  add(g,'sub','control.supernode','Блок',[['sum','sub'],['sub','total']]);pointing(g);};
 const f=fixture(['filter','sum'],{change,references:()=>[{source:'elsewhere',target:'pg'},{source:'filter',target:'link'}]}),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);
});
test('a reference to a node of another scenario may feed the chosen nodes',async()=>{
 const f=fixture(['filter','sum'],{change:g=>add(g,'link','bg-vendor-icon-referencenode','↶Справочник',[['link','sum']]),references:()=>[{source:'elsewhere',target:'link'}]});
 assert.equal((await f.run()).status,'SUCCEEDED');
});

test('a connection and an execution order that stay inside go with their nodes',async()=>{
 const ids=['pg','load','filter','sum'];
 const f=fixture(ids,{change:g=>{add(g,'pg','bg-vendor-icon-postgresunidacdbconnection','↶PostgreSQL');add(g,'load','imports.database','Заказы');g.links[0].source='load';
  foreign(g,'↶PostgreSQL|Output_Connection-0|Заказы|Input_Connection-0','pg','load');foreign(g,'Отбор|Output_Order|Сумма|Input_Order','filter','sum');foreign(g,'Итог|Output_Order|Группы|Input_Order','total','groups');}});
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(f.graph.foreign_link_ends,[{source:'total',target:'groups'}]);
 assert.deepEqual(result.recalculation,{allowed:false,because:[{node_id:'block',label:'Расчёт сумм',type:'control.supernode'}]});
});

for(const [name,spoil] of Object.entries({
 'a lost output link':g=>{g.links=g.links.filter(e=>e.target!=='groups');},
 'a lost input link':g=>{g.links=g.links.filter(e=>e.target!=='block');},
 'a lost variables link':g=>{g.variable_links=[];},
 'a lost link elsewhere':g=>{g.links=g.links.filter(e=>e.target!=='file');},
 'a moved node':g=>{g.nodes[0].position.x+=8;},
 'two outer sources on one port':g=>{g.links.push({source:'total',output:0,target:'block',input:0});},
 'another caption':g=>{g.nodes.find(n=>n.ref.node_id==='sales').label='Другое';},
 'another canvas':g=>{g.dom_epoch++;},
}))test('the proof does not accept '+name,()=>{
 const before=chain(),after=collapse(before,['filter','sum']),effect={kind:'group_nodes',parameters:{refs:[ref('filter'),ref('sum')]},before};
 assert.ok(verifyNodeTargetEffect(effect,after));spoil(after);assert.equal(verifyNodeTargetEffect(effect,after),null);
});

test('a link that Loginom lost is named, nothing is pressed again and the session goes on',async()=>{
 const f=fixture(['filter','sum'],{press:g=>{const next=collapse(g,['filter','sum']);next.links=next.links.filter(e=>e.target!=='groups');return next;}});
 const mutate=f.adapter.mutate;f.adapter.mutate=async effect=>({...await mutate(effect),message:'Не удалось восстановить связь между узлами'});
 const result=await f.run();
 assert.equal(result.status,'FAILED');assert.equal(result.partial_effect,true);assert.equal(result.cleanup_complete,true);assert.equal(result.pending,null);assert.equal(result.node_id,'block');
 assert.match(result.error,/lost the links «Сумма» → «Группы»\. Loginom said: Не удалось восстановить связь.*not repeated/);assert.deepEqual(f.calls,['group_nodes']);
 assert.equal((await f.run()).status,'FAILED');assert.equal((await f.inspect()).status,'FAILED');assert.deepEqual(f.calls,['group_nodes']);
});

test('a different inside of the submodel is a failure, not a success',async()=>{
 for(const [spoil,pattern] of [[r=>{r.nodes.shift();},/not the chosen ones/],[r=>{r.links.shift();},/link between the nodes inside/],[r=>{r.links=r.links.filter(l=>l[0]!=='in');},/input 0 of the submodel/],
  [r=>{r.links=r.links.filter(l=>l[2]!=='out');},/output 0 of the submodel/]]){
  const f=fixture(['filter','sum'],{reading:()=>{const r=inside(f.before,['filter','sum']);spoil(r);return r;}}),result=await f.run();
  assert.equal(result.status,'FAILED');assert.match(result.error,pattern);assert.deepEqual(f.calls,['group_nodes','read']);
 }
});

test('a link that comes back on another port of the same node is noticed',async()=>{
 const links=g=>g.links.map(e=>({source:e.source,output:'o'+e.output,target:e.target,input:'i'+e.input})),ids=['filter','sum'];
 const seen=(f,swap)=>{const r=inside(f.before,ids);r.links=r.links.map(([s,o,t,i])=>[s,s==='in'?o:'o0',t,t==='out'?i:'i0']);swap?.(r);return r;};
 for(const [swap,status] of [[undefined,'SUCCEEDED'],[r=>{r.links[0][3]='i1';},'FAILED'],[r=>{r.links.find(l=>l[2]==='out')[1]='o1';},'FAILED'],[r=>{r.links.find(l=>l[0]==='in'&&l[2]==='filter')[3]='i1';},'FAILED']]){
  const f=fixture(ids,{change:g=>{g.variable_links=[];},native:links,reading:()=>seen(f,swap)}),result=await f.run();assert.equal(result.status,status,result.error);if(swap)assert.match(result.error,/another port/);
 }
});
test('a name that Loginom does not take leaves a finished submodel and says how to name it',async()=>{
 const f=fixture(['filter','sum'],{rename:async()=>({status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:'Target is covered'})}),result=await f.run();
 assert.equal(result.status,'FAILED');assert.equal(result.pending,null);assert.match(result.error,/still called «Подмодель».*Target is covered.*dock_node_apply with target.label «Расчёт сумм»/);
});

test('an interrupted collapse is finished under the same operation without a second press',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;
 // The press reached Loginom, the reply did not come back.
 f.adapter.mutate=async effect=>{await mutate(effect);f.adapter.mutate=mutate;throw Error('connection closed');};
 const lost=await f.run();assert.equal(lost.status,'AMBIGUOUS');assert.equal(lost.pending,'group:graph:0');
 const seen=await f.inspect();assert.equal(seen.status,'AMBIGUOUS');assert.equal(seen.cleanup_complete,true);
 const done=await f.run();assert.equal(done.status,'SUCCEEDED',done.error);assert.equal(done.node.label,'Расчёт сумм');assert.deepEqual(f.calls,['group_nodes','read','rename']);
});
test('a node that finishes running or a join that renames itself meanwhile is not a failure',async()=>{
 const f=fixture(['filter','sum'],{change:g=>{g.nodes.find(n=>n.ref.node_id==='sales').locked=true;},press:g=>{const next=collapse(g,['filter','sum']);
  next.nodes.find(n=>n.ref.node_id==='sales').locked=false;next.nodes.find(n=>n.ref.node_id==='total').label='Левое';return next;}}),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);
});
test('a repaint between the interruption and the repeat does not hold the operation',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{await mutate(effect);f.adapter.mutate=mutate;throw Error('connection closed');};
 await f.run();assert.equal((await f.inspect()).status,'AMBIGUOUS');for(const n of f.graph.nodes)n.dom_epoch+=100;
 assert.equal((await f.inspect()).cleanup_complete,true);assert.equal((await f.run()).status,'SUCCEEDED');
});
test('a lost link is named also when the reply of the press was lost',async()=>{
 const f=fixture(['filter','sum'],{press:g=>{const next=collapse(g,['filter','sum']);next.links=next.links.filter(e=>e.target!=='groups');return next;}}),mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{await mutate(effect);const receipt={status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:'Node target cancelled'};f.receipts.set(effect.id,receipt);return receipt;};
 const result=await f.run();assert.equal(result.status,'FAILED',JSON.stringify(result));assert.match(result.error,/«Сумма» → «Группы»/);assert.equal(result.pending,null);
});
test('a failed reading of the inside is repeated under the same operation',async()=>{
 let broken=true;const f=fixture(['filter','sum'],{reading:()=>{if(broken){broken=false;throw Error('Submodel read lost its owner');}return inside(f.before,['filter','sum']);}});
 assert.equal((await f.run()).status,'AMBIGUOUS');const done=await f.run();assert.equal(done.status,'SUCCEEDED',done.error);assert.deepEqual(f.calls,['group_nodes','read','read','rename']);
});
test('a stop right after the press is not taken for a press without effect, and nothing is pressed twice',async()=>{
 const f=fixture();let late;f.adapter.mutate=async effect=>{f.calls.push(effect.kind);late=()=>{f.graph=collapse(f.graph,['filter','sum']);};const receipt={status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:'Node target cancelled'};f.receipts.set(effect.id,receipt);return receipt;};
 assert.equal((await f.run()).pending,'group:graph:0');assert.equal((await f.inspect()).pending,'group:graph:0');late();assert.equal((await f.inspect()).pending,null);assert.deepEqual(f.calls,['group_nodes']);
});
test('a press that proved to do nothing is never repeated under the same operation',async()=>{
 const f=fixture();f.adapter.mutate=async effect=>{f.calls.push(effect.kind);f.receipts.set(effect.id,{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:'Readiness timeout: nodes_collapsed'});throw Error('connection closed');};
 assert.equal((await f.run()).status,'AMBIGUOUS');await f.inspect();const result=await f.run();assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));assert.match(result.error,/did not collapse the nodes/);assert.deepEqual(f.calls,['group_nodes']);
});
test('a press without any effect is a refusal once the whole graph is the same',async()=>{
 const f=fixture();f.adapter.mutate=async effect=>{f.calls.push(effect.kind);return {status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:'Readiness timeout: nodes_collapsed'};};
 const result=await f.run();assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));assert.equal(result.pending,null);assert.deepEqual(f.calls,['group_nodes']);
});

test('calculating again is offered only when nothing on the way reaches outside',()=>{
 const reading=(computed,bodies={block:['IBGCalcDataComponentVendor']})=>({computed,bodies}),ids=['filter','sum'];
 const after=change=>{const g=chain();change?.(g);return collapse(g,ids);};
 const look=(change,computed,bodies)=>{const r=nodeGroupRecalculation(after(change),['block'],reading(computed,bodies));return r.allowed?r.results.map(n=>n.node_id).sort():r.because.map(n=>n.node_id);};
 // The last node before the export gives the rows; the export itself is not run.
 assert.deepEqual(look(null,['sales','vars']),['groups','total']);
 const type=(id,value)=>g=>{g.nodes.find(n=>n.ref.node_id===id).type=value;};
 assert.deepEqual(look(type('groups','integration.rest_request'),['sales']),['groups']);
 assert.deepEqual(look(type('sales','imports.database'),[]),['sales'],'a source without a result would be queried again');
 assert.deepEqual(look(type('sales','imports.database'),['sales']),['groups','total'],'a source that has its result is not run');
 assert.deepEqual(look(null,['sales'],{block:['IBGPythonComponentVendor']}),['block']);
 assert.deepEqual(look(null,['sales'],{}),['block'],'an unread submodel may hold anything');
 assert.deepEqual(look(type('groups','control.loop'),['sales']),['groups']);
 // This runtime cannot run a forecast itself: it is not named, and the node before it is named only when nothing else runs it.
 assert.deepEqual(look(type('total','bg-vendor-icon-forecast'),['sales','vars']),['groups']);
 assert.deepEqual(look(g=>{type('total','bg-vendor-icon-forecast')(g);type('groups','bg-vendor-icon-forecast')(g);},['sales','vars']),['block']);
});

test('the request binds two to fifty nodes of this workflow and a plain name',()=>{
 assert.ok(validateNodeTargetRequest(request(['a','b'])));
 for(const [r,pattern] of [[request(['a']),/2 to 50/],[request(['a','a']),/named twice/],[request(['a','b'],'Сумма > 5'),/plain-language caption/],[request(['a','b'],' '),/nonblank/],
  [{...request(['a','b']),inputs:[{source:ref('c'),output:0,input:0}]},/takes no inputs/],[{...request(['a','b']),target:{...request(['a','b']).target,refs:[ref('a'),{...ref('b'),workflow_id:'other'}]}},/another workflow/]])
  assert.throws(()=>validateNodeTargetRequest(r),pattern);
});

// The native gesture: exactly these nodes selected, Loginom's own button or the same command in the toolbar menu.
function page({hidden=false,late=false,stuck=false,flaky=0,qtip='Свернуть узлы в подмодель',disabled=false,covered=false,selects=true,message,edges=0,dead=false}={}) {
 let graph=chain(),selection=[],menu=false,box=false,drawing=0;const clicks=[];
 const press=what=>{clicks.push(what);if(!dead){drawing=1;if(message)box=true;}};
 const value={graph:()=>{if(box)throw Error('Graph is blocked');if(drawing&&drawing++<3){const g=copy(graph);g.nodes.push({...copy(g.nodes[0]),ref:ref('block'),type:'control.supernode'});return g;}
   if(drawing)graph=graph.nodes.some(n=>n.ref.node_id==='block')?graph:collapse(graph,['filter','sum']);return graph;},clicks,selection:()=>selection,
  evaluate:async(fn,arg)=>{
   const source=fn.toString();if(arg?.epoch)return;
   if(source.includes('SelectItems')){assert.deepEqual(arg,{ids:['filter','sum'],known:[2,4]});if(edges)throw Error('Node to collapse «Отбор» has a connection Dock cannot verify (3 native, 2 recognized)');selection=selects?arg.ids:arg.ids.slice(1);return;}
   if(source.includes('getSelectionCells'))return selection.length===arg.length&&arg.every(id=>selection.includes(id));
   throw Error('Unexpected evaluate '+source.slice(0,80));
  },
  locator:selector=>{
   const button=selector.includes('btnCompose'),more=/tlbModel;b\\?"\]$/.test(selector),item=selector.includes('mn;mn.i'),question=selector.includes('msgbox')&&selector.includes('cmp'),ok=selector.includes('tlb;ok');
   const element={getAttribute:()=>qtip,matches:()=>disabled};
   const own={filter:()=>own,locator:child=>value.locator(child),count:async()=>question||ok?Number(box):item?Number(menu):1,isVisible:async()=>button?!hidden:question||ok?box:true,isEnabled:async()=>true,
    getAttribute:async()=>'msgbox;cnt;cnt;cmp',textContent:async()=>message,waitFor:async()=>{if(item&&!menu)throw Error('menu closed');},
    evaluate:async(fn,arg)=>{if(fn.toString().includes('data-qtip')||item)return fn(element,arg);if(covered||ok&&(stuck||flaky-->0))throw Error('Target is covered');return {x:10,y:10};},
    click:async()=>{if(ok){box=false;clicks.push('ok');}else if(more){menu=true;clicks.push('more');}else press(item?'menu':'button');}};
   return own;
  },
  mouse:{click:async()=>assert.fail('no click on the canvas'),move:async()=>{}},keyboard:{press:async key=>{clicks.push(key);menu=false;}},waitForTimeout:async ms=>new Promise(r=>setTimeout(r,Math.min(ms,20)))};
 return value;
}
const gesture=async(options,budget=20000)=>{
 const p=page(options),before=chain(),task={effect:{id:'group:graph:0',kind:'group_nodes',parameters:{refs:[ref('filter'),ref('sum')]},before},deadline:Date.now()+budget,request:{document_id:'doc',workflow_ref:workflow}};
 const strip=g=>JSON.stringify({...g,nodes:g.nodes.map(({dom_epoch,...n})=>n)});
 const receipt=await mutateGraph(p,task,async()=>copy(p.graph()),null,null,null,null,(a,b)=>strip(a)===strip(b));
 return {receipt,clicks:p.clicks,before};
};
for(const [name,options,clicks] of [['the button',{},['button']],['the toolbar menu when the button does not fit',{hidden:true},['more','menu']]])test('the gesture presses '+name+' once and waits until the nodes are gone',async()=>{
 const {receipt,clicks:pressed,before}=await gesture(options);
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);assert.equal(receipt.cleanup_complete,true);assert.deepEqual(pressed,clicks);
 assert.ok(verifyNodeTargetEffect({kind:'group_nodes',parameters:{refs:[ref('filter'),ref('sum')]},before},receipt.after));
});
test('a message box that cannot be closed is not called clean',async()=>{
 const {receipt}=await gesture({message:'В процессе обработки возникли исключения',stuck:true},5000);assert.equal(receipt.cleanup_complete,false);
});
test('a message button that is covered for a moment is waited for',async()=>{
 const {receipt,clicks}=await gesture({message:'В процессе обработки возникли исключения',flaky:2});assert.equal(receipt.status,'SUCCEEDED',receipt.error);assert.deepEqual(clicks,['button','ok']);
});
test('the message box of Loginom is read and closed',async()=>{
 const {receipt,clicks}=await gesture({message:'В процессе обработки возникли исключения'});
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);assert.equal(receipt.message,'В процессе обработки возникли исключения');assert.deepEqual(clicks,['button','ok']);
});
for(const [name,options,pattern] of [['the same button would expand a submodel',{qtip:'Развернуть подмодель'},/collapse_command_reachable/],['the command is disabled',{disabled:true},/collapse_command_reachable/],['the button is covered',{covered:true},/collapse_command_reachable/],
 ['other nodes are selected',{selects:false},/owned_group_selection/],['a node has an unknown connection',{edges:1},/connection Dock cannot verify/]])test('the gesture presses nothing when '+name,async()=>{
 const {receipt,clicks}=await gesture(options,1500);
 assert.equal(receipt.status,'NOT_APPLIED');assert.equal(receipt.effect_possible,false);assert.equal(receipt.cleanup_complete,true);assert.match(receipt.error,pattern);assert.deepEqual(clicks,[]);
});
test('a press that Loginom does not answer stays unknown',async()=>{
 const {receipt,clicks}=await gesture({dead:true},1500);assert.equal(receipt.status,'AMBIGUOUS');assert.equal(receipt.cleanup_complete,true);assert.deepEqual(clicks,['button']);
});

// The public tool.
function runtime(ids=['filter','sum'],options) {
 const f=fixture(ids,options);
 return Object.assign(f,{runtime:createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,execute:async()=>{throw Error('Unexpected public transport');},onRecord:async e=>e,
  nodeTargetAdapterFactory:()=>f.adapter,nodeApplyHandlers:new Map([['imports.text',{revision:'1',modes:['delimited'],validate:()=>{},configure:async()=>{}}]]),nodeApplyDriverFactory:()=>({})})});
}
const args={operation_id:'group-1',document_id:'doc',workflow_ref:workflow,nodes:[ref('filter'),ref('sum')],label:'Расчёт сумм'};
const reply=result=>JSON.parse(nodeResultReply(result,{userProfile:true,tool:'dock_node_group'}).content[0].text);
test('dock_node_group answers with the submodel, its ports and what to calculate',async()=>{
 const f=runtime(),result=await dispatchNodeApi(f.runtime,'dock_node_group',args);
 assert.equal(result.outcome.action_key,'node.group');const told=reply(result);
 assert.equal(told.status,'SUCCEEDED',JSON.stringify(told));assert.deepEqual(told.node,ref('block'));assert.equal(told.package_saved,false);
 assert.equal(told.output.status,'grouped');assert.equal(told.output.block.label,'Расчёт сумм');assert.equal(told.output.block.ports.length,3);
 assert.deepEqual(told.output.block.recalculation.results.map(n=>n.label).sort(),['Группы','Итог']);assert.match(told.next_step.instruction,/calculate once.*finish:"execute"/);assert.match(told.limitations[0],/package.save_checkpoint/);
 assert.equal((await dispatchNodeApi(f.runtime,'dock_node_group',args)).outcome.status,'SUCCEEDED');assert.deepEqual(f.calls,['group_nodes','read','rename']);
});
test('the last block names the results of every block collapsed in this scenario',async()=>{
 const f=runtime(['filter','sum'],{change:g=>{for(const [i,id] of ['k0','k1','k2','k3'].entries())g.nodes.push({ref:ref(id),type:i?'transform.calculator':'imports.text',label:id.toUpperCase(),position:{x:96+160*i,y:500},inputs:i?[0]:[],outputs:[0],locked:false,dom_epoch:60+i,other_ports:[]});
  g.links.push(...[['k0','k1'],['k1','k2'],['k2','k3']].map(([source,target])=>({source,output:0,target,input:0})));},press:g=>collapse(g,f.now,'Подмодель',f.now[0]==='k1'?'first':'block'),reading:()=>({...inside(f.was,f.now),computed:['sales','vars','k0'],
  bodies:{first:['IBGCalcDataComponentVendor'],block:['IBGCalcDataComponentVendor']}})});
 const press=async(id,nodes,label)=>{f.was=copy(f.graph);f.now=nodes;return reply(await dispatchNodeApi(f.runtime,'dock_node_group',{...args,operation_id:id,nodes:nodes.map(ref),label}));};
 assert.deepEqual((await press('one',['k1','k2'],'Клиенты')).output.block.recalculation.results.map(n=>n.label),['K3']);
 const last=await press('two',['filter','sum'],'Расчёт сумм');assert.equal(last.status,'SUCCEEDED',JSON.stringify(last));assert.deepEqual(last.output.block.recalculation.results.map(n=>n.label).sort(),['K3','Группы','Итог']);
});
test('dock_node_group names an output that nobody took and that has no port now',async()=>{
 const f=runtime(['filter','sum'],{change:g=>{const n=g.nodes.find(n=>n.ref.node_id==='sum');n.outputs=[0,1];n.type='research.quality';g.nodes.find(n=>n.ref.node_id==='filter').outputs=[0,1];}}),told=reply(await dispatchNodeApi(f.runtime,'dock_node_group',args));
 assert.deepEqual(told.output.block.closed_outputs,[{node_id:'sum',label:'Сумма',output:1}]);
});
test('dock_node_group says why it does not offer to calculate again',async()=>{
 const f=runtime(['filter','sum'],{change:g=>{g.nodes.find(n=>n.ref.node_id==='groups').type='integration.rest_request';}}),told=reply(await dispatchNodeApi(f.runtime,'dock_node_group',args));
 assert.equal(told.output.block.recalculation.allowed,false);assert.match(told.next_step.instruction,/Do not calculate it again on your own: that would also run «Группы»/);
});
test('dock_node_group refuses with the reason and frees the session',async()=>{
 const f=runtime(['filter','total']),told=reply(await dispatchNodeApi(f.runtime,'dock_node_group',{...args,nodes:[ref('filter'),ref('total')]}));
 assert.equal(told.status,'NOT_APPLIED');assert.equal(told.effect_possible,false);assert.match(told.limitations[0],/Nothing was collapsed: «Сумма» stands between/);assert.match(told.next_step.instruction,/NEW operation_id/);
 assert.equal((await dispatchNodeApi(f.runtime,'dock_node_group',{...args,operation_id:'group-2'})).outcome.status,'SUCCEEDED');
});
test('a collapse with a lost link does not block the session',async()=>{
 const f=runtime(['filter','sum'],{press:g=>{const next=collapse(g,['filter','sum']);next.links=next.links.filter(e=>e.target!=='groups');return next;}});
 const told=reply(await dispatchNodeApi(f.runtime,'dock_node_group',args));assert.equal(told.status,'FAILED');assert.equal(told.effect_possible,true);assert.match(told.error.message,/lost the links/);
 assert.match(told.next_step.instruction,/scenario has changed/);
 const next=await dispatchNodeApi(f.runtime,'dock_node_group',{...args,operation_id:'group-2',nodes:[ref('total'),ref('block')]});assert.equal(next.outcome.status,'NOT_APPLIED');assert.match(next.outcome.error.message,/Leave «Подмодель» out/);
});
test('the same operation finishes an interrupted collapse through the public tool',async()=>{
 const f=runtime(),mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{await mutate(effect);f.adapter.mutate=mutate;throw Error('connection closed');};
 const first=reply(await dispatchNodeApi(f.runtime,'dock_node_group',args));assert.equal(first.status,'AMBIGUOUS');assert.match(first.next_step.instruction,/SAME operation_id/);
 const done=reply(await dispatchNodeApi(f.runtime,'dock_node_group',args));assert.equal(done.status,'SUCCEEDED',JSON.stringify(done));assert.deepEqual(f.calls,['group_nodes','read','rename']);
});
for(const stop of ['reading','press'])test('the application lets the same operation finish after an interruption: '+stop,async()=>{
 // Every call of the application passes the guard of interrupted steps; it used to refuse the very repeat the reply asks for.
 const f=runtime(),state=()=>({status:'READY',document_id:'doc',workflow_ref:workflow,graph:copy(f.graph)});
 const guard=createStepRetry({workspace:()=>({document_id:'doc',workflow_ref:workflow}),observe:async()=>state(),receipt:id=>f.runtime.stepReceipt(id),busy:()=>false,unsettled:()=>f.runtime.hasUnsettledWork(),confirmedSave:()=>null,label:()=>'шаг'});
 const call=async(name,input)=>{const admitted=guard.admit(name,input);if(admitted?.blocked)return {blocked:admitted.blocked};const answer=nodeResultReply(await dispatchNodeApi(f.runtime,name,input),{userProfile:true,tool:name});await guard.finish(name,input,answer,admitted?.step);return answer.structuredContent;};
 if(stop==='press'){const mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{await mutate(effect);f.adapter.mutate=mutate;throw Error('connection closed');};}
 else{const read=f.adapter.readNodeGroup;f.adapter.readNodeGroup=async()=>{f.adapter.readNodeGroup=read;throw Error('Submodel read lost its owner');};}
 assert.equal((await call('dock_node_group',args)).status,'AMBIGUOUS');
 assert.ok((await call('dock_node_group',{...args,operation_id:'other'})).blocked,'another change still waits');
 assert.equal((await call('dock_node_group',args)).status,'SUCCEEDED');assert.equal(f.calls.filter(c=>c==='group_nodes').length,1);
 assert.equal(guard.admit('dock_node_group',{...args,operation_id:'other'})?.blocked,undefined);
});
test('an interrupted collapse that cannot be finished is released once the window is quiet',async()=>{
 const f=runtime(['filter','sum'],{reading:()=>{throw Error('Submodel read lost its owner');}});
 assert.equal((await dispatchNodeApi(f.runtime,'dock_node_group',args)).outcome.status,'AMBIGUOUS');assert.equal(f.runtime.stoppedOperation(),'group-1');
 assert.equal(await f.runtime.settleQuietStep('group-1',copy(f.graph),AbortSignal.timeout(5000),async()=>true),true);
 assert.equal(f.runtime.stoppedOperation()||undefined,undefined);assert.equal(f.runtime.stepReceipt('group-1').status,'FAILED');assert.match(f.runtime.stepReceipt('group-1').error.message,/do only what is missing/);
});
test('dock_node_group is a compact model tool whose workflow is expanded by the bridge',()=>{
 const tool=userNodeTool(nodeApiTools.find(t=>t.name==='dock_node_group'));
 assert.deepEqual(tool.inputSchema.required,['operation_id','document_id','workflow_ref','nodes','label']);assert.deepEqual(tool.inputSchema.properties.workflow_ref.required,['workflow_id']);
 assert.ok(Buffer.byteLength(JSON.stringify({name:tool.name,description:tool.description,inputSchema:tool.inputSchema}))<=2400);
 const bindings=createUserWorkflowBindings();bindings.remember({document_id:'doc',workflow_ref:workflow});
 assert.deepEqual(bindings.expandGraphChange({...args,workflow_ref:{workflow_id:'wf'}}).workflow_ref,workflow);
});

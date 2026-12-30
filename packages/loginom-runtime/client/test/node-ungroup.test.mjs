import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareNodeTarget,inspectNodeTarget} from '../lib/node-target.mjs';
import {planNodeUngroup} from '../lib/node-ungroup.mjs';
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

// «Продажи → Подготовка {Отбор → Сумма} → Итог, Группы», «Цены» by the variables of the scenario into «Сумма».
const kinds={sales:'imports.text',filter:'transform.filter_data',sum:'transform.calculator',total:'transform.sorting',groups:'transform.group_data',vars:'variables.user',block:'control.supernode'};
const labels={sales:'Продажи',filter:'Отбор',sum:'Сумма',total:'Итог',groups:'Группы',vars:'Переменные сценария',block:'Подготовка'};
const node=(id,i=0)=>({ref:ref(id),type:kinds[id]??'transform.calculator',label:labels[id]??id,position:{x:96+160*i,y:96},inputs:['sales','vars'].includes(id)?[]:[0],outputs:id==='vars'?[]:[0],locked:false,dom_epoch:10+i,other_ports:[]});
// Every link by the GUIDs of its ports, as the reader returns them.
const wire=(source,output,target,input)=>({source,output,target,input});
const outside=()=>[wire('sales','o','block','p-in'),wire('vars','v4','block','p-var'),wire('block','p-out','total','i'),wire('block','p-out','groups','i')];
const body=()=>({nodes:[{guid:'filter',vendor:'IBGFilterDataComponentVendor'},{guid:'sum',vendor:'IBGCalcDataComponentVendor'},{guid:'in',vendor:'IBGModelInputComponentVendor'},{guid:'out',vendor:'IBGModelOutputComponentVendor'},{guid:'inner-vars',vendor:'IBGModelVariablesComponentVendor'}],
 links:[['in','p-in','filter','i'],['filter','o','sum','i'],['in','p-var','sum','vi'],['sum','o','out','p-out']],
 ports:[{direction:'input',kind:'table',guid:'p-in'},{direction:'input',kind:'variables',guid:'p-var'},{direction:'output',kind:'table',guid:'p-out'}],
 bodies:{block:['IBGFilterDataComponentVendor','IBGCalcDataComponentVendor']},computed:['sales','vars']});
const outer=['vars','sales','total','groups'];
const scenario=(ids=[...outer,'block'])=>({complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,foreign_links:[],nodes:ids.map(node)});
/** The numbered links of the drawing out of the native ones. */
const drawn=(graph,native)=>{
 graph.links=native.filter(e=>!/^(v|ord)/.test(e.output)).map(e=>({source:e.source,output:0,target:e.target,input:0}));
 graph.variable_links=native.filter(e=>/^v/.test(e.output)).map(e=>({source:e.source,output:4,target:e.target,input:0,kind:'variables',source_port_guid:e.output,target_port_guid:e.input}));
 return graph;
};
const flatLinks=()=>[wire('sales','o','filter','i'),wire('filter','o','sum','i'),wire('vars','v4','sum','vi'),wire('sum','o','total','i'),wire('sum','o','groups','i')];
const request=(label='Подготовка',id='block')=>({document_id:'doc',workflow_ref:workflow,target:{kind:'ungroup',ref:ref(id),label},inputs:[]});

function fixture({change=()=>{},press}={}) {
 const state={native:outside(),reading:body(),graph:scenario()};change(state);drawn(state.graph,state.native);
 const calls=[],receipts=new Map();
 const adapter={observe:async()=>copy(state.graph),preflight:async()=>assert.fail('expanding has no create preflight'),positionMatches:()=>assert.fail('expanding never matches positions'),
  reconcile:async effect=>{const receipt=receipts.get(effect.id);return {completed:!!receipt,verified:['SUCCEEDED','AMBIGUOUS'].includes(receipt?.status),cleanup_complete:receipt?.cleanup_complete===true,receipt};},
  readNodeGroup:async id=>{calls.push(id?'read':'results');return {...copy(id?state.reading:{nodes:[],links:[],ports:[],bodies:{},computed:['sales','vars']}),drawn:state.unread?null:copy(state.native),references:state.references?state.references(!!id):[]};},
  mutate:async effect=>{
   calls.push(effect.kind);
   if(press)press(state);
   else{state.native=flatLinks();state.graph=drawn({...scenario([...outer,'filter','sum'])},state.native);}
   const receipt={status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};receipts.set(effect.id,receipt);return receipt;
  }};
 const operation={id:'ungroup',deadline:Date.now()+10000},record=async e=>e;
 return {state,adapter,operation,calls,receipts,run:(r=request())=>prepareNodeTarget({request:r,operation,adapter,record}),inspect:(r=request())=>inspectNodeTarget({request:r,operation,adapter,record,deadline:Date.now()+10000})};
}

// Loginom's answer with one thing changed.
const pressed=edit=>s=>{s.native=flatLinks();const graph=scenario([...outer,'filter','sum']);edit(s,graph);s.graph=drawn(graph,s.native);};

test('the nodes of the submodel come back with every link, and the reply names what to calculate',async()=>{
 const f=fixture(),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(result.phase,'target_ungrouped');assert.deepEqual(f.calls,['read','ungroup_node','results']);
 assert.equal(result.label,'Подготовка');assert.deepEqual(result.nodes,[{node_id:'filter',type:'transform.filter_data',label:'Отбор'},{node_id:'sum',type:'transform.calculator',label:'Сумма'}]);
 assert.deepEqual(result.recalculation.results.map(n=>n.label).sort(),['Группы','Итог']);assert.equal(result.package_saved,false);
 const again=await f.run();assert.equal(again.replayed,true);assert.equal(f.calls.length,3);
});
test('the planned links join both halves at each port',()=>{
 // One input that feeds both nodes and one output more.
 const reading=body(),native=[...outside(),wire('block','p-second','extra','i')];
 reading.links.push(['in','p-in','sum','i2'],['filter','o2','out','p-second']);reading.ports.push({direction:'output',kind:'table',guid:'p-second'});
 const plan=planNodeUngroup(drawn(scenario([...outer,'block','extra']),native),'block',{...reading,drawn:native}),key=e=>[e.source,e.output,e.target,e.input].join(' ');
 assert.deepEqual(plan.nodes,['filter','sum']);assert.deepEqual(plan.links.map(key).sort(),[...flatLinks(),wire('sales','o','sum','i2'),wire('filter','o2','extra','i')].map(key).sort());
});
test('a port that nothing uses on one side costs no link',async()=>{
 // An input without a source and an output without a consumer.
 const f=fixture({change:s=>{s.native=s.native.filter(e=>e.input!=='p-var');s.reading.links.push(['filter','o2','out','p-free']);s.reading.ports.push({direction:'output',kind:'table',guid:'p-free'});},
  press:s=>{s.native=flatLinks().filter(e=>e.output!=='v4');s.graph=drawn(scenario([...outer,'filter','sum']),s.native);}});
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);
});
test('an execution order inside stays, and one that the border hid is drawn again',async()=>{
 // Recorded in Loginom 7.4.2: the order leads between ports the diagram does not number, the same GUIDs inside and outside.
 const order=(source,target)=>({...wire(source,'ord',target,'ord-in'),order:true});
 const f=fixture({change:s=>{s.reading.links.push(['filter','ord','sum','ord-in']);},press:pressed(s=>{s.native.push(order('filter','sum'),order('sum','groups'));})});
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);
 const lost=await fixture({change:s=>{s.reading.links.push(['filter','ord','sum','ord-in']);},press:pressed(()=>{})}).run();assert.equal(lost.status,'FAILED');assert.match(lost.error,/lost the links «Отбор» → «Сумма»/);
});
test('a reference to a node inside is kept, and one that leads elsewhere afterwards is told',async()=>{
 const pointed=s=>{const add=graph=>{graph.nodes.push({...node('link'),type:'bg-vendor-icon-referencenode',label:'↶Отбор'});return graph;};add(s.graph);s.press=()=>{s.native=flatLinks();s.graph=drawn(add(scenario([...outer,'filter','sum'])),s.native);};};
 const run=(after)=>{let own;const f=fixture({change:s=>{own=s;pointed(s);s.references=before=>[{source:before?'filter':after,target:'link'}];},press:()=>own.press()});return f.run();};
 const kept=await run('filter');assert.equal(kept.status,'SUCCEEDED',kept.error);
 const moved=await run('sales');assert.equal(moved.status,'FAILED');assert.match(moved.error,/«↶Отбор» refers to another node now/);
});
test('a submodel inside stays a submodel',async()=>{
 const f=fixture({change:s=>{s.reading.nodes[1]={guid:'sum',vendor:'IBGModelGenericComponentVendor'};},press:s=>{s.native=flatLinks();s.graph=drawn(scenario([...outer,'filter','sum']),s.native);Object.assign(s.graph.nodes.find(n=>n.ref.node_id==='sum'),{type:'control.supernode',label:'Расчёт'});}});
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(result.nodes[1],{node_id:'sum',type:'control.supernode',label:'Расчёт'});
});

for(const [name,change,pattern,r] of [
 ['another caption',()=>{},/is called «Подготовка»/,request('Другая')],
 ['an absent node',()=>{},/not in the open scenario/,request('Подготовка','gone')],
 ['a node that is not a submodel',()=>{},/«Итог» is not a submodel/,request('Итог','total')],
 ['a loop',s=>{s.graph.nodes.find(n=>n.ref.node_id==='block').type='bg-vendor-icon-loop';},/is not a submodel/],
 ['a busy submodel',s=>{s.graph.nodes.find(n=>n.ref.node_id==='block').locked=true;},/locked or executing/],
 ['a graph that is not ready',s=>{s.graph.interaction_ready=false;},/not ready/],
 ['the inside of a submodel',s=>{s.graph.nodes[0].boundary_role='input';},/Leave it first.*direction:"leave"/],
 ['a reference that could not be read',s=>{s.graph.nodes.push({...node('link'),type:'bg-vendor-icon-referencenode',label:'Узел-ссылка'});s.references=()=>null;},/«Узел-ссылка» refers to another node, and which one could not be read/],
 ['an empty submodel',s=>{s.reading.nodes=s.reading.nodes.slice(2);s.reading.links=[];},/has no nodes inside/],
 ['variables of its own',s=>{s.reading.links.push(['inner-vars','v1','sum','vi2']);},/variables of the scenario inside the submodel.*would lose/],
 // Seen in Loginom 7.4.2: the consumer is left without its input.
 ['a link straight through',s=>{s.reading.links.push(['in','p-in','out','p-past']);s.reading.ports.push({direction:'output',kind:'table',guid:'p-past'});s.native.find(e=>e.target==='groups').output='p-past';},/«Продажи» → «Группы» goes straight through/],
 ['an execution order of the submodel',s=>{s.native.push(wire('total','ord','block','p-ord'));},/«Итог» → «Подготовка» is an execution order or a connection/],
 ['links that could not be read',s=>{s.unread=true;},/link of the scenario could not be read/],
])test('refuses before any gesture: '+name,async()=>{
 const f=fixture({change}),before=copy(f.state.graph),result=await f.run(r);
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));assert.equal(result.cleanup_complete,true);assert.match(result.error,pattern);assert.match(result.error,/Nothing was changed/);
 assert.ok(!f.calls.includes('ungroup_node'));assert.deepEqual(f.state.graph,before);
});

for(const [name,edit,pattern] of [
 ['a link that Loginom lost',s=>{s.native=s.native.filter(e=>e.target!=='groups');},/lost the links «Сумма» → «Группы»/],
 ['a link on another port of the same node',s=>{s.native.find(e=>e.target==='total').output='o2';},/lost the links «Сумма» → «Итог»/],
 ['a link that nobody drew before',s=>{s.native.push(wire('sales','o','groups','i2'));},/drew the links «Продажи» → «Группы»/],
 ['another node that vanished',(s,g)=>{g.nodes=g.nodes.filter(n=>n.ref.node_id!=='groups');s.native=s.native.filter(e=>e.target!=='groups');},/changed something else/],
])test('is a named failure and never pressed again: '+name,async()=>{
 const f=fixture({press:pressed(edit)}),result=await f.run();
 assert.equal(result.status,'FAILED',JSON.stringify(result));assert.equal(result.cleanup_complete,true);assert.match(result.error,pattern);
 assert.equal((await f.inspect()).status,'FAILED');assert.equal(f.calls.filter(c=>c==='ungroup_node').length,1);
});
test('an interrupted expansion is finished under the same operation without a second press',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{await mutate(effect);throw Error('connection closed');};
 const first=await f.run();assert.equal(first.status,'AMBIGUOUS');
 const seen=await f.inspect();assert.equal(seen.status,'AMBIGUOUS');assert.equal(seen.cleanup_complete,true);const done=await f.run();assert.equal(done.status,'SUCCEEDED',done.error);assert.equal(f.calls.filter(c=>c==='ungroup_node').length,1);
});
test('a press without any effect is a refusal once the whole graph is the same',async()=>{
 const f=fixture();f.adapter.mutate=async effect=>{f.calls.push(effect.kind);const receipt={status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:'Readiness timeout: submodel_expanded'};f.receipts.set(effect.id,receipt);return receipt;};
 const result=await f.run();assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));assert.deepEqual(f.calls,['read','ungroup_node']);
});
test('the request binds one submodel by its reference and caption',()=>{
 assert.ok(validateNodeTargetRequest(request()));
 assert.throws(()=>validateNodeTargetRequest({...request(),inputs:[{source:ref('c'),output:0,input:0}]}),/takes no inputs/);
 assert.throws(()=>validateNodeTargetRequest({...request(),target:{...request().target,ref:{...ref('block'),workflow_id:'other'}}}),/another workflow/);
 assert.throws(()=>validateNodeTargetRequest(request('')),/label/);
});

// The native gesture: this submodel selected, the same button of Loginom under its other name.
function page({hidden=false,qtip='Развернуть подмодель',selects=true,edges=0,dead=false}={}) {
 let graph=drawn(scenario(),outside()),selection=[],menu=false,drawing=0;const clicks=[];
 const press=what=>{clicks.push(what);if(!dead)drawing=1;};
 const value={clicks,graph:()=>{
   // Loginom removes the submodel first and draws the nodes one after another.
   if(drawing&&drawing++<3)return drawn(scenario([...outer,'filter']),[]);
   if(drawing)graph=drawn(scenario([...outer,'filter','sum']),flatLinks());return graph;},
  evaluate:async(fn,arg)=>{
   const source=fn.toString();if(arg?.epoch)return;
   if(source.includes('SelectItems')){assert.deepEqual(arg,{ids:['block'],known:[4]});if(edges)throw Error('Node «Подготовка» has a connection Dock cannot verify (5 native, 4 recognized)');selection=selects?arg.ids:[];return;}
   if(source.includes('getSelectionCells'))return selection.length===arg.length&&arg.every(id=>selection.includes(id));
   throw Error('Unexpected evaluate '+source.slice(0,80));
  },
  locator:selector=>{
   const button=selector.includes('btnCompose'),more=/tlbModel;b\\?"\]$/.test(selector),item=selector.includes('mn;mn.i'),question=selector.includes('msgbox');
   const own={filter:()=>own,locator:child=>value.locator(child),count:async()=>question?0:item?Number(menu):1,isVisible:async()=>button?!hidden:!question,isEnabled:async()=>true,getAttribute:async()=>null,textContent:async()=>'',waitFor:async()=>{if(item&&!menu)throw Error('menu closed');},
    evaluate:async(fn,arg)=>fn.toString().includes('data-qtip')||item?fn({getAttribute:()=>qtip,matches:()=>false},arg):{x:10,y:10},
    click:async()=>{if(more){menu=true;clicks.push('more');}else press(item?'menu':'button');}};
   return own;
  },
  mouse:{click:async()=>assert.fail('no click on the canvas'),move:async()=>{}},keyboard:{press:async key=>{clicks.push(key);menu=false;}},waitForTimeout:async ms=>new Promise(r=>setTimeout(r,Math.min(ms,20)))};
 return value;
}
const gesture=async(options,budget=20000)=>{
 const p=page(options),before=drawn(scenario(),outside()),task={effect:{id:'ungroup:graph:0',kind:'ungroup_node',parameters:{ref:ref('block'),nodes:['filter','sum']},before},deadline:Date.now()+budget,request:{document_id:'doc',workflow_ref:workflow}};
 const strip=g=>JSON.stringify({...g,nodes:g.nodes.map(({dom_epoch,...n})=>n)});
 return {receipt:await mutateGraph(p,task,async()=>copy(p.graph()),null,null,null,null,(a,b)=>strip(a)===strip(b)),clicks:p.clicks};
};
for(const [name,options,clicks] of [['the button',{},['button']],['the toolbar menu when the button does not fit',{hidden:true},['more','menu']]])test('the gesture presses '+name+' once and waits until every node is drawn',async()=>{
 const {receipt,clicks:pressed}=await gesture(options);
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);assert.equal(receipt.cleanup_complete,true);assert.deepEqual(pressed,clicks);assert.deepEqual(receipt.after.nodes.map(n=>n.ref.node_id).sort(),['filter','groups','sales','sum','total','vars']);
});
for(const [name,options,pattern] of [['the same button would collapse a node',{qtip:'Свернуть узел в подмодель'},/expand_command_reachable/],['the submodel is not selected',{selects:false},/owned_group_selection/],['the submodel has an unknown connection',{edges:1},/connection Dock cannot verify/]])test('the gesture presses nothing when '+name,async()=>{
 const {receipt,clicks}=await gesture(options,1500);
 assert.equal(receipt.status,'NOT_APPLIED');assert.equal(receipt.effect_possible,false);assert.match(receipt.error,pattern);assert.deepEqual(clicks,[]);
});
test('a press that Loginom does not answer stays unknown',async()=>{
 const {receipt,clicks}=await gesture({dead:true},1500);assert.equal(receipt.status,'AMBIGUOUS');assert.equal(receipt.cleanup_complete,true);assert.deepEqual(clicks,['button']);
});

// The public tool.
function runtime(options) {
 const f=fixture(options);
 return Object.assign(f,{runtime:createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,execute:async()=>{throw Error('Unexpected public transport');},onRecord:async e=>e,
  nodeTargetAdapterFactory:()=>f.adapter,nodeApplyHandlers:new Map([['imports.text',{revision:'1',modes:['delimited'],validate:()=>{},configure:async()=>{}}]]),nodeApplyDriverFactory:()=>({})})});
}
const args={operation_id:'ungroup-1',document_id:'doc',workflow_ref:workflow,node:ref('block'),label:'Подготовка'};
const reply=result=>JSON.parse(nodeResultReply(result,{userProfile:true,tool:'dock_node_ungroup'}).content[0].text);
test('dock_node_ungroup answers with the nodes and what to calculate',async()=>{
 const f=runtime(),result=await dispatchNodeApi(f.runtime,'dock_node_ungroup',args);assert.equal(result.outcome.action_key,'node.ungroup');const told=reply(result);
 assert.equal(told.status,'SUCCEEDED',JSON.stringify(told));assert.equal(told.package_saved,false);assert.equal(told.output.status,'ungrouped');assert.equal(told.output.block.label,'Подготовка');
 assert.deepEqual(told.output.block.nodes.map(n=>n.label),['Отбор','Сумма']);assert.deepEqual(told.output.block.recalculation.results.map(n=>n.label).sort(),['Группы','Итог']);
 assert.match(told.next_step.instruction,/finish:"execute"/);assert.match(told.limitations[0],/package.save_checkpoint/);
});
test('dock_node_ungroup says why it does not offer to calculate again',async()=>{
 const f=runtime({change:s=>{s.graph.nodes.find(n=>n.ref.node_id==='groups').type='integration.rest_request';},press:pressed((s,g)=>{g.nodes.find(n=>n.ref.node_id==='groups').type='integration.rest_request';})});
 const told=reply(await dispatchNodeApi(f.runtime,'dock_node_ungroup',args));assert.equal(told.output.block.recalculation.allowed,false);assert.match(told.next_step.instruction,/Do not calculate it again on your own.*«Группы»/);
});
test('dock_node_ungroup refuses with the reason and frees the session',async()=>{
 const f=runtime(),told=reply(await dispatchNodeApi(f.runtime,'dock_node_ungroup',{...args,node:ref('total'),label:'Итог'}));
 assert.equal(told.status,'NOT_APPLIED');assert.match(told.limitations[0],/Nothing was expanded: «Итог» is not a submodel/);assert.match(told.next_step.instruction,/NEW operation_id/);
 assert.equal((await dispatchNodeApi(f.runtime,'dock_node_ungroup',{...args,operation_id:'ungroup-2'})).outcome.status,'SUCCEEDED');
});
for(const stop of ['results','press'])test('the application lets the same operation finish after an interruption: '+stop,async()=>{
 const f=runtime(),state=()=>({status:'READY',document_id:'doc',workflow_ref:workflow,graph:copy(f.state.graph)});
 const guard=createStepRetry({workspace:()=>({document_id:'doc',workflow_ref:workflow}),observe:async()=>state(),receipt:id=>f.runtime.stepReceipt(id),busy:()=>false,unsettled:()=>f.runtime.hasUnsettledWork(),confirmedSave:()=>null,label:()=>'шаг'});
 const call=async(name,input)=>{const admitted=guard.admit(name,input);if(admitted?.blocked)return {blocked:admitted.blocked};const answer=nodeResultReply(await dispatchNodeApi(f.runtime,name,input),{userProfile:true,tool:name});await guard.finish(name,input,answer,admitted?.step);return answer.structuredContent;};
 if(stop==='press'){const mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{await mutate(effect);f.adapter.mutate=mutate;throw Error('connection closed');};}
 else{const read=f.adapter.readNodeGroup;f.adapter.readNodeGroup=async id=>{if(id)return read(id);f.adapter.readNodeGroup=read;throw Error('Submodel read lost its owner');};}
 assert.equal((await call('dock_node_ungroup',args)).status,'AMBIGUOUS');
 assert.ok((await call('dock_node_ungroup',{...args,operation_id:'other'})).blocked,'another change still waits');
 assert.equal((await call('dock_node_ungroup',args)).status,'SUCCEEDED');assert.equal(f.calls.filter(c=>c==='ungroup_node').length,1);
});
test('dock_node_ungroup is a compact model tool whose workflow is expanded by the bridge',()=>{
 const tool=userNodeTool(nodeApiTools.find(t=>t.name==='dock_node_ungroup'));
 assert.deepEqual(tool.inputSchema.required,['operation_id','document_id','workflow_ref','node','label']);assert.deepEqual(tool.inputSchema.properties.workflow_ref.required,['workflow_id']);
 assert.ok(Buffer.byteLength(JSON.stringify({name:tool.name,description:tool.description,inputSchema:tool.inputSchema}))<=1900);
 const bindings=createUserWorkflowBindings();bindings.remember({document_id:'doc',workflow_ref:workflow});
 assert.deepEqual(bindings.expandGraphChange({...args,workflow_ref:{workflow_id:'wf'}}).workflow_ref,workflow);
});

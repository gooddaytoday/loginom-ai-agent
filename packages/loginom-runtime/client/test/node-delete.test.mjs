import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {EventEmitter} from 'node:events';
import {createProtectedOperation} from '../../src/protected-operation.mjs';
import {prepareNodeTarget,verifyNodeTargetEffect} from '../lib/node-target.mjs';
import {validateNodeTargetRequest} from '../lib/node-contracts.mjs';
import {mutateGraph} from '../lib/node-target-browser.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {nodeApiTools,dispatchNodeApi} from '../lib/node-api.mjs';
import {userNodeTool,createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';

const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const chain=()=>({complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,foreign_links:[],
 nodes:[['a','imports.text','Импорт'],['b','transform.filter_data','Фильтр'],['c','transform.sorting','Сортировка'],['d','exports.text','Экспорт']]
  .map(([id,type,label],i)=>({ref:ref(id),type,label,position:{x:96+160*i,y:96},inputs:id==='a'?[]:[0],outputs:id==='d'?[]:[0],locked:false,dom_epoch:10+i})),
 links:[{source:'a',output:0,target:'b',input:0},{source:'b',output:0,target:'c',input:0},{source:'c',output:0,target:'d',input:0}]});
const remove=(graph,id)=>({...graph,nodes:graph.nodes.filter(n=>n.ref.node_id!==id),links:graph.links.filter(e=>e.source!==id&&e.target!==id)});
const request=(id='b',extra={})=>({document_id:'doc',workflow_ref:workflow,target:{kind:'delete',ref:ref(id),...extra},inputs:[]});

function fixture(change=()=>{}) {
 let graph=chain();change(graph);
 const calls=[];
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>assert.fail('deletion has no create preflight'),
  positionMatches:()=>assert.fail('deletion never matches positions'),reconcile:async()=>({verified:false}),
  mutate:async effect=>{calls.push(effect.kind);graph=remove(graph,effect.parameters.ref.node_id);return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};}};
 const operation={id:'delete',deadline:Date.now()+10000};
 return {adapter,operation,calls,get graph(){return graph;},set graph(value){graph=value;},
  run:(r=request())=>prepareNodeTarget({request:r,operation,adapter,record:async e=>e})};
}

test('delete_node verifies exactly the node and its own links disappearing',()=>{
 const before=chain(),effect={kind:'delete_node',parameters:{ref:ref('b')},before};
 const proof=verifyNodeTargetEffect(effect,remove(before,'b'));
 assert.deepEqual(proof.removed_links,before.links.slice(0,2));assert.deepEqual(proof.removed_variable_links,[]);
 for(const [name,mutation] of Object.entries({
  kept:g=>{g.nodes.push(structuredClone(before.nodes[1]));},
  other_node:g=>{g.nodes.pop();},
  other_link:g=>{g.links=[];},
  residual_edge:g=>{g.links.push({source:'a',output:0,target:'b',input:0});},
  moved:g=>{g.nodes[0].position.x+=8;},
  foreign:g=>{g.foreign_links.push('MF;TF-1;Graph;x|Output_Connection-0|y|Input_Connection-0');},
  epoch:g=>{g.dom_epoch++;},
 })){const after=structuredClone(remove(before,'b'));mutation(after);assert.equal(verifyNodeTargetEffect(effect,after),null,name);}
 // A deleted node's redrawn neighbours are the same domain graph.
 const redrawn=remove(before,'b');for(const n of redrawn.nodes)n.dom_epoch++;
 assert.ok(verifyNodeTargetEffect(effect,redrawn));
});

test('delete_node may remove only its own native REST service edge',()=>{
 const tid='MF;TF-1;Graph;Подключение|Output_Connection-0|REST|Input_Connection-0';
 const before={...chain(),foreign_links:[tid],rest_connection_links:[{tid,source:'conn',target:'b',output:'connection:0',input:'connection:0'}]};
 before.nodes.push({ref:ref('conn'),type:'bg-vendor-icon-restclientconnection',label:'Подключение',position:{x:96,y:300},inputs:[],outputs:[],locked:false});
 const effect={kind:'delete_node',parameters:{ref:ref('b')},before},after={...remove(before,'b'),foreign_links:[],rest_connection_links:[]};
 assert.equal(verifyNodeTargetEffect(effect,after).removed_service_links.length,1);
 assert.equal(verifyNodeTargetEffect({...effect,parameters:{ref:ref('c')}},{...remove(before,'c'),foreign_links:[],rest_connection_links:[]}),null);
});

test('deleting the middle node of four keeps the other nodes and links',async()=>{
 const f=fixture(),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(result.phase,'target_deleted');
 assert.deepEqual(result.deleted_node,{ref:ref('b'),type:'transform.filter_data',label:'Фильтр'});
 assert.deepEqual(result.removed_links.map(e=>e.source+'>'+e.target),['a>b','b>c']);
 assert.deepEqual(f.graph.nodes.map(n=>n.ref.node_id),['a','c','d']);assert.deepEqual(f.graph.links,[{source:'c',output:0,target:'d',input:0}]);
 assert.equal(result.package_saved,false);assert.deepEqual(f.calls,['delete_node']);
 const replay=await f.run();assert.equal(replay.replayed,true);assert.deepEqual(f.calls,['delete_node']);
});

test('a connection of an unknown type between other nodes neither refuses nor loses its link by a deletion',async()=>{
 const connected=g=>Object.assign(g,{foreign_links:['postgres-edge'],foreign_link_ends:[{source:'postgres',target:'a'}]});
 const f=fixture(connected),before=structuredClone(f.graph),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(f.graph.foreign_links,['postgres-edge']);
 const effect={kind:'delete_node',parameters:{ref:ref('b')},before};
 assert.equal(verifyNodeTargetEffect(effect,{...remove(before,'b'),foreign_links:[]}),null);
});

for(const [name,change,r,pattern] of [
 ['absent',()=>{},request('missing'),/absent or its identity is ambiguous/],
 ['ambiguous',g=>{g.nodes.push(structuredClone(g.nodes[1]));},request(),/bounds or contains ambiguous/],
 ['locked',g=>{g.nodes[1].locked=true;},request(),/locked or executing/],
 ['submodel input boundary',g=>{g.nodes[1].boundary_role='input';},request(),/boundary node/],
 ['submodel output boundary',g=>{g.nodes[1].type='control.supernode_output';},request(),/boundary node/],
 ['caption',()=>{},request('b',{label:'Другой'}),/different caption/],
 ['busy graph',g=>{g.interaction_ready=false;},request(),/not ready/],
])test('deletion refuses '+name+' before any gesture',async()=>{
 const f=fixture(change),before=structuredClone(f.graph),result=await f.run(r);
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.partial_effect,false);assert.equal(result.cleanup_complete,true);
 assert.match(result.error,pattern);assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);
});

// LAB-1904 e-r5/model.stdout:116: the model passed the observed node_label form.
for(const [label,ok] of [['Запросы_httpbin',true],['Запросы httpbin',true],['Запросы_httpbin2',false],['Запросы-httpbin',false],['Запросы__httpbin',false]])
 test('deletion accepts only the observed node_label form of the same caption: '+label,async()=>{
  const f=fixture(g=>{g.nodes[1].label='Запросы httpbin';}),before=structuredClone(f.graph),result=await f.run(request('b',{label}));
  if(ok){assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(result.deleted_node.label,'Запросы httpbin');assert.deepEqual(f.calls,['delete_node']);}
  else{assert.equal(result.status,'NOT_APPLIED');assert.match(result.error,/different caption/);assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);}
 });
test('the node_label form never authorizes deleting another node with that caption',async()=>{
 const f=fixture(g=>{g.nodes[1].label='Запросы httpbin';g.nodes[2].label='Запросы_httpbin';});
 const result=await f.run(request('c',{label:'Запросы httpbin'}));
 assert.equal(result.status,'NOT_APPLIED');assert.match(result.error,/different caption/);assert.deepEqual(f.calls,[]);
});

test('a native pre-gesture refusal of deletion is reported once and leaves no pending effect',async()=>{
 const f=fixture();
 f.adapter.mutate=async effect=>{f.calls.push(effect.kind);return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
  error:'Node to delete has a connection Dock cannot verify (3 native, 2 recognized); nothing was deleted'};};
 const before=structuredClone(f.graph),result=await f.run();
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));assert.equal(result.partial_effect,false);assert.equal(result.cleanup_complete,true);
 assert.equal(result.pending,null);assert.match(result.error,/cannot verify/);
 assert.deepEqual(f.calls,['delete_node'],'a refused deletion is never re-dispatched');assert.deepEqual(f.graph,before);
});

const variableGraph=()=>{
 const g=chain();
 // b feeds Var-0 of a variables node; a feeds its Var-1 (renumbered after b goes).
 g.nodes.push({ref:ref('v'),type:'variables.column_union',label:'Переменные',position:{x:96,y:300},inputs:[],outputs:[],locked:false,
  variable_inputs:[{kind:'variables',port:0,native_index:0,port_guid:'pb'},{kind:'variables',port:1,native_index:1,port_guid:'pa'}],
  variable_outputs:[{kind:'variables',port:0,native_index:0,port_guid:'out'}],other_ports:['Input_Var-0','Input_Var-1','Output_Var-0']});
 g.variable_links=[{source:'b',output:0,target:'v',input:0,kind:'variables',source_port_guid:'sb',target_port_guid:'pb'},
  {source:'a',output:0,target:'v',input:1,kind:'variables',source_port_guid:'sa',target_port_guid:'pa'}];
 return g;
};
test('deleting a variable source tolerates only the native removal of its own downstream input',()=>{
 const before=variableGraph(),effect={kind:'delete_node',parameters:{ref:ref('b')},before};
 const narrowed=()=>{const g=structuredClone(remove(before,'b'));g.variable_links=[{...before.variable_links[1],input:0}];
  Object.assign(g.nodes.find(n=>n.ref.node_id==='v'),{variable_inputs:[{kind:'variables',port:0,native_index:0,port_guid:'pa'}],other_ports:['Input_Var-0','Output_Var-0']});return g;};
 assert.ok(verifyNodeTargetEffect(effect,narrowed()),'native narrowing and renumbering');
 const kept=structuredClone(remove(before,'b'));kept.variable_links=[before.variable_links[1]];
 assert.ok(verifyNodeTargetEffect(effect,kept),'port retained without its link');
 for(const [name,change] of Object.entries({
  foreign_port_dropped:g=>{g.nodes.find(n=>n.ref.node_id==='v').variable_inputs=[];},
  surviving_link_lost:g=>{g.variable_links=[];},
  surviving_link_rebound:g=>{g.variable_links[0].target_port_guid='other';},
  outputs_changed:g=>{g.nodes.find(n=>n.ref.node_id==='v').variable_outputs=[];},
  tabular_changed:g=>{g.nodes.find(n=>n.ref.node_id==='v').inputs=[0];},
 })){const g=narrowed();change(g);assert.equal(verifyNodeTargetEffect(effect,g),null,name);}
 // Without native port GUIDs the narrowing cannot be bound.
 const unbound=structuredClone(before);delete unbound.variable_links[0].target_port_guid;
 assert.equal(verifyNodeTargetEffect({...effect,before:unbound},narrowed()),null);
});

test('deletion contract rejects foreign workflow, inputs and unknown fields before observation',()=>{
 for(const r of [{...request(),target:{kind:'delete',ref:{...ref('b'),workflow_id:'other'}}},{...request(),inputs:[{source:ref('a'),output:0,input:0}]},
  {...request(),variable_inputs:[]},{...request(),target:{kind:'delete',ref:ref('b'),type:'transform.filter_data'}}])
  assert.throws(()=>validateNodeTargetRequest(r));
 assert.equal(validateNodeTargetRequest(request('b',{label:'Фильтр'})).target.label,'Фильтр');
});

test('an unverified deletion stays ambiguous and is never repeated',async()=>{
 const f=fixture();f.adapter.mutate=async effect=>{f.calls.push(effect.kind);f.graph=remove(remove(f.graph,'b'),'d');return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};};
 const result=await f.run();assert.equal(result.status,'AMBIGUOUS');assert.match(result.error,/reconciliation/);
 assert.equal(result.pending,'delete:graph:0');assert.deepEqual(f.calls,['delete_node']);
});

// Native gesture: select exactly the node cell, toolbar Delete, confirm.
function page({selected=true,alreadySelected=false,text='Удалить выделенный узел?',locked=false,extraEdges=0,
 toolbarHidden=false,toolbarMoves=false,toolbarCovered=false,toolbarDisabled=false,toolbarForeign=false,graphFocused=true,graphFocusable=false,editDuringConfirmation=false,advanceClock=()=>{},box='msgbox'}={}) {
 let graph=chain(),selection=alreadySelected?['b']:[],clicks=[],dialog=false,looks=0;
 const value={graph:()=>graph,clicks,
  evaluate:async(fn,arg)=>{
   const source=fn.toString();
   if(arg?.epoch)return;
   if(source.includes('Native node body hit unavailable')){
    if(locked)throw Error('Exact unlocked node to delete required');
    if(arg.known+extraEdges!==arg.known)throw Error('Node to delete has a connection Dock cannot verify ('+(arg.known+extraEdges)+' native, '+arg.known+' recognized); nothing was deleted');
    assert.equal(arg.known,2);
    if(selection.length===1&&selection[0]===arg.id){
     if(source.includes('g.getSelectionCells()'))return null;
     throw Error('Native node body hit unavailable');
    }
    return {x:200,y:120};}
   if(source.includes('getSelectionCells'))return selection.length===1&&selection[0]===arg&&graph.nodes.some(n=>n.ref.node_id===arg);
   throw Error('Unexpected evaluate '+source.slice(0,80));
  },
  locator:selector=>{
   const isBox=/msgbox(?:-\d+)?;|data-tid\^="msgbox"/.test(selector),removeButton=selector.includes('btnRemoveSelected'),canvas=selector.includes('cmpDiagram');
   return {locator:child=>value.locator(child),count:async()=>!isBox||dialog?1:0,
    isVisible:async()=>removeButton?!((toolbarHidden||toolbarMoves&&++looks>2)&&selection.length===1):!isBox||dialog,getAttribute:async k=>k==='data-tid'?box+';cnt;cnt;cmp':null,isEnabled:async()=>true,
    evaluate:async(fn,arg)=>{
     if(canvas){const element={ownerDocument:{}};element.ownerDocument.activeElement=graphFocused?element:null;return fn(element);}
     if(removeButton&&arg){
      const toolbar={},ownerDocument={querySelectorAll:selector=>selector.includes('MF;TF-1;ModelForm;tlbModel')?[toolbar]:[]};
      return fn({ownerDocument,parentElement:{closest:()=>toolbarForeign?null:toolbar},matches:selector=>selector.startsWith('a.')||toolbarDisabled,
       getAttribute:()=> 'Удалить выбранное... (Delete)',getBoundingClientRect:()=>({width:0,height:0})},arg);
     }
     if(removeButton&&toolbarCovered)throw Error('Target is covered');
     return {x:10,y:10};
    },waitFor:async()=>{},textContent:async()=>text,
    focus:async()=>{assert.ok(canvas);if(graphFocusable)graphFocused=true;},
    press:async key=>{assert.ok(canvas);assert.equal(key,'Delete');clicks.push('diagram:Delete');dialog=true;},
    click:async()=>{clicks.push(selector);if(removeButton){
      dialog=true;
      if(editDuringConfirmation){graph.nodes.find(n=>n.ref.node_id==='b').label='Edited by hand';selection=[];}
     }if(/msgbox(?:-\d+)?;tlb;/.test(selector))dialog=false;if(selector.includes(box+';tlb;yes'))graph=remove(graph,'b');}};
  },
  mouse:{click:async()=>{clicks.push('body');if(selected)selection=['b'];},move:async()=>{}},
  keyboard:{press:async()=>{}},waitForTimeout:async ms=>advanceClock(ms),
 };
 return value;
}
const gesture=async options=>{
 const p=page(options),before=chain();
 const task={effect:{id:'delete:graph:0',kind:'delete_node',parameters:{ref:ref('b')},before},deadline:Date.now()+(options?.budget??20000),
  request:{document_id:'doc',workflow_ref:workflow}};
 const strip=g=>JSON.stringify({...g,nodes:g.nodes.map(({dom_epoch,...n})=>n)});
 const receipt=await mutateGraph(p,task,async()=>structuredClone(p.graph()),null,null,null,async()=>({fully_visible:true}),(a,b)=>strip(a)===strip(b));
 return {receipt,clicks:p.clicks,graph:p.graph(),before};
};
test('native deletion selects the owned node body and confirms once',async()=>{
 const {receipt,clicks,graph,before}=await gesture();
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);assert.equal(receipt.cleanup_complete,true);
 assert.deepEqual(clicks,['body','[data-tid="MF;TF-1;ModelForm;btnRemoveSelected"]','[data-tid="msgbox;tlb;yes"]']);
 assert.equal(receipt.deletion.confirmation_text,'Удалить выделенный узел?');
 assert.ok(verifyNodeTargetEffect({kind:'delete_node',parameters:{ref:ref('b')},before},graph));
});
test('native deletion cancels its open confirmation when the user edits the selected node',async()=>{
 const {receipt,clicks,graph}=await gesture({editDuringConfirmation:true});
 assert.equal(receipt.status,'AMBIGUOUS');
 assert.equal(receipt.cleanup_complete,true);
 assert.equal(receipt.error_code,undefined);assert.equal(receipt.deletion_unconfirmed,true);
 assert.equal(clicks.at(-1),'[data-tid="msgbox;tlb;no"]');
 assert.ok(!clicks.includes('[data-tid="msgbox;tlb;yes"]'));
 assert.equal(graph.nodes.find(node=>node.ref.node_id==='b').label,'Edited by hand');
});
test('native deletion does not re-click an already selected node whose body hit is unavailable',async()=>{
 const {receipt,clicks,graph,before}=await gesture({alreadySelected:true});
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);
 assert.deepEqual(clicks,['[data-tid="MF;TF-1;ModelForm;btnRemoveSelected"]','[data-tid="msgbox;tlb;yes"]']);
 assert.ok(verifyNodeTargetEffect({kind:'delete_node',parameters:{ref:ref('b')},before},graph));
});
test('hidden owned delete command uses Delete on the focused diagram and confirms once',async()=>{
 const {receipt,clicks,graph,before}=await gesture({toolbarHidden:true,budget:1500});
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);
 assert.deepEqual(clicks,['body','diagram:Delete','[data-tid="msgbox;tlb;yes"]']);
 assert.equal(receipt.deletion.confirmation_text,'Удалить выделенный узел?');
 assert.ok(verifyNodeTargetEffect({kind:'delete_node',parameters:{ref:ref('b')},before},graph));
});
test('a toolbar redrawn after the selection only changes how the node is deleted',async()=>{
 const {receipt,clicks}=await gesture({toolbarMoves:true});
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);assert.equal(receipt.deletion_unconfirmed,undefined);
 assert.deepEqual(clicks,['body','diagram:Delete','[data-tid="msgbox;tlb;yes"]']);
});
// Live 25.12.2026, window 1280x800: the node that has just run stays selected, so nothing clicks the diagram, and the focus
// is elsewhere. The button is in the toolbar overflow, and the deletion was refused though nothing stood in its way.
test('a node that is already selected gets the focus of its diagram before the Delete key',async()=>{
 const {receipt,clicks,graph,before}=await gesture({alreadySelected:true,toolbarHidden:true,graphFocused:false,graphFocusable:true,budget:1500});
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);
 assert.deepEqual(clicks,['diagram:Delete','[data-tid="msgbox;tlb;yes"]']);
 assert.ok(verifyNodeTargetEffect({kind:'delete_node',parameters:{ref:ref('b')},before},graph));
});
for(const fault of [{toolbarCovered:true},{toolbarHidden:true,toolbarDisabled:true},
 {toolbarHidden:true,toolbarForeign:true},{toolbarHidden:true,graphFocused:false}])test('native deletion refuses unreachable command '+JSON.stringify(fault),async context=>{
 context.mock.timers.enable({apis:['Date']});
 const {receipt,clicks,graph}=await gesture({...fault,alreadySelected:true,advanceClock:ms=>context.mock.timers.tick(ms)});
 assert.equal(receipt.status,'NOT_APPLIED');assert.equal(receipt.effect_possible,false);
 assert.match(receipt.error,/single_node_delete_toolbar_reachable/);assert.deepEqual(clicks,[]);assert.equal(graph.nodes.length,4);
});
test('native deletion never presses Delete without the exact single-node selection',async()=>{
 const {receipt,clicks}=await gesture({selected:false});
 // A selection click alone is no graph effect: the refusal is NOT_APPLIED.
 assert.equal(receipt.status,'NOT_APPLIED');assert.equal(receipt.effect_possible,false);assert.match(receipt.error,/owned_node_selection/);
 assert.deepEqual(clicks,['body']);
});
for(const text of ['Сохранить изменения?','Не удалось удалить узел','Связанные узлы будут удалены. Удалить?','Удалить выделенные узлы?'])
 test('a foreign confirmation is cancelled without deleting: '+text,async()=>{
 const {receipt,clicks,graph}=await gesture({text});
 // Cancel on an unchanged graph proves the deletion was never dispatched.
 assert.equal(receipt.status,'NOT_APPLIED');assert.equal(receipt.effect_possible,false);assert.equal(receipt.cleanup_complete,true);
 assert.match(receipt.error,/confirmation unavailable/);assert.ok(clicks.includes('[data-tid="msgbox;tlb;no"]'));
 assert.ok(!clicks.includes('[data-tid="msgbox;tlb;yes"]'));assert.equal(graph.nodes.length,4);
});
for(const alreadySelected of [false,true])test('an unrecognized native connection is refused before any click: already selected='+alreadySelected,async()=>{
 const {receipt,clicks,graph}=await gesture({alreadySelected,extraEdges:1});
 assert.equal(receipt.status,'NOT_APPLIED');assert.equal(receipt.effect_possible,false);
 assert.match(receipt.error,/connection Dock cannot verify \(3 native, 2 recognized\)/);assert.deepEqual(clicks,[]);assert.equal(graph.nodes.length,4);
});
test('a locked node is refused before the selection click',async()=>{
 const {receipt,clicks}=await gesture({locked:true});
 assert.equal(receipt.status,'NOT_APPLIED');assert.equal(receipt.effect_possible,false);assert.deepEqual(clicks,[]);
});

// Public tool: running node operations refuse without touching the graph.
function runtime(initial=chain(),protectOperation){
 let graph=initial;const calls=[];
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:()=>false,reconcile:async()=>({verified:false}),
  mutate:async effect=>{calls.push(effect.kind);graph=remove(graph,effect.parameters.ref.node_id);return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};}};
 const value=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,execute:async()=>{throw Error('Unexpected public transport');},
  onRecord:async e=>e,nodeTargetAdapterFactory:()=>adapter,protectOperation,
  nodeApplyHandlers:new Map([['imports.text',{revision:'1',modes:['delimited'],validate:()=>{},configure:async()=>{}}]]),
  nodeApplyDriverFactory:()=>({})});
 return {runtime:value,calls,adapter,set:v=>{graph=v;},get graph(){return graph;}};
}
const args={operation_id:'del-1',document_id:'doc',workflow_ref:workflow,node:ref('b'),label:'Фильтр'};
for(const outcome of ['success','refused','failure','interrupt'])test('protected delete shows the warning: '+outcome,async()=>{
 let layer;
 const origin='http://loginom.test';
 const document={createElement(){return {style:{},setAttribute(){},remove(){layer=undefined;},
  attachShadow(){return {append:label=>{this.label=label;}};}};},
  getElementById:id=>layer?.id===id?layer:undefined,documentElement:{append:node=>{layer=node;}}};
 const page=Object.assign(new EventEmitter(),{isClosed:()=>false,url:()=>origin,
  evaluate:async (fn,input)=>runInNewContext(`(${fn})(input)`,{document,location:{origin},input})});
 const protectedOperation=createProtectedOperation(page,origin);
 const f=runtime(chain(),protectedOperation.begin);
 const controller=new AbortController();
 const updates=[];
 const entered=Promise.withResolvers(),release=Promise.withResolvers(),mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  entered.resolve();await release.promise;
  controller.signal.throwIfAborted();
  if(outcome==='failure')throw Error('fixture failure');
  if(outcome==='refused')return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
  return mutate(effect);
 };
 const pending=dispatchNodeApi(f.runtime,'dock_node_delete',args,{signal:controller.signal});
 await entered.promise;
 const unsubscribe=protectedOperation.subscribe(update=>updates.push(update));
 const active=protectedOperation.snapshot();
 assert.equal(active.active,true);assert.equal(active.operationId,args.operation_id);
 assert.equal(layer.label.textContent,'Агент работает в окне Loginom — не меняйте схему до конца шага');
 assert.equal(layer.inert,true);assert.match(layer.style.cssText,/pointer-events:none/);
 if(outcome==='interrupt')controller.abort();
 assert.equal(protectedOperation.snapshot().active,true);
 release.resolve();
 const result=await pending;
 const unresolved=['failure','interrupt'].includes(outcome);
 assert.equal(result.outcome.status,outcome==='success'?'SUCCEEDED':unresolved?'AMBIGUOUS':'NOT_APPLIED');
 if(unresolved){
  assert.deepEqual(updates,[active]);
  assert.equal(protectedOperation.snapshot().active,true);
  assert.ok(layer);
  layer=undefined;
  page.emit('domcontentloaded');
  assert.ok(layer);
 }else{
  assert.deepEqual(updates,[active,{...active,active:false}]);
  assert.equal(layer,undefined);
  page.emit('domcontentloaded');
  assert.equal(layer,undefined);
 }
 unsubscribe();
});
test('a stalled browser renderer does not block the protected gesture or its cleanup', {timeout:3000}, async()=>{
 const evaluations=[];
 const page=Object.assign(new EventEmitter(),{evaluate:(_fn,input)=>{
  evaluations.push(input);
  return new Promise(()=>{});
 }});
 const protectedOperation=createProtectedOperation(page,'https://loginom.test');
 const f=runtime(chain(),protectedOperation.begin);
 const result=await dispatchNodeApi(f.runtime,'dock_node_delete',args);
 assert.equal(result.outcome.status,'SUCCEEDED');
 assert.equal(protectedOperation.snapshot()?.active,false);
 assert.equal(evaluations.length,2);
 assert.equal(evaluations[0].id,evaluations[1].id);
 const next=await dispatchNodeApi(f.runtime,'dock_node_delete',{...args,operation_id:'next-delete'});
 assert.equal(next.outcome.status,'NOT_APPLIED');
});
test('dock_node_delete deletes through the public tool and reports a user-v1 receipt',async()=>{
 const f=runtime();assert.ok(f.runtime.tools.some(t=>t.name==='dock_node_delete'));
 const result=await dispatchNodeApi(f.runtime,'dock_node_delete',args);
 assert.equal(result.state,'settled');assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(result.outcome.action_key,'node.delete');assert.equal(result.outcome.output.deleted_node.label,'Фильтр');
 assert.deepEqual(f.calls,['delete_node']);
 const reply=JSON.parse(nodeResultReply(result,{userProfile:true,tool:'dock_node_delete'}).content[0].text);
 assert.equal(reply.status,'SUCCEEDED');assert.equal(reply.output.status,'deleted');assert.equal(reply.package_saved,false);
 assert.match(reply.limitations[0],/Deleted node "Фильтр".*2 own link.*package.save_checkpoint/);
 const again=await dispatchNodeApi(f.runtime,'dock_node_delete',args);
 assert.equal(again.outcome.status,'SUCCEEDED');assert.deepEqual(f.calls,['delete_node']);
 await assert.rejects(dispatchNodeApi(f.runtime,'dock_node_delete',{...args,node:{...args.node,workflow_id:'other'}}),/another workflow/);
 await assert.rejects(dispatchNodeApi(f.runtime,'dock_node_delete',{...args,type:'x'}),/unknown|Invalid|additional/i);
});
test('dock_node_delete refuses honestly while a node operation runs',async()=>{
 const f=runtime();let release;
 const running=f.runtime.startNodeApply({operation_id:'slow',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
  target:{kind:'new',type:'imports.text'},inputs:[],mode:'delimited',parameters:{},mappings:[],finish:'execute',
  read:{ports:[0],sample_rows:1,require_exact_numbers:false},budgets:{configure_ms:1000,execute_ms:1000,total_ms:1000}});
 assert.equal(running.state,'running');
 const result=await dispatchNodeApi(f.runtime,'dock_node_delete',{...args,operation_id:'del-busy'});
 assert.equal(result.outcome.status,'NOT_APPLIED');assert.equal(result.outcome.effect_possible,false);
 assert.equal(result.outcome.error.code,'NODE_OPERATION_RUNNING');assert.match(result.outcome.error.message,/slow.*not attempted/);
 assert.deepEqual(f.calls,[]);assert.equal(f.graph.nodes.length,4);
 const reply=JSON.parse(nodeResultReply(result,{userProfile:true,tool:'dock_node_delete'}).content[0].text);
 assert.equal(reply.next_step.tool,'dock_node_wait');assert.match(reply.limitations[0],/Nothing was deleted/);
 release=f.runtime.closeNodeOperations?.();await release;
});
test('dock_node_delete is a compact additive model tool',()=>{
 const tool=userNodeTool(nodeApiTools.find(t=>t.name==='dock_node_delete'));
 assert.deepEqual(tool.inputSchema.required,['operation_id','document_id','workflow_ref','node']);
 assert.match(tool.description,/explicitly asks/);assert.match(tool.description,/JavaScript/);
 assert.deepEqual(tool.inputSchema.properties.workflow_ref.required,['workflow_id']);
 assert.deepEqual(Object.keys(tool.inputSchema.properties.workflow_ref.properties),['workflow_id']);
 assert.ok(Buffer.byteLength(JSON.stringify({name:tool.name,description:tool.description,inputSchema:tool.inputSchema}))<=2400);
});
test('user-v1 deletion expands the compact workflow issued by preparation',async()=>{
 const bindings=createUserWorkflowBindings(),compact={...args,workflow_ref:{workflow_id:'wf'}};
 assert.throws(()=>bindings.expandGraphChange(compact),/UNKNOWN_PREPARED_WORKFLOW.*Nothing was changed/);
 bindings.remember({document_id:'doc',workflow_ref:workflow});
 const expanded=bindings.expandGraphChange(compact);assert.deepEqual(expanded.workflow_ref,workflow);
 const f=runtime(),result=await dispatchNodeApi(f.runtime,'dock_node_delete',expanded);
 assert.equal(result.outcome.status,'SUCCEEDED');assert.deepEqual(f.calls,['delete_node']);
});

// LAB-1904 ab-1904-g/h r5,r6: the replaced REST's connection reference stayed (×2).
for(const shared of [false,true])test('deleting a REST names its connection reference only when it is unused: shared='+shared,async()=>{
 const tid=to=>'MF;TF-1;Graph;Подключение|Output_Connection-0|'+to+'|Input_Connection-0';
 const g=chain();g.nodes[1].type='integration.rest_request';g.nodes[1].label='REST';
 g.nodes.push({ref:ref('conn'),type:'bg-vendor-icon-restclientconnection',label:'↶Httpbin requests',position:{x:96,y:300},inputs:[],outputs:[],locked:false,dom_epoch:30});
 g.rest_connection_links=[{tid:tid('b'),source:'conn',target:'b',output:'connection:0',input:'connection:0'}];g.foreign_links=[tid('b')];
 if(shared){g.nodes.push({ref:ref('rest2'),type:'integration.rest_request',label:'REST 2',position:{x:300,y:300},inputs:[0],outputs:[0,1],locked:false,dom_epoch:31});
  g.rest_connection_links.push({tid:tid('rest2'),source:'conn',target:'rest2',output:'connection:0',input:'connection:0'});g.foreign_links.push(tid('rest2'));}
 const f=runtime(g),mutate=async effect=>{f.calls.push(effect.kind);const id=effect.parameters.ref.node_id,cur=f.graph;
  const gone=(cur.rest_connection_links??[]).filter(e=>e.source===id||e.target===id).map(e=>e.tid);
  f.set({...remove(cur,id),rest_connection_links:(cur.rest_connection_links??[]).filter(e=>!gone.includes(e.tid)),foreign_links:cur.foreign_links.filter(t=>!gone.includes(t))});
  return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};};
 f.adapter.mutate=mutate;
 const result=await dispatchNodeApi(f.runtime,'dock_node_delete',{...args,label:'REST'});
 assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify(result));assert.match(result.outcome.output.warnings[0],/3 own link/);
 const warnings=result.outcome.output.warnings.join(' ');
 if(shared)assert.doesNotMatch(warnings,/connection reference/);
 else assert.match(warnings,/connection reference "↶Httpbin requests" \(conn\) is now unused by any REST.*dock_node_delete \(NodeRef only, no label\)/);
});

// D48b: after a native error box the shared question box is numbered (msgbox-1); its own yes/no are numbered with it.
test('D48b numbered msgbox-1 node deletion confirms once with its own Yes',async()=>{
 const {receipt,clicks,graph,before}=await gesture({box:'msgbox-1'});
 assert.equal(receipt.status,'SUCCEEDED',receipt.error);
 assert.deepEqual(clicks,['body','[data-tid="MF;TF-1;ModelForm;btnRemoveSelected"]','[data-tid="msgbox-1;tlb;yes"]']);
 assert.ok(verifyNodeTargetEffect({kind:'delete_node',parameters:{ref:ref('b')},before},graph));
});
test('D48b numbered msgbox-1 confirmation is cancelled with its own No when the node is edited',async()=>{
 const {receipt,clicks}=await gesture({box:'msgbox-1',editDuringConfirmation:true});
 assert.equal(receipt.status,'AMBIGUOUS');assert.equal(clicks.at(-1),'[data-tid="msgbox-1;tlb;no"]');assert.ok(!clicks.some(c=>c.includes('tlb;yes')));
});
for(const text of ['Сохранить изменения?','Удалить выделенные узлы?'])
 test('D48b a foreign numbered msgbox-1 confirmation is cancelled without deleting: '+text,async()=>{
 const {receipt,clicks,graph}=await gesture({box:'msgbox-1',text});
 assert.equal(receipt.status,'NOT_APPLIED');assert.match(receipt.error,/confirmation unavailable/);
 assert.ok(clicks.includes('[data-tid="msgbox-1;tlb;no"]'));assert.ok(!clicks.some(c=>c.includes('tlb;yes')));assert.equal(graph.nodes.length,4);
});

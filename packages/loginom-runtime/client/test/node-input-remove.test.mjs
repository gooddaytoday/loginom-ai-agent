import test from 'node:test';
import assert from 'node:assert/strict';
import {prepareNodeTarget} from '../lib/node-target.mjs';
import {validateNodeTargetRequest} from '../lib/node-contracts.mjs';
import {nodeApiTools,dispatchNodeApi} from '../lib/node-api.mjs';
import {applyNode,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createUserWorkflowBindings,userNodeTool} from '../lib/user-workflow.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';
import {createActionRuntime} from '../lib/executor.mjs';

// beta-stabilize 1a (owner 15.12): on explicit user request disconnect one
// existing table link without replacing it; both nodes and their settings stay.
const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'scenario',label:'Scenario'}]};
const removedEdge={source:'grouping',output:0,target:'sorting',input:0};
const graphOf=()=>({complete:true,interaction_ready:true,document_id:'doc',workflow_ref,dom_epoch:1,foreign_links:[],nodes:[
 {ref:ref('import'),type:'imports.text',label:'Import',inputs:[],outputs:[0],locked:false},
 {ref:ref('calc'),type:'transform.calculator',label:'Calculator',inputs:[0],outputs:[0],locked:false},
 {ref:ref('grouping'),type:'transform.group_data',label:'По регионам',inputs:[0],outputs:[0],locked:false},
 {ref:ref('sorting'),type:'transform.sorting',label:'Рейтинг регионов',inputs:[0],outputs:[0],locked:false},
],links:[{source:'import',output:0,target:'calc',input:0},{source:'calc',output:0,target:'grouping',input:0},{...removedEdge}]});
const targetRequest=()=>({document_id:'doc',workflow_ref,target:{kind:'existing',type:'transform.sorting',ref:ref('sorting')},inputs:[],
 remove_inputs:[{source:ref('grouping'),output:0,input:0}]});
const applyRequest=()=>({operation_id:'unlink',contract_revision:'1.0.0',...targetRequest(),mode:'keys',parameters:{},mappings:[],finish:'done',
 read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const removeFrom=(graph,effect,calls)=>{
 calls.push(effect.kind);
 if(effect.kind==='remove_link')graph.links=graph.links.filter(e=>!same(e,effect.parameters.edge));
 return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
};
function fixture(){
 const graph=graphOf(),request=targetRequest(),calls=[],events=[],operation={id:'unlink',deadline:Date.now()+10000};
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:()=>true,reconcile:async()=>({verified:false}),
  mutate:async effect=>removeFrom(graph,effect,calls)};
 return {graph,request,calls,events,adapter,operation,
  run:()=>prepareNodeTarget({request,operation,adapter,record:async e=>{events.push(structuredClone(e));return e;}})};
}

test('model schema admits remove_inputs and the compact envelope keeps it without defaults',async()=>{
 const calls=[],runtime={tools:nodeApiTools,startNodeApply:(...args)=>{calls.push(args[0]);return {operation_id:'unlink',state:'running'};}};
 await dispatchNodeApi(runtime,'dock_node_apply',applyRequest());
 assert.deepEqual(calls[0].remove_inputs,applyRequest().remove_inputs);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...applyRequest(),remove_inputs:[{source:ref('grouping'),output:0,input:0,kind:'variables'}]}));
 const tool=userNodeTool(nodeApiTools.find(t=>t.name==='dock_node_apply')),bindings=createUserWorkflowBindings();
 const {budgets,read,mappings,...compact}={...applyRequest(),workflow_ref:{workflow_id:'wf'}};
 validateActionParameters(tool.inputSchema,compact);
 assert.match(tool.inputSchema.properties.remove_inputs.description,/user request, card choice or agreed plan/);
 bindings.remember({document_id:'doc',workflow_ref});
 assert.deepEqual(bindings.expandNode(compact).remove_inputs,compact.remove_inputs);
 const {remove_inputs,...plain}=compact;
 assert.equal(Object.hasOwn(bindings.expandNode(plain),'remove_inputs'),false);
});

test('one named table link is removed; nodes and other links stay and the receipt names it',async()=>{
 const f=fixture(),before=structuredClone(f.graph),result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['remove_link']);
 assert.deepEqual(f.graph.nodes,before.nodes);
 assert.deepEqual(f.graph.links,before.links.slice(0,2));
 assert.deepEqual(result.removed_links,[removedEdge]);
 assert.deepEqual(result.links,[]);
 const effects=f.events.filter(e=>e.phase==='node_target_effect_prepared').map(e=>e.effect);
 assert.deepEqual(effects.map(e=>[e.kind,e.parameters.edge]),[['remove_link',removedEdge]]);
 assert.equal((await f.run()).replayed,true);assert.deepEqual(f.calls,['remove_link']);
});

for(const [name,edit,message] of [
 ['absent link',f=>{f.graph.links.pop();},/no table link/],
 ['link from another source',f=>{f.graph.links[2]={...removedEdge,source:'calc'};},/fed by calc output 0/],
 ['link from another output',f=>{f.request.remove_inputs[0].output=1;f.graph.nodes[2].outputs=[0,1];},/fed by grouping output 0/],
 ['two links into the same input',f=>{f.graph.links.push({source:'calc',output:0,target:'sorting',input:0});},/ambiguous/],
])test('removal refuses before any effect: '+name,async()=>{
 const f=fixture();edit(f);const before=structuredClone(f.graph),result=await f.run();
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.partial_effect,false);assert.equal(result.cleanup_complete,true);
 assert.match(result.error,/^LINK_REMOVAL_REFUSED: /);assert.match(result.error,message);assert.match(result.error,/nothing was changed/);
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);
});

test('an uncertain removal stays pending, is never repeated and reconciles read-only',async()=>{
 const f=fixture();
 f.adapter.mutate=async effect=>{removeFrom(f.graph,effect,f.calls);throw Error('lost reply');};
 assert.equal((await f.run()).status,'AMBIGUOUS');
 assert.equal((await f.run()).status,'AMBIGUOUS');
 assert.deepEqual(f.calls,['remove_link']);assert.ok(f.operation.targetPhase.pending);
 f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true,receipt:{status:'SUCCEEDED',cleanup_complete:true}});
 const result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(f.calls,['remove_link']);
 assert.deepEqual(result.removed_links,[removedEdge]);
});

test('an unrelated graph change around the removal remains ambiguous',async()=>{
 const f=fixture();
 f.adapter.mutate=async effect=>{const receipt=removeFrom(f.graph,effect,f.calls);f.graph.nodes[0].label='changed';return receipt;};
 assert.equal((await f.run()).status,'AMBIGUOUS');assert.deepEqual(f.calls,['remove_link']);
});

test('a removal request on an existing node passes target validation',()=>{
 assert.equal(validateNodeTargetRequest(targetRequest()).remove_inputs.length,1);
});
for(const [name,edit,message] of [
 ['a new target',r=>{r.target={kind:'new',type:'transform.sorting'};},/remove_inputs requires an existing target/],
 ['a variable link',r=>{r.remove_inputs[0].kind='variables';},/Invalid node contract object/],
 ['an input the type lacks',r=>{r.remove_inputs[0].input=1;},/Target tabular input does not exist/],
 ['a foreign workflow',r=>{r.remove_inputs[0].source.workflow_id='foreign';},/another workflow/],
 ['a self-link',r=>{r.remove_inputs[0].source=ref('sorting');},/Self-link/],
 ['two removals of one input',r=>{r.remove_inputs.push({source:ref('calc'),output:0,input:0});},/More than one removal/],
 ['a link requested on the same input',r=>{r.inputs=[{source:ref('calc'),output:0,input:0,replace_existing:true}];},/replace_existing/],
 ['a tree input',r=>{r.target={kind:'existing',type:'trees.to_table',ref:ref('sorting')};},/only table links/],
])test('removal request validation refuses '+name,()=>{
 const r=targetRequest();edit(r);assert.throws(()=>validateNodeTargetRequest(r),message);
});

// Type rules such as Union tables or Calculator expressions do not apply: nothing is configured.
const handlers=()=>new Map([['transform.sorting',{revision:'1',modes:['keys'],validate:()=>{throw Error('type parameters must not be validated');},
 configure:async()=>{throw Error('configure must not run');}}]]);
for(const [name,edit] of [
 ['execute',r=>{r.finish='execute';r.read.ports=[0];}],
 ['settings',r=>{r.parameters={keys:[{field:{kind:'input_field',name:'Region'},direction:'ASC',case_sensitive:false}]};}],
 ['a replacement',r=>{r.target.type='transform.union_data';r.mode='append_all';r.inputs=[{source:ref('calc'),output:0,input:1,replace_existing:true}];}],
 ['mappings',r=>{r.mappings=[{direction:'output',port:0,changes:[{source:{kind:'configured_field',name:'A'},name:'B'}]}];}],
])test('removal is a graph-only edit and refuses '+name+' in the same request',()=>{
 const r=applyRequest();edit(r);
 const all=handlers();all.set('transform.union_data',{...all.get('transform.sorting'),modes:['append_all']});
 assert.throws(()=>validateNodeApplyRequest(r,all),/remove_inputs/);
});

test('graph-only removal skips the node wizard and delivers removed_links',async()=>{
 const calls=[],records=[],ok=(name,value={})=>async()=>{calls.push(name);return {verified:true,cleanup_complete:true,effect_possible:false,...value};};
 const drivers={verifySource:ok('source'),prepareTarget:ok('target',{effect_possible:true,node:ref('sorting'),
  target:{status:'SUCCEEDED',removed_links:[{...removedEdge,native_link_guid:'link-guid'}]}}),
  mapPorts:ok('mapping'),openWizard:ok('open'),finish:ok('finish'),waitExecution:ok('execute'),readOutput:ok('read'),verifyContinuation:async()=>true};
 const result=await applyNode({request:applyRequest(),operation:{id:'unlink'},handlers:handlers(),drivers,
  record:async e=>{records.push(e);return structuredClone(e);},now:()=>1});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(calls,['source','target']);
 assert.deepEqual(result.removed_links,[removedEdge]);
 assert.equal(result.configuration.status,'not_requested');
 const reply=compactNodeResult({operation_id:'unlink',state:'settled',outcome:{status:result.status,output:result}});
 assert.deepEqual(reply.removed_links,[removedEdge]);
 const {nodeApplyResultSchema}=await import('../lib/node-result-schema.mjs');
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {userResultSchema}=await import('../lib/user-results.mjs');
 const validator=new AjvJsonSchemaValidator();
 for(const [schema,value] of [[nodeApplyResultSchema,result],[userResultSchema,reply]]){
  const validation=validator.getValidator(schema)(value);assert.equal(validation.valid,true,validation.errorMessage);
 }
});

function runtimeFixture({lose=false}={}){
 const graph=graphOf(),calls=[];
 const workflowReceipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref};
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:()=>true,verifyWorkflow:async()=>structuredClone(workflowReceipt),
  reconcile:async()=>({verified:true,cleanup_complete:true,receipt:{status:'SUCCEEDED',cleanup_complete:true}}),
  mutate:async effect=>{const receipt=removeFrom(graph,effect,calls);if(lose){lose=false;throw Error('lost graph reply after removal');}return receipt;}};
 // Type drivers carry source preflights and the wizard; a graph-only removal never builds them.
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},execute:async()=>{throw Error('Unexpected public transport');},
  nodeTargetAdapterFactory:()=>adapter,nodeApplyHandlers:handlers(),nodeApplyDriverFactory:()=>{throw Error('type drivers must not be built');},onRecord:async e=>e});
 return {graph,calls,runtime,adapter};
}

test('runtime removes the named link and keeps the rest of the scenario',async()=>{
 const f=runtimeFixture(),before=structuredClone(f.graph),result=await f.runtime.runNodeApply(applyRequest());
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(f.calls,['remove_link']);
 assert.deepEqual(f.graph.nodes,before.nodes);assert.deepEqual(f.graph.links,before.links.slice(0,2));
 assert.deepEqual(result.output.removed_links,[removedEdge]);
});

test('runtime refuses an absent link as NOT_APPLIED with a corrective next step and no wizard',async()=>{
 const f=runtimeFixture();f.graph.links.pop();const before=structuredClone(f.graph);
 const result=await f.runtime.runNodeApply(applyRequest());
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);
 assert.equal(result.error.code,'LINK_REMOVAL_REFUSED');assert.match(result.error.message,/no table link/);
 assert.equal(result.output.next_step.tool,'dock_node_apply');assert.match(result.output.next_step.instruction,/dock_workspace_observe.*NEW operation_id/);
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);
 const {nodeApplyResultSchema}=await import('../lib/node-result-schema.mjs');
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const validation=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema)(result.output);
 assert.equal(validation.valid,true,validation.errorMessage);
});

test('runtime retries a refused removal with a NEW operation_id and succeeds',async()=>{
 const f=runtimeFixture(),wrong=applyRequest();wrong.operation_id='unlink-wrong';wrong.remove_inputs[0].source=ref('calc');
 const refused=await f.runtime.runNodeApply(wrong);
 assert.equal(refused.status,'NOT_APPLIED');assert.match(refused.error.message,/fed by grouping output 0/);assert.deepEqual(f.calls,[]);
 f.runtime.assertPreparationAllowed();
 const result=await f.runtime.runNodeApply(applyRequest());
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.deepEqual(f.calls,['remove_link']);
 assert.deepEqual(result.output.removed_links,[removedEdge]);
});

test('runtime keeps a lost removal reply pending, then inspects and resumes it without a second removal',async()=>{
 const f=runtimeFixture({lose:true});
 const paused=await f.runtime.runNodeApply(applyRequest());
 assert.equal(paused.status,'AMBIGUOUS');assert.equal(paused.output.pending_phase,'target');
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
 await assert.rejects(f.runtime.runNodeApply({...applyRequest(),operation_id:'other'}),/pending/);
 const inspected=await f.runtime.inspect({operationId:'unlink'});
 assert.equal(inspected.output.internal_resume_available,true,JSON.stringify(inspected.output));
 const resumed=await f.runtime.runNodeApply(applyRequest(),{resume:true});
 assert.equal(resumed.status,'SUCCEEDED',JSON.stringify(resumed.error));
 assert.deepEqual(resumed.output.removed_links,[removedEdge]);
 assert.deepEqual(f.calls,['remove_link']);assert.deepEqual(f.graph.links,graphOf().links.slice(0,2));
 f.runtime.assertPreparationAllowed();
});

test('runtime can abandon an inspected lost removal without repeating it',async()=>{
 const f=runtimeFixture({lose:true});
 await f.runtime.startNodeApply(applyRequest());
 assert.equal((await f.runtime.waitNodeApply('unlink',{timeoutMs:1000})).outcome.status,'AMBIGUOUS');
 const inspected=await f.runtime.inspect({operationId:'unlink'});
 const released=await f.runtime.recover('unlink',{strategy:'abandon_operation',recoveryOperationId:'release'});
 assert.equal(released.status,'SUCCEEDED',JSON.stringify({options:inspected.output.recovery_options,error:released.error,output:released.output}));
 assert.deepEqual(f.calls,['remove_link']);
 f.runtime.assertPreparationAllowed();
});

// Stand 1a on lab-3 (17e0197e3a): the real Sorting handler has a separate output wizard, so both removals ended
// NOT_APPLIED «Separate output wizard requires a graph finish driver» although no wizard is ever opened.
test('runtime removes a link into a node whose type has a separate output wizard',async()=>{
 const f=runtimeFixture(),sorting=handlers().get('transform.sorting');
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},execute:async()=>{throw Error('Unexpected public transport');},
  nodeTargetAdapterFactory:()=>f.adapter,nodeApplyHandlers:new Map([['transform.sorting',{...sorting,output_wizard:'separate'}]]),
  nodeApplyDriverFactory:()=>{throw Error('type drivers must not be built');},onRecord:async e=>e});
 const result=await runtime.runNodeApply(applyRequest());
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(f.calls,['remove_link']);assert.deepEqual(result.output.removed_links,[removedEdge]);
});

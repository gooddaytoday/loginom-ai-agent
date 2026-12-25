import test from 'node:test';
import assert from 'node:assert/strict';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {nodeApiTools,dispatchNodeApi} from '../lib/node-api.mjs';
import {createUserWorkflowBindings,userNodeTool} from '../lib/user-workflow.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';

// Owner decision node-rename-graph: a new caption of an existing node is typed on the graph. Nothing is configured,
// so neither the type's parameter rules nor its drivers and source preflights apply.
const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'scenario',label:'Scenario'}]};
const {nodeApplyHandlers}=createCandidateNodeSupport({targetOrigin:'http://loginom.invalid',targetBuild:'7.4.2'});
const rename=type=>({operation_id:'rename',contract_revision:'1.0.0',document_id:'doc',workflow_ref,
 target:{kind:'existing',type,ref:ref('node'),label:'Новая подпись'},inputs:[],mode:nodeApplyHandlers.get(type).modes[0],parameters:{},mappings:[],
 finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
const types=Object.keys(NODE_TYPES).filter(type=>nodeApplyHandlers.has(type));

test('a caption-only rename passes admission for every registered node type',()=>{
 assert.deepEqual(types.length,nodeApplyHandlers.size);
 const refused=types.filter(type=>{try{validateNodeApplyRequest(rename(type),nodeApplyHandlers,{fresh:true});return false;}catch{return true;}});
 assert.deepEqual(refused,[]);
});

test('a caption-only rename needs no card of its type, any other change of the node still does',()=>{
 const bindings=createUserWorkflowBindings();
 for(const type of types){
  assert.equal(bindings.checkNodeDescription(rename(type)),null,type);
  for(const change of [r=>{r.finish='execute';},r=>{r.parameters={x:1};},r=>{r.inputs=[{source:ref('source'),output:0,input:0}];},r=>{r.target.kind='new';},r=>{delete r.target.label;}]){
   const request=rename(type);change(request);
   assert.equal(bindings.checkNodeDescription(request)?.error.code,'NODE_TYPE_NOT_DESCRIBED',type+change);
  }
 }
});

test('a caption with a forbidden character is refused by a text that names those characters',()=>{
 const {inputSchema}=userNodeTool(nodeApiTools.find(tool=>tool.name==='dock_node_apply'));
 for(const character of [';','|','<','>','"',"'",'\\'])
  assert.throws(()=>validateActionParameters(inputSchema.properties.target.properties.label,'Крупные'+character+' сверху','parameters.target.label'),
   /parameters\.target\.label: string does not match the required pattern\..*No ; \| < >, single\/double quotes, backslash/);
});

// Types whose own rules refuse empty parameters: any other change still has to satisfy them.
const strict=['transform.calculator','transform.reform_columns','transform.union_data','imports.text','imports.excel','integration.soap_request',
 'control.loop','control.condition','control.supernode_output','variables.user','preprocessing.binning','preprocessing.coarse_classes',
 'datamining.log_regression','datamining.lin_regression','research.duplicates'];
for(const [name,change] of [
 ['a link',r=>{r.inputs=[{source:ref('source'),output:0,input:0}];}],
 ['a mapping',r=>{r.mappings=[{direction:'output',port:0,changes:[{source:{kind:'configured_field',name:'A'},name:'B'}]}];}],
 ['a position',r=>{r.target.position={x:320,y:120};}],
 ['execute',r=>{r.finish='execute';}],
 ['no caption',r=>{delete r.target.label;}],
])test('empty parameters with '+name+' are still refused',()=>{
 // Valid without a change already: SOAP runs its unchanged node, the output boundary takes no parameters.
 const valid={execute:'integration.soap_request','no caption':'control.supernode_output'}[name];
 for(const type of strict.filter(type=>type!==valid)){
  const request=rename(type);change(request);
  assert.throws(()=>validateNodeApplyRequest(request,nodeApplyHandlers,{fresh:true}),undefined,type);
 }
});

function fixture(type,{locked=false}={}){
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref,dom_epoch:1,foreign_links:[],links:[],
  nodes:[{ref:ref('node'),type,label:'Старая подпись',position:{x:160,y:120},inputs:[0],outputs:[0],locked}]};
 const calls=[];
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:()=>true,reconcile:async()=>({verified:false}),
  verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref}),
  mutate:async effect=>{
   calls.push(effect.kind);
   // The browser rename procedure refuses a locked node before its first gesture.
   if(graph.nodes[0].locked)return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:'Exact unlocked target node required'};
   graph.nodes[0].label=effect.parameters.label;return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
  }};
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},execute:async()=>{throw Error('Unexpected public transport');},
  nodeTargetAdapterFactory:()=>adapter,nodeApplyHandlers,nodeApplyDriverFactory:()=>{throw Error('type drivers must not be built');},onRecord:async e=>e});
 return {graph,calls,runtime};
}

test('runtime renames a node of every type on the graph without its drivers',async()=>{
 const failed=[];
 for(const type of types){
  const f=fixture(type),result=await f.runtime.runNodeApply(rename(type));
  if(result.status!=='SUCCEEDED'||f.graph.nodes[0].label!=='Новая подпись'||f.calls.join()!=='rename'
    ||result.output.configuration.status!=='not_requested')failed.push(type+': '+result.error?.message);
 }
 assert.deepEqual(failed,[]);
});

test('runtime refuses to rename a locked node before any effect',async()=>{
 const f=fixture('imports.text',{locked:true}),result=await f.runtime.runNodeApply(rename('imports.text'));
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.error));assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);
 assert.equal(result.error.code,'NODE_APPLY_STOPPED');
 assert.match(result.error.message,/Exact unlocked target node required/);assert.equal(f.graph.nodes[0].label,'Старая подпись');
});

// The same request on the model's way in: published compact schema, its expansion and the public dispatch.
test('the model-facing schema and dispatch admit empty parameters for a rename of every type',async()=>{
 const tool=userNodeTool(nodeApiTools.find(t=>t.name==='dock_node_apply')),bindings=createUserWorkflowBindings();
 bindings.remember({document_id:'doc',workflow_ref});
 for(const type of types){
  const {budgets,read,mappings,...compact}={...rename(type),workflow_ref:{workflow_id:'wf'}};
  validateActionParameters(tool.inputSchema,compact);
  const calls=[],runtime={tools:nodeApiTools,startNodeApply:args=>{calls.push(args);return {operation_id:'rename',state:'running'};}};
  await dispatchNodeApi(runtime,'dock_node_apply',bindings.expandNode(compact));
  validateNodeApplyRequest(calls[0],nodeApplyHandlers,{fresh:true});
 }
});

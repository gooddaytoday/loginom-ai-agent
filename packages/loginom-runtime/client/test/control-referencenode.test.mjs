import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {createTabularTransformNodeSupport} from '../lib/calculator-node.mjs';
import {createReferenceNodeSupport} from '../lib/control-referencenode-node.mjs';
import {referenceNodeParametersSchema,unchangedReferenceExecution,validateReferenceNodeParameters} from '../lib/control-referencenode-parameters.mjs';
import {makeReferenceGraphCode,makeReferenceSourceSelectionCode} from '../lib/control-referencenode-procedure.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createActionRuntime,withBrowserReceipt} from '../lib/executor.mjs';
import {dispatchNodeApi,nodeApplyInputSchema,validateNodeApplyEnvelope} from '../lib/node-api.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {alignReadSchema,buildNodeReadRequest,isUnchangedTextImportExecution,isUnchangedTransformExecution,NODE_READ_MODE} from '../lib/node-read-contract.mjs';
import {createNodeReadDrivers} from '../lib/node-read-driver.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';

const type='control.reference_node';
const ref=node_id=>({document_id:'d',workflow_id:'w',node_id});
const workflow_ref={workflow_id:'w',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
 navigation_path:[{tid:'root',label:'Сценарий'}]};
const request={operation_id:'ref',contract_revision:'1.0.0',document_id:'d',workflow_ref,
 target:{type,kind:'new'},mode:'local_table',parameters:{source_node:ref('source')},inputs:[],mappings:[],
 finish:'execute',read:{ports:[0],sample_rows:100,require_exact_numbers:true},
 budgets:{configure_ms:1000,execute_ms:1000,total_ms:3000}};
const existing={type,kind:'existing',ref:ref('reference')};

test('dock_node_apply registers local Reference Node for creation and saved execution',()=>{
 const {nodeApplyHandlers}=createCandidateNodeSupport({});
 assert.equal(NODE_TYPES[type]?.palette_group,'Управление');
 for(const args of [request,{...request,target:existing,parameters:{}}]){
  validateActionParameters(nodeApplyInputSchema,args);
  validateNodeApplyEnvelope(args);
  const {handler}=validateNodeApplyRequest(args,nodeApplyHandlers,{fresh:true});
  assert.equal(handler.modes[0],'local_table');
  assert.equal(handler.unchangedExecution(args),args.target.kind==='existing');
 }
 assert.throws(()=>validateNodeApplyEnvelope({...request,target:{...request.target,type:'transform.calculator'},mode:'expression'}),/source_node.*Reference Node/);
});

test('dock_node_read admits only output 0 bound to the completed Reference Node source',()=>{
 const {nodeApplyHandlers}=createCandidateNodeSupport({});
 const binding={source_node:ref('source'),source_port_guid:'source-port',reference_port_guid:'reference-port',
  source_became_active:true,input_port_count:0};
 const port={port:0,port_guid:binding.reference_port_guid,schema:[{index:0,name:'X',label:'X',type:'integer',data_kind:'column'}]};
 const source={parameters:{...request,target:{...request.target,label:'Reference'}},outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{
  node:existing.ref,cleanup_complete:true,execution:{status:'completed',execution_id:'execution'},
  output:{ports:[port],reference_source:binding},
 }}};
 const args={operation_id:'read-ref',source_operation_id:request.operation_id,execution:'execute'};
 const read=buildNodeReadRequest(args,source);
 validateNodeApplyRequest(read,nodeApplyHandlers);
 assert.deepEqual(read.target,existing);
 assert.deepEqual(read.read.ports,[0]);
 for(const change of [
  output=>delete output.reference_source,
  output=>{output.reference_source.source_node.workflow_id='other';},
  output=>{output.ports[0].port_guid='changed';},
 ]){
  const invalid=structuredClone(source);
  change(invalid.outcome.output.output);
  assert.throws(()=>buildNodeReadRequest(args,invalid),/verified Reference Node source and output port/);
 }
});

test('local Reference Node accepts a same-workflow source ID without input links',()=>{
 const handler=createReferenceNodeSupport({}).nodeApplyHandlers.get(type);
 const validate=args=>handler.validate(args.parameters,args.mode,args);
 assert.deepEqual(handler.modes,[request.mode]);
 assert.ok(handler.parameter_schema.properties.source_node);
 assert.doesNotThrow(()=>validate(request));
 assert.doesNotThrow(()=>validate({...request,target:existing,parameters:{}}));
 for(const [patch,message] of [
  [{parameters:{}},/source_node/],
  [{parameters:{source_node:'Расчёт'}},/source_node/],
  [{parameters:{source_node:{...ref('source'),workflow_id:'other'}}},/same workflow/],
  [{target:existing,parameters:{source_node:existing.ref}},/itself/],
  [{inputs:[{source:ref('source'),input:0,output:0}]},/no inputs/],
  [{variable_inputs:[{source:ref('source'),kind:'variables',input:0,output:0}]},/no inputs/],
  [{mappings:[{direction:'output',port:0,autosync:false}]},/inherited/],
  [{read:{...request.read,ports:[1]}},/port 0/],
 ])assert.throws(()=>validate({...request,...patch}),message);
});

test('rerunning a saved Reference Node refuses a replaced source port before Execute',async()=>{
 const previous={source_node:ref('source'),source_port_guid:'original',reference_port_guid:'reference-port'};
 const operation={parameters:{...request,target:existing,parameters:{}}};
 let calls=0;
 const driver=createCandidateNodeSupport({targetOrigin:'https://test.invalid',targetBuild:'7.4.2'}).nodeApplyDriverFactory({
  operation,now:Date.now,
  nodeHistory:()=>[{outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{node:existing.ref,
   configuration:{readback:{kind:'control_reference_node',...previous}}}}}],
  execute:async()=>{
   assert.equal(++calls,1,'no execution browser call after the source port is replaced');
   return {verified:true,reference:{...previous,source_port_guid:'replaced'}};
  },
 });
 assert.equal((await driver.verifySource({},{})).source_kind,'unchanged_existing_reference_node');
 await assert.rejects(driver.finishGraph('execute',{node:existing.ref,document_id:request.document_id,
  workflow_ref,deadline:Date.now()+1000}),/saved source or port differs from the earlier verified result/);
 assert.equal(calls,1);
});

async function referenceBrowser(t){
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,
  chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 const origin='http://reference.test',prefix=workflow_ref.prefix,root=prefix+';WizrdMCF';
 const workflow={...workflow_ref,navigation_path:[{tid:prefix+';cnrNaviMode;b.s_scenario',label:'Сценарий'}]};
 await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html>
 <div class="x-tab-active" id="tab" data-tid="${workflow.tab_tid}">Сценарий</div>
 <div data-tid="${workflow.navigation_path[0].tid}">Сценарий</div>
 <div id="wizard" data-tid="${root}">
  <div id="grid" data-tid="${root};ReferenceNodeComponentWizard;pnlNodesTree">
   <div id="other"><button data-tid="Расчёт;TreeCheckbox">Расчёт</button></div>
   <div id="source"><button data-tid="Расчёт;TreeCheckbox">Расчёт</button></div>
  </div>
 </div>
 <div id="canvas" data-tid="${prefix};ModelForm;cmpDiagram" hidden>
  ${['source','other','reference'].map(id=>`<div data-tid="${prefix};Graph;${id}">${id}
    <span data-tid="${prefix};Graph;${id};Output_Data-0"><img></span></div>`).join('')}
 </div>`}));
 await page.goto(origin);
 await page.evaluate(({origin,prefix})=>{
  class PackageTreeNode{ReadOnly=false;}
  class WorkFlowTreeNode{}
  class ModelNodeTreeNode{}
  class WizardTreeNode{}
  class WizardModelComponentForm{}
  class ReferenceNodeComponentWizard{}
  class ModelForm{}
  const pack=new PackageTreeNode(),workflow=new WorkFlowTreeNode(),module={ParentNode:pack,FWorkflowNode:workflow};
  workflow.ParentNode=module;
  const byId=id=>document.getElementById(id);
  const nodes=Object.fromEntries(['source','other','reference'].map(id=>[id,Object.assign(new ModelNodeTreeNode(),{
   FGuid:id,FModelNode:{},ParentNode:workflow,
  })]));
  workflow.FSubNodes={FItems:Object.values(nodes)};
  const wizard=Object.assign(new WizardModelComponentForm(),{FView:{el:{dom:byId('wizard')}},FModelNode:nodes.reference.FModelNode,
   FWizardItems:{FItems:[{FWizard:new ReferenceNodeComponentWizard()}]}});
  const editor=Object.assign(new WizardTreeNode(),{ParentNode:nodes.reference});
  const controller={Node:{data:{node:editor}},FController:wizard};
  const card={Controller:controller};
  const rows=['other','source'].map(id=>({id,data:{text:'Расчёт',modelNode:nodes[id].FModelNode,checked:id==='other'}}));
  const grid={el:{dom:byId('grid')},
   getStore:()=>({getRoot:()=>({childNodes:[{data:{text:'Текущий модуль'},childNodes:rows}]})}),
   getView:()=>({getNode:row=>byId(row.id),getRecord:dom=>rows.find(row=>row.id===dom.id)}),
   getChecked:()=>rows.filter(row=>row.data.checked)};
  globalThis.Ext={getCmp:id=>id==='grid'?grid:null};
  const engine={ReferencedNode:nodes.other.FModelNode};
  nodes.reference.FModelNode.Component={Engine:engine};
  globalThis.safeCast=value=>value;
  globalThis.bg={IBGReferenceNodeComponentEngine:{},app:{Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelNodeTreeNode,
   WizardTreeNode,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}}};
  globalThis.__loginomDockPreparationV1={id:'d',document,receipts:new Map([['prepare',{
   phase:'verified',workflowId:'w',tab:byId('tab'),packageNode:pack,nodeTargetWorkflowNode:workflow,
  }]])};
  globalThis.referenceClicks=[];
  for(const row of rows)byId(row.id).querySelector('button').onclick=()=>{
   globalThis.referenceClicks.push(row.id);
   for(const candidate of rows)candidate.data.checked=candidate===row;
  };
  globalThis.showReferenceWizard=()=>{
   byId('wizard').hidden=false;
   byId('canvas').hidden=true;
   controller.Node.data.node=editor;
   controller.FController=wizard;
  };
  globalThis.showSavedGraph=(source,active=true,replacedPort=false)=>{
   byId('wizard').hidden=true;
   byId('canvas').hidden=false;
   if(source===undefined)source=grid.getChecked()[0]?.id;
   engine.ReferencedNode=nodes[source]?.FModelNode;
   const native=Object.values(nodes).map(tree=>{
    const root=document.querySelector('[data-tid="'+prefix+';Graph;'+tree.FGuid+'"]');
    const n={FGuid:tree.FGuid,data:tree.FModelNode,FCell:{dom:root},
     FIconCls:tree.FGuid==='reference'?'bg-vendor-icon-referencenode':'bg-vendor-icon-calcdata'};
    const port=root.querySelector('span');
    port.innerHTML='<svg><image href="'+origin+'/output_table_'+(active?'active':'inactive')+'.svg"></image></svg>';
    const portGuid=tree.FGuid+'-port'+(replacedPort&&tree.FGuid===source?'-replaced':'');
    n.FPorts=[{FCollection:[{FType:1,FSubType:1,FGuid:portGuid,parent:n,FCell:{parent:n.FCell,dom:port}}]}];
    return n;
   });
   controller.Node.data.node=workflow;
   controller.FController=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:native},
    FmxGraph:{container:byId('canvas'),view:{getState:cell=>({shape:{node:cell.dom}})}}}});
  };
 },{origin,prefix});
 const binding={document_id:'d',workflow_ref:workflow,node:existing.ref};
 return {page,origin,root,binding};
}

test('wizard selects the native Calculator behind a duplicate caption, then the graph detects a different saved source',async t=>{
 const {page,origin,binding}=await referenceBrowser(t);
 const options={origin,build:'7.4.2',source_node:ref('source'),source_port_guid:'source-port',deadline:Date.now()+10000};
 const selected=await Function('return '+makeReferenceSourceSelectionCode(binding,options))()(page);
 assert.equal(selected.status,'SUCCEEDED',selected.error);
 assert.deepEqual(selected.source_node,ref('source'));
 assert.deepEqual(await page.evaluate(()=>globalThis.referenceClicks),['source']);
 const read=Function('return '+makeReferenceGraphCode({...binding,...options}))();
 await page.evaluate(()=>globalThis.showSavedGraph('source'));
 const {reference}=await read(page);
 assert.deepEqual(reference,{source_node:ref('source'),source_port_guid:'source-port',source_active:true,
  reference_port_guid:'reference-port',reference_active:true,input_port_count:0});
 for(const source of ['other',null]){
  await page.evaluate(id=>globalThis.showSavedGraph(id),source);
  await assert.rejects(read(page),/saved reference points to another node/);
 }
});

test('dock_node_apply verifies the committed source ports before one Reference Node Execute per request',async t=>{
 const {page,origin,root,binding}=await referenceBrowser(t);
 const config={targetOrigin:origin,targetBuild:'7.4.2'};
 const source=ref('source'),node=existing.ref,executions=[],settings=[];
 const committed=(active=false,sourceId,replacedPort=false)=>page.evaluate(
  ({sourceId,active,replacedPort})=>globalThis.showSavedGraph(sourceId,active,replacedPort),{sourceId,active,replacedPort});
 await committed(false,'other');
 const csv=async name=>{
  const file=new URL('../../../../docs/node-development/nodes/control-referencenode/acceptance/stage1/data/'+name,import.meta.url);
  return Number((await readFile(file,'utf8')).trim().split('\n')[1]);
 };
 let x=await csv('source.csv'),stage=null,replacePortOnDone=false;
 const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
 const need=(ok,message)=>assert.ok(ok,message);
 const control=(s,key,verb)=>s.ui.elements.find(e=>e.tid===root+';'+key&&e.allowed_actions.includes(verb));
 const state=()=>({prepared_node_context:{...node,verified:true,surface:stage?'wizard':'graph'},
  wizard:stage?{status:'observed',stage,root_tid:root}:{status:'absent'},
  ui:{elements:[{tid:root+';btnNext',ref:'next',allowed_actions:['wizard_step']},
   {tid:root+';btnDone',ref:'done',allowed_actions:['finish_wizard']}]},
  node_processes:{verified:true},node_outputs:{verified:true}});
 // Keep the real apply lifecycle, graph reads and journaled source/port channel.
 // Emulate generic UI controls, process completion and output reading at the browser boundary.
 const browserDependencies={
  verified,need,requireValue:need,control,alignReadSchema,
  calculatorConfigurationReadback:undefined,calculatorParametersSchema:undefined,
  createNodeProcedure:options=>({
   ...createNodeProcedure(options),
   async observe({condition,ready}){
    const observed=state();
    assert.ok(ready(observed),condition);
    return observed;
   },
   async perform({resolve}){
    const action=resolve(state());
    if(action.verb==='wizard_step')stage='done';
    else {
     assert.equal(action.verb,'finish_wizard');
     settings.push(options.operation.id);
     stage=null;
     await committed(false,undefined,replacePortOnDone);
    }
   },
   async readOutputPort({port,execution}){
    assert.equal(port,0);
    assert.deepEqual(execution.node,node);
    return {output:{port,port_guid:'reference-port',fresh:true,sample_complete:true,row_count:1,sample_rows:1,
     schema:['X','Result'].map((name,index)=>({index,name,label:name,type:'integer',data_kind:'column'})),
     sample:[[x,x+10]]}};
   },
  }),
  async openPreparedWizard(){
   await page.evaluate(()=>globalThis.showReferenceWizard());
   stage='reference_node';
  },
  selectPreparedGraphNode:async()=>{},
  finishedImportSurface:()=>({}),
  createNodeExecutionProcedure:(_,owner)=>({
   prepare:async()=>{},
   waitCompleted:async()=>verified({status:'completed',owner_verified:true,node:owner,
    execution_id:executions.at(-1).id}),
  }),
  async finishConfiguredGraph(_channel,_driver,mode,owner){
   assert.equal(mode,'execute');
   executions.push({node:owner,id:'execution-'+(executions.length+1)});
   await committed(true);
   return verified({effect_possible:true,mode,settings_applied:true,execution_started:true,execution_id:executions.at(-1).id});
  },
  isUnchangedTextImportExecution,isUnchangedTransformExecution,
  structuredClone,withBrowserReceipt,
 };
 const inject=(fn,context)=>vm.runInNewContext('('+fn.toString()+')',context);
 const handlerSource=await readFile(new URL('../lib/control-referencenode-node.mjs',import.meta.url),'utf8');
 const referenceFactory=vm.runInNewContext(handlerSource.replace(/^import .*\n/gm,'')
  .replace('export function','function')+'\ncreateReferenceNodeSupport',{
  createTabularTransformNodeSupport:inject(createTabularTransformNodeSupport,browserDependencies),
  createNodeReadDrivers:inject(createNodeReadDrivers,browserDependencies),NODE_READ_MODE,structuredClone,
  referenceNodeParametersSchema,unchangedReferenceExecution,validateReferenceNodeParameters,alignReadSchema,makeReferenceGraphCode,
 });
 const graph={complete:true,interaction_ready:true,document_id:node.document_id,workflow_ref:binding.workflow_ref,
  nodes:[],links:[],foreign_links:[]};
 const support=referenceFactory(config);
 const handlers=createCandidateNodeSupport(config).nodeApplyHandlers;
 handlers.set(type,support.nodeApplyHandlers.get(type));
 const runtime=createActionRuntime({
  pinned:{actions:new Map(),selectors:new Map(),pins:{}},...config,allowCandidate:true,
  nodeApplyHandlers:handlers,nodeApplyDriverFactory:support.nodeApplyDriverFactory,onRecord:async event=>event,
  execute:code=>Function('return '+code)()(page),
  nodeTargetAdapterFactory:()=>({
   observe:async()=>structuredClone(graph),
   preflight:async()=>{},
   positionMatches:(actual,expected)=>JSON.stringify(actual.position)===JSON.stringify(expected),
   async mutate({kind,parameters}){
    assert.equal(kind,'create');
    graph.nodes.push({ref:node,type,label:parameters.label,position:parameters.position,inputs:[],outputs:[0]});
    return {status:'SUCCEEDED',cleanup_complete:true};
   },
  }),
 });
 const apply=async(operation_id,target,parameters)=>{
  const args={...request,workflow_ref:binding.workflow_ref,operation_id,target,parameters,
   budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
  await dispatchNodeApi(runtime,'dock_node_apply',args);
  return (await dispatchNodeApi(runtime,'dock_node_wait',{operation_id,timeout_ms:10000})).outcome;
 };
 const ports={source_node:source,source_port_guid:'source-port',reference_port_guid:'reference-port',input_port_count:0};
 for(const [operationId,target] of [['r01',{...request.target,position:{x:320,y:280}}],['reapply',existing]]){
  const outcome=await apply(operationId,target,{source_node:source});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));
  assert.deepEqual(outcome.output.output.ports[0].sample,[[1,11]]);
  for(const [key,value] of Object.entries(ports))assert.deepEqual(outcome.output.configuration.readback[key],value);
 }
 x=await csv('replace.csv');
 await committed();
 const updated=await apply('r02',existing,{});
 assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated.error));
 assert.deepEqual(updated.output.output.ports[0].sample,[[2,12]]);
 assert.deepEqual(updated.output.output.reference_source,{...ports,source_became_active:true});
 assert.deepEqual(settings,['r01','reapply']);
 replacePortOnDone=true;
 const refused=await apply('changed-port',existing,{source_node:source});
 assert.equal(refused.status,'AMBIGUOUS');
 assert.equal(refused.effect_possible,true);
 assert.equal(refused.output.pending_phase,'output_mapping');
 assert.match(refused.error.message,/source port changed while applying settings/);
 assert.deepEqual(settings,['r01','reapply','changed-port']);
 assert.deepEqual(executions.map(e=>e.node),[node,node,node]);
});

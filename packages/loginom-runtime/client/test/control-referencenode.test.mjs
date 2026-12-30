import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createReferenceNodeSupport} from '../lib/control-referencenode-node.mjs';
import {makeReferenceGraphCode,makeReferenceSourceSelectionCode} from '../lib/control-referencenode-procedure.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {nodeApplyInputSchema,validateNodeApplyEnvelope} from '../lib/node-api.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';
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

test('wizard selects the native Calculator behind a duplicate caption, then the graph detects a different saved source',async t=>{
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
  globalThis.showSavedGraph=source=>{
   byId('wizard').hidden=true;
   byId('canvas').hidden=false;
   engine.ReferencedNode=nodes[source].FModelNode;
   const native=Object.values(nodes).map(tree=>{
    const root=document.querySelector('[data-tid="'+prefix+';Graph;'+tree.FGuid+'"]');
    const n={FGuid:tree.FGuid,data:tree.FModelNode,FCell:{dom:root},
     FIconCls:tree.FGuid==='reference'?'bg-vendor-icon-referencenode':'bg-vendor-icon-calcdata'};
    const port=root.querySelector('span');
    port.innerHTML='<svg><image href="'+origin+'/output_table_active.svg"></image></svg>';
    n.FPorts=[{FCollection:[{FType:1,FSubType:1,FGuid:tree.FGuid+'-port',parent:n,FCell:{parent:n.FCell,dom:port}}]}];
    return n;
   });
   controller.Node.data.node=workflow;
   controller.FController=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:native},
    FmxGraph:{container:byId('canvas'),view:{getState:cell=>({shape:{node:cell.dom}})}}}});
  };
 },{origin,prefix});
 const binding={document_id:'d',workflow_ref:workflow,node:existing.ref};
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
 await page.evaluate(()=>globalThis.showSavedGraph('other'));
 await assert.rejects(read(page),/saved reference points to another node/);
});

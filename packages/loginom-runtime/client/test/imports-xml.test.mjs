import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';

import {proveXmlXsdLink} from '../lib/imports-xml-xsd.mjs';
import {createRedactor} from '../lib/redact.mjs';

const node={document_id:'document',workflow_id:'workflow',node_id:'xml-node'};
const workflow={workflow_id:'workflow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Draft',label:'Draft'}]};
const source=(name)=>({kind:'verified_delivery',artifact_id:name,upload_operation_id:name+'-upload'});
const request=()=>({operation_id:'apply',contract_revision:'1.0.0',document_id:node.document_id,workflow_ref:workflow,
 target:{kind:'existing',type:'imports.xml',ref:node},mode:'xsd',inputs:[],mappings:[],finish:'execute',
 parameters:{source:source('orders'),xml_import:{xsd:{source_node_id:'xsd-node',connection_id:'xsd-card',read_operation_id:'xsd-read',source:source('schema')},
  namespace:'urn:orders',root:'Order',fields:[{path:['Order','@id']},{path:['Order','Item','Id']}]}},
 read:{ports:[0],sample_rows:100,require_exact_numbers:true},budgets:{configure_ms:1000,execute_ms:1000,total_ms:2000}});
const config={targetOrigin:'https://example.test',targetBuild:'7.4.2'};

test('XML import admits configuration on an existing target with an explicit XSD source',()=>{
 const {nodeApplyHandlers}=createCandidateNodeSupport(config);
 const value=request();
 const {handler}=validateNodeApplyRequest(value,nodeApplyHandlers,{fresh:true});
 assert.deepEqual(handler.modes,['xsd']);
});

const sha256='a'.repeat(64);
function upload(name,ext) {
 const artifact_id=name,operation_id=name+'-upload',grant_id=name+'-grant',destination='/inputs/'+name+'.'+ext;
 const artifact={artifact_id,bytes:64,sha256,upload:{grant_id,destination}};
 const outcome={operation_id,status:'SUCCEEDED',action_key:'artifact.upload',cleanup_complete:true,output:{
  artifact_id,upload_grant_id:grant_id,destination,bytes:64,sha256,server_copy_verification:{
   status:'SUCCEEDED',upload_completion_verified:true,bytes_verified:true,verification_id:name+'-verify',destination,bytes:64,sha256,
  },
 }};
 return {operation_id,grant_id,document_id:node.document_id,destination,artifact,outcome,cleanup_confirmed:true};
}

function activeXsdState(connection_id) {
 return {active:true,identity_confirmed:true,connection_id,use_base_file_storage_icon:false,files:['/inputs/schema.xsd']};
}

function preparedDriver(value,overrides={}) {
 const uploads=[upload('orders','xml'),upload('schema','xsd')];
 return createCandidateNodeSupport(config).nodeApplyDriverFactory({
  now:Date.now,
  operation:{id:value.operation_id,parameters:value,nodeTargetAdapter:{observe:async()=>assert.fail('unexpected graph read')}},
  uploadHistory:()=>({complete:true,records:uploads.map((u,sequence)=>({...u,sequence}))}),
  xmlXsdCardRead:()=>({path:'/inputs/schema.xsd',owner:{}}),
  verifyXmlServerBytes:async()=>{},
  ...overrides,
 });
}

test('XML source admission needs both exact downloads and refuses cross-document or replaced copies',async()=>{
 const value=request();
 const verified=await preparedDriver(value).verifySource(value.parameters,{});
 assert.equal(verified.source.destination,'/inputs/orders.xml');
 assert.equal(verified.xsd_source.destination,'/inputs/schema.xsd');
 for(const change of [
  u=>{u.document_id='another-document';},
  u=>{u.artifact.upload.destination='/inputs/other/schema.xsd';},
  u=>{u.outcome.output.upload_grant_id='another-grant';},
  u=>{u.outcome.output.server_copy_verification.sha256='b'.repeat(64);},
  u=>{u.outcome.output.server_copy_verification.bytes=63;},
  u=>{delete u.outcome.output.server_copy_verification;},
 ]) {
  const xsd=upload('schema','xsd');change(xsd);
  const driver=preparedDriver(value,{uploadHistory:()=>({complete:true,records:[
   {...upload('orders','xml'),sequence:0},{...xsd,sequence:1},
  ]})});
  await assert.rejects(driver.verifySource(value.parameters,{}),{nodePhaseRefusal:{phase:'source',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}});
 }
});

test('XML preflight admits only the proven XSD edge and its native card binding',async()=>{
 const value=request(),xsd=value.parameters.xml_import.xsd;
 const edge={source:xsd.source_node_id,target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-2',
  source_port_guid:'xsd-output',target_port_guid:'xml-xsd-input',native_link_guid:'xsd-edge'};
 const graph={complete:true,document_id:node.document_id,workflow_ref:workflow,foreign_links:[],xsd_connection_link:edge,
  links:[],variable_links:[],rest_connection_links:[]};
 const context={deadline:Date.now()+1000,node};
 const preflight=async(snapshot,connectionId)=>{
  const driver=preparedDriver(value,{operation:{id:value.operation_id,parameters:value,
   nodeApply:{phases:[]},nodeTargetAdapter:{observe:async()=>snapshot}},
   execute:async code=>code.includes('async function readActiveXsdConnection(')?activeXsdState(connectionId):connectionId});
  await driver.verifySource(value.parameters,context);
  return driver.beforeTarget(context);
 };
 assert.equal((await preflight(graph,xsd.connection_id)).verified,true);
 for(const wrong of [
  {...graph,xsd_connection_link:undefined,foreign_links:['xsd-edge-tid']},
  {...graph,foreign_links:['unrelated-edge']},
  {...graph,xsd_connection_link:{...edge,source:'foreign-source'}},
  {...graph,xsd_connection_link:{...edge,input:'Input_Connection-0'}},
  {...graph,xsd_connection_link:{...edge,target_port_guid:''}},
 ]) await assert.rejects(preflight(wrong,xsd.connection_id),{nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}});
 await assert.rejects(preflight({...graph,document_id:'other'},xsd.connection_id),
  error=>/verify the existing XSD edge/.test(error.message)&&error.nodePhaseRefusal===undefined);
 await assert.rejects(preflight(graph,'foreign-card'),/card binding differs/);
});

async function applyXmlXsd({observe=graph=>graph,readCard=id=>id,workflowEffect=false}={}) {
 const value=request(),xsd=value.parameters.xml_import.xsd;
 const edge={source:xsd.source_node_id,target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-2',
  source_port_guid:'xsd-output',target_port_guid:'xml-xsd-input',native_link_guid:'xsd-edge'};
 const graph={complete:true,document_id:node.document_id,workflow_ref:workflow,foreign_links:[],xsd_connection_link:edge,
  nodes:[{ref:node,type:'imports.xml',inputs:[],outputs:[0]}],links:[],variable_links:[],rest_connection_links:[]};
 const workflowReceipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,document_id:node.document_id,workflow_ref:workflow};
 const reads=[],actions=[],events=[],controller=new AbortController();
 let graphReads=0,clock=Date.now();
 const support=createCandidateNodeSupport(config);
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  ...config,...support,now:()=>clock,
  nodeApplyDriverFactory:options=>support.nodeApplyDriverFactory({
   ...options,
   // Seed the source evidence needed to reach target on the public apply path.
   uploadHistory:()=>({complete:true,records:[upload('orders','xml'),upload('schema','xsd')]
    .map((record,sequence)=>({...record,sequence}))}),
   xmlXsdCardRead:()=>({path:'/inputs/schema.xsd',owner:{}}),
   verifyXmlServerBytes:async()=>{},
  }),
  onRecord:async event=>{
   if(event.phase==='node_phase_prepared'&&event.receipt.phase==='open')
    throw Error('fixture stops before opening the wizard');
   events.push(structuredClone(event));
   return structuredClone(event);
  },
  nodeTargetAdapterFactory:()=>({
   activateWorkflow:async()=>({...workflowReceipt,effect_possible:workflowEffect}),
   verifyWorkflow:async()=>({...workflowReceipt,effect_possible:false}),
   observe:async(_request,deadline)=>{
    reads.push('graph');
    return observe(graph,++graphReads,{
     abort:()=>controller.abort(Error('cancelled during graph observation')),
     expire:()=>{clock=deadline;},
    });
   },
   preflight:async()=>{actions.push('target_preflight');},
   mutate:async()=>{actions.push('mutate_target');assert.fail('unexpected target mutation');},
  }),
  execute:async code=>{
   if(code.includes('async function readLinkedCard(')){
    reads.push('card');
    return {status:'SUCCEEDED',output:{value:await readCard(xsd.connection_id)}};
   }
   if(code.includes('async function readActiveXsdConnection('))
    return {status:'SUCCEEDED',output:{value:activeXsdState(xsd.connection_id)}};
   actions.push('unexpected_browser_step');assert.fail('unexpected browser step');
  },
 });
 const outcome=await runtime.runNodeApply(value,{signal:controller.signal});
 return {outcome,events,reads,actions};
}

function targetOutcome(outcome) {
 return {phase:outcome.phase,status:outcome.status,pending:outcome.output.pending_phase,
  effect_possible:outcome.effect_possible,cleanup_complete:outcome.cleanup_complete};
}

const noEffectTarget={phase:'node_incomplete',status:'NOT_APPLIED',pending:null,effect_possible:false,cleanup_complete:true};
const uncertainTarget={phase:'target',status:'AMBIGUOUS',pending:'target',effect_possible:true,cleanup_complete:false};

for(const {name,reads,message,...scenario} of [
 {name:'the first graph reply is lost',observe:()=>{throw Error('lost graph reply');},
  reads:['graph'],message:/lost graph reply/},
 {name:'the native card reply is lost',readCard:()=>{throw Error('lost native card reply');},
  reads:['graph','card'],message:/lost native card reply/},
 {name:'the first graph is incomplete',observe:graph=>({...graph,complete:false,xsd_connection_link:undefined}),
  reads:['graph'],message:/verify the existing XSD edge/},
 {name:'the second graph is incomplete even with the same XSD edge',observe:(graph,n)=>n===2?{...graph,complete:false}:graph,
  reads:['graph','card','graph'],message:/edge or card binding differs/},
 {name:'the second graph reply is lost',observe:(graph,n)=>{if(n===2)throw Error('lost second graph reply');return graph;},
  reads:['graph','card','graph'],message:/lost second graph reply/},
 {name:'the card could not be confirmed',readCard:()=>null,
  reads:['graph','card'],message:/edge or card binding differs/},
 {name:'the signal is aborted during the second read',observe:(graph,n,{abort})=>{
   if(n===2)abort();
   return graph;
  },reads:['graph','card','graph'],message:/cancelled during graph observation/},
 {name:'the deadline is reached during the first read',observe:(graph,_n,{expire})=>{
   expire();
   return {...graph,xsd_connection_link:undefined};
  },reads:['graph'],message:/deadline elapsed/},
 {name:'workflow activation already had an effect',workflowEffect:true,readCard:()=> 'foreign-card',
  reads:['graph','card'],message:/edge or card binding differs/},
])test('XML xsd apply keeps target pending when '+name,async()=>{
 const result=await applyXmlXsd(scenario);
 assert.match(result.outcome.error.message,message);
 assert.deepEqual(result.reads,reads);
 assert.deepEqual(result.actions,[]);
 assert.deepEqual(targetOutcome(result.outcome),uncertainTarget);
 assert.equal(result.events.some(event=>event.phase==='node_phase_refused'),false);
});

for(const {name,reads,message,...scenario} of [
 {name:'the XSD edge is absent from the owned graph',observe:graph=>({...graph,xsd_connection_link:undefined}),
  reads:['graph'],message:/verify the existing XSD edge/},
 {name:'the native card is different',readCard:()=> 'foreign-card',
  reads:['graph','card'],message:/edge or card binding differs/},
 {name:'a foreign edge appears on the second graph read',
  observe:(graph,n)=>n===2?{...graph,foreign_links:['foreign-edge']}:graph,
  reads:['graph','card','graph'],message:/edge or card binding differs/},
])test('XML xsd apply settles a no-effect target refusal when '+name,async()=>{
 const result=await applyXmlXsd(scenario);
 assert.match(result.outcome.error.message,message);
 assert.deepEqual(result.reads,reads);
 assert.deepEqual(result.actions,[]);
 assert.deepEqual(targetOutcome(result.outcome),noEffectTarget);
 const refusal=result.events.find(event=>event.phase==='node_phase_refused')?.receipt;
 assert.equal(refusal?.phase,'target');
 assert.equal(refusal?.status,'NOT_APPLIED');
 assert.equal(refusal?.effect_possible,false);
 assert.equal(refusal?.cleanup_complete,true);
});

test('XML xsd apply verifies the existing target when both graph reads and the native card agree',async()=>{
 const {outcome,events,reads,actions}=await applyXmlXsd();
 assert.deepEqual(reads,['graph','card','graph','graph']);
 assert.deepEqual(actions,['target_preflight']);
 assert.equal(events.some(event=>event.phase==='node_phase_refused'),false);
 const target=events.find(event=>event.phase==='node_phase_completed'&&event.receipt.phase==='target')?.receipt;
 assert.equal(target?.status,'verified');
 assert.deepEqual(target?.value.node,node);
 assert.equal(target?.value.cleanup_complete,true);
 assert.equal(target?.effect_possible,false);
 assert.match(outcome.error.message,/fixture stops before opening the wizard/);
});

test('XML configuration flows through source, fields and mapping and verifies saved settings without editing',async()=>{
 const {inspectXmlWizard}=await import('../lib/imports-xml-procedure.mjs');
 const {xsd,...settings}=request().parameters.xml_import;
 const observed={...settings,composite_names:true,composite_labels:true,label_separator:'|',repeat_parents:true};
 const work=[];
 const channel={perform:async({resolve})=>{
  const action=resolve({wizard:{root_tid:'wizard'},ui:{elements:[{tid:'wizard;btnNext',allowed_actions:['wizard_step'],ref:'next'}]}});
  work.push(action.expected_stage);
 }};
 const step=async(stage,args)=>{
  work.push([stage,args.inspect]);
  return stage==='source'?{source_path:'/inputs/orders.xml'}:observed;
 };
 const expected={source_path:'/inputs/orders.xml',settings:observed};
 assert.deepEqual(await inspectXmlWizard(channel,step,settings,{sourcePath:expected.source_path}),expected);
 assert.deepEqual(work,[['source',false],'xml_import_fields',['fields',false],'output_mapping','done']);
 work.length=0;
 assert.deepEqual(await inspectXmlWizard(channel,step,observed,{sourcePath:expected.source_path,inspect:true}),expected);
 assert.deepEqual(work,[['source',true],'xml_import_fields',['fields',true]]);
 for(const patch of [{root:'Another'},{namespace:'urn:foreign'},{fields:[{path:['Order','Id']}]}])
  await assert.rejects(inspectXmlWizard(channel,async(stage,args)=>({...await step(stage,args),...patch}),settings,
   {sourcePath:expected.source_path,inspect:true}),/observed QName, leaf selection or options differ/);
});

function xmlReadSource() {
 const value=request(),source_operation_id=value.operation_id;
 const xml_xsd={connection_id:'xsd-card',source:'xsd-node',target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-2',
  source_port_guid:'xsd-output',target_port_guid:'xml-xsd-input',native_link_guid:'xsd-edge'};
 const schema=[{index:0,name:'Order_id',label:'Order|@id',type:'string',data_kind:'Дискретный'}];
 const source={parameters:{...value,mode:'read_existing_output',parameters:{xml_xsd}},outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{
  node,cleanup_complete:true,execution:{status:'completed',execution_id:'execution'},
  output:{ports:[{port:0,schema}]},
 }}};
 return {args:{operation_id:'read',source_operation_id},source,xml_xsd};
}

test('existing XML output reads retain the verified XSD edge and refuse a generic rerun',()=>{
 const {args,source,xml_xsd}=xmlReadSource();
 const read=buildNodeReadRequest(args,source);
 assert.deepEqual(read.parameters.xml_xsd,xml_xsd);
 const {nodeApplyHandlers}=createCandidateNodeSupport(config);
 assert.doesNotThrow(()=>validateNodeApplyRequest(read,nodeApplyHandlers,{fresh:true}));
 assert.throws(()=>buildNodeReadRequest({...args,execution:'execute'},source),/verified XML and XSD deliveries/);
});

async function refuseXmlOutputRead({observe=graph=>graph,workflowEffect=false,readCard}={}) {
 const {args,source,xml_xsd}=xmlReadSource();
 const {connection_id,...edge}=xml_xsd;
 const graph={complete:true,document_id:node.document_id,workflow_ref:workflow,foreign_links:[],xsd_connection_link:edge};
 const progress_state={verified:true,source:'native_progress_record',state:'completed'};
 const snapshot={verified:true,show_completed:true,inventory_complete:true,root_id:'root',
  node_context:{...node,verified:true,surface:'graph'},native_state:{active:true,running:false,locked:false},processes:[
   {process_id:'1',record_id:'group',parent_id:null,error:false,children_loaded:true,progress_state},
   {process_id:'1.1',record_id:'child',parent_id:'1',error:false,progress_state,
    owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}},
  ]};
 const workflowReceipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,document_id:node.document_id,workflow_ref:workflow};
 const reads=[],actions=[],events=[];
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  ...config,...createCandidateNodeSupport(config),
  onRecord:async event=>{events.push(structuredClone(event));return structuredClone(event);},
  nodeTargetAdapterFactory:()=>({
   activateWorkflow:async()=>{
    if(workflowEffect)actions.push('activate_workflow');
    return {...workflowReceipt,effect_possible:workflowEffect};
   },
   verifyWorkflow:async()=>({...workflowReceipt,effect_possible:false}),
   observe:async()=>{
    reads.push('graph');
    return observe(graph,reads.filter(read=>read==='graph').length);
   },
   mutate:async()=>{actions.push('mutate_target');assert.fail('unexpected target mutation');},
  }),
  execute:async code=>{
   if(code.includes('async function readNodeProcesses(')){
    reads.push('process');
    return {status:'SUCCEEDED',output:{value:snapshot}};
   }
   if(code.includes('async function readLinkedCard(')){
    reads.push('card');
    return {status:'SUCCEEDED',output:{value:await readCard(connection_id)}};
   }
   actions.push('unexpected_browser_step');assert.fail('unexpected browser step');
  },
 });
 const outcome=await runtime.runNodeApply(buildNodeReadRequest(args,source));
 return {outcome,events,reads,actions};
}

test('XML existing-output dispatch settles a refused edge on an observed owned graph',async()=>{
 const {outcome,events,reads,actions}=await refuseXmlOutputRead({
  observe:graph=>({...graph,xsd_connection_link:undefined,foreign_links:['xsd-edge']}),
 });
 assert.deepEqual(reads,['process','graph']);
 assert.deepEqual(actions,[]);
 assert.match(outcome.error.message,/verify the existing XSD edge/);
 assert.deepEqual({
  phase:outcome.phase,status:outcome.status,pending:outcome.output.pending_phase,
  effect_possible:outcome.effect_possible,cleanup_complete:outcome.cleanup_complete,
 },{phase:'node_incomplete',status:'NOT_APPLIED',pending:null,effect_possible:false,cleanup_complete:true});
 const refusal=events.find(event=>event.phase==='node_phase_refused')?.receipt;
 assert.equal(refusal?.phase,'target');
 assert.equal(refusal?.effect_possible,false);
 assert.equal(refusal?.cleanup_complete,true);
});

test('XML existing output in a fresh runtime requires current file permissions even with a matching edge',async()=>{
 const {outcome,reads,actions}=await refuseXmlOutputRead({readCard:id=>id});
 assert.match(outcome.error.message,/current XML\/XSD delivery required/);
 assert.equal(outcome.status,'NOT_APPLIED');
 assert.equal(outcome.cleanup_complete,true);
 assert.deepEqual(reads,['process','graph','card','graph','process']);
 assert.deepEqual(actions,[]);
});

for(const {name,readCard,observe,reads} of [
 {name:'a different native card',readCard:()=> 'foreign-card',reads:['process','graph','card']},
 {name:'a changed edge on the re-observed owned graph',readCard:id=>id,
  observe:(graph,attempt)=>attempt===1?graph:{...graph,xsd_connection_link:undefined},reads:['process','graph','card','graph']},
])test('XML existing-output dispatch settles a refusal for '+name,async()=>{
 const result=await refuseXmlOutputRead({readCard,observe});
 assert.deepEqual(result.reads,reads);
 assert.deepEqual(result.actions,[]);
 assert.match(result.outcome.error.message,/edge or card binding differs/);
 assert.equal(result.outcome.status,'NOT_APPLIED');
 assert.equal(result.outcome.effect_possible,false);
 assert.equal(result.outcome.cleanup_complete,true);
 assert.equal(result.outcome.output.pending_phase,null);
 assert.equal(result.events.find(event=>event.phase==='node_phase_refused')?.receipt.phase,'target');
});

for(const {name,options,reads,actions=[],error} of [
 {name:'a lost graph reply',options:{observe:()=>{throw Error('Graph reply lost');}},reads:['process','graph'],error:/Graph reply lost/},
 {name:'an incomplete graph observation',options:{observe:graph=>({...graph,complete:false})},
  reads:['process','graph'],error:/verify the existing XSD edge/},
 {name:'a lost card reply',options:{readCard:()=>{throw Error('Card reply lost');}},
  reads:['process','graph','card'],error:/Card reply lost/},
 {name:'an unverified card',options:{readCard:()=>null},reads:['process','graph','card'],error:/edge or card binding differs/},
 {name:'an earlier workflow activation',options:{workflowEffect:true,observe:graph=>({...graph,xsd_connection_link:undefined})},
  reads:['process','graph'],actions:['activate_workflow'],error:/verify the existing XSD edge/},
])test('XML existing-output dispatch keeps the target pending after '+name,async()=>{
 const result=await refuseXmlOutputRead(options);
 assert.deepEqual(result.reads,reads);
 assert.deepEqual(result.actions,actions);
 assert.match(result.outcome.error.message,error);
 assert.deepEqual({
  phase:result.outcome.phase,status:result.outcome.status,pending:result.outcome.output.pending_phase,
  effect_possible:result.outcome.effect_possible,cleanup_complete:result.outcome.cleanup_complete,
 },{phase:'target',status:'AMBIGUOUS',pending:'target',effect_possible:true,cleanup_complete:false});
 assert.ok(result.events.some(event=>event.phase==='node_phase_prepared'&&event.receipt.phase==='target'));
 assert.equal(result.events.some(event=>event.phase==='node_phase_refused'),false);
});

test('XSD graph witness must bind to the live reference card, including after a native read',async()=>{
 const value=request(),xsd=value.parameters.xml_import.xsd;
 const mkElement=tid=>({getAttribute:()=>tid,textContent:'Draft',classList:{contains:()=>true},
  getBoundingClientRect:()=>({width:10,height:10})});
 const tab=mkElement(workflow.tab_tid),crumb=mkElement(workflow.navigation_path[0].tid);
 const graphRoot=mkElement(workflow.prefix+';ModelForm;cmpDiagram'),targetDom=mkElement(workflow.prefix+';Graph;XML');
 graphRoot.contains=e=>e===targetDom;
 class PackageTreeNode {}
 class WorkFlowTreeNode {}
 class ModelForm {}
 const pkg=new PackageTreeNode(),wf=Object.assign(new WorkFlowTreeNode(),{ParentNode:pkg});
 const target={FGuid:node.node_id,FCell:{},FLocked:false};
 const reference={FGuid:xsd.source_node_id,FIconCls:'bg-vendor-icon-xsdfilesconnection'};
 const from={FGuid:'native-output',parent:reference},to={FGuid:'native-input',parent:target,FName:'XSDConnection'};
 const link={FGuid:'native-link',FSourcePort:from,FTargetPort:to};
 reference.FPorts=[{FCollection:[from]}];
 const diagram={FLinks:{FCollection:[link]},FNodes:{FCollection:[reference,target]},
  FmxGraph:{container:graphRoot,view:{getState:()=>({shape:{node:targetDom}})}}};
 const active={Controller:{FController:Object.assign(new ModelForm(),{FDiagram:diagram}),Node:{data:{node:wf}}}};
 const document={querySelectorAll:selector=>selector.startsWith('[data-tid^=')?[crumb]:
  [tab,graphRoot,targetDom].filter(e=>selector==='[data-tid='+JSON.stringify(e.getAttribute())+']')};
 const app={PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>active}}}}}};
 const sandbox=vm.createContext({document,bg:{app},getComputedStyle:()=>({visibility:'visible'}),
  __loginomDockPreparationV1:{document,id:node.document_id,receipts:new Map([['receipt',{
   phase:'verified',workflowId:workflow.workflow_id,tab,packageNode:pkg,nodeTargetWorkflowNode:wf,
  }]])}});
 const page={evaluate:(fn,args)=>vm.runInContext('('+fn.toString()+')('+JSON.stringify(args)+')',sandbox)};
 const edge={source:xsd.source_node_id,target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-2',
  source_port_guid:from.FGuid,target_port_guid:to.FGuid,native_link_guid:link.FGuid};
 const graph={complete:true,document_id:node.document_id,workflow_ref:workflow,foreign_links:[],xsd_connection_link:edge};
 const options={operation:{id:value.operation_id,parameters:value,nodeTargetAdapter:{observe:async()=>graph}},
  execute:code=>vm.runInContext('('+code+')',sandbox)(page)};
 const context={deadline:Date.now()+1000,node};
 const prove=()=>proveXmlXsdLink(options,context,xsd);
 reference.GetData=async()=>({SourceNode:{Guid:xsd.connection_id}});
 assert.deepEqual(await prove(),edge);
 from.FCell={id:'Output_Connection-0'};
 to.FCell={id:'Input_Connection-2'};
 const sourceCell=from.FCell.id,targetCell=to.FCell.id;
 delete to.FName;
 diagram.FValidatedConnectionsCache={FCache:{[sourceCell]:{[targetCell]:true}}};
 assert.deepEqual(await prove(),edge);
 to.FName='';
 assert.deepEqual(await prove(),edge);
 to.FName='WrongConnection';
 await assert.rejects(prove(),/card binding differs/);
 delete to.FName;
 for(const FCache of [{[sourceCell]:{[targetCell]:false}},{},
  {[sourceCell]:{'Input_Connection-1':true}},{[sourceCell]:{[targetCell]:Promise.resolve(true)}}]){
  diagram.FValidatedConnectionsCache={FCache};
  await assert.rejects(prove(),/card binding differs/);
 }
 to.FName='XSDConnection';
 reference.GetData=async()=>({SourceNode:{Guid:'other-card'}});
 await assert.rejects(prove(),/card binding differs/);
 reference.GetData=async()=>{
  link.FSourcePort={...from};
  return {SourceNode:{Guid:xsd.connection_id}};
 };
 await assert.rejects(prove(),/card binding differs/);
});

test('XML wizard step accepts null-prototype journal acknowledgements and still rejects mismatches',async()=>{
 const value=request(),xsd=value.parameters.xml_import.xsd;
 const redactor=createRedactor();
 const edge={source:xsd.source_node_id,target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-2',
  source_port_guid:'xsd-output',target_port_guid:'xml-xsd-input',native_link_guid:'xsd-edge'};
 const graph={complete:true,document_id:node.document_id,workflow_ref:workflow,foreign_links:[],xsd_connection_link:edge,
  links:[],variable_links:[],rest_connection_links:[]};
 const runCase=async tamper=>{
  const steps=[];
  const operation={id:value.operation_id,parameters:value,deadline:Date.now()+5000,
   nodeApply:{request:value,node,phases:[]},nodeTargetAdapter:{observe:async()=>graph}};
  const driver=preparedDriver(value,{
   operation,
   receiptOptions:(id,key,signature)=>({operation_id:id,action_key:key,signature}),
   onRecord:async event=>{
    const saved=redactor.redact(event,{preserveJsonText:true});
    steps.push(saved);
    if(tamper==='prepared'&&saved.phase==='node_step_prepared')saved.action.verb='tampered';
    if(tamper==='completed'&&saved.phase==='node_step_completed')saved.outcome.status='FAILED';
    return saved;
   },
   execute:async code=>{
    if(code.includes('async function readActiveXsdConnection('))return activeXsdState(xsd.connection_id);
    if(code.includes('async function readLinkedCard('))return xsd.connection_id;
    const id=code.match(/"operation_id":"([^"]+)"/)?.[1];
    const key=code.match(/"action_key":"([^"]+)"/)?.[1];
    if(key==='node.xml_import.source.internal')return {
     status:'SUCCEEDED',action_key:key,action_revision:'1',operation_id:id,phase:'source',
     effect_possible:false,cleanup_complete:true,output:{verified:true,effect_possible:false,cleanup_complete:true,
      value:{source_path:'/inputs/orders.xml'}},error:null,trace:[],
    };
    throw Error('stop-after-source');
   },
  });
  const ctx={document_id:node.document_id,workflow_ref:workflow,node,deadline:operation.deadline};
  await driver.verifySource(value.parameters,ctx);
  await driver.beforeTarget(ctx);
  await assert.rejects(driver.configureCalculator(ctx,value.parameters),
   tamper==='prepared'?/wizard step lacks durable preparation/
    :tamper==='completed'?/wizard step lacks durable result/
    :/stop-after-source/);
  return steps;
 };
 const ok=await runCase();
 const prepared=ok.find(e=>e.phase==='node_step_prepared');
 const completed=ok.find(e=>e.phase==='node_step_completed');
 assert.equal(Object.getPrototypeOf(prepared.action),null);
 assert.equal(Object.getPrototypeOf(completed.outcome),null);
 await runCase('prepared');
 await runCase('completed');
});

test('XML configuration rejects unsupported paths, bindings and output ports in admission',()=>{
 const {nodeApplyHandlers}=createCandidateNodeSupport(config);
 for(const change of [
  r=>{r.parameters.xml_import.fields.push(r.parameters.xml_import.fields[0]);},
  r=>{r.parameters.xml_import.fields[0]={path:['Order','@id','value']};},
  r=>{r.parameters.xml_import.strict_validation=true;},
  r=>{r.parameters.source={kind:'storage',server_source_ref:'unverified'};},
  r=>{r.parameters.xml_import.xsd.source=source('orders');r.read.ports=[1];},
  r=>{r.target={kind:'new',type:'imports.xml'};},
 ]) {
  const value=request();change(value);
  assert.throws(()=>validateNodeApplyRequest(value,nodeApplyHandlers,{fresh:true}));
 }
});

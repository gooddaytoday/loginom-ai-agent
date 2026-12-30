import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {isDeepStrictEqual} from 'node:util';
import {alignReadSchema,buildNodeReadRequest,isUnchangedTextImportExecution,isUnchangedTransformExecution,nodeReadHandler} from '../lib/node-read-contract.mjs';
import {releasePendingNode,NODE_RELEASE_BUDGET_MS} from '../lib/node-pending-release.mjs';
import {createNodeReadDrivers} from '../lib/node-read-driver.mjs';
import {existingOutputExecution} from '../lib/node-execution-evidence.mjs';
import {createTreeConversionNodeSupport} from '../lib/tree-conversion-node.mjs';
import {EXTRACT_XML_TYPE,requireExtractXmlPortPair} from '../lib/extract-xml-contract.mjs';
import {Page,runtime,build} from './support/executor-fixture.mjs';

const node={document_id:'doc',workflow_id:'wf',node_id:'sorting'};
const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:"path",label:"Scenario"}]};
const schema=[{index:0,name:'Region',label:'Регион',type:'string'}];
const source={parameters:{contract_revision:'1.0.0',target:{type:'transform.sorting'},workflow_ref:workflow},
 outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{node,cleanup_complete:true,execution:{status:'completed'},output:{ports:[{port:0,schema}]}}}};
const request=()=>buildNodeReadRequest({operation_id:'read-ru',source_operation_id:'rename-ru',execution:'execute'},source);
const refused={operation_id:'read-ru:n19',action_key:'ui.act',status:'NOT_APPLIED',phase:'preconditions',effect_possible:false,
 cleanup_complete:true,error:{code:'GRAPH_EXECUTION_CONTEXT_CHANGED'},trace:[{event:'ui_observation_started'}]};

const treeNode={...node,node_id:'table-tree'};
const treeNodes=[
 {path:'',name:'Root',label:'Root',type:'object',is_array:false},
 {path:'/items',name:'items',label:'items',type:'object',is_array:true},
 {path:'/items/When',name:'When',label:'When',type:'datetime',is_array:false,source_field:'OccurredAt'},
 {path:'/items/Value',name:'Value',label:'Value',type:'variant',is_array:false,source_field:'Payload'},
 {path:'/items/archive',name:'archive',label:'archive',type:'object',is_array:false},
 {path:'/items/archive/When',name:'When',label:'When',type:'datetime',is_array:false,source_field:'ArchivedAt'},
];
const treeSchema=treeNodes.map(({source_field,...field},index)=>({...field,index,
 parent:[null,0,1,1,1,4][index],children:[[1],[2,3,4],[],[],[5],[]][index],is_container:field.type==='object'}));

async function releasedTreeFixture({nativeNode=treeNode,nativeGroup='1',schema=treeSchema,browserRecovery=false}={}){
 const type='trees.from_table',calls=[];
 const ok=value=>({verified:true,cleanup_complete:true,...value});
 const releaseProof=async()=>ok({node_context:treeNode,cleanup:{}});
 const {nodeApplyHandlers}=createTreeConversionNodeSupport({},{table:true});
 const graph={complete:true,document_id:'doc',workflow_ref:workflow,
  nodes:[{ref:treeNode,type,label:'Tree',inputs:[0],outputs:[0]}],links:[],foreign_links:[]};
 const progress_state={verified:true,source:'native_progress_record',state:'completed'};
 const snapshot={verified:true,show_completed:true,inventory_complete:true,root_id:'root',
  node_context:{...nativeNode,verified:true,surface:'graph'},native_state:{active:true,running:false,locked:false},
  processes:[{process_id:nativeGroup,record_id:'group',parent_id:null,error:false,children_loaded:true,progress_state},
   {process_id:nativeGroup+'.1',record_id:'child',parent_id:nativeGroup,error:false,progress_state,
    owner:{verified:true,node_id:nativeNode.node_id,source:'native_process_model_identity'}}]};
 const output={port:0,port_guid:'tree-port',port_kind:'tree',fresh:true,execution_id:'doc:root:'+nativeGroup,
  freshness_basis:'completed_execution_port_source',sample_complete:true,tree:{complete:true,schema}};
 const f=runtime(new Page(),{nodeApplyHandlers,browserRecovery,onRecord:async event=>event,
  nodeTargetAdapterFactory:()=>({observe:async()=>structuredClone(graph),preflight:async()=>{},
   verifyWorkflow:async()=>ok({status:'SUCCEEDED',effect_possible:false,document_id:'doc',workflow_ref:workflow})}),
  nodeApplyDriverFactory:options=>{
   const {operation}=options;
   if(operation.parameters.mode==='manual_structure'){
    const executionId=operation.id==='tree-apply'?'doc:root:1':'doc:root:2';
    return {
     verifySource:async()=>ok({}),mapPorts:async()=>ok({}),openWizard:async()=>ok({}),
     configureCalculator:async()=>ok({configuration:{verified:true,inventory_complete:true,kind:'table_to_tree',node_context:treeNode,nodes:treeNodes},
      validation:{status:'accepted_by_loginom_next'}}),
     finish:async(mode)=>ok({mode,settings_applied:true,execution_started:false}),
     finishGraph:async(mode)=>{calls.push('execute');return ok({mode,settings_applied:true,execution_started:true,execution_id:executionId});},
     waitExecution:async()=>ok({status:'completed',execution_id:executionId}),
     readOutput:async()=>{calls.push('first-read');throw Error('The first tree read stopped');},
     verifyContinuation:async()=>false,
     releasePendingPhases:browserRecovery?[]:['read'],
     releasePending:releaseProof,
     recoveryReleasePending:releaseProof,
    };
   }
   const channel={readExistingProcesses:async()=>structuredClone(snapshot),readOutputPort:async({port,execution,requireExactNumbers})=>{
    calls.push('reread');assert.equal(port,0);assert.equal(execution.execution_id,output.execution_id);
    assert.equal(requireExactNumbers,true);
    return {output};
   }};
   const create=vm.runInNewContext('('+createNodeReadDrivers.toString()+')',{
    createNodeProcedure:()=>channel,existingOutputExecution,isDeepStrictEqual,
    createNodeExecutionProcedure:()=>({prepare:async()=>{calls.push('execute');throw Error('Unexpected Execute');}}),
    need:(value,message)=>{if(!value)throw Error(message);},verified:ok,
    alignReadSchema,isUnchangedTextImportExecution,isUnchangedTransformExecution,EXTRACT_XML_TYPE,requireExtractXmlPortPair,
   });
   return {...create(options,{}),releasePending:releaseProof};
  }});
 const request={operation_id:'tree-apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type,ref:treeNode},inputs:[],mode:'manual_structure',parameters:{},mappings:[],finish:'execute',
  read:{ports:[0],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 async function stopRead(operationId){
  f.startNodeApply({...request,operation_id:operationId});
  const stopped=await f.waitNodeApply(operationId,{timeoutMs:1000});
  assert.equal(stopped.outcome?.status,'AMBIGUOUS',JSON.stringify(stopped));
  assert.equal(stopped.outcome.output.pending_phase,'read');
  assert.equal(stopped.outcome.output.execution.status,'completed');
 }
 async function releaseInBrowser(operationId,reason){
  const basis=f.browserRecoveryBasis(operationId);
  assert.equal(basis.reason,reason);
  assert.equal((await f.browserRecoveryHandoff(operationId)).stopped,true);
  const verified=await f.verifyBrowserRecovery({operationId,step:basis.step,attested:{actions_performed:['Returned to the scenario graph']}});
  assert.equal(verified.status,'continuable',JSON.stringify(verified));
  return {basis,verified};
 }
 await stopRead(request.operation_id);
 if(browserRecovery)await releaseInBrowser(request.operation_id,'NO_RECOVERY_OPTION');
 else {
  const release=await f.recover(request.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release-tree'});
  assert.equal(release.status,'SUCCEEDED',JSON.stringify(release));
 }
 const outcome=f.nodeApplyStatus(request.operation_id).outcome;
 const released=outcome.output;
 assert.deepEqual(released.output.ports,[]);
 assert.equal(released.execution.execution_id,'doc:root:1');
 assert.match(released.next_step.instruction,/source_operation_id:"tree-apply"/);
 return {runtime:f,source:{parameters:request,outcome},calls,output,stopRead,releaseInBrowser,async reread(args={}){
  await f.startNodeRead({operation_id:'reread-tree',source_operation_id:request.operation_id,...args});
  const job=await f.waitNodeApply('reread-tree',{timeoutMs:1000});
  assert.ok(job.outcome,JSON.stringify(job));
  return job.outcome;
 }};
}

test('browser release after a repeated stopped table-to-tree read points to the original completed operation',async()=>{
 const f=await releasedTreeFixture({browserRecovery:true,nativeGroup:'2'});
 await f.stopRead('tree-apply-retry');
 const {basis,verified}=await f.releaseInBrowser('tree-apply-retry','REPEATED_PHASE_FAILURE');
 assert.doesNotMatch(basis.goal.required_result,/and the node executed/);
 assert.equal(verified.next_step.tool,'dock_node_read');
 const sourceId=verified.next_step.instruction.match(/source_operation_id:"([^"]+)"/)?.[1];
 assert.equal(sourceId,'tree-apply-retry');
 assert.match(verified.receipt_id,/^tree-apply-retry:br\d+$/);
 await assert.rejects(()=>f.reread({source_operation_id:verified.receipt_id}),/Use the original released table-to-tree operation/);
 const result=await f.reread({source_operation_id:sourceId});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.deepEqual(result.output.output.ports,[f.output]);
 assert.deepEqual(f.calls,['execute','first-read','execute','first-read','reread']);
});

test('a released table-to-tree execution reads port zero with names shared across container paths',async()=>{
 const f=await releasedTreeFixture();
 const result=await f.reread();
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.deepEqual(result.output.output.ports,[f.output]);
 assert.deepEqual(result.output.output.ports[0].tree.schema.filter(field=>field.name==='When').map(field=>field.path),
  ['/items/When','/items/archive/When']);
 assert.deepEqual(f.calls,['execute','first-read','reread']);
});

test('a released table-to-tree read handler rejects duplicate and non-string paths',async()=>{
 const {source}=await releasedTreeFixture();
 const read=buildNodeReadRequest({operation_id:'reread-tree',source_operation_id:'tree-apply'},source);
 const validate=nodeReadHandler({revision:'1'}).validate;
 const fields=read.parameters.schemas[0].schema;
 fields[5].path=fields[2].path;
 assert.throws(()=>validate(read.parameters,read.mode,read),/Complete named output schema required/);
 fields[5].path=5;
 assert.throws(()=>validate(read.parameters,read.mode,read),/Complete named output schema required/);
});

test('a released table-to-tree read refuses a changed native tree schema without another Execute',async()=>{
 const schema=structuredClone(treeSchema);
 schema[2].type='string';
 const f=await releasedTreeFixture({schema});
 const result=await f.reread();
 assert.equal(result.status,'AMBIGUOUS');
 assert.match(result.error.message,/Retained table-to-tree schema changed/);
 assert.deepEqual(result.output.output.ports,[]);
 const release=await f.runtime.recover('reread-tree',{strategy:'abandon_operation',recoveryOperationId:'release-changed-schema'});
 assert.equal(release.status,'SUCCEEDED',JSON.stringify(release));
 assert.equal(release.output.original_outcome.output.next_step.tool,'dock_node_apply');
 assert.deepEqual(f.calls,['execute','first-read','reread']);
});

for(const [description,options,message] of [
 ['foreign node',{nativeNode:{...treeNode,node_id:'foreign'}},/Process history belongs to another prepared node/],
 ['replacement execution',{nativeGroup:'2'},/no longer the current completed execution/],
])test('a released table-to-tree read refuses a '+description+' before reading the port',async()=>{
 const f=await releasedTreeFixture(options);
 const result=await f.reread();
 assert.equal(result.status,'FAILED',JSON.stringify(result));
 assert.equal(result.error.code,'NODE_OUTPUT_NOT_FRESH');
 assert.match(result.error.message,message);
 assert.deepEqual(f.calls,['execute','first-read']);
});

test('a released table-to-tree read rejects explicit Execute and any port other than zero',async()=>{
 const f=await releasedTreeFixture();
 for(const args of [{execution:'execute'},{read:{ports:[1]}},{read:{variable_ports:[0]}}])
  await assert.rejects(()=>f.reread(args),/require existing execution and port 0/);
 assert.deepEqual(f.calls,['execute','first-read']);
});

async function fixture(fault,phase='finish'){
 const page=new Page();page.addNode('Report',104,104,[]);const calls=[],records=[];let operation,reads=0;
 const graph=()=>({complete:true,document_id:'doc',workflow_ref:workflow,nodes:[{ref:node,type:'transform.sorting',label:'Report',inputs:[],outputs:[0]}],
  links:fault==='graph-drift'&&reads++%2===1?[{source:'other',target:'sorting',output:0,input:0}]:[],foreign_links:[]});
 const snapshot=()=>({origin:'https://loginom.invalid',loginom_build:build,workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},
  scan:{complete:true},wizard:{status:'absent'},prepared_node_context:{...node,node_id:fault==='foreign-node'?'foreign':node.node_id,
   verified:true,surface:'graph',locked:false},ui:{elements:[],dialogs:[],masks:[],truncated:{elements:false,dialogs:false,masks:false}}});
 const ok=async()=>({verified:true,cleanup_complete:true});
 const f=runtime(page,{onRecord:async e=>{records.push(e);return e;},
  nodeApplyHandlers:new Map([['transform.sorting',{revision:'1',modes:['keys'],validate:()=>{},configure:ok}]]),
  nodeTargetAdapterFactory:()=>({observe:async()=>structuredClone(graph()),preflight:ok}),
  nodeApplyDriverFactory:options=>{
   operation=options.operation;
   const readReceipt=async ref=>{calls.push('receipt:'+ref.id);return fault==='unsettled'?{state:'pending'}:
     {state:'completed',receipt:{...refused,cleanup_complete:fault!=='cleanup'}};};
   const channel={async observe({ready}){calls.push('observe');const value=snapshot();if(!ready(value))throw Error('Readiness refused');return value;},
    async readOutputPort({port}){
     calls.push('read');
     if(fault?.startsWith('second-')&&port===0){operation.portReadCleanupComplete=operation.cleanupConfirmed=true;return {output:{port,port_guid:'p0',
      fresh:true,execution_id:'fresh',freshness_basis:'completed_execution_port_source',schema,row_count:0,sample_rows:0,sample_complete:true,sample:[]}};}
     if(['unstarted','second-unstarted'].includes(fault))throw Error('Read refused before dispatch');
     operation.portReadCleanupComplete=operation.cleanupConfirmed=!['port-cleanup','second-port-cleanup'].includes(fault);operation.transportUncertain=fault==='transport';
     throw Error('The owned port read was refused after cleanup');
    }};
   const create=vm.runInNewContext('('+createNodeReadDrivers.toString()+')',{
    createNodeProcedure:()=>channel,createNodeExecutionProcedure:()=>({async prepare(){},async waitCompleted(){return {
     verified:true,owner_verified:true,cleanup_complete:true,status:'completed',execution_id:'fresh',process_id:'1.1',process_record_id:'child'};}}),
    finishConfiguredGraph:async()=>{calls.push('finish');operation.lastReceipt={id:'read-ru:n19'};
     return {verified:true,cleanup_complete:true,mode:'execute',execution_id:'fresh'};},
    need:(ok,message)=>{if(!ok)throw Error(message);},verified:value=>({verified:true,cleanup_complete:true,...value}),
    alignReadSchema,isUnchangedTextImportExecution,isUnchangedTransformExecution,releasePendingNode,NODE_RELEASE_BUDGET_MS,EXTRACT_XML_TYPE,requireExtractXmlPortPair,
   });
   const drivers=create({...options,readReceipt},{targetOrigin:'https://loginom.invalid',targetBuild:build});
   if(phase==='read')return drivers;
   return {...drivers,finishGraph:async()=>{
    calls.push('finish');operation.cleanupConfirmed=true;operation.transportUncertain=fault==='transport';
    operation.lastReceipt={id:'read-ru:n19'};
    // Observed R1.7: known deactivation succeeded, both Execute gestures were
    // refused before effect. Releasing must not repeat any of these gestures.
    throw Error('The selected node or launch button changed before execution');
   }};
  }});
 const planned=request();
 if(fault?.startsWith('second-')){planned.read.ports=[0,1];planned.parameters.schemas.push({port:1,schema});}
 f.startNodeApply(planned);const job=await f.waitNodeApply('read-ru',{timeoutMs:1000});
 assert.equal(job.outcome?.status,'AMBIGUOUS',JSON.stringify(job));
 assert.equal(job.outcome.output.pending_phase,phase);
 return {f,page,operation,calls,records};
}

test('a refused read finish exposes release, retains its source and admits an actual save without replay',async()=>{
 const {f,page,operation,calls,records}=await fixture();
 const inspected=(await f.inspect({operationId:'read-ru'})).output;
 assert.deepEqual(inspected.recovery_options,['abandon_operation']);
 assert.equal(inspected.next_steps[0].tool,'dock_operation_recover');
 const blocked=await f.run('package.save_checkpoint',{path:'/user/data/packages/report.lgp',conflict_policy:'fail'},{operationId:'blocked-save'});
 assert.equal(blocked.operation_id,'read-ru');
 const release=await f.recover('read-ru',{strategy:'abandon_operation',recoveryOperationId:'release-ru'});
 assert.equal(release.status,'SUCCEEDED',JSON.stringify(release));
 const result=release.output.original_outcome.output;
 assert.equal(result.status,'FAILED');assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);
 assert.equal(result.execution.status,'unknown');assert.deepEqual(result.configuration,{status:'not_requested'});
 assert.equal(result.next_step.tool,'dock_node_read');assert.match(result.next_step.instruction,/NEW operation_id.*source_operation_id:"rename-ru"/);
 assert.match(result.next_step.instruction,/Saving the package/);assert.equal(operation.nodeApply.pending,null);
 assert.equal(calls.filter(c=>c==='finish').length,1);assert.ok(calls.includes('receipt:read-ru:n19'));
 assert.ok(records.some(r=>r.phase==='node_operation_released'));assert.equal(f.hasUnsettledWork(),false);
 const saved=await f.run('package.save_checkpoint',{path:'/user/data/packages/report.lgp',conflict_policy:'fail'},{operationId:'save-after-release'});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));assert.equal(page.storage.has('/user/data/packages/report.lgp'),true);
 assert.deepEqual(await f.recover('read-ru',{strategy:'abandon_operation',recoveryOperationId:'release-ru'}),release);
 assert.equal(calls.filter(c=>c==='finish').length,1);
});

for(const fault of ['transport','unsettled','cleanup','foreign-node','graph-drift'])test('read finish release retains uncertainty: '+fault,async()=>{
 const {f,operation,page}=await fixture(fault);
 const released=await f.recover('read-ru',{strategy:'abandon_operation',recoveryOperationId:'unsafe-release'}).catch(e=>e);
 assert.notEqual(released.status,'SUCCEEDED');assert.equal(operation.nodeApply.pending.phase,'finish');
 const save=await f.run('package.save_checkpoint',{path:'/user/data/packages/unsafe.lgp',conflict_policy:'fail'},{operationId:'unsafe-save'});
 assert.equal(save.status,'AMBIGUOUS');assert.equal(save.operation_id,'read-ru');assert.equal(page.storage.size,0);
});
test('a settled refused read releases after its own cleanup and the same quiet graph without replay',async()=>{
 const {f,operation,calls}=await fixture(undefined,'read');
 assert.equal(operation.cleanupConfirmed,false,'Executor overwrites phase cleanup before release');
 const settledRelease=await f.recover('read-ru',{strategy:'abandon_operation',recoveryOperationId:'release-read'});
 assert.equal(settledRelease.status,'SUCCEEDED',JSON.stringify(settledRelease));
 assert.equal(settledRelease.output.original_outcome.output.cleanup_complete,true);
 assert.equal(settledRelease.output.original_outcome.output.execution.status,'completed');
 assert.equal(operation.nodeApply.pending,null);assert.equal(f.hasUnsettledWork(),false);
 assert.deepEqual(calls.filter(c=>['read','finish'].includes(c)),['finish','read']);
 const before=calls.filter(c=>c==='finish').length;
 await f.recover('read-ru',{strategy:'abandon_operation',recoveryOperationId:'release-read'});
 const repeatedExecuteCount=calls.filter(c=>c==='finish').length-before;
 assert.equal(repeatedExecuteCount,0);
});
for(const fault of ['unstarted','second-unstarted'])test('reread release accepts a stopped attempt before dispatch: '+fault,async()=>{
 const {f,operation,calls}=await fixture(fault,'read');
 const result=await f.recover('read-ru',{strategy:'abandon_operation',recoveryOperationId:'release-unstarted'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(result.output.original_outcome.output.execution.status,'completed');
 assert.equal(operation.nodeApply.pending,null);assert.equal(f.hasUnsettledWork(),false);
 assert.equal(calls.filter(c=>c==='finish').length,1);
 assert.equal(calls.filter(c=>c==='read').length,fault==='unstarted'?1:2);
});
for(const fault of ['transport','unsettled','cleanup','port-cleanup','second-port-cleanup','foreign-node','graph-drift'])test('read release retains unknown cleanup or context: '+fault,async()=>{
 const {f,operation,calls}=await fixture(fault,'read');
 if(fault==='transport')assert.equal(operation.transportUncertain,true);
 const unknownRelease=await f.recover('read-ru',{strategy:'abandon_operation',recoveryOperationId:'unknown-read'}).catch(error=>error);
 assert.notEqual(unknownRelease.status,'SUCCEEDED');assert.equal(operation.nodeApply.pending.phase,'read');
 assert.equal(f.hasUnsettledWork(),true);assert.equal(calls.filter(c=>c==='finish').length,1);
 if(fault.startsWith('second-'))assert.equal(calls.filter(c=>c==='read').length,2);
});
test('browser recovery read release also requires the last actual port cleanup',async()=>{
 const settled=await fixture(undefined,'read');
 const proof=await settled.operation.nodeApplyDrivers.recoveryReleasePending(settled.operation.nodeApply);
 assert.equal(proof.cleanup_complete,true);assert.equal(settled.calls.filter(c=>c==='finish').length,1);
 for(const fault of ['unstarted','second-unstarted']){
  const unstarted=await fixture(fault,'read');
  const proof=await unstarted.operation.nodeApplyDrivers.recoveryReleasePending(unstarted.operation.nodeApply);
  assert.equal(proof.cleanup_complete,true);
  assert.equal(unstarted.calls.filter(c=>c==='finish').length,1);
 }
 for(const fault of ['port-cleanup','second-port-cleanup']){
  const unknown=await fixture(fault,'read');
  await assert.rejects(()=>unknown.operation.nodeApplyDrivers.recoveryReleasePending(unknown.operation.nodeApply),/no confirmed settled cleanup/);
  assert.equal(unknown.calls.filter(c=>c==='finish').length,1);
 }
});

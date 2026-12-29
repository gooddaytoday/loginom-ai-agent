import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph,stopLaunchedExecution} from './node-execution-procedure.mjs';
import {NodeReleaseBlocked} from './node-pending-release.mjs';
import {sideEffects} from './node-read-exports.mjs';
import {isOrderLink} from './foreign-links.mjs';
import {captionOnlyRename} from './node-read-contract.mjs';
import {refuseRetypedFields} from './field-retype.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};

const runsWithoutQuestion=type=>/^(integration|programming)\.|^imports\.database$/.test(type);

// The effective sources of the edited node: the present links, replaced by the links this request names.
function inputSources(graph,request){
 const target=request.target.ref?.node_id,inputs=new Map();
 const set=(kind,input,node_id,output)=>inputs.set(kind+':'+input,{kind,node_id,output});
 const absent=[...request.inputs??[],...request.variable_inputs??[]].find(i=>!graph.nodes.some(n=>n.ref.node_id===i.source.node_id));
 if(absent){
  const instruction='Observe the graph of this scenario and name a node from it; what stands outside a submodel comes in only through the input of the submodel. Then repeat this request with a NEW operation_id.';
  const error=Error('The source node '+absent.source.node_id+' is not in this scenario. Nothing was changed. '+instruction);
  error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,instruction};
  throw error;
 }
 for(const e of graph.links??[])if(e.target===target)set('table',e.input,e.source,e.output);
 for(const e of graph.variable_links??[])if(e.target===target)set(e.kind,e.input,e.source,e.output);
 for(const i of request.inputs??[])set('table',i.input,i.source.node_id,i.output);
 for(const i of request.variable_inputs??[])set(i.kind,i.input,i.source.node_id,i.output);
 return [...inputs.values()].filter(s=>s.node_id!==target);
}
// Loginom runs the first node of an execution-order link before the second. One that is not bound to its nodes may stand
// before any node, so it counts as an unknown type.
const orderLinks=graph=>(graph.foreign_links??[]).flatMap((tid,i)=>isOrderLink(tid)?[graph.foreign_link_ends?.[i]]:[]);
const chain=(graph,id,seen=new Set())=>{
 if(seen.has(id))return [];seen.add(id);
 const order=orderLinks(graph);
 return [...order.every(Boolean)?[]:[undefined],graph.nodes.find(n=>n.ref.node_id===id),
  ...[...graph.links??[],...graph.variable_links??[],...order.filter(Boolean)].filter(e=>e.target===id).flatMap(e=>chain(graph,e.source,seen))];
};
const unasked=(graph,id)=>[...new Set(chain(graph,id).filter(n=>sideEffects(n?.type)))];
// Whether running this node first runs something that finish "done" may not start: a node placed before it by an
// execution-order link, or whatever feeds the submodel this node is in.
export const unaskedBefore=(graph,id)=>orderLinks(graph).some(e=>!e||e.target===id&&unasked(graph,e.source).length>0)
 ||(graph.links??[]).some(e=>e.target===id&&graph.nodes.find(n=>n.ref.node_id===e.source)?.boundary_role==='input');

const caption=node=>node.boundary_role==='input'?'what feeds this submodel from outside':'«'+String(node.label).slice(0,100)+'»';
export function refuseUnasked(request,source,nodes,reason){
 const names=nodes.slice(0,5).map(n=>n?caption(n):'a node placed before them by an execution-order link that could not be read').join(', ')+(nodes.length>5?' and '+(nodes.length-5)+' more':'');
 const silent=nodes.filter(n=>n&&runsWithoutQuestion(n.type)),questions=[
  ...silent.length<nodes.length?['The application asks the user about exports itself.']:[],
  ...silent.length?[silent.slice(0,5).map(caption).join(', ')+' will run without a question.']:[]].join(' ');
 // Executing a node that itself sends data or runs a program is not a way to read its input.
 const instruction=(/^(integration|programming|exports)\./.test(request.target.type)
  ?'Execute '+caption(source)+' alone first: dock_node_apply on it with its unchanged settings (mode and parameters from dock_action_describe), finish:"execute" and a NEW operation_id; then repeat this request with a NEW operation_id. '
  :'Repeat the same request with finish:"execute" and a NEW operation_id: these nodes then run first. ')+questions;
 const error=Error(reason+' finish:"done" does not start that: it would run '+names+'. Nothing was changed. '+instruction);
 error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,instruction};
 throw error;
}

function sourceChannel({operation,execute,onRecord,now,receiptOptions},ctx,config,source){
 const request=operation.parameters,prior=operation.nodeApply?.target_preflight_effect_possible;
 return createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:4096,...config,signal:ctx.signal,settleReportedErrorToast:true,
  // The edit waits for this run, which can take long: its answers name the source, and the run can be stopped.
  onLaunch:launched=>{operation.launchedRun={...launched,source:true,label:String(source.label).slice(0,100),prior};},
  preparedNodeContext:{document_id:request.document_id,workflow_ref:request.workflow_ref,node:source.ref},
  wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
}
async function outputActive(channel,source){
 const state=await channel.observe({condition:'source output activity before the edit',readOutputs:true,
  ready:s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'&&s.node_outputs?.verified===true});
 const ports=source.kind==='table'?state.node_outputs.ports:state.node_outputs.variable_ports??[];
 return ports.find(p=>p.index===source.output)?.active;
}
// The table input of a reopened submodel shows a new node only the fields its saved nodes use, all of them linked, even after the
// outer source has run. The submodel's own run fills it.
async function refusePartialSubmodelInput(options,ctx,config){
 const {operation}=options,request=operation.parameters;
 if(operation.submodelConfiguredHere?.())return;
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
 for(const source of inputSources(graph,request)){
  const found=graph.nodes.find(n=>n.ref.node_id===source.node_id);
  if(source.kind!=='table'||found?.boundary_role!=='input'||await outputActive(sourceChannel(options,ctx,config,found),source)!==false)continue;
  // The export plan asks about exports, programs and SQL scripts only (node-read-exports.mjs).
  const instruction='The submodel has to run first. Look at the nodes inside it and at those feeding it: if a REST, SOAP, code (Python, JavaScript) or database import node there sends or changes something outside, ask the user before running, because these run without a question from the application. '
   +'Then leave the submodel with dock_prepare (graph_navigation direction:"leave"). 1) Execute it: dock_node_apply on this control.supernode with mode:"tabular_boundary", parameters:{}, inputs:[], mappings:[], finish:"execute". '
   +'2) Only if it cannot run because its output is not connected yet: execute the node that feeds it, then connect that node again by the same dock_node_apply with inputs:[{source,output,input:0,replace_existing:true}] and finish:"done". '
   +'Then enter the submodel again and repeat this request with the new references and a NEW operation_id. '
   +'If neither way works (its source fails, or nothing feeds it), this edit has to wait for the user: do not repeat the request, go on with the other work and name it in the summary.';
  const error=Error('This submodel has not run since the package was opened, so its input shows only a part of its fields. No node was created. '+instruction);
  error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,instruction};
  throw error;
 }
}

const sourceStopped=label=>'The calculation of the source node «'+label+'» feeding this node was stopped as asked, so nothing was changed in this node: '
 +'without that calculation Loginom shows only a part of its fields. This edit has to wait until the source can be calculated in time: go on with the other work and name it in the summary.';
// The step has left while the source it had started goes on. A request to stop ends that run; a release only finds it ended.
export async function endSourceRun(operation,{signal,deadline}){
 const run=operation.launchedRun;
 if(!run?.source)return undefined;
 operation.deadline=deadline;
 if(!run.over)await run.channel.withSignal(signal,async()=>{
  if(operation.stopSignal?.aborted)run.stopped=!!await stopLaunchedExecution(run.channel,run.node,run.execution_id);
  else if((await run.channel.observe({condition:'source of the step that has left',ready:s=>s.prepared_node_context?.surface==='graph'
   &&typeof s.prepared_node_context.locked==='boolean'})).prepared_node_context.locked)
   throw Object.assign(new NodeReleaseBlocked('The calculation of the source node «'+run.label+'», which this step started before its edit, is still running. '
    +'Stop it with dock_node_stop, or release the operation after it ends'),{running:true});
  run.over=true;
 });
 // That run is the only effect of the step, and it is over: it no longer casts doubt on the scheme read next.
 operation.nodeApply.target_preflight_effect_possible=run.prior;
 return {code:'NODE_APPLY_STOPPED',message:run.stopped?sourceStopped(run.label):'The step stopped waiting for the calculation of the source node «'+run.label
  +'», so nothing was changed in this node. That calculation has ended since. Repeat this request with a NEW operation_id.'};
}
// A source that has not run in this session (a reopened package) gives the next node only a part of its fields, all of
// them linked, so nothing in that node shows the gap. Loginom's own sign is an inactive output. Run each such SOURCE once
// before the edit; the edited node itself is never run here, it may be the broken one.
export async function activateSources(options,ctx,config){
 const {operation,onRecord}=options,request=operation.parameters;
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
 for(const source of inputSources(graph,request)){
  const found=graph.nodes.find(n=>n.ref.node_id===source.node_id);
  if(!found||found.locked||found.boundary_role!==undefined||found.type==='variables.user')continue;
  // Read just before the decision: an earlier run may have activated this source through a common ancestor.
  const channel=sourceChannel(options,ctx,config,found);
  const active=await outputActive(channel,source);
  // Loginom itself shows that this source has run, also when a stopped step or the person ran it.
  if(active===true)(operation.activatedSources??=new Set()).add(found.ref.node_id);
  if(active!==false)continue;
  if(request.finish==='done'){
   const nodes=unasked(graph,source.node_id);
   if(nodes.length){
    // Building step by step goes on behind a node configured in this window, and a submodel's output cannot be executed
    // itself. The check of a union of variables would run the source.
    if(request.target.type!=='control.supernode_output'&&(!operation.configuredHere?.(source.node_id)||request.target.type==='variables.column_union'))
     refuseUnasked(request,found,nodes,'The source '+caption(found)+' of this node has not run in this session, so Loginom shows only a part of its fields.');
    // The later steps may not run it either.
    operation.skippedSource=true;continue;
   }
  }
  const priorEffect=operation.nodeApply?.target_preflight_effect_possible;
  const driver=(config.createDriver??createNodeExecutionProcedure)(channel,found.ref);
  let execution;
  try{
   await driver.prepare();
   const launched=await (config.finishGraph??finishConfiguredGraph)(channel,driver,'execute',found.ref);
   if(operation.launchedRun)operation.launchedRun.execution_id=launched.execution_id;
   execution=await driver.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal}).catch(async error=>{
    if(!ctx.stopSignal?.aborted||error!==ctx.stopSignal.reason||operation.transportUncertain)throw error;
    await channel.recordStop(launched.execution_group);
    return driver.stop();
   });
  }catch(error){
   // Loginom answered this launch in its own error window, so its outcome is as known as a failed process. The channel has
   // proved and recorded that window and a free node. Any other stop keeps the outcome unknown.
   const failure=error.nodeExecutionFailure,native=failure?.native;
   if(failure?.code!=='NODE_EXECUTION_FAILED'||operation.transportUncertain||operation.cleanupConfirmed!==true
     ||native?.node&&!['document_id','workflow_id','node_id'].every(k=>native.node[k]===found.ref[k]))throw error;
   // The channel closes this window. While it is open a Save cannot confirm its outcome, so the step ends only without it.
   await channel.observe({condition:'error window of the source launch closed',ready:s=>s.prepared_node_context?.surface==='graph'
    &&s.prepared_node_context.locked===false&&s.wizard?.status==='absent'&&!s.ui.dialogs.length&&!s.ui.masks.length}).catch(()=>{throw error;});
   execution={verified:true,status:'failed',failure_verified:true,cleanup_complete:true,execution_id:native?.execution_id??null,
    error:{...failure,message:native?.message??failure.message}};
  }
  delete operation.launchedRun;
  const stopped=execution?.verified===true&&execution.status==='cancelled'&&execution.stop_verified===true;
  if(stopped||execution?.verified===true&&execution.status==='failed'&&execution.failure_verified===true&&execution.cleanup_complete===true){
   const verification='source_activation_failed',proof={verified:true,settings_unchanged:true,cleanup_complete:true,
    source:found.ref,execution:{execution_id:execution.execution_id,error:execution.error??null}};
   const saved=await onRecord({operation_id:operation.id,action_key:'node.apply',phase:verification,proof});
   need(saved?.phase===verification&&JSON.stringify(saved.proof)===JSON.stringify(proof),'Source failure was not durably acknowledged');
   const error=Error(stopped?sourceStopped(String(found.label).slice(0,100))
    :'The source node «'+String(found.label).slice(0,100)+'» feeding this node could not run, so nothing was changed. Loginom: '
    +String(execution.error?.message||'failed').slice(0,400)+'. Fix that source first, then repeat this request with a NEW operation_id. If it cannot be fixed now, this edit has to wait: go on with the other work and name it in the summary.');
   error.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification,proof};
   // The step card shows the person Loginom's own words.
   if(execution.error?.native)error.nodeExecutionFailure={...execution.error,message:error.message};
   throw error;
  }
  need(execution?.verified===true&&execution.owner_verified===true&&execution.status==='completed',
   'Source execution unconfirmed (status '+String(execution?.status)+')');
  await onRecord({operation_id:operation.id,action_key:'node.apply',phase:'node_source_activated',node:found.ref,execution_id:execution.execution_id});
  // The run is confirmed and recorded, so it no longer casts doubt on a later refusal that itself changed nothing.
  if(operation.nodeApply)operation.nodeApply.target_preflight_effect_possible=priorEffect;
  (operation.activatedSources??=new Set()).add(found.ref.node_id);
  (operation.sourcesRun??=[]).push(String(found.label).slice(0,100));
  // The nodes below a script take its fields only from the run that made them (managedJavascriptPreviewAdmission). A read refused
  // cleanly stops nothing here: a node that needs those fields then says so itself.
  if(found.type==='programming.javascript'&&source.kind==='table'){
   const read=await channel.readOutputPort({port:source.output,execution,sampleRows:0,requireExactNumbers:false})
    .catch(error=>{if(operation.transportUncertain||operation.cleanupConfirmed!==true)throw error;return null;});
   if(read)(operation.scriptsRun??=[]).push({node:found.ref,operation_id:operation.id,execution_id:execution.execution_id,output:read.output});
  }
 }
}

// The check of these nodes runs their sources even after they have run, so finish "done" may not start it either.
const checkRunsSources=({finish,target,parameters})=>finish==='done'&&(target.type==='variables.column_union'?parameters.column_union?.mapping!=='manual'
 :target.kind==='new'&&(target.type==='preprocessing.data_recovery'||target.type==='transform.cross_table'&&parameters.row_keys!==undefined));
async function refuseSecondRun({operation},ctx){
 const request=operation.parameters;if(!checkRunsSources(request))return;
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
 for(const {node_id} of inputSources(graph,request)){
  const source=graph.nodes.find(n=>n.ref.node_id===node_id),nodes=source?unasked(graph,node_id):[];
  if(nodes.length)refuseUnasked(request,source,nodes,'Checking the settings of this node can run its source '+caption(source)+' again.');
 }
}

// One place for every node type: an edit of an existing node first brings its sources up. A read, an unchanged rerun
// (it runs the whole chain itself), Close, a rename and graph-only edits do not need it. Tree conversions need a readback
// of their source and name that route themselves.
export function withSourceActivation(drivers,options,config,{readOnly=false}={}){
 const request=options.operation.parameters;
 // A new node reads its sources only after its own preflight finds one that has not run: nearly always they just have.
 if(!readOnly&&request?.target?.kind==='new'&&request.target.type!=='variables.column_union'&&!request.target.type?.startsWith('trees.')
  &&request.finish!=='close'&&drivers.beforeTarget&&(request.inputs?.length||request.variable_inputs?.length))
  return {...drivers,async beforeTarget(ctx){
   await refuseSecondRun(options,ctx);
   await refusePartialSubmodelInput(options,ctx,config);
   try{return await drivers.beforeTarget(ctx);}
   catch(error){
    if(error.nodePhaseRefusal?.status!=='NOT_APPLIED'||!/ preflight requires an active source output/.test(error.message))throw error;
    await activateSources(options,ctx,config);
    return drivers.beforeTarget(ctx);
   }
  }};
 // A new union of variables reads both active outputs before it exists.
 if(readOnly||request?.target?.kind!=='existing'&&request?.target?.type!=='variables.column_union'||request.target.type?.startsWith('trees.')||request.finish==='close'||request.remove_inputs?.length||captionOnlyRename(request))return drivers;
 return {...drivers,async beforeTarget(ctx){
  // Before anything is run: this check only reads the nodes below.
  if(request.target.kind==='existing')await refuseRetypedFields(options,ctx);
  await refuseSecondRun(options,ctx);
  await activateSources(options,ctx,config);
  return drivers.beforeTarget?await drivers.beforeTarget(ctx):{verified:true,cleanup_complete:true,effect_possible:false};
 }};
}

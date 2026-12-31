import {withBrowserReceipt} from './executor.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';
import {configureNodeTitle} from './text-import-procedure.mjs';
import {releasePendingNode,NODE_RELEASE_BUDGET_MS} from './node-pending-release.mjs';
import {preflightTabularSource} from './sorting-preflight.mjs';
import {runRestStep} from './rest-step.mjs';
import {makeWarehouseConnectionCode,makeWarehouseLinkCode,WAREHOUSE_REFERENCE_ICON} from './imports-warehouse-connection.mjs';
import {makeWarehouseExportConfigureCode} from './exports-warehouse-procedure.mjs';
import {validateWarehouseExportParameters,warehouseExportParametersSchema} from './exports-warehouse-parameters.mjs';
import {warehouseExportReadback} from './exports-warehouse-readback.mjs';
import {exportContinuationSurface,verifyExportContinuation} from './text-export-continuation.mjs';

const target_type='bg-vendor-icon-ddwexport';
const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
const need=(value,message)=>{if(!value)throw Error('Warehouse export: '+message);};
const executionFailure={code:'NODE_EXECUTION_FAILED',message:'Warehouse export failed. Audit the external database before retrying.'};

function redactFields(object,fields){
 for(const field of fields)if(typeof object?.[field]==='string'&&object[field])object[field]='[redacted]';
}

function redactWarehouseEvidence(value){
 if(!value||typeof value!=='object')return value;
 redactFields(value,['error_details']);
 if(value.error_toast||value.identity?.anchor_tid==='toast')redactFields(value,['text','title']);
 if(Array.isArray(value.ui?.dialogs))
  for(const dialog of value.ui.dialogs)redactFields(dialog,['text','title']);
 if(Array.isArray(value.ui?.messages))
  value.ui.messages=value.ui.messages.map(message=>{
   if(typeof message==='string'&&message)return '[redacted]';
   redactFields(message,['text','title']);
   return message;
  });
 if(Array.isArray(value.ui?.table_cells))for(const cell of value.ui.table_cells){
  redactFields(cell,['text']);
  redactFields(cell?.data_cell,['display_text']);
 }
 if(Array.isArray(value.ui?.masks))for(const mask of value.ui.masks)redactFields(mask,['text']);
 if(Array.isArray(value.ui?.elements))for(const element of value.ui.elements){
  if(element?.kind!=='region'&&!/ConsoleForm|ProgressForm|ErrorDetails|toast/i.test(element?.tid))continue;
  redactFields(element,['text','label','value']);
  redactFields(element.signature,['label','text']);
 }
 if(value.phase==='node_blocking_dialog_observed'){
  const elements=value.outcome?.output?.ui?.elements;
  if(Array.isArray(elements))for(const element of elements){
   redactFields(element,['text','label']);
   redactFields(element?.signature,['label']);
  }
 }
 redactFields(value.error_toast,['text','details','message','caption']);
 redactFields(value.error,['message','details']);
 if(value.failure?.code===executionFailure.code){
  redactFields(value.failure,['message']);
  redactFields(value.failure.native,['message']);
 }
 if(value.phase==='node_execution_error_toast_cleanup_failed'||value.phase==='node_blocking_dialog_observation_failed')
  redactFields(value,['reason']);
 for(const child of Object.values(value))redactWarehouseEvidence(child);
 return value;
}

function warehouseExecutionError(error){
 const failure=error?.nodeExecutionFailure;
 if(failure?.code===executionFailure.code){
  const {failure:clean}=redactWarehouseEvidence({failure:structuredClone(failure)});
  return Object.assign(Error(executionFailure.message),{nodeExecutionFailure:{...clean,...executionFailure}});
 }
 if(error?.receipt?.error)return Object.assign(Error(executionFailure.message),
  {receipt:redactWarehouseEvidence(structuredClone(error.receipt))});
 return error;
}

export function createWarehouseExportNodeSupport(config){
 const nodeApplyHandlers=new Map([['exports.warehouse',{revision:'warehouse-export-firebird-v1',modes:['dimension'],
  parameter_schema:warehouseExportParametersSchema,validate:validateWarehouseExportParameters,
  configurationReadback:warehouseExportReadback,configure:(ctx,parameters,driver)=>driver.configureWarehouseExport(ctx,parameters)}]]);
 return {nodeApplyHandlers,nodeApplyDriverFactory:options=>{
  const {operation,execute,onRecord,now,receiptOptions}=options,request=operation.parameters;
  const settings=request.parameters.warehouse;
  let channel,signal,connection,source,driver,execution;
  const observedGraph=async ctx=>{
   const graph=await operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
   need(graph?.complete===true&&graph.document_id===ctx.document_id
    &&JSON.stringify(graph.workflow_ref)===JSON.stringify(ctx.workflow_ref),'owned workflow graph unavailable');
   return graph;
  };
  const existingSource=(graph,node)=>{
   const incoming=graph.links.filter(edge=>edge.target===node.node_id&&edge.input===0);
   const from=incoming.length===1&&graph.nodes.find(item=>item.ref.node_id===incoming[0].source);
   if(!from||!from.outputs.includes(incoming[0].output)||(from.output_kinds?.[incoming[0].output]??'data')!=='data')return null;
   return {source:from.ref,input:0,output:incoming[0].output};
  };
  const record=async event=>{
   const clean=redactWarehouseEvidence(structuredClone(event));
   const saved=await onRecord(clean);
   // The shared driver checks the original toast failure in memory. Return
   // it only after the journal acknowledges the exact redacted failure.
   if(event.phase==='node_execution_error_toast_observed'&&saved?.failure
    &&JSON.stringify(saved.failure)===JSON.stringify(clean.failure))return {...saved,failure:event.failure};
   return saved;
  };
  const enter=ctx=>{
   signal=ctx.signal;operation.deadline=ctx.deadline;
   channel??=createNodeProcedure({operation,execute,record,now,maxSteps:4096,
    targetOrigin:config.targetOrigin,targetBuild:config.targetBuild,
    signal:{throwIfAborted:()=>signal?.throwIfAborted(),get aborted(){return signal?.aborted;},get reason(){return signal?.reason;}},
    preparedNodeContext:{document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node},
    wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
  };
  const step=(ctx,kind,code,parameters)=>runRestStep(options,ctx,kind,code,parameters,config);
  const cardCode=task=>makeWarehouseConnectionCode({...task,pathname:options.targetPathname});
  const getControl=(state,key,verb)=>state.ui.elements.filter(el=>el.tid===state.wizard.root_tid+';'+key&&el.allowed_actions.includes(verb));

  return {
   verifySource:async()=>verified({source_kind:'upstream_table'}),
   async beforeTarget(ctx){
    const checked=await step(ctx,'connection',cardCode,{requested_connection_id:settings.connection_id,target_type,
     ...(request.target.kind==='existing'?{existing_target:request.target.ref}:{})});
    connection=checked.connection;
    const graph=await observedGraph(ctx);
    const input=request.inputs[0]??existingSource(graph,request.target.ref);
    if(!input){
     const error=Error('Warehouse export requires one connected table source');
     error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;
    }
    source={node:input.source,output:input.output};
    // Validate explicit source names before editing the graph. Retained input
    // mappings can rename fields and must be checked in the export wizard.
    return preflightTabularSource(options,ctx,config,{required:true,existingSource:request.inputs.length>0,input,label:'warehouse_export',
     resolve:(_parameters,fields)=>{
      for(const link of settings.links){
       const matches=fields.filter(field=>field.name===link.source_column);
       need(matches.length===1&&['boolean','datetime','integer','real','string'].includes(matches[0].type),
        'source column must exist with a supported scalar type');
      }
     }});
   },
   async mapPorts(mappings,ctx){
    need(mappings.length===0,'use warehouse.links');
    if(ctx.receipt_id===operation.id+':output_mapping')return verified({not_applicable:true,tabular_outputs:0});
    const ref=await step(ctx,'warehouse_reference',cardCode,{connection_id:connection.connection_id,target_type});
    const before=await observedGraph(ctx),reference=before.nodes.find(node=>node.ref.node_id===ref.reference_node_id);
    need(reference?.type===WAREHOUSE_REFERENCE_ICON,'native DW reference unavailable');
    const link=await step(ctx,'warehouse_link',makeWarehouseLinkCode,{
     dom_epoch:before.dom_epoch,reference_node_id:ref.reference_node_id,target_type,
    });
    const after=await observedGraph(ctx);
    const incoming=after.rest_connection_links?.filter(edge=>edge.target===ctx.node.node_id&&edge.input==='connection:0')??[];
    const table=existingSource(after,ctx.node);
    need(incoming.length===1&&incoming[0].source===ref.reference_node_id&&incoming[0].output==='connection:0',
     'DW connection link was not verified');
    need(table?.source.node_id===source.node.node_id&&table.output===source.output,'table input link was not verified');
    return verified({effect_possible:ref.effect_possible||link.effect_possible,
     connection:{...connection,reference_node_id:ref.reference_node_id},source:{node:table.source,output:table.output}});
   },
   async openWizard(ctx){
    enter(ctx);
    await channel.revealGraphNode({target:request.target.kind==='existing'?'body':'drawing'});
    const graph=await channel.observe({condition:'warehouse export graph ready',ready:s=>s.prepared_node_context?.surface==='graph'});
    await selectPreparedGraphNode(channel,graph,'select warehouse export node');
    await openPreparedWizard(channel);
    return verified({effect_possible:true});
   },
   async configureWarehouseExport(ctx,{warehouse}){
    enter(ctx);
    try{
     return await step(ctx,'warehouse_export_configure',makeWarehouseExportConfigureCode,{
      settings:{object_id:warehouse.object_id,links:warehouse.links},
      replace_source:request.inputs[0]?.replace_existing===true,
     });
    }catch(error){
     if(!operation.transportUncertain){
      const closed=await closePreparedWizard(channel).catch(()=>null);
      if(closed?.verified){
       operation.cleanupConfirmed=true;
       error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,
        settings_unchanged:true,execution_started:false,verification:'warehouse_export_draft_discarded',proof:{closed}};
      }
     }
     throw error;
    }
   },
   async finish(mode,ctx){
    enter(ctx);
    need(['done','execute'].includes(mode),'unknown completion action');
    if(request.target.label!==undefined)
     await configureNodeTitle(channel,{mode:'custom',label:request.target.label},{subject:'Warehouse export',maxLength:200});
    const verb='finish_wizard',key='btnDone';
    const ready=s=>s.wizard?.stage==='done'&&s.prepared_node_context?.surface==='wizard'&&getControl(s,key,verb).length===1;
    try{
     await channel.perform({condition:'warehouse export done',ready,identity:s=>s.prepared_node_context,
      resolve:s=>({verb,ref:getControl(s,key,verb)[0].ref})});
     const graph=await channel.observe({condition:'warehouse export returns to owned graph',
      ready:s=>s.wizard?.status==='absent'&&s.prepared_node_context?.surface==='graph'});
     if(mode==='done')return verified({effect_possible:true,mode,settings_applied:true,execution_started:false,
      node_context:graph.prepared_node_context});
     // DW activation creates its own process group before the wizard closes.
     driver=createNodeExecutionProcedure(channel,ctx.node);
     await driver.prepare();
     const launched=await finishConfiguredGraph(channel,driver,'execute',ctx.node);
     const continuation=redactWarehouseEvidence(exportContinuationSurface(await channel.observe({
      condition:'warehouse export execution continuity checkpoint',readProcesses:true,
      ready:s=>s.prepared_node_context?.surface==='graph'&&s.node_processes?.verified===true})));
     return verified({effect_possible:true,mode,settings_applied:true,execution_started:true,
      node_context:launched.node_context,execution_id:launched.execution_id,execution_group:launched.execution_group,
      ...(launched.launch_receipt?{launch_receipt:launched.launch_receipt}:{}),continuation_surface:continuation});
    }catch(error){throw warehouseExecutionError(error);}
   },
   async waitExecution(ctx){
    enter(ctx);
    let result;
    try{result=await driver.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal});}
    catch(error){
     if(!ctx.stopSignal?.aborted||error!==ctx.stopSignal.reason||operation.transportUncertain)throw warehouseExecutionError(error);
     const saved=await onRecord({phase:'node_server_stop_requested',operation_id:operation.id,
      execution:structuredClone(ctx.execution),node:structuredClone(ctx.node)});
     need(saved?.phase==='node_server_stop_requested'&&saved.operation_id===operation.id
      &&saved.execution?.execution_id===ctx.execution.execution_id,'server stop request not acknowledged');
     result=await driver.stop().catch(error=>{
      const clean=warehouseExecutionError(error);
      throw clean===error?Error('Warehouse export stop could not be verified. Audit the external database before retrying.'):clean;
     });
    }
    execution=result.status==='failed'?{...result,error:{...executionFailure}}:result;
    return execution;
   },
   async readOutput(read,ctx){
    need(!read.ports.length&&execution?.verified&&execution.owner_verified&&execution.execution_id===ctx.execution.execution_id,
     'verified execution receipt required');
    return verified({status:'complete',ports:[],execution_id:execution.execution_id,evidence_ref:ctx.receipt_id});
   },
   async verifyContinuation(state,{signal:resumeSignal}={}){
    if(!channel||!driver||state.pending||state.cleanup_complete!==true||state.phases.at(-1)?.phase!=='finish')return false;
    const deadline=Math.min(state.deadline,state.execution_wait?.deadline??Infinity);
    if(now()>=deadline)return false;
    signal=resumeSignal;signal?.throwIfAborted();operation.deadline=Math.min(deadline,now()+15000);
    const observer=createNodeProcedure({operation,execute,record,now,maxSteps:64,
     targetOrigin:config.targetOrigin,targetBuild:config.targetBuild,
     signal:{throwIfAborted:()=>signal?.throwIfAborted(),get aborted(){return signal?.aborted;},get reason(){return signal?.reason;}},
     preparedNodeContext:{document_id:state.request.document_id,workflow_ref:state.request.workflow_ref,node:state.node}});
    let observed;
    try{
     observed=await observer.observe({condition:'warehouse export execution checkpoint retained',readProcesses:true,
      ready:s=>s.prepared_node_context?.surface==='graph'&&s.node_processes?.verified===true});
    }catch(error){throw warehouseExecutionError(error);}
    const surface=redactWarehouseEvidence(exportContinuationSurface(observed));
    const confirmed=verifyExportContinuation({node:state.node,finish:state.phases.at(-1).value,surface,checkpoint:state.execution_wait});
    const saved=await record({operation_id:operation.id,phase:'node_continuation_checked',
     boundary:'warehouse_export_execute_wait',verified:confirmed,surface});
    return saved?.phase==='node_continuation_checked'&&saved.operation_id===operation.id&&saved.verified===confirmed&&confirmed;
   },
   releasePendingPhases:['input_mapping','open','configure','output_mapping','finish','execute'],
   async releasePending(state,{signal:releaseSignal}={}){
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    enter({signal:releaseSignal,deadline,document_id:state.request.document_id,workflow_ref:state.request.workflow_ref,node:state.node});
    releaseSignal?.throwIfAborted();
    return releasePendingNode({operation,channel,deadline,now,readReceipt:options.readReceipt});
   },
  };
 }};
}

import {isDeepStrictEqual} from 'node:util';
import {treeCalculatorOutput} from './trees-calculatortree-readback.mjs';
import {resolveCrossTableSchema} from './crosstable-schema.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {alignReadSchema,isUnchangedTextImportExecution,isUnchangedTransformExecution} from './node-read-contract.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {joinReady} from './join-procedure.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';
import {createJavascriptSourceAdmission} from './javascript-source-admission.mjs';
import {createJavascriptManagedSourceAdapter} from './javascript-managed-source-adapter.mjs';
import {withJavascriptSourcePolicyBoundary} from './javascript-source-policy-refusal.mjs';
import {releasePendingNode,NODE_RELEASE_BUDGET_MS} from './node-pending-release.mjs';
import {existingOutputExecution} from './node-execution-evidence.mjs';
const need=(ok,message)=>{if(!ok)throw Error(message);};
const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});

export function createNodeReadDrivers(options,{targetOrigin,targetBuild,redactor,handler}){
 const {operation,execute,onRecord,now,receiptOptions}=options;
 const request=operation.parameters,javascript=request.target.type==='programming.javascript';
 const existing=request.mode==='read_existing_output'&&request.parameters.execution_policy==='existing';
 const sourceExecutionId=existing?request.parameters.source_execution_id:undefined;
 const unchangedImport=isUnchangedTextImportExecution(request)||handler?.unchangedExecution?.(request)===true,unchangedTransform=isUnchangedTransformExecution(request,handler);
 const unchanged=unchangedImport||unchangedTransform;
 const owner=javascript?{document_id:request.document_id,workflow_id:request.workflow_ref.workflow_id,
  node_id:request.target.ref.node_id,operation_id:operation.id,ui_epoch:Date.now()}:null;
 let channel,signal,driver,execution,sourceReceipt;
 const enter=ctx=>{
  signal=ctx.signal;signal?.throwIfAborted();operation.deadline=ctx.deadline;
  if(javascript)need(['document_id','workflow_id','node_id'].every(key=>ctx.node?.[key]===owner[key]),
   'JavaScript output reread owner changed');
  if(sourceExecutionId)need(['document_id','workflow_id','node_id'].every(key=>ctx.node?.[key]===request.target.ref[key]),
   'Released table-to-tree reread owner changed');
  channel??=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:4096,targetOrigin,targetBuild,
   signal:{throwIfAborted:()=>signal?.throwIfAborted(),get aborted(){return signal?.aborted;},get reason(){return signal?.reason;}},
   preparedNodeContext:{document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node},
   wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
 };
 const sourceAdmission=ctx=>createJavascriptSourceAdmission({kind:'existing',owner,deadline:ctx.deadline,
  expectedSource:request.parameters.javascript_source,expectedSettings:sourceReceipt?.settings_sha256,redactor,record:onRecord,
  sourceAdapter:()=>createJavascriptManagedSourceAdapter({page:{},prepared:{document_id:request.document_id,
   workflow_ref:request.workflow_ref,node:request.target.ref},node:request.target.ref,uiEpoch:owner.ui_epoch,
   deadline:ctx.deadline,targetOrigin,execute,record:onRecord,receiptOptions,redactor,
   channel:remaining=>{operation.deadline=remaining;return channel;},openingBudgetMs:180000})});
 const waitExisting=async(ctx,initial)=>{
   enter({...ctx,node:request.target.ref});
   const started=now();let pinned;
   const refuse=(code,message)=>{
    const error=Object.assign(Error(message),{code});
    error.nodePhaseRefusal={phase:ctx.receipt_id?.split(':').at(-1)??'source',status:'FAILED',effect_possible:false,cleanup_complete:true,
     verification:'existing_output_read_only',node:request.target.ref};
    throw error;
   };
   const pending=()=>{operation.nodeApply.execution={status:'pending',execution_id:execution?.execution_id??null,waited_ms:Math.floor(now()-started)};};
   const timeout=()=>{pending();refuse('NODE_EXECUTION_RUNNING',
    'Execution is still running; waited '+Math.floor((now()-started)/1000)+' seconds. No Execute was sent. Repeat the read to wait again.');};
   for(;;){
    if(now()>=ctx.deadline)timeout();
    const snapshot=initial??await channel.readExistingProcesses();initial=undefined;
    // Completion can change FLocked between the two native identity reads.
    // Discard that mixed snapshot, retaining the original deadline.
    const transient=snapshot.verified!==true&&['node_context_changed','console_store','process_root','console_not_ready'].includes(snapshot.reason);
    if(!transient){
     try{execution=existingOutputExecution(snapshot,request.target.ref);}
     catch(error){refuse('NODE_OUTPUT_NOT_FRESH',String(error.message)+'. No Execute was sent. Ask whether to execute the node.');}
     if(sourceExecutionId&&(execution.status!=='completed'||execution.execution_id!==sourceExecutionId))
      refuse('NODE_OUTPUT_NOT_FRESH','The released '+(request.target.type==='trees.calculator'?'tree calculator':'table-to-tree')+' execution is no longer the current completed execution.');
     const identity=execution.execution_id?JSON.stringify([execution.execution_id,execution.process_record_id]):null;
     if(pinned&&identity&&pinned!==identity)refuse('NODE_OUTPUT_NOT_FRESH','The native running execution was replaced. No Execute was sent.');
     if(execution.status==='completed')return verified({settings_changed:false,execution_started:false,execution_id:execution.execution_id});
     if(identity)pinned=identity;
    }
    pending();
    if(now()>=ctx.deadline)timeout();
    signal?.throwIfAborted();await new Promise(resolve=>setTimeout(resolve,Math.min(1000,ctx.deadline-now())));
   }

 };
 const forbidden=()=>{throw Error('A read operation cannot open or configure node/port wizards');};
 return {
  verifySource:async(_,ctx)=>{
   if(existing){
    enter({...ctx,node:request.target.ref});
    const snapshot=await channel.readExistingProcesses();
    if(snapshot.node_context?.verified===true&&snapshot.node_context.surface==='graph')await waitExisting(ctx,snapshot);
   }
   return verified(unchanged
   ?{source_kind:unchangedImport?'unchanged_existing_'+request.target.type.slice('imports.'.length)+'_import':'unchanged_existing_transform',node:structuredClone(request.target.ref),settings_changed:false}
   :{source_kind:'completed_local_node',source_operation_id:request.parameters.source_operation_id});
  },
  ...(existing?{beforeTarget:ctx=>waitExisting(ctx)}:javascript?{async beforeTarget(ctx){
   enter({...ctx,node:request.target.ref});
   sourceReceipt=await withJavascriptSourcePolicyBoundary({phase:'target',owner,deadline:ctx.deadline,record:onRecord},
    ()=>sourceAdmission(ctx).admit({}));
   return verified({effect_possible:true,settings_changed:false,
    source_sha256:sourceReceipt.effective_source.source_sha256,
    settings_sha256:sourceReceipt.settings_sha256,source_bound_reread:true});
  }}:{}),
  mapPorts:forbidden,openWizard:forbidden,finish:forbidden,
  async finishGraph(mode,ctx){
   need(mode===(existing?'done':'execute'),'Output read finish policy differs');enter(ctx);
   if(existing){
    need(execution?.status==='completed','Current native execution is not completed');
    return verified({mode,settings_applied:false,execution_started:false,execution_id:execution.execution_id});
   }
   const launch=async()=>{
   if(unchangedTransform&&request.target.type==='transform.join_data'){
    // Read the native saved mode before the only Execute. Close discards the
    // untouched draft; no input/output mapping is opened or committed.
    const graph=await channel.observe({condition:'saved Join graph before mode read',ready:s=>s.prepared_node_context?.surface==='graph'});
    await selectPreparedGraphNode(channel,graph,'select saved Join before mode read',{refreshReplacedBody:true});
    await openPreparedWizard(channel);
    const owned=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='wizard'
     &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===ctx.node[k]);
    let state=await channel.observe({condition:'saved Join initial page before mode read',readJoin:true,
     ready:s=>owned(s)&&['input_mapping','join'].includes(s.wizard?.stage)});
    if(state.wizard.stage==='input_mapping'){
     const root=state.wizard.root_tid;
     await channel.perform({condition:'advance saved Join input page to its mode settings',initialObservation:state,
      preserveJoinMapping:true,
      ready:s=>owned(s)&&s.wizard?.stage==='input_mapping'&&s.wizard.root_tid===root,
      identity:()=>({node:ctx.node,wizard_root:root}),resolve:s=>{
       const next=s.ui.elements.filter(e=>e.tid===root+';btnNext'&&e.allowed_actions.includes('wizard_step'));
       need(next.length===1,'Saved Join Next unavailable');
       return {verb:'wizard_step',ref:next[0].ref,expected_stage:'join'};
      }});
    }
    state=await channel.observe({condition:'saved Join mode before execution',readJoin:true,ready:s=>owned(s)&&joinReady(s)});
    const native=state.node_join;
    need(native.node_context?.verified===true&&['document_id','workflow_id','node_id'].every(k=>native.node_context[k]===ctx.node[k]),
     'Saved Join mode owner differs');
    await closePreparedWizard(channel);
    need(native.mode===request.mode,'Preserved join mode differs from requested mode');
   }
   driver=createNodeExecutionProcedure(channel,ctx.node,{allowDeactivate:true});await driver.prepare();
   const result=await finishConfiguredGraph(channel,driver,mode,ctx.node);
   // finishConfiguredGraph normally follows a committed wizard; here only
   // execution occurred. Do not claim a configuration readback or commit.
   return {...result,settings_applied:false};
   };
   if(!javascript)return launch();
   need(sourceReceipt?.intent==='preserve','JavaScript reread source admission missing');
   return withJavascriptSourcePolicyBoundary({phase:'finish',owner,deadline:ctx.deadline,record:onRecord},async()=>{
    const fresh=sourceAdmission(ctx),receipt=await fresh.admit({});
    return fresh.withEffect({receipt,owner},launch);
   });
  },
  async waitExecution(ctx){
   enter(ctx);if(existing){need(execution?.status==='completed','Current native execution is not completed');return execution;}
   need(driver,'Read execution driver missing');
   try{execution=await driver.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal});}
   catch(error){
    if(!ctx.stopSignal?.aborted||error!==ctx.stopSignal.reason||operation.transportUncertain)throw error;
    execution=await driver.stop();
   }
   return execution;
  },
  async readOutput(read,ctx){
   enter(ctx);need(execution?.verified===true&&execution.owner_verified===true&&execution.execution_id===ctx.execution.execution_id,
    'Fresh owned execution required for reread');
   const ports=[];
   for(const port of read.ports){
    const schema=unchanged?null:request.parameters.schemas.find(s=>s.port===port)?.schema;
    need(schema||schema===null&&(unchanged||request.parameters.observed_schema===true),'Retained output schema missing');
    const result=await channel.readOutputPort({port,execution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
    const output=result.output;
    if(sourceExecutionId){
     if(request.target.type==='trees.calculator'){
      if(port!==0||output.execution_id!==sourceExecutionId||output.port_kind!=='tree'
       ||output.tree?.complete!==true||output.sample_complete!==true)
       throw Object.assign(Error('Released tree calculator output execution changed or tree is incomplete'),{code:'NODE_READ_SCHEMA_CHANGED'});
      treeCalculatorOutput(output,sourceExecutionId);
      const actual=output.tree.schema;
      need(Array.isArray(actual)&&actual.every((field,index)=>typeof field?.path==='string'
       &&(index===0?field.path==='':field.path.startsWith('/'))&&typeof field.name==='string'
       &&typeof field.label==='string'&&typeof field.type==='string')
       &&new Set(actual.map(field=>field.path)).size===actual.length,
      'Complete schema with unique tree paths required for the observed tree calculator output');
      ports.push(output);continue;
     }
     need(port===0&&output.execution_id===sourceExecutionId,'Released table-to-tree output execution or port differs');
     if(output.port_kind!=='tree'||output.tree?.complete!==true||output.sample_complete!==true||!isDeepStrictEqual(output.tree.schema,schema))
      throw Object.assign(Error('Retained table-to-tree schema changed or tree is incomplete'),{code:'NODE_READ_SCHEMA_CHANGED'});
     ports.push(output);continue;
    }
    if(request.target.type==='trees.calculator'){
     treeCalculatorOutput(output,ctx.execution.execution_id);
     const actual=output.tree.schema;
     if(schema===null&&request.parameters.observed_schema===true){
      need(Array.isArray(actual)&&actual.every((field,index)=>typeof field?.path==='string'
       &&(index===0||field.path.startsWith('/'))&&typeof field.name==='string'
       &&typeof field.label==='string'&&typeof field.type==='string')
       &&new Set(actual.map(field=>field.path)).size===actual.length,
      'Complete schema with unique tree paths required for the observed tree calculator output');
     }else if(!isDeepStrictEqual(actual,schema)){
      throw Object.assign(Error('Retained tree calculator schema changed'),{code:'NODE_READ_SCHEMA_CHANGED'});
     }
     ports.push(output);continue;
    }
    if(output.port_kind==='tree'){
     need(request.target.type==='trees.from_json'&&typeof output.tree?.complete==='boolean'&&output.sample_complete===output.tree.complete
      &&JSON.stringify(output.tree.schema)===JSON.stringify(schema),'Retained tree schema changed');
     ports.push(output);continue;
    }
    const policy=operation.parameters.parameters.cross_table_policy;
    let materialized;
    if(policy){
     need(operation.parameters.target.type==='transform.cross_table'&&policy.kind==='crosstable_sliding'
      &&policy.configuration.category_mode==='sliding'&&port===0&&output.port_guid===policy.port_guid
      &&(existing||ctx.execution.execution_id!==policy.source_execution_id)
      &&['document_id','workflow_id','node_id'].every(k=>policy.node[k]===ctx.node[k]),'CrossTable reread owner/port differs');
     materialized=resolveCrossTableSchema(output.schema,policy.configuration);
    }
    ports.push({...output,schema:materialized?.columns??alignReadSchema(output.schema,schema),
     ...(materialized?{category_fields:materialized.category_fields}:{})});
   }
   return verified({effect_possible:true,status:ports.every(p=>p.sample_complete)?'complete':'partial',
    execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports,
    ...(javascript&&!existing?{javascript_source:{...request.parameters.javascript_source,
     source_operation_id:request.parameters.source_operation_id,settings_sha256:sourceReceipt.settings_sha256,
     policy:sourceReceipt.effective_source.policy}}:{})});
  },
  // Same-ID delivery retries return the original worker. Unknown browser effects
  // stay blocked; this route never restarts an uncertain execution automatically.
  verifyContinuation:async()=>false,
   releasePendingPhases:javascript?['read']:['finish','read'],
   async releasePending(state,{signal}={}){
    need((javascript?['read']:['finish','read']).includes(state.pending?.phase),'Only a stopped output-read finish or read can be released here');
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    enter({signal,deadline,document_id:state.request.document_id,
     workflow_ref:state.request.workflow_ref,node:state.node});
    return releasePendingNode({operation,channel,deadline,now,readReceipt:options.readReceipt});
   },
  ...(!javascript?{
   // Browser recovery runs the same proof for any stopped phase: the model, not
   // this driver, restored the page, and the proof rechecks the quiet graph.
   async recoveryReleasePending(state,{signal}={}){
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    enter({signal,deadline,document_id:state.request.document_id,
     workflow_ref:state.request.workflow_ref,node:state.node});
    return releasePendingNode({operation,channel,deadline,now,readReceipt:options.readReceipt});
   },
  }:{}),
 };
}

import {journalCopy} from './execution-journal.mjs';
import {outputMappingOrigin,outputMappingState,outputRecoveryCalculatorState,verifyOutputMappingFinish,outputRecoveryBoundary,sameOutputRecovery} from './node-output-mapping-recovery.mjs';
import {readCalculatorOutputMapping} from './calculator-output-source.mjs';
import {openCalculatorOutput} from './derived-output-page.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';
import {inputMappingOrigin,inputMappingState,inputMappingGraph,verifyInputMappingFinish,inputRecoveryBoundary,sameInputRecovery} from './node-input-mapping-recovery.mjs';
import {verifyCalculatorInlineSync} from './calculator-inline-mapping.mjs';
import {releaseNodeSchemaPreview} from './grouping-preflight.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {controlVariableMapping} from './variable-binding-parameters.mjs';
import {validateCalculatorParameters} from './calculator-parameters.mjs';
import {preflightCalculatorSource} from './calculator-preflight.mjs';
import {configureCalculator,previewCalculator,advanceCalculatorInputColumns} from './calculator-procedure.mjs';
import {rejectUnchangedCalculatorDraft,verifiedCalculatorSyntaxFailure,unknownFunctionHint} from './calculator-request-refusal.mjs';
import {calculatorConfigurationReadback} from './calculator-readback.mjs';
import {calculatorParametersSchema} from './node-api.mjs';
import {openPreparedWizard,inspectPendingWizardOpen} from './node-wizard-open.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {unaskedBefore} from './source-activation.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {configureOutputFields,configureOutputAutosync,configureRequestedOutputAutosync,reorderOutputFields,resolveConfiguredOutputMapping} from './port-mapping-procedure.mjs';
import {readOutputDefinitionPages} from './import-definition-pages.mjs';
import {alignReadSchema} from './node-read-contract.mjs';
import {readCollapseNativeOutput} from './collapse-native-output.mjs';
import {configureNodeTitle} from './text-import-procedure.mjs';
import {finishedImportSurface,verifyFinishedImportContinuation,verifyWaitingExecutionContinuation} from './node-import-continuation.mjs';
import {releasePendingNode,verifyRecoveredPendingNode,proveFinishLaunchRefused,NODE_RELEASE_BUDGET_MS} from './node-pending-release.mjs';

const requireValue=(ok,message)=>{if(!ok)throw Error(message);};
const verified=v=>({verified:true,cleanup_complete:true,effect_possible:false,...v});
const control=(s,key,verb)=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';'+key&&e.allowed_actions.includes(verb));requireValue(es.length===1,'Unique wizard control required: '+key);return es[0];};
export function calculatorOutputSources(configuration) {
 const replaced=new Set(configuration.expressions.filter(e=>e.replace).map(e=>e.name.toLowerCase()));
 return [...configuration.expressions.filter(e=>!e.intermediate),...configuration.input_fields.filter(f=>!replaced.has(f.name.toLowerCase()))]
  .map(f=>({name:f.name,label:f.label,type:f.type,used:true}));
}

export function createCalculatorNodeSupport(config) {return createTabularTransformNodeSupport(config);}

// Shared lifecycle for a tabular transformation with a separate output
// wizard. Type-specific code supplies configuration and derived-output hooks;
// graph ownership, execution, continuation and data reading remain shared.
export function createTabularTransformNodeSupport({targetOrigin,targetBuild,wait},implementation=null) {
 const nodeApplyHandlers=new Map([['transform.calculator',{revision:'calculator-v3-internal-2',modes:['expression'],output_wizard:'separate',
  configurationReadback:calculatorConfigurationReadback,parameter_schema:calculatorParametersSchema,
  validate:(p,m,r)=>{validateCalculatorParameters(p,m,r);
   requireValue(r.mappings.every(x=>(x.fields??x.changes??[]).every(f=>f.source?.kind==='configured_field'&&(x.direction==='output'||f.excluded!==true))),
    'Calculator mappings require configured field names; input exclusions are unsupported');},
  configure:(ctx,p,drivers)=>drivers.configureCalculator(ctx,p)}]]);
 if(implementation){nodeApplyHandlers.clear();nodeApplyHandlers.set(implementation.type,{
  revision:implementation.revision,modes:implementation.modes??[implementation.mode],output_wizard:'separate',
  configurationReadback:implementation.readback,parameter_schema:implementation.parameterSchema,
  ...(implementation.variableInputs?{variable_inputs:implementation.variableInputs}:{}),
  ...(implementation.bindingSchema?{binding_schema:implementation.bindingSchema}:{}),
  ...(implementation.fullUiOutput===true?{fullUiOutput:true}:{}),
  validate:implementation.validate,configure:(ctx,p,drivers)=>drivers.configureCalculator(ctx,p)});}
 const nodeApplyDriverFactory=options=>{
  const {operation,execute,onRecord,now,receiptOptions}=options;
  let channel,activeSignal,configured,mapping,columns,executionDriver,executionReceipt,multipleOutputs,preconfiguration,inputCheckpoint,outputCheckpoint,configurationGraph,openCheckpoint,finishStart,targetPreflight,processesChanged=false;
  const graphForRejection=async()=>{
   const g=await operation.nodeTargetAdapter.observe({document_id:operation.nodeApply.request.document_id,workflow_ref:operation.nodeApply.request.workflow_ref},operation.deadline);
   requireValue(g.complete===true&&g.document_id===operation.nodeApply.node.document_id&&g.workflow_ref.workflow_id===operation.nodeApply.node.workflow_id,'Complete calculator rollback graph required');
   return {document_id:g.document_id,workflow_id:g.workflow_ref.workflow_id,nodes:g.nodes.map(({ref,type,label,position,inputs,outputs})=>({ref,type,label,position,inputs,outputs})),links:g.links,foreign_links:g.foreign_links};
  };
  const configureProgress={};
  const graphForInput=async()=>inputMappingGraph(await operation.nodeTargetAdapter.observe({document_id:operation.nodeApply.request.document_id,
   workflow_ref:operation.nodeApply.request.workflow_ref},operation.deadline),operation.nodeApply.node);
  const recordInput=async(phase,details)=>{
   const e={operation_id:operation.id,action_key:'node.apply',action_revision:operation.nodeApply.request.contract_revision,phase,...details};
   const ack=await onRecord(e);requireValue(ack&&sameInputRecovery(journalCopy(e,ack),Object.fromEntries(Object.keys(e).map(k=>[k,ack[k]]))),'Input recovery journal acknowledgement differs');
  };
  const enter=ctx=>{activeSignal=ctx.signal;operation.deadline=ctx.deadline;
   channel??=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:4096,targetOrigin,targetBuild,
    signal:{throwIfAborted:()=>activeSignal?.throwIfAborted(),get aborted(){return activeSignal?.aborted;},get reason(){return activeSignal?.reason;}},preparedNodeContext:{document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node},
    wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});return channel;};
  const finishWizard=async (mode,port=false,definition,recovery)=>{
   const verb=mode==='execute'?'execute_wizard':'finish_wizard',key=mode==='execute'?'btnExecute':'btnDone';
   // Complete definition paging leaves the grid on its last addressed page.
   const offset=definition?Math.floor((definition.total_columns-1)/8)*8:0;
   const s=await channel.observe({condition:'calculator '+mode+' available',...(port?{outputColumnPage:{offset,limit:8},...(implementation?.type==='imports.excel'?{readMappings:true}:{})}:{}),ready:s=>s.wizard?.status==='observed'&&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';'+key&&e.allowed_actions.includes(verb))});
   if(recovery){
    const direction=recovery===outputCheckpoint?'output':'input';
    requireValue(s.wizard.stage===direction+'_mapping'&&sameInputRecovery(s.prepared_node_context,recovery.value.native_mapping.node_context),'Mapping owner changed before Done');
    recovery.wizard_root_ref=s.wizard.root_ref;await recordInput('node_'+direction+'_mapping_commit_prepared',{checkpoint:recovery});
   }
   try{await channel.perform({condition:'calculator '+mode,initialObservation:s,ready:s=>s.wizard?.status==='observed',identity:s=>s.prepared_node_context,
    resolve:s=>({verb,ref:control(s,key,verb).ref})});}
   catch(error){if(recovery){recovery.finish_reference=structuredClone(operation.lastReceipt);await recordInput('node_'+(recovery===outputCheckpoint?'output':'input')+'_mapping_finish_unresolved',{reference:recovery.finish_reference});}throw error;}
   if(recovery)recovery.finish_reference=structuredClone(operation.lastReceipt);
   const graph=await channel.observe({condition:'calculator returned to graph',ready:s=>s.wizard?.status==='absent'&&s.prepared_node_context?.surface==='graph'});
   return verified({effect_possible:true,mode,settings_applied:true,execution_started:false,node_context:graph.prepared_node_context});
  };
  return {
   ...(implementation?.inspectConfigure?{
    async inspectConfigure(state,{signal}={}){
     activeSignal=signal;operation.deadline=Math.min(state.deadline,state.configure_deadline,state.pending?.deadline??0);
     requireValue(channel&&typeof options.readReceipt==='function','Original configure channel/receipt reader missing');
     return implementation.inspectConfigure({channel,operation,progress:configureProgress,readReceipt:options.readReceipt,record:onRecord,now});
    },
    async verifyPendingConfigure(state,ctx){
     const proof=await this.inspectConfigure(state,ctx);
     requireValue(proof.verified===true,'Date/time configure continuation not verified');
     configureProgress.expected=structuredClone(proof.expected);
     delete configureProgress.pending;delete configureProgress.step;delete configureProgress.reference;
     operation.transportUncertain=false;
     return true;
    },
   }:{}),
   ...(!implementation||implementation.preflight?{async beforeTarget(ctx){
    targetPreflight=await (implementation?.preflight??preflightCalculatorSource)(options,ctx,{targetOrigin,targetBuild,wait});
    return targetPreflight;
   }}:{}),
   releaseBeforeTarget:ctx=>releaseNodeSchemaPreview(options,ctx,{targetOrigin,targetBuild,wait}),
   verifySource:async()=>verified({not_applicable:true,source_kind:'upstream_table'}),
   ...(implementation?.openRecovery?{async verifyPendingOpen(state,{signal}={}){
    activeSignal=signal;signal?.throwIfAborted();
    operation.deadline=Math.min(state.deadline,state.configure_deadline,state.pending.deadline);
    return inspectPendingWizardOpen({operation,checkpoint:openCheckpoint,channel,readReceipt:options.readReceipt,
     readGraph:graphForRejection,now,configurationObservation:implementation.configurationObservation});
   }}:{}),
   async openWizard(ctx) {
    enter(ctx);
    if(implementation?.openRecovery)openCheckpoint={graph:await graphForRejection(),step:operation.nodeStepSequence??0};
    // The generic Calculator takes its baseline in finishGraph, after its own preview. One before the wizard would only be thrown away.
    if(implementation){executionDriver=createNodeExecutionProcedure(channel,ctx.node);await executionDriver.prepare();}
    if(!implementation)configurationGraph=await graphForRejection();
    if(implementation?.beforeOpen){
     const before=await channel.observe({condition:'select owned node before internal preparation',ready:s=>s.prepared_node_context?.surface==='graph'});
     await selectPreparedGraphNode(channel,before,'select node before internal preparation',{refreshReplacedBody:true});
     preconfiguration=await implementation.beforeOpen(channel,operation.nodeApply.request,ctx.node);
    }
    const opening=await openPreparedWizard(channel);
    if(implementation?.afterOpen)await implementation.afterOpen(channel,operation.nodeApply.request);
    else if(!implementation)await advanceCalculatorInputColumns(channel,operation.nodeApply.request);
    const opened=await channel.observe(implementation?.configurationObservation??{condition:'calculator expression page',readCalculator:true,ready:s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true});
    return verified({effect_possible:true,node_context:opened.prepared_node_context,...(preconfiguration?{preconfiguration}: {}),
     ...(['trees.to_table','control.condition'].includes(implementation?.type)?{node_was_inactive:opening.node_was_inactive,deactivation_required:opening.deactivation_required}:{})});
   },
   async configureCalculator(ctx,p) {
    enter(ctx);
    if(implementation){
     if(implementation.inspectConfigure){configureProgress.signature??=operation.nodeApply.signature;configureProgress.node??=structuredClone(operation.nodeApply.node);}
     try{
      const changed=await implementation.configure(channel,p,{request:operation.nodeApply.request,inputMapping:operation.nodeApply.phases.find(p=>p.phase==='input_mapping')?.value?.native_mapping,preconfiguration,
       ...(implementation.bindingSchema?{bindingSource:operation.variableBindingSource,bindingMapping:controlVariableMapping(operation)}:{}),
       ...(implementation.type==='transform.col_union_data'?{inputMappings:operation.nodeApply.phases.find(p=>p.phase==='input_mapping')?.value?.ports}:{}),
       ...(implementation.inspectConfigure?{progress:configureProgress}:{})});configured=changed.configuration;processesChanged=changed.processes_changed===true;return changed;
     }catch(error){
      if(implementation.inspectConfigure&&configureProgress.pending){
       configureProgress.step=channel.lastPreparedStep;configureProgress.reference=structuredClone(operation.lastReceipt);
      }
      throw error;
     }
    }
    const request=operation.nodeApply.request;
    let baseline;
    const changed=await configureCalculator(channel,p,{newNode:request.target.kind==='new',
     createdByOperation:operation.nodeApply.phases?.find(p=>p.phase==='target')?.value?.target?.created===true,
     captureBaseline:s=>{baseline=s;},
     recoverRejectedRequest:request.target.kind==='existing'&&request.inputs.length===0&&request.mappings.length===0});configured=changed.configuration;
    // Close discards this editor draft directly. Next can validate a formula or
    // synchronize a derived port, neither of which is needed for cancellation.
    if(operation.nodeApply.request.finish==='close')return verified({...changed});
    let previewValidation;
    try{previewValidation=await previewCalculator(channel);
     const validated=await channel.observe({condition:'calculator Next after preview',readCalculator:true,ready:s=>s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true});
     await channel.perform({condition:'validate calculator expressions and advance',initialObservation:validated,ready:s=>s.wizard?.stage==='calculator',identity:()=>ctx.node,
     resolve:s=>({verb:'wizard_step',ref:control(s,'btnNext','wizard_step').ref,expected_stage:['output_mapping','done']})});}
    catch(error){
     if(!operation.transportUncertain&&operation.cleanupConfirmed===true&&verifiedCalculatorSyntaxFailure(error,baseline)) {
      error.message='Calculator formula error; computed fields: '+configured.expressions.map(e=>e.name).join(', ')+'. '+unknownFunctionHint(error.receipt.error.message)+error.receipt.error.message;
      await rejectUnchangedCalculatorDraft(channel,baseline,error,{syntax:true,graphBefore:configurationGraph,readGraph:graphForRejection});
     }
     throw error;
    }
    let inlineMapping;
    const destination=await channel.observe({condition:'calculator validated destination',ready:s=>['output_mapping','done'].includes(s.wizard?.stage)});
    if(destination.wizard.stage==='output_mapping'){
     const ready=s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true
      &&s.node_mapping.mapping_wizard==='DerivedDataSourceMappingEngineOutputPortWizard';
     const before=await channel.observe({condition:'calculator conditional output mapping',readMappings:true,ready});
     const native=before.node_mapping;resolveConfiguredOutputMapping({direction:'output',port:0},calculatorOutputSources(configured),native);
     const linked=native.target_fields.map(f=>(f.source??f.exclusion_source)?.record_id);
     requireValue(linked.every(Boolean),'Conditional calculator output has an unbound field');
     const missing=native.source_fields.filter(f=>!linked.includes(f.record_id));
     requireValue(missing.every(f=>f.required===true&&p.expressions.some(e=>e.target.kind==='new'&&e.name===f.name)),
      'Only newly requested expressions may need conditional output synchronization');
     let after=before;
     if(missing.length){
      await channel.perform({condition:'include requested calculator fields in retained output',initialObservation:before,ready,identity:()=>ctx.node,
       resolve:s=>({verb:'click',ref:control(s,'DerivedDataSourceMappingEngineOutputPortWizard;btnSyncThroughColumns','click').ref})});
      after=await channel.observe({condition:'calculator conditional output synchronized',readMappings:true,ready});
      verifyCalculatorInlineSync(native,after.node_mapping,missing);
     }
     inlineMapping={before:native,after:after.node_mapping,added_sources:missing.map(f=>f.name)};
     await channel.perform({condition:'complete calculator conditional mapping',initialObservation:after,ready,identity:()=>ctx.node,
      resolve:s=>({verb:'wizard_step',ref:control(s,'btnNext','wizard_step').ref,expected_stage:'done'})});
    }
    const done=await channel.observe({condition:'calculator syntax accepted on completion page',ready:s=>s.wizard?.stage==='done'});
    return verified({...changed,effect_possible:true,syntax_validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context},preview_validation:previewValidation,configuration:configured,...(inlineMapping?{inline_mapping:inlineMapping}:{})});
   },
   async mapPorts(mappings,ctx) {
    if(ctx.receipt_id===operation.id+':input_mapping'){
     // Even an unchanged input wizard's Done may synchronize/reorder fields.
     // Cancellation must never open and commit that separate settings form.
     if(operation.nodeApply.request.finish==='close'){
      requireValue(mappings.length===0,'Close cannot commit input mappings');
      return verified({not_applicable:true,mappings:[]});
     }
     enter(ctx);
     const request=operation.nodeApply.request;
     // The graph is read on the scenario surface, before the input wizard opens.
     let inputGraph=null;
     if(implementation?.skipInputMapping&&(request.target.kind==='existing'||request.inputs.length===0&&mappings.length===0)){
      const graph=inputGraph=await operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline);
      if(request.inputs.length===0&&mappings.length===0&&implementation.skipInputMapping(graph,ctx.node))return verified({not_applicable:true,mappings:[]});
     }
     if(implementation?.beforeInput)await implementation.beforeInput(options,ctx,{targetOrigin,targetBuild,channel,finishWizard});
     if(implementation?.configureInputs)return implementation.configureInputs(channel,mappings,ctx,operation.nodeApply.request,finishWizard,
      {inputCount:operation.colUnionInputCount,preflight:targetPreflight,replaced:(operation.targetPhase?.replacements??[]).map(r=>r.created.input)});
     let recoveryGraph=(!implementation||implementation.inputMappingRecovery)?await graphForInput():null;
     await channel.openInputPort(0);
     const ready=s=>s.wizard?.stage==='input_mapping'&&s.node_mapping?.verified===true;
     let s;
     try{s=await channel.observe({condition:'calculator incoming port schema',readMappings:true,ready});}
     catch(error){
      // D47: after an upstream type change and its restoration Loginom keeps the saved field and the twin it added
      // both bound to one source; the input never reads as a complete mapping. Refuse that exact state with a route.
      // The twin comes from the retyped check above: opening this port while the type differs lets Loginom autosync
      // add it, and the Cancel that discards the draft does not remove it (a side effect of that probe).
      if(request.target.kind!=='existing'||error?.name!=='NodeReadinessTimeout'||error.condition!=='calculator incoming port schema')throw error;
      const stuck=await channel.observe({condition:'calculator incoming port duplicate source',readMappings:true,
       ready:s=>s.wizard?.stage==='input_mapping'&&s.node_mapping?.reason==='mapping_duplicate_source'&&s.node_mapping.duplicates?.length>0}).catch(()=>null);
      if(!stuck)throw error;
      const duplicates=stuck.node_mapping.duplicates,closed=await closePreparedWizard(channel);
      requireValue(closed?.verified===true&&closed.settings_applied===false&&closed.draft_discarded===true,
       'Duplicate input refusal: the untouched input draft was not discarded');
      const phase='tabular_input_duplicate_source_refused',proof={verified:true,settings_unchanged:true,cleanup_complete:true,duplicates,closed};
      const saved=await onRecord({operation_id:operation.id,action_key:'node.apply',phase,node:ctx.node,proof});
      requireValue(saved?.phase===phase&&JSON.stringify(saved.proof)===JSON.stringify(proof),'Input refusal was not durably acknowledged');
      const refusal=Error('Saved input '+duplicates.map(d=>'field '+d.name+' and the field '+d.twin+' that Loginom added for it are both bound to upstream '+d.source).join('; ')
       +'. Loginom keeps both after the upstream type is restored, so this input cannot be read or committed, and this request cannot remove the added field. The input draft was closed unchanged.');
      refusal.nodePhaseRefusal={phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:phase,proof:{duplicates}};
      throw refusal;
     }
     // A saved input field the node still uses is orphaned when its upstream
     // field changes type (A13 №2: region_code string -> integer). Loginom
     // keeps it unbound with the old type and binds the retyped source to a
     // new autosynced field (COL10). Neither an Execute (it fails: port not
     // configured), input Done nor this request can bind it again, so close
     // the untouched draft and refuse before any commit or launch. Only that
     // exact signature refuses: every unbound field has such a twin. Other
     // unbound fields keep the materialization below.
     if(request.target.kind==='existing'){
      const {source_fields:sources,target_fields:targets}=s.node_mapping,unbound=targets.filter(t=>!t.source);
      const retyped=unbound.flatMap(t=>{
       const source=sources.find(f=>f.name===t.name);if(!source||source.type===t.type)return [];
       const twins=targets.filter(o=>o.source&&o.source.record_id===source.record_id&&o.source.field_id===source.field_id);
       return twins.length===1&&twins[0].name!==source.name&&twins[0].type===source.type
        ?[{name:t.name,type:t.type,source_type:source.type,bound_as:twins[0].name}]:[];
      });
      if(retyped.length&&retyped.length===unbound.length){
       const closed=await closePreparedWizard(channel);
       requireValue(closed?.verified===true&&closed.settings_applied===false&&closed.draft_discarded===true,
        'Retyped input refusal: the untouched input draft was not discarded');
       const phase='tabular_input_retyped_refused',proof={verified:true,settings_unchanged:true,cleanup_complete:true,retyped,closed};
       const saved=await onRecord({operation_id:operation.id,action_key:'node.apply',phase,node:ctx.node,proof});
       requireValue(saved?.phase===phase&&JSON.stringify(saved.proof)===JSON.stringify(proof),'Input refusal was not durably acknowledged');
       const error=Error('Saved input '+retyped.map(f=>'field '+f.name+' ('+f.type+') lost its source: upstream '+f.name+' is now '+f.source_type
        +' and Loginom bound it as new input field '+f.bound_as).join('; ')
        +'. Loginom cannot execute this node until that field is bound ("port not configured"), and this request cannot rebind or retype a saved input field. The input draft was closed unchanged.');
       error.nodePhaseRefusal={phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:phase,proof:{retyped}};
       throw error;
      }
     }
     // Until the chain through this node has run in this session, Loginom may
     // know only part of the upstream schema (a Join exposes just its key), so
     // saved input fields show no connected source. Committing or comparing that
     // partial state misreports links as lost and the output schema as changed.
     // Discard the untouched input draft, run the saved configuration once
     // (Loginom executes the chain first) and read the input again.
     let materialization=null;
     const unconnected=s.node_mapping.target_fields.filter(f=>!f.source).length;
     // A reopened, unexecuted package shows a linked input with no fields at all (D5b). Only a Python node may
     // have no link here; any other node without one is refused by its own failed run below.
     // A requested input column edit needs the same whole schema, so it does not skip the run.
     const empty=request.target.kind==='existing'&&!unconnected
      &&!s.node_mapping.source_fields.length&&!s.node_mapping.target_fields.length
      &&(implementation?.type!=='programming.python'||inputGraph?.links?.filter(l=>l.target===ctx.node.node_id&&l.input===0).length===1);
     // A source that has run shows all its fields here, so a field that is not among them is gone and the saved settings can only fail.
     const {source_fields:present,target_fields:used}=s.node_mapping;
     const gone=implementation?.lostInput&&present.length&&operation.activatedSources?.has(request.inputs.find(i=>i.input===0)?.source.node_id)?used.filter(f=>!f.source&&!present.some(p=>p.name===f.name)).map(f=>f.name):[];
     const kept=gone.length?implementation.lostInput(request,gone,present):null;
     // A REST whose URL encoder was just replaced lost these columns for good: the saved run would only fail on them.
     if(request.target.kind==='existing'&&(unconnected>0&&(!gone.length||kept)||empty)&&!operation.restQueryInput){
      const closed=await closePreparedWizard(channel);
      requireValue(closed?.verified===true&&closed.settings_applied===false&&closed.draft_discarded===true,
       'Input materialization: the untouched input draft was not discarded');
      const refuse=async(message,extra)=>{
       const phase='tabular_input_materialization_failed',proof={verified:true,settings_unchanged:true,cleanup_complete:true,closed,...extra};
       const saved=await onRecord({operation_id:operation.id,action_key:'node.apply',phase,node:ctx.node,proof});
       requireValue(saved?.phase===phase&&JSON.stringify(saved.proof)===JSON.stringify(proof),'Input materialization refusal was not durably acknowledged');
       const error=Error((extra.gone?'':'Input materialization: ')+message);
       error.nodePhaseRefusal={phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:phase,proof};
       throw error;
      };
      if(kept)await refuse(kept,{gone});
      if(request.finish==='done'&&(operation.skippedSource||unaskedBefore(await operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline),ctx.node.node_id)))
       await refuse('this node has to run once before its input fields can be read, and Loginom would first run what stands before it, which may send data or run a program. '
        +'finish:"done" does not start that, so nothing was changed. Repeat this request with finish:"execute" and a NEW operation_id. The application asks the user about exports itself; REST, SOAP, database and program nodes run without a question.',{run_unasked:true});
      const driver=createNodeExecutionProcedure(channel,ctx.node);await driver.prepare();
      const launched=await finishConfiguredGraph(channel,driver,'execute',ctx.node);
      const execution=await driver.waitCompleted();
      // D46: Loginom ran the saved configuration and reported a verified failure (for example a node on an inactive
      // Condition branch). The untouched input draft was discarded before the run, so the settings are unchanged:
      // refuse with a route instead of leaving an unknown effect.
      if(execution?.verified===true&&execution.status==='failed'&&execution.failure_verified===true&&execution.cleanup_complete===true)
       await refuse('Loginom could not run the saved configuration of this node ('+(execution.error?.message||'failed')+'), so its input fields were not read and its settings are unchanged. If the node is on a Condition branch that the current variable value leaves inactive, set the variable value that activates this branch, execute the Condition, then repeat this request with a NEW operation_id. Otherwise fix the failing upstream node first.',
        {execution:{execution_id:execution.execution_id,error:execution.error??null}});
      requireValue(execution?.verified===true&&execution.owner_verified===true&&execution.status==='completed',
       'Input materialization: the saved configuration did not execute successfully (status '+String(execution?.status)+')');
      materialization={reason:empty?'empty_input_fields':'unconnected_input_fields',unconnected_before:unconnected,
       sources_before:s.node_mapping.source_fields.length,execution_id:launched.execution_id};
      await onRecord({operation_id:operation.id,action_key:'node.apply',phase:'node_input_materialized',node:ctx.node,...materialization});
      if(recoveryGraph)recoveryGraph=await graphForInput();
      await channel.openInputPort(0);
      s=await channel.observe({condition:'incoming port schema after input materialization',readMappings:true,ready});
      requireValue(!empty||s.node_mapping.target_fields.length>0,'Input materialization: the input still has no fields after the run');
     }
     const requested=mappings[0]??{direction:'input',port:0},sources=s.node_mapping.source_fields.map(f=>({...f,used:true}));
     let resolved=resolveConfiguredOutputMapping(requested,sources,s.node_mapping);const changes=[];
     await implementation?.validateInput?.(operation.nodeApply.request.parameters,resolved,s.node_mapping,
       {channel,record:onRecord,operationId:operation.id,request:operation.nodeApply.request});
     if(requested.fields||requested.changes){
      const edited=await configureOutputFields(channel,requested,sources);changes.push(edited);
      if(edited.edits?.some(e=>e.added))resolved=resolveConfiguredOutputMapping(requested,sources,edited.definition);
     }
     if(resolved.fields)changes.push(await reorderOutputFields(channel,resolved.fields.map(f=>f.current.record_id)));
     if(requested.autosync!==undefined)changes.push(await configureOutputAutosync(channel,requested.autosync));
     s=await channel.observe({condition:'configured incoming port readback',readMappings:true,ready});
     const native_mapping=s.node_mapping,definition=await readOutputDefinitionPages(channel,{expectedCount:native_mapping.target_fields.length});
     requireValue(definition.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===native_mapping.target_fields[i][k])),'Incoming port definition differs');
     if(recoveryGraph)inputCheckpoint={node:structuredClone(ctx.node),origin:inputMappingOrigin(targetOrigin),build:targetBuild,graph:recoveryGraph,
      mapping:inputMappingState(native_mapping,ctx.node),value:structuredClone({native_mapping,definition,changes,source_identity_verified:true}),attempts:0};
     const finish=await finishWizard('done',true,definition,inputCheckpoint);
     return verified({effect_possible:true,native_mapping,definition,changes,finish,source_identity_verified:true,
      ...(materialization?{input_materialization:materialization}:{})});
    }
    enter(ctx);requireValue(configured,'Configured calculator missing');
    if(implementation?.configureAllOutputs){multipleOutputs=await implementation.configureAllOutputs(channel,configured,operation.nodeApply.request.parameters,mappings,finishWizard);return multipleOutputs;}
    // CrossTable generates its output only on Execute. This internal hook is
    // restricted to that component; all existing handlers keep strict mappings.
    if(implementation?.type==='transform.cross_table'&&implementation.materializedSchema){
     if(mappings.length||operation.nodeApply.request.target.kind==='existing'&&operation.nodeApply.request.finish==='execute'){
      requireValue(operation.nodeApply.request.finish==='execute','CrossTable output edits require fresh execution');
      if(processesChanged){executionDriver=createNodeExecutionProcedure(channel,ctx.node);await executionDriver.prepare();}
      const firstFinish=await finishConfiguredGraph(channel,executionDriver,'execute',ctx.node);
      const firstExecution=await executionDriver.waitCompleted();
      requireValue(firstExecution.verified===true&&firstExecution.owner_verified===true,'Owned initial materialization required');
      await channel.openOutputPort(0);
      const {showMissingValuesMappingTable}=await import('./missing-values-output.mjs');
      await showMissingValuesMappingTable(channel);
      let s=await channel.observe({condition:'owned materialized CrossTable output',readMappings:true,
       ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true&&s.node_mapping.source_identity_verified===true});
      const sources=s.node_mapping.source_fields.map(f=>({...f,used:true}));
      requireValue(sources.every(f=>f.required===true),'CrossTable required source inventory changed');
      implementation.materializedSchema(sources.map((f,index)=>({...f,index})),configured,{node:ctx.node,execution:firstExecution});
      const requested=mappings[0]??{direction:'output',port:0},changes=[];
      resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
      await configureRequestedOutputAutosync(channel,requested,changes);
      if(requested.fields||requested.changes)changes.push(await configureOutputFields(channel,requested,sources));
      s=await channel.observe({condition:'CrossTable output edits before order',readMappings:true,ready:s=>s.node_mapping?.verified===true});
      const resolved=resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
      if(resolved.fields)changes.push(await reorderOutputFields(channel,resolved.fields.map(f=>f.current.record_id)));
      s=await channel.observe({condition:'CrossTable output mapping readback',readMappings:true,ready:s=>s.node_mapping?.verified===true});
      mapping=s.node_mapping;
      requireValue(mapping.target_fields.length===sources.length&&mapping.target_fields.every(f=>!f.excluded&&f.source),
       'CrossTable cannot omit mandatory output sources');
      const definition=await readOutputDefinitionPages(channel,{expectedCount:mapping.target_fields.length});
      requireValue(definition.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===mapping.target_fields[i][k])),
       'CrossTable mapping rendered definition differs');
      const finish=await finishWizard('done',true,definition);
      configured={...configured,output_mapping:mapping};
      // The final Execute gets a new baseline. Both executions consume this
      // operation's original deadline; neither is an unknown-effect retry.
      executionDriver=createNodeExecutionProcedure(channel,ctx.node);await executionDriver.prepare();
      return verified({effect_possible:true,node_context:configured.node_context,native_mapping:mapping,definition,changes,finish,
       initial_materialization:{finish:firstFinish,execution:firstExecution},source_identity_verified:true});
     }
     return verified({deferred_schema:true,node_context:configured.node_context,
      scope:'schema_not_materialized_before_execution',settings_applied:false});
    }
    const outputRecoveryGraph=!implementation?await graphForInput():null;
    await channel.openOutputPort(0);
    const ready=s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true;
    if(implementation){
     const result=await implementation.configureOutput(channel,configured,operation.nodeApply.request.parameters,mappings[0]??{},operation.nodeApply.request);
     mapping=result.native_mapping;columns=mapping.target_fields.filter(f=>!f.excluded);
     const definition=await readOutputDefinitionPages(channel,{expectedCount:mapping.target_fields.length});
     requireValue(definition.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===mapping.target_fields[i][k])),'Derived output definition differs');
     const finish=await finishWizard('done',true,definition);return verified({...result,effect_possible:true,definition,finish,source_identity_verified:true});
    }
    const sources=calculatorOutputSources(configured);
    const opened=await openCalculatorOutput(channel,sources),changes=opened.changes;let s=opened.state;
    resolveConfiguredOutputMapping({direction:'output',port:0},sources,s.node_mapping);
    if(mappings.length) {
     const requested=mappings[0],resolved=resolveConfiguredOutputMapping(requested,sources,s.node_mapping);
     if(requested.fields||requested.changes)changes.push(await configureOutputFields(channel,requested,sources));
     if(resolved.fields){
      const current=await channel.observe({condition:'output identities after field edits',readMappings:true,ready});
      const updated=resolveConfiguredOutputMapping(requested,sources,current.node_mapping);
      changes.push(await reorderOutputFields(channel,updated.fields.map(f=>f.current.record_id)));
     }
     await configureRequestedOutputAutosync(channel,requested,changes);
    }
    s=await channel.observe({condition:'configured calculator output mapping readback',readMappings:true,ready});mapping=s.node_mapping;
    const active=mapping.target_fields.filter(f=>!f.excluded),definition=await readOutputDefinitionPages(channel,{expectedCount:mapping.target_fields.length});
    requireValue(definition.fields.length===mapping.target_fields.length&&definition.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===mapping.target_fields[i][k])),
     'Rendered calculator output mapping differs from native fields');columns=active;
    outputCheckpoint={node:structuredClone(ctx.node),origin:outputMappingOrigin(targetOrigin),build:targetBuild,graph:outputRecoveryGraph,
     mapping:outputMappingState(mapping,ctx.node),calculator:outputRecoveryCalculatorState(configured,ctx.node),
     value:structuredClone({native_mapping:mapping,definition,changes,source_identity_verified:true}),attempts:0};
    const finish=await finishWizard('done',true,definition,outputCheckpoint);
    return verified({effect_possible:true,native_mapping:mapping,definition,changes,finish,source_identity_verified:true});
   },
   async finish(mode,ctx){
    enter(ctx);if(mode==='close')return closePreparedWizard(channel);requireValue(mode==='done','Separate calculator port requires intermediate Done');
    // An explicit caption equal to the native default skips the graph rename
    // (node-target.mjs:418), so «Автоматическая метка» stays and Done re-derives
    // it (LAB-2024). Where the Done page renders the native title, keep target.label
    // as the custom title; for every type verify the committed graph caption.
    const label=operation.nodeApply.request.target?.label;
    if(label!==undefined){
     const page=await channel.observe({condition:'node Done title before commit',ready:s=>s.wizard?.status==='observed'
      &&s.ui.elements.some(e=>e.tid===s.wizard.root_tid+';btnDone'&&e.allowed_actions.includes('finish_wizard'))});
     const title=page.wizard.stage==='done'&&page.wizard.completion?.ready===true?page.wizard.completion.fields:null;
     if(title&&(title.label_mode.value!=='Пользовательская метка'||title.label.value!==label))
      await configureNodeTitle(channel,{mode:'custom',label},{subject:'Node',maxLength:200});
    }
    const result=await finishWizard(mode);
    if(label!==undefined){
     const g=await operation.nodeTargetAdapter.observe({document_id:operation.nodeApply.request.document_id,workflow_ref:operation.nodeApply.request.workflow_ref},ctx.deadline,ctx.signal);
     const nodes=g.complete===true?g.nodes.filter(n=>n.ref.node_id===ctx.node.node_id):[];
     requireValue(nodes.length===1&&nodes[0].label===label,'NODE_LABEL_NOT_PRESERVED: Done left caption '+JSON.stringify(nodes[0]?.label??null)+' instead of target.label');
    }
    if(implementation?.afterDone)result.bindings=await implementation.afterDone(channel,operation.nodeApply.request,configured,{options,ctx,readGraph:()=>operation.nodeTargetAdapter.observe({document_id:operation.nodeApply.request.document_id,workflow_ref:operation.nodeApply.request.workflow_ref},ctx.deadline,ctx.signal)});
    return result;
   },
   async finishGraph(mode,ctx){
    enter(ctx);
    finishStart??=operation.nodeStepSequence??0;
    if(mode==='execute'&&(!implementation||implementation.executionBaselineAfterConfigure?.(operation.nodeApply.request)===true)){
     // Preview and opt-in node configuration can create native process groups.
     // Capture them after port commits, before the one final graph launch.
     executionDriver=createNodeExecutionProcedure(channel,ctx.node);
     await executionDriver.prepare();
    }
    if(mode==='execute'&&implementation?.keepExecutionConsoleOpen===true){
     // REST progress repaints the toolbar while HTTP is running. Prepare the
     // existing pinned console before launch, rather than opening it afterward.
     executionDriver=createNodeExecutionProcedure(channel,ctx.node);
     await executionDriver.prepare({keepConsoleOpen:true});
     await channel.revealGraphNode();
    }
    let training;
    if(mode==='execute'&&implementation?.beforeGraphExecute){
     const result=await implementation.beforeGraphExecute(options,ctx,configured,channel);
     if(result?.training){training=result.training;executionDriver=createNodeExecutionProcedure(channel,ctx.node,{allowDeactivate:true});await executionDriver.prepare();}
    }
    // Closing the inspected LinReg apply draft asynchronously replaces its SVG
    // body. Settle that selection by reading, before issuing the first click;
    // retain the original observation/operation deadlines and gesture guards.
    const settleApply=['datamining.lin_regression','datamining.log_regression','preprocessing.binning','preprocessing.coarse_classes','datamining.clustering','research.factor_analysis'].includes(implementation?.type)&&operation.nodeApply.request.mode==='apply';
    const selection=s=>s.ui.elements.filter(e=>
     (e.tid===s.prepared_node_context.tid&&e.graph_node?.part==='body'
      ||e.tid===s.prepared_node_context.tid+';Label;Label'&&e.graph_node?.part==='label')
     &&e.allowed_actions.includes('click')&&e.interaction?.state==='point_observed');
    const graph=await channel.observe({condition:'calculator graph ready after port commit',
     ready:s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'
      &&(!settleApply||s.prepared_node_context.locked===false
       &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===ctx.node[k])&&selection(s).length>0),
     ...(settleApply?{confirmIdentity:s=>({node:s.prepared_node_context,
      selection:selection(s).map(({ref,signature,bounding_box,interaction})=>({ref,signature,bounding_box,interaction}))})}:{})});
    // Loginom can leave a visible port without an SVG shape after port Done.
    // The normal node selection redraws it before the next graph checkpoint.
    // D53: Loginom can also replace the settled SVG body after Done (Variables calculator, Grouping, Variables union):
    // every type reselects a proved replacement of this same prepared body, once.
    await selectPreparedGraphNode(channel,graph,'select configured calculator after port commit',{refreshReplacedBody:true});
    const finish=await finishConfiguredGraph(channel,executionDriver,mode,ctx.node);
    if(training)finish.training=training;
    if(mode==='execute')finish.continuation_surface=finishedImportSurface(await channel.observe({
     condition:'calculator graph execution continuity checkpoint',readProcesses:true,readOutputs:true,
     ready:s=>s.prepared_node_context?.surface==='graph'&&s.node_processes?.verified===true&&s.node_outputs?.verified===true}));
    return finish;
   },
   async waitExecution(ctx){
    enter(ctx);requireValue(executionDriver,'Calculator execution driver is missing');
    try{executionReceipt=await executionDriver.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal});}
    catch(error){
     if(!ctx.stopSignal?.aborted||error!==ctx.stopSignal.reason||operation.transportUncertain)throw error;
     const saved=await onRecord({phase:'node_server_stop_requested',operation_id:operation.id,
      execution:structuredClone(ctx.execution),node:structuredClone(ctx.node)});
     requireValue(saved?.phase==='node_server_stop_requested'&&saved.operation_id===operation.id
      &&saved.execution?.execution_id===ctx.execution.execution_id,'Calculator stop request was not durably acknowledged');
     return executionReceipt=await executionDriver.stop();
    }
    return executionReceipt;
   },
   async readOutput(read,ctx) {
    enter(ctx);requireValue(executionReceipt?.verified&&executionReceipt.owner_verified&&executionReceipt.execution_id===ctx.execution.execution_id,'Calculator execution proof missing');
    if(!read.ports.length)return verified({status:'complete',ports:[],execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id});
    if(read.coverage==='full'&&implementation?.nativeFullOutput===true){
     const output=await readCollapseNativeOutput(channel,read,ctx,{...options,nativeExecutionProof:executionReceipt},{targetOrigin,targetBuild},implementation.type==='transform.cross_table'?configured:null);
     if(implementation.type==='transform.cross_table'){const materialized=implementation.materializedSchema(output.ports[0].schema,configured,{node:ctx.node,execution:ctx.execution});output.ports[0].category_fields=materialized.category_fields;}
     return output;
    }
    if(read.coverage==='full')requireValue(implementation?.fullUiOutput===true&&read.sample_rows===100,
     'Full bounded UI output is unavailable for this handler');
    if(implementation?.readOutputs){requireValue(multipleOutputs?.verified,'Verified output schemas missing');return implementation.readOutputs(channel,read,{...ctx,portExecution:executionReceipt},multipleOutputs);}
    const {output}=await channel.readOutputPort({port:0,execution:executionReceipt,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
    const materialized=implementation?.type==='transform.cross_table'&&implementation.materializedSchema
     ?implementation.materializedSchema(output.schema,configured,{node:ctx.node,execution:ctx.execution}):null;
    const expected=materialized?(configured.output_mapping?.target_fields??materialized.columns):columns;
    if(mapping?.autosync!==true)
     requireValue(output.schema.every((field,index)=>field.name===expected[index]?.name),'Output field order differs from the configured output');
    const aligned=alignReadSchema(output.schema,expected);
    output.schema=output.schema.map((field,index)=>({...field,data_kind:aligned[index].data_kind}));
    if(materialized)output.category_fields=materialized.category_fields;
    if(read.coverage==='full')requireValue(output.sample_complete===true&&output.sample_rows===output.row_count
     &&!output.limitations?.length,'Full bounded UI output exceeds the readable row/cell/byte window');
    return verified({effect_possible:true,status:output.sample_complete?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports:[output]});
   },
   ...((!implementation||implementation.inputMappingRecovery)?{
    async inspectInputMapping({readReceipt,signal}){
     const state=inputRecoveryBoundary(operation,now);requireValue(inputCheckpoint?.finish_reference?.action_key==='ui.act','Original input Done reference unavailable');
     activeSignal=signal;signal?.throwIfAborted();operation.deadline=Math.min(state.deadline,state.configure_deadline,state.pending.deadline,now()+45000);
     requireValue(!inputCheckpoint.probe_pending,'Mapping inspection gesture remains unresolved; inspect the owned UI before further action');
     verifyInputMappingFinish(inputCheckpoint,await readReceipt(inputCheckpoint.finish_reference));
     requireValue(sameInputRecovery(await graphForInput(),inputCheckpoint.graph),'Input source or target changed after Done; restore the original graph before resume');
     return {available:true,phase:'input_mapping',receipt_id:inputCheckpoint.finish_reference.id,
      verification:'completed_input_done_requires_mapping_probe',execution_started:false};
    },
    async recoverInputMapping({readReceipt,signal}){
     await this.inspectInputMapping({readReceipt,signal});
     requireValue(inputCheckpoint.attempts<2,'Input mapping probe budget exhausted');
     inputCheckpoint.attempts++;inputCheckpoint.probe_pending=true;
     let opened=false,observed,cancelled;
     try{
      await channel.openInputPort(0);opened=true;
      const s=await channel.observe({condition:'recovery reads committed input mapping without edits',readMappings:true,
       ready:s=>s.wizard?.stage==='input_mapping'&&s.node_mapping?.verified===true});observed=s.node_mapping;
     }finally{
      if(opened){cancelled=await closePreparedWizard(channel);inputCheckpoint.probe_pending=false;}
     }
     await recordInput('node_input_mapping_recovery_checked',{observed,cancelled,expected:inputCheckpoint.mapping});
     requireValue(sameInputRecovery(inputMappingState(observed,inputCheckpoint.node),inputCheckpoint.mapping),'Committed mapping differs; restore the declared mapping before retrying the same operation');
     requireValue(sameInputRecovery(await graphForInput(),inputCheckpoint.graph),'Input graph changed during verification');
     inputCheckpoint.probe_verified=true;
     return verified({...structuredClone(inputCheckpoint.value),effect_possible:true,
      finish:verified({effect_possible:true,mode:'done',settings_applied:true,execution_started:false,node_context:cancelled.node_context}),
      recovery:{verified:true,finish_receipt_id:inputCheckpoint.finish_reference.id,observed_mapping:observed,probe_cancel:cancelled}});
    },
   }:{}),
   ...(!implementation?{
    async inspectOutputMapping({readReceipt,signal}){
     const state=outputRecoveryBoundary(operation,now);requireValue(outputCheckpoint?.finish_reference?.action_key==='ui.act','Original output Done reference unavailable');
     activeSignal=signal;signal?.throwIfAborted();operation.deadline=Math.min(state.deadline,state.configure_deadline,state.pending.deadline,now()+45000);
     requireValue(!outputCheckpoint.probe_pending,'Output inspection gesture remains unresolved');
     verifyOutputMappingFinish(outputCheckpoint,await readReceipt(outputCheckpoint.finish_reference));
     requireValue(sameOutputRecovery(await graphForInput(),outputCheckpoint.graph),'Output source or target changed after Done');
     return {available:true,phase:'output_mapping',receipt_id:outputCheckpoint.finish_reference.id,
      verification:'completed_output_done_requires_configuration_and_mapping_probe',execution_started:false};
    },
    async recoverOutputMapping({readReceipt,signal}){
     await this.inspectOutputMapping({readReceipt,signal});
     requireValue(outputCheckpoint.attempts<2,'Output mapping probe budget exhausted');
     outputCheckpoint.attempts++;outputCheckpoint.probe_pending=true;
     let opened=false,observed,cancelled,calculator;
     try{
      const graph=await channel.observe({condition:'recovery calculator before read-only inspection',ready:s=>s.prepared_node_context?.surface==='graph'});
      await selectPreparedGraphNode(channel,graph,'inspect committed calculator configuration');
      await openPreparedWizard(channel);opened=true;
      const s=await channel.observe({condition:'recovery checks committed formulas',readCalculator:true,ready:s=>s.node_calculator?.verified===true});
      calculator=outputRecoveryCalculatorState(s.node_calculator,outputCheckpoint.node);
     }finally{if(opened){await closePreparedWizard(channel);opened=false;}}
     requireValue(sameOutputRecovery(calculator,outputCheckpoint.calculator),'Committed calculator configuration differs');
     try{
      await channel.openOutputPort(0);opened=true;
      const s=await readCalculatorOutputMapping(channel);observed=s.node_mapping;
     }finally{if(opened&&observed){cancelled=await closePreparedWizard(channel);outputCheckpoint.probe_pending=false;}}
     await recordInput('node_output_mapping_recovery_checked',{observed,cancelled,calculator,expected:outputCheckpoint.mapping});
     requireValue(sameOutputRecovery(outputMappingState(observed,outputCheckpoint.node),outputCheckpoint.mapping),'Committed output mapping differs');
     requireValue(sameOutputRecovery(await graphForInput(),outputCheckpoint.graph),'Output graph changed during verification');
     outputCheckpoint.probe_verified=true;
     return verified({...structuredClone(outputCheckpoint.value),effect_possible:true,
      finish:verified({effect_possible:true,mode:'done',settings_applied:true,execution_started:false,node_context:cancelled.node_context}),
      recovery:{verified:true,finish_receipt_id:outputCheckpoint.finish_reference.id,observed_mapping:observed,calculator,probe_cancel:cancelled}});
    },
   }:{}),
   // A stopped graph finish may resume only when every launch-class gesture
   // in this phase has a settled receipt refused before any precondition or
   // gesture. Selection clicks are re-observed; a launch is never repeated.
   ...(!implementation?.beforeGraphExecute?{async verifyPendingFinish(state,{signal}={}){
    activeSignal=signal;signal?.throwIfAborted();
    requireValue(state.pending?.phase==='finish'&&state.pending.receipt_id===operation.id+':finish'&&finishStart!==undefined&&channel
     &&!operation.transportUncertain&&now()<Math.min(state.deadline,state.pending.deadline)
     &&(state.request.finish!=='execute'||executionDriver),'Original finish boundary is not resumable');
    operation.deadline=Math.min(state.deadline,state.pending.deadline);
    const proof=await proveFinishLaunchRefused({steps:channel.stepsSince(finishStart),readReceipt:options.readReceipt});
    if(state.request.finish==='execute')executionDriver.allowRefusedLaunch(proof);
    finishStart=undefined;
    return proof;
   }}:{}),
   async releasePending(state,{signal}={}){
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    enter({signal,deadline,document_id:state.request.document_id,workflow_ref:state.request.workflow_ref,node:state.node});
    signal?.throwIfAborted();
    return releasePendingNode({operation,channel,deadline,now,readReceipt:options.readReceipt});
   },
   async recoveryReleasePending(state,{signal}={}){
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    enter({signal,deadline,document_id:state.request.document_id,workflow_ref:state.request.workflow_ref,node:state.node});
    signal?.throwIfAborted();
    return verifyRecoveredPendingNode({operation,channel,deadline,now,readReceipt:options.readReceipt});
   },
   async verifyContinuation(state,{signal}={}){
    if(state.output_mapping_recovered&&state.phases.at(-1)?.phase==='output_mapping'){
     if(!channel||state.pending||state.cleanup_complete!==true||!outputCheckpoint?.probe_verified||now()>=Math.min(state.deadline,state.configure_deadline))return false;
     activeSignal=signal;signal?.throwIfAborted();operation.deadline=Math.min(state.deadline,state.configure_deadline,now()+15000);
     return sameOutputRecovery(await graphForInput(),outputCheckpoint.graph);
    }
    if(state.input_mapping_recovered&&state.phases.at(-1)?.phase==='input_mapping'){
     if(!channel||state.pending||state.cleanup_complete!==true||!inputCheckpoint?.probe_verified||now()>=Math.min(state.deadline,state.configure_deadline))return false;
     activeSignal=signal;signal?.throwIfAborted();operation.deadline=Math.min(state.deadline,state.configure_deadline,now()+15000);
     return sameInputRecovery(await graphForInput(),inputCheckpoint.graph);
    }
    // Only a durably accepted graph launch can be resumed. A partially edited
    // expression or port needs reconciliation; never replay its mutations.
    if(!channel||!configured||state.pending||state.cleanup_complete!==true
     ||state.phases.at(-1)?.phase!=='finish'||now()>=Math.min(state.deadline,state.execution_wait?.deadline??Infinity))return false;
    activeSignal=signal;signal?.throwIfAborted();operation.deadline=Math.min(state.deadline,now()+15000);
    const surface=await channel.observe({condition:'calculator retains accepted execution checkpoint',readProcesses:true,readOutputs:true,
     ready:s=>s.prepared_node_context?.surface==='graph'&&s.node_processes?.verified===true&&s.node_outputs?.verified===true});
    const confirmed=(state.execution_wait?verifyWaitingExecutionContinuation:verifyFinishedImportContinuation)({node:state.node,finish:state.phases.at(-1).value,surface,checkpoint:state.execution_wait});
    await onRecord({operation_id:operation.id,action_key:'node.apply',action_revision:state.request.contract_revision,
     phase:'node_continuation_checked',boundary:state.execution_wait?'execute_wait':'finish',verified:confirmed,surface:finishedImportSurface(surface)});
    return confirmed;
   },
  };
 };
 return {nodeApplyHandlers,nodeApplyDriverFactory};
}

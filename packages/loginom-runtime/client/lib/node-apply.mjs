import {validateVariableBindings} from './variable-binding-parameters.mjs';
import {stepPhase} from './step-progress.mjs';
import {validateVariablePortMapping} from './variable-port-mapping.mjs';
import {calculatorVariableMappingRefusal,restVariableMappingNoEffectRefusal,unionWizardOpeningRefusal,variablesCalculatorDeactivationRefusal} from './node-pending-release.mjs';
import {createHash} from 'node:crypto';
import {journalCopy} from './execution-journal.mjs';
import {verifiedCalculatorRequestRefusal} from './calculator-request-refusal.mjs';
import {verifiedNativeReadRefusal,verifiedExportReadRefusal,verifiedJavascriptUiReadRefusal,verifiedJavascriptPortReadRefusal} from './native-read-refusal.mjs';
import {verifiedJavascriptExistingSchemaRefusal} from './javascript-existing-schema-refusal.mjs';
import {verifiedJavascriptWizardRefusal} from './javascript-wizard-recovery.mjs';
import {verifiedJavascriptSourcePolicyRefusal,verifiedJavascriptEffectsSourceRefusal,JAVASCRIPT_EFFECTS_REQUIRE_DECLARED_OUTPUT} from './javascript-source-policy-refusal.mjs';
import {plainPageError} from './page-error.mjs';
import {columnlessNotices} from './mapping-coverage.mjs';
import {releaseGraph} from './node-pending-release.mjs';
import {NODE_ADD_ONLY_MODE, NODE_CONTRACT_REVISION, nodeFieldNamePattern, validateNodeTargetRequest} from './node-contracts.mjs';
import {NODE_READ_MODE,nodeReadHandler,isUnchangedTextImportExecution,isUnchangedTransformExecution,captionOnlyRename} from './node-read-contract.mjs';

const stable = v => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])])) : v;
const hash = v => createHash('sha256').update(JSON.stringify(stable(v))).digest('hex');
const requireValue = (v, message) => { if (!v) throw Error(message); };
const object = (v, keys) => requireValue(v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k)), 'Invalid node.apply contract');
const addOnlyHandler=Object.freeze({revision:'add-only-v1'});
const id = v => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(v);

export class NodeVariableInputError extends Error {
  constructor(request, capabilities, path, message, correction) {
    const prefix='Invalid parameters.'+path+': ';
    const reason=String(message);
    super(reason.startsWith(prefix)?reason:prefix+reason);
    const ports=(capabilities.variables??[]).map(port=>'variables input '+port);
    if(capabilities.control)ports.push('control input 0');
    const supported=request.target.type+' ('+request.mode+') '
      +(ports.length?'accepts '+ports.join(', ')+'.':'accepts no variable inputs.');
    this.nextStep={tool:'dock_node_apply',original_operation_id:request.operation_id,
      instruction:supported+' '+correction+' Submit the complete corrected request with a NEW operation_id.'};
  }
}

function variableInputCapabilities(handler,mode) {
  const supported=handler.variable_inputs;
  return !supported?.modes||supported.modes.includes(mode)?supported??{}:{};
}

function validateFreshVariableInputs(request,capabilities,mappings) {
  const inputs=request.variable_inputs??[];
  const supports=(kind,port)=>kind==='control'?capabilities.control===true&&port===0:capabilities.variables?.includes(port);
  for(const {kind,input} of inputs) {
    if(!supports(kind,input))throw new NodeVariableInputError(request,capabilities,'variable_inputs',
      'Unsupported '+kind+' input '+input,'Remove the unsupported connection.');
  }
  for(const {kind,port} of mappings) {
    const label=kind+' input '+port;
    if(!supports(kind,port))throw new NodeVariableInputError(request,capabilities,'mappings',
      'Unsupported mapping for '+label,'Remove the unsupported mapping.');
    if(request.target.kind==='new'&&!inputs.some(input=>input.kind===kind&&input.input===port))
      throw new NodeVariableInputError(request,capabilities,'mappings','Missing connection for '+label,
        'Add a matching variable_inputs connection for '+label+' or remove its mapping.');
  }
}

/** This shell is private until every required live driver and audit is admitted.
 * It does not interpret recipes and never invokes another executor or a model.
 */
export function validateNodeApplyRequest(request, handlers, {fresh=false}={}) {
  object(request, ['operation_id','contract_revision','document_id','workflow_ref','target','inputs',
    'mode','parameters','mappings','finish','read','budgets',...['variable_inputs','bindings','remove_inputs'].filter(key=>Object.hasOwn(request??{},key))]);
  validateVariableBindings(request.bindings,request.target?.type);
  requireValue(id(request.operation_id) && request.contract_revision === NODE_CONTRACT_REVISION,
    'Unsupported node.apply operation ID or contract revision');
  const graph = Object.fromEntries(['document_id','workflow_ref','target','inputs',...['variable_inputs','remove_inputs'].filter(key=>Object.hasOwn(request,key))].map(k=>[k,request[k]]));
  validateNodeTargetRequest(graph);
  // beta-stabilize 1a: link removal is a graph-only edit. The node wizard stays
  // closed, so a node that just lost its input is never reconfigured here.
  if(request.remove_inputs?.length)requireValue(request.finish==='done'&&request.parameters&&typeof request.parameters==='object'
    &&!Array.isArray(request.parameters)&&!Object.keys(request.parameters).length&&!request.inputs.length&&!request.variable_inputs?.length
    &&!request.bindings?.length&&Array.isArray(request.mappings)&&!request.mappings.length&&Array.isArray(request.read?.ports)&&!request.read.ports.length
    &&!request.read.variable_ports?.length&&request.read.coverage===undefined,
  'Invalid remove_inputs: link removal is a graph-only edit of an existing node. Use finish:"done", parameters:{}, inputs:[], mappings:[] and read.ports:[]. Replace a link with inputs[].replace_existing:true in a separate request');
  object(request.budgets, ['configure_ms','execute_ms','total_ms']);
  requireValue(Object.values(request.budgets).every(v=>Number.isInteger(v) && v>=1 && v<=1800000)
    && request.budgets.total_ms>=Math.max(request.budgets.configure_ms,request.budgets.execute_ms), 'Invalid node budgets');
  if(request.mode===NODE_ADD_ONLY_MODE){
    object(request.parameters,[]);
    object(request.read,['ports','sample_rows','require_exact_numbers',...(Object.hasOwn(request.read??{},'variable_ports')?['variable_ports']:[])]);
    requireValue(request.target.kind==='new'&&request.finish==='done'
      &&!request.inputs.length&&!request.variable_inputs?.length&&!request.bindings?.length
      &&Array.isArray(request.mappings)&&!request.mappings.length
      &&Array.isArray(request.read.ports)&&!request.read.ports.length&&request.read.sample_rows===0
      &&request.read.require_exact_numbers===false
      &&(request.read.variable_ports===undefined||Array.isArray(request.read.variable_ports)&&!request.read.variable_ports.length),
      'Invalid add_only request: use a new target, finish:"done", parameters:{}, and no links, mappings or reads');
    return {graph,handler:addOnlyHandler};
  }
  const installed = handlers.get(request.target.type);
  requireValue(!request.bindings?.length||installed?.binding_schema&&request.mode!==NODE_READ_MODE,'BINDING_PARAMETER_UNSUPPORTED: bindings require a registered configuration mode');
  const handler = installed && request.mode===NODE_READ_MODE ? nodeReadHandler(installed) : installed;
  requireValue(handler && typeof handler.validate === 'function' && typeof handler.configure === 'function'
    && typeof handler.revision === 'string' && handler.revision.length > 0, 'No local configuration handler for this node type');
  requireValue(handler.output_wizard===undefined||['embedded','separate'].includes(handler.output_wizard),'Unsupported handler output wizard placement');
  requireValue(handler.modes.includes(request.mode), 'Unsupported node configuration mode');
  requireValue(['done','execute','close'].includes(request.finish), 'Choose Done, Execute or Close explicitly');
  requireValue(Array.isArray(request.mappings) && request.mappings.length <= 16, 'Bounded port mappings required');
  const hasVariableMappings=request.mappings.some(m=>m?.kind!==undefined);
  if(request.target.type==='variables.column_union'&&(!fresh||!hasVariableMappings))requireValue(request.mappings.length===0,'Variables column union supports automatic mapping only; custom variable/control/table mappings are unsupported');
  const mapped = new Set();
  for (const mapping of request.mappings) {
    requireValue(mapping && typeof mapping === 'object' && !Array.isArray(mapping)
      && Object.keys(mapping).every(k=>['direction','port','kind','autosync','fields','changes'].includes(k))
      && ['input','output'].includes(mapping.direction) && Number.isInteger(mapping.port) && mapping.port >= 0 && mapping.port < 100,
    'Invalid port mapping');
    if(mapping.kind!==undefined)validateVariablePortMapping(mapping);
    const key = (mapping.kind??'table')+':'+mapping.direction + ':' + mapping.port;
    requireValue(!mapped.has(key), 'Duplicate port mapping'); mapped.add(key);
    requireValue(mapping.autosync === undefined || typeof mapping.autosync === 'boolean', 'Invalid mapping autosync');
    // D43: changes patch an output mapping only; an input table mapping is always the complete layout.
    requireValue(mapping.changes===undefined||mapping.direction!=='input'||mapping.kind!==undefined,
      'Input mapping changes are unsupported: an input mapping takes fields, the complete ordered input layout (every input field; a renamed one with source, name and label)');
    requireValue(mapping.changes===undefined||(mapping.direction==='output'||mapping.kind!==undefined)&&mapping.fields===undefined,'Output changes and full fields are mutually exclusive');
    const entries=mapping.fields??mapping.changes;
    if (entries !== undefined) {
      requireValue(Array.isArray(entries) && entries.length <= 1000, 'Bounded mapping fields required');
      const changed=new Set();
      for (const field of entries) {
        requireValue(field && typeof field === 'object' && !Array.isArray(field)
          && Object.keys(field).every(k=>['source','name','label','excluded'].includes(k)), 'Invalid mapping field');
        if(field.source?.kind==='configured_field') {
          object(field.source,['kind','name']);
          requireValue(typeof field.source.name==='string' && field.source.name.length>0
            && field.source.name.length<=200 && !/[\x00-\x1f]/.test(field.source.name),'Configured output source name required');
        } else {
          object(field.source, ['schema_id','field_id']);
          requireValue(id(field.source.schema_id) && id(field.source.field_id), 'Bound mapping field identity required');
        }
        for(const key of ['name','label'])requireValue(field[key]===undefined || typeof field[key]==='string'
          && field[key].length>0 && field[key].length<=200 && !/[\x00-\x1f]/.test(field[key]), 'Invalid mapping '+key);
        requireValue(field.excluded===undefined || typeof field.excluded==='boolean', 'Invalid exclusion flag');
        if(mapping.changes!==undefined){
          requireValue(field.source?.kind==='configured_field'&&!changed.has(field.source.name),'Unique configured output changes required');changed.add(field.source.name);
          requireValue(['name','label','excluded'].some(k=>Object.hasOwn(field,k)),'Output change must rename or exclude a field');
        }
      }
    }
  }
  object(request.read, ['ports','sample_rows','require_exact_numbers',...(Object.hasOwn(request.read??{},'coverage')?['coverage']:[]),...(Object.hasOwn(request.read??{},'variable_ports')?['variable_ports']:[])]);
  requireValue(request.read.coverage===undefined||['full','sample'].includes(request.read.coverage),'Invalid output coverage');
  if(request.read.coverage==='full')requireValue(request.finish==='execute'&&JSON.stringify(request.read.ports)==='[0]'
    &&(['transform.collapse_columns','transform.cross_table'].includes(request.target.type)
      ||request.target.type==='programming.javascript'&&handler.fullUiOutput===true
        &&request.read.sample_rows===100&&request.read.require_exact_numbers===true),
    'Invalid parameters.read.coverage: full requires executed Collapse or CrossTable output 0 or installed JavaScript UI full-read support with 100 exact rows');
  requireValue(Array.isArray(request.read.ports) && request.read.ports.length <= 16
    && new Set(request.read.ports).size === request.read.ports.length
    && request.read.ports.every(p=>Number.isInteger(p) && p>=0 && p<100)
    && Number.isInteger(request.read.sample_rows) && request.read.sample_rows>=0 && request.read.sample_rows<=100
    && typeof request.read.require_exact_numbers==='boolean', 'Invalid output read request');
  if(request.read.variable_ports!==undefined)requireValue(Array.isArray(request.read.variable_ports)&&request.read.variable_ports.length<=16
    &&new Set(request.read.variable_ports).size===request.read.variable_ports.length&&request.read.variable_ports.every(p=>Number.isInteger(p)&&p>=0&&p<100)
    &&(request.finish==='execute'||request.mode===NODE_READ_MODE||request.target.type==='variables.user'||request.read.variable_ports.length===0),'Invalid variable output read request');
  requireValue(request.finish==='execute'||request.mode===NODE_READ_MODE||request.read.ports.length===0, 'Invalid parameters.read.ports: Done and Close require an empty list; choose finish=execute to read fresh output');
  // A graph-only link removal configures nothing, so type parameter rules do not apply.
  if(request.remove_inputs?.length)return {graph,handler};
  // A caption typed on the graph needs no type parameters either. A new position is a change beyond the caption.
  if(captionOnlyRename(request)&&request.target.position===undefined)return {graph,handler};
  const legacyRequest=hasVariableMappings?{...request,mappings:request.mappings.filter(m=>m.kind===undefined)}:request;
  const capabilities=variableInputCapabilities(handler,request.mode);
  if(fresh)validateFreshVariableInputs(request,capabilities,request.mappings.filter(m=>m.kind!==undefined));
  if(hasVariableMappings&&(request.mode===NODE_READ_MODE||request.target.type==='variables.user'||request.finish==='close')){
    const message='Variable mapping cannot configure a builtin, reread or cancelled draft';
    if(fresh)throw new NodeVariableInputError(request,capabilities,'mappings',message,
      'Remove the variable mapping, or use Done or Execute to configure a supported node.');
    throw Error(message);
  }
  // Saved checkpoints were admitted with table-only handler validation. Keep
  // that path for replay and recovery, and pass the complete request at admission.
  try {
    handler.validate(request.parameters,request.mode,fresh?request:legacyRequest);
  } catch(error) {
    if(!fresh||!hasVariableMappings)throw error;
    handler.validate(request.parameters,request.mode,legacyRequest);
    throw new NodeVariableInputError(request,capabilities,'mappings',error.message,
      'Remove or correct the variable mapping according to the handler error.');
  }
  // Loginom rejects such column names only inside its wizard. Retained requests replay unchanged.
  if(fresh)for(const [mappingIndex,mapping] of request.mappings.entries()){
    if(mapping.kind!==undefined)continue;
    const layout=mapping.fields===undefined?'changes':'fields';
    const fieldIndex=(mapping[layout]??[]).findIndex(field=>field.name!==undefined&&!nodeFieldNamePattern.test(field.name));
    if(fieldIndex>=0)throw Error(`Invalid parameters.mappings[${mappingIndex}].${layout}[${fieldIndex}].name: `
      +'Column name must be a 1 to 128 character identifier starting with an ASCII letter or _. '
      +'Use ASCII letters, digits and _ only. Put text such as 2026-01 in label. Omit name to keep the current name.');
  }
  return {graph,handler};
}

/** Phases share the enclosing runtime's gate and cancellation ownership.
 * Drivers return verified facts or throw; a transport timeout is never retried.
 * Re-entry requires explicit inspection of the original phase and exact context.
 */
export async function reconcileNodeWorkflow({operation,adapter,record,now=Date.now}) {
  const state=operation.nodeApply,pending=state?.pending;
  if(pending?.phase!=='workflow'||typeof adapter?.readWorkflowReceipt!=='function'
    ||typeof adapter?.verifyWorkflow!=='function')return false;
  requireValue(state.phases.length===1&&state.phases[0].phase==='source'&&!state.node
    &&pending.receipt_id===operation.id+':workflow','Workflow recovery boundary differs');
  const request={document_id:state.request.document_id,workflow_ref:state.request.workflow_ref};
  const ctx={receipt_id:pending.receipt_id,deadline:now()+15000};
  const response=await adapter.readWorkflowReceipt(request,ctx);
  if(response?.output?.state!=='completed')return false;
  const value=response.output.receipt;
  const matches=v=>v?.status==='SUCCEEDED'&&v.verified===true&&v.cleanup_complete===true
    &&v.document_id===request.document_id&&hash(v.workflow_ref)===hash(request.workflow_ref);
  if(!matches(value))return false;
  // A historical receipt alone cannot restore a lost draft or switch a tab.
  const current=await adapter.verifyWorkflow(request,ctx);
  if(!matches(current)||current.effect_possible!==false)return false;
  const receipt={phase:'workflow',receipt_id:pending.receipt_id,status:'verified',
    effect_possible:value.effect_possible===true,value:structuredClone(value)};
  const event={operation_id:operation.id,action_key:'node.apply',action_revision:NODE_CONTRACT_REVISION,
    phase:'node_phase_completed',signature:state.signature,receipt};
  const saved=await record(event);
  requireValue(saved&&hash(Object.fromEntries(Object.keys(event).map(k=>[k,saved[k]])))===hash(event),
    'Node phase journal acknowledgement differs');
  state.phases.push(receipt);state.pending=null;state.cleanup_complete=true;
  state.effect_possible=state.phases.some(p=>p.effect_possible===true);
  return true;
}

export async function applyNode({request, operation, handlers, drivers, record, releaseStoppedTarget,
  signal, stopSignal, now=Date.now, resume=false, deadlineAt=Infinity, admissionUncertainty, nextReceiptSequence}) {
  request=structuredClone(request);
  const {graph,handler}=validateNodeApplyRequest(request,handlers);
  requireValue(operation.id===request.operation_id, 'node.apply operation identity differs');
  const builtinSnapshot=request.target.type==='variables.user'&&request.mode===NODE_READ_MODE;
  const separateOutput=handler.output_wizard==='separate';
  const javascriptConfigurationOnly=request.target.type==='programming.javascript'
    &&handler.materialize_output===true&&request.finish!=='execute';
  const materialize=handler.materialize_output===true&&!javascriptConfigurationOnly;
  requireValue(!materialize||request.target.type==='programming.javascript'&&separateOutput
    &&request.finish==='execute'&&typeof drivers.materializeOutput==='function',
  'JavaScript materialization requires separate output and explicit Execute');
  // A graph-only link removal (1a) never opens a wizard, so it needs no finish driver.
  requireValue(!separateOutput||request.finish==='close'||request.remove_inputs?.length>0||captionOnlyRename(request)||typeof drivers.finishGraph==='function','Separate output wizard requires a graph finish driver');
  const signature=hash({request,handler_revision:handler.revision,...(separateOutput?{output_wizard:'separate'}:{}),...(materialize?{materialize_output:true}:{})});
  const acknowledge=async entry=>{
    const event={operation_id:operation.id,action_key:'node.apply',action_revision:NODE_CONTRACT_REVISION,...entry};
    const saved=await record(event);
    requireValue(saved && hash(Object.fromEntries(Object.keys(event).map(k=>[k,saved[k]])))===hash(journalCopy(event,saved)),
      'Node phase journal acknowledgement differs');
    return saved;
  };
  let state=operation.nodeApply;
  let continuingConfigure=false;
  let continuingOpen=false,openRecovery,continuingFinish=false;
  if(state) {
    requireValue(state.signature===signature, 'node.apply operation ID was used with different parameters or handler');
    continuingConfigure=resume&&state.pending?.phase==='configure'&&request.target.type==='transform.date_time'
      &&typeof drivers.verifyPendingConfigure==='function';
    continuingOpen=resume&&state.pending?.phase==='open'&&typeof drivers.verifyPendingOpen==='function';
    continuingFinish=resume&&state.pending?.phase==='finish'&&typeof drivers.verifyPendingFinish==='function';
    if(state.pending&&!continuingConfigure&&!continuingOpen&&!continuingFinish)throw Error('Inspect the unresolved original node phase before continuing');
    if(state.result)return structuredClone(state.result);
    requireValue(resume && (state.cleanup_complete===true||continuingConfigure||continuingOpen||continuingFinish), 'Explicit inspected resume is required');
    requireValue(state.resumes<3, 'Node resume budget exhausted');
    // A journal cannot resurrect an unsaved draft. The live driver must attest
    // the same prepared package and every already accepted phase.
    if(continuingOpen){
      openRecovery=await drivers.verifyPendingOpen(state,{signal});
      requireValue(openRecovery?.verified===true&&typeof openRecovery.wizard_open==='boolean','Original open boundary is not verified');
      await acknowledge({phase:'node_open_recovery_checked',signature,receipt_id:state.pending.receipt_id,recovery:openRecovery});
    }else if(continuingFinish){
      // A refused finish proof is final for this operation; only release remains.
      const recovery=await drivers.verifyPendingFinish(state,{signal}).catch(error=>{state.finish_resume_refused=true;throw error;});
      requireValue(recovery?.verified===true&&recovery.launch_effect===false,'Original finish boundary is not verified');
      await acknowledge({phase:'node_finish_recovery_checked',signature,receipt_id:state.pending.receipt_id,recovery});
    }else requireValue(await (continuingConfigure?drivers.verifyPendingConfigure(state,{signal}):drivers.verifyContinuation(state,{signal}))===true, 'Live package or accepted phases differ from checkpoint');
    state.resumes++;
    delete state.verified_refusal;
    delete state.export_destination_conflict;
  } else {
    if(!admissionUncertainty)signal?.throwIfAborted();
    state={signature,handler_revision:handler.revision,request:structuredClone(request),phases:[],pending:null,
      node:null,execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]},
      effect_possible:false,cleanup_complete:true,resumes:0,started_at:now(),deadline:Math.min(deadlineAt,now()+request.budgets.total_ms)};
    await acknowledge({phase:'node_apply_prepared',signature,request:structuredClone(request),deadline_at:state.deadline});
    operation.nodeApply=state;
    if(admissionUncertainty){
      // Source navigation ran before the node acquired its gate. Journal the
      // effect even if the owning call was cancelled or its budget elapsed.
      state.pending={phase:'source',receipt_id:operation.id+':source',deadline:admissionUncertainty.deadline,
        effect_possible:true,before_node:null};
      state.effect_possible=true;state.cleanup_complete=false;
      await acknowledge({phase:'node_phase_prepared',signature,receipt:state.pending});
    }
  }
  const context=()=>({operation_id:operation.id,document_id:request.document_id,workflow_ref:request.workflow_ref,
    node:state.node,execution:state.execution,deadline:state.deadline,signal,stopSignal});
  const check=()=>{signal?.throwIfAborted();requireValue(now()<state.deadline,'node.apply total deadline elapsed');};
  let treeSeparatorRefused=false;
  const phase=async(name,call,{budget=request.budgets.configure_ms,mutation=true,verify=()=>{}}={})=>{
    const prior=state.phases.find(p=>p.phase===name);
    if(prior)return structuredClone(prior.value);
    check();
    const executionPhase=['execute','materialization_execute'].includes(name);
    const configuration=!['source','execute','materialization_execute','read'].includes(name);
    if(configuration)state.configure_deadline??=Math.min(state.deadline,now()+request.budgets.configure_ms);
    const deadline=Math.min(state.deadline,now()+budget,configuration?state.configure_deadline:Infinity,
      executionPhase&&state.execution_wait?.phase===name?state.execution_wait.deadline:Infinity);
    requireValue(now()<deadline,'node.apply configuration deadline elapsed');
    stepPhase(name==='read'?'reading':executionPhase||name==='materialization_start'
      ||name==='finish'&&request.finish==='execute'?'executing':configuration?'configuring':'waiting',request.target.type);
    const oldConfigure=continuingConfigure&&name==='configure',oldOpen=continuingOpen&&name==='open',oldFinish=continuingFinish&&name==='finish';
    const pending=oldConfigure||oldOpen||oldFinish?state.pending:{phase:name,receipt_id:operation.id+':'+name,deadline,
      effect_possible:mutation,before_node:structuredClone(state.node)};
    requireValue(!oldConfigure||pending.receipt_id===operation.id+':configure'&&now()<pending.deadline,'Original configure boundary differs');
    requireValue(!oldOpen||pending.receipt_id===operation.id+':open'&&now()<pending.deadline,'Original open boundary differs');
    requireValue(!oldFinish||pending.receipt_id===operation.id+':finish'&&now()<pending.deadline,'Original finish boundary differs');
    if(!oldConfigure&&!oldOpen&&!oldFinish)await acknowledge({phase:'node_phase_prepared',signature,receipt:pending});
    check();
    state.pending=pending;state.cleanup_complete=false;
    if(!oldConfigure&&!oldOpen&&!oldFinish)operation.wizardCommitted=false;
    // Preserve uncertainty until the driver and journal both confirm completion.
    const previousEffect=state.effect_possible;
    state.effect_possible ||= mutation;
    if(name==='finish'&&request.finish==='execute')state.execution_started=nextReceiptSequence?.();
    let value;
    try{value=await call({...context(),receipt_id:pending.receipt_id,deadline:pending.deadline});}
    catch(error){
      // Explicit trusted-driver proof is required: a transport exception alone
      // never clears uncertainty, even in a nominally non-mutating phase.
      // A child refusal cannot disprove a recorded change elsewhere in target preflight.
      const refusal=name==='target'&&state.target_preflight_effect_possible===true&&error.nodePhaseRefusal?.effect_possible===false
        ?undefined:error.nodePhaseRefusal;
      const treeDraft=refusal?.proof?.closed;
      if(name==='configure'&&request.target.type==='trees.to_table'&&request.target.kind==='existing'
        &&refusal?.phase===name&&refusal.verification==='tree_label_separator_disabled'&&!operation.transportUncertain
        &&treeDraft?.verified===true&&treeDraft.cleanup_complete===true&&treeDraft.draft_discarded===true
        &&treeDraft.settings_applied===false&&treeDraft.execution_started===false&&treeDraft.package_saved===false
        &&treeDraft.node_context?.verified===true&&treeDraft.node_context.surface==='graph'&&treeDraft.node_context.locked===false
        &&['document_id','workflow_id','node_id'].every(k=>treeDraft.node_context[k]===state.node?.[k])){
        // Opening can deactivate an active node even when Close discards the draft.
        const effectPossible=state.phases.some(p=>p.phase==='open'
          ?p.value.node_was_inactive!==true||p.value.deactivation_required!==false:p.effect_possible);
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal,
          status:effectPossible?'FAILED':'NOT_APPLIED',effect_possible:effectPossible,cleanup_complete:true}});
        state.effect_possible=effectPossible;state.pending=null;state.cleanup_complete=true;treeSeparatorRefused=true;
      }
      // D31: a Condition step closed its own wizard unsaved with the same unlocked node back on the graph. Opening a
      // node that was already inactive deactivated nothing, so that refusal has no effect at all.
      if(name==='configure'&&request.target.type==='control.condition'&&refusal?.phase===name&&refusal.verification==='condition_draft_discarded'
        &&refusal.status==='FAILED'&&refusal.cleanup_complete===true&&refusal.settings_unchanged===true&&!operation.transportUncertain
        &&treeDraft?.verified===true&&treeDraft.cleanup_complete===true&&treeDraft.draft_discarded===true&&treeDraft.settings_applied===false
        &&treeDraft.node_context?.verified===true&&treeDraft.node_context.surface==='graph'&&treeDraft.node_context.locked===false
        &&['document_id','workflow_id','node_id'].every(k=>treeDraft.node_context[k]===state.node?.[k])){
        const effectPossible=state.phases.some(p=>p.phase==='open'
          ?p.value.node_was_inactive!==true||p.value.deactivation_required!==false:p.effect_possible);
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal,
          status:effectPossible?'FAILED':'NOT_APPLIED',effect_possible:effectPossible,cleanup_complete:true}});
        state.effect_possible=effectPossible;state.pending=null;state.cleanup_complete=true;state.verified_refusal=effectPossible;
        state.condition_wizard_retry=refusal.wizard_not_ready===true;
      }
      if(['source','target','read'].includes(name)&&request.mode===NODE_READ_MODE&&request.parameters.execution_policy==='existing'
        &&refusal?.verification==='existing_output_read_only'&&refusal.phase===name
        &&refusal.effect_possible===false&&refusal.cleanup_complete===true
        &&['document_id','workflow_id','node_id'].every(k=>refusal.node?.[k]===request.target.ref[k])){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=previousEffect;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.existing_read_refusal=true;
      }
      if(name==='read'&&request.target.type==='programming.javascript'
        &&operation.cleanupConfirmed===true&&!operation.transportUncertain
        &&(verifiedJavascriptUiReadRefusal(refusal,state.node,state.execution,request.read)
          ||verifiedJavascriptPortReadRefusal(refusal,state.node,state.execution,request.read))){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=previousEffect;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.javascript_read_refusal=true;
      }
      if(name==='read'&&['exports.text','exports.excel','exports.lgd'].includes(request.target.type)&&operation.cleanupConfirmed===true&&!operation.transportUncertain
        &&verifiedExportReadRefusal(refusal,state.node,state.execution,operation.id)){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.export_download_refusal=true;
      }
      if(name==='read'&&['transform.cross_table','transform.collapse_columns'].includes(request.target.type)
        &&operation.cleanupConfirmed===true&&!operation.transportUncertain
        &&verifiedNativeReadRefusal(refusal,state.node,state.execution,request.read)){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.native_read_refusal=true;
      }
      if(refusal?.phase===name&&refusal.status==='FAILED'&&refusal.effect_possible===true
        &&refusal.cleanup_complete===true&&refusal.settings_unchanged===true
        &&refusal.proof?.closed?.deadline===pending.deadline
        &&verifiedJavascriptSourcePolicyRefusal(refusal,request,state.node)){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        if(refusal.proof.closed.reason==='declared_output_required')state.javascript_declared_output_required=true;
      }
      if(name==='node_finish'&&refusal?.phase===name&&refusal.status==='FAILED'&&refusal.effect_possible===true
        &&refusal.cleanup_complete===true&&refusal.settings_unchanged===true&&verifiedJavascriptWizardRefusal(refusal,request)) {
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.javascript_wizard_refusal=structuredClone(refusal.proof);
      }
      const importClosed=refusal?.proof?.closed;
      if(name==='configure'&&request.target.type==='imports.lgd'&&refusal?.verification==='lgd_import_native_refused'
        &&refusal.phase===name&&refusal.status==='FAILED'&&refusal.effect_possible===true
        &&refusal.cleanup_complete===true&&refusal.settings_unchanged===true&&refusal.execution_started===false
        &&importClosed?.verified===true&&importClosed.cleanup_complete===true&&importClosed.draft_discarded===true
        &&importClosed.settings_applied===false&&importClosed.execution_started===false
        &&importClosed.node_context?.verified===true&&importClosed.node_context.surface==='graph'
        &&['document_id','workflow_id','node_id'].every(k=>importClosed.node_context[k]===state.node?.[k])){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
      }
      if(['imports.text','imports.excel'].includes(request.target.type)&&request.parameters.source_switch&&refusal?.phase===name
        &&refusal.status==='FAILED'&&refusal.effect_possible===true&&refusal.cleanup_complete===true
        &&(refusal.verification===(request.target.type==='imports.excel'?'excel_import_source_switch_schema_refused':'text_import_source_switch_schema_refused')&&['configure','output_mapping','finish'].includes(name)
          &&refusal.execution_started===false&&importClosed?.verified===true&&importClosed.cleanup_complete===true
          &&importClosed.draft_discarded===true&&importClosed.execution_started===false
          &&importClosed.node_context?.surface==='graph'&&importClosed.node_context?.verified===true
          &&['document_id','workflow_id','node_id'].every(k=>importClosed.node_context[k]===state.node?.[k])
          ||refusal.verification===(request.target.type==='imports.excel'?'excel_import_full_count_refused':'text_import_full_count_refused')&&name==='read'&&state.execution.status==='completed'
          &&refusal.execution_id===state.execution.execution_id&&Number.isSafeInteger(refusal.expected_records)&&refusal.expected_records>=0
          &&Number.isSafeInteger(refusal.actual_records)&&refusal.actual_records>=0&&refusal.port===0
          &&refusal.freshness_basis==='completed_execution_port_source')){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
      }
      if(name==='configure'&&request.target.type==='imports.text'
        &&['text_import_other_file_draft_discarded','text_import_binding_draft_discarded','text_import_readiness_draft_discarded','text_import_refresh_draft_discarded','text_import_initial_settings_draft_discarded'].includes(refusal?.verification)&&refusal.phase===name
        &&refusal.status==='FAILED'&&refusal.effect_possible===true&&refusal.cleanup_complete===true
        &&refusal.settings_unchanged===true&&importClosed?.verified===true&&importClosed.cleanup_complete===true
        &&importClosed.draft_discarded===true&&importClosed.settings_applied===false
        &&importClosed.execution_started===false&&importClosed.node_context?.verified===true
        &&importClosed.node_context.surface==='graph'
        &&['document_id','workflow_id','node_id'].every(k=>importClosed.node_context[k]===state.node?.[k])) {
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        // A discarded first wizard of a new node leaves no saved source, so the
        // retry must name source_path explicitly; an existing node keeps its own.
        const draftOnly=['text_import_readiness_draft_discarded','text_import_refresh_draft_discarded'].includes(refusal.verification);
        state.correctable_import_request=refusal.verification==='text_import_initial_settings_draft_discarded'||draftOnly&&request.target.kind==='new'?'initial_settings'
          :draftOnly?'readiness':refusal.verification==='text_import_other_file_draft_discarded'?'other_file':'binding';
      }
      if(name==='configure'&&request.target.type==='imports.excel'&&['excel_import_source_names_refused','excel_import_wizard_unresponsive'].includes(refusal?.verification)&&refusal.phase===name
        &&refusal.status==='FAILED'&&refusal.effect_possible===true&&refusal.cleanup_complete===true&&refusal.settings_unchanged===true
        &&refusal.execution_started===false&&importClosed?.verified===true&&importClosed.cleanup_complete===true
        &&importClosed.draft_discarded===true&&importClosed.settings_applied===false&&importClosed.execution_started===false
        &&importClosed.node_context?.verified===true&&importClosed.node_context.surface==='graph'
        &&['document_id','workflow_id','node_id'].every(k=>importClosed.node_context[k]===state.node?.[k])) {
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        if(refusal.verification==='excel_import_source_names_refused')state.correctable_excel_names=true;else state.correctable_excel_retry=true;
      }
      if(name==='configure'&&request.target.type==='transform.calculator'
        &&(request.target.kind==='existing'&&request.inputs.length===0&&request.mappings.length===0
          ||refusal?.verification==='calculator_syntax_rejected_draft_restored')&&refusal?.phase===name&&refusal.status==='FAILED'
        &&refusal.effect_possible===true&&refusal.cleanup_complete===true&&refusal.settings_unchanged===true
        &&verifiedCalculatorRequestRefusal(refusal,state.node)){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.correctable_calculator_request=true;
        state.calculator_default_expression=refusal.proof.before.expressions?.length===1
         &&refusal.proof.before.expressions[0].name==='Expr1'&&refusal.proof.before.expressions[0].formula==='';
      }
      if(name==='configure'&&['exports.text','exports.excel','exports.lgd'].includes(request.target.type)&&refusal?.phase===name&&refusal.status==='FAILED'
        &&refusal.effect_possible===true&&refusal.cleanup_complete===true&&refusal.settings_unchanged===true&&['text_export_conflict_rejected','text_export_unsupported_retained'].includes(refusal.verification)){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.export_destination_conflict=refusal.verification==='text_export_conflict_rejected';
      }
      const joinClosed=refusal?.proof?.closed;
      const joinInputRefusal=name==='input_mapping'&&request.target.type==='transform.join_data'&&request.target.kind==='new'
        &&operation.cleanupConfirmed===true&&!operation.transportUncertain
        &&joinClosed?.verified===true&&joinClosed.cleanup_complete===true&&joinClosed.mode==='close'
        &&joinClosed.draft_discarded===true&&joinClosed.settings_applied===false&&joinClosed.execution_started===false
        &&joinClosed.node_context?.verified===true&&joinClosed.node_context.surface==='graph'&&joinClosed.node_context.locked===false
        &&['document_id','workflow_id','node_id'].every(k=>joinClosed.node_context[k]===state.node?.[k]);
      const retypedInput=refusal?.verification==='tabular_input_retyped_refused'&&request.target.kind==='existing'
        &&Array.isArray(refusal.proof?.retyped)&&refusal.proof.retyped.length>0;
      // D46: the saved configuration failed in Loginom before its input could be read; the draft was discarded unchanged.
      const materializationFailed=refusal?.verification==='tabular_input_materialization_failed'&&request.target.kind==='existing'
        &&refusal.proof?.closed?.draft_discarded===true&&refusal.proof.closed.settings_applied===false;
      // D47: a saved input field and Loginom's twin both bound to one source after a restored upstream type.
      const duplicateInput=refusal?.verification==='tabular_input_duplicate_source_refused'&&request.target.kind==='existing'
        &&Array.isArray(refusal.proof?.duplicates)&&refusal.proof.duplicates.length>0;
      const inputRefusal=joinInputRefusal?'join_first_input_schema_refused':retypedInput?'tabular_input_retyped_refused':
        duplicateInput?'tabular_input_duplicate_source_refused':
        materializationFailed?'tabular_input_materialization_failed':
        {'research.quality':'quality_input_validation_refused','research.duplicates':'duplicates_input_validation_refused','exports.excel':'excel_export_binding_refused','exports.text':'text_export_binding_refused'}[request.target.type];
      if(name==='input_mapping'&&inputRefusal&&refusal?.phase===name
        &&refusal.status==='FAILED'&&refusal.effect_possible===true&&refusal.cleanup_complete===true
        &&(['exports.excel','exports.text'].includes(request.target.type)?refusal.settings_unchanged===false&&refusal.input_saved===true:refusal.settings_unchanged===true)
        &&refusal.verification===inputRefusal){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        if(retypedInput)state.input_retyped_refusal=structuredClone(refusal.proof.retyped);
        if(duplicateInput)state.input_duplicate_refusal=structuredClone(refusal.proof.duplicates);
        if(materializationFailed&&refusal.proof.run_unasked)state.input_run_unasked=true;
        else if(materializationFailed&&!refusal.proof.gone)state.input_materialization_refusal=String(refusal.proof.execution?.error?.message||'failed').slice(0,300);
      }
      const replacementClosed=refusal?.proof?.closed;
      const regressionRefusal=['datamining.lin_regression','datamining.log_regression','preprocessing.binning','preprocessing.coarse_classes','datamining.clustering','datamining.assn_rules','research.factor_analysis'].includes(request.target.type)&&request.mode==='apply'
        &&['configure','output_mapping'].includes(name)&&refusal?.verification===(request.target.type==='research.factor_analysis'?'factor_analysis_apply_preserved':request.target.type==='datamining.assn_rules'?'assn_rules_apply_preserved':request.target.type==='datamining.clustering'?'clustering_apply_preserved':request.target.type==='preprocessing.coarse_classes'?'coarse_classes_apply_preserved':request.target.type==='preprocessing.binning'?'binning_apply_preserved':request.target.type==='datamining.log_regression'?'logregression_apply_preserved':'linregression_apply_preserved')
        &&replacementClosed?.verified===true&&replacementClosed.cleanup_complete===true
        &&replacementClosed.draft_discarded===true&&replacementClosed.settings_applied===false
        &&replacementClosed.node_context?.verified===true
        &&['document_id','workflow_id','node_id'].every(k=>replacementClosed.node_context[k]===state.node?.[k]);
      const replacementRefusal=name==='configure'&&request.target.type==='transform.replace_columns'
        &&refusal?.verification==='replacement_effective_preflight_completed'
        &&replacementClosed?.verified===true&&replacementClosed.cleanup_complete===true
        &&replacementClosed.draft_discarded===true&&replacementClosed.settings_applied===false
        &&replacementClosed.node_context?.verified===true
        &&['document_id','workflow_id','node_id'].every(k=>replacementClosed.node_context[k]===state.node?.[k]);
      if(name==='target'&&refusal?.phase===name&&refusal.status==='FAILED'&&refusal.effect_possible===true
        &&refusal.cleanup_complete===true&&refusal.settings_unchanged===true&&!operation.transportUncertain
        &&verifiedJavascriptExistingSchemaRefusal(refusal,request)){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        state.pre_target_refusal=refusal.verification;
      }
      if((name==='target'&&(PRE_TARGET_REFUSALS.includes(refusal?.verification)
          ||refusal?.verification==='node_move_position_mismatch'&&operation.targetPhase?.move_mismatch&&!operation.targetPhase.pending)
          ||replacementRefusal||regressionRefusal)
        &&refusal?.phase===name&&refusal.status==='FAILED'
        &&refusal.effect_possible===true&&refusal.cleanup_complete===true&&refusal.settings_unchanged===true
      ){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=true;state.pending=null;state.cleanup_complete=true;state.verified_refusal=true;
        // A read-only check before the target gesture refused the request: no node was created or changed.
        if(name==='target'&&PRE_TARGET_REFUSALS.includes(refusal.verification))
          state.pre_target_refusal=refusal.verification==='crosstable_preflight_completed'&&refusal.proof?.parameters_valid===false
            ?'crosstable_fields':refusal.verification;
      }
      const effectsOutputRefusal=name==='source'&&verifiedJavascriptEffectsSourceRefusal(refusal,request);
      if((name==='target'||name==='source'&&state.phases.length===0&&!previousEffect||effectsOutputRefusal)
        && refusal?.phase===name && refusal.status==='NOT_APPLIED'
        && refusal.effect_possible===false && refusal.cleanup_complete===true){
        await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,...refusal}});
        state.effect_possible=previousEffect;state.cleanup_complete=true;
        if(refusal.instruction)state.refusal_instruction=refusal.instruction;
        // A preceding gesture can leave the operation ambiguous even though
        // this phase was refused. Keep its boundary available for release.
        if(!previousEffect)state.pending=null;
        if(effectsOutputRefusal)state.javascript_declared_output_required=true;
      }
      const pause=error.nodeExecutionWaitPause;
      if(executionPhase&&signal?.aborted&&!stopSignal?.aborted
        &&pause?.read_only===true&&pause.cleanup_complete===true
        &&pause.execution_id===state.execution.execution_id&&state.execution.status==='pending'
        &&operation.cleanupConfirmed===true&&!operation.transportUncertain) {
        const checkpoint={...pending,...pause,phase:name};
        await acknowledge({phase:'node_phase_paused',signature,receipt:checkpoint});
        state.execution_wait=checkpoint;state.pending=null;state.cleanup_complete=true;
      }
      throw error;
    }
    if(name==='workflow' && value?.status==='NOT_APPLIED' && value.verified===false
      && value.effect_possible===false && value.cleanup_complete===true){
      await acknowledge({phase:'node_phase_refused',signature,receipt:{...pending,status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,value}});
      state.effect_possible=previousEffect;state.pending=null;state.cleanup_complete=true;
      throw new Error(value.error??'Workflow activation refused before effect');
    }
    requireValue(value?.verified===true && value.cleanup_complete===true, 'Node phase did not verify '+name);
    if(name==='target'&&state.target_preflight_effect_possible===true)value={...value,effect_possible:true};
    verify(value);
    const receipt={phase:name,receipt_id:pending.receipt_id,status:'verified',effect_possible:value.effect_possible===true,value:structuredClone(value)};
    await acknowledge({phase:'node_phase_completed',signature,receipt});
    // Anticipated mutation is uncertainty until the verified receipt arrives.
    // A proven unchanged workflow must not turn a later pre-target refusal into
    // an ambiguous configuration effect.
    if(name==='workflow')state.effect_possible=previousEffect||value.effect_possible===true;
    state.phases.push(receipt);state.pending=null;state.cleanup_complete=true;
    if(executionPhase)delete state.execution_wait;
    requireValue(now()<pending.deadline,'node.apply phase deadline elapsed: '+name);
    return value;
  };
  const readingOnly=request.mode===NODE_READ_MODE||isUnchangedTextImportExecution(request)||handler?.unchangedExecution?.(request)===true||isUnchangedTransformExecution(request,handler);
  const existingOutputRead=request.mode===NODE_READ_MODE&&request.parameters.execution_policy==='existing';
  const waitForExecution=async name=>{
      const execution=await phase(name,ctx=>drivers.waitExecution(ctx),{budget:request.budgets.execute_ms,mutation:false,
        verify:value=>requireValue(value.execution_id===state.execution.execution_id
          &&(value.status==='failed'||!(request.read.variable_ports?.length)||value.owner_verified===true&&typeof value.process_id==='string'&&typeof value.process_record_id==='string')
          &&(name!=='materialization_execute'||value.owner_verified===true) && ['completed','cancelled','failed'].includes(value.status)
          && (value.status!=='cancelled'||stopSignal?.aborted===true&&value.stop_verified===true&&value.owner_verified===true)
          && (value.status!=='failed'||value.failure_verified===true&&value.output_refreshed===false
            &&['document_id','workflow_id','node_id'].every(k=>value.node?.[k]===state.node[k])&&id(value.root_id)&&id(value.group_id)&&id(value.group_record_id)
            &&value.execution_id===state.node.document_id+':'+value.root_id+':'+value.group_id
            &&value.error?.code==='NODE_EXECUTION_FAILED'&&typeof value.error.message==='string'&&value.error.message.trim().length>0&&value.error.message.length<=1000), 'Execution has no verified terminal outcome')});
      // The end of this launch is confirmed: there is nothing left to stop.
      delete operation.launchedRun;
      if(execution.status==='failed') {
        state.execution={status:'failed',execution_id:execution.execution_id,failure_verified:true,
          root_id:execution.root_id,group_id:execution.group_id,group_record_id:execution.group_record_id};
        const result={operation_id:operation.id,status:'FAILED',effect_possible:state.effect_possible,
          phases:state.phases.map(({value,...p})=>p),node:state.node,execution:state.execution,output:state.output,
          package_saved:false,cleanup_complete:true,warnings:stepWarnings(state),configuration:{status:readingOnly?'not_requested':'applied'},
          checkpoint_kind:'local_node_failed',persisted_package_verified:false,error:execution.error,
          next_step:correctNodeRequest(request,state.node)};
        await acknowledge({phase:'node_checkpoint',signature,result});state.result=structuredClone(result);
        return result;
      }
      if(execution.status==='cancelled') {
        state.execution={status:'cancelled',execution_id:execution.execution_id,stop_verified:true};
        const result={operation_id:operation.id,status:'FAILED',effect_possible:state.effect_possible,
          phases:state.phases.map(({value,...p})=>p),node:state.node,execution:state.execution,output:state.output,
          package_saved:false,cleanup_complete:true,warnings:stepWarnings(state),configuration:{status:readingOnly?'not_requested':'applied'},
          checkpoint_kind:'local_node_stopped',persisted_package_verified:false,
          error:{code:'NODE_EXECUTION_CANCELLED',message:'The identified server execution was cancelled; configured node retained'},
          next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
            instruction:'The calculation was stopped as asked. The node keeps its settings and is free, and no operation is pending: go on with other edits. Launch it again only if the task needs its result, with a NEW operation_id.'}};
        await acknowledge({phase:'node_checkpoint',signature,result});state.result=structuredClone(result);
        return result;
      }
      state.execution={status:'completed',execution_id:execution.execution_id};
      if(name==='execute')state.execution_confirmed=nextReceiptSequence?.();
      return null;
  };
  try {
    if(admissionUncertainty)throw admissionUncertainty.error;
    // Builtin variables prove their source by reading the prepared graph. An
    // upload may have selected Files; activate only its still-owned inactive tab
    // in the existing workflow phase before that read, never inside readGraph.
    if(!state.phases.length&&drivers.activateWorkflow&&drivers.needsWorkflowActivation
      &&await drivers.needsWorkflowActivation(context()))
      await phase('workflow',ctx=>drivers.activateWorkflow({...ctx,waitForActive:true}));
    // File verification does not infer identity from the displayed path. The
    // driver checks an already completed upload/inspect/verify receipt chain.
    await phase('source',ctx=>drivers.verifySource(request.parameters,ctx),{mutation:false});
    if(drivers.activateWorkflow)await phase('workflow',ctx=>drivers.activateWorkflow(ctx));
    const target=await phase('target',ctx=>drivers.prepareTarget(graph,ctx),{verify:value=>{
      requireValue(value.node?.document_id===request.document_id&&value.node.workflow_id===request.workflow_ref.workflow_id
        &&id(value.node.node_id), 'Target phase returned a foreign node');
      if(request.mode===NODE_ADD_ONLY_MODE)requireValue(value.target?.created===true&&value.target.configured===false
        &&value.target.executed===false&&value.target.unconnected_verified===true,
        'Creation without configuration was not verified');
    }});state.node=target.node;
    // The target phase has already renamed the node. Its wizard would only re-validate inputs that an unexecuted
    // copy may lack.
    if(request.mode===NODE_ADD_ONLY_MODE||captionOnlyRename(request)||request.remove_inputs?.length){
      const result={operation_id:operation.id,status:'SUCCEEDED',effect_possible:state.effect_possible,
        phases:state.phases.map(({value,...p})=>p),node:state.node,...removedLinks(target),execution:state.execution,output:state.output,
        package_saved:false,cleanup_complete:true,warnings:stepWarnings(state),configuration:{status:'not_requested'},
        checkpoint_kind:'local_node_checkpoint',persisted_package_verified:false};
      await acknowledge({phase:'node_checkpoint',signature,result});
      state.result=structuredClone(result);
      return result;
    }
    if(!readingOnly){
    await phase('input_mapping',async ctx=>{
      await drivers.noteSchemaSettingsChange?.(ctx);
      return drivers.mapPorts(request.mappings.filter(m=>m.direction==='input'),ctx);
    });
    await phase('open',ctx=>openRecovery?.wizard_open?openRecovery.value:drivers.openWizard(ctx));
    await phase('configure',ctx=>handler.configure(ctx,request.parameters,drivers));
    // A separate port wizard can open only after the node settings are saved.
    // Close must discard the node draft before any such intermediate commit.
    if(separateOutput&&request.finish!=='close')await phase('node_finish',ctx=>drivers.finish('done',ctx),{verify:value=>{
      if(['datamining.lin_regression','datamining.log_regression','preprocessing.binning','preprocessing.coarse_classes','datamining.clustering','datamining.assn_rules','research.factor_analysis'].includes(request.target.type)&&request.mode==='apply')requireValue(value.mode==='close'
        &&value.settings_applied===false&&value.draft_discarded===true&&value.execution_started===false&&value.execution_id==null,
        'Applying a saved regression must discard the inspected draft without committing or training');
      else if(request.target.type==='programming.javascript')requireValue(value.mode==='done'
        &&value.settings_applied===true&&value.execution_started===null&&value.execution_id==null
        &&value.explicit_execute_requested===false&&value.wizard_commit_verified===true
        &&value.graph_owner_verified===true&&value.source_readback_verified===true&&value.owned_done_settled===true,
      'Intermediate JavaScript Done requires settled owner and independent source readback');
      else requireValue(value.mode==='done'&&value.settings_applied===true&&value.execution_started===false&&value.execution_id==null,
        'Intermediate node Done must save settings without execution');
    }});
    const declaredOutput=materialize&&state.phases.find(p=>p.phase==='node_finish')?.value?.schema_mode==='declared';
    if(declaredOutput){
      // Native declared columns already expose complete output mapping before
      // Execute. Keep the existing receipt vocabulary without inventing a run.
      for(const name of ['materialization_start','materialization_execute']){
        const prior=state.phases.find(p=>p.phase===name);
        if(prior){requireValue(prior.status==='not_requested','Declared materialization was already dispatched');continue;}
        check();
        const receipt={phase:name,receipt_id:operation.id+':'+name,status:'not_requested',effect_possible:false,
          value:{verified:true,cleanup_complete:true,effect_possible:false,materialization_required:false,schema_mode:'declared'}};
        await acknowledge({phase:'node_phase_completed',signature,receipt});
        state.phases.push(receipt);
      }
    }else if(materialize){
      const first=await phase('materialization_start',ctx=>drivers.materializeOutput(ctx),{verify:value=>requireValue(
        value.mode==='execute'&&id(value.execution_id),'Materialization requires a fresh execution identity')});
      state.execution={...launchedAt(state),status:'pending',execution_id:first.execution_id};
      if(operation.launchedRun)operation.launchedRun.execution_id=first.execution_id;
      const terminal=await waitForExecution('materialization_execute');
      if(terminal)return terminal;
    }
    if((!separateOutput||request.finish!=='close')&&!javascriptConfigurationOnly)
      await phase('output_mapping',ctx=>drivers.mapPorts(request.mappings.filter(m=>m.direction==='output'),ctx));
    }
    const finish=await phase('finish',ctx=>(readingOnly||separateOutput&&request.finish!=='close')
      ?drivers.finishGraph(request.finish,ctx):drivers.finish(request.finish,ctx),{verify:value=>{
      requireValue(value.mode===request.finish, 'Wrong wizard finish mode');
      if(readingOnly)requireValue(value.settings_applied===false,'Output read must not apply node settings');
      if(existingOutputRead)requireValue(value.execution_started===false&&id(value.execution_id),'Current-output reading must preserve its native execution without Execute');
      else if(request.finish==='execute')requireValue(id(value.execution_id)
        &&(!materialize||value.execution_id!==state.execution.execution_id), 'A fresh execution identity is required');
      else if(request.target.type==='programming.javascript'&&request.finish==='done'){
        // Loginom does not expose whether Done ran internal work. The owned
        // gesture, graph settlement and independent source readback establish
        // the commit without claiming that unknown internal effects are false.
        requireValue(value.execution_id==null&&value.execution_started===null
          &&value.explicit_execute_requested===false&&value.settings_applied===true
          &&value.wizard_commit_verified===true&&value.graph_owner_verified===true
          &&value.source_readback_verified===true&&value.owned_done_settled===true,
        'JavaScript Done requires settled owner and independent source readback');
      }else requireValue(value.execution_id==null && value.execution_started===false, 'Done must not execute');
      if(request.finish==='close')requireValue(value.draft_discarded===true && value.settings_applied===false,'Close must discard draft settings');
    }});
    if(request.finish==='execute'||existingOutputRead) {
      state.execution={...launchedAt(state),status:'pending',execution_id:finish.execution_id};
      if(operation.launchedRun)operation.launchedRun.execution_id=finish.execution_id;
      const terminal=await waitForExecution('execute');
      if(terminal)return terminal;
      // Output reading has its own work (formats, paging, restoration). The
      // configuration limit does not cap it; the total operation deadline still does.
      const output=await phase('read',ctx=>drivers.readOutput(request.read,ctx),{budget:request.budgets.total_ms,mutation:request.read.ports.length>0||request.read.variable_ports?.length>0||handler.fileOutput===true,verify:value=>requireValue(
        value.execution_id===state.execution.execution_id && ['partial','complete'].includes(value.status)
        && typeof value.evidence_ref==='string' && value.evidence_ref.length>0 && Array.isArray(value.ports)
        && value.ports.length===request.read.ports.length
        && (request.read.variable_ports===undefined||request.read.variable_ports.length===0&&!value.variable_ports?.length||Array.isArray(value.variable_ports)&&value.variable_ports.length===request.read.variable_ports.length
          &&value.variable_ports.every((p,i)=>p.port===request.read.variable_ports[i]&&p.kind==='variables'&&p.source==='execution'&&p.native_source==='VariablesForm'
            &&p.execution_id===state.execution.execution_id&&p.fresh===true&&p.complete===true&&typeof p.read_id==='string'&&p.read_id.length>0
            &&p.count===p.variables?.length&&p.count===p.completeness?.count&&p.count===p.completeness.store_count&&p.count===p.completeness.unique_ids))
        && value.ports.every((p,i)=>p.port===request.read.ports[i] && p.fresh===true)
        &&(request.read.coverage!=='full'||request.target.type!=='programming.javascript'
          ||value.status==='complete'&&value.ports.every(p=>p.sample_complete===true&&p.sample_rows===p.row_count)),
        'Output is not bound to the requested execution, ports or full JavaScript row coverage')});
      state.output=output;
    }
    if(builtinSnapshot){
      const output=await phase('read',ctx=>drivers.readOutput(request.read,ctx),{budget:request.budgets.total_ms,mutation:true,verify:value=>requireValue(
        value.status==='complete'&&value.source==='snapshot'&&value.native_source==='VariablesEditValuesWizard'&&value.execution_id===null
        &&typeof value.evidence_ref==='string'&&value.ports?.length===0&&value.variable_ports?.length===1
        &&value.variable_ports[0].port===4&&value.variable_ports[0].source==='snapshot'&&value.variable_ports[0].native_source==='VariablesEditValuesWizard'
        &&value.variable_ports[0].execution_id===null&&value.variable_ports[0].fresh===true&&value.variable_ports[0].complete===true
        &&value.variable_ports[0].package_modified===false&&typeof value.variable_ports[0].read_id==='string'&&value.variable_ports[0].read_id.length>0
        &&value.variable_ports[0].count===value.variable_ports[0].variables?.length&&value.variable_ports[0].completeness?.loaded===true
        &&['count','store_count','unique_ids'].every(k=>value.variable_ports[0].completeness[k]===value.variable_ports[0].count),'Builtin snapshot is incomplete, modified or misidentified')});
      state.output=output;
    }
    check();
    if(request.target.type==='imports.text'&&request.parameters.preview_only===true&&request.finish==='close'&&finish.server_profile)
      state.output={status:'partial',evidence_ref:operation.id+':finish',ports:[],server_profile:finish.server_profile};
    const result={operation_id:operation.id,status:'SUCCEEDED',effect_possible:state.effect_possible,phases:state.phases.map(({value,...p})=>p),node:state.node,
      ...(target.target?.replaced_links?.length?{replaced_links:target.target.replaced_links.map(r=>Object.fromEntries(['removed','created'].map(k=>[k,
        Object.fromEntries(['source','output','target','input'].map(f=>[f,r[k][f]]))])))}:{}),...removedLinks(target),
      execution:state.execution,output:state.output,package_saved:false,cleanup_complete:true,
      warnings:[...stepWarnings(state),...request.target.type==='imports.text'&&typeof finish.node_label==='string'
        ?['Import node '+JSON.stringify(state.node)+' has observed caption '+JSON.stringify(finish.node_label)+' after Finish.'
          +(request.target.label!==undefined&&finish.node_label!==request.target.label&&request.parameters.settings?.node_title===undefined
          ?' If the user requested a different caption, '
          +'use a NEW dock_node_apply operation_id on this SAME existing node with target.label set to the requested caption, '
          +'parameters:{settings:{}}, inputs:[], mappings:[], finish:"execute" and read.ports:[0]. This preserves the saved import configuration without uploading again.'
          :'')]:[]],
      configuration:{status:readingOnly?'not_requested':request.finish==='close'?'discarded':'applied'},
      checkpoint_kind:request.finish==='close'?'local_node_cancellation':'local_node_checkpoint',persisted_package_verified:false};
    if(request.target.kind==='new'&&request.parameters.preview_only===true&&state.output?.server_profile)result.next_step={
      tool:'dock_node_apply',original_operation_id:operation.id,
      instruction:'To import this file, continue with a NEW operation_id, target.kind="existing" and target.ref set to this receipt\'s node. '
        +'The preview leaves that node in the graph and discards the preview settings. Reuse the verified source and supply the full import settings.',
    };
    if(['imports.text','imports.excel'].includes(request.target.type)&&operation.importBindingInventory)result.configuration.bindings=structuredClone(operation.importBindingInventory);
    const variableMappings=state.phases.flatMap(p=>p.value?.variable_mappings??[]);
    if(variableMappings.length)result.configuration.variable_mappings=structuredClone(variableMappings);
    if(!readingOnly&&request.finish!=='close'&&handler.configurationReadback){
      try{
        result.configuration.readback=handler.configurationReadback({node:state.node,phases:state.phases,operation_id:operation.id});
        const bindings=state.phases.find(p=>p.phase==='node_finish')?.value?.bindings;
        if(['row_filter','grouping','sorting'].includes(result.configuration.readback.kind)&&bindings)result.configuration.bindings=structuredClone(bindings);
        result.warnings.push(...columnlessNotices(result.configuration.readback));
      }catch(error){
        // Projection uses only accepted receipts. Its failure cannot make the
        // completed UI phases uncertain or strand a quiet node without a phase.
        const reason=String(error.message).slice(0,1000);
        // The node ran with these settings and its phases are verified, so only their description is missing. A script is
        // different: its readback proves which code ran.
        if(state.execution.status==='completed'&&request.target.type!=='programming.javascript')result.warnings.push(
          'The node is configured and executed, but its settings could not be described in configuration.readback: '+reason
          +'. Nothing has to be repeated because of this; read a setting separately only if the task needs it.');
        else {
          result.status='FAILED';result.checkpoint_kind='local_node_failed';result.pending_phase=null;
          result.error={code:'NODE_CONFIGURATION_READBACK_FAILED',message:reason};
          result.next_step={tool:'dock_action_run',original_operation_id:operation.id,
            instruction:'All node phases and cleanup are verified, but the final configuration readback failed. The execution and output receipts are retained. '
              +'Do not resume this operation, repeat Execute, or recreate the node. Saving or another action is allowed; '
              +'use package.save_checkpoint with a NEW operation_id and the task package path to save the current scenario, and report the readback failure.'};
        }
      }
    }
    await acknowledge({phase:'node_checkpoint',signature,result});state.result=structuredClone(result);
    return result;
  } catch(error) {
    const boundary=state.phases.at(-1);
    if(/UI_SCAN_LIMIT|scan budget exceeded/.test(error.message)){
      const fields=state.phases.find(p=>p.phase==='input_mapping')?.value?.definition?.total_columns;
      error.message+=`. A page of this node is too large to read${fields?`: the node receives ${fields} fields`:''}. Fields it does not need can be excluded before it with transform.reform_columns.`;
    }
    const draftDeadline=Math.min(state.deadline,state.configure_deadline??state.deadline);
    if(request.target.type==='programming.javascript'&&request.mode==='script'
      &&!state.pending&&state.cleanup_complete&&!operation.transportUncertain
      &&['target','input_mapping','open','configure'].includes(boundary?.phase)
      &&(signal?.aborted&&error===signal.reason||now()>=draftDeadline)){
      // The last receipt proves the phase settled, but a JS wizard may still
      // hold an uncommitted draft. Retain its owner for the normal release.
      const node=state.node??boundary.value.node;
      const receipt={phase:boundary.phase,receipt_id:boundary.receipt_id,deadline:draftDeadline,
        effect_possible:false,before_node:structuredClone(node),boundary_settled:true};
      await acknowledge({phase:'node_draft_cleanup_required',signature,receipt});
      state.node=node;state.pending=receipt;state.cleanup_complete=false;
    }
    // The gesture was refused before the act: this step did nothing, and all before it is confirmed. The receipt is of the last step.
    const refused=error.receipt?.status==='NOT_APPLIED'&&(!operation.lastReceipt?.operation_id||error.receipt.operation_id===operation.lastReceipt.operation_id)
      &&error.receipt.effect_possible===false&&error.receipt.cleanup_complete===true
      &&!error.receipt.trace?.some(e=>['ui_preconditions_verified','ui_gesture_applied'].includes(e.event));
    const unread=refused&&state.pending?.phase==='read'&&error.receipt.action_key==='node.variables.variable_output.internal';
    const looked=refused&&onlyLooked(operation,state,request);
    const releaseNow=failure=>{
      const release=()=>releaseNodeApply({operation,handlers,drivers,record,signal,failure,
        releaseBeforeTarget:releaseStoppedTarget,launchRefused:refused&&(['execute_graph_node','execute_wizard'].includes(error.verb)||stepsLooked(operation,state)),looked});
      return operation.releaseOwnDraft?operation.releaseOwnDraft(release):release();
    };
    if(calculatorVariableMappingRefusal(operation,error.receipt)||restVariableMappingNoEffectRefusal(operation,error.receipt)||unionWizardOpeningRefusal(operation,error.receipt)
      ||variablesCalculatorDeactivationRefusal(operation,error.receipt)){
      try{return await releaseNow({code:'NODE_APPLY_STOPPED',message:String(error.message).slice(0,1000)});}
      catch { /* Foreign owners/masks and unknown cleanup retain the original phase. */ }
    }
    if(error.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'&&state.node&&state.pending&&!operation.transportUncertain) {
      try {return await releaseNow(error.nodeExecutionFailure);}
      catch { /* A native error never promotes an unconfirmed cleanup to PASS. */ }
    }
    if(request.target.type==='transform.enrich_data'&&state.pending?.phase==='output_mapping'&&error.code==='NODE_OUTPUT_FIELD_REQUIRED'){
      // Leave the wizard pending so this refusal cannot discard manual edits.
      state.output_mapping_refusal={code:error.code,message:`Required output source ${JSON.stringify(error.outputSource)}. ${error.message}`.slice(0,1000)};
    }
    // A completed configure refusal cancels only its own uncommitted draft
    // through the same receipt/owner/quiet-graph proof as manual release.
    // Unknown browser completion and a failed cleanup remain pending.
    const jsonTreeConfigureFailure=state.pending?.phase==='configure'&&request.target.type==='trees.from_json'
      ?{code:'NODE_APPLY_STOPPED',message:String(error.message).slice(0,1000)}:undefined;
    if(state.pending?.phase==='configure'&&!operation.transportUncertain
      &&(jsonTreeConfigureFailure||error.restConfigureFailure||['exports.text','exports.excel','exports.lgd'].includes(request.target.type)&&operation.lastReceipt?.action_key==='node.export.next')){
      try{return await releaseNow(error.restConfigureFailure??jsonTreeConfigureFailure);}
      catch(cleanupError){error.message+='; owned wizard cancellation unconfirmed: '+String(cleanupError.message).slice(0,240);}
    }
    // A handler's own check stopped the step inside its wizard or at reading (a field of another kind, a blocked port), or
    // Loginom itself refused the page and named the reason: every browser gesture before it is confirmed. Cancel that
    // draft at once, so the answer is the reason and the next request.
    // A stopped gesture, a lost reply, an expired or cancelled step keep their phase for the inspection, and so do an
    // export, whose release cannot tell whether a file was written, and JavaScript, which proves its own refusals.
    if((looked||['input_mapping','open','configure','output_mapping','read',...(refused?['node_finish','finish']:[])].includes(state.pending?.phase))&&!operation.transportUncertain
      &&operation.cleanupConfirmed!==false&&(!error.receipt&&!error.code&&error.name==='Error'||error.receipt?.error?.code==='WIZARD_PAGE_REFUSED'||refused)
      &&!signal?.aborted&&now()<(state.pending.phase==='read'?state.deadline:draftDeadline)
      &&!state.output_mapping_refusal&&(looked||!['exports.text','exports.excel','exports.lgd','programming.javascript'].includes(request.target.type))){
      try{return await releaseNow({code:'NODE_APPLY_STOPPED',message:(unread?'The variables were not read, and nothing was opened: '+error.receipt.error?.message
        :refused?'The step stopped at a gesture that was refused before it acted: '+(error.receipt.error?.message??error.message):String(error.message)).slice(0,1000),...(refused?refusalCause(error):{})});}
      catch { /* Without the proof of a quiet node the phase stays pending. */ }
    }
    // A later gesture on the scheme was refused before the act. What was made before it stands and is named at once.
    if(error.refusedStep===true&&state.pending?.phase==='target'&&!state.node&&releaseStoppedTarget&&!operation.transportUncertain&&!signal?.aborted){
      try{return await releaseNow({code:'NODE_APPLY_STOPPED',message:String(error.message).slice(0,1000)});}
      catch { /* Without the proof of the scheme the phase stays pending. */ }
    }
    // A cancelled output reread has no unresolved launch. Release only after
    // its driver proves settled browser cleanup and the same quiet graph.
    if(readingOnly&&request.mode===NODE_READ_MODE&&request.target.type==='programming.javascript'
      &&state.pending?.phase==='read'&&signal?.aborted&&error===signal.reason){
      try{return await releaseNodeApply({operation,handlers,drivers,record,cancelledRead:true});}
      catch { /* Unconfirmed cleanup or its journal ACK keeps the original phase pending. */ }
    }
    // No automatic rollback and no repetition of an unknown upload/run/save.
    // status/wait/inspect remain the responsibility of the owning runtime.
    if(readingOnly&&state.pending?.phase==='read'&&error.code==='NODE_READ_SCHEMA_CHANGED')state.read_schema_changed=true;
    // A10: the new target was created before a later target gesture stopped; name it, not null.
    const createdTarget=!state.node&&request.target.kind==='new'&&state.effect_possible&&typeof operation.targetPhase?.targetId==='string'
      ?{document_id:request.document_id,workflow_id:request.workflow_ref.workflow_id,node_id:operation.targetPhase.targetId}:null;
    return {operation_id:operation.id,status:state.verified_refusal||treeSeparatorRefused&&state.effect_possible?'FAILED':state.effect_possible?'AMBIGUOUS':'NOT_APPLIED',effect_possible:state.effect_possible,
      phases:state.phases.map(({value,...p})=>p),node:state.node??createdTarget,execution:state.execution,output:state.output,
      package_saved:false,cleanup_complete:state.cleanup_complete,warnings:[],
      ...(state.existing_read_refusal?{next_step:{tool:'dock_node_read',original_operation_id:operation.id,
        instruction:error.code==='NODE_EXECUTION_RUNNING'
         ?'The native server execution is still running. To wait again, use a NEW operation_id and source_operation_id:"'+request.parameters.source_operation_id+'" to repeat the wait and read the same output.'
         :'The output is out of date, for example after an edit upstream. No Execute was sent. If the task includes building, fixing or checking this scenario, repeat with execution:"execute" and a NEW operation_id; on the agent copy the application asks about exports itself, in any other package ask before running a chain with exports. If the user only asked to look, say that the result is out of date.'}}:{}),
      ...(state.javascript_wizard_refusal&&state.verified_refusal?{configuration:{status:'discarded'},
        checkpoint_kind:'local_node_failed',persisted_package_verified:false}:{}),
      ...(state.verified_refusal&&state.cleanup_complete&&!state.pending&&state.node
        ?{next_step:state.javascript_wizard_refusal?{tool:'dock_node_apply',original_operation_id:operation.id,
          instruction:'Loginom rejected the JavaScript draft. Its dialog and draft were closed; the committed source, native settings and complete graph were independently rechecked unchanged. Correct source_text and submit a NEW operation_id on the SAME existing target '+JSON.stringify(state.node)
            +' with expected_source_sha256:'+state.javascript_wizard_refusal.retained_source.source_sha256
            +'. Preserve inputs:[] and mappings:[]. Do not recreate or save the package; no explicit Execute was sent.'}
          :state.export_download_refusal?{tool:'dock_action_run',original_operation_id:operation.id,
          instruction:'The native export completed, but its download was not confirmed. The original scenario is restored, its temporary download lease released and no phase remains unresolved. Save the scenario with dock_action_run using action_key package.save_checkpoint, a NEW operation_id and the task package path in parameters.path. Report the download as unconfirmed. Do not resume this failed operation, repeat export, or recreate the node.'}
          :state.javascript_read_refusal?{tool:'dock_node_apply',original_operation_id:operation.id,
          instruction:'JavaScript full reading exceeds the bounded row, cell or byte window. The owned output read has confirmed cleanup and execution is retained. No phase remains unresolved; saving or another action is allowed. Do not recreate or reconfigure the node. Use a NEW operation_id on the SAME existing target with parameters:{}, inputs:[], mappings:[], finish:"execute" and read:{ports:[0],sample_rows:100,require_exact_numbers:true} without full coverage for a sample, or verify the complete downloaded CSV Export.'}
          :state.native_read_refusal?{tool:'dock_node_apply',original_operation_id:operation.id,
          instruction:'Full native reading was refused, as the error says. The owned Preview is closed, workflow restored and execution retained. No operation remains unresolved; saving or another action is allowed. Do not recreate or reconfigure the node. For a scalar report use a NEW operation_id with the SAME existing target, parameters:{}, inputs:[], mappings:[], finish:"execute" and read:{ports:[0],sample_rows:100,require_exact_numbers:true} without full coverage. This does not authorize ordinary reading of Variant values.'}:state.input_run_unasked?{tool:'dock_node_apply',original_operation_id:operation.id,
          instruction:'The input draft was closed unchanged and no phase is pending; saving the package and work on other nodes are allowed. Repeat this request with finish:"execute" and a NEW operation_id on the SAME target '+JSON.stringify(state.node)+'. The application asks the user about exports itself; REST, SOAP, database and program nodes run without a question. No inspection or recovery is needed.'}
          :state.input_materialization_refusal?{tool:'dock_node_apply',original_operation_id:operation.id,
          instruction:'The input draft was closed unchanged and no phase is pending; saving the package and work on other nodes are allowed. '
            +'Loginom could not run the saved configuration of this node before reading its input ('+state.input_materialization_refusal+'). '
            +'If the node is on a Condition branch that the current variable value leaves inactive, set the variable value that activates this branch, execute the Condition, then repeat this request with a NEW operation_id on the SAME target '+JSON.stringify(state.node)+'. '
            +'Otherwise fix the failing upstream node first. No inspection or recovery is needed.'}
          :state.input_duplicate_refusal?{tool:'dock_node_apply',original_operation_id:operation.id,
          instruction:'The input draft was closed unchanged and no phase is pending; saving the package and work on other nodes are allowed. '
            +'Loginom keeps the saved input field(s) '+state.input_duplicate_refusal.map(d=>d.name+' and its added twin '+d.twin+' (both bound to upstream '+d.source+')').join(', ')
            +' after the upstream type was restored. Re-executing upstream nodes, repeating the same input link, input autosync or complete settings cannot remove the twin. '
            +'Replace the node: first create a NEW '+request.target.type
            +' with a NEW operation_id from the same upstream output with the complete intended settings and label, then dock_node_delete the old node '
            +JSON.stringify(state.node)+' and reconnect any nodes it fed to the new one.'}
          :state.input_retyped_refusal?{tool:'dock_node_apply',original_operation_id:operation.id,
          instruction:'The input draft was closed unchanged and no phase is pending; saving the package and work on other nodes are allowed. '
            +'An upstream type change orphaned the saved input field(s) '+state.input_retyped_refusal.map(f=>f.name+' ('+f.type+' -> '+f.source_type+')').join(', ')
            +'. Re-executing upstream nodes, repeating the same input link, input autosync or complete settings cannot rebind them, '
            +'and restoring the upstream type does not either: Loginom keeps the added field beside the saved one (the node then runs again, but only as it was saved). '
            +'Replace the node: first create a NEW '+request.target.type
            +' with a NEW operation_id from the same upstream output with the complete intended settings and label, then dock_node_delete the old node '
            +JSON.stringify(state.node)+' and reconnect any nodes it fed to the new one.'}
          :correctNodeRequest(request,state.node,state.export_destination_conflict===true)}:{}),
      ...(state.refusal_instruction&&state.cleanup_complete&&!state.pending
        ?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,instruction:state.refusal_instruction}}:{}),
      // A read-only check refused before any target gesture, so there is no node to correct or inspect.
      ...(state.pre_target_refusal&&state.verified_refusal&&state.cleanup_complete&&!state.pending&&!state.node&&!createdTarget
        ?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,instruction:preTargetRefusalInstruction(request,state.pre_target_refusal)}}:{}),
      ...(state.correctable_import_request==='other_file'&&state.cleanup_complete&&!state.pending?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'The import wizard draft was discarded, the settings are as they were and the SAME node is back in the graph. Repeat the same request with a NEW operation_id and either settings.source.source_path of the verified file, to switch to it, '
          +'or a reference to the file this Import reads, to keep it: take it with dock_storage_source by the path in the error. Target:'+JSON.stringify({kind:'existing',type:'imports.text',ref:state.node})+'. Do not recreate the node or reupload the file.'}}
        :state.correctable_import_request&&state.cleanup_complete&&!state.pending?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'The import wizard draft was discarded and the SAME node is back in the graph. '+(state.correctable_import_request==='initial_settings'
          ?'This node has no saved source. Supply complete settings.source with explicit source_path equal to the verified upload destination, encoding, rows_to_skip and first_line_as_title, complete settings.format and either nonempty settings.columns with at least one used field or auto_detect_columns=new/all without columns. Submit a NEW operation_id with target:'
          :state.correctable_import_request==='readiness'
          ?'The wizard did not reach an expected state, so no setting was saved. Submit a NEW operation_id with the SAME settings and target:'
          :'Correct settings using the observed source names/labels and submit a NEW operation_id with target:')+JSON.stringify({kind:'existing',type:'imports.text',ref:state.node})+'. Keep the verified upload source, inputs:[] and mappings:[]. Supply the complete source, format and column settings (or native detection) again because the rejected draft was not saved. Do not recreate the node or reupload the file.'}}:{}),
      ...(state.correctable_excel_names&&state.cleanup_complete&&!state.pending?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'The Excel wizard draft was discarded and the SAME node is back in the graph'+(request.target.kind==='new'?' without saved settings':'')
          +'. Loginom named the columns as listed in the error (with several header rows it joins their texts). Submit a NEW operation_id with target:'
          +JSON.stringify({kind:'existing',type:'imports.excel',ref:state.node})+', the same verified source, sheet and header_rows, and excel.columns in that order with source_name equal to each observed name (keep your name/label/type). Do not recreate the node or reupload the file.'}}:{}),
      ...(state.condition_wizard_retry&&state.cleanup_complete&&!state.pending&&state.node?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:conditionWizardRetryInstruction(request,state.node)}}:{}),
      ...(state.correctable_excel_retry&&state.cleanup_complete&&!state.pending?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'The Excel wizard did not react to the gesture named in the error; its draft was discarded and the SAME node is back in the graph'
          +(request.target.kind==='new'?' without saved settings':'')+'. Submit a NEW operation_id with target:'
          +JSON.stringify({kind:'existing',type:'imports.excel',ref:state.node})+' and the SAME source and excel settings. Do not recreate the node or reupload the file.'}}:{}),
      ...(state.correctable_calculator_request&&state.cleanup_complete&&!state.pending?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'Retained calculator settings were independently rechecked unchanged. Correct expressions and submit a NEW operation_id with the SAME existing target '+JSON.stringify(state.node)+'. '+(state.calculator_default_expression?'The restored node has the blank default Expr1. Correct the formula by updating target:{kind:"existing",name:"Expr1"} inside the first expression with replace:false (name/label/type may be changed). replace:true replaces an INPUT field, not the saved expression. Do not leave this blank default behind. ':'To execute/read without changing formulas use parameters:{expressions:[]}; to edit a retained expression use target:{kind:"existing",name:"existing_name"} inside that expression. ')+'Keep existing connections: inputs:[] and mappings:[]. Do not create another node.'}}:{}),
      ...(state.javascript_declared_output_required&&state.cleanup_complete&&!state.pending?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'FS/Fetch scripts need declared output columns before execution. Submit a NEW operation_id: configure a NEW JavaScript node with parameters.schema_mode:"declared" and complete columns, retaining the intended source and inputs, then finish:"execute". Existing-node requests cannot change schema mode. Alternatively configure the SAME target with finish:"done", read:{ports:[],sample_rows:0,require_exact_numbers:false} and no coverage. Other import admission rules still apply.'}}:{}),
      // beta-stabilize 1a: the named link did not match the live graph before any gesture.
      ...(/^LINK_REMOVAL_REFUSED:/.test(String(error.message))&&!state.effect_possible&&state.cleanup_complete&&!state.pending?{next_step:{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'Nothing was changed. Read the current links with dock_workspace_observe and name the exact existing table link into this node: remove_inputs[].source, output and input must match the single link on that input. If no link remains there, report that it is already disconnected. Otherwise retry with a NEW operation_id; do not delete or recreate nodes.'}}:{}),
      pending_phase:state.pending?.phase??null,error:state.output_mapping_refusal??(state.javascript_wizard_refusal&&state.verified_refusal
        ?{code:'JAVASCRIPT_WIZARD_SOURCE_REJECTED',message:String(error.message).slice(0,1000),native:state.javascript_wizard_refusal.native}
        :error.nodeExecutionFailure??{code:treeSeparatorRefused?'REQUEST_REJECTED':state.existing_read_refusal||error.code==='NODE_GRAPH_CONFLICT'?error.code:state.javascript_declared_output_required?JAVASCRIPT_EFFECTS_REQUIRE_DECLARED_OUTPUT:/^(BINDING_PARAMETER_UNSUPPORTED|BINDING_CONFLICT|BINDING_VARIABLE_MISSING|BINDING_TYPE_MISMATCH|BINDING_NULL_UNSUPPORTED|BINDING_VALUE_INVALID|BINDING_PORT_MISMATCH|BINDING_SOURCE_UNVERIFIED|UNION_AUTO_MATCH_AMBIGUOUS|LOGINOM_IMPORT_SCHEMA_CHANGED|LOGINOM_ROW_COUNT_MISMATCH|LOGINOM_ROW_COUNT_UNAVAILABLE|LOGINOM_FILE_CHANGED|NODE_LABEL_NOT_PRESERVED|LINK_REMOVAL_REFUSED):/.exec(String(error.message))?.[1]??'NODE_APPLY_STOPPED',message:plainPageError(error.message).slice(0,1000),
        ...refusalCause(error)})};
  }
}

/** Ends a stopped operation without continuing it. Only the trusted driver's
 * release proof clears the phase; verified phases keep their facts, while an
 * unverified commit or launch is reported as unknown rather than inferred.
 */
export async function releaseNodeApply({operation,handlers,drivers,record,signal,releaseBeforeTarget,failure,editedDraft=false,cancelledRead=false,launchRefused=false,looked=false}) {
  const state=operation.nodeApply,pending=state?.pending??(!state?.node&&state?.target_reconciled?{phase:'target'}:null),request=state?.request;
  requireValue(!cancelledRead||pending?.phase==='read'&&request?.mode===NODE_READ_MODE
    &&request.target.type==='programming.javascript','Only a stopped JavaScript output reread can complete as cancelled');
  if(pending&&!state.node&&!state.result&&['source','workflow','target'].includes(pending.phase)&&releaseBeforeTarget){
    validateNodeApplyRequest(request,handlers);
    const proof=await releaseBeforeTarget();
    requireValue(proof?.verified===true&&proof.cleanup_complete===true&&['found','not_created'].includes(proof.target_state)
      &&(proof.target_state==='not_created'?proof.node===null:proof.node?.document_id===request.document_id
        &&proof.node?.workflow_id===request.workflow_ref.workflow_id&&id(proof.node.node_id)), 'Pre-target release proof differs');
    const result={operation_id:operation.id,status:'FAILED',effect_possible:state.effect_possible,
      phases:state.phases.map(({value,...p})=>p),node:proof.node,execution:state.execution,output:state.output,
      package_saved:false,cleanup_complete:true,configuration:{status:request.mode===NODE_ADD_ONLY_MODE&&proof.node?'unknown':'not_requested'},warnings:proof.warnings??[],
      checkpoint_kind:'local_node_released',persisted_package_verified:false,pending_phase:null,released_phase:pending.phase,
      error:failure??proof.failure??{code:'NODE_OPERATION_RELEASED',message:'Early node phase released after confirmed browser completion and a quiet original graph; the stopped phase was not repeated.'},
      next_step:request.mode===NODE_READ_MODE?{tool:'dock_node_read',original_operation_id:operation.id,
        instruction:'The early read was released without reading output. Call dock_node_read with a NEW operation_id and source_operation_id:'
          +JSON.stringify(request.parameters.source_operation_id)+'. Do not reconfigure or recreate its existing node.'}
        :{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'The original operation remains unsuccessful. Correct the request and use a NEW operation_id with target:'
          +JSON.stringify(proof.node?{kind:'existing',type:request.target.type,ref:proof.node}:request.target)
          +'. '+(proof.node&&request.target.type==='programming.javascript'?javascriptDraftRecoveryInstruction(request)
            :proof.node?'The partial target was found; do not recreate it. Supply complete intended settings and complete intended inputs, preserving all observed existing links.':'This operation did not create its target.')
          +' Source/preflight effects are not undone; no settings, output or package persistence are verified by release.'}};
    const event={operation_id:operation.id,action_key:'node.apply',action_revision:NODE_CONTRACT_REVISION,
      phase:'node_operation_released',signature:state.signature,receipt:{...pending,proof},result};
    const saved=await record(event);
    requireValue(saved&&hash(Object.fromEntries(Object.keys(event).map(k=>[k,saved[k]])))===hash(journalCopy(event,saved)),'Node phase journal acknowledgement differs');
    state.pending=null;state.cleanup_complete=true;state.result=structuredClone(result);
    delete operation.launchedRun;
    return result;
  }
  requireValue(pending&&state.node&&!state.result&&typeof drivers?.releasePending==='function',
    'Release proof unavailable: no stopped phase of a known node with a release verifier');
  const {handler}=validateNodeApplyRequest(request,handlers);
  const proof=await drivers.releasePending(state,{signal});
  requireValue(proof?.verified===true&&proof.cleanup_complete===true
    &&['document_id','workflow_id','node_id'].every(k=>proof.node_context?.[k]===state.node[k]),'Release proof differs from the stopped node');
  const nodeRemoved=editedDraft&&proof.node_removed===true;
  const verified=name=>state.phases.some(p=>p.phase===name);
  const committed=request.finish!=='close'&&(verified('finish')||handler.output_wizard==='separate'&&verified('node_finish')&&verified('output_mapping'));
  const launch=!launchRefused&&nodePhaseMayHaveLaunched(pending.phase,request.finish);
  const readingOnly=request.mode===NODE_READ_MODE||isUnchangedTextImportExecution(request)||handler?.unchangedExecution?.(request)===true||isUnchangedTransformExecution(request,handler);
  // Export release proves only workspace cleanup. An unconfirmed launch may
  // already have written a file; never infer its settings or offer a replay.
  const exportRelease=['exports.text','exports.excel','exports.lgd'].includes(request.target.type);
  // Closing a stopped script wizard proves release, not the retained source,
  // settings or any internal JavaScript materialization effects.
  const javascriptDraft=request.target.type==='programming.javascript'&&request.mode==='script'
    &&(pending.boundary_settled===true||['input_mapping','open','configure','node_finish'].includes(pending.phase));
  // Settings that cannot be described must not hold a proven release.
  const described=()=>{try{return {readback:handler.configurationReadback({node:state.node,phases:state.phases,operation_id:operation.id})};}catch{return {};}};
  const configuration=readingOnly?{status:'not_requested'}:nodeRemoved||exportRelease||javascriptDraft?{status:'unknown'}:committed?{status:'applied',...(verified('finish')&&handler.configurationReadback?described():{})}
    // Another input's wizard may already have been committed inside the same phase.
    :{status:proof.cleanup.wizard_closed&&!verified('node_finish')&&!operation.wizardCommitted?'discarded':'unknown'};
  const execution=exportRelease||javascriptDraft?{status:'unknown',execution_id:state.execution.execution_id??null}
    :['completed','failed','cancelled'].includes(state.execution.status)||!launch?state.execution
    :{status:'unknown',execution_id:state.execution.execution_id??null};
  // A released reread keeps its source unless that schema was observed stale.
  const readSource=readingOnly&&!state.read_schema_changed?request.parameters.source_operation_id
    :pending.phase==='read'&&execution.status==='completed'&&configuration.readback?operation.id:null;
  const untouched=looked&&proof.effect_possible===false&&!!proof.graph&&hash(releaseGraph(operation.targetPhase.final_graph))===hash(proof.graph);
  const nothingDone=untouched||launchRefused&&readingOnly&&state.phases.every(p=>p.effect_possible===false);
  const result={operation_id:operation.id,status:nothingDone?'NOT_APPLIED':'FAILED',effect_possible:!nothingDone,phases:state.phases.map(({value,...p})=>p),
    node:nodeRemoved?null:state.node,execution,output:state.output,package_saved:false,cleanup_complete:true,
    warnings:[...(proof.cleanup.wizard_closed?['The unsaved wizard draft of this node was cancelled during release.']:[]),
      ...(/^Порт ".+" не настроен$/.test(failure?.native?.message??'')?['Loginom often says this when a field that the saved settings of the node use is no longer in its input: removed, renamed or of another type. '
        +'If its type was changed at a node above, set the previous type there first: this node then runs again as it was saved, while settings sent to it now are refused. '
        +'Otherwise compare the settings with the fields of the source and send settings over the present fields; an unchanged run then fails again.']:[]),
      ...(!readingOnly&&proof.cleanup.read_view_restored?['The output Table view opened for reading was restored and closed during release.']:[]),
      ...(proof.cleanup.views_returned?[readingOnly?'The node visualizers were left during release.'
        :'The node visualizers opened for reading were left during release; a Table visualizer added by the stopped read may remain on its output port.']:[])],
    configuration,checkpoint_kind:'local_node_released',persisted_package_verified:false,pending_phase:null,released_phase:pending.phase,
    error:failure??proof.failure??state.output_mapping_refusal??(cancelledRead?{code:'NODE_READ_CANCELLED',message:'The local output read was cancelled after confirmed cleanup on the same quiet graph; the completed execution is retained.'}
      :{code:'NODE_OPERATION_RELEASED',message:'Phase '+pending.phase+' stopped without a verified receipt. The operation was released after Dock proved the node rests unlocked on an unchanged quiet graph; nothing of the stopped phase was repeated.'}),
    next_step:editedDraft?{original_operation_id:operation.id,
      instruction:(nodeRemoved?'The original node is no longer on the current scenario graph. Its draft cannot be saved to that node.'
        :'The original node is on the current scenario graph. Preserve the manual changes.')
        +' Read the current scenario and continue with a new operation_id.'}
      :exportRelease?{tool:'dock_action_run',original_operation_id:operation.id,
      instruction:'The stopped text export was released, but its settings, execution and file output remain unverified. '
        +'Do not resume this operation, repeat the export or recreate the node: a file may already have been written. '
        +'Save the retained scenario with dock_action_run using action_key package.save_checkpoint, a NEW operation_id '
        +'and the task package path in parameters.path, or continue work on other nodes. Report export and download as unconfirmed.'}
      :readSource?{tool:'dock_node_read',original_operation_id:operation.id,
      instruction:(readingOnly?'This output read was released. ':'The node is configured and executed; only reading its output stopped. ')
        +'To read the output, call dock_node_read with a NEW operation_id and source_operation_id:"'+readSource+'". Saving the package and work on other nodes are allowed now.'}
      :state.output_mapping_refusal?{tool:'dock_node_apply',original_operation_id:operation.id,
        instruction:'Retry Enrich with a NEW operation_id, target:'+JSON.stringify({kind:'existing',type:request.target.type,ref:state.node})
          +', inputs:[], the original mode and parameters, and finish:'+JSON.stringify(request.finish)+'. Keep the required source in any Enrich output mapping. '
          +'For column projection alone use mappings:[], then connect Enrich output 0 to transform.reform_columns in scalar mode. '
          +'Exclude the named field there via parameters.changes with field.kind:"input_field" and excluded:true. '
          +'List only retained fields in the requested order in the Reform output mapping. Verify the Reform output before any requested export or package.save_checkpoint.'}
      :{tool:'dock_node_apply',original_operation_id:operation.id,
      instruction:'Configuration: '+configuration.status+'. Execution: '+execution.status+'. Do not recreate the node and do not resume this released operation. To continue with this node, submit a NEW operation_id with target:'
        +JSON.stringify({kind:'existing',type:request.target.type,ref:state.node})
        +(javascriptDraft?'. '+javascriptDraftRecoveryInstruction(request):request.target.type==='transform.cross_table'
          ?' and inputs:'+JSON.stringify(request.inputs)+(request.inputs.length
            ?' (reuse the same input-zero source/output), supplying the complete intended CrossTable settings'
            :' and parameters:{} to execute the retained CrossTable configuration. To change roles or facts, supply complete settings and one explicit input zero from the observed source/output')
          :request.target.type==='transform.group_data'
          // Complete grouping settings require their input (grouping-parameters.mjs); a
          // preserved configuration keeps inputs:[] (A13 №2 call 53 was refused for this).
          ?(failure?.code==='NODE_EXECUTION_FAILED'?' and':' and either parameters:{} with inputs:[] to execute the retained grouping, or')
            +' complete group_by and measures with one explicit input zero naming the observed source/output (the existing link stays); the input fields are then checked before any launch'
          :' and inputs:[] (existing links stay), supplying the complete intended settings for an existing node of this type')
        +'; choose finish:"execute" when output is needed. Saving the package and work on other nodes are allowed now.'}};
  if(untouched){
    const instruction='Nothing was created or changed, so no inspection or release is needed. Repeat this request with a NEW operation_id.';
    Object.assign(result,{warnings:[],execution:state.execution,configuration:{status:'not_requested'},error:{...result.error,message:result.error.message+'. The scheme is unchanged. '+instruction},
      next_step:{tool:request.mode===NODE_READ_MODE?'dock_node_read':'dock_node_apply',original_operation_id:operation.id,instruction}});
  }
  const event={operation_id:operation.id,action_key:'node.apply',action_revision:NODE_CONTRACT_REVISION,
    phase:'node_operation_released',signature:state.signature,receipt:{...pending,proof},result};
  const saved=await record(event);
  requireValue(saved&&hash(Object.fromEntries(Object.keys(event).map(k=>[k,saved[k]])))===hash(journalCopy(event,saved)),'Node phase journal acknowledgement differs');
  state.pending=null;state.cleanup_complete=true;state.effect_possible=!nothingDone;state.result=structuredClone(result);
  delete operation.launchedRun;
  return result;
}

// The receipt names each removed link by its public endpoints only.
// Every step so far only selected a node, moved the view or read the scenario variables, and the target phase only found the existing node.
const LOOKS=new Set(['ui.act','node.viewport.reveal.internal','node.variables.user_runtime_read.internal']);
const stepsLooked=(operation,state)=>operation.stepKeys instanceof Set&&[...operation.stepKeys].every(key=>LOOKS.has(key))&&operation.nodeChangePossible!==true
  &&state.phases.every(p=>['workflow','target'].includes(p.phase)||p.effect_possible===false);
const onlyLooked=(operation,state,request)=>stepsLooked(operation,state)&&request.target.kind==='existing'&&state.target_preflight_effect_possible!==true
  &&state.execution.status==='not_requested'&&state.phases.some(p=>p.phase==='target'&&p.effect_possible===false)
  &&!!operation.targetPhase?.final_graph&&!operation.targetPhase.pending&&!operation.targetPhase.receipts?.length;
const refusalCause=error=>typeof error.receipt?.error?.code==='string'&&typeof error.receipt.error.message==='string'?{cause:{code:error.receipt.error.code.slice(0,120),message:String(error.receipt.error.message??'').slice(0,240)}}:{};
const launchedAt=({execution})=>execution.status==='pending'&&execution.started_at?{started_at:execution.started_at}:{};
const targetWarnings=state=>state.phases.find(p=>p.phase==='target')?.value?.target?.warnings??[];
// An output driver removed excluded columns that lost their source above the node or in its settings.
const goneColumnWarnings=state=>{
  const mapped=state.phases.flatMap(({value})=>[value,...Array.isArray(value?.ports)?value.ports:[]]);
  const names=[...new Set(mapped.flatMap(v=>[v?.inline_mapping,...Array.isArray(v?.changes)?v.changes:[]].flatMap(c=>c?.gone_columns??[])))].map(name=>'«'+name+'»');
  return names.length?['Excluded from the output of this node earlier and now without a source: '+names.join(', ')+'. Dock removed this from the output list, '
    +'where Loginom had kept it; the output table does not change by this.']:[];
};
// An input without automatic synchronization could not take its new source as it stood (saved-inputs.mjs).
const synchronizedInputWarnings=state=>[...new Set(state.phases.flatMap(({value})=>value?.synchronized_inputs??[]).map(({port,added})=>'Input '+port+' of this node now has every field of its new source: '
  +'its automatic synchronization is off, and with the columns it had this request could not go through, so its previous set of columns was not kept.'
  +(added.length?' New there: '+added.slice(0,12).map(name=>'«'+name+'»').join(', ')+(added.length>12?' and '+(added.length-12)+' more':'')+'.':'')
  +' Tell the user, who may have left some of them out on purpose.'))];
const stepWarnings=state=>[...targetWarnings(state),...goneColumnWarnings(state),...synchronizedInputWarnings(state),...(state.below_warnings??[])];
const removedLinks=target=>target.target?.removed_links?.length
  ?{removed_links:target.target.removed_links.map(link=>Object.fromEntries(['source','output','target','input'].map(f=>[f,link[f]])))}:{};

const PRE_TARGET_REFUSALS=['reform_mapped_preflight_completed','missing_values_preflight_completed','crosstable_preflight_completed',
  'saved_input_preflight_completed','source_activation_failed','rest_saved_connection_refused','database_connection_refused'];

function preTargetRefusalInstruction(request,kind) {
  const target=JSON.stringify(request.target);
  if(kind==='rest_saved_connection_refused')return 'The existing REST and its saved connection were not changed; opening its settings may have left it inactive. '
    +'No phase is pending, so no inspection or release is needed. Do what the error names, each step with a NEW operation_id: repeat on target:'+target+' with its own connection.name, or, when another REST shares that connection, replace this node. '
    +'To keep everything as it is, repeat with its saved connection values.';
  if(kind==='database_connection_refused')return 'The import node was not created or changed, and the scenario was reread as it was before. No phase is pending, so no inspection or release is needed; '
    +'saving and other steps are allowed. Do what the error names, each step with a NEW operation_id.';
  if(kind==='crosstable_fields')return (request.target.kind==='new'?'No CrossTable node was created':'The existing CrossTable was not changed')
    +': the request failed the upstream field check, whose output editor was cancelled unchanged and whose activity was restored (re-executing it if needed). No phase is pending, so no inspection or release is needed. Correct the request as the error describes (a non-discrete column needs the transform.reform_columns step it names, then the CrossTable input from that node) and submit it with a NEW operation_id and target:'
    +target+'.';
  return (request.target.kind==='new'?'No node was created':'The existing node\'s settings were not changed')
    +': the request was refused before any target gesture, as the error describes. '
    +(kind==='saved_input_preflight_completed'
      ?'Its saved inputs were read for the check and closed unchanged; opening them may have left the node inactive. '
      :kind==='source_activation_failed'
      ?'Only the source was run. '
      :kind==='reform_mapped_preflight_completed'
      ?'Its input mapping and saved settings were read for the check and closed unchanged; opening them may have left the node inactive. '
      :kind==='javascript_existing_schema_mode_refused'
      ?'Its saved source and settings were read for the check and that read was discarded unchanged. '
      :'The source output editor read for the check was cancelled unchanged and the source activity was restored (re-executing it if needed). ')
    +'No phase is pending, so no inspection or release is needed. Correct the request as the error describes and submit it with a NEW operation_id and target:'
    +target+'.';
}

export function nodePhaseMayHaveLaunched(phase,finish) {
  return ['materialization_start','materialization_execute','execute'].includes(phase)||phase==='finish'&&finish==='execute';
}

function correctNodeRequest(request,node,exportConflict=false) {
  return {tool:'dock_node_apply',original_operation_id:request.operation_id,
    instruction:'The failure is known and cleanup is verified. Correct the indicated settings or inputs and submit a NEW operation_id with target:'
      +JSON.stringify({kind:'existing',type:request.target.type,ref:node})
      +'. Preserve the existing graph and source receipts. Do not recreate the node or inspect an unknown effect: no effect is unresolved.'
      +(exportConflict?' The existing destination file was preserved by overwrite:"reject". Choose parameters.destination allowed by the task, or use parameters.overwrite:"replace" with an explicit destination ONLY if the user authorized replacement of that file. Otherwise retain reject and report the path conflict; do not invent a different required path. finish:"done" still checks destination conflicts and does not verify file export. Do not restore an older destination unless the task requires it.':'')};
}

// D54: the Condition wizard did not settle in time and its draft was discarded. The request was valid. ports accepts only a
// NEW node, and the new node now has no ports or links: remove it, then repeat. An existing node is repeated in place.
function conditionWizardRetryInstruction(request,node) {
  return 'The Condition wizard did not become ready in time; this is Loginom UI timing, not an error in the request. Its draft was discarded and no setting was saved. '
    +(request.target.kind==='new'
      ?'The Condition created by this operation stays on the graph without ports or links: remove it with dock_node_delete and node '+JSON.stringify(node)
        +', then repeat the SAME request unchanged (target new, mode ports) with a NEW operation_id. Do not configure it with variable_branch: it has no ports.'
      :'Repeat the SAME request unchanged with a NEW operation_id on the SAME target '+JSON.stringify({kind:'existing',type:request.target.type,ref:node})+'.')
    +' Saving the package and work on other nodes are allowed now.';
}

function javascriptDraftRecoveryInstruction(request) {
  return 'Inspect the saved source with dock_node_read kind:"source" on this node. To replace the source, send source_text and the verified expected_source_sha256. For an unconfigured JavaScript node, supply the intended schema_mode and all columns in declared mode. Keep mappings:[] and retain the original input_state when supplied. Keep existing table links with inputs:[] or supply the intended input if still missing.'
    +(request.variable_inputs?.length?' For an unconfigured variable-only node, identify the same variable source and port with variable_inputs:'+JSON.stringify(request.variable_inputs)+'.':'');
}

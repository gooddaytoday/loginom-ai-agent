import {retainCrossTableReadPolicy} from './crosstable-schema.mjs';
// A reread is built from a completed local node receipt, never caller-provided
// formulas or arbitrary browser/node identities. Its runtime uses the same gate.
export const NODE_READ_MODE='read_existing_output';
const need=(ok,message)=>{if(!ok)throw Error(message);};
// No input/configuration/mapping edit is requested. Execute the saved node
// through the existing read lifecycle, rather than committing its wizards
// after a preliminary execution (which would deactivate that result).
export function isUnchangedTransformExecution(request,handler){
 const type=request?.target?.type,p=request?.parameters;
 return request?.target?.kind==='existing'&&request.finish==='execute'
  &&Array.isArray(request.inputs)&&request.inputs.length===0
  &&Array.isArray(request.mappings)&&request.mappings.length===0
  &&p&&typeof p==='object'&&!Array.isArray(p)
  &&(type==='variables.from_table'&&request.mode==='aggregate'&&Object.keys(p).length===0&&!(request.variable_inputs?.length)
   ||handler?.binding_schema&&['transform.group_data','transform.sorting'].includes(type)&&request.mode===(type==='transform.group_data'?'aggregate':'keys')&&Object.keys(p).length===0&&!(request.bindings?.length)&&!(request.variable_inputs?.length)
   ||type==='control.supernode'&&['tabular_boundary','variable_boundary'].includes(request.mode)&&Object.keys(p).length===0
   ||type==='research.quality'&&request.mode==='profile'&&Object.keys(p).length===0
   ||type==='transform.filter_data'&&request.mode==='conditions'&&Object.keys(p).length===0&&!(request.bindings?.length)&&!(request.variable_inputs?.length)
   ||type==='variables.replace'&&['exact','rules'].includes(request.mode)&&Object.keys(p).length===0&&!(request.variable_inputs?.length)
   ||type==='transform.enrich_data'&&request.mode==='left'&&Object.keys(p).length===0
   ||type==='transform.col_union_data'&&request.mode==='positional'&&Object.keys(p).length===0
   ||type==='transform.join_data'&&['inner','left','right','full','difference'].includes(request.mode)&&Object.keys(p).length===0
   ||type==='transform.reform_columns'&&request.mode==='scalar'&&Object.keys(p).join(',')==='changes'
    &&Array.isArray(p.changes)&&p.changes.length===0);
}
// An empty existing Import patch requests execution of its current native
// configuration, not a new file or an upload receipt from a previous session.
export function isUnchangedTextImportExecution(request){
 return request?.target?.type==='imports.text'&&request.target.kind==='existing'
  &&!request.bindings?.length
  &&request.mode==='delimited'&&request.finish==='execute'
  &&Array.isArray(request.inputs)&&request.inputs.length===0
  &&Array.isArray(request.mappings)&&request.mappings.length===0
  &&request.parameters&&Object.keys(request.parameters).join(',')==='settings'
  &&request.parameters.settings&&typeof request.parameters.settings==='object'
  &&!Array.isArray(request.parameters.settings)&&Object.keys(request.parameters.settings).length===0
  &&Array.isArray(request.read?.ports)&&request.read.ports.length===1&&request.read.ports[0]===0;
}
function retainedMappingSchemas(node,sourceId,type,condition){
 const r=node.configuration?.readback;
 if(condition)need(r?.kind==='control_condition'&&r.mode==='variable_branch',
  'Invalid parameters.source_operation_id: verified Condition configuration required');
 if(!r)return [];
 const javascript=r.kind==='javascript';
 if(type==='control.loop')need(r.kind==='loop'&&(r.mode==='group_rows'&&r.group_size===1&&r.iteration_identifiers===false||r.mode==='for'&&Number.isSafeInteger(r.count)&&r.count>0&&r.variable?.type==='integer'&&typeof r.iteration_identifiers==='boolean')
  &&r.parallel===false&&r.ignore_errors===false&&r.save_configuration===false
  &&r.body?.ref?.document_id===node.node.document_id&&r.body.ref.workflow_id===node.node.workflow_id,
 'Invalid parameters.source_operation_id: supported Loop configuration required');
 // REST retains connection settings at Done, not an output-mapping wizard.
 // Its table schemas must still come from the completed output below.
 const rest=type==='integration.rest_request'&&r.kind==='rest_request';
 // Condition passes through its input table. The configure and finish receipts
 // prove the branch setup, and the execution readback supplies the table schema.
 const requiredPhases=rest?['configure','node_finish']:condition?['configure','finish']:['finish','output_mapping'];
 const skippedMaterialization=javascript&&r.schema_mode==='declared'
  &&['materialization_start','materialization_execute'].every(name=>r.receipt_ids?.includes(sourceId+':'+name)&&node.phases?.filter(p=>p.phase===name
   &&p.receipt_id===sourceId+':'+name&&p.status==='not_requested'&&p.effect_possible===false).length===1);
 need(node.configuration.status==='applied'
  &&r.scope===(javascript?'observed_after_verified_finish':'observed_before_verified_finish')
  &&r.values_are===(javascript?'independent_owned_source_readback':'observed_ui_values')
  &&['document_id','workflow_id','node_id'].every(k=>r.node?.[k]===node.node[k])
  &&Array.isArray(r.receipt_ids)&&r.receipt_ids.length>0&&new Set(r.receipt_ids).size===r.receipt_ids.length
  &&requiredPhases.every(phase=>r.receipt_ids.includes(sourceId+':'+phase))
  &&r.receipt_ids.every(id=>node.phases?.filter(p=>p.receipt_id===id&&id===sourceId+':'+p.phase
   &&(p.status==='verified'||skippedMaterialization&&['materialization_start','materialization_execute'].includes(p.phase)
    &&p.status==='not_requested'&&p.effect_possible===false)).length===1),
  'Invalid parameters.source_operation_id: '+(condition?'Condition configuration':'output mapping')+' readback ownership or receipts differ');
 if(rest||condition)return [];
 if(javascript)need(['code','declared'].includes(r.schema_mode)&&r.settings_preserved===true
  &&r.wizard_commit_verified===true&&r.execution_effects?.explicit_execute_requested===true
  &&r.execution_effects.internal_execution_started===null
  &&r.receipt_ids.includes(sourceId+':node_finish')&&r.receipt_ids.includes(sourceId+':materialization_execute')
  &&r.receipt_ids.includes(sourceId+':execute')&&r.output_mapping?.port===0&&r.output_mappings===undefined,
 'Invalid parameters.source_operation_id: JavaScript executed source readback required');
 const mappings=r.output_mappings??(r.output_mapping?[r.output_mapping]:[]);
 need(Array.isArray(mappings)&&new Set(mappings.map(m=>m.port)).size===mappings.length,
  'Invalid parameters.source_operation_id: duplicate retained output ports');
 return mappings.map(m=>{
  need(Number.isInteger(m.port)&&m.port>=0&&Array.isArray(m.fields)&&m.fields.length>0
   &&new Set(m.fields.map(f=>f.name)).size===m.fields.length&&m.fields.every((f,i)=>f.index===i
    &&['name','label','type','data_kind','source_name'].every(k=>typeof f[k]==='string')
    &&(f.excluded===undefined||typeof f.excluded==='boolean')),
   'Invalid parameters.source_operation_id: incomplete retained output mapping');
  const schema=m.fields.filter(f=>f.excluded!==true).map((f,index)=>({index,name:f.name,label:f.label,type:f.type,data_kind:f.data_kind}));
  need(schema.length>0,'Invalid parameters.source_operation_id: empty retained output schema');
  return {port:m.port,schema};
 });
}
function retainedConditionSource(request,node,sourceId,ports){
 const {output,execution}=node;
 const port=output?.ports?.[0];
 const execution_id=execution.execution_id;
 const common=request.operation_id===sourceId&&node.operation_id===sourceId&&request.target.kind==='existing'
  &&request.document_id===node.node.document_id&&request.workflow_ref?.workflow_id===node.node.workflow_id
  &&['document_id','workflow_id','node_id'].every(key=>typeof node.node[key]==='string'&&node.node[key]&&request.target.ref?.[key]===node.node[key])
  &&typeof execution_id==='string'&&execution_id.length>0&&output?.execution_id===execution_id
  &&['execute','read'].every(phase=>node.phases?.filter(p=>p.phase===phase&&p.receipt_id===sourceId+':'+phase&&p.status==='verified').length===1)
  &&output.evidence_ref===sourceId+':read'
  &&output.ports?.length===1&&port?.fresh===true&&port.execution_id===execution_id
  &&typeof port.port_guid==='string'&&port.port_guid.length>0;
 const activity=output?.branch_activity;
 const active=request.mode==='variable_branch'&&Array.isArray(activity)?activity.find(branch=>branch?.executed===true):undefined;
 const prior=request.mode===NODE_READ_MODE?request.parameters?.condition_source:undefined;
 const applyValid=request.mode==='variable_branch'&&request.finish==='execute'&&Array.isArray(activity)&&activity.length===2
  &&[0,1].every(index=>activity.filter(branch=>branch?.port===index&&typeof branch.executed==='boolean').length===1)
  &&activity.filter(branch=>branch.executed).length===1
  &&port?.port===active?.port&&request.read?.ports?.length===1&&request.read.ports[0]===active?.port;
 const rereadBase=request.mode===NODE_READ_MODE
  &&typeof request.parameters?.source_operation_id==='string'&&request.parameters.source_operation_id.length>0
  &&node.configuration?.status==='not_requested'&&node.configuration?.readback===undefined
  &&node.phases?.filter(p=>p.phase==='finish'&&p.receipt_id===sourceId+':finish'&&p.status==='verified').length===1
  &&(port?.port===0||port?.port===1)&&request.read?.ports?.length===1&&request.read.ports[0]===port?.port;
 const observedRead=request.parameters?.observed_schema===true&&prior===undefined
  &&request.parameters?.schemas?.length===1&&request.parameters.schemas[0]?.port===port?.port&&request.parameters.schemas[0]?.schema===null;
 const rereadBound=request.finish==='done'&&request.parameters?.execution_policy==='existing'
  &&request.parameters?.observed_schema===undefined
  &&prior&&typeof prior==='object'&&!Array.isArray(prior)
  &&Object.keys(prior).sort().join(',')==='execution_id,port_guid'
  &&prior.execution_id===execution_id&&prior.port_guid===port?.port_guid;
 const rereadObserved=request.finish==='done'&&request.parameters?.execution_policy==='existing'&&observedRead;
 const rereadExecuted=request.finish==='execute'&&request.parameters?.execution_policy==='execute'&&prior===undefined
  &&(request.parameters?.observed_schema===undefined||observedRead);
 const rereadValid=rereadBase&&(rereadBound||rereadObserved||rereadExecuted);
 need(common&&(applyValid||rereadValid),
  'Invalid parameters.source_operation_id: Condition branch ownership or receipts differ');
 const activePort=applyValid?active.port:port.port;
 need(ports.every(index=>index===0||index===1),'Invalid parameters.read.ports: choose ports of the completed Condition');
 const blocked=ports.find(index=>index!==activePort);
 need(blocked===undefined,'Condition output '+blocked+' did not execute: its branch was not selected (blocked). branch_activity shows which branch ran; read only that port.');
 return {execution_id,port_guid:port.port_guid};
}
export function buildNodeReadRequest(args,source,{saves=[]}={}){
 if(source?.kind==='browser_recovery')return buildRecoveredReadRequest(args,source);
 const outcome=source?.outcome,node=outcome?.output,request=source?.parameters;
 // A release after a stopped read keeps the verified configuration and the
 // completed execution; only its output was not refreshed.
 if(request?.target?.type==='variables.user'){
  need(outcome.status==='SUCCEEDED'&&outcome.cleanup_complete===true&&node?.cleanup_complete===true&&node.node&&node.execution?.status==='not_requested'
   &&node.execution.execution_id===null,'Builtin snapshot requires a successful local builtin operation with confirmed cleanup');
  need(!(args.read?.ports?.length)&&(args.read?.variable_ports===undefined||JSON.stringify(args.read.variable_ports)==='[4]'),'Builtin snapshot reads user output four only');
  let workflow=request.workflow_ref;
  const sameWorkflow=(a,b)=>a&&b&&['workflow_id','tab_tid','prefix'].every(k=>a[k]===b[k])&&a.navigation_path?.length===b.navigation_path?.length
    &&a.navigation_path.every((c,i)=>c.tid===b.navigation_path[i].tid&&c.label===b.navigation_path[i].label);
  for(const save of saves){
   const o=save?.outcome;
   if(save?.action?.action_key!=='package.save_checkpoint'||o?.action_key!=='package.save_checkpoint'||o.status!=='SUCCEEDED'||o.cleanup_complete!==true
    ||o.output?.save_completed!==true||o.output.workflow_preserved!==true||o.output.reopened!==false)continue;
   for(const c of o.output.workflow_continuations??[])if(c.document_id===node.node.document_id&&sameWorkflow(c.previous_workflow_ref,workflow)
     &&['workflow_id','tab_tid','prefix'].every(k=>c.workflow_ref?.[k]===workflow[k]))workflow=c.workflow_ref;
  }
  const budget=args.budget_ms??300000;
  return {operation_id:args.operation_id,contract_revision:request.contract_revision,document_id:node.node.document_id,workflow_ref:structuredClone(workflow),
   target:{kind:'existing',type:'variables.user',ref:structuredClone(node.node)},inputs:[],mode:NODE_READ_MODE,parameters:{source_operation_id:args.source_operation_id},
   mappings:[],finish:'done',read:{ports:[],variable_ports:[4],sample_rows:0,require_exact_numbers:true},budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
 }
 const releasedRead=outcome?.status==='FAILED'&&node?.checkpoint_kind==='local_node_released'&&node.released_phase==='read';
 need((outcome?.status==='SUCCEEDED'||releasedRead)&&outcome.cleanup_complete===true&&node?.cleanup_complete===true
  &&node.execution?.status==='completed'&&node.node&&!['exports.text','exports.excel','exports.lgd'].includes(request?.target?.type),
  'Invalid parameters.source_operation_id: a completed local table node operation with confirmed cleanup is required');
 const javascript=request.target.type==='programming.javascript';
 const condition=request.target.type==='control.condition'&&args.execution!=='execute';
 const conditionApply=condition&&request.mode==='variable_branch';
 const readback=node.configuration?.readback;
 if(javascript)need(readback?.kind==='javascript', 'JavaScript output reread requires source-bound admission');
 const previews=node.output?.ports?.map(p=>({port:p.port,schema:p.port_kind==='tree'?p.tree.schema:p.schema}))??[];
 // A verified local configuration retains the full mapping even when the
 // original operation requested no preview. Native freshness and table-schema
 // comparison remain mandatory in the read driver; callers cannot supply this.
 const crossPolicy=retainCrossTableReadPolicy(source,args.source_operation_id);
 const retained=request.target.type==='transform.cross_table'||!conditionApply&&previews.length===0&&node.output?.variable_ports?.length?[]
  :retainedMappingSchemas(node,args.source_operation_id,request.target.type,conditionApply);
 // JS binds to the owned full mapping even when an earlier preview exists.
 const schemas=javascript?retained:[...previews,...retained.filter(p=>!previews.some(s=>s.port===p.port))];
 const observedVariables=node.output?.variable_ports??[];
 const variablePorts=args.read?.variable_ports??observedVariables.map(p=>p.port);
 need(variablePorts.every(port=>observedVariables.some(p=>p.port===port&&p.source==='execution'&&p.complete===true&&p.execution_id===node.execution.execution_id)),
  'Invalid parameters.read.variable_ports: choose complete variable outputs of the executed source');
 need(schemas?.length>0||variablePorts.length>0,'Invalid parameters.source_operation_id: the source operation has no verified table output or variable output');
 const ports=args.read?.ports??schemas.map(p=>p.port);
 const conditionSource=condition?retainedConditionSource(request,node,args.source_operation_id,ports):null;
 need((ports.length>0||variablePorts.length>0)&&ports.every(p=>schemas.some(s=>s.port===p)),
  'Invalid parameters.read.ports: choose ports present in the completed source result');
 const budget=args.budget_ms??300000;
 const sourceId=args.source_operation_id,{execution,output}=node;
 const ownedOutput=args.execution!=='execute'&&request.operation_id===sourceId&&node.operation_id===sourceId
  &&request.document_id===node.node.document_id&&request.workflow_ref?.workflow_id===node.node.workflow_id
  &&(request.target.kind!=='existing'||['document_id','workflow_id','node_id'].every(key=>request.target.ref?.[key]===node.node[key]))
  &&output?.evidence_ref===sourceId+':read'&&typeof execution.execution_id==='string'&&execution.execution_id.length>0
  &&output.execution_id===execution.execution_id&&Array.isArray(output.ports);
 const readSchemas=schemas.filter(p=>ports.includes(p.port)).map(entry=>{
  const proofs=ownedOutput?output.ports.filter(p=>p.port===entry.port):[];
  const proof=proofs[0];
  const fullNative=proofs.length===1&&proof.freshness_basis===undefined&&proof.port===0
   &&proof.exact_table?.complete===true&&proof.read_coverage?.table_complete===true
   &&proof.cell_precision?.cells==='exact_native'&&proof.cell_precision.temporal==='native_serial_only'
   &&proof.read_consistency?.kind==='observed_local'&&proof.read_consistency.changed===false
   &&proof.read_consistency.exclusive_operation===true&&proof.read_consistency.stability_basis==='owned_static_completed_fixture'
   &&proof.binding?.document_id===node.node.document_id&&proof.binding.workflow_id===node.node.workflow_id
   &&proof.binding.node_id===node.node.node_id&&proof.binding.port_guid===proof.port_guid
   &&proof.binding.execution?.status==='completed'&&proof.binding.execution.execution_id===execution.execution_id;
  return proofs.length===1&&proof.fresh===true
    &&(proof.freshness_basis==='completed_execution_port_source'||fullNative)
    &&proof.execution_id===execution.execution_id&&typeof proof.port_guid==='string'&&proof.port_guid.length>0
   ?{...entry,port_guid:proof.port_guid}:entry;
 });
 return {operation_id:args.operation_id,contract_revision:request.contract_revision,
  document_id:node.node.document_id,workflow_ref:structuredClone(request.workflow_ref),
  target:{kind:'existing',type:request.target.type,...(args.execution==='execute'&&request.target.label!==undefined?{label:request.target.label}:{}),ref:structuredClone(node.node)},inputs:[],
  mode:NODE_READ_MODE,parameters:{source_operation_id:sourceId,execution_policy:args.execution??'existing',schemas:structuredClone(readSchemas),
   ...(crossPolicy?{cross_table_policy:crossPolicy}:{}),
   ...(conditionSource?{condition_source:conditionSource}:{}),
   ...(javascript?{javascript_source:javascriptReadSourceBinding(readback.source)}:{})},
  mappings:[],finish:args.execution==='execute'?'execute':'done',read:{ports:structuredClone(ports),...(variablePorts.length?{variable_ports:structuredClone(variablePorts)}:{}),sample_rows:args.read?.sample_rows??10,require_exact_numbers:args.read?.require_exact_numbers??false},
  budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
}
// A browser recovery receipt carries only runtime-proven release facts and the
// model's attested settings. No schema is trusted from it: the read requires
// native freshness and returns the observed output schema as its own evidence.
function buildRecoveredReadRequest(args,receipt){
 const request=receipt.request;
 need(receipt.status==='continuable'&&receipt.facts?.includes('node_released_on_quiet_graph')&&receipt.node&&request?.target
  &&!['programming.javascript','exports.text','exports.excel','exports.lgd'].includes(request.target.type),
  'Invalid parameters.source_operation_id: this browser recovery receipt has no readable table node');
 const ports=args.read?.ports??[0];
 const budget=args.budget_ms??300000;
 return {operation_id:args.operation_id,contract_revision:request.contract_revision,
  document_id:receipt.node.document_id,workflow_ref:structuredClone(request.workflow_ref),
  target:{kind:'existing',type:request.target.type,...(args.execution==='execute'&&request.target.label!==undefined?{label:request.target.label}:{}),ref:structuredClone(receipt.node)},inputs:[],
  mode:NODE_READ_MODE,parameters:{source_operation_id:args.source_operation_id,execution_policy:args.execution??'existing',observed_schema:true,
   schemas:ports.map(port=>({port,schema:null}))},
  mappings:[],finish:args.execution==='execute'?'execute':'done',read:{ports:structuredClone(ports),sample_rows:args.read?.sample_rows??10,require_exact_numbers:args.read?.require_exact_numbers??false},
  budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
}
export function nodeReadHandler(handler){
 return {revision:handler.revision+':read-existing-v1',modes:[NODE_READ_MODE],
  validate(parameters,mode,request){
   if(request.target.type==='variables.user'){
    need(mode===NODE_READ_MODE&&request.target.kind==='existing'&&request.inputs.length===0&&!(request.variable_inputs?.length)&&request.mappings.length===0
      &&request.finish==='done'&&request.read.ports.length===0&&JSON.stringify(request.read.variable_ports)==='[4]'&&request.read.coverage===undefined
      &&parameters&&Object.keys(parameters).join(',')==='source_operation_id'&&typeof parameters.source_operation_id==='string','Builtin snapshot cannot execute, configure or read other ports');return;
   }
   need(mode===NODE_READ_MODE&&request.target.kind==='existing'&&request.inputs.length===0&&request.mappings.length===0
    &&request.finish===(parameters.execution_policy==='existing'?'done':'execute')&&request.read.coverage!== 'full'&&handler.fileOutput!==true,
    'Existing-output reads cannot create nodes, configure ports or export files');
   const javascript=request.target.type==='programming.javascript';
   const observed=parameters?.observed_schema===true;
   const condition=request.target.type==='control.condition'&&parameters?.execution_policy==='existing'&&!observed;
   need(parameters&&(parameters.execution_policy===undefined||['existing','execute'].includes(parameters.execution_policy))
    &&Object.keys(parameters).filter(k=>k!=='execution_policy').sort().join(',')===(javascript?'javascript_source,schemas,source_operation_id':parameters.cross_table_policy?'cross_table_policy,schemas,source_operation_id':condition||parameters.condition_source?'condition_source,schemas,source_operation_id':observed?'observed_schema,schemas,source_operation_id':'schemas,source_operation_id')
    &&typeof parameters.source_operation_id==='string'
    &&Array.isArray(parameters.schemas)&&parameters.schemas.length===request.read.ports.length&&(parameters.schemas.length>0||request.read.variable_ports?.length>0),
    'Verified local output schemas required');
   if(parameters.cross_table_policy)need(request.target.type==='transform.cross_table'
    &&parameters.cross_table_policy.kind==='crosstable_sliding'
    &&parameters.cross_table_policy.configuration?.category_mode==='sliding'
    &&['document_id','workflow_id','node_id'].every(k=>parameters.cross_table_policy.node?.[k]===request.target.ref[k]),
    'Internal CrossTable read policy owner differs');
   if(condition||parameters.condition_source!==undefined)need(request.target.type==='control.condition'&&parameters.execution_policy==='existing'
    &&parameters.schemas.length===1&&parameters.condition_source&&typeof parameters.condition_source==='object'&&!Array.isArray(parameters.condition_source)
    &&Object.keys(parameters.condition_source).sort().join(',')==='execution_id,port_guid'
    &&['execution_id','port_guid'].every(key=>typeof parameters.condition_source[key]==='string'&&parameters.condition_source[key].length>0),
    'Condition reread requires the retained execution and port identity');
   if(javascript){
    javascriptReadSourceBinding({sha256:parameters.javascript_source?.source_sha256,
     utf8_bytes:parameters.javascript_source?.source_utf8_bytes,lf_lines:parameters.javascript_source?.source_lf_lines});
    need(Object.keys(parameters.javascript_source).sort().join(',')==='source_lf_lines,source_sha256,source_utf8_bytes'
     &&parameters.schemas.length===1&&parameters.schemas[0].port===0,'Source-bound JavaScript output 0 required');
   }
   if(observed){
    need(!javascript&&request.read.ports.every(port=>parameters.schemas.filter(s=>s.port===port&&s.schema===null).length===1),
     'Observed-schema reads bind every read port without a retained schema');
    return;
   }
   for(const port of request.read.ports){
    const matches=parameters.schemas.filter(s=>s.port===port);
    need(matches.length===1&&Array.isArray(matches[0].schema)&&matches[0].schema.length>0,
     'Unique retained schema required for every read port');
    const fields=matches[0].schema;
    need(new Set(fields.map(f=>f.name)).size===fields.length&&fields.every(f=>typeof f.name==='string'&&typeof f.label==='string'&&typeof f.type==='string'),
     'Complete named output schema required');
   }
  },configure(){throw Error('Existing output read cannot configure a node');}};
}

function javascriptReadSourceBinding(source){
 need(source&&Object.keys(source).sort().join(',')==='lf_lines,sha256,utf8_bytes'
  &&typeof source.sha256==='string'&&/^[a-f0-9]{64}$/.test(source.sha256)
  &&Number.isInteger(source.utf8_bytes)&&source.utf8_bytes>=0&&source.utf8_bytes<=32768
  &&Number.isInteger(source.lf_lines)&&source.lf_lines>=1&&source.lf_lines<=1024,
 'JavaScript output reread requires a complete retained source identity');
 return {source_sha256:source.sha256,source_utf8_bytes:source.utf8_bytes,source_lf_lines:source.lf_lines};
}
export function alignReadSchema(actual,expected){
 // Observed-schema reads (browser recovery receipts) take the fresh schema as evidence.
 if(expected===null){
  need(actual.length>0&&new Set(actual.map(f=>f.name)).size===actual.length,'Observed output schema is empty or ambiguous');
  return actual.map((field,index)=>({...field,index}));
 }
 const changed=message=>{
  const error=Error(message+'. Observed field names: '+JSON.stringify(actual.map(f=>f.name)).slice(0,220)
   +'. The source_operation_id is stale. Cancel this stopped read with dock_node_cancel and confirm cleanup_complete:true. '
   +'Then submit a NEW dock_node_apply operation_id on the SAME existing node with current intended settings, inputs:[], mappings:[] and finish:"execute". '
   +'Use only that new SUCCEEDED operation with confirmed cleanup as source_operation_id for dock_node_read; do not reuse the old source or a failed operation.');
  error.code='NODE_READ_SCHEMA_CHANGED';throw error;
 };
 if(!(actual.length===expected.length&&new Set(actual.map(f=>f.name)).size===actual.length))
  changed('Output schema changed since the source operation');
 return actual.map((field,index)=>{
  const prior=expected.find(f=>f.name===field.name);
  if(!(prior&&field.index===index&&['name','label','type'].every(k=>field[k]===prior[k])))
   changed('Output field identity changed since the source operation');
  return {...prior,index};
 });
}

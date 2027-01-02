import {retainCrossTableReadPolicy} from './crosstable-schema.mjs';
import {validateTreeConversionParameters} from './tree-conversion-parameters.mjs';
// A reread is built from a completed local node receipt, never caller-provided
// formulas or arbitrary browser/node identities. Its runtime uses the same gate.
export const NODE_READ_MODE='read_existing_output';
const need=(ok,message)=>{if(!ok)throw Error(message);};

export function scenarioVariableReadPlan(port,names){
 const ports=port===0?[4,3]:[3,4].includes(port)?[port]:null;
 if(!ports||!Array.isArray(names)||names.length<1||names.length>16
  ||!names.every(name=>typeof name==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)))return null;
 const keys=names.map(name=>name.toLowerCase());
 if(new Set(keys).size!==keys.length)return null;
 return {ports,names:keys};
}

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
function retainedMappingSchemas(node,sourceId,type){
 const r=node.configuration?.readback;
 if(!r)return [];
 const javascript=r.kind==='javascript';
 if(type==='control.loop')need(r.kind==='loop'&&(r.mode==='group_rows'&&r.group_size===1&&r.iteration_identifiers===false||r.mode==='for'&&Number.isSafeInteger(r.count)&&r.count>0&&r.variable?.type==='integer'&&typeof r.iteration_identifiers==='boolean')
  &&r.parallel===false&&r.ignore_errors===false&&r.save_configuration===false
  &&r.body?.ref?.document_id===node.node.document_id&&r.body.ref.workflow_id===node.node.workflow_id,
 'Invalid parameters.source_operation_id: supported Loop configuration required');
 // REST and Warehouse use table schemas from the completed output below.
 const rest=type==='integration.rest_request'&&r.kind==='rest_request';
 const warehouse=type==='imports.warehouse'&&r.kind==='warehouse_import';
 const requiredReceipts=warehouse?['configure','node_finish','finish']:rest?['configure','node_finish']:['finish','output_mapping'];
 const skippedMaterialization=javascript&&r.schema_mode==='declared'
  &&['materialization_start','materialization_execute'].every(name=>r.receipt_ids?.includes(sourceId+':'+name)&&node.phases?.filter(p=>p.phase===name
   &&p.receipt_id===sourceId+':'+name&&p.status==='not_requested'&&p.effect_possible===false).length===1);
 need(node.configuration.status==='applied'
  &&r.scope===(javascript?'observed_after_verified_finish':'observed_before_verified_finish')
  &&r.values_are===(javascript?'independent_owned_source_readback':'observed_ui_values')
  &&['document_id','workflow_id','node_id'].every(k=>r.node?.[k]===node.node[k])
  &&Array.isArray(r.receipt_ids)&&r.receipt_ids.length>0&&new Set(r.receipt_ids).size===r.receipt_ids.length
  &&requiredReceipts.every(phase=>r.receipt_ids.includes(sourceId+':'+phase))
  &&r.receipt_ids.every(id=>node.phases?.filter(p=>p.receipt_id===id&&id===sourceId+':'+p.phase
   &&(p.status==='verified'||skippedMaterialization&&['materialization_start','materialization_execute'].includes(p.phase)
    &&p.status==='not_requested'&&p.effect_possible===false)).length===1),
  'Invalid parameters.source_operation_id: output mapping readback ownership or receipts differ');
 if(rest||warehouse)return [];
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
function releasedTableTreeSchema(node,request,sourceId){
 const readback=node.configuration?.readback;
 const phases=['input_mapping','configure','node_finish','output_mapping','finish'];
 const sameNode=ref=>['document_id','workflow_id','node_id'].every(k=>ref?.[k]===node.node[k]);
 need(node.operation_id===sourceId&&node.pending_phase===null&&request.finish==='execute'
  &&request.document_id===node.node.document_id&&request.workflow_ref.workflow_id===node.node.workflow_id
  &&(request.target.kind==='new'||request.target.kind==='existing'&&sameNode(request.target.ref))
  &&typeof node.execution.execution_id==='string'&&node.execution.execution_id.length>0
  &&node.configuration?.status==='applied'&&readback?.kind==='table_to_tree'&&readback.mode==='manual_structure'
  &&readback.scope==='observed_before_verified_finish'&&readback.values_are==='observed_ui_values'
  &&readback.input_port===0&&readback.output_port===0&&sameNode(readback.node)
  &&Array.isArray(readback.receipt_ids)&&readback.receipt_ids.length===phases.length&&phases.every(p=>readback.receipt_ids.includes(sourceId+':'+p))
  &&[...phases,'execute'].every(phase=>node.phases?.filter(p=>p.phase===phase&&p.status==='verified'
   &&p.receipt_id===sourceId+':'+phase).length===1)&&Array.isArray(readback.nodes),
  'Invalid parameters.source_operation_id: confirmed table-to-tree structure and execution required');
 validateTreeConversionParameters({nodes:readback.nodes},readback.mode,request);

 // The wizard confirms field bindings. Native tree output exposes the
 // corresponding ordered definitions, without the input field names.
 const byPath=new Map();
 return readback.nodes.map(({path,name,label,type,is_array},index)=>{
  const parent=path===''?null:byPath.get(path.slice(0,path.lastIndexOf('/')));
  const field={index,parent:parent?.index??null,path,name,label,type,is_container:type==='object',is_array,children:[]};
  parent?.children.push(index);
  byPath.set(path,field);
  return field;
 });
}
function requireReleasedUnionTree(node,request,sourceId){
 const readback=node.configuration?.readback;
 const phases=['configure','node_finish','output_mapping','finish'];
 const sameNode=ref=>['document_id','workflow_id','node_id'].every(k=>ref?.[k]===node.node[k]);
 need(node.operation_id===sourceId&&node.pending_phase===null&&request.mode==='concatenate'&&request.finish==='execute'
  &&request.document_id===node.node.document_id&&request.workflow_ref.workflow_id===node.node.workflow_id
  &&(request.target.kind==='new'||request.target.kind==='existing'&&sameNode(request.target.ref))
  &&typeof node.execution.execution_id==='string'&&node.execution.execution_id.length>0
  &&node.configuration?.status==='applied'&&readback?.kind==='union_tree'&&readback.mode==='concatenate'
  &&typeof readback.output_port_guid==='string'&&readback.output_port_guid.length>0
  &&readback.scope==='observed_before_verified_finish'&&readback.values_are==='observed_ui_values'
  &&sameNode(readback.node)&&Array.isArray(readback.receipt_ids)&&readback.receipt_ids.length===phases.length
  &&phases.every(p=>readback.receipt_ids.includes(sourceId+':'+p))
  &&[...phases,'execute'].every(phase=>node.phases?.filter(p=>p.phase===phase&&p.status==='verified'
   &&p.receipt_id===sourceId+':'+phase).length===1),
  'Invalid parameters.source_operation_id: confirmed UnionTree configuration and execution required');
 return readback.output_port_guid;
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
  &&node.execution?.status==='completed'&&node.node&&!['exports.text','exports.excel','exports.lgd','exports.warehouse'].includes(request?.target?.type),
  'Invalid parameters.source_operation_id: a completed local table node operation with confirmed cleanup is required');
 if(releasedRead&&request.target.type==='trees.from_table'){
  need((args.execution===undefined||args.execution==='existing')&&JSON.stringify(args.read?.ports??[0])==='[0]'
   &&!(args.read?.variable_ports?.length),'Released table-to-tree output reads require existing execution and port 0');
  const schema=releasedTableTreeSchema(node,request,args.source_operation_id),budget=args.budget_ms??300000;
  return {operation_id:args.operation_id,contract_revision:request.contract_revision,document_id:node.node.document_id,
   workflow_ref:structuredClone(request.workflow_ref),target:{kind:'existing',type:request.target.type,ref:structuredClone(node.node)},
   inputs:[],mode:NODE_READ_MODE,parameters:{source_operation_id:args.source_operation_id,execution_policy:'existing',
    source_execution_id:node.execution.execution_id,schemas:[{port:0,schema}]},
   mappings:[],finish:'done',read:{ports:[0],sample_rows:args.read?.sample_rows??10,require_exact_numbers:true},
   budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
 }
 if(releasedRead&&request.target.type==='trees.union'){
  need((args.execution===undefined||args.execution==='existing')&&JSON.stringify(args.read?.ports??[0])==='[0]'
   &&!(args.read?.variable_ports?.length),'Released UnionTree output reads require existing execution and port 0');
  const portGuid=requireReleasedUnionTree(node,request,args.source_operation_id),budget=args.budget_ms??300000;
  return {operation_id:args.operation_id,contract_revision:request.contract_revision,document_id:node.node.document_id,
   workflow_ref:structuredClone(request.workflow_ref),target:{kind:'existing',type:request.target.type,ref:structuredClone(node.node)},
   inputs:[],mode:NODE_READ_MODE,parameters:{source_operation_id:args.source_operation_id,execution_policy:'existing',
    source_execution_id:node.execution.execution_id,observed_schema:true,
    schemas:[{port:0,schema:null,port_guid:portGuid,source_execution_id:node.execution.execution_id}]},
   mappings:[],finish:'done',read:{ports:[0],sample_rows:args.read?.sample_rows??10,require_exact_numbers:true},
   budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
 }
 const javascript=request.target.type==='programming.javascript';
 const unionTree=request.target.type==='trees.union';
 const readback=node.configuration?.readback;
 if(javascript)need(readback?.kind==='javascript', 'JavaScript output reread requires source-bound admission');
 if(unionTree)need(args.execution!=='execute'&&readback?.kind==='union_tree'
  &&node.output?.ports?.length===1&&node.output.ports[0].port_kind==='tree'&&node.output.ports[0].sample_complete===true
  &&node.output.ports[0].port_guid===readback.output_port_guid&&node.output.ports[0].execution_id===node.execution.execution_id,
  'UnionTree rereads the verified existing tree; use dock_node_apply in concatenate mode for a fresh execution');
 const previews=node.output?.ports?.map(p=>({port:p.port,schema:p.port_kind==='tree'?p.tree.schema:p.schema,
  ...(unionTree?{port_guid:p.port_guid,source_execution_id:p.execution_id}:{})}))??[];
 // A verified local configuration retains the full mapping even when the
 // original operation requested no preview. Native freshness and table-schema
 // comparison remain mandatory in the read driver; callers cannot supply this.
 const crossPolicy=retainCrossTableReadPolicy(source,args.source_operation_id);
 const retained=request.target.type==='transform.cross_table'||previews.length===0&&node.output?.variable_ports?.length?[]:retainedMappingSchemas(node,args.source_operation_id,request.target.type);
 // JS binds to the owned full mapping even when an earlier preview exists.
 const schemas=javascript?retained:[...previews,...retained.filter(p=>!previews.some(s=>s.port===p.port))];
 const observedVariables=node.output?.variable_ports??[];
 const variablePorts=args.read?.variable_ports??observedVariables.map(p=>p.port);
 need(variablePorts.every(port=>observedVariables.some(p=>p.port===port&&p.source==='execution'&&p.complete===true&&p.execution_id===node.execution.execution_id)),
  'Invalid parameters.read.variable_ports: choose complete variable outputs of the executed source');
 need(schemas?.length>0||variablePorts.length>0,'Invalid parameters.source_operation_id: the source operation has no verified table output or variable output');
 const ports=args.read?.ports??schemas.map(p=>p.port);
 need((ports.length>0||variablePorts.length>0)&&ports.every(p=>schemas.some(s=>s.port===p)),
  'Invalid parameters.read.ports: choose ports present in the completed source result');
 const budget=args.budget_ms??300000;
 return {operation_id:args.operation_id,contract_revision:request.contract_revision,
  document_id:node.node.document_id,workflow_ref:structuredClone(request.workflow_ref),
  target:{kind:'existing',type:request.target.type,...(args.execution==='execute'&&request.target.label!==undefined?{label:request.target.label}:{}),ref:structuredClone(node.node)},inputs:[],
  mode:NODE_READ_MODE,parameters:{source_operation_id:args.source_operation_id,execution_policy:args.execution??'existing',schemas:structuredClone(schemas.filter(p=>ports.includes(p.port))),
   ...(crossPolicy?{cross_table_policy:crossPolicy}:{}),
   ...(javascript?{javascript_source:javascriptReadSourceBinding(readback.source)}:{})},
  mappings:[],finish:args.execution==='execute'?'execute':'done',read:{ports:structuredClone(ports),...(variablePorts.length?{variable_ports:structuredClone(variablePorts)}:{}),sample_rows:args.read?.sample_rows??10,require_exact_numbers:unionTree?true:(args.read?.require_exact_numbers??false)},
  budgets:{configure_ms:budget,execute_ms:budget,total_ms:budget}};
}
// A browser recovery receipt carries only runtime-proven release facts and the
// model's attested settings. No schema is trusted from it: the read requires
// native freshness and returns the observed output schema as its own evidence.
function buildRecoveredReadRequest(args,receipt){
 const request=receipt.request;
 need(receipt.status==='continuable'&&receipt.facts?.includes('node_released_on_quiet_graph')&&receipt.node&&request?.target
  &&!['programming.javascript','exports.text','exports.excel','exports.lgd','exports.warehouse'].includes(request.target.type),
  'Invalid parameters.source_operation_id: this browser recovery receipt has no readable table node');
 need(request.target.type!=='trees.from_table'||receipt.execution?.status!=='completed',
  'Use the original released table-to-tree operation as source_operation_id to read its completed execution');
 need(request.target.type!=='trees.union'||receipt.execution?.status!=='completed',
  'Use the original released UnionTree operation as source_operation_id to read its completed execution');
 need(request.target.type!=='trees.union'||args.execution!=='execute',
  'UnionTree rereads the verified existing tree; use dock_node_apply in concatenate mode for a fresh execution');
 const ports=args.read?.ports??[0];
 const budget=args.budget_ms??300000;
 return {operation_id:args.operation_id,contract_revision:request.contract_revision,
  document_id:receipt.node.document_id,workflow_ref:structuredClone(request.workflow_ref),
  target:{kind:'existing',type:request.target.type,...(args.execution==='execute'&&request.target.label!==undefined?{label:request.target.label}:{}),ref:structuredClone(receipt.node)},inputs:[],
  mode:NODE_READ_MODE,parameters:{source_operation_id:args.source_operation_id,execution_policy:args.execution??'existing',observed_schema:true,
   schemas:ports.map(port=>({port,schema:null}))},
  mappings:[],finish:args.execution==='execute'?'execute':'done',read:{ports:structuredClone(ports),sample_rows:args.read?.sample_rows??10,require_exact_numbers:request.target.type==='trees.union'?true:(args.read?.require_exact_numbers??false)},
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
   const releasedTree=Object.hasOwn(parameters??{},'source_execution_id');
   const schemaKeys=releasedTree
    ?(observed?'observed_schema,schemas,source_execution_id,source_operation_id':'schemas,source_execution_id,source_operation_id')
    :javascript?'javascript_source,schemas,source_operation_id'
    :parameters?.cross_table_policy?'cross_table_policy,schemas,source_operation_id':observed?'observed_schema,schemas,source_operation_id':'schemas,source_operation_id';
   need(parameters&&(parameters.execution_policy===undefined||['existing','execute'].includes(parameters.execution_policy))
    &&Object.keys(parameters).filter(k=>k!=='execution_policy').sort().join(',')===schemaKeys
    &&typeof parameters.source_operation_id==='string'
    &&Array.isArray(parameters.schemas)&&parameters.schemas.length===request.read.ports.length&&(parameters.schemas.length>0||request.read.variable_ports?.length>0),
    'Verified local output schemas required');
   if(releasedTree)need((observed?request.target.type==='trees.union':request.target.type==='trees.from_table')&&parameters.execution_policy==='existing'
    &&JSON.stringify(request.read.ports)==='[0]'&&!(request.read.variable_ports?.length)
    &&typeof parameters.source_execution_id==='string'&&parameters.source_execution_id.length>0,
    observed?'Released UnionTree output reads require existing execution and port 0':'Released table-to-tree output reads require existing execution and port 0');
   if(parameters.cross_table_policy)need(request.target.type==='transform.cross_table'
    &&parameters.cross_table_policy.kind==='crosstable_sliding'
    &&parameters.cross_table_policy.configuration?.category_mode==='sliding'
    &&['document_id','workflow_id','node_id'].every(k=>parameters.cross_table_policy.node?.[k]===request.target.ref[k]),
    'Internal CrossTable read policy owner differs');
   if(javascript){
    javascriptReadSourceBinding({sha256:parameters.javascript_source?.source_sha256,
     utf8_bytes:parameters.javascript_source?.source_utf8_bytes,lf_lines:parameters.javascript_source?.source_lf_lines});
    need(Object.keys(parameters.javascript_source).sort().join(',')==='source_lf_lines,source_sha256,source_utf8_bytes'
     &&parameters.schemas.length===1&&parameters.schemas[0].port===0,'Source-bound JavaScript output 0 required');
   }
   if(request.target.type==='trees.union'){
    const port=parameters.schemas[0],root=port?.schema?.[0];
    if(observed){
     need(parameters.execution_policy==='existing'&&JSON.stringify(request.read.ports)==='[0]'
      &&!(request.read.variable_ports?.length)&&port?.port===0&&port.schema===null
      &&(!releasedTree||typeof port.port_guid==='string'&&port.port_guid.length>0
       &&port.source_execution_id===parameters.source_execution_id),
      'UnionTree observed reread requires existing execution and port 0');
     return;
    }
    need(!releasedTree&&parameters.execution_policy==='existing'&&request.read.ports.length===1&&request.read.ports[0]===0
     &&port?.port===0&&typeof port.port_guid==='string'&&port.port_guid.length>0&&typeof port.source_execution_id==='string'
     &&Array.isArray(port.schema)
     &&root?.path===''&&root.is_container===true&&root.is_array===true
     &&new Set(port.schema.map(node=>node.path)).size===port.schema.length,'UnionTree reread requires its complete retained root array schema and native port');
    return;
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
    need(new Set(fields.map(f=>releasedTree?f.path:f.name)).size===fields.length&&fields.every(f=>typeof f.name==='string'
     &&typeof f.label==='string'&&typeof f.type==='string'&&(!releasedTree||typeof f.path==='string')),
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

// The user supplies an issued workflow identity. Long UI paths remain pinned
// locally; the normal node contract and all live identity guards stay intact.
import {NODE_ADD_ONLY_MODE} from './node-contracts.mjs';
import {captionOnlyRename} from './node-read-contract.mjs';

export const userActionKeys=['package.save_checkpoint','package.save_as'];
export function defaultUserNodeReadPorts(finish='',type='') {
  if(finish!=='execute'||['variables.from_table','exports.text','exports.excel','exports.lgd'].includes(type))return [];
  if(type==='research.quality')return [0,1,2,3,4];
  if(['preprocessing.coarse_classes','integration.soap_request'].includes(type))return [0,1,2];
  return ['datamining.assn_rules','transform.filter_data','integration.rest_request','datamining.clustering'].includes(type)?[0,1]:[0];
}
const exportCreationDefaults=Object.freeze({encoding:'UTF-8',delimiter:',',header:'names',bom:false,line_ending:'LF',decimal_separator:'.',null_marker:'',text_qualifier:'"'});
export function userActionTool(tool) {
  if(!['dock_action_run','dock_action_describe'].includes(tool.name))return tool;
  const copy=structuredClone(tool),p=copy.inputSchema.properties;
  p.action_key.enum=[...userActionKeys];
  if(p.action_keys)p.action_keys.items.enum=[...userActionKeys];
  if(tool.name==='dock_action_describe'){
    p.refresh={type:'boolean',description:'With node_types, set true to return full cards even if they were already delivered.'};
    const batch=copy.inputSchema.allOf[0].oneOf[1];
    batch.properties.refresh={type:'boolean'};
    batch.dependencies={refresh:['node_types']};
  }
  copy.description=tool.name==='dock_action_run'
    ? 'Save the completed scenario with package.save_checkpoint. REST connection references require Close/Open and at most one extra Save; the application rebinds issued workflow/node identities for continued work. Use package.save_as for explicitly requested reopen. Request missing parameters with dock_action_describe; create/configure nodes through dock_node_apply.'
    : 'List nodes with {}. Single: action_key alone; never combine action_key with a batch. Pass JSON arrays directly for action_keys, node_types and modes, even for one item. For example: {"action_keys":["package.save_checkpoint"],"node_types":["imports.text"]}. Cards contain parameter_schema and prepared skill guidance. Without modes get common guidance and guidance_modes; request selected modes for their rules before applying. Read-only.';
  return copy;
}
export function userActionInventory(value) {
  const copy=structuredClone(value);
  if(copy.available_actions)copy.available_actions=copy.available_actions.filter(k=>userActionKeys.includes(k));
  for(const key of ['ui_action_tool','artifact_upload_tool','artifact_verify_tool'])delete copy[key];
  // The prepared JS reference supplies the executable guidance. Keep the full
  // versioned knowledge asset in diagnostic describe, not the model's card.
  for(const node of copy.node_types??[])if(node.type==='programming.javascript'&&node.javascript_knowledge){
    for(const key of ['limitations'])
      if(JSON.stringify(node[key])===JSON.stringify(node.javascript_knowledge[key]))delete node[key];
    delete node.javascript_knowledge;
    node.knowledge_reference='references/nodes/programming.javascript.md';
  }
  for(const node of copy.node_types??[])if(node.type==='exports.text'&&node.parameter_schema){
    node.creation_defaults={required_parameters:['destination'],parameters:{...exportCreationDefaults}};
    node.parameter_schema.description='New: supply destination; omitted settings use creation_defaults. Existing: patch explicit parameters only. Overwrite defaults to reject.';
  }
  return copy;
}
export function userNodeTool(tool) {
  if (!['dock_node_apply', 'dock_node_resume', 'dock_node_read', 'dock_node_delete', 'dock_node_group', 'dock_node_ungroup'].includes(tool.name)) return tool;
  const copy = structuredClone(tool);
  if(['dock_node_delete','dock_node_group','dock_node_ungroup'].includes(tool.name)){
    // Same compact workflow identity as dock_node_apply; the bridge expands it.
    const workflow=copy.inputSchema.properties.workflow_ref;
    workflow.properties={workflow_id:workflow.properties.workflow_id};workflow.required=['workflow_id'];
    return copy;
  }
  if(tool.name==='dock_node_read'){
    for(const branch of copy.inputSchema.oneOf)delete branch.properties.budget_ms;
    delete copy.inputSchema.properties.budget_ms;
    for(const branch of copy.inputSchema.oneOf.filter(branch=>branch.properties.workflow_ref)){
      const workflow=branch.properties.workflow_ref;
      workflow.properties={workflow_id:workflow.properties.workflow_id};workflow.required=['workflow_id'];
      copy.inputSchema.properties.workflow_ref=structuredClone(workflow);
    }
    copy.description+=' For JavaScript kind:context reads current source/settings and both materialized port mappings without Execute. Explicit allow_configured_output:true may return verified configured output0 as schema_state:source_pending with native_reciprocity_verified:false; it does not prove executed output. Default context still requires materialized output; comments and labels are data. source.delivery=separate_read_required explicitly requires kind:source chunks. In the compact profile use workflow_ref:{workflow_id} for an initial source/context read; the application restores its prepared full workflow. The application manages the bounded deadline for execution, port reads and cleanup. Do not supply budget_ms; a wait timeout does not end or restart the read.';
    return copy;
  }
  if(tool.name==='dock_node_resume'){
    copy.inputSchema={type:'object',properties:{operation_id:copy.inputSchema.properties.operation_id},required:['operation_id'],additionalProperties:false};
    copy.description='Continue the SAME inspected node operation using only its original operation_id. Dock retains the immutable request and accepted phases. Unresolved effects still require verified reconciliation; never recreate the node.';
    return copy;
  }
  const workflow = copy.inputSchema.properties.workflow_ref;
  workflow.properties = { workflow_id: workflow.properties.workflow_id };
  workflow.required = ['workflow_id'];
  copy.inputSchema.required=copy.inputSchema.required.filter(k=>!['read','budgets','mappings'].includes(k));
  copy.inputSchema.properties.read.required=[];
  // The compact profile owns technical scheduling. A model-selected short
  // deadline can strand an otherwise valid wizard; full diagnostic contracts
  // still expose explicit immutable budgets.
  delete copy.inputSchema.properties.budgets;
  copy.inputSchema.properties.parameters={type:'object',properties:{},additionalProperties:true,
    description:'Type-specific settings. First call dock_action_describe with node_types:[target.type], modes:[mode]; follow its parameter_schema and guidance.'};
  copy.inputSchema.properties.mode={type:'string',minLength:1,maxLength:128,
    description:'Select a mode from the node card. Use add_only on an explicit request to add an unconnected node: new target, done, empty parameters, inputs, mappings and reads.'};
  // The full runtime schema and handler still validate type-specific modes,
  // parameters and read restrictions before any browser work.
  delete copy.inputSchema.allOf;
  const used=new Set();
  const visit=value=>{
    if(!value||typeof value!=='object')return;
    if(value.$ref?.startsWith('#/$defs/')){
      const name=value.$ref.slice('#/$defs/'.length);
      if(!used.has(name)){used.add(name);visit(copy.inputSchema.$defs[name]);}
    }
    for(const [key,child]of Object.entries(value))if(key!=='$defs')visit(child);
  };
  visit(copy.inputSchema);
  copy.inputSchema.$defs=Object.fromEntries(Object.entries(copy.inputSchema.$defs).filter(([key])=>used.has(key)));
  copy.inputSchema.properties={finish:copy.inputSchema.properties.finish,...copy.inputSchema.properties};
  copy.description = tool.name==='dock_node_resume'
    ? 'Continue the original node operation with identical original parameters after inspecting it. Never repeat an unresolved effect with a new ID.'
    : 'Create or update ONE node. Include REQUIRED top-level finish beside parameters: "finish":"execute" runs and reads output, "done" commits only, "close" discards. First read dock_action_describe({node_types:[type],modes:[mode]}) for rules and parameter_schema. Use issued document_id/workflow_id; choose analytical settings yourself. Position, mappings and read are optional; deadlines are managed. Wait on the SAME operation_id; save the package separately.';
  return copy;
}

export function createUserWorkflowBindings() {
  const references = new Map();
  const described=new Set();
  const deliveredDescriptions=new Set();
  let describedDocument,describedRevision;
  const deliveryArtifacts=new Map(),uploads=new Map();
  const key = (document, workflow) => JSON.stringify([document, workflow]);
  const descriptionKey=(card,modes)=>JSON.stringify([card.type,card.cache_key,modes.filter(mode=>card.modes.includes(mode)).sort()]);
  const resetDescriptions=()=>{described.clear();deliveredDescriptions.clear();};
  const samePath = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length
    && a.every((part, i) => part.tid === b[i].tid && part.label === b[i].label);
  return {
    resetDescriptions,
    hasDescription(card,modes=[]) {
      return deliveredDescriptions.has(descriptionKey(card,modes));
    },
    rememberDescriptions(description, modes=[]) {
      for(const card of description.node_types??[])if(typeof card.cache_key==='string')deliveredDescriptions.add(descriptionKey(card,modes));
      for(const card of description.node_types??[])for(const mode of modes)
        if(card.modes?.includes(mode))described.add(JSON.stringify([card.type,mode]));
    },
    checkNodeDescription(request) {
      if(request.mode===NODE_ADD_ONLY_MODE||captionOnlyRename(request))return null;
      if(describedDocument&&describedDocument!==request.document_id)return null;
      if(described.has(JSON.stringify([request.target?.type,request.mode])))return null;
      return {result_version:'user-v1',operation_id:request.operation_id??null,
        status:'NOT_APPLIED',phase:'request_rejected',request_rejected:true,effect_possible:false,cleanup_complete:true,
        error:{code:'NODE_TYPE_NOT_DESCRIBED',message:'Read the node card in this prepared session before creating or changing this node.'},
        next_step:{tool:'dock_action_describe',arguments:{node_types:[request.target?.type],modes:[request.mode]},
          instruction:'Read guidance and parameter_schema; select modes to read their rules. Then submit the node request. No node operation started.'}};
    },
    rememberDelivery(result,request) {
      if(!result?.upload_operation_id)return;
      if(typeof request?.artifact_id==='string')deliveryArtifacts.set(result.operation_id,request.artifact_id);
      const outcome=result.outcome,artifact=deliveryArtifacts.get(result.operation_id);
      if(artifact&&outcome?.status==='SUCCEEDED'&&outcome.cleanup_complete===true&&outcome.upload_completion_verified===true
        &&typeof outcome.destination==='string'&&outcome.destination.startsWith('/'))
        uploads.set(result.upload_operation_id,{artifact_id:artifact,destination:outcome.destination});
    },
    remember({ document_id, workflow_ref, previous_workflow_ref, skill_revision }) {
      if (typeof document_id !== 'string' || !workflow_ref?.workflow_id || !Array.isArray(workflow_ref.navigation_path)) return;
      // 11 (owner decision 15.12): cards stay valid inside one document (Подмодель, existing_workflow);
      // another document (package or draft) or another card revision needs them again.
      if(describedDocument!==document_id||skill_revision!==undefined&&describedRevision!==undefined&&describedRevision!==skill_revision)resetDescriptions();
      describedDocument=document_id;if(skill_revision!==undefined)describedRevision=skill_revision;
      if(previous_workflow_ref?.workflow_id)references.delete(key(document_id,previous_workflow_ref.workflow_id));
      references.set(key(document_id, workflow_ref.workflow_id), structuredClone(workflow_ref));
    },
    expandGraphChange(request) {
      const ref=references.get(key(request.document_id,request.workflow_ref?.workflow_id));
      if(!ref)throw Error('UNKNOWN_PREPARED_WORKFLOW: use document_id and workflow_id issued together by successful dock_prepare. Nothing was changed.');
      return {...request,workflow_ref:structuredClone(ref)};
    },
    expandNodeRead(request) {
      // The compact schema rejects caller budgets before this expansion.
      if(['source','context'].includes(request.kind)){
        if(Object.hasOwn(request,'budget_ms'))throw Error('Compact JavaScript source read budget is host-owned');
        if(Object.hasOwn(request,'cursor')){
          if(request.kind==='context')throw Error('JavaScript context has no cursor continuation');
          return request;
        }
        const ref=references.get(key(request.document_id,request.workflow_ref?.workflow_id));
        if(!ref)throw Error('UNKNOWN_PREPARED_WORKFLOW: read source using document_id and workflow_id issued together by successful dock_prepare.');
        return {...request,workflow_ref:structuredClone(ref),budget_ms:request.kind==='context'?600000:300000};
      }
      return {budget_ms:600000,...request};
    },
    expandNode(request) {
      const ref = references.get(key(request.document_id, request.workflow_ref?.workflow_id));
      if (!ref) throw Error('UNKNOWN_PREPARED_WORKFLOW: use document_id and workflow_id issued together by successful dock_prepare. No node operation started.');
      const ports=defaultUserNodeReadPorts(request.finish,request.target.type);
      let parameters=request.parameters;
      const firstConfiguration=request.mode!==NODE_ADD_ONLY_MODE&&request.target.kind==='new';
      if(firstConfiguration&&request.target.type==='exports.text'&&parameters&&typeof parameters==='object'&&!Array.isArray(parameters))
        parameters={...exportCreationDefaults,...parameters};
      if(firstConfiguration&&request.target.type==='imports.text'&&parameters?.settings&&parameters.preview_only!==true){
        const settings=parameters.settings,upload=uploads.get(parameters.source?.upload_operation_id);
        parameters={...parameters,settings:{...settings,
          source:{encoding:'UTF-8',rows_to_skip:0,first_line_as_title:true,
            ...(upload&&upload.artifact_id===parameters.source?.artifact_id?{source_path:upload.destination}:{}),...settings.source},
          format:{delimiter:',',decimal_separator:'.',null_marker:'',text_qualifier:'"',...settings.format},
          ...(Array.isArray(settings.columns)?{columns:settings.columns.map(c=>c&&typeof c==='object'&&!Array.isArray(c)?({label:c.name,
            data_kind:c.type==='real'?'Непрерывный':'Дискретный',used:true,...c}):c)}:{}),
        }};
      }
      return { ...request,parameters, workflow_ref: structuredClone(ref),mappings:request.mappings??[],
        read:{ports,sample_rows:ports.length?5:0,require_exact_numbers:false,
          ...(request.target.type==='variables.from_table'&&request.finish==='execute'?{variable_ports:[0],require_exact_numbers:true}:{}),...request.read},
        // Native wide-column setup can consume the shared total allowance;
        // explicit caller deadlines remain binding.
        budgets:{configure_ms:600000,execute_ms:120000,total_ms:Math.max(600000,request.budgets?.configure_ms??0,request.budgets?.execute_ms??0),...request.budgets} };
    },
    normalizePreparation(args) {
      if (args.intent !== 'existing_workflow') return args;
      const supplied = args.workflow_ref;
      const ref = references.get(key(supplied?.document_id, supplied?.workflow_id));
      if (!ref) throw Error('UNKNOWN_PREPARED_WORKFLOW: existing_workflow requires a reference issued in this session.');
      const expected = { ...structuredClone(ref), document_id: supplied.document_id };
      if (supplied.tab_tid !== ref.tab_tid || supplied.prefix !== ref.prefix || !samePath(supplied.navigation_path, ref.navigation_path))
        throw Error('WORKFLOW_REFERENCE_MISMATCH: no preparation started; use the retained reference: ' + JSON.stringify(expected));
      return { ...args, workflow_ref: expected };
    },
  };
}

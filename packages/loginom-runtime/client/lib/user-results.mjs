import {isDeepStrictEqual} from 'node:util';
import {nodeOutputPortSchema,replacedLinksSchema,removedLinksSchema} from './node-result-schema.mjs';
import {budgetUserPreview,previewWireSize,USER_PREVIEW_WIRE_BUDGET} from './user-preview-budget.mjs';
import {calculatorPrecisionWarnings} from './calculator-precision-warning.mjs';
import {createRedactor} from './redact.mjs';
import {confirmedTablePort,deliveredOutputRows,redactOutputRows} from './node-output-view.mjs';
import {nativeFeedError} from './node-failure.mjs';
import {findSaveOutcome} from './package-persistence.mjs';
import {LOGINOM_METADATA_FIELD_MAX_BYTES, LOGINOM_METADATA_MAX_BYTES, loginomMetadataBytes} from './loginom-feed-metadata.mjs';
const pick = (value, keys) => Object.fromEntries(keys.filter(key => value?.[key] !== undefined).map(key => [key, value[key]]));
export const userResultSchema = {
  type: 'object', required: ['result_version', 'operation_id'], additionalProperties: false,
  properties: {
    result_version: { type: 'string', const: 'user-v1' }, operation_id: { type: ['string','null'], minLength: 1 },
    request_rejected: {type:'boolean'}, next_step: {type:'object'},
    attempt: { type: 'integer', minimum: 1 }, state: { type: 'string', enum: ['running', 'settled'] },
    status: { type: 'string', enum: ['SUCCEEDED', 'FAILED', 'AMBIGUOUS', 'NOT_APPLIED'] },
    action_key: { type: 'string' }, phase: { type: 'string' }, cancel_requested: { type: 'boolean' },
    server_stop_requested: { type: 'boolean' }, upload_status:{type:'string',enum:['authorizing','staging','uploading','verifying_size','ready','cancelling','cancelled','failed','uncertain']}, progress: { type: ['object', 'null'] },
    effect_possible: { type: 'boolean' }, cleanup_complete: { type: 'boolean' },
    node: { anyOf: [{ type: 'null' }, { type: 'object', required: ['document_id', 'workflow_id', 'node_id'], additionalProperties: false,
      properties: { document_id: { type: 'string' }, workflow_id: { type: 'string' }, node_id: { type: 'string' } } }] },
    configuration: { type: 'object' }, phases: { type: 'array', items: { type: 'object' } }, replaced_links:replacedLinksSchema, removed_links:removedLinksSchema,
    execution: { type: ['object', 'null'] }, package_saved: { type: 'boolean' }, browser_recovery: { type: 'object' }, output: { type: 'object', properties:{ports:{type:'array',items:{type:'object',allOf:[{if:{anyOf:['exact_table','read_coverage','read_consistency','cell_precision','binding'].map(k=>({required:[k]}))},then:{...nodeOutputPortSchema,required:[...nodeOutputPortSchema.required,'exact_table','read_coverage','read_consistency','cell_precision','binding']}}]}}}, additionalProperties:true },
    error: { type: ['object', 'null'] }, limitations: { type: 'array', items: { type: 'string' } },
  },
};

// The exports check refused the run, not the request: nothing in the arguments has to be corrected.
const exportPlanHints = {
  LOGINOM_EXPORT_PLAN_CHANGED: 'Nothing was run: the exports it would set off are not the ones the user agreed to. Repeat the same request with a NEW operation_id; the application asks the user itself.',
  LOGINOM_EXPORT_PLAN_BUSY: 'Nothing was run: the previous operation is not finished. Wait for it with dock_node_wait, then repeat the same request with a NEW operation_id.',
  LOGINOM_EXPORT_PLAN_UNREAD: 'Nothing was run: Loginom is still redrawing the scheme. Call dock_workspace_observe, then repeat the same request with a NEW operation_id.',
  LOGINOM_EXPORT_PLAN_UNAVAILABLE: 'Nothing was run: the scheme does not show which nodes would run too. Call dock_workspace_observe, then repeat the same request once with a NEW operation_id; if it is refused again, go on without this run and name it in the summary.',
};
export function compactNodeRequestFailure(outcome,request={},{tool}={}) {
  const pending=outcome.effect_possible===true;
  const requestedId=typeof request.operation_id==='string'&&/^[A-Za-z0-9_.:-]{1,128}$/.test(request.operation_id)?request.operation_id:null;
  const message=outcome.error?.message??'Request rejected';
  let path=/Invalid parameters\.([^:]+):/.exec(message)?.[1]??null;
  const unknown=/^Invalid parameters(?:\.[^:]+)?: unknown field ([A-Za-z_][A-Za-z_0-9]*)$/.exec(message)?.[1];
  if(unknown&&path)path+='.'+unknown;
  const operationId=outcome.operation_id??requestedId;
  const active=outcome.output?.active_node_job;
  if(active?.state==='running'&&typeof active.operation_id==='string')return {
    result_version:'user-v1',operation_id:active.operation_id,state:'running',
    action_key:'node.apply',phase:'request_rejected',request_rejected:true,
    effect_possible:true,cleanup_complete:false,error:{...outcome.error,parameter_path:path},
    output:{},limitations:[],
    next_step:{tool:'dock_node_wait',arguments:{operation_id:active.operation_id,timeout_ms:10000},
      rejected_operation_id:requestedId,
      instruction:'The original node operation is still running. Wait for this operation ID; the competing request did not start. Do not inspect or repeat browser mutations while it runs.'}};
  const missingFinish=!pending&&message==='Invalid parameters: missing finish';
  const finishHint='Add the REQUIRED top-level field finish beside parameters, not inside it. Use "execute" to commit, execute and read output; "done" commits only; "close" discards the wizard draft. Example patch to merge into your original request: {"finish":"execute"}. Keep the other required fields and submit with a NEW operation_id.';
  const mappingConflict=!pending&&message==='Output changes and full fields are mutually exclusive';
  const mappingHint='For each output mapping choose changes (a patch) OR fields (the complete ordered layout), never both. For ordering plus exclusions, keep fields, account for every configured source field and express exclusions as excluded:true in those entries; remove changes from that mapping. Keep ALL other original request fields, including top-level finish, parameters and inputs. Submit the COMPLETE corrected request with a NEW operation_id, not just a mappings patch.';
  const exportMappings=!pending&&message==='Invalid parameters.mappings: use an empty list; text export does not support requested port mappings';
  const exportMappingHint='For exports.text omit top-level mappings or set mappings:[], and use read:{ports:[]}. To select, rename or reorder columns, configure the upstream node output mapping or a transform.reform_columns node, execute it and connect that output to the export. Keep the remaining export settings and submit the COMPLETE request with a NEW operation_id.'+(request.target?.kind==='existing'?' Reuse the SAME existing export: keep target.kind:"existing" and its exact target.ref; use inputs:[] to retain the same source. A NEW operation_id retries the request; it does not require a new node. Do not create a second export for the same destination. If the existing export cannot produce the requested layout, report that limitation instead of duplicating it.':'');
  // A freshly opened JavaScript node has no materialized port schema until it runs once.
  const contextUnmaterialized=!pending&&message==='JavaScript context: complete materialized port owner/schema unavailable';
  const contextHint='Execute this existing JavaScript node unchanged first: dock_node_apply with target.kind existing, mode "script", parameters {}, finish "execute" keeps its source and settings and materializes its ports. Then read the context again with a NEW operation_id. If the node cannot run, report why instead of editing it blind.';
  // Another open package (only possible when the user opened it) blocks the managed JavaScript wizard.
  const secondPackage=!pending&&/JavaScript editing requires this package to be the only open Loginom package/.test(message);
  const secondPackageHint='Another package is open in Loginom, and JavaScript editing needs this package to be the only one open. Reopen this package with dock_prepare so that it is the only one open, then retry with a NEW operation_id. If that is refused, ask the user to close the other package.';
  const exportPlanHint=pending?undefined:exportPlanHints[message];
  const repairHint=exportPlanHint?exportPlanHint:missingFinish?finishHint:mappingConflict?mappingHint:exportMappings?exportMappingHint:contextUnmaterialized?contextHint:secondPackage?secondPackageHint:null;
  if(missingFinish)path='finish';
  if(mappingConflict)path='mappings';
  const applyStep={tool:'dock_node_apply',original_operation_id:requestedId,
    instruction:repairHint?repairHint+' No browser recovery is required.':path==='target.label'
      ?message+'. Keep all other request fields and submit with a NEW operation_id. No browser recovery is required.'
      :'Correct the indicated request using its schema and submit it with a NEW operation_id. No browser recovery is required.'};
  const reply={result_version:'user-v1',operation_id:operationId,state:'settled',
    status:pending?'AMBIGUOUS':'NOT_APPLIED',action_key:outcome.action_key,phase:'request_rejected',
    request_rejected:true,effect_possible:pending,cleanup_complete:!pending,
    error:{...outcome.error,...(secondPackage?{message:'JavaScript editing requires this package to be the only open Loginom package. '+secondPackageHint}
      :repairHint?{message:message+'. '+repairHint}:{}),parameter_path:path},output:{},limitations:[],
    next_step:pending?{tool:'dock_operation_inspect',arguments:{operation_id:outcome.operation_id},
      instruction:'Inspect the original operation before continuing; do not repeat a possible effect.'}:
      repairHint?applyStep:outcome.next_step??(path?.startsWith('parameters.')&&typeof request.target?.type==='string'
        ?{tool:'dock_action_describe',arguments:{node_types:[request.target.type]},original_operation_id:requestedId,
          instruction:'Read the parameter_schema for this exact node type. Then correct the rejected parameters and submit dock_node_apply with a NEW operation_id. No browser recovery is required.'}
        :applyStep)};
  // A repair step resubmits through the tool that was called; executing the
  // node first is a different tool by design.
  if(tool&&!pending&&!contextUnmaterialized&&reply.next_step.tool==='dock_node_apply')
    reply.next_step.tool=tool==='dock_node_resume'?'dock_node_apply':tool;
  return reply;
}

export function compactNodeResult(result,{wireSize=previewWireSize}={}) {
  const outcome = result.outcome, node = outcome?.output, data = node?.output;
  const output = data ? pick(data, ['status', 'evidence_ref', 'execution_id', 'no_output_requested', 'javascript_source','server_profile','full_import_verification','block']) : {};
  if(data?.variable_ports){
    output.variable_ports=data.variable_ports.map(port=>({...pick(port,['port','kind','port_guid','fresh','source','native_source','read_id','execution_id','complete','count','completeness','package_modified']),
      variables:port.variables.map(variable=>({...pick(variable,['id','index','name','label','type']),
        cell:pick(variable.cell,['type','value','decimal','representation','precision','is_null','non_finite'])}))}));
  }
  if (data?.ports) output.ports = data.ports.map(port => {
    if(port.port_kind==='tree')return pick(port,['port','port_guid','port_kind','fresh','execution_id','freshness_basis','tree','sample_complete']);
    const value = pick(port, ['port', 'port_guid', 'fresh', 'execution_id', 'freshness_basis', 'read_limit', 'category_fields', 'schema', 'row_count', 'sample', 'sample_rows', 'sample_complete', 'precision', 'table', 'exact_table', 'read_coverage', 'read_consistency', 'cell_precision', 'binding', 'limitations','full_import_verification']);
    value.schema = value.schema.map(column => pick(column, ['index', 'name', 'label', 'type', 'data_kind']));
    value.sample = value.sample.map(row => row.map(cell => {
      const compact = pick(cell, ['type', 'value', 'decimal', 'representation', 'display_text', 'precision', 'is_null', 'timezone', 'cell_type', 'native', 'non_finite']);
      if (compact.value === compact.display_text) delete compact.display_text;
      return compact;
    }));
    value.sample_rows = value.sample.length;
    value.sample_complete = port.sample_complete && value.sample.length === port.sample.length;
    return value;
  });
  if (data?.file_artifacts) output.file_artifacts = data.file_artifacts.map(file => pick(file, ['artifact_id', 'destination', 'bytes', 'sha256', 'execution_id', 'verification_id', 'freshness_basis']));
  if (data?.format_restoration) output.format_restoration = pick(data.format_restoration, ['restored', 'table']);
  if (data?.workflow_return) output.workflow_returned = data.workflow_return.verified === true;
  const limitations=[...(node?.warnings??[])];
  for(const proof of data?.full_import_verification??[])if(proof.status==='count_matched')
    limitations.push(proof.message+'; размер серверного файла тоже совпал. Сообщи это как успешную сверку числа строк. Побайтно серверная копия не сверялась — упомяни, только если пользователь просил точную проверку файла.');
  else if(proof.status!=='verified')
    limitations.push('N не сверено: '+proof.reason+'. В итоговом ответе явно укажи «N не сверено» и эту причину; N scan и число строк группировки не подтверждают полный импорт.');
  if(outcome?.status==='SUCCEEDED')limitations.push(...calculatorPrecisionWarnings(node));
  // Delivery jobs carry their byte-verified destination in outcome directly.
  if (!node && outcome) Object.assign(output, outcome);
  const inactiveSorting=result.state==='settled'&&outcome?.status==='NOT_APPLIED'&&outcome.effect_possible===false
    &&outcome.cleanup_complete===true&&outcome.error?.code==='NODE_APPLY_STOPPED'
    &&outcome.error.message==='sorting preflight requires an active source output';
  const next=outcome?.next_step??node?.next_step??(outcome&&['FAILED','AMBIGUOUS','NOT_APPLIED'].includes(outcome.status)&&!result.upload_operation_id
    ?outcome.effect_possible===false&&outcome.cleanup_complete===true
      ?{tool:'dock_node_apply',original_operation_id:result.operation_id,instruction:inactiveSorting
        ?'No sorting node was created. First execute/read the SAME upstream node referenced by the rejected inputs[].source and output. Use dock_node_read with a successful local source_operation_id from this preparation; if none exists, use dock_node_apply with its exact existing ref, original type/mode, inputs:[], an empty settings patch from its parameter_schema and finish:"execute". Wait for confirmed success and the needed output, then submit the original sorting request with a NEW operation_id. Do not recreate the source, guess its identity or automatically run REST/JavaScript/export side effects outside the user request. No browser recovery is required.'
        :'Correct the request and submit with a NEW operation_id. No node mutation or browser recovery is required.'}
      :{tool:'dock_operation_inspect',arguments:{operation_id:result.operation_id},instruction:
        (outcome.error??node?.error)?.cause?.code==='WIZARD_SOURCE_VALIDATION_FAILED'
          ?'Loginom rejected the import source; a package can retain a path from another account. Inspect this original operation and complete its offered release/recovery before another change. Then use dock_artifact_deliver for the user file, or dock_storage_source for an available server file, and configure the SAME import node with its returned node ref, a NEW operation_id and the verified source path. Retain field names/types; do not create another source or edit package XML. If the source file is unavailable, ask the user to supply it; do not Execute or claim the package is saved.'
          :outcome.error?.code==='NODE_OUTPUT_FIELD_REQUIRED'
          ?'Inspect this operation. If the wizard may contain manual edits, let the user save or discard them first. Use abandon_operation with a NEW recovery_operation_id only when inspection offers it and the draft can be discarded. After confirmed release, keep the required field on the same Enrich node and use transform.reform_columns for the requested projection. Verify the projection before any requested Save.'
          :outcome.error?.code==='NODE_APPLY_STOPPED'&&outcome.error.message.startsWith('Node procedure readiness timeout: calculator done available;')
          ?'The input mapping or node wizard did not expose an authorized Done action. The timeout authorized no new gesture; earlier node/link/mapping effects may remain. Inspect this original operation and follow its offered recovery: abandon_operation with a NEW recovery_operation_id, or dock_browser_recovery when offered after refused release. Do not submit another node operation, recreate the target, or save through this pending operation.'
          :'Inspect the original operation; do not repeat an unresolved effect.'}
    :deliveredUpload(result,outcome));
  const reply={
    ...(result.upload_operation_id&&result.status?{upload_status:result.status,progress:pick(result,['bytes','total_bytes','percent','elapsed_ms','deadline_at','poll_after_ms'])}:{}),
    result_version: 'user-v1', ...pick(result, ['operation_id', 'attempt', 'state', 'cancel_requested', 'server_stop_requested']),
    ...(result.progress&&(result.state === 'running'||result.outcome==null) ? { progress: result.progress } : {}),
    ...pick(outcome, ['status', 'action_key', 'phase', 'effect_possible', 'cleanup_complete']),
    ...pick(node, ['node', 'execution', 'package_saved', 'configuration', 'browser_recovery', 'replaced_links', 'removed_links']), output,
    // Links are drawn before the settings, so they stay when those are discarded.
    ...(node?.configuration?.status==='discarded'&&{phases:(node.phases??[]).filter(p=>p.phase==='target').map(p=>pick(p,['phase','effect_possible']))}),
    error: result.error ?? outcome?.error ?? null,
    limitations,
    ...(next?{next_step:next}:{}),
  };
  // JS configuration/source bindings remain complete; only ordinary analytical
  // rows may be omitted. Native full-table evidence keeps its strict contract.
  if(node?.configuration?.readback?.kind!=='user_variables'&&!node?.configuration?.variable_mappings?.length)budgetUserPreview(reply,
    {allowCompleteTreePreview:TREE_PREVIEW_KINDS.includes(node?.configuration?.readback?.kind),
     preserveConfiguration:node?.configuration?.readback?.kind==='javascript'||node?.configuration?.bindings!==undefined||data?.javascript_source?.policy==='javascript-module-v1',
      wireSize:value=>wireSize({...value,limitations:[...value.limitations,...previewLimitations(value.output)]})});
  limitations.push(...previewLimitations(output));
  return reply;
}

// A verified delivery is consumed by its upload ID, not by the delivery
// request ID; name the exact value so the first node request can use it.
function deliveredUpload(result,outcome) {
  if(!result.upload_operation_id||result.state!=='settled'||outcome?.status!=='SUCCEEDED'||outcome.upload_completion_verified!==true
    ||outcome.upload_operation_id!==result.upload_operation_id)return null;
  const reuse=outcome.reused===true?'The existing server copy was verified and reused. ':'';
  return {instruction:reuse+`To use this file as a node source, use upload_operation_id "${result.upload_operation_id}" (output.upload_operation_id), `
    +`not the delivery operation_id "${result.operation_id}".`};
}

export function linkedInputReceipt(port,source,node,expected) {
  if(!expected||!['nodeId','portGuid','inputPortGuid','linkGuid'].every(key=>port[key]===expected[key]))return;
  const outcome=source?.outcome,receipt=outcome?.output;
  if(outcome?.status!=='SUCCEEDED'||outcome.cleanup_complete!==true||receipt?.execution?.status!=='completed'
    ||receipt.execution.execution_id!==port.executionId||receipt.node?.node_id!==port.nodeId
    ||!['document_id','workflow_id'].every(key=>receipt.node[key]===node[key]))return;
  const output=receipt.output?.ports?.find(output=>output.port_guid===port.portGuid&&confirmedTablePort(output,port.executionId));
  if(output)return {operationId:source.id,executionId:port.executionId,portGuid:port.portGuid};
}

function previewLimitations(output) {
  const limitations=[];
  for(const port of output.ports??[])if(port.port_kind==='tree'&&port.sample_complete===false)
    limitations.push('Tree preview: '+port.tree.node_count+' instances returned in native order. The exact total was not read. Use the native output port for the full tree.');
  for(const port of output.ports??[])if(Number.isSafeInteger(port.row_count)&&port.sample_rows<port.row_count)
    limitations.push('Output port '+port.port+': only '+port.sample_rows+' of '+port.row_count+' rows returned. Do not report unseen rows or a complete ranking from this preview. Compute report statistics in nodes and request the needed output.');
  for(const port of output.ports??[])if(port.sample?.length){
    const zeros=port.sample.reduce((count,row)=>count+row.filter(cell=>cell.is_null===false
      &&['integer','real'].includes(cell.type)&&((cell.value??cell.decimal)===0
        ||typeof (cell.value??cell.decimal)==='string'&&/^[+-]?0+(?:\.0*)?(?:[eE][+-]?\d+)?$/.test(cell.value??cell.decimal))).length,0);
    if(zeros)limitations.push('Output port '+port.port+': '+zeros+' returned numeric cells contain explicit zero, not NULL. This alone does not establish missing observations, future periods or censoring. Such interpretations require separate source metadata; do not infer them from the shape of zeros.');
    const names=port.schema.filter((_,i)=>port.sample.every(row=>row[i]?.is_null===true)).map(c=>c.name);
    if(names.length)limitations.push('Output port '+port.port+': every returned cell is NULL in '+JSON.stringify(names.slice(0,8))
      +(names.length>8?' (and '+(names.length-8)+' more fields)':'')+'. This describes only the '+port.sample.length
      +' returned rows. Check expression input types if these NULL values are unexpected; do not infer values for unread rows.');
  }
  return limitations;
}

export function compactActionResult(result,{wireSize=previewWireSize}={}) {
  // Keep continuation references and observed UI controls: removing these would
  // force another observation, or tempt clients to reuse stale references.
  const copy = structuredClone(result);
  delete copy.trace;
  // Inspect and recover can wrap the original Save with its journal evidence.
  const saved = findSaveOutcome(copy);
  if (saved) {
    delete saved.trace;
    delete saved.output?.expected_graph;
    delete saved.output?.actual_graph;
  }
  // Inspection must reconcile the same retained operation even when its table
  // could not be delivered. Preserve every effect/phase/configuration receipt.
  const node=copy.action_key==='operation.inspect'&&copy.output?.outcome?.action_key==='node.apply'
    ?copy.output.outcome.output:null;
  if(node?.output?.ports&&wireSize({...copy,result_version:'user-v1'})>USER_PREVIEW_WIRE_BUDGET){
    const preview={output:node.output,limitations:node.warnings??[]};
    node.warnings=preview.limitations;
    budgetUserPreview(preview,{allowCompleteTreePreview:TREE_PREVIEW_KINDS.includes(node.configuration?.readback?.kind),preserveConfiguration:true,wireSize:()=>wireSize({...copy,result_version:'user-v1'})});
  }
  if (copy.status === 'SUCCEEDED' && ['package.save_as', 'package.save_checkpoint'].includes(copy.action_key)) {
    copy.output = pick(copy.output, ['package_ref', 'reopened', 'workflow_preserved', 'save_completed', 'persisted_content_verified', 'workflow_continuations', 'warnings']);
    const arrangement = result.trace?.findLast(item => item.event === 'package_arrangement');
    if (arrangement) copy.output.arrangement = pick(arrangement, ['status', 'reason', 'warning']);
    copy.output.reporting_constraints = ['Сохранение подтверждает пакет, но не правильность итогового текста. Для каждого численного вывода используй прочитанное поле результата узла. Разности, изменения в п.п. и темпы роста тоже должны быть вычислены в узлах; не вычитай округлённые проценты. Если нужного показателя нет, вычисли его или не добавляй необязательное число.', 'Ноль и отсутствие наблюдения различаются. Не объявляй нули пропусками или будущими периодами без явного признака в исходных данных либо условия задания. Интерпретацию, не подтверждённую данными, обозначай как гипотезу.'];
    if (copy.output.workflow_continuations) copy.output.workflow_continuations = copy.output.workflow_continuations.map(item => pick(item, ['document_id', 'workflow_ref']));
  }
  return { ...copy, result_version: 'user-v1' };
}

export function compactKnowledgeBundle(description) {
  // Per-type cache keys, contract revisions, apply tool and handler revisions
  // remain on dock_action_describe. They are identical in every type or
  // handler-internal, and repeating them spends ~6 KB of the first reply.
  return {
    version: 'user-v1', session_manifest: description.session_manifest,
    actions: description.actions.map(action => pick(action, ['action_key', 'revision', 'description', 'input_schema', 'effect'])),
    node_types: description.node_types.map(node => pick(node, ['type', 'candidate_node_apply_available',
      'semantics', 'modes', 'limitations', 'knowledge_sha256', 'validated_for'])),
  };
}

// Both tree producers deliver a model preview of their complete local tree; a
// complete tree over the reply budget is trimmed (status partial) rather than
// refused, so the agent keeps the receipt (D25: 242-node Table-to-Tree).
const TREE_PREVIEW_KINDS = ['json_to_tree', 'table_to_tree'];
const FEED_PREVIEW_MAX_BYTES = 12 * 1024;
const SAVED_GRAPH_MAX_BYTES = LOGINOM_METADATA_FIELD_MAX_BYTES.savedPackageGraph;
const SAVE_ACTIONS = ['package.save_as', 'package.save_checkpoint'];

export function createSaveTextMask(knownSecrets) {
  return createRedactor(knownSecrets,{includeShortKnownValues:true}).text;
}

export function withSavedPackageGraph(reply, save, graph, text) {
  if (!graph || !SAVE_ACTIONS.includes(save.action_key) || save.status !== 'SUCCEEDED' || graph.save_operation_id !== save.operation_id
    || graph.package_path !== save.output?.package_ref?.path) return reply;
  const packagePath = text(graph.package_path).toWellFormed();
  const identity = {saveOperationId:graph.save_operation_id, packagePath};
  const result = graph.status === 'unavailable' ? {status:'unavailable', ...identity} : {
    status:'compared', ...identity, scope:'activeWorkflow', renameAttribution:'unconfirmed',
    changes:[], savedLabels:[], uncheckedSorting:[],
  };
  const fields = reply._meta?.loginomFields;
  const attach = omitted => ({...reply, _meta:{...reply._meta, loginomFields:{
    ...fields, savedPackageGraph:result, ...(Object.keys(omitted).length ? {omitted:{...fields?.omitted,...omitted}} : {}),
  }}});
  if (loginomMetadataBytes(result) > SAVED_GRAPH_MAX_BYTES) return reply;
  if (result.status === 'unavailable') return attach({});
  const safe = value => Array.isArray(value) ? value.map(safe) : text(value).toWellFormed();
  const append = (target, value) => {
    target.push(value);
    if (loginomMetadataBytes(result) > SAVED_GRAPH_MAX_BYTES) target.pop();
  };
  const labelsWithChanges = new Set(graph.changes.map(change => change.node_id));
  const labels = graph.saved_labels.toSorted((left, right) =>
    Number(labelsWithChanges.has(right.node_id)) - Number(labelsWithChanges.has(left.node_id)));
  for (const change of graph.changes.slice(0, 16)) {
    const {kind, node_id:nodeId, endpoints, label, before, saved, observed_before_save:observedBeforeSave, repair} = change;
    append(result.changes, endpoints ? {kind, endpoints} : kind === 'node_added' ? {kind, nodeId} : {kind, nodeId, label:label && safe(label), before:safe(before),
      ...(saved === undefined ? {} : {saved:safe(saved)}),
      ...(repair ? {observedBeforeSave:safe(observedBeforeSave), repair:{label:repair.label, prompt:safe(repair.prompt)}} : {})});
  }
  for (const item of labels.slice(0, 32)) append(result.savedLabels, {nodeId:item.node_id, label:safe(item.label)});
  for (const id of graph.unchecked_sorting.slice(0, 32)) append(result.uncheckedSorting, id);
  const counts = {changes:graph.changes.length, savedLabels:labels.length, uncheckedSorting:graph.unchecked_sorting.length};
  return attach(Object.fromEntries(Object.entries(counts).flatMap(([key, count]) => {
    const omitted = count - result[key].length;
    return omitted ? [['savedPackageGraph.'+key, omitted]] : [];
  })));
}

export function loginomSaveMetadata(outcome, {
  knownSecrets = /** @type {readonly string[]} */ ([]), receiptWindow, verificationRequest, savedFile,
} = {}) {
  if (verificationRequest && outcome.status === 'AMBIGUOUS')
    return {v:1, operationId:outcome.operation_id, state:'settled', status:outcome.status, kind:'save', verificationRequest};
  const path = outcome.output?.package_ref?.path;
  if (outcome.status !== 'SUCCEEDED' || !SAVE_ACTIONS.includes(outcome.action_key)
      || !outcome.operation_id || typeof path !== 'string' || !path || path !== outcome.output.package_ref.active_identity) return;
  const graph = outcome.trace?.findLast(item => item.event === 'reopened_package_observed'
    && item.actual_path === path && item.path_matches === true && item.graph_matches === true)?.graph;
  const mask = createSaveTextMask(knownSecrets);
  const evidence = [{kind:'saved', path:[...mask(path).toWellFormed()].slice(0, 1000).join('')}];
  if (outcome.output.reopened === true && Array.isArray(graph?.nodes))
    evidence.push({kind:'reopenedGraphRead', nodeCount:graph.nodes.length, scope:'activeWorkflow'});
  if (savedFile) {
    evidence.push({kind:'savedFilePresence', fileExists:savedFile.fileExists});
    if (savedFile.evidence) evidence.push(savedFile.evidence);
  }
  return {v:1, operationId:outcome.operation_id, state:'settled', status:'SUCCEEDED', kind:'save', evidence,
    ...(verificationRequest && {verificationRequest}),
    ...(receiptWindow?.documentId && {receiptWindow})};
}

export function loginomFeedMetadata(reply, {tool, outputFiles = [], knownSecrets = [], facts, inputReceipt}) {
  const receipt = reply.structuredContent;
  if (!['dock_node_apply', 'dock_node_wait', 'dock_node_status', 'dock_node_read', 'dock_node_resume', 'dock_node_cancel', 'dock_node_stop', 'dock_node_delete', 'dock_node_group', 'dock_node_ungroup'].includes(tool)
      || receipt?.result_version !== 'user-v1' || !['running', 'settled'].includes(receipt.state)
      || typeof receipt.operation_id !== 'string' || !receipt.operation_id) return;

  const redactor = createRedactor(knownSecrets);
  const text = (value, max = 1000) => typeof value === 'string'
    ? [...redactor.text(value).toWellFormed()].slice(0, max).join('') : undefined;
  const reference = receipt.node ?? receipt.progress?.node;
  const matchingFacts = facts?.node && ['document_id','workflow_id','node_id']
    .every(key => facts.node.ref[key] === (reference?.ref ?? reference)?.[key]) ? facts : undefined;
  const node = matchingFacts?.node ?? reference;
  const guid = node?.ref?.node_id ?? node?.node_id;
  const label = text(node?.label);
  const type = text(node?.type, 128);
  const execution = receipt.execution ?? receipt.progress?.execution;
  const state = receipt.state;
  const succeeded = state === 'settled' && receipt.status === 'SUCCEEDED' && !reply.isError;
  const result = {
    v: 1, operationId: receipt.operation_id, state,
    ...(facts?.verificationRequest && {verificationRequest:facts.verificationRequest}),
    ...(!receipt.request_rejected && facts?.readSelection && {readSelection:facts.readSelection}),
    attempt: receipt.attempt, status: state === 'settled' ? receipt.status : undefined,
    phase: text(receipt.phase ?? receipt.progress?.pending_phase, 128),
    node: typeof guid === 'string' && guid && label !== undefined && type ? {guid, label, type} : undefined,
    executionId: typeof execution?.execution_id === 'string' ? execution.execution_id : undefined, executionStatus: execution?.status,
    effectPossible: receipt.effect_possible, cleanupComplete: receipt.cleanup_complete,
    limitations: receipt.limitations?.slice(0, 8).map(value => text(value)),
    nextStep: typeof receipt.next_step?.instruction === 'string'
      ? {tool: text(receipt.next_step.tool, 128), instruction: text(receipt.next_step.instruction)} : undefined,
  };
  const limitationsOmitted = (receipt.limitations?.length ?? 0) - (result.limitations?.length ?? 0);
  if (limitationsOmitted) result.omitted = {limitations: limitationsOmitted};
  const error = receipt.error;
  if (state === 'settled' && error?.code) {
    const nativeError = nativeFeedError(receipt, redactor);
    const message = text(error.message);
    if (nativeError || message) result.error = nativeError ?? {code: text(error.code, 128), message, source: 'runtime'};
  }

  const artifacts = succeeded ? receipt.output?.file_artifacts ?? [] : [];
  const files = artifacts.flatMap(file => {
    const verifiedFile = outputFiles.find(output => output.artifact_id === file.artifact_id);
    return verifiedFile ? [{artifactId: file.artifact_id, name: text(verifiedFile.name), bytes: file.bytes}] : [];
  });
  if (files.length) result.files = files;
  const [artifact] = artifacts;
  if (['dock_node_apply', 'dock_node_wait', 'dock_node_status', 'dock_node_resume', 'dock_node_stop', 'dock_node_cancel'].includes(tool)
    && receipt.action_key === 'node.apply' && receipt.cleanup_complete === true && receipt.error === null
    && execution?.status === 'completed' && execution.execution_id === artifact?.execution_id
    && receipt.output?.status === 'complete' && artifacts.length === 1
    && ['native_absence_check_and_completed_execution', 'explicit_replace_and_completed_native_execution'].includes(artifact?.freshness_basis)
    && typeof artifact.destination === 'string' && typeof artifact.verification_id === 'string' && receipt.node) {
    const verified = outputFiles.find(file => file.artifact_id === artifact.artifact_id);
    if (verified) result.export = {
      artifactId: artifact.artifact_id, verificationId: artifact.verification_id,
      name: text(verified.name), destination: redactor.text(artifact.destination).toWellFormed(),
      bytes: artifact.bytes, sha256: artifact.sha256, freshnessBasis: artifact.freshness_basis,
      node: {documentId: receipt.node.document_id, workflowId: receipt.node.workflow_id, nodeId: receipt.node.node_id},
    };
  }
  if (matchingFacts?.kind) result.kind = matchingFacts.kind;
  else if (artifacts.length) result.kind = 'export';
  else if (tool === 'dock_node_read') result.kind = 'read';
  else if (execution?.execution_id || ['completed', 'failed', 'pending', 'cancelled'].includes(execution?.status)) result.kind = 'execute';
  else if (receipt.configuration?.status === 'applied') result.kind = 'configure';

  let ports = succeeded ? receipt.output?.ports : undefined;
  if (succeeded && !ports && tool === 'dock_node_wait' && reply.content[0]?.type === 'text') {
    try {
      const delivered = JSON.parse(reply.content[0].text);
      if (delivered.result_version === 'user-v1' && delivered.operation_id === receipt.operation_id
        && delivered.attempt === receipt.attempt && delivered.state === state && delivered.status === receipt.status) ports = delivered.output?.ports;
    } catch {}
  }
  const safeCount = value => Number.isSafeInteger(value) && value >= 0;
  const boundTable = port => port.port_kind !== 'tree' && port.fresh === true && safeCount(port.port) && safeCount(port.row_count)
    && typeof port.port_guid === 'string' && port.port_guid && Array.isArray(port.schema)
    && (!execution?.execution_id || port.execution_id === execution.execution_id);
  const tables = (ports ?? []).flatMap(port => {
    if (!boundTable(port)) return [];
    const table = {index: port.port, guid: port.port_guid, rowCount: port.row_count, columnCount: port.schema.length};
    return [{table, port}];
  });
  if (tables.length) result.ports = tables.map(({table}) => table);

  const evidence = [];
  if (state === 'settled' && execution?.status === 'completed' && result.executionId
      && matchingFacts?.launchedExecutionId === result.executionId) {
    evidence.push({kind:'executed', executionId:result.executionId, scope:'activeWorkflow'});
  }
  for (const {port} of tables) {
    const rowsRead = deliveredOutputRows(port, result.executionId)?.length;
    if (!safeCount(rowsRead) || rowsRead > port.row_count) continue;
    evidence.push({kind:'tableRead', port:port.port, portGuid:port.port_guid, rowsRead, rowCount:port.row_count,
      executionId:result.executionId});
  }
  const receiptWindow = evidence.some(fact => fact.kind === 'executed')
    && safeCount(matchingFacts?.executionWindow?.confirmedSequence) ? matchingFacts.executionWindow : undefined;
  const withEvidence = () => evidence.length ? {...result, evidence, ...(receiptWindow && {receiptWindow})} : result;
  const projectionBytes = () => loginomMetadataBytes(withEvidence());

  // Reserve space for the receipt and table summaries before adding rows.
  let blockRemaining = LOGINOM_METADATA_MAX_BYTES - loginomMetadataBytes(result);
  while (blockRemaining < 0 && result.limitations?.length) {
    result.limitations.pop();
    result.omitted = {limitations: (result.omitted?.limitations ?? 0) + 1};
    blockRemaining = LOGINOM_METADATA_MAX_BYTES - loginomMetadataBytes(result);
  }
  for (const key of ['files', 'ports']) {
    if (blockRemaining >= 0) break;
    if (!result[key]) continue;
    delete result[key];
    (result.dropped ??= []).push(key);
    blockRemaining = LOGINOM_METADATA_MAX_BYTES - loginomMetadataBytes(result);
  }
  if (blockRemaining < 0) return;
  if (!result.ports) return withEvidence();

  let previewRemaining = FEED_PREVIEW_MAX_BYTES;
  const previewKeyBytes = ',"preview":'.length;
  const columns = port => port.schema.map(column => ({index: column.index, name: text(column.name), label: text(column.label),
    type: text(column.type, 128), data_kind: text(column.data_kind, 128)}));
  const fits = () => projectionBytes() <= LOGINOM_METADATA_MAX_BYTES;
  const makePreview = ({table, port}) => {
    const remaining = Math.min(previewRemaining, LOGINOM_METADATA_MAX_BYTES - projectionBytes() - previewKeyBytes);
    if (remaining <= 0) return;
    const rows = port.sample ?? [];
    if (!rows.length && (table.rowCount !== 0 || !port.sample_complete)) return;
    const redacted = redactOutputRows(rows.slice(0, 10),port.schema,redactor);
    if (!redacted) return;
    const schema = columns(port);
    const sample = [];
    const preview = {schema, sample, sampleComplete: false};
    if (loginomMetadataBytes(preview) > remaining) return;
    for (const row of redacted) {
      if (row.length !== schema.length) break;
      sample.push(row.map(cell => Object.fromEntries(Object.entries(pick(cell, ['type', 'value', 'decimal', 'representation', 'display_text',
          'precision', 'is_null', 'timezone', 'cell_type', 'non_finite'])).flatMap(([key, value]) =>
          value === null || ['string', 'number', 'boolean'].includes(typeof value)
            ? [[key, value]] : []))));
      if (loginomMetadataBytes(preview) > remaining) { sample.pop(); break; }
    }
    if (rows.length && !sample.length) return;
    preview.sampleComplete = port.sample_complete === true && sample.length === rows.length && sample.length === table.rowCount;
    return preview;
  };
  const storePreview = (table,preview) => {
    table.preview = preview;
    previewRemaining -= loginomMetadataBytes(preview);
  };
  const confirmed = execution?.status === 'completed' && receipt.cleanup_complete === true
    ? tables.filter(({port}) => confirmedTablePort(port, result.executionId, {fullRead:true})) : [];
  const configuration = matchingFacts?.configuration ?? receipt.configuration;
  const readback = configuration?.status === 'applied' ? configuration.readback : undefined;
  if (confirmed.length) {
    result.outputConfiguration = {kind:'unavailable', reason:readback ? 'projection_limit' : 'configuration_not_confirmed'};
    if (!fits()) delete result.outputConfiguration;
  }

  for (const {table, port} of confirmed) {
    const rows = deliveredOutputRows(port, result.executionId);
    const details = {
      delivered:{kind:'unavailable',reason:'projection_limit'},
      ...(rows.length < Math.min(100,port.row_count) && {sampleLimitation:'more_rows_not_delivered'}),
    };
    table.details = details;
    if (!fits()) {
      delete table.details;
      continue;
    }
  }
  for (const entry of confirmed) {
    const {table,port} = entry;
    const {details} = table;
    if (!details) continue;
    const rows = deliveredOutputRows(port, result.executionId);
    if (loginomMetadataBytes(rows) > LOGINOM_METADATA_MAX_BYTES) continue;
    const fallback = details.delivered;
    if (JSON.stringify(rows) !== JSON.stringify(redactOutputRows(rows,port.schema,redactor))) {
      details.delivered = {kind:'unavailable',reason:'rows_redacted'};
      if (!fits()) details.delivered = fallback;
      continue;
    }
    const preview = rows.length <= 10 ? makePreview(entry) : undefined;
    if (preview && isDeepStrictEqual(rows,preview.sample)) {
      details.delivered = {kind:'preview'};
      storePreview(table,preview);
      continue;
    }
    details.columns = columns(port);
    details.delivered = {kind:'rows',rows};
    if (!fits()) {
      delete details.columns;
      details.delivered = fallback;
    }
  }
  for (const {table,port} of confirmed) {
    const {details} = table;
    if (!details) continue;
    const rows = deliveredOutputRows(port, result.executionId);
    const nullColumns = port.schema.flatMap((_,index) => rows.length && rows.every(row=>row[index]?.is_null===true) ? [index] : []);
    if (nullColumns.length) {
      details.nullColumns = nullColumns;
      if (!fits()) delete details.nullColumns;
    }
    let input;
    try { input = inputReceipt?.(port); } catch {}
    if (input) {
      details.input = input;
      if (!fits()) delete details.input;
    }
  }
  if (confirmed.length && readback) {
    const fallback = result.outputConfiguration;
    const safe = redactor.redact(readback,{preserveJsonText:true});
    if (safe?.type !== 'redaction_failure') {
      result.outputConfiguration = {kind:'confirmed',readback:safe};
      if (!fits()) {
        if (fallback) result.outputConfiguration = fallback;
        else delete result.outputConfiguration;
      }
    }
  }
  for (const entry of tables) {
    const {table,port} = entry;
    if (table.preview || table.details?.delivered.kind === 'rows') continue;
    const preview = makePreview(entry);
    if (preview) storePreview(table,preview);
    else if (table.details) {
      table.details.columns = columns(port);
      if (!fits()) {
        delete table.details.columns;
        table.details.columnsLimitation = 'projection_limit';
        if (!fits()) delete table.details.columnsLimitation;
      }
    }
  }
  return withEvidence();
}

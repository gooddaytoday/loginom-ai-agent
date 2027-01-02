import {existingOutputExecution} from './node-execution-evidence.mjs';
import {makeNodeProcessContextCode} from './node-process-context.mjs';

export async function verifyXmlOutputExecution({operation,execute,now},ctx) {
 const {document_id,workflow_ref,node,signal,deadline}=ctx;
 const expected=operation.nodeApply.phases.find(phase=>phase.phase==='execute')?.value;
 signal?.throwIfAborted();
 const snapshot=await execute(makeNodeProcessContextCode({document_id,workflow_ref,node},{existingOutput:true}),
  {signal,timeout:Math.max(1,deadline-now())});
 signal?.throwIfAborted();
 let current;
 try{current=existingOutputExecution(snapshot,node);}catch{/* Missing or ambiguous native history cannot attest output. */}
 if(current?.status==='completed'&&current.execution_id===ctx.execution.execution_id
  &&current.process_id===expected?.process_id&&current.process_record_id===expected?.process_record_id)return;
 const error=Object.assign(Error('XML import: the completed execution changed or became ambiguous during output read. No Execute was sent.'),
  {code:'NODE_OUTPUT_NOT_FRESH'});
 if(snapshot?.verified===true&&operation.cleanupConfirmed===true&&!operation.transportUncertain&&now()<deadline)
  error.nodePhaseRefusal={phase:'read',status:'FAILED',effect_possible:false,cleanup_complete:true,
   verification:'existing_output_read_only',node};
 throw error;
}

export function xmlImportReadback({node,phases,operation_id}) {
 const names=['configure','node_finish','output_mapping','finish'];
 const read=phase=>{
  const found=phases.find(p=>p.phase===phase&&p.status==='verified'&&p.receipt_id===operation_id+':'+phase);
  if(found?.value?.verified!==true||found.value.cleanup_complete!==true)
   throw Error('XML import: verified '+phase+' receipt required');
  return found.value;
 };
 const before=read('configure').configuration,saved=read('node_finish'),mapping=read('output_mapping').native_mapping;
 read('finish');
 if(saved.settings_applied!==true||saved.bindings?.reopen_verified!==true||!mapping?.source_identity_verified)
  throw Error('XML import: committed settings and native output mapping required');
 return {kind:'xml_import',scope:'observed_before_verified_finish',values_are:'observed_ui_values',node,
  source:before.source,xsd_source:before.xsd_source,connection_id:before.connection_id,xsd_connection_link:before.xsd_connection_link,
  settings:saved.bindings.settings,reopen_verified:true,
  output_mapping:{port:0,autosync:mapping.autosync,fields:mapping.target_fields.map(f=>({
   index:f.index,name:f.name,label:f.label,type:f.type,data_kind:f.data_kind,source_name:f.source.name,
  }))},
  receipt_ids:names.map(name=>operation_id+':'+name),package_persistence_verified:false};
}

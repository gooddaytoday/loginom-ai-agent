import {createHash} from 'node:crypto';
import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {databaseImportParametersSchema,validateDatabaseImportParameters,readOnlySelect,sqlRefusal} from './imports-database-parameters.mjs';
import {makeDatabaseConnectionCode,makeDatabaseConnectionViewCode} from './imports-database-connection.mjs';
import {makeDatabaseImportConfigureCode} from './imports-database-procedure.mjs';
import {makeRestLinkCode} from './rest-request.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {readOutputDefinitionPages} from './import-definition-pages.mjs';
import {alignReadSchema} from './node-read-contract.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
const need=(v,m)=>{if(!v)throw Error('Database import: '+m);};
const verified=v=>({verified:true,cleanup_complete:true,effect_possible:false,...v});
const TYPES=['integer','real','string','boolean','datetime'];

// Same private node-step journal and browser receipt as the REST connection:
// an unknown reply leaves the node phase pending and is never repeated.
async function runDatabaseStep(options,ctx,kind,makeCode,parameters,config){
 const {operation,execute,onRecord,receiptOptions}=options;
 ctx.signal?.throwIfAborted();
 const step=operation.nodeStepSequence=(operation.nodeStepSequence??0)+1;
 const id=operation.id+':n'+step,key='node.database.'+kind+'.internal',action={verb:'database_'+kind,...parameters};
 const signature=createHash('sha256').update(JSON.stringify([id,action,ctx.document_id,ctx.workflow_ref,ctx.node??null])).digest('hex');
 const entry=(phase,value)=>onRecord({operation_id:operation.id,action_key:'node.apply',action_revision:'1.0.0',phase,internal_provenance:'client_node_procedure_v1',step,internal_operation_id:id,...value});
 const prepared=await entry('node_step_prepared',{action,signature});
 need(prepared?.signature===signature&&JSON.stringify(prepared.action)===JSON.stringify(action),'step was not durably prepared');
 const code=makeCode({...parameters,document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node??null,origin:config.targetOrigin,build:config.targetBuild,deadline:ctx.deadline});
 const envelope=`async page=>{const r=await (${code})(page);return {status:r.verified?'SUCCEEDED':r.effect_possible?'AMBIGUOUS':'NOT_APPLIED',action_key:${JSON.stringify(key)},action_revision:'1',operation_id:${JSON.stringify(id)},phase:${JSON.stringify(kind)},effect_possible:r.effect_possible,cleanup_complete:r.cleanup_complete,output:r,error:r.error?{code:'DATABASE_STEP_UNCONFIRMED',message:r.error}:null,trace:[]}}`;
 let result;
 try{result=await execute(withBrowserReceipt(`(${envelope})(page)`,{...receiptOptions(id,key,signature),operation_id:id}),{timeout:Math.max(5000,ctx.deadline-Date.now()+5000)});}
 catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
 if(result.operation_id!==id||result.action_key!==key){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw Error('Database import: step receipt differs');}
 operation.cleanupConfirmed=result.cleanup_complete===true;operation.nodeEffectPossible ||= result.effect_possible===true;
 const checkpoint=kind==='connection'?result.output?.pre_target_checkpoint:null;
 const testRefusal=checkpoint?.connection_test_refused;
 const ownsTestRefusal=testRefusal?.database_path===parameters.connection?.database_path
  &&typeof testRefusal?.tile_label==='string'&&typeof testRefusal.tile_created==='boolean'
  &&(testRefusal.tile_removed===undefined||typeof testRefusal.tile_removed==='boolean'&&(!testRefusal.tile_removed||testRefusal.tile_created));
 if(checkpoint)operation.cleanupConfirmed=false;
 const completed=await entry('node_step_completed',{outcome:result});
 need(JSON.stringify(completed?.outcome)===JSON.stringify(result),'step outcome was not durably preserved');
 if(checkpoint&&!operation.targetPhase&&!operation.nodeApply?.node&&operation.nodeApply?.pending?.phase==='target'
   &&result.cleanup_complete===true&&checkpoint.graph?.complete===true&&checkpoint.graph.interaction_ready===true
   &&checkpoint.graph.document_id===ctx.document_id&&JSON.stringify(checkpoint.graph.workflow_ref)===JSON.stringify(ctx.workflow_ref)
   &&(checkpoint.unchanged===true||checkpoint.navigation_refused===true||ownsTestRefusal||checkpoint.connection?.name===parameters.connection?.name)){
  operation.preTargetGraph=structuredClone(checkpoint.graph);
  if(checkpoint.unchanged===true)operation.preTargetWarnings=[];
  else if(checkpoint.navigation_refused===true)
   operation.preTargetWarnings=['Loginom refused to open the module connections. The original workflow was restored before any SQLite connection or import node was created.'];
  else if(ownsTestRefusal) {
   operation.preTargetWarnings=['The rejected connection settings were discarded and the original workflow was restored.'];
   if(testRefusal.tile_created&&!testRefusal.tile_removed)
    operation.preTargetWarnings.push('The unconfigured connection '+JSON.stringify(testRefusal.tile_label)+' remains in the module. Safe deletion was not verified.');
   if(!testRefusal.tile_created)
    operation.preTargetWarnings.push('The pre-existing connection '+JSON.stringify(testRefusal.tile_label)+' remains in the module. Its original label and path were verified.');
  } else operation.preTargetWarnings=['The tested SQLite connection '+JSON.stringify(checkpoint.connection.name)
   +' remains in the module. Its graph reference and the import node were not created.'];
  operation.cleanupConfirmed=true;operation.nodeApply.cleanup_complete=true;
  // The step closed what it had opened and reread the original scenario: a known refusal, nothing to release.
  throw Object.assign(Error([result.error?.message??'Database connection refused',...operation.preTargetWarnings].join('. ')),
   {nodePhaseRefusal:{phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'database_connection_refused'}});
 }
 if(result.status!=='SUCCEEDED'||!operation.cleanupConfirmed||result.output?.verified!==true)
  throw Object.assign(Error(result.error?.message??'Database import: '+kind+' did not confirm completion'),
   // Refused before the first gesture.
   kind==='connection'&&result.status==='NOT_APPLIED'&&result.effect_possible===false&&operation.cleanupConfirmed
    ?{nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}}:{});
 return result.output;
}
export function verifyDatabaseOutputMapping(m){
 need(m?.verified&&m.inventory_complete&&m.source_identity_verified&&m.source_fields.length>0&&m.source_fields.length===m.target_fields.length
  &&m.target_fields.every((f,i)=>f.index===i&&TYPES.includes(f.type)&&['Дискретный','Непрерывный'].includes(f.data_kind)&&!f.excluded&&f.source
   &&JSON.stringify(f.source)===JSON.stringify(m.source_fields[i])&&['name','label','type'].every(k=>f[k]===m.source_fields[i][k])),
  'native output fields differ from the database result set');
 return m;
}
// A reopened package has not executed the import yet: the output port of an unchanged node ({}) shows an empty
// autosynced mapping on both sides. Nothing there can differ from the database; its fields arrive with Execute.
export function databaseOutputPendingExecute(m,parameters){
 return parameters?.database===undefined&&m?.verified===true&&m.inventory_complete===true&&m.autosync===true
  &&Array.isArray(m.source_fields)&&m.source_fields.length===0&&Array.isArray(m.target_fields)&&m.target_fields.length===0;
}
export function databaseImportReadback({node,phases,operation_id}){
 const phase=name=>{const p=phases.filter(p=>p.phase===name);need(p.length===1&&p[0].status==='verified'&&p[0].receipt_id===operation_id+':'+name&&p[0].value?.verified===true&&p[0].value.cleanup_complete===true,'verified '+name+' required');return p[0];};
 const configured=phase('configure'),saved=phase('node_finish'),mapped=phase('output_mapping'),finished=phase('finish');
 const c=configured.value.configuration,m=mapped.value.native_mapping;
 // SQL output fields exist only after Execute; table mode keeps the native mapping.
 const deferred=(c?.mode==='sql'||c?.mode==='table'&&mapped.value.scope==='table_schema_materialized_on_execute'&&mapped.value.finish?.verified===true)
  &&mapped.value.deferred_schema===true&&m===undefined;
 need(c?.verified&&['document_id','workflow_id','node_id'].every(k=>c.node_context?.[k]===node[k])
  &&saved.value.settings_applied===true&&saved.value.mode==='done'
  &&(deferred||m?.verified&&m.inventory_complete&&m.source_identity_verified&&m.target_fields.length>0&&mapped.value.finish?.verified),'configuration, mapping and commit chain of this node required');
 return {kind:'database_import',scope:'observed_before_verified_finish',node,values_are:'observed_ui_values',mode:c.mode,
  ...(c.mode==='sql'?{sql:c.sql}:{table:c.table}),database_path:c.database_path,connection:c.connection??null,
  output_mapping:deferred?null:{port:0,autosync:m.autosync,fields:m.target_fields.map(f=>({index:f.index,name:f.name,label:f.label,type:f.type,data_kind:f.data_kind,source_name:f.source.name}))},
  receipt_ids:[configured,saved,mapped,finished].map(p=>p.receipt_id),package_persistence_verified:false};
}
export function createDatabaseImportNodeSupport(config){
 const definition={type:'imports.database',modes:['table','sql'],revision:'database-import-sqlite-v1',parameterSchema:databaseImportParametersSchema,
  validate:validateDatabaseImportParameters,readback:databaseImportReadback,
  configurationObservation:{condition:'owned database import wizard',ready:s=>s.wizard?.status==='observed'&&s.prepared_node_context?.surface==='wizard'},
  configureInputs:async()=>verified({not_applicable:true}),
  // "Активировать" in the wizard starts its own native process group; capture
  // the execution baseline after configuration, before the one final launch.
  executionBaselineAfterConfigure:()=>true};
 // This session's memory: which connection each reference it has used stands for.
 const known=new Map(),scope=request=>request.document_id+'|'+request.workflow_ref.workflow_id;
 return {nodeApplyHandlers:createTabularTransformNodeSupport(config,definition).nodeApplyHandlers,nodeApplyDriverFactory:options=>{
  const request=options.operation.parameters;let connection=null;
  const linkConnection=async ctx=>{
   if(!connection)return null;
   if(!connection.linked)await runDatabaseStep(options,ctx,'view',makeDatabaseConnectionViewCode,{connection},config);
   const graph=await options.operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
   need(graph.complete,'complete graph is required for the connection link');
   return runDatabaseStep(options,ctx,'link',makeRestLinkCode,{connection,dom_epoch:graph.dom_epoch},config);
  };
  return createTabularTransformNodeSupport(config,{...definition,
   preflight:async(options,ctx)=>{
    const path=request.parameters?.database?.database_path;
    if(!path)return verified({not_applicable:true});
    const result=await runDatabaseStep(options,{...ctx,document_id:request.document_id,workflow_ref:request.workflow_ref},'connection',makeDatabaseConnectionCode,
     {connection:{name:path,database_path:path},known_references:known.get(scope(request))??[],...(request.target.kind==='existing'?{existing_target:request.target.ref}:{})},config);
    need(result.connection?.database_path===path&&['passed','active'].includes(result.connection.connection_test)&&typeof result.connection.reference_node_id==='string','connection readback differs');
    const {reference_node_id,source,linked}=result.connection;
    connection={name:path,database_path:path,reference_node_id,linked:linked===true};
    if(source)known.set(scope(request),[...(known.get(scope(request))??[]).filter(k=>k.node_id!==reference_node_id),{node_id:reference_node_id,source}]);
    // The new import goes right of its connection, where the link between them can be drawn.
    if(request.target.kind==='new')options.operation.layoutSource=reference_node_id;
    return result;
   },
   beforeInput:(_,ctx)=>linkConnection(ctx),
   configure:async(channel,p,{request})=>{
    const ctx={document_id:request.document_id,workflow_ref:request.workflow_ref,node:options.operation.nodeApply.node,deadline:options.operation.deadline};
    const d=p.database;
    const result=await runDatabaseStep(options,ctx,'configure',makeDatabaseImportConfigureCode,
     d?{database_path:d.database_path,mode:request.mode,...(request.mode==='sql'?{sql:d.sql}:{table:d.table})}:{database_path:null},config);
    const c=result.configuration;
    need(!d||c.database_path===d.database_path,'configured source differs');
    // An existing node with {} keeps its saved source: it must match the requested
    // mode, and saved SQL passes the same read-only filter before Done and Execute.
    need(c.mode===request.mode,'the node is configured in mode '+c.mode+', the request has mode '+request.mode+'; use mode '+c.mode+' or supply database settings; nothing was executed');
    need(c.mode!=='sql'||readOnlySelect(c.sql),'saved sql of this node is not one read-only SELECT ('+sqlRefusal(c.sql)+'); supply database.database_path and a SELECT to replace it; nothing was executed');
    return {...result,configuration:{...result.configuration,connection:connection&&{database_path:connection.database_path,reference_node_id:connection.reference_node_id}}};
   },
   // Loginom materializes SELECT output fields only on Execute (lab1555-06
   // execution-events.jsonl:80: empty output mapping after Done). Table mode
   // keeps the strict native mapping; SQL output is read from the execution.
   configureAllOutputs:async(channel,configured,parameters,mappings,finishWizard)=>{
    if(configured.mode==='sql')return verified({deferred_schema:true,not_applicable:true,scope:'sql_schema_materialized_on_execute'});
    await channel.openOutputPort(0);
    const s=await channel.observe({condition:'database import output mapping',readMappings:true,ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true});
    if(databaseOutputPendingExecute(s.node_mapping,parameters)){
     // Its Done stays unavailable; cancel the untouched editor instead.
     const closed=await closePreparedWizard(channel);
     need(closed.verified===true&&closed.draft_discarded===true&&closed.settings_applied===false,'empty output editor cancellation is unconfirmed');
     return verified({effect_possible:true,deferred_schema:true,scope:'table_schema_materialized_on_execute',finish:closed});
    }
    const m=verifyDatabaseOutputMapping(s.node_mapping),definition=await readOutputDefinitionPages(channel,{expectedCount:m.target_fields.length});
    need(definition.fields.every((f,i)=>['name','label','type','data_kind'].every(k=>f[k]===m.target_fields[i][k])),'rendered output definition differs');
    const finish=await finishWizard('done',true,definition);
    return verified({effect_possible:true,native_mapping:m,definition,finish,source_identity_verified:true});
   },
   readOutputs:async(channel,read,ctx,outputs)=>{
    need(read.ports.length===1&&read.ports[0]===0,'only output 0 is available');
    const {output}=await channel.readOutputPort({port:0,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
    const expected=outputs.native_mapping?outputs.native_mapping.target_fields:null;
    need(!expected||output.schema.every((f,i)=>f.name===expected[i]?.name),'output field order differs from the configured output');
    const aligned=alignReadSchema(output.schema,expected);
    output.schema=output.schema.map((f,i)=>({...f,data_kind:aligned[i].data_kind??f.data_kind}));
    return verified({effect_possible:true,status:output.sample_complete?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports:[output]});
   },
  }).nodeApplyDriverFactory(options);
 }};
}

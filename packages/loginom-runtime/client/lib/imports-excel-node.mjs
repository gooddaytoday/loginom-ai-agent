import {createHash} from 'node:crypto';
import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {verifyFullImportCount,verifyImportSchema,verifyTextImportSource} from './text-import-node.mjs';
import {excelParametersSchema,validateExcelParameters,validExcelPath,isUnchangedExcelImportExecution} from './imports-excel-parameters.mjs';
import {importBindingSchema,prepareImportBinding,readImportBindings,resolveImportBindingValue} from './import-bindings.mjs';
import {makeExcelConfigureCode} from './imports-excel-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {resolveConfiguredOutputMapping} from './port-mapping-procedure.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {configuredPending} from './grouping-preflight.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';
import {NodeReadinessTimeout} from './node-procedure.mjs';
const need=(v,m)=>{if(!v)throw Error(m.startsWith('LOGINOM_')?m:'Excel import: '+m);};
const verified=v=>({verified:true,cleanup_complete:true,effect_possible:false,...v});
export function excelReadback({node,phases,operation_id}){
 const receipt=name=>{
  const matches=phases.filter(p=>p.phase===name),p=matches[0];
  need(matches.length===1&&p.status==='verified'&&p.receipt_id===operation_id+':'+name
   &&p.value?.verified===true&&p.value.cleanup_complete===true,'unique verified '+name+' required');return p;
 };
 const configured=receipt('configure'),saved=receipt('node_finish'),mapped=receipt('output_mapping'),finished=receipt('finish');
 const owner=c=>c?.verified===true&&['document_id','workflow_id','node_id'].every(k=>c[k]===node[k]);
 const c=configured?.value?.configuration;
 need(configured?.status==='verified'&&c?.verified&&['document_id','workflow_id','node_id'].every(k=>c.node_context?.[k]===node[k]),'configuration owner differs');
 need(saved?.status==='verified'&&saved.value?.settings_applied===true&&saved.value.mode==='done'&&['document_id','workflow_id','node_id'].every(k=>saved.value.node_context?.[k]===node[k]),'settings were not committed to this node');
 if(['Только новые','Все'].includes(c.auto_detect)){
  const read=receipt('read'),executed=receipt('execute'),output=read.value.ports?.[0];
  need(mapped.value.deferred_schema===true&&mapped.value.settings_applied===false&&owner(mapped.value.node_context)
   &&finished.value.settings_applied===true&&finished.value.mode==='execute'&&owner(finished.value.node_context)
   &&executed.value.owner_verified===true&&output?.fresh===true&&output.port===0
   &&output.execution_id===executed.value.execution_id&&read.value.execution_id===output.execution_id,'dynamic Excel execution or deferred mapping differs');
  verifyExcelDetectedSchema(c,output.schema);
  const {binding_field,...source}=c.source;
  return {kind:'excel_import',scope:'observed_before_verified_finish',node,values_are:'observed_ui_values',source,
   auto_detect:c.auto_detect,columns:c.columns,receipt_ids:[configured,saved,mapped,finished,executed,read].map(p=>p.receipt_id),
   dynamic_schema:{scope:'observed_after_verified_execute',execution_id:output.execution_id,fields:output.schema.map((f,index)=>({index,name:f.name,label:f.label,type:f.type,...(f.data_kind?{data_kind:f.data_kind}:{})}))},
   package_persistence_verified:false};
 }
 const m=mapped.value.native_mapping,preserved=finished.value.schema_after;
 need(m?.verified===true&&m.inventory_complete===true&&m.source_identity_verified===true
  &&m.mapping_wizard==='DataSetOutputSocketWizard'&&owner(m.node_context)
  &&m.node_context.output_port?.direction==='output'&&m.node_context.output_port.port===0
  &&mapped.value.source_identity_verified===true&&typeof m.autosync==='boolean'
  &&Array.isArray(m.source_fields)&&Array.isArray(m.target_fields)&&Array.isArray(c.columns)
  &&m.source_fields.length===c.columns.filter(f=>f.used).length&&(preserved||m.target_fields.length===c.columns.length),'output mapping owner or inventory differs');
 need(mapped.value.finish?.verified===true&&mapped.value.finish.cleanup_complete===true
  &&mapped.value.finish.settings_applied===true&&mapped.value.finish.mode==='done'&&owner(mapped.value.finish.node_context)
  &&finished.value.settings_applied===true&&['done','execute'].includes(finished.value.mode)&&owner(finished.value.node_context),'output mapping was not committed to this node');
 const linked=new Set(),fields=m.target_fields.map((f,index)=>{
  const source=f.source;
  need(f.index===index&&(preserved?typeof f.excluded==='boolean':f.excluded===false)&&f.inherited===false&&source&&typeof source.record_id==='string'
   &&!linked.has(source.record_id)&&m.source_fields.filter(s=>JSON.stringify(s)===JSON.stringify(source)).length===1
   &&['name','label','type','data_kind'].every(k=>typeof f[k]==='string'&&f[k]===(preserved?.mapping.target_fields[index]??c.columns[index])[k])
   &&typeof source.name==='string','output mapping fields or sources differ');
  linked.add(source.record_id);
  return {index,name:f.name,label:f.label,type:f.type,data_kind:f.data_kind,excluded:f.excluded,source_name:source.name};
 });
 need(linked.size===m.source_fields.length,'output source coverage differs');
 // The bound W1 caption is reported only by configuration.bindings.
 const {binding_field,...source}=c.source;
 return {kind:'excel_import',scope:'observed_before_verified_finish',node,values_are:'observed_ui_values',source,auto_detect:c.auto_detect,columns:c.columns,
  receipt_ids:[configured,saved,mapped,finished].map(p=>p.receipt_id),output_mapping:{port:0,autosync:m.autosync,fields},package_persistence_verified:false};
}

// Native detection belongs only to Excel. Existing definitions are positional
// for «Только новые»; «Все» must agree with the freshly observed wizard schema.
export function verifyExcelDetectedSchema(configuration,schema){
 const fields=configuration.columns.filter(f=>f.used),all=configuration.auto_detect==='Все';
 need(['Только новые','Все'].includes(configuration.auto_detect)&&schema?.length>=1&&schema.length<=64
  &&new Set(schema.map(f=>f.name)).size===schema.length
  &&schema.every((f,i)=>f.index===i&&typeof f.name==='string'&&f.name.length>0&&typeof f.label==='string'
   &&['integer','real','string','datetime','boolean'].includes(f.type)),
  'LOGINOM_IMPORT_SCHEMA_CHANGED: invalid detected Excel fields');
 need((all?schema.length===fields.length:schema.length>=fields.length)
  &&fields.every((f,i)=>['name','label','type'].every(k=>schema[i]?.[k]===f[k])
   &&(schema[i]?.data_kind===undefined||schema[i].data_kind===f.data_kind)),
  'LOGINOM_IMPORT_SCHEMA_CHANGED: detected Excel policy changed retained definitions');
 return true;
}

// The selected worksheet and its row policies are backend scan facts.
export function verifyExcelFullCount(profileId,receipt,source,configuration,output,execution){
 // Without a receipt the common check names the reason; there is no sheet policy to compare.
 if(!receipt)return verifyFullImportCount(profileId,receipt,source,output,execution);
 const policy=receipt.xlsx;
 const c=configuration.source;
 const selected=policy&&(c.sheet_method==='По имени'?c.sheet===policy.sheet_name:c.sheet_method==='По номеру'&&Number(c.sheet)===policy.sheet_index);
 if(!selected||policy.header_rows!==c.header_rows||policy.blank_rows!=='import'||c.blank_rows!=='Импортировать'||!c.whole_sheet)
  return {status:'not_verified',message:'N не сверено',reason:'Exact XLSX sheet/header/blank-row policy does not match the committed import',profile_id:profileId,actual_records:output.row_count};
 return verifyFullImportCount(profileId,receipt,source,output,execution);
}
export function excelSchemaSnapshot(configuration,mapping){
 need(configuration?.verified&&configuration.auto_detect==='Нет'&&configuration.columns?.length>0
  &&configuration.columns.length<=64&&mapping?.verified&&mapping.inventory_complete&&mapping.source_identity_verified,
  'LOGINOM_IMPORT_SCHEMA_CHANGED: complete Excel definitions and mapping required');
 const field=f=>Object.fromEntries(['field_id','index','name','label','type','data_kind','used','excluded','inherited'].filter(k=>Object.hasOwn(f,k)).map(k=>[k,f[k]]));
 return {auto_detect:configuration.auto_detect,header_rows:configuration.source.header_rows,whole_sheet:configuration.source.whole_sheet,
  blank_rows:configuration.source.blank_rows,columns:configuration.columns,
  mapping:{autosync:mapping.autosync,source_fields:mapping.source_fields.map(field),target_fields:mapping.target_fields.map(f=>({...field(f),source:field(f.source??{})}))}};
}
export const excelBindingSchema=structuredClone(importBindingSchema);
excelBindingSchema.items.properties.parameter={const:'/excel/source_path'};
// W1 filename field in the shape of the Import binding inventory; Cancel only.
export async function readExcelBindingField(channel){
 await openPreparedWizard(channel);let r;
 try{r=await channel.readExcelImportSource();}
 finally{const closed=await closePreparedWizard(channel);if(closed.verified!==true||closed.cleanup_complete!==true)throw Error('BINDING_SOURCE_UNVERIFIED: /excel/source_path');}
 return {wizard:{import_source:{fields:{source_path:r.configuration?.source?.binding_field??{status:'observed',variable_mode:false}}}},prepared_node_context:r.node_context};
}
export const excelBindingHooks={readField:readExcelBindingField,parameter:'/excel/source_path',validate:path=>{if(!validExcelPath(path))throw Error('BINDING_VALUE_INVALID');}};
// D72: a package opened again shows an unexecuted Import without its source fields, and waiting never adds them. Run the
// saved configuration once, as the tabular input materialization does, then read the same mapping again.
export async function readSwitchMapping(channel,node,{record,close=closePreparedWizard,createDriver=createNodeExecutionProcedure,finishGraph=finishConfiguredGraph}){
 const observe=(ready,options={})=>channel.observe({condition:'owned Excel output mapping',readMappings:true,ready,...options}).then(s=>s.node_mapping);
 const complete=s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true;
 await channel.openOutputPort(0);
 let mapping;
 try{mapping=await observe(complete,{timeoutMs:3000});}
 catch(error){
  if(!(error instanceof NodeReadinessTimeout))throw error;
  mapping=await observe(s=>complete(s)||s.wizard?.stage==='output_mapping'&&configuredPending(s.node_mapping));
 }
 if(mapping.verified!==true){
  const closed=await close(channel);
  need(closed?.verified===true&&closed.settings_applied===false&&closed.draft_discarded===true,'the untouched output draft was not discarded');
  const driver=createDriver(channel,node);await driver.prepare();
  const launched=await finishGraph(channel,driver,'execute',node),execution=await driver.waitCompleted();
  need(execution?.verified===true&&execution.owner_verified===true&&execution.status==='completed',
   'the saved sample Import did not run before the switch ('+(execution?.error?.message??execution?.status??'unknown')+'); its settings are unchanged. Make its current file available, or set the full file with explicit columns instead of source_switch');
  await record({phase:'excel_import_materialized',node,reason:'mapping_source_pending',execution_id:launched.execution_id});
  await channel.openOutputPort(0);mapping=await observe(complete);
 }
 await close(channel);
 return mapping;
}
// The run of the saved sample can never stand for the run of the full file.
export const requireOtherExecution=(savedRun,execution)=>need(savedRun===undefined||execution?.execution_id!==savedRun,
 'the full file did not start its own execution; the last one belongs to the saved sample');
export function createExcelImportNodeSupport(config){
 const implementation={type:'imports.excel',mode:'xlsx',revision:'excel-import-v1',parameterSchema:excelParametersSchema,bindingSchema:excelBindingSchema,validate:validateExcelParameters,readback:excelReadback,
  configurationObservation:{condition:'owned Excel source wizard',ready:s=>s.wizard?.status==='observed'&&s.prepared_node_context?.surface==='wizard'},
  configureInputs:async()=>verified({not_applicable:true}),
 };
 const nodeApplyHandlers=createTabularTransformNodeSupport(config,implementation).nodeApplyHandlers;
 // SAME bound node re-executes its saved file pointer through the read path.
 nodeApplyHandlers.get('imports.excel').unchangedExecution=isUnchangedExcelImportExecution;
 return {nodeApplyHandlers,nodeApplyDriverFactory:options=>{
  const {operation,execute,onRecord,receiptOptions}=options;
  const request=operation.nodeApply?.request??operation.parameters,switching=request?.parameters?.source_switch,bound=!!operation.parameters?.bindings?.length;
  let channel,sourceReceipt,saveReceipt,beforeConfiguration,beforeMapping,schemaBefore,schemaAfter,committedConfiguration,detectedConfiguration,executionProof,savedRun;
  const policyPatch=request?.target?.kind==='existing'&&request.parameters.excel?.auto_detect!==undefined
   &&request.parameters.excel.columns===undefined&&request.parameters.excel.header_rows===undefined;
  const mapping=async()=> (await channel.observe({condition:'owned Excel output mapping',readMappings:true,
   ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true})).node_mapping;
  const configure=async(excel,flags={})=>{
   const step=operation.nodeStepSequence=(operation.nodeStepSequence??0)+1,id=operation.id+':n'+step,key='node.excel.configure.internal';
   const ctx={document_id:request.document_id,workflow_ref:request.workflow_ref,node:operation.nodeApply.node,deadline:operation.deadline};
   const action={verb:'excel_configure',excel,...flags},signature=createHash('sha256').update(JSON.stringify([id,action,ctx])).digest('hex');
   const entry=(phase,value)=>onRecord({operation_id:operation.id,action_key:'node.apply',action_revision:'1.0.0',phase,internal_provenance:'client_node_procedure_v1',step,internal_operation_id:id,...value});
   const prepared=await entry('node_step_prepared',{action,signature});
   need(prepared?.signature===signature&&JSON.stringify(prepared.action)===JSON.stringify(action),'step was not durably prepared');
   const code=makeExcelConfigureCode({...ctx,excel,...flags,origin:config.targetOrigin,build:config.targetBuild});
   const envelope=`async page=>{const r=await (${code})(page);return {status:r.verified?'SUCCEEDED':r.effect_possible?'AMBIGUOUS':'NOT_APPLIED',action_key:${JSON.stringify(key)},action_revision:'1',operation_id:${JSON.stringify(id)},phase:'configure',effect_possible:r.effect_possible,cleanup_complete:r.cleanup_complete,output:r,error:r.error?{code:'EXCEL_CONFIGURATION_UNCONFIRMED',message:r.error}:null,trace:[]}}`;
   let result;
   try{result=await execute(withBrowserReceipt(`(${envelope})(page)`,{...receiptOptions(id,key,signature),operation_id:id}),{timeout:Math.max(5000,ctx.deadline-Date.now()+5000)});}
   catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}
   need(result.operation_id===id&&result.action_key===key,'step receipt differs');
   operation.cleanupConfirmed=result.cleanup_complete===true;operation.nodeEffectPossible ||= result.effect_possible===true;
   const completed=await entry('node_step_completed',{outcome:result});need(JSON.stringify(completed?.outcome)===JSON.stringify(result),'outcome was not durably preserved');
   need(result.status==='SUCCEEDED'&&operation.cleanupConfirmed&&result.output?.verified===true,result.error?.message??'configuration did not complete');
   return result.output;
  };
  const refuse=async(error,phase)=>{
   // D24: names that differ from the requested source_name headers are a
   // correctable request. Discard the draft (sheet/header edits) and report
   // the observed native names instead of leaving an unconfirmed step.
   if(phase==='configure'&&/source column names differ; use exact source_name headers/.test(String(error.message))&&!operation.transportUncertain){
    const closed=await closePreparedWizard(channel);
    error.nodePhaseRefusal={phase,status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,execution_started:false,
     verification:'excel_import_source_names_refused',proof:{closed}};
    throw error;
   }
   // D29: the wizard did not react to a gesture within its bound. Discard the draft and leave the
   // SAME node for a repeat instead of an unconfirmed step that only recovery could settle.
   if(phase==='configure'&&/LOGINOM_EXCEL_UI_UNRESPONSIVE: /.test(String(error.message))&&!operation.transportUncertain){
    const closed=await closePreparedWizard(channel);
    error.nodePhaseRefusal={phase,status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,execution_started:false,
     verification:'excel_import_wizard_unresponsive',proof:{closed}};
    throw error;
   }
   if(String(error.message).includes('LOGINOM_IMPORT_SCHEMA_CHANGED:')&&!operation.transportUncertain){
    const closed=await closePreparedWizard(channel);
    error.nodePhaseRefusal={phase,status:'FAILED',effect_possible:true,cleanup_complete:true,execution_started:false,
     verification:'excel_import_source_switch_schema_refused',proof:{closed}};
   }
   throw error;
  };
  const drivers=createTabularTransformNodeSupport(config,{...implementation,
   ...(bound?{
    async beforeOpen(c){channel=c;
     const mapped=await channel.readVariablePortMapping({direction:'input',kind:'variables',port:0});
     need(mapped.verified===true&&mapped.independent_readback===true&&mapped.cleanup_complete===true,'LOGINOM_BINDING_SOURCE_UNVERIFIED: variables input 0');
     operation.importBinding.mapping=mapped.mapping;
    },
   }:{}),
   ...(switching?{
    // Before the open phase, which takes the baseline of earlier executions: otherwise the run of the saved sample could
    // pass for the full run.
    async configureInputs(c,mappings,ctx){channel=c;
     const graph=await channel.observe({condition:'select owned Import before reading its output mapping',ready:s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'});
     await selectPreparedGraphNode(channel,graph,'select owned Import before its output mapping',{refreshReplacedBody:true});
     beforeMapping=await readSwitchMapping(channel,ctx.node,{record:async e=>{savedRun=e.execution_id;return onRecord({operation_id:operation.id,action_key:'node.apply',...e});}});
     return verified({not_applicable:true,effect_possible:savedRun!==undefined,...(savedRun!==undefined?{import_materialized:true}:{})});
    },
    async afterOpen(c){channel=c;beforeConfiguration=(await configure({}, {inspect:true})).configuration;
     schemaBefore=excelSchemaSnapshot(beforeConfiguration,beforeMapping);await closePreparedWizard(channel);await openPreparedWizard(channel);},
   }:{}),
   async configure(c,p){channel=c;try{
    let binding;
    if(bound){const b=operation.importBinding,f=b.mapping.fields.filter(f=>f.name===b.name);
     need(f.length===1&&b.mapping.fields.filter(x=>x.label===f[0].label).length===1
      &&resolveImportBindingValue(b.proof,b.name,b.mapping,undefined,excelBindingHooks.validate).value===b.value,'LOGINOM_BINDING_SOURCE_UNVERIFIED: mapped filename variable changed');
     binding={label:f[0].label,value:b.value};}
    const result=await configure(bound?{...p.excel,source_path:binding.value}:p.excel,switching||policyPatch?{preserve:true}
     :{...(bound?{binding}:{}),...(request.target.kind==='existing'?{existing:true}:{})});
    detectedConfiguration=result.configuration;
    if(switching)verifyImportSchema(schemaBefore,excelSchemaSnapshot(result.configuration,beforeMapping));
    return result;
   }catch(error){return refuse(error,'configure');}},
   async configureOutput(c,configured){channel=c;const native=await mapping();
    if(switching){try{verifyImportSchema(schemaBefore,excelSchemaSnapshot(configured,native));}catch(error){return refuse(error,'output_mapping');}}
    else{
     resolveConfiguredOutputMapping({direction:'output',port:0},configured.columns,native);
     need(native.target_fields.length===configured.columns.length&&native.target_fields.every((f,i)=>!f.excluded&&f.source
      &&['name','label','type','data_kind'].every(k=>f[k]===configured.columns[i][k])),'output mapping differs from explicit Excel fields');
    }
    return verified({native_mapping:native,source_identity_verified:true});
   },
  }).nodeApplyDriverFactory(options);
  return {...drivers,
   async mapPorts(mappings,ctx){
    if(ctx.receipt_id===operation.id+':output_mapping'&&['Только новые','Все'].includes(detectedConfiguration?.auto_detect)){
     need(mappings.length===0,'dynamic Excel output cannot be remapped');
     return verified({deferred_schema:true,node_context:{...ctx.node,verified:true},settings_applied:false});
    }
    return drivers.mapPorts(mappings,ctx);
   },
   async waitExecution(ctx){executionProof=await drivers.waitExecution(ctx);requireOtherExecution(savedRun,executionProof);return executionProof;},
   ...(bound?{async beforeTarget(ctx){
    operation.importBinding=await prepareImportBinding(options,ctx,config,{expectedPath:sourceReceipt.source.destination,...excelBindingHooks});
    return verified();
   }}:{}),
   async verifySource(p){
    // A list or mask has one verified ref per file, checked like imports.text.
    const list=p.source.kind==='verified_sources',storage=p.source.kind==='storage'?await options.resolveStorageSource?.(p.source.server_source_ref)
     :list?await Promise.all(p.source.sources.map(s=>s.kind==='storage'?options.resolveStorageSource?.(s.server_source_ref):undefined)):undefined;
    const declared=list?(p.excel.source_paths?{source_paths:p.excel.source_paths}:{source_mask:p.excel.source_mask}):{source_path:bound?storage?.destination:p.excel.source_path};
    sourceReceipt=verifyTextImportSource({source:p.source,settings:{source:declared}},p.source.kind==='storage'?[]:options.verifiedUploads(),p.source.kind==='storage'?undefined:options.uploadHistory?.(),storage);
    if(switching){need(typeof options.verifySourceSwitchSave==='function','Full source switch requires a verified package save');saveReceipt=options.verifySourceSwitchSave(switching.save_operation_id);}
    return sourceReceipt;
   },
   async finishGraph(mode,ctx){
    if(bound){
     operation.importBinding.graph=await operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
     operation.importBindingInventory=await readImportBindings(channel,operation.importBinding);
    }
    if(switching){
     await openPreparedWizard(channel);
     const committed=committedConfiguration=(await configure({}, {inspect:true})).configuration;
     need(committed.source.source_path===sourceReceipt.source.destination,'LOGINOM_FILE_CHANGED: committed full source differs');
     if(request.parameters.excel.sheet_name!==undefined)need(committed.source.sheet_method==='По имени'&&committed.source.sheet===request.parameters.excel.sheet_name,'LOGINOM_FILE_CHANGED: committed worksheet differs');
     await closePreparedWizard(channel);await channel.openOutputPort(0);
     schemaAfter=excelSchemaSnapshot(committed,await mapping());
     try{verifyImportSchema(schemaBefore,schemaAfter);}catch(error){return refuse(error,'finish');}
     await closePreparedWizard(channel);
    }
    const result=await drivers.finishGraph(mode,ctx);
    return {...result,...(switching?{reopen_performed:true,schema_before:schemaBefore,schema_after:schemaAfter}:bound?{reopen_performed:true}:{})};
   },
   async readOutput(read,ctx){
    if(['Только новые','Все'].includes(detectedConfiguration?.auto_detect)){
     need(executionProof?.verified&&executionProof.owner_verified&&executionProof.execution_id===ctx.execution.execution_id,
      'owned Excel execution proof required');
     const {output}=await channel.readOutputPort({port:0,execution:executionProof,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
     verifyExcelDetectedSchema(detectedConfiguration,output.schema);
     const retained=detectedConfiguration.columns.filter(f=>f.used);
     output.schema=output.schema.map((f,i)=>({...f,...(retained[i]?{data_kind:retained[i].data_kind}:{})}));
     return verified({effect_possible:true,status:output.sample_complete?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports:[output]});
    }
    const result=await drivers.readOutput(read,ctx);
    if(switching){const output=result.ports[0];
     try{output.full_import_verification={...verifyExcelFullCount(switching.profile_id,options.scanReceipt,sourceReceipt.source,
      committedConfiguration,output,
      operation.nodeApply.phases.find(p=>p.phase==='execute')?.value),source:sourceReceipt.source,saved_before_switch:saveReceipt,schema_before:schemaBefore,schema_after:schemaAfter};}
     catch(error){error.nodePhaseRefusal={phase:'read',status:'FAILED',effect_possible:true,cleanup_complete:true,verification:'excel_import_full_count_refused',
      execution_id:ctx.execution.execution_id,expected_records:options.scanReceipt?.records,actual_records:output.row_count,port:output.port,freshness_basis:output.freshness_basis};throw error;}
    }
    return result;
   },
  };
 }};
}

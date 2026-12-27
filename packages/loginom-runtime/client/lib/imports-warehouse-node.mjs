import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {runRestStep} from './rest-step.mjs';
import {makeWarehouseConnectionCode,makeWarehouseLinkCode,WAREHOUSE_REFERENCE_ICON} from './imports-warehouse-connection.mjs';
import {makeWarehouseConfigureCode} from './imports-warehouse-procedure.mjs';
import {unchangedWarehouseExecution,validateWarehouseImportParameters,warehouseImportParametersSchema} from './imports-warehouse-parameters.mjs';
import {warehouseImportReadback} from './imports-warehouse-readback.mjs';

const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
const connectionCode=({targetPathname})=>task=>makeWarehouseConnectionCode({...task,pathname:targetPathname});

export function createWarehouseImportNodeSupport(config){
 const definition={type:'imports.warehouse',modes:['process','dimension'],revision:'warehouse-import-firebird-v1',
  parameterSchema:warehouseImportParametersSchema,validate:validateWarehouseImportParameters,readback:warehouseImportReadback,
  configurationObservation:{condition:'owned warehouse import wizard',
   ready:s=>s.wizard?.status==='observed'&&s.prepared_node_context?.surface==='wizard'},
  executionBaselineAfterConfigure:()=>true,
  refreshGraphBodyAfterPortCommit:true,
  configureAllOutputs:async(_channel,configured)=>verified({inline_mapping:configured.output_mapping}),
  readOutputs:async(channel,read,ctx,outputs)=>{
   const {output}=await channel.readOutputPort({port:0,execution:ctx.portExecution,sampleRows:read.sample_rows,
    requireExactNumbers:read.require_exact_numbers});
   const expected=outputs.inline_mapping.fields;
   if(output.schema.length!==expected.length||!output.schema.every((field,index)=>
    ['name','label','type'].every(key=>field[key]===expected[index][key])))
    throw Error('Warehouse import: fresh output schema differs from the verified mapping');
   return verified({effect_possible:true,status:output.sample_complete?'complete':'partial',
    execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports:[output]});
  },
 };
 const {nodeApplyHandlers}=createTabularTransformNodeSupport(config,definition);
 nodeApplyHandlers.get(definition.type).unchangedExecution=unchangedWarehouseExecution;
 const verifyConnection=(options,ctx)=>{
  const request=options.operation.parameters, settings=request.parameters.warehouse??{};
  return runRestStep(options,ctx,'connection',connectionCode(options),{
   ...(settings.connection_id===undefined?{}:{requested_connection_id:settings.connection_id}),
   close:request.finish==='close',...(request.target.kind==='existing'?{existing_target:request.target.ref}:{}),
  },config);
 };
 return {nodeApplyHandlers,verifyConnection,nodeApplyDriverFactory:options=>{
  const {operation}=options, request=operation.parameters;
  let connection,linkEffect=false;
  const graph=ctx=>operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
  return createTabularTransformNodeSupport(config,{...definition,
   preflight:async(_,ctx)=>{
    const result=await verifyConnection(options,ctx);
    connection=result.connection;
    return result;
   },
   configureInputs:async()=>verified({not_applicable:true,effect_possible:linkEffect,connection}),
   beforeInput:async(_,ctx)=>{
    const ref=await runRestStep(options,ctx,'warehouse_reference',connectionCode(options),{connection_id:connection.connection_id},config);
    connection={...connection,reference_node_id:ref.reference_node_id};
    const before=await graph(ctx);
    const source=before.nodes?.find(node=>node.ref.node_id===ref.reference_node_id);
    if(!before.complete||source?.type!==WAREHOUSE_REFERENCE_ICON)throw Error('Warehouse import: native reference is unavailable');
    const link=await runRestStep(options,ctx,'warehouse_link',makeWarehouseLinkCode,{
     dom_epoch:before.dom_epoch,reference_node_id:ref.reference_node_id,
    },config);
    linkEffect=ref.effect_possible||link.effect_possible;
    const after=await graph(ctx);
    const incoming=after.rest_connection_links?.filter(edge=>edge.target===ctx.node.node_id&&edge.input==='connection:0')??[];
    if(!after.complete||incoming.length!==1||incoming[0].source!==ref.reference_node_id)
     throw Error('Warehouse import: linked warehouse reference could not be verified');
   },
   configure:async(channel,p)=>{
    const ctx={document_id:request.document_id,workflow_ref:request.workflow_ref,node:operation.nodeApply.node,deadline:operation.deadline};
    try{
     const {object_id,fields,output_columns}=p.warehouse;
     const result=await runRestStep(options,ctx,'warehouse_configure',makeWarehouseConfigureCode,{
      existing:request.target.kind==='existing',mode:request.mode,settings:{object_id,fields,...(output_columns?{output_columns}:{})},
     },config);
     return {...result,configuration:{...result.configuration,connection}};
    }catch(error){
     if(!operation.transportUncertain) {
      const closed=await closePreparedWizard(channel).catch(()=>null);
      if(closed?.verified){
       operation.cleanupConfirmed=true;
       error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,
        settings_unchanged:true,execution_started:false,verification:'warehouse_import_draft_discarded',proof:{closed}};
      }
     }
     throw error;
    }
   },
  }).nodeApplyDriverFactory(options);
 }};
}

import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {withBrowserReceipt} from './executor.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {inspectXmlWizard,xmlWizardCode} from './imports-xml-procedure.mjs';
import {xmlImportReadback} from './imports-xml-readback.mjs';
import {proveXmlXsdLink} from './imports-xml-xsd.mjs';
import {storagePath} from './storage-policy.mjs';
import {verifiedLocalDelivery,verifyUploadLineage} from './upload-lineage.mjs';
import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {validateXmlImportParameters,xmlImportParametersSchema} from './imports-xml-parameters.mjs';

const need=(ok,message)=>{if(!ok)throw Error(String(message).startsWith('XML import: ')?message:'XML import: '+message);};
const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});

function delivery(request,history,documentId,extension) {
 const matches=history?.records?.filter(r=>r.operation_id===request.upload_operation_id);
 const record=matches?.[0],artifact=record?.artifact;
 need(matches?.length===1&&record.document_id===documentId&&artifact?.artifact_id===request.artifact_id
  &&artifact.upload?.grant_id&&record.grant_id===artifact.upload.grant_id
  &&(record.outcome?.output?.upload_grant_id??record.grant_id)===artifact.upload.grant_id
  &&record.outcome.output.server_copy_verification?.bytes_verified===true,
  'completed exact '+extension+' delivery with its grant in this document required');
 const proof=verifiedLocalDelivery(artifact,record.outcome);
 need(proof.destination===artifact.upload.destination&&proof.destination===record.destination
  &&proof.bytes>0&&storagePath(proof.destination).toLowerCase().endsWith('.'+extension)
  &&(request.bytes===undefined||request.bytes===proof.bytes)&&(request.sha256===undefined||request.sha256===proof.sha256),
  'delivery path, format or digest differs');
 return {...proof,upload_operation_id:record.operation_id,
  lineage:verifyUploadLineage({...proof,upload_operation_id:record.operation_id},history)};
}

export function createXmlImportNodeSupport(config) {
 const definition={
  type:'imports.xml',mode:'xsd',revision:'xml-import-v1',parameterSchema:xmlImportParametersSchema,
  validate:validateXmlImportParameters,readback:xmlImportReadback,
  configureInputs:async()=>verified({not_applicable:true}),
  configurationObservation:{condition:'owned XML source page',ready:s=>s.wizard?.stage==='xml_import_source'},
  executionBaselineAfterConfigure:()=>true,
 };
 return {
  nodeApplyHandlers:createTabularTransformNodeSupport(config,definition).nodeApplyHandlers,
  nodeApplyDriverFactory(options) {
   const {operation,execute,receiptOptions,onRecord}=options,request=operation.parameters;
   let sources,edge,outputNames;
   const checkEdge=async (ctx,preflight)=>{
    const xsd=request.parameters.xml_import.xsd, card=options.xmlXsdCardRead(xsd);
    need(card?.path&&card.path===sources?.xsd_source.destination,'current XSD card and exact delivery required');
    const current=await proveXmlXsdLink(options,ctx,xsd,{...preflight,card});
    need(!edge||isDeepStrictEqual(current,edge),'XSD edge identity changed');
    edge=current;
   };
   const step=async(stage,args)=>{
    const node=operation.nodeApply.node;
    const task={binding:{document_id:node.document_id,workflow_ref:request.workflow_ref,node},
     origin:config.targetOrigin,build:config.targetBuild,deadline:operation.deadline,stage,...args};
    const n=operation.nodeStepSequence=(operation.nodeStepSequence??0)+1;
    const id=operation.id+':n'+n,key='node.xml_import.'+stage+'.internal';
    const signature=createHash('sha256').update(JSON.stringify(task)).digest('hex');
    const entry=(phase,value)=>onRecord({operation_id:operation.id,action_key:'node.apply',action_revision:request.contract_revision,
     phase,internal_provenance:'client_node_procedure_v1',step:n,internal_operation_id:id,...value});
    const action=args.inspect===undefined?{verb:'xml_import_'+stage}:{verb:'xml_import_'+stage,inspect:args.inspect};
    const prepared=await entry('node_step_prepared',{action,signature});
    need(prepared?.signature===signature&&JSON.stringify(prepared.action)===JSON.stringify(action),'wizard step lacks durable preparation');
    const code=xmlWizardCode(task);
    const envelope=`async page=>{const r=await (${code})(page);return {
     status:r.verified?'SUCCEEDED':r.effect_possible?'FAILED':'NOT_APPLIED',action_key:${JSON.stringify(key)},
     action_revision:'1',operation_id:${JSON.stringify(id)},phase:${JSON.stringify(stage)},effect_possible:r.effect_possible,
     cleanup_complete:r.cleanup_complete,output:r,error:r.error?{code:'XML_WIZARD_REFUSED',message:r.error}:null,trace:[]};}`;
    let result;
    try {
     result=await execute(withBrowserReceipt('('+envelope+')(page)',{...receiptOptions(id,key,signature),operation_id:id}),
      {timeout:Math.max(1,task.deadline-Date.now()+5000)});
    }catch(error){
     operation.transportUncertain=true;
     operation.cleanupConfirmed=false;
     throw error;
    }
    need(result.operation_id===id&&result.action_key===key,'wizard step receipt identity differs');
    operation.cleanupConfirmed=result.cleanup_complete===true;
    operation.nodeEffectPossible ||= result.effect_possible===true;
    const completed=await entry('node_step_completed',{outcome:result});
    need(JSON.stringify(completed?.outcome)===JSON.stringify(result),'wizard step lacks durable result');
    need(result.status==='SUCCEEDED'&&result.output?.verified===true,result.error?.message??'wizard step refused');
    return result.output.value;
   };
   const drivers=createTabularTransformNodeSupport(config,{...definition,
    beforeOpen:async()=>checkEdge({deadline:operation.deadline}),
    async configure(channel,{xml_import:{xsd,...settings}}) {
     const seen=await inspectXmlWizard(channel,step,settings,{sourcePath:sources.source.destination});
     return verified({effect_possible:true,configuration:{...sources,settings:seen.settings,xsd_connection_link:edge}});
    },
    async afterDone(channel,_request,configured,{ctx}) {
     await checkEdge(ctx);
     await openPreparedWizard(channel);
     const seen=await inspectXmlWizard(channel,step,configured.settings,{inspect:true,sourcePath:sources.source.destination});
     const closed=await closePreparedWizard(channel);
     need(closed.cleanup_complete===true&&closed.draft_discarded===true,'reopened XML wizard was not discarded');
     return {reopen_verified:true,settings:seen.settings};
    },
    async configureOutput(channel,configuration) {
     const {node_mapping:mapping}=await channel.observe({
      condition:'complete XML output 0 mapping',
      readMappings:true,ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.verified===true,
     });
     const count=configuration.settings.fields.length;
     need(mapping.inventory_complete&&mapping.source_identity_verified&&mapping.source_fields.length===count&&mapping.target_fields.length===count
      &&mapping.target_fields.every((f,i)=>f.index===i&&!f.excluded&&f.source
       &&isDeepStrictEqual(f.source,mapping.source_fields[i])),'native table mapping differs from the selected XML leaves');
     outputNames=mapping.target_fields.map(f=>f.name);
     return verified({native_mapping:mapping,source_identity_verified:true});
    },
    beforeGraphExecute:async(_options,ctx)=>{
     await verifySource(request.parameters);
     await checkEdge(ctx);
     await options.verifyXmlServerBytes(request.parameters,ctx);
    },
   }).nodeApplyDriverFactory(options);
   async function verifySource(parameters) {
    try {
     const xsd=parameters.xml_import.xsd,history=options.uploadHistory();
     const source=delivery(parameters.source,history,request.document_id,'xml');
     const xsd_source=delivery(xsd.source,history,request.document_id,'xsd');
     const card=options.xmlXsdCardRead?.(xsd);
     need(card?.path===xsd_source.destination,'read the exact inactive XSD card before activation and confirm its single delivered file');
     const publicFile=({destination,bytes,sha256,verification_id})=>({destination,bytes,sha256,verification_id});
     sources={source:publicFile(source),xsd_source:publicFile(xsd_source),connection_id:xsd.connection_id};
     return verified(sources);
    }catch(error){
     error.nodePhaseRefusal={phase:'source',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};
     throw error;
    }
   }
   return {...drivers,verifySource,async readOutput(read,ctx) {
    const result=await drivers.readOutput(read,ctx);
    need(isDeepStrictEqual(result.ports[0]?.schema.map(f=>f.name),outputNames),'executed XML column order differs from the native mapping');
    return result;
   },async beforeTarget(ctx) {
    await checkEdge(ctx,{targetPreflight:true});
    await options.verifyXmlServerBytes(request.parameters,ctx);
    return verified({});
   }};
  },
 };
}

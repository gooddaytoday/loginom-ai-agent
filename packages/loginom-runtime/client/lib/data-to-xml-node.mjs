import {isDeepStrictEqual} from 'node:util';
import {dataToXmlParametersSchema} from './node-api.mjs';
import {dataToXmlType,validateDataToXmlParameters} from './data-to-xml-parameters.mjs';
import {dataToXmlContextCode} from './data-to-xml-context.mjs';
import {configureDataToXml} from './data-to-xml-procedure.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {releasePendingNode,NODE_RELEASE_BUDGET_MS} from './node-pending-release.mjs';
import {bindDataToXmlTarget} from './data-to-xml-target.mjs';
import {createNodeReadDrivers} from './node-read-driver.mjs';

const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
const need=(ok,message)=>{if(!ok)throw Error('DataToXml: '+message);};
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export function createDataToXmlNodeSupport({targetOrigin,targetBuild}){
 return {nodeApplyHandlers:new Map([[dataToXmlType,{
  revision:'data-to-xml-xsd-1',modes:['xsd'],parameter_schema:dataToXmlParametersSchema,
  validate:validateDataToXmlParameters,configure:(ctx,p,drivers)=>drivers.configure(ctx,p),
  configurationReadback({node,phases}){
   const finish=phases.find(p=>p.phase==='finish');
   const {xml_configuration,xsd_connection_link,settings_applied}=finish.value;
   need(xml_configuration&&xsd_connection_link,'verified XML settings and XSD edge required');
   return {kind:'data_to_xml',scope:settings_applied?'observed_after_verified_finish':'observed_without_commit',node,
    ...xml_configuration,xsd_connection_link,receipt_ids:[finish.receipt_id],package_persistence_verified:false};
  },
 }]]),nodeApplyDriverFactory({operation,execute,onRecord,now,receiptOptions,readReceipt}){
  const request=operation.parameters;
  operation.nodeTargetAdapter=bindDataToXmlTarget(operation.nodeTargetAdapter,request,operation);
  let channel,signal,configuration,previousConfiguration,execution,executionReceipt;
  const enter=ctx=>{
   signal=ctx.signal;
   operation.deadline=ctx.deadline;
   const binding={document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node};
   channel??=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:512,targetOrigin,targetBuild,
    signal:{throwIfAborted:()=>signal?.throwIfAborted(),get aborted(){return signal?.aborted;},get reason(){return signal?.reason;}},
    preparedNodeContext:binding,
    wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
   return s=>execute(dataToXmlContextCode(binding,s.wizard,targetOrigin,targetBuild),{timeout:Math.max(1,ctx.deadline-now())});
  };
  const graph=async (ctx,matchRequested=true)=>{
   const g=await operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
   const incoming=g.links.filter(e=>e.target===ctx.node.node_id&&e.input===0);
   const named=matchRequested?request.inputs[0]:null;
   need(incoming.length===1&&(!named||incoming[0].source===named.source.node_id&&incoming[0].output===named.output),
    'one verified tabular input 0 is required');
   return g;
  };
  const open=async (ctx,matchRequested=true)=>{
   await graph(ctx,matchRequested);
   await openPreparedWizard(channel);
  };
  return {
   verifySource:async()=>verified({source_kind:'upstream_table'}),
   mapPorts:async()=>verified({not_applicable:true}),
   async beforeTarget(ctx){
    if(request.inputs[0]?.replace_existing!==true)return verified();
    const sameNode={...ctx,node:request.target.ref};
    const readNative=enter(sameNode);
    const before=await graph(sameNode,false);
    const incoming=before.links.find(e=>e.target===sameNode.node.node_id&&e.input===0);
    if(incoming.source===request.inputs[0].source.node_id&&incoming.output===request.inputs[0].output)return verified();
    await open(sameNode,false);
    try{previousConfiguration=await configureDataToXml(channel,readNative,{},{inspect:true});}
    finally{if(!operation.transportUncertain&&operation.cleanupConfirmed===true)await closePreparedWizard(channel);}
    const after=await graph(sameNode,false);
    need(same(before.links,after.links),'input graph changed while reading saved XML settings');
    return verified({effect_possible:true,settings_changed:false});
   },
   async openWizard(ctx){
    enter(ctx);
    await open(ctx);
    return verified({effect_possible:true});
   },
   async configure(ctx,p){
    const readNative=enter(ctx);
    try{
     const edits=p.root!==undefined||p.xml_links!==undefined||p.grouping!==undefined;
     configuration=await configureDataToXml(channel,readNative,p,{inspect:!edits});
     if(previousConfiguration){
      if(p.root===undefined)need(same(configuration.root,previousConfiguration.root),'replacing input changed the saved XSD root');
      if(p.xml_links===undefined)need(same(configuration.xml_links,previousConfiguration.xml_links),'replacement input does not preserve XML correspondences');
      if(p.grouping===undefined)need(same(configuration.grouping,previousConfiguration.grouping),'replacement input does not preserve XML grouping');
     }
     return verified({effect_possible:edits});
    }catch(error){
     // A known validation failure can discard this draft. Lost replies and
     // unknown wizard ownership are left for the original operation's recovery.
     if(!operation.transportUncertain&&operation.cleanupConfirmed===true){
      await closePreparedWizard(channel);
      await graph(ctx);
     }
     throw error;
    }
   },
   async finish(mode,ctx){
    const readNative=enter(ctx),p=request.parameters;
    const edits=p.root!==undefined||p.xml_links!==undefined||p.grouping!==undefined;
    if(edits){
     const done=await channel.observe({condition:'owned DataToXml Done',ready:s=>s.wizard?.stage==='done'});
     await channel.perform({condition:'commit DataToXml settings once',initialObservation:done,ready:s=>s.wizard?.stage==='done',
      identity:s=>s.prepared_node_context,resolve:s=>{
       const buttons=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnDone'&&e.allowed_actions.includes('finish_wizard'));
       need(buttons.length===1,'unique Done required');
       return {verb:'finish_wizard',ref:buttons[0].ref};
      }});
     await channel.observe({condition:'committed DataToXml returned to the graph',ready:s=>s.prepared_node_context?.surface==='graph'&&s.wizard?.status==='absent'});
     await open(ctx);
     const persisted=await configureDataToXml(channel,readNative,{},{inspect:true});
     await closePreparedWizard(channel);
     need(same(persisted,configuration),'reopened settings differ from the committed draft');
    }else{
     await closePreparedWizard(channel);
    }
    const current=await graph(ctx);
    const readback={xml_configuration:configuration,xsd_connection_link:current.xsd_connection_link,settings_applied:edits};
    if(mode==='close')return verified({...readback,mode,draft_discarded:true,execution_started:false,execution_id:null});
    if(mode==='execute'){
     execution=createNodeExecutionProcedure(channel,ctx.node);
     await execution.prepare();
    }
    const result=await finishConfiguredGraph(channel,execution,mode,ctx.node);
    return {...result,...readback,effect_possible:result.effect_possible||edits};
   },
   async waitExecution(ctx){
    enter(ctx);
    try{executionReceipt=await execution.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal});}
    catch(error){
     if(!ctx.stopSignal?.aborted||error!==ctx.stopSignal.reason||operation.transportUncertain)throw error;
     executionReceipt=await execution.stop();
    }
    return executionReceipt;
   },
   async readOutput(read,ctx){
    enter(ctx);
    need(executionReceipt?.verified===true&&executionReceipt.owner_verified===true
     &&executionReceipt.execution_id===ctx.execution.execution_id,'owned terminal execution required');
    if(!read.ports.length)return verified({status:'complete',ports:[],execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id});
    await graph(ctx);
    const {output}=await channel.readOutputPort({port:0,execution:executionReceipt,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
    need(output.schema.length===2&&new Set(output.schema.map(c=>c.name)).size===2
     &&output.schema.some(c=>c.name==='XML'&&c.type==='string')
     &&output.schema.some(c=>c.name==='ID'&&(configuration.grouping.mode==='field'||c.type==='integer')),
     'output 0 does not contain the native ID and XML columns');
    need(read.coverage!=='full'||output.sample_complete===true&&output.sample_rows===output.row_count&&!output.limitations?.length,
     'complete XML output exceeds the bounded table reader');
    return verified({effect_possible:true,status:output.sample_complete?'complete':'partial',execution_id:ctx.execution.execution_id,
     evidence_ref:ctx.receipt_id,ports:[output],...(read.coverage==='full'?{xml_full_output:true}:{})});
   },
   releasePendingPhases:['open','configure','finish','read'],
   async releasePending(state,{signal}={}){
    const deadline=now()+NODE_RELEASE_BUDGET_MS;
    enter({signal,deadline,document_id:request.document_id,workflow_ref:request.workflow_ref,node:state.node});
    return releasePendingNode({operation,channel,readReceipt,deadline,now});
   },
   verifyContinuation:async()=>false,
  };
 },nodeReadDriverFactory(options,config){
  const {operation,onRecord}=options,request=operation.parameters;
  operation.nodeTargetAdapter=bindDataToXmlTarget(operation.nodeTargetAdapter,request,operation);
  const observe=ctx=>operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline,ctx.signal);
  let nativeRead;
  const reader=createNodeReadDrivers({...options,async onRecord(event){
   const ack=await onRecord(event);
   // The shared driver aligns schemas for general callers. Compare the
   // original native inventory from the same journalled port read.
   if(event.phase==='node_port_output_read')nativeRead=event.outcome.output;
   return ack;
  }},config);
  return {...reader,
   async beforeTarget(ctx){
    if(request.parameters.execution_policy==='existing')await observe(ctx);
    return await reader.beforeTarget?.(ctx)??verified();
   },
   async readOutput(read,ctx){
    await observe(ctx);
    nativeRead=undefined;
    const result=await reader.readOutput(read,ctx);
    const expected=request.parameters.schemas[0].schema;
    need(nativeRead&&isDeepStrictEqual(nativeRead.schema,expected),'complete DataToXml output schema changed');
    need(result.evidence_ref===operation.id+':read'&&result.evidence_ref===ctx.receipt_id
     &&result.execution_id===ctx.execution.execution_id&&nativeRead.execution_id===result.execution_id
     &&nativeRead.port===0&&nativeRead.fresh===true&&nativeRead.freshness_basis==='completed_execution_port_source',
     'output receipt does not identify this completed execution and port 0');
    need(result.status==='complete'&&nativeRead.sample_complete===true&&nativeRead.sample_rows===nativeRead.row_count
     &&nativeRead.sample?.length===nativeRead.row_count&&nativeRead.sample.every(row=>row.length===expected.length)
     &&!nativeRead.limitations?.length,'complete XML output exceeds the bounded table reader');
    return {...result,xml_full_output:true};
   },
  };
 }};
}

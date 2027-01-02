import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {referenceNodeParametersSchema,unchangedReferenceExecution,validateReferenceNodeParameters} from './control-referencenode-parameters.mjs';
import {makeReferenceGraphCode} from './control-referencenode-procedure.mjs';
import {createNodeReadDrivers} from './node-read-driver.mjs';
import {alignReadSchema,NODE_READ_MODE} from './node-read-contract.mjs';

const type='control.reference_node';
const need=(ok,message)=>{if(!ok)throw Error('Reference Node: '+message);};
const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});
const sameRef=(a,b)=>a&&b&&['document_id','workflow_id','node_id'].every(k=>a[k]===b[k]);
const samePorts=(a,b)=>sameRef(a.source_node,b.source_node)&&a.source_port_guid===b.source_port_guid&&a.reference_port_guid===b.reference_port_guid;

const configurationReadback=({node,phases,operation_id})=>{
 const supported=['configure','node_finish','output_mapping','finish'];
 const receipts=supported.map(phase=>phases.find(p=>p.phase===phase&&p.status==='verified'&&p.receipt_id===operation_id+':'+phase));
 const configured=receipts[0]?.value?.configuration,observed=receipts[2]?.value?.reference;
 need(receipts.every(Boolean)&&observed&&sameRef(observed.source_node,configured?.source_node)
  &&observed.source_port_guid===configured.source_port_guid,'committed source identity or port changed');
 return {kind:'control_reference_node',mode:'local_table',scope:'observed_before_verified_finish',values_are:'observed_ui_values',
  node,receipt_ids:receipts.map(r=>r.receipt_id),source_node:observed.source_node,
  source_port_guid:observed.source_port_guid,reference_port_guid:observed.reference_port_guid,input_port_count:observed.input_port_count};
};

export function createReferenceNodeSupport(config){
 const support=createTabularTransformNodeSupport(config,{
  type,mode:'local_table',revision:'control-reference-node-v1',parameterSchema:referenceNodeParametersSchema,
  validate:validateReferenceNodeParameters,readback:configurationReadback,
  configurationObservation:{condition:'owned Reference Node target tree',ready:s=>s.wizard?.stage==='reference_node'},
  configureInputs:async()=>verified({not_applicable:true,mappings:[]}),
  async configure(channel,{source_node}){
   const chosen=await channel.selectReferenceNodeSource(source_node);
   const ready=s=>s.wizard?.stage==='reference_node'&&s.prepared_node_context?.surface==='wizard';
   await channel.perform({condition:'advance the owned Reference Node target selection',ready,identity:()=>chosen.node_context,
    resolve(s){
     const next=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));
     need(next.length===1,'target wizard Next unavailable');
     return {verb:'wizard_step',ref:next[0].ref,expected_stage:'done'};
    }});
   return verified({effect_possible:true,configuration:{source_node:chosen.source_node,source_port_guid:chosen.source_port_guid}});
  },
  configureAllOutputs:async(channel,configuration)=>{
   const {reference}=await channel.inspectReferenceNode(configuration.source_node);
   need(reference.source_port_guid===configuration.source_port_guid,'source port changed while applying settings');
   return verified({not_applicable:true,reference});
  },
  executionBaselineAfterConfigure:()=>true,
  refreshGraphBodyAfterPortCommit:true,
  async readOutputs(channel,read,ctx,{reference}){
   const {output}=await channel.readOutputPort({port:0,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:read.require_exact_numbers});
   need(output.port_guid===reference.reference_port_guid,'output port changed during execution');
   output.schema=alignReadSchema(output.schema,null);
   return verified({effect_possible:true,status:output.sample_complete?'complete':'partial',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports:[output]});
  },
 });
 const handler=support.nodeApplyHandlers.get(type);
 handler.unchangedExecution=unchangedReferenceExecution;
 return {...support,nodeApplyDriverFactory(options){
  const {operation,execute,now}=options,request=operation.parameters;
  const reread=request.mode===NODE_READ_MODE,unchanged=unchangedReferenceExecution(request);
  const readOnly=reread||unchanged;
  const driver=readOnly?createNodeReadDrivers(options,{...config,handler}):support.nodeApplyDriverFactory(options);
  const graph=async(ctx,source_node,node)=>{
   ctx.signal?.throwIfAborted();
   need(now()<ctx.deadline,'original deadline expired');
   const {document_id,workflow_ref}=request;
   const result=await execute(makeReferenceGraphCode({document_id,workflow_ref,node,source_node,
    origin:config.targetOrigin,build:config.targetBuild,deadline:ctx.deadline}),{timeout:Math.max(1,ctx.deadline-now())});
   need(result?.verified===true,'native source, scope or port could not be verified');
   return result.reference;
  };
  let before;
  return {...driver,
   async verifySource(parameters,ctx){
    if(unchanged)return verified({source_kind:'unchanged_existing_reference_node',node:structuredClone(request.target.ref),settings_changed:false});
    if(reread)return driver.verifySource(parameters,ctx);
    // The target adapter binds the prepared root workflow before native reads.
    const observed=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref},ctx.deadline,ctx.signal);
    need(observed.complete===true,'complete prepared graph required');
    return verified({reference:await graph(ctx,parameters.source_node)});
   },
   async finishGraph(mode,ctx){
    const history=options.nodeHistory?.()??[];
    const prior=(reread?history.find(h=>h.request?.operation_id===request.parameters.source_operation_id):
     history.findLast(h=>sameRef(h.outcome?.output?.node,ctx.node)&&h.outcome?.output?.configuration?.readback?.kind==='control_reference_node'))?.outcome;
    const observed=operation.nodeApply?.phases.find(p=>p.phase==='output_mapping'&&p.status==='verified')?.value?.reference;
    const retained=readOnly&&prior?.status==='SUCCEEDED'&&prior.cleanup_complete===true
     ?(reread?prior.output.output?.reference_source:prior.output.configuration?.readback):observed;
    if(reread)need(retained?.source_node,'verified output source was not retained');
    before=await graph(ctx,retained?.source_node??request.parameters.source_node,ctx.node);
    if(retained?.source_node)need(samePorts(retained,before),'saved source or port differs from the earlier verified result');
    return driver.finishGraph(mode,ctx);
   },
   async waitExecution(ctx){
    const result=await driver.waitExecution(ctx);
    if(result.status==='completed'){
     const after=await graph(ctx,before.source_node,ctx.node);
     need(samePorts(before,after)&&after.source_active&&after.reference_active,'saved source or active table port changed during execution');
    }
    return result;
   },
   async readOutput(read,ctx){
    const result=await driver.readOutput(read,ctx);
    const after=await graph(ctx,before.source_node,ctx.node);
    need(samePorts(before,after)&&after.source_active&&after.reference_active
     &&result.ports.every(p=>p.port_guid===after.reference_port_guid),'observed output is not the active table of the same saved source');
    return {...result,reference_source:{source_node:after.source_node,source_port_guid:after.source_port_guid,
     reference_port_guid:after.reference_port_guid,source_became_active:!before.source_active&&after.source_active,
     input_port_count:after.input_port_count}};
   },
  };
 }};
}

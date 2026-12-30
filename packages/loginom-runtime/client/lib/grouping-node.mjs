import {configureGroupingInlineMapping} from './grouping-inline-mapping.mjs';
import {booleanBindingSchema} from './variable-binding-parameters.mjs';
import {preflightBooleanBindings,prepareBooleanBindingInput,preflightBuiltinBindings} from './variable-binding-source.mjs';
import {configureBooleanBinding} from './variable-binding-procedure.mjs';
import {readBooleanBindings} from './variable-binding-readback.mjs';
import {preflightGroupingSource} from './grouping-preflight.mjs';
import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {validateGroupingParameters,groupingLostInput} from './grouping-parameters.mjs';
import {configureGrouping,advanceGroupingInputColumns} from './grouping-procedure.mjs';
import {configureGroupingOutput} from './grouping-output.mjs';
import {groupingConfigurationReadback} from './grouping-readback.mjs';
import {groupingParametersSchema} from './node-api.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {selectPreparedGraphNode} from './node-graph-selection.mjs';
export function createGroupingNodeSupport(config){return createTabularTransformNodeSupport(config,{
 type:'transform.group_data',mode:'aggregate',revision:'grouping-v4-internal-2',readback:groupingConfigurationReadback,parameterSchema:groupingParametersSchema,
 bindingSchema:booleanBindingSchema('transform.group_data'),validate:validateGroupingParameters,
 async preflight(options,ctx,c){await preflightBooleanBindings(options,ctx,c);return preflightGroupingSource(options,ctx,c);},
 beforeInput:prepareGroupingInput,lostInput:groupingLostInput,
 afterOpen:advanceGroupingInputColumns,
 configurationObservation:{condition:'grouping configuration page',readGrouping:true,ready:s=>s.wizard?.stage==='grouping'&&s.node_grouping?.verified===true},
 async afterDone(channel,request,configured,{readGraph,options,ctx}){
  if(!request.bindings?.length)return;
  const proof=options.operation.variableBindingSource;
  const source=proof?(await readGraph()).nodes.find(n=>n.type==='variables.user'&&n.ref.node_id===proof.source.node_id):undefined;
  if(proof&&!source)throw Error('BINDING_SOURCE_UNVERIFIED');
  const sourceProof=source?await preflightBuiltinBindings(options,ctx,config,source):undefined;
  const bindings=await readBooleanBindings(channel,{type:'transform.group_data',node:ctx.node,readGraph,sourceProof});
  if(bindings.length!==request.bindings.length||bindings.some((b,i)=>b.parameter!==request.bindings[i].parameter||b.variable.name!==request.bindings[i].variable.name))throw Error('BINDING_SOURCE_UNVERIFIED');
  return bindings;
 },
 async configure(channel,p,{request,bindingSource,bindingMapping}){
  if(request.finish!=='close')await configureBooleanBinding(channel,{type:'transform.group_data',bindings:request.bindings,bindingSource,bindingMapping});
  const changed=await configureGrouping(channel,p);if(request.finish==='close')return changed;
  await channel.perform({condition:'validate grouping and advance',ready:s=>s.wizard?.stage==='grouping',identity:()=>changed.configuration.node_context,
   resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));if(es.length!==1)throw Error('Grouping Next unavailable');return {verb:'wizard_step',ref:es[0].ref,expected_stage:['output_mapping','done']};}});
  const destination=await channel.observe({condition:'grouping validated destination',ready:s=>['output_mapping','done'].includes(s.wizard?.stage)});
  const inline_mapping=destination.wizard.stage==='output_mapping'?await configureGroupingInlineMapping(channel,changed.configuration):null;
  const done=await channel.observe({condition:'grouping accepted by Loginom',ready:s=>s.wizard?.stage==='done'});
  return {...changed,...(inline_mapping?{inline_mapping}:{}),validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
 },configureOutput:configureGroupingOutput,
});}

export async function prepareGroupingInput(options,ctx,{channel}){
 await prepareBooleanBindingInput(options,ctx,{channel});
 const request=options.operation.nodeApply.request;
 if(request.target.kind!=='existing'||request.finish!=='execute'||request.inputs.length!==0)return;
 // Empty parameters/mappings preserve the just-configured chain. Its owned
 // input/configuration readers still verify the complete schema below; do not
 // execute it once here and again after reopening those unchanged settings.
 const owned=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
   &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===ctx.node[k])
   &&s.wizard?.status==='absent'&&s.node_outputs?.verified===true;
 let state=await channel.observe({condition:'existing grouping before input schema refresh',readOutputs:true,ready:owned});
 // Releasing a stopped wizard deselects the node and hides its native port shapes.
 if(!state.node_outputs.node_selected&&state.node_outputs.ports.length===0){
  await selectPreparedGraphNode(channel,state,'select existing grouping before input schema refresh',{refreshReplacedBody:true});
  state=await channel.observe({condition:'selected existing grouping before input schema refresh',readOutputs:true,ready:s=>owned(s)&&s.node_outputs.node_selected===true});
 }
 if(state.node_outputs.ports.length!==1||state.node_outputs.ports[0].index!==0||typeof state.node_outputs.ports[0].active!=='boolean')
  throw Error('Existing grouping output activity is incomplete');
 if(Object.keys(request.parameters).length===0&&request.mappings.length===0)return;
 if(state.node_outputs.ports[0].active)return;
 // Refresh the unchanged saved node and its ancestors before opening input
 // mappings: their persisted fields do not imply an active source table.
 const execution=createNodeExecutionProcedure(channel,ctx.node);
 await execution.prepare();
 await finishConfiguredGraph(channel,execution,'execute',ctx.node);
 const completed=await execution.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal});
 if(completed.verified!==true||completed.owner_verified!==true||completed.status!=='completed'||completed.cleanup_complete!==true)
  throw Error('Existing grouping schema execution is unconfirmed');
}

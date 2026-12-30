import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {preflightCrossTableSource} from './crosstable-preflight.mjs';
import {validateCrossTableParameters} from './crosstable-parameters.mjs';
import {configureCrossTable} from './crosstable-procedure.mjs';
import {materializeCrossTableOutput} from './crosstable-output.mjs';
import {crossTableConfigurationReadback} from './crosstable-readback.mjs';
import {crossTableParametersSchema} from './node-api.mjs';
import {completedStaticImports} from './collapse-native-source.mjs';
import {completedCrossTableCollapses,validateCrossTableNativeSources} from './crosstable-native-source.mjs';
import {prepareCrossTableAncestorExecution} from './crosstable-ancestor-execution.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {prepareCrossTableAutosync} from './crosstable-autosync.mjs';
import {createNodeExecutionProcedure,finishConfiguredGraph} from './node-execution-procedure.mjs';
import {fetchOutputSources} from './grouping-output-sources.mjs';
import {configureDerivedInlineMapping} from './grouping-inline-mapping.mjs';
import {verifyCalculatorInlineSync} from './calculator-inline-mapping.mjs';
const need=(v,m)=>{if(!v)throw Error('CrossTable: '+m);};
export function createCrossTableNodeSupport(config){return createTabularTransformNodeSupport(config,{
 nativeFullOutput:true,type:'transform.cross_table',mode:'pivot',revision:'crosstable-v3-internal-1',readback:crossTableConfigurationReadback,
 parameterSchema:crossTableParametersSchema,validate:validateCrossTableParameters,preflight:preflightCrossTableSource,
 async beforeInput(options,ctx,helpers){
  await prepareCrossTableInput(options,ctx,helpers);
  return prepareCrossTableAutosync(options,ctx,helpers);
 },
 async beforeGraphExecute(options,ctx,configuration){
  if(options.operation.parameters.read?.coverage!=='full')return;
  const imports=completedStaticImports(options.nodeHistory?.(),options.verifiedUploads?.(),ctx,options.uploadHistory?.());
  const sources=validateCrossTableNativeSources(imports,completedCrossTableCollapses(options.nodeHistory?.(),ctx),configuration.input_fields,configuration.input_mapping,configuration.node_context);
  const graph=await options.operation.nodeTargetAdapter.observe({document_id:ctx.document_id,workflow_ref:ctx.workflow_ref},ctx.deadline);
  return prepareCrossTableAncestorExecution({graph,node:ctx.node,sources,operation:options.operation,execute:options.execute,record:options.onRecord,
   targetOrigin:config.targetOrigin,targetBuild:config.targetBuild,signal:ctx.signal,now:options.now,
   wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...options.receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
 },
 async beforeOpen(channel,request){
  if(request.parameters.local_variables||request.parameters.bindings||request.target.kind==='existing')
   return channel.configureCrossTableVariables(request.parameters.local_variables??[]);
 },
 configurationObservation:{condition:'owned CrossTable configuration',readCrossTable:true,ready:s=>s.wizard?.stage==='crosstable'&&s.node_crosstable?.verified===true},
 async configure(channel,p,context){
  const changed=await configureCrossTable(channel,p,context);if(context.request.finish==='close')return changed;
  return advanceCrossTableConfiguration(channel,changed,context.request.target.kind==='existing');
 },
 materializedSchema:materializeCrossTableOutput,
});}

export async function prepareCrossTableInput(options,ctx,{channel}){
 const request=options.operation.nodeApply.request;
 if(request.target.kind!=='existing'||request.finish!=='execute'||request.inputs.length!==0)return;
 const state=await channel.observe({condition:'existing CrossTable before input schema refresh',readOutputs:true,
  ready:s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='graph'
   &&['document_id','workflow_id','node_id'].every(k=>s.prepared_node_context[k]===ctx.node[k])
   &&s.wizard?.status==='absent'&&s.node_outputs?.verified===true});
 need(state.node_outputs.ports.length===1&&state.node_outputs.ports[0].index===0&&typeof state.node_outputs.ports[0].active==='boolean',
  'existing output activity is incomplete');
 if(state.node_outputs.ports[0].active)return;
 // Materialize the unchanged saved pivot and its ancestors before input or
 // retained-output autosync settings; keep their ordinary verification below.
 const execution=createNodeExecutionProcedure(channel,ctx.node);
 await execution.prepare();
 await finishConfiguredGraph(channel,execution,'execute',ctx.node);
 const completed=await execution.waitCompleted({signal:ctx.signal,stopSignal:ctx.stopSignal});
 need(completed.verified===true&&completed.owner_verified===true&&completed.status==='completed'&&completed.cleanup_complete===true,
  'existing schema execution is unconfirmed');
}

// A saved output with renamed columns waits here without its sources, and Next asks about lost links. The native button
// reads the columns of the edited pivot: the renamed ones find their source again, an output whose source is gone is
// removed and new columns get theirs.
const verifyPivotOutputSync=(before,after,missing)=>verifyCalculatorInlineSync({...before,
 // Another aggregate can give a column another type; Synchronize carries it to the output.
 target_fields:before.target_fields.map(f=>f.source?{...f,type:f.source.type}:f)},after,missing);
async function reconcileRenamedOutputs(channel){
 // An output without renames has no rows here at all: look twice, a redraw can hide them for a moment.
 const empty=s=>s.wizard?.stage==='output_mapping'&&!s.wizard.output_columns;
 let state;
 for(let look=0;look<2&&(!state||empty(state));look++)
  state=await channel.observe({condition:'CrossTable saved output columns',readMappings:true,ready:s=>s.wizard?.stage==='output_mapping'&&s.node_mapping?.inventory_complete===true||empty(s)});
 if(empty(state)||!state.node_mapping.target_fields.some(f=>!f.source&&!f.excluded))return null;
 await fetchOutputSources(channel,state);
 return configureDerivedInlineMapping(channel,null,(_,native)=>native.target_fields.filter(f=>!f.source&&!f.exclusion_source),verifyPivotOutputSync);
}

// CrossTable output fields are materialized only by Execute. A new inline
// mapping has no rows: its absence is not a verified inventory. Preserve native
// wizard/node ownership, advance with Next, and attest schema after execution.
export async function advanceCrossTableConfiguration(channel,changed,saved=false){
  const root=changed.configuration.node_context.tid;
  const next=async(initial,expected)=>channel.perform({condition:'validate CrossTable and advance',initialObservation:initial,
   ready:s=>s.wizard?.status==='observed',identity:()=>changed.configuration.node_context,
   resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===root+';btnNext'&&e.allowed_actions.includes('wizard_step'));
    need(es.length===1,'Next is unavailable; inspect native wizard error');return {verb:'wizard_step',ref:es[0].ref,expected_stage:expected};}});
  const before=await channel.observe({condition:'CrossTable complete before Next',readCrossTable:true,
   ready:s=>s.wizard?.stage==='crosstable'&&s.node_crosstable?.verified===true&&s.node_crosstable.dialogs.length===0});
  await next(before,['output_mapping','done']);
  let reconciled=null;
  const destination=await channel.observe({condition:'CrossTable validated destination',ready:s=>['output_mapping','done'].includes(s.wizard?.stage)});
  if(destination.wizard.stage==='output_mapping'){
   need(destination.prepared_node_context?.verified===true
    &&['document_id','workflow_id','node_id'].every(k=>destination.prepared_node_context[k]===changed.configuration.node_context[k])
   &&destination.wizard.root_tid===root&&destination.wizard.title==='Настройка соответствия между столбцами','inline output owner differs');
   // Native CrossTable generates/synchronizes these fields on execution. No
   // guessed source inventory, mapping override or premature schema comparison.
   if(!saved)await next(destination,'done');
   else if(!(reconciled=await reconcileRenamedOutputs(channel)))
    await next(await channel.observe({condition:'CrossTable output without renamed columns',ready:s=>s.wizard?.stage==='output_mapping'&&s.wizard.root_tid===root}),'done');
  }
  const done=await channel.observe({condition:'CrossTable accepted by native Next',ready:s=>s.wizard?.stage==='done'});
  // Reading the columns runs the pivot once more: the launch that follows needs a new list of finished processes.
  return {...changed,...(reconciled?{processes_changed:true}:{}),validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}

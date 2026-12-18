import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {validateUngroupParameters,resolveUngroupFields,ungroupOutputFields,UNGROUP_BANDS} from './ungroup-parameters.mjs';
import {configureUngroup,ungroupReady,supportedUngroupConfiguration,configureUngroupSeasonality} from './ungroup-procedure.mjs';
import {configureUngroupInputs,configureUngroupOutput,configureUngroupOutputs,readUngroupOutputs,effectiveUngroupInput} from './ungroup-mappings.mjs';
import {ungroupConfigurationReadback} from './ungroup-readback.mjs';
import {ungroupParametersSchema} from './node-api.mjs';
import {preflightTabularSource} from './sorting-preflight.mjs';
import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {configureDerivedInlineMapping} from './grouping-inline-mapping.mjs';
import {verifyJoinOutputSync} from './join-output-sync.mjs';
const need=(v,m)=>{if(!v)throw Error('Ungroup: '+m);};
export async function preflightUngroup(options,ctx,config){
 const request=options.operation.parameters;
 if(request.target.kind==='existing'&&request.finish!=='close'){
  // D32: a source that has not run in this session (a reopened package) exposes only part of its fields, so the
  // committed input links lose fields and Loginom asks about lost links or reopens its input columns. Nothing was
  // read or changed yet: refuse before the target with the run route, as for «Дерево в таблицу» (D30).
  const graph=await options.operation.nodeTargetAdapter.observe(request,ctx.deadline,ctx.signal),history=options.nodeHistory?.()??[];
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const confirmed=h=>{const outcome=h.outcome,out=outcome?.output;
   return h.cleanup_confirmed===true&&outcome.status==='SUCCEEDED'&&outcome.cleanup_complete===true&&out?.cleanup_complete===true&&out.execution?.status==='completed';};
  const ranOwn=source=>{const latest=history.filter(h=>same(h.outcome?.output?.node,source)).at(-1);return !!latest&&confirmed(latest);};
  // D59: Loginom also runs the ancestors of an executed node, so a source whose descendant ran in this session counts as run.
  // Strict: the source->descendant path must exist in the current observed links (history has no link epoch).
  const feeds=(source,node)=>{const seen=new Set(),walk=id=>{if(id===node.node_id)return true;if(seen.has(id))return false;seen.add(id);return graph.links.some(e=>e.source===id&&walk(e.target));};
   return graph.links.some(e=>e.source===source.node_id&&walk(e.target));};
  const ran=source=>ranOwn(source)||graph.nodes.some(n=>feeds(source,n.ref)&&n.ref.node_id!==source.node_id&&ranOwn(n.ref));
  const waiting=[0,1].filter(input=>{
   const link=graph.links.find(e=>e.target===request.target.ref.node_id&&e.input===input);
   const source=request.inputs.find(i=>i.input===input)?.source??(link&&graph.nodes.find(n=>n.ref.node_id===link.source)?.ref);
   return source&&!ran(source);
  });
  if(waiting.length){
   const error=Error('Ungroup needs the sources of both inputs run in this session before it reads their fields. No node was changed. First execute the node'
    +(waiting.length>1?'s feeding inputs 0 and 1':' feeding input '+waiting[0])+' via dock_node_apply with its existing ref, inputs:[] and finish:"execute"; wait for SUCCEEDED, then repeat this apply with a NEW operation_id.');
   error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;
  }
 }
 if(request.finish==='close'||!request.parameters.ungroup)return {verified:true,not_applicable:true};
 const schemas=[],proofs=[];
 for(const inputPort of [0,1]){
  if(request.target.kind==='new')proofs.push(await preflightTabularSource(options,ctx,config,{required:true,inputPort,label:'ungroup_input_'+inputPort,resolve:(p,fields)=>{schemas[inputPort]=fields;}}));
  else{
   const {operation,execute,onRecord,now,receiptOptions}=options;
   const channel=createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:256,...config,signal:ctx.signal,
    preparedNodeContext:{document_id:request.document_id,workflow_ref:request.workflow_ref,node:request.target.ref},
    wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
   await channel.openInputPort(inputPort);
   const s=await channel.observe({condition:'ungroup effective input schema',readMappings:true,ready:s=>s.node_mapping?.verified&&s.node_mapping.node_context.input_port?.port===inputPort});
   let error;try{schemas[inputPort]=effectiveUngroupInput(request.mappings.find(m=>m.direction==='input'&&m.port===inputPort)??{direction:'input',port:inputPort},s.node_mapping);}catch(e){error=e;}
   const closed=await closePreparedWizard(channel);proofs.push({port:inputPort,native_mapping:s.node_mapping,closed});
   if(error){error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;}
  }
 }
 try{
  // Preview proves names/types, while complete native port mappings below
  // retain the strict data_kind check before any input mapping commit.
  resolveUngroupFields(request.parameters.ungroup,schemas,{requireKinds:request.target.kind==='existing',seasonality:request.parameters.seasonality});
  const fields=ungroupOutputFields({input_fields:schemas,ungroup:request.parameters.ungroup,method:request.mode});
  need(new Set(fields.map(f=>f.name.toLowerCase())).size===fields.length,'generated names conflict; rename inputs explicitly');
 }catch(error){error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;}
 return {verified:true,proofs};
}
export function validateUngroupInlineSources(c,native){
 const expected=ungroupOutputFields({...c,ungroup:supportedUngroupConfiguration(c)});
 need(native?.verified&&native.inventory_complete&&native.source_identity_verified,'inline output not verified');
 need(expected.length===native.source_fields.length&&expected.every(f=>native.source_fields.some(s=>s.name===f.name&&s.type===f.type)),'inline generated fields differ');
 need(native.target_fields.every(f=>!f.inherited&&(!f.excluded||c.method==='seasonal'&&UNGROUP_BANDS.includes((f.source??f.exclusion_source)?.name))),'unsupported retained output');
 return native.target_fields.filter(f=>f.source===null);
}
export function createUngroupNodeSupport(config){return createTabularTransformNodeSupport(config,{
 type:'transform.ungroup_data',modes:['shares','computed','seasonal'],revision:'ungroup-seasonal-v1',readback:ungroupConfigurationReadback,parameterSchema:ungroupParametersSchema,
 validate:validateUngroupParameters,preflight:preflightUngroup,configureInputs:configureUngroupInputs,
 configurationObservation:{condition:'ungroup configuration page',readUngroup:true,ready:ungroupReady},
 async configure(channel,p,{request}){
  const changed=await configureUngroup(channel,p,{request});if(request.finish==='close')return changed;
  const initialObservation=await channel.observe({condition:'ungroup before Next',readUngroup:true,ready:ungroupReady});
  const seasonal=changed.configuration.method==='seasonal',nextStep=s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));need(es.length===1,'Next unavailable');return es[0].ref;};
  await channel.perform({condition:'validate native ungroup settings',initialObservation,ready:ungroupReady,identity:()=>changed.configuration.node_context,
   resolve:s=>({verb:'wizard_step',ref:nextStep(s),expected_stage:seasonal?'ungroup_seasonal':['output_mapping','done']})});
  let seasonality=null;
  if(seasonal){
   seasonality=await configureUngroupSeasonality(channel,p.seasonality??null);
   await channel.perform({condition:'validate native seasonality settings',initialObservation:await channel.observe({condition:'seasonality before Next',readUngroup:true,ready:s=>s.wizard?.stage==='ungroup_seasonal'&&s.node_ungroup?.kind==='seasonality'}),
    ready:s=>s.wizard?.stage==='ungroup_seasonal',identity:()=>changed.configuration.node_context,resolve:s=>({verb:'wizard_step',ref:nextStep(s),expected_stage:['output_mapping','done']})});
  }
  const destination=await channel.observe({condition:'ungroup validated destination',ready:s=>['output_mapping','done'].includes(s.wizard?.stage)});
  const inline_mapping=destination.wizard.stage==='output_mapping'?await configureDerivedInlineMapping(channel,changed.configuration,validateUngroupInlineSources,verifyJoinOutputSync,{sourceOf:f=>f.source??f.exclusion_source}):null;
  const done=await channel.observe({condition:'ungroup accepted by Loginom',ready:s=>s.wizard?.stage==='done'});
  return {...changed,...(seasonality?{configuration:{...changed.configuration,seasonality:seasonality.seasonality},effect_possible:changed.effect_possible||seasonality.effect_possible}:{}),...(inline_mapping?{inline_mapping}:{}),validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
 },configureOutput:configureUngroupOutput,configureAllOutputs:configureUngroupOutputs,readOutputs:readUngroupOutputs,
});}

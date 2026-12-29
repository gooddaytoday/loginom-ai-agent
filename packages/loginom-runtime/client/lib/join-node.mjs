import {createNodeProcedure} from './node-procedure.mjs';
import {withBrowserReceipt} from './executor.mjs';
import {openPreparedWizard} from './node-wizard-open.mjs';
import {closePreparedWizard} from './node-wizard-close.mjs';
import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {validateJoinParameters,resolveJoinKeys,joinOutputFields,requireJoinOutputLayout} from './join-parameters.mjs';
import {configureJoin,joinReady,advanceJoinInputColumns} from './join-procedure.mjs';
import {configureJoinInputs,configureJoinOutput,effectiveJoinInput,unboundJoinInputs} from './join-mappings.mjs';
import {joinConfigurationReadback} from './join-readback.mjs';
import {joinParametersSchema} from './node-api.mjs';
import {preflightTabularSource} from './sorting-preflight.mjs';
import {inputSchemaOrigin,savedInputRefusal} from './saved-inputs.mjs';
import {configureDerivedInlineMapping} from './grouping-inline-mapping.mjs';
import {verifyJoinOutputSync} from './join-output-sync.mjs';
const need=(v,m)=>{if(!v)throw Error(m);};
const preflightChannel=({operation,execute,onRecord,now,receiptOptions},ctx,config,request)=>createNodeProcedure({operation,execute,record:onRecord,now,maxSteps:256,...config,signal:ctx.signal,
 preparedNodeContext:{document_id:request.document_id,workflow_ref:request.workflow_ref,node:request.target.ref},
 wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
// What the request leaves out does not change. The saved keys and options are read before the links and inputs change, and are used as
// if they had been sent: a key that the change would lose is connected again or refused by name.
async function addSavedSettings(options,ctx,config,request){
 const p=request.parameters,touched=Object.keys(p).length||request.inputs.length||request.mappings.some(m=>m.direction==='input');
 if(request.target.kind!=='existing'||!touched||['keys','case_sensitive','include_joined_keys'].every(k=>Object.hasOwn(p,k)))return null;
 const channel=preflightChannel(options,ctx,config,request);
 await openPreparedWizard(channel);await advanceJoinInputColumns(channel,request);
 const {node_join:c}=await channel.observe({condition:'saved join keys and options',readJoin:true,ready:joinReady});
 await closePreparedWizard(channel);
 const saved={keys:c.keys.map(({left,right})=>({left,right})),case_sensitive:c.case_sensitive,include_joined_keys:c.include_joined_keys};
 for(const target of new Set([p,options.operation.nodeApply?.request.parameters]))if(target)Object.assign(target,{...saved,...target});
 return saved;
}
export async function preflightJoin(options,ctx,config){
 const request=options.operation.parameters,kept=request.finish==='close'?null:await addSavedSettings(options,ctx,config,request);
 if(request.finish==='close'||!request.parameters.keys)return {verified:true,not_applicable:true};
 const schemas=[],proofs=[],saved=[];
 const graph=request.target.kind==='existing'&&request.inputs.length?await options.operation.nodeTargetAdapter.observe(request,ctx.deadline,ctx.signal):null;
 for(const inputPort of [0,1]){
  if(request.target.kind==='new'||graph&&inputSchemaOrigin(request,graph,inputPort)==='requested_source'){
   proofs.push(await preflightTabularSource(options,ctx,config,{required:true,existingSource:true,inputPort,label:'join_input_'+inputPort,resolve:(p,fields)=>{schemas[inputPort]=fields;saved.push({port:inputPort,fields});}}));
  }else{
   const {operation}=options,channel=preflightChannel(options,ctx,config,request);
   await channel.openInputPort(inputPort);
   const state=await channel.observe({condition:'join unchanged input preflight',readMappings:true,ready:s=>s.node_mapping?.verified&&s.node_mapping.node_context.input_port?.port===inputPort});
   let error;try{schemas[inputPort]=effectiveJoinInput(request.mappings.find(m=>m.direction==='input'&&m.port===inputPort)??{direction:'input',port:inputPort},state.node_mapping);}catch(e){error=e;}
   const closed=await closePreparedWizard(channel);proofs.push({port:inputPort,native_mapping:state.node_mapping,closed});saved.push({port:inputPort,native_mapping:state.node_mapping});
   if(error)throw savedInputRefusal(error,operation,saved);
  }
 }
 try{
  need(request.parameters.keys.length||request.mode==='full','This join has no saved keys, and mode '+request.mode+' needs parameters.keys');
  for(const k of request.parameters.keys)for(const [port,name] of [k.left,k.right].entries())
   need(schemas[port].filter(f=>f.name===name).length===1,'Join key is absent or ambiguous: input '+port+' has no single field '+JSON.stringify(name.slice(0,100)));
  resolveJoinKeys(request.parameters,schemas);
  const output=request.mappings.find(m=>m.direction==='output');
  const fields=joinOutputFields({input_fields:schemas,...request.parameters,mode:request.mode},output);
  need(new Set(fields.map(f=>f.name.toLowerCase())).size===fields.length,'Join output source names conflict; rename an input field');
  requireJoinOutputLayout(output,fields);
 }catch(error){
  // The keys are the node's own, so the reply gives them back, ready to be sent with the new field names.
  if(kept)error.message+='. Saved settings of this join: parameters:'+JSON.stringify({...kept,...request.parameters});
  throw savedInputRefusal(error,options.operation,saved);
 }
 return {verified:true,proofs};
}
export function validateJoinInlineSources(configuration,native){
 const expected=joinOutputFields(configuration);
 need(native?.verified&&native.inventory_complete&&native.source_identity_verified,'Join inline output not verified');
 need(expected.length===native.source_fields.length&&native.source_fields.every(s=>expected.some(f=>f.name===s.name&&f.label===s.label&&f.type===s.type)),'Join inline sources differ');
 need(native.target_fields.every(f=>!f.inherited&&f.required===false
  &&(!f.excluded||f.source===null&&f.exclusion_source!=null
   &&native.source_fields.some(s=>JSON.stringify(s)===JSON.stringify(f.exclusion_source)))),'Unsupported retained join output');
 return native.target_fields.filter(f=>!f.excluded&&f.source===null);
}
// The preflight completed the stored request; the parameters that the phase hands over are still the sent ones.
async function configureJoinSettings(channel,sent,{request}){
 const changed=await configureJoin(channel,request.parameters,{request});if(request.finish==='close')return changed;
 const validationSource=await channel.observe({condition:'join settings before validation',readJoin:true,ready:joinReady});
 await channel.perform({condition:'validate join settings',initialObservation:validationSource,ready:joinReady,identity:()=>changed.configuration.node_context,
  resolve:s=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'&&e.allowed_actions.includes('wizard_step'));need(es.length===1,'Join Next unavailable');return {verb:'wizard_step',ref:es[0].ref,expected_stage:['output_mapping','done']};}});
 const destination=await channel.observe({condition:'join validated destination',ready:s=>['output_mapping','done'].includes(s.wizard?.stage)});
 const inline_mapping=destination.wizard.stage==='output_mapping'?await configureDerivedInlineMapping(channel,changed.configuration,validateJoinInlineSources,verifyJoinOutputSync,{sourceOf:f=>f.source??f.exclusion_source}):null;
 const done=await channel.observe({condition:'join accepted by Loginom',ready:s=>s.wizard?.stage==='done'});
 return {...changed,...(inline_mapping?{inline_mapping}:{}),validation:{status:'accepted_by_loginom_next',node_context:done.prepared_node_context}};
}
// Loginom keeps an input column that lost its source while a saved key uses it, and opens the node on its input columns.
// Save the requested keys first: automatic synchronization then drops the column when the input opens again.
async function configureSavedJoinInputs(channel,mappings,ctx,request,finishWizard,options){
 const configured=()=>configureJoinInputs(channel,mappings,ctx,request,finishWizard,options);
 const unbound=ports=>ports.flatMap(p=>unboundJoinInputs(p.native_mapping).map(name=>'input '+p.port+' '+JSON.stringify(name.slice(0,100))
  +(p.native_mapping.autosync?'':' (automatic synchronization is off)')));
 const first=await configured();
 if(request.target.kind==='new'||!request.parameters.keys||!unbound(first.ports).length)return first;
 await openPreparedWizard(channel);
 await advanceJoinInputColumns(channel,request);
 await configureJoinSettings(channel,request.parameters,{request});
 await finishWizard('done');
 const second=await configured(),left=unbound(second.ports);
 need(!left.length,'Join input columns still have no source: '+left.slice(0,12).join(', '));
 return second;
}
export function createJoinNodeSupport(config){return createTabularTransformNodeSupport(config,{
 type:'transform.join_data',modes:['inner','left','right','full','difference'],revision:'join-v5-internal-1',readback:joinConfigurationReadback,parameterSchema:joinParametersSchema,
 validate:validateJoinParameters,preflight:preflightJoin,configureInputs:configureSavedJoinInputs,
 configurationObservation:{condition:'join configuration page',readJoin:true,ready:joinReady},
 configure:configureJoinSettings,configureOutput:configureJoinOutput,
});}

import {createTabularTransformNodeSupport} from './calculator-node.mjs';
import {makeNodeOutputContextCode} from './node-output-context.mjs';

const type='trees.union',mode='concatenate';
const parameterSchema={type:'object',properties:{},additionalProperties:false,
 description:'Concatenate active tree inputs in port order, keeping repeated records and the native tree schema. Supply inputs 0 and 1 for a new node. Input 2 is the additional tree. Replace an existing named input only with replace_existing:true. Read port 0 after Execute.'};
const inputStages=['tree_input_mapping','tree_union_joined','tree_union_extra'];
const need=(ok,message)=>{if(!ok)throw Error(message);};
const owned=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='wizard';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const verified=values=>({verified:true,cleanup_complete:true,effect_possible:false,...values});

export async function configureUnionTree(channel,inputCount){
 need(inputCount===2||inputCount===3,'UnionTree requires two or three identified input ports');
 const stages=[...inputStages.slice(0,inputCount),'tree_union','tree_output_mapping','done'];
 let state=await channel.observe({condition:'UnionTree main input',ready:s=>owned(s)&&s.wizard?.stage===stages[0]});
 const owner=state.prepared_node_context;
 const inStage=stage=>s=>owned(s)&&s.wizard?.stage===stage&&same(s.prepared_node_context,owner);
 const control=(s,predicate,message)=>{
  const found=s.ui.elements.filter(predicate);
  need(found.length===1,message);return found[0];
 };
 const radio=(s,name)=>{
  const tid=s.wizard.root_tid+';UnionTreeWizard;'+name;
  const message='UnionTree mode cannot be verified: '+name;
  const display=control(s,e=>e.tid===tid+';DisplayEl',message);
  const check=display.check_state;
  // The native InputEl can remain unchecked while the Ext owner is selected.
  need(check?.kind==='radio'&&check.source==='loginom_ext'&&typeof check.owner_ref==='string'&&check.owner_ref
   &&typeof check.checked==='boolean'&&check.indeterminate===false
   &&s.ui.elements.filter(e=>e.tid===tid+';InputEl').length<=1,message);
  return display;
 };
 const concatOption=s=>{
  const concat=radio(s,'rbConcatAllActive'),first=radio(s,'rbSelectFirstActive');
  need(concat.check_state.owner_ref!==first.check_state.owner_ref
   &&concat.check_state.checked!==first.check_state.checked,'UnionTree mode is ambiguous');
  return concat;
 };
 for(let i=0;i<stages.length-1;i++){
  const stage=stages[i],destination=stages[i+1];
  if(stage==='tree_union'&&!concatOption(state).check_state.checked){
   await channel.perform({condition:'select UnionTree concatenation',initialObservation:state,ready:inStage(stage),identity:s=>s.prepared_node_context,
    resolve:s=>{const option=concatOption(s);need(option.allowed_actions.includes('set_checked'),'UnionTree concatenate control is disabled');
     return {verb:'set_checked',ref:option.ref,checked:true};}});
   state=await channel.observe({condition:'verify UnionTree concatenation',ready:inStage(stage)});
  }
  await channel.perform({condition:'advance owned UnionTree wizard',initialObservation:state,ready:inStage(stage),identity:s=>s.prepared_node_context,
   resolve:s=>{
    if(stage==='tree_union')need(concatOption(s).check_state.checked,'UnionTree concatenation did not settle');
    return {verb:'wizard_step',expected_stage:destination,ref:control(s,e=>e.tid===s.wizard.root_tid+';btnNext'
     &&e.allowed_actions.includes('wizard_step'),'UnionTree Next unavailable').ref};
   }});
  state=await channel.observe({condition:'observe UnionTree '+destination,ready:inStage(destination)});
 }
 return verified({effect_possible:true,configuration:{mode,node_context:state.prepared_node_context},
  validation:{status:'accepted_by_loginom_next',node_context:state.prepared_node_context}});
}

async function preflightUnionTree(options,ctx){
 const {operation,execute,now=Date.now}=options,request=operation.parameters;
 const {document_id,workflow_ref}=request;
 const graph=await operation.nodeTargetAdapter.observe({document_id,workflow_ref,target:request.target},ctx.deadline,ctx.signal);
 need(graph.complete===true&&graph.document_id===document_id&&same(graph.workflow_ref,workflow_ref),'UnionTree requires the complete prepared graph');
 const target=request.target.kind==='existing'?graph.nodes.find(n=>n.ref.node_id===request.target.ref.node_id):null;
 need(request.target.kind==='new'||target?.type===type,'UnionTree target identity changed');
 const inputs=new Map();
 for(const edge of graph.links.filter(e=>target&&e.target===target.ref.node_id)){
  need(!inputs.has(edge.input),'UnionTree input is ambiguous');
  inputs.set(edge.input,{input:edge.input,source_id:edge.source,output:edge.output});
 }
 for(const input of request.inputs)inputs.set(input.input,{input:input.input,source_id:input.source.node_id,output:input.output});
 const ordered=[...inputs.values()].sort((a,b)=>a.input-b.input);
 need([2,3].includes(ordered.length)&&ordered.every((input,i)=>input.input===i)
  &&(!target||target.inputs.length<=ordered.length),'UnionTree needs both required inputs and every existing additional input connected');
 for(const input of ordered){
  const source=graph.nodes.find(n=>n.ref.node_id===input.source_id);
  const port=source?.tree_output_ports?.find(p=>p.port===input.output);
  need(source?.locked!==true&&port?.port_guid,'UnionTree source must be an owned unlocked tree port');
  ctx.signal?.throwIfAborted();
  const remaining=ctx.deadline-now();
  need(remaining>0,'UnionTree source proof deadline elapsed');
  const inventory=await execute(makeNodeOutputContextCode({document_id,workflow_ref,node:source.ref}),{timeout:remaining+5000});
  const native=inventory?.ports?.find(p=>p.index===input.output);
  need(inventory?.verified===true&&['document_id','workflow_id','node_id'].every(key=>inventory.node_context?.[key]===source.ref[key])
   &&native?.kind==='tree'&&native.active===true&&native.port_guid===port.port_guid,'UnionTree source is inactive or its native identity changed');
  input.source_port_guid=port.port_guid;
 }
 operation.treeUnionPreflight=structuredClone(ordered);
 return verified({inputs:ordered});
}

async function unionTreeConnections(_channel,request,_configuration,{options,ctx}){
 const operation=options.operation,prior=operation.targetPhase.final_graph;
 const graph=await operation.nodeTargetAdapter.observe({document_id:request.document_id,workflow_ref:request.workflow_ref,target:request.target},ctx.deadline,ctx.signal);
 const target=graph.nodes.find(n=>n.ref.node_id===ctx.node.node_id),before=prior.nodes.find(n=>n.ref.node_id===ctx.node.node_id);
 need(graph.complete===true&&graph.document_id===prior.document_id&&same(graph.workflow_ref,prior.workflow_ref)
  &&target?.type===type&&same(target.tree_input_ports,before?.tree_input_ports)&&same(target.tree_output_ports,before?.tree_output_ports)
  &&['links','foreign_links','variable_links','rest_connection_links'].every(k=>same(graph[k]??[],prior[k]??[])),
  'UnionTree connections changed while committing settings');
 const incoming=graph.links.filter(edge=>edge.target===ctx.node.node_id).sort((a,b)=>a.input-b.input);
 const expected=operation.treeUnionPreflight;
 need(incoming.length===expected.length&&incoming.every((edge,i)=>edge.native_link_guid&&edge.input===i
  &&edge.source===expected[i].source_id&&edge.output===expected[i].output&&edge.source_port_guid===expected[i].source_port_guid
  &&edge.target_port_guid===target.tree_input_ports[i]?.port_guid),'UnionTree committed bindings differ from the verified sources');
 return {inputs:incoming.map(edge=>({input:edge.input,source:graph.nodes.find(n=>n.ref.node_id===edge.source).ref,output:edge.output,
  source_port_guid:edge.source_port_guid,target_port_guid:edge.target_port_guid})),output_port_guid:target.tree_output_ports[0].port_guid};
}

function unionTreeReadback({node,phases,operation_id}){
 const phase=name=>{
  const found=phases.filter(p=>p.phase===name&&p.status==='verified'&&p.receipt_id===operation_id+':'+name);
  need(found.length===1&&found[0].value?.verified===true&&found[0].value?.cleanup_complete===true,'UnionTree receipt missing: '+name);
  return found[0];
 };
 const configuration=phase('configure'),commit=phase('node_finish'),mapping=phase('output_mapping'),finish=phase('finish');
 const value=configuration.value.configuration,bindings=commit.value.bindings;
 need(value?.mode===mode&&['document_id','workflow_id','node_id'].every(k=>value.node_context?.[k]===node[k])
  &&configuration.value.validation?.status==='accepted_by_loginom_next'&&commit.value.settings_applied===true
  &&finish.value.settings_applied===true&&bindings?.output_port_guid,'UnionTree settings or bindings were not verified');
 const output=phases.find(p=>p.phase==='read')?.value?.ports?.[0];
 if(output)need(output.port_guid===bindings.output_port_guid,'UnionTree executed output identity changed');
 return {kind:'union_tree',mode,node,scope:'observed_before_verified_finish',values_are:'observed_ui_values',
  receipt_ids:[configuration,commit,mapping,finish].map(p=>p.receipt_id),...bindings,package_persistence_verified:false};
}

export function createUnionTreeNodeSupport(config){
 return createTabularTransformNodeSupport(config,{
  type,mode,revision:'union-tree-concatenate-v1',parameterSchema,readback:unionTreeReadback,
  validate(parameters,requestedMode,request){
   need(requestedMode===mode&&Object.keys(parameters).length===0&&!request.mappings.length
    &&!request.variable_inputs?.length&&!request.read.variable_ports?.length
    &&request.read.ports.every(port=>port===0),'UnionTree supports concatenation, default mappings and output port 0 only');
   if(request.target.kind==='new')need([0,1].every(input=>request.inputs.some(link=>link.input===input)),
    'UnionTree requires the main and joined tree inputs');
  },
  preflight:preflightUnionTree,
  configurationObservation:{condition:'owned UnionTree main input',ready:s=>owned(s)&&s.wizard?.stage===inputStages[0]},
  async configureInputs(_channel,_mappings,_ctx,_request,_finish,{preflight}){
   return verified({native_mapping:{count:preflight.inputs.length}});
  },
  async configure(channel,_parameters,{inputMapping,request}){
   if(request.finish==='close'){
    const state=await channel.observe({condition:'UnionTree draft to close',ready:s=>owned(s)&&s.wizard?.stage===inputStages[0]});
    return verified({configuration:{node_context:state.prepared_node_context}});
   }
   return configureUnionTree(channel,inputMapping?.count);
  },
  async configureAllOutputs(_channel,configuration){
   return verified({deferred_schema:true,configuration,ports:[{port:0,schema:null}]});
  },
  afterDone:unionTreeConnections,
  refreshGraphBodyAfterPortCommit:true,
  async readOutputs(channel,read,ctx){
   need(same(read.ports,[0]),'UnionTree reads output port 0');
   const {output}=await channel.readOutputPort({port:0,execution:ctx.portExecution,sampleRows:read.sample_rows,requireExactNumbers:true});
   const root=output.tree?.schema?.[0];
   need(output.port_kind==='tree'&&output.sample_complete===true&&output.tree?.complete===true
    &&root?.path===''&&root.is_container===true&&root.is_array===true,'UnionTree requires a complete native root array');
   return verified({effect_possible:true,status:'complete',execution_id:ctx.execution.execution_id,evidence_ref:ctx.receipt_id,ports:[output]});
  },
 });
}

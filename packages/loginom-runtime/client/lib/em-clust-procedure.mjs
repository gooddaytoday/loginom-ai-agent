import {isDeepStrictEqual} from 'node:util';
import {clusteringNormalizations} from './clustering-parameters.mjs';
import {trainConfiguredNode} from './node-execution-procedure.mjs';

export async function trainEmClustBeforeExecute(mode,context,adapter,channel) {
 if(mode==='apply') return {};
 if(mode!=='fixed') throw Error('EM clustering training requires fixed mode');
 const {node,document_id,workflow_ref,deadline,signal} = context;
 const graphRequest = {document_id,workflow_ref};
 const before = await adapter.observe(graphRequest,deadline,signal);
 const binding = readTrainingSource(before,node);
 const training = await trainConfiguredNode(channel,node);
 const after = await adapter.observe(graphRequest,deadline,signal);
 const current = readTrainingSource(after,node);
 if(JSON.stringify(binding)!==JSON.stringify(current)) throw Error('EM clustering source changed during training');
 return {training:{...training,source:[binding.source]}};
}

function readTrainingSource(graph,node) {
 if(graph.complete!==true || graph.document_id!==node.document_id || graph.workflow_ref.workflow_id!==node.workflow_id ||
   graph.nodes.filter(entry=>['document_id','workflow_id','node_id'].every(key=>entry.ref[key]===node[key])).length!==1) {
  throw Error('EM clustering training requires the prepared node on a complete graph');
 }
 const links = graph.links.filter(link=>link.target===node.node_id);
 const link = links[0];
 const sources = link ? graph.nodes.filter(entry=>entry.ref.node_id===link.source) : [];
 if(links.length!==1 || link.input!==0 || sources.length!==1 ||
   graph.variable_links?.some(edge=>edge.target===node.node_id)) {
  throw Error('EM clustering training requires a single connected table source at input 0');
 }
 return {link,source:{node:sources[0].ref,output:link.output,input:0}};
}

// Fixed EM always uses the None option for the entire verified feature set.
// This uses the shared native normalization editor and requires its readback.
export async function configureEmClustNormalization(channel,roles) {
 const need=(valid,message)=>{if(!valid)throw Error('EM clustering normalization: '+message);};
 const owner=roles.node_context;
 const features=roles.fields.filter(field=>field.usage_type===3);
 need(roles.verified===true&&roles.source_identity_verified===true&&owner?.verified===true&&features.length>0,
  'verified input feature roles required');
 const ready=state=>{
  const norm=state.node_clustering;
  return state.wizard?.stage==='normalization'&&norm?.verified===true&&norm.inventory_complete===true&&norm.kind==='normalization'
   &&[state.prepared_node_context,norm.node_context].every(context=>context?.verified===true
    &&['document_id','workflow_id','node_id'].every(key=>context[key]===owner[key]));
 };
 const observe=(condition,accept=ready)=>channel.observe({condition,readClustering:true,ready:accept});
 const click=(condition,initialObservation,accept,field,match)=>channel.perform({
  condition,initialObservation,ready:accept,identity:()=>({owner,field:field.record_id}),
  resolve(state){
   const controls=state.ui.elements.filter(element=>element.allowed_actions.includes('click')&&match(element));
   need(controls.length===1,'unique observed control required for '+condition);
   return {verb:'click',ref:controls[0].ref};
  },
 });
 const {type,label}=clusteringNormalizations.none;
 let state=await observe('complete EM normalization draft');
 let expected=state.node_clustering.fields;
 need(!state.node_clustering.editor&&features.length===expected.length&&features.every((field,index)=>
  ['name','type'].every(key=>field[key]===expected[index][key])),'normalization fields differ from the input features');
 for(const field of expected.filter(field=>field.norm_type!==type)){
  const grid=state.wizard.root_tid+';NormTuneWizard;';
  const key=field.name.replace(/\s/g,'_').replace(/,/g,'');
  const gridReady=s=>ready(s)&&!s.node_clustering.editor&&isDeepStrictEqual(s.node_clustering.fields,expected);
  await click('select the EM feature',state,gridReady,field,element=>element.tid===grid+'colDisplayName_'+key);
  const selected=s=>gridReady(s)&&isDeepStrictEqual(s.node_clustering.selected,[field.record_id]);
  state=await observe('selected EM feature',selected);
  await click('open the normalization editor',state,selected,field,element=>element.tid===grid+'btnEdit');
  const editorRoot=state.wizard.root_tid+';ColumnsEditForm';
  const editor=s=>ready(s)&&isDeepStrictEqual(s.node_clustering.fields,expected)
   &&s.node_clustering.editor?.root_tid===editorRoot&&isDeepStrictEqual(s.node_clustering.editor.record_ids,[field.record_id]);
  state=await observe('owned normalization editor',editor);
  const picker=editorRoot+';cbxNormType';
  await click('open the normalization options',state,editor,field,element=>element.tid===picker+';trg_picker');
  const none=element=>element.label===label&&element.tid?.startsWith(picker+';boundlist;');
  state=await observe('observe the None option',s=>editor(s)&&s.ui.elements.some(none));
  await click('select the None option',state,editor,field,none);
  const edited=s=>editor(s)&&s.node_clustering.editor.norm_type===type;
  state=await observe('confirm None in the editor',edited);
  await click('apply the normalization change',state,edited,field,element=>element.tid===editorRoot+';btnApply');
  expected=expected.map(current=>current.record_id===field.record_id?{...current,norm_type:type}:current);
  state=await observe('confirm the complete normalization draft',gridReady);
 }
 return state.node_clustering.fields;
}

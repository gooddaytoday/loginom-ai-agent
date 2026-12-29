import {openPreparedWizard} from '../../packages/loginom-runtime/client/lib/node-wizard-open.mjs';
import {boundInputMappingConflict,closePreparedWizard,wizardCloseBinding} from '../../packages/loginom-runtime/client/lib/node-wizard-close.mjs';
import {matchesExpectedOutput} from './expected-outputs.mjs';

const need=(ok,code)=>{if(!ok)throw Error('COLD_EXECNODE_'+code);};
const sameExecNodeRef=(a,b)=>['document_id','workflow_id','node_id'].every(k=>typeof a?.[k]==='string'&&a[k]&&a[k]===b?.[k]);
const single=(matches,code)=>{need(matches.length===1,code);return matches[0];};
const labeled=(graph,type,label)=>graph.nodes.filter(n=>n.type===type&&n.label===label);

export function verifyExecNodeGraph(graph,want,proof){
 const owned=ref=>ref?.document_id===graph.document_id&&ref.workflow_id===graph.workflow_ref.workflow_id;
 const exec=single(labeled(graph,'control.exec_node',want.exec_node.label),'NODE');
 const candidates=graph.nodes.filter(n=>n.type==='transform.calculator'&&[want.base.label,want.decoy.label].includes(n.label));
 need(graph.complete===true&&owned(exec.ref)&&candidates.length===2&&new Set(candidates.map(n=>n.ref.node_id)).size===2
  &&proof.calculators.length===2&&sameExecNodeRef(proof.node,exec.ref),'OWNERS');
 const [base,decoy]=[want.base,want.decoy].map(spec=>single(candidates.filter(n=>owned(n.ref)&&n.label===spec.label
  &&proof.calculators.some(c=>sameExecNodeRef(c.node,n.ref)&&c.description===spec.description)),'CALCULATOR'));
 need(!sameExecNodeRef(base.ref,decoy.ref)&&sameExecNodeRef(proof.base_ref,base.ref)&&proof.vendor_id
  &&proof.save_own_configuration===false&&want.exec_node.save_own_configuration===false,'REFERENCED_VENDOR');
 const port=want.exec_node.input, source=single(labeled(graph,'imports.text',port.source_label),'NEW_IMPORT');
 need(owned(source.ref)&&exec.inputs.length===1&&exec.inputs[0]===proof.input.port&&proof.input.port===port.target_port
  &&exec.outputs.length===1&&exec.outputs[0]===proof.output.port&&proof.output.port===want.exec_node.output_port
  &&proof.input.port_guid&&proof.output.port_guid&&proof.input.port_guid!==proof.output.port_guid,'PORTS');
 const linked=(from,to,output=0,input=0)=>owned(from.ref)&&graph.links.filter(e=>e.target===to.ref.node_id&&e.input===input
  &&e.source===from.ref.node_id&&e.output===output).length===1;
 need(linked(source,exec,port.source_port,port.target_port)
  &&[[base,want.base],[decoy,want.decoy]].every(([n,s])=>linked(single(labeled(graph,'imports.text',s.upstream_label),'BASE_IMPORT'),n)),'LINKS');
 return {node:exec.ref,bases:[base.ref,decoy.ref],input:source.ref,output:proof.output,vendor_id:proof.vendor_id,save_own_configuration:false};
}

export async function observeSavedExecNode({graph,want,execute,channelFor,origin,load,onDispatch}){
 const node=single(labeled(graph,'control.exec_node',want.exec_node.label),'NODE').ref;
 const calculator_ids=graph.nodes.filter(n=>n.type==='transform.calculator'
  &&[want.base.label,want.decoy.label].includes(n.label)).map(n=>n.ref.node_id);
 const {makeExecNodeReadCode}=await load('client/lib/control-execnode-context.mjs');
 const proof=await execute(makeExecNodeReadCode({document_id:graph.document_id,workflow_ref:graph.workflow_ref,node},
  {origin,build:'7.4.2',deadline:Date.now()+30000,calculator_ids}));
 const audit=verifyExecNodeGraph(graph,want,proof);
 // Dynamic text imports only expose their columns after execution.
 const {createNodeExecutionProcedure}=await load('client/lib/node-execution-procedure.mjs');
 for(const label of new Set([want.base.upstream_label,want.decoy.upstream_label])){
  const {ref}=single(labeled(graph,'imports.text',label),'BASE_IMPORT');
  const driver=createNodeExecutionProcedure(channelFor(ref,'execnode-base-import'),ref,{allowDeactivate:true});
  await driver.prepare();
  onDispatch();
  await driver.launchGraph();
  await driver.identify();
  const execution=await driver.waitCompleted();
  need(execution.status==='completed'&&execution.verified===true&&execution.owner_verified===true,'IMPORT_EXECUTION_UNCONFIRMED');
 }
 for(const [i,ref] of audit.bases.entries()){
  const channel=channelFor(ref,'execnode-calculator');
  await openPreparedWizard(channel);
  let closingObservation;
  try{
   const owned=s=>s.prepared_node_context?.verified===true&&s.prepared_node_context.surface==='wizard'
    &&sameExecNodeRef(s.prepared_node_context,ref);
   const opened=await channel.observe({condition:'saved Calculator wizard',
    ready:s=>owned(s)&&['input_mapping','calculator'].includes(s.wizard?.stage)});
   if(opened.wizard.stage==='input_mapping'){
    const binding=wizardCloseBinding(opened);
    let advanceError;
    try{
     await channel.perform({condition:'advance saved Calculator to formulas',
      ready:s=>owned(s)&&s.wizard?.stage==='input_mapping',identity:s=>s.prepared_node_context,
      resolve:s=>{
       const next=single(s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';btnNext'
        &&e.enabled===true&&e.allowed_actions?.includes('wizard_step')),'CALCULATOR_NEXT_UNCONFIRMED');
       return {verb:'wizard_step',ref:next.ref,expected_stage:'calculator'};
      }});
    }catch(error){
     if(error.receipt?.status!=='AMBIGUOUS'||error.receipt.cleanup_complete!==true
      ||error.receipt.error?.code!=='WIZARD_STEP_NOT_CONFIRMED')throw error;
     advanceError=error;
    }
    const advanced=await channel.observe({condition:'Calculator formulas or owned lost-links question',wizardConfirmation:binding,
     ready:s=>owned(s)&&s.wizard?.stage==='calculator'||boundInputMappingConflict(s,binding)});
    if(boundInputMappingConflict(advanced,binding)){
     closingObservation=advanced;
     throw Error('COLD_EXECNODE_CALCULATOR_LOST_LINKS');
    }
    if(advanceError)throw advanceError;
   }
   const observed=await channel.observe({condition:'saved Calculator formula',readCalculator:true,
    ready:s=>owned(s)&&s.wizard?.stage==='calculator'&&s.node_calculator?.verified===true
     &&s.node_calculator.inventory_complete===true&&sameExecNodeRef(s.node_calculator.node_context,ref)});
   const expression=[want.base,want.decoy][i].expression;
   need(observed.node_calculator.expressions.some(e=>e.name==='Y'&&e.formula.replace(/\s+/g,'')===expression),'CALCULATOR_FORMULA');
  }finally{
   await closePreparedWizard(channel,{initialObservation:closingObservation});
  }
 }
 return audit;
}

export function verifyWarmExecNode(expected,events){
 const requireWarm=(ok,code)=>{if(!ok)throw Error('WARM_EXECNODE_'+code);};
 const spec=expected.execnode_stage1, output=expected.outputs[0];
 const operations=new Map();
 const checkpoints=[];
 for(const [index,event] of events.entries()){
  const {operation_id:id,phase,receipt}=event;
  if(phase==='node_apply_prepared'){
   requireWarm(!operations.has(id),'DUPLICATE_OPERATION');
   operations.set(id,{id,index,request:event.request,processes:[]});
  }
  const op=operations.get(id);
  if(!op)continue;
  if(phase==='node_target_checkpoint'&&event.target_state?.completed===true)op.graph=event.target_state.final_graph;
  if(phase==='node_phase_prepared'&&receipt?.phase==='finish'&&op.request.finish==='execute')op.executePrepared=true;
  if(phase==='node_phase_completed'&&receipt?.status==='verified'){
   if(receipt.phase==='finish')op.finish=receipt.value;
   if(receipt.phase==='execute')op.execution=receipt.value;
  }
  if(phase==='node_observation_sample'&&event.outcome?.status==='SUCCEEDED'&&event.outcome.output?.node_processes){
   op.processes.push(event.outcome.output.node_processes);
  }
  if(phase==='node_checkpoint'&&event.result?.status==='SUCCEEDED'&&event.result.cleanup_complete===true){
   checkpoints.push({op,index,result:event.result});
  }
 }
 requireWarm([...operations.values()].every(({request})=>request.target?.type!=='transform.calculator'
  ||request.finish!=='execute'),'BASE_EXECUTION_REQUESTED');
 const runs=checkpoints.filter(({op})=>op.request.target?.type==='control.exec_node'&&op.finish?.execution_started===true);
 requireWarm(runs.length===2,'TWO_EXECUTIONS_REQUIRED');
 requireWarm([...operations.values()].every(op=>op.request.target?.type==='imports.text'
  ||!(op.executePrepared||op.finish?.execution_started===true)||runs.some(run=>run.op===op)),'UNAUDITED_EXECUTE');
 const stages=[{file:spec.initial.input,rows:spec.initial.rows},{file:spec.replacement_input,rows:output.rows}];
 const proofs=runs.map(({op,result},i)=>{
  const {graph,execution,finish,request}=op;
  const {root_id,group_id,group_record_id}=finish.execution_group??{};
  const executionId=execution?.execution_id;
  requireWarm(execution?.status==='completed'&&execution.verified===true&&execution.owner_verified===true
   &&root_id&&group_id&&group_record_id&&execution.group_id===group_id
   &&executionId===result.node?.document_id+':'+root_id+':'+group_id&&finish.execution_id===executionId
   &&result.execution?.execution_id===executionId,'EXECUTION_UNVERIFIED');
  const current=graph?.nodes.filter(n=>n.type==='control.exec_node'&&n.label===spec.exec_node.label)??[];
  const imports=graph?.nodes.filter(n=>n.type==='imports.text'&&n.label===spec.exec_node.input.source_label)??[];
  const bases=graph?.nodes.filter(n=>n.type==='transform.calculator'&&[spec.base.label,spec.decoy.label].includes(n.label))??[];
  const incoming=graph?.links.filter(link=>link.target===result.node.node_id)??[];
  requireWarm(graph?.complete===true&&current.length===1&&imports.length===1&&bases.length===2
   &&[...current,...imports,...bases].every(n=>n.ref.document_id===graph.document_id&&n.ref.workflow_id===graph.workflow_ref.workflow_id)
   &&sameExecNodeRef(result.node,current[0].ref)&&sameExecNodeRef(request.target.ref,result.node)
   &&incoming.length===1&&incoming[0].source===imports[0].ref.node_id
   &&incoming[0].output===spec.exec_node.input.source_port&&incoming[0].input===spec.exec_node.input.target_port,'GRAPH_IDENTITY');
  const source=imports[0].ref;
  const configured=checkpoints.findLast(c=>c.index<op.index&&c.op.request.target.type==='imports.text'
   &&sameExecNodeRef(c.result.node,source)&&c.result.configuration?.status==='applied');
  const readback=configured?.result.configuration.readback;
  const file=readback?.source?.source_path?.split(/[\\/]/).at(-1);
  requireWarm(readback?.kind==='text_import'&&sameExecNodeRef(readback.node,source)
   &&(file===stages[i].file||file?.endsWith('-'+stages[i].file))
   &&(!i||runs[i-1].index<configured.op.index&&configured.op.request.target.kind==='existing'
    &&sameExecNodeRef(configured.op.request.target.ref,source)),'IMPORT_SOURCE_OR_IDENTITY');
  const port=result.output?.ports?.[0];
  requireWarm(result.output?.ports?.length===1&&result.output.execution_id===executionId
   &&port.port===output.output_port&&port.port_guid&&port.execution_id===executionId&&port.fresh===true
   &&port.freshness_basis==='completed_execution_port_source'
   &&matchesExpectedOutput(port,{...output,rows:stages[i].rows}),'OUTPUT_VALUES_OR_EXECUTION');
  const snapshot=op.processes.findLast(p=>p.verified===true&&p.inventory_complete===true&&p.show_completed===true
   &&p.root_id===root_id&&sameExecNodeRef(p.node_context,result.node)
   &&p.processes.some(g=>g.process_id===group_id&&g.record_id===group_record_id&&g.parent_id===null
    &&g.state==='completed'&&g.children_loaded===true)
   &&p.processes.some(child=>child.process_id===execution.process_id&&child.record_id===execution.process_record_id
    &&child.parent_id===group_id&&child.state==='completed'&&child.owner?.verified===true
    &&child.owner.node_id===result.node.node_id&&child.owner.source==='native_process_model_identity'));
  requireWarm(snapshot,'PROCESS_INVENTORY');
  const dependencies=snapshot.processes.filter(child=>child.process_id.startsWith(group_id+'.')
   &&child.record_id!==execution.process_record_id);
  // The runtime records native ownership for the requested child. Its only
  // allowed sibling is the uniquely labeled direct text import.
  requireWarm(dependencies.length<=1&&dependencies.every(child=>child.parent_id===group_id&&child.state==='completed'
   &&child.caption?.trim()===imports[0].label&&!bases.some(base=>base.label===imports[0].label)),'BASE_PROCESS');
  return {node:result.node,source,bases:bases.map(n=>n.ref),portGuid:port.port_guid,executionId};
 });
 const [first,second]=proofs;
 requireWarm(first.executionId!==second.executionId&&first.portGuid===second.portGuid
  &&sameExecNodeRef(first.node,second.node)&&sameExecNodeRef(first.source,second.source)
  &&first.bases.every(a=>second.bases.some(b=>sameExecNodeRef(a,b))),'IDENTITY_CHANGED');
 return {node_id:second.node.node_id,import_node_id:second.source.node_id,
  base_node_ids:second.bases.map(n=>n.node_id).sort(),port_guid:second.portGuid};
}

export function verifyExecNodeProcesses(audit,execution,journal){
 need(execution.verified===true&&execution.owner_verified===true&&execution.status==='completed'&&journal.complete===true
  &&execution.execution_id===audit.node.document_id+':'+journal.root_id+':'+journal.group_id
  &&execution.group_id===journal.group_id&&(!execution.group_record_id||execution.group_record_id===journal.group_record_id),'PROCESS_GROUP');
 need(new Set(journal.children.map(p=>p.record_id)).size===journal.children.length
  &&journal.children.every(p=>p.process_id.startsWith(journal.group_id+'.')&&p.node_id
   &&!audit.bases.some(n=>n.node_id===p.node_id)),'BASE_PROCESS');
 single(journal.children.filter(p=>p.node_id===audit.node.node_id&&p.record_id===execution.process_record_id
  &&p.process_id===execution.process_id),'OWN_PROCESS');
 return {execution_id:execution.execution_id,group_record_id:journal.group_record_id,base_nodes_executed:0};
}

export async function observeExecNodeProcesses(channel,execute,audit,execution){
 const snapshot=await channel.readExistingProcesses();
 const group=snapshot.processes?.find(p=>p.process_id===execution.group_id&&p.parent_id===null);
 need(snapshot.verified===true&&snapshot.inventory_complete===true&&snapshot.show_completed===true
  &&sameExecNodeRef(snapshot.node_context,audit.node)&&group?.children_loaded===true&&group.state==='completed','PROCESS_INVENTORY');
 const children=snapshot.processes.filter(p=>p.process_id.startsWith(group.process_id+'.'));
 const ids=await execute(`async page=>page.evaluate(${readProcessOwners.toString()},${JSON.stringify({root:snapshot.root_id,group,children,node:audit.node})})`);
 need(Array.isArray(ids)&&ids.length===children.length,'PROCESS_OWNERS');
 return verifyExecNodeProcesses(audit,execution,{complete:true,root_id:snapshot.root_id,group_id:group.process_id,
  group_record_id:group.record_id,children:children.map((p,i)=>({...p,node_id:ids[i]}))});
}

function readProcessOwners({root,group,children,node}){
 const views=[...document.querySelectorAll('[data-tid="ConsoleForm;ProgressForm;trpProgress;treepanel;tree"],[data-tid="MF;ConsoleForm;ProgressForm;trpProgress;treepanel;tree"]')];
 const view=views.length===1&&globalThis.Ext?.getCmp(views[0].id), tree=view?.getStore?.()?.getRoot?.();
 const form=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller?.FController;
 const nodes=form?.FDiagram?.FNodes?.FCollection;
 const groups=tree?.childNodes?.filter(r=>String(r.internalId)===group.record_id&&String(r.data?.id)===group.process_id);
 if(globalThis.__loginomDockPreparationV1?.id!==node.document_id||!nodes?.some(n=>n.FGuid===node.node_id)
  ||view?.el?.dom!==views[0]||String(tree?.internalId)!==root||groups?.length!==1)return null;
 const records=[];
 const collect=r=>{for(const child of r.childNodes??[]){records.push(child);collect(child);}};
 collect(groups[0]);
 if(records.length!==children.length)return null;
 return children.map(p=>{
  const record=records.find(r=>String(r.internalId)===p.record_id&&String(r.data?.id)===p.process_id);
  const owners=record?.data?.ModelNode?nodes.filter(n=>n.data===record.data.ModelNode):[];
  return owners.length===1?owners[0].FGuid:null;
 });
}

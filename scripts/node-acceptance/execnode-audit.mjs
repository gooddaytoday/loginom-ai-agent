import {openPreparedWizard} from '../../packages/loginom-runtime/client/lib/node-wizard-open.mjs';
import {closePreparedWizard} from '../../packages/loginom-runtime/client/lib/node-wizard-close.mjs';

const need=(ok,code)=>{if(!ok)throw Error('COLD_EXECNODE_'+code);};
const sameExecNodeRef=(a,b)=>a!=null&&b!=null&&['document_id','workflow_id','node_id'].every(k=>a[k]===b[k]);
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

export async function observeSavedExecNode({graph,want,execute,channelFor,origin,load}){
 const node=single(labeled(graph,'control.exec_node',want.exec_node.label),'NODE').ref;
 const calculator_ids=graph.nodes.filter(n=>n.type==='transform.calculator'
  &&[want.base.label,want.decoy.label].includes(n.label)).map(n=>n.ref.node_id);
 const {makeExecNodeReadCode}=await load('client/lib/control-execnode-context.mjs');
 const proof=await execute(makeExecNodeReadCode({document_id:graph.document_id,workflow_ref:graph.workflow_ref,node},
  {origin,build:'7.4.2',deadline:Date.now()+30000,calculator_ids}));
 const audit=verifyExecNodeGraph(graph,want,proof);
 for(const [i,ref] of audit.bases.entries()){
  const channel=channelFor(ref,'execnode-calculator');
  await openPreparedWizard(channel);
  const observed=await channel.observe({condition:'saved Calculator formula',readCalculator:true,ready:s=>s.node_calculator?.verified===true});
  await closePreparedWizard(channel);
  const expression=[want.base,want.decoy][i].expression;
  need(observed.node_calculator.expressions.some(e=>e.name==='Y'&&e.formula.replace(/\s+/g,'')===expression),'CALCULATOR_FORMULA');
 }
 return audit;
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
 const groups=tree?.childNodes?.filter(r=>r.internalId===group.record_id&&String(r.data?.id)===group.process_id);
 if(globalThis.__loginomDockPreparationV1?.id!==node.document_id||!nodes?.some(n=>n.FGuid===node.node_id)
  ||view?.el?.dom!==views[0]||String(tree?.internalId)!==root||groups?.length!==1)return null;
 const records=[];
 const collect=r=>{for(const child of r.childNodes??[]){records.push(child);collect(child);}};
 collect(groups[0]);
 if(records.length!==children.length)return null;
 return children.map(p=>{
  const record=records.find(r=>r.internalId===p.record_id&&String(r.data?.id)===p.process_id);
  const owners=record?.data?.ModelNode?nodes.filter(n=>n.data===record.data.ModelNode):[];
  return owners.length===1?owners[0].FGuid:null;
 });
}

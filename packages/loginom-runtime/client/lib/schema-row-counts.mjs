// Runs in the prepared Loginom page. Store the dependencies before Execute.
export function schemaRowCountEvent(event) {
 const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
 if(prep?.document!==document||prep.id!==event.documentId||location.origin!==event.origin||app?.Version!==event.build)return false;
 const reset=()=>{
  delete prep.schemaLaunches;
  delete prep.schemaPortReceipts;
  delete prep.pendingSchemaPortReceipt;
 };
 if(event.kind==='reset'){reset();return true;}
 const edits=prep.schemaNodeEdits??=new Map();
 const changed=id=>edits.set(id,(edits.get(id)??0)+1);
 if(event.kind==='settings'){
  changed(event.nodeId);
  return true;
 }
 const binding=event.binding,scope=binding.workflow_ref;
 if(binding.document_id!==prep.id||binding.node.document_id!==prep.id||binding.node.workflow_id!==scope.workflow_id)return false;
 const records=[...prep.receipts.values()].filter(r=>r.phase==='verified'&&r.workflowId===scope.workflow_id);
 const record=records.find(r=>r.nodeTargetWorkflowNode);
 const tabs=document.querySelectorAll('[data-tid='+JSON.stringify(scope.tab_tid)+']');
 if(!record||tabs.length!==1||tabs[0]!==record.tab||!record.tab.classList.contains('x-tab-active')
  ||records.some(r=>r.tab!==record.tab||r.packageNode!==record.packageNode))return false;
 const id=binding.node.node_id;
 if(event.kind==='confirmed'){
  const launch=prep.schemaLaunches?.get(id);
  if(launch?.operationId!==event.operationId)return false;
  launch.confirmed=true;
  return true;
 }
 if(event.kind!=='launch')return false;
 changed(id);
 const launches=prep.schemaLaunches??=new Map();
 launches.delete(id);
 const card=app.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab();
 const model=card?.Controller?.FController;
 const active=card?.Controller?.Node?.data?.node;
 let owner=active;
 for(let i=0;owner&&owner.ParentNode!==record.nodeTargetWorkflowNode&&i<32;i++)owner=owner.ParentNode;
 // The wizard owns the pre-Execute diagram last bound on the same workflow.
 const graph=model instanceof app.ModelForm;
 const owned=owner?.ParentNode===record.nodeTargetWorkflowNode&&owner.FGuid===id;
 const diagram=graph&&(active===record.nodeTargetWorkflowNode||owned)?model.FDiagram:owned?record.schemaDiagram:undefined;
 const nodes=diagram?.FNodes?.FCollection;
 if(!Array.isArray(nodes)||nodes.length>200||!Number.isSafeInteger(event.startedAt)||event.startedAt<0||event.startedAt>8.64e15)return false;
 const matches=nodes.filter(node=>node.FGuid===id);
 if(matches.length!==1)return false;
 const node=matches[0];
 if(!graph&&owner?.FModelNode!==node.data)return false;
 const read=()=>{
  const links=diagram.FLinks?.FCollection;
  if(!Array.isArray(links)||links.length>400)return;
  const incoming=new Map();
  for(const link of links){
   const target=link.FTargetPort?.parent;
   const entries=incoming.get(target)??[];
   entries.push(link);
   incoming.set(target,entries);
  }
  const upstream=new Set([node]),edges=new Map();
  for(const target of upstream)for(const link of incoming.get(target)??[]){
   const output=link.FSourcePort,input=link.FTargetPort,source=output?.parent;
   if(!source?.FGuid||!source.data||!output.FGuid||!input.FGuid)return;
   upstream.add(source);
   edges.set(link,[link.FCell,link.FGuid,source,source.FGuid,source.FCell,source.data,
    output,output.FGuid,output.FCell,output.data,input,input.FGuid,input.FCell,input.data]);
  }
  return {edges,upstream};
 };
 const before=read();
 if(!before)return false;
 const outputs=new Map();
 for(const link of diagram.FLinks.FCollection){
  const output=link.FSourcePort,input=link.FTargetPort,owner=input?.parent;
  if(output?.parent!==node||output.FType!==1||output.FSubType!==1||input?.FType!==0||input.FSubType!==1
   ||!input.data||!input.FGuid||!owner?.data||!owner.FGuid||input.FCell?.parent!==owner.FCell)continue;
  outputs.set(link,{output,outputGuid:output.FGuid,outputCell:output.FCell,outputData:output.data,
   input,owner,linkGuid:link.FGuid,linkCell:link.FCell,inputCell:input.FCell,inputData:input.data,inputGuid:input.FGuid,
   ownerCell:owner.FCell,ownerData:owner.data,ownerGuid:owner.FGuid});
 }
 const revisions=[...before.upstream].map(source=>[source.FGuid,edits.get(source.FGuid)]);
 let stale=false;
 const current=()=>{
  if(stale||prep.schemaLaunches!==launches||revisions.some(([guid,edit])=>edits.get(guid)!==edit))return false;
  const observed=read();
  stale=!observed||observed.edges.size!==before.edges.size||[...before.edges].some(([link,binding])=>{
   const edge=observed.edges.get(link);
   return !edge||binding.some((value,index)=>value!==edge[index]);
  });
  return !stale;
 };
 const dependencies=new Set([...before.upstream].map(source=>source.data));
 launches.set(id,{node,diagram,workflow:record.nodeTargetWorkflowNode,current,outputs,dependencies,
  invalidate:()=>{stale=true;},operationId:event.operationId,
  startedAt:event.startedAt,rootId:event.rootId,previousIds:event.previousIds,confirmed:false});
 // Manual Done and connection edits use the same rendered controls as Dock.
 const observer=Symbol.for('loginom-dock.schema-settings.v1');
 if(globalThis[observer]?.prep!==prep&&typeof document.addEventListener==='function'){
  if(globalThis[observer])document.removeEventListener('click',globalThis[observer].click,true);
  const click=gesture=>{
   if(!gesture.isTrusted||globalThis.__loginomDockPreparationV1!==prep||prep.document!==document)return;
   const control=gesture.target?.closest?.('[data-tid$=";WizrdMCF;btnDone"],[data-tid$=";WizrdMCF;btnExecute"],[data-tid$=";WizardModelConnectionForm;btnDone"],[data-tid$=";ModelForm;btnToggleActivateCurrent"]');
   if(!control||control.matches('[disabled],[aria-disabled="true"],.x-item-disabled'))return;
   const controller=app.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller;
   const active=controller?.Node?.data?.node;
   let owner,node=active;
   for(let i=0;node&&i<32;i++,node=node.ParentNode){
    if(!owner&&(app.ModelNodeTreeNode&&node instanceof app.ModelNodeTreeNode
     ||app.ModelServiceNodeTreeNode&&node instanceof app.ModelServiceNodeTreeNode))owner=node;
    if(node instanceof app.PackageTreeNode)break;
   }
   if(!node||![...prep.receipts.values()].some(r=>r.phase==='verified'&&r.packageNode===node))return;
   const tid=control.getAttribute('data-tid');
   if(tid.endsWith(';WizardModelConnectionForm;btnDone')){reset();return;}
   if(tid.endsWith(';btnToggleActivateCurrent')&&controller.FController instanceof app.ModelForm){
    const diagram=controller.FController.FDiagram;
    const selection=diagram?.FmxGraph?.getSelectionCells();
    if(selection?.length===1)owner=diagram.FNodes?.FCollection?.find(n=>n.FCell===selection[0]);
   }
   if(!owner?.FGuid)return;
   if(!tid.endsWith(';btnDone')&&prep.schemaLaunches?.get(owner.FGuid)?.confirmed===false)return;
   changed(owner.FGuid);
  };
  document.addEventListener('click',click,true);
  globalThis[observer]={prep,click};
 }
 return true;
}

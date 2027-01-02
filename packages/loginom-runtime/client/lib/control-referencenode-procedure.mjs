import {readPreparedNodeContext,validatePreparedNodeContext} from './node-context.mjs';

export function makeReferenceGraphCode(task){
 return `async page=>page.evaluate(${referenceBrowserStep.toString()},${JSON.stringify({...task,step:'graph'})})`;
}

export function makeReferenceSourceSelectionCode(binding,options){
 validatePreparedNodeContext(binding);
 return `async page=>{const step=${referenceBrowserStep.toString()};return (${selectReferenceSource.toString()})(page,${JSON.stringify({...binding,...options})},${readPreparedNodeContext.toString()},step)}`;
}

export function makeReferenceInspectionCode(binding,options){
 validatePreparedNodeContext(binding);
 return `async page=>{
  const context=await (${readPreparedNodeContext.toString()})(page,${JSON.stringify(binding)});
  if(context.verified!==true||context.surface!=='graph')throw Error('Owned Reference Node graph required');
  const result=await (${makeReferenceGraphCode({...binding,...options})})(page);
  return {status:'SUCCEEDED',verified:result.verified,cleanup_complete:true,effect_possible:false,node_context:context,reference:result.reference};
 }`;
}

export async function selectReferenceSource(page,task,readContext,step){
 const {document_id,workflow_ref,node}=task;
 const binding={document_id,workflow_ref,node};
 let effect=false,dispatchUncertain=false,owner;
 try{
  while(Date.now()<task.deadline){
   const context=await readContext(page,binding);
   if(context.verified!==true||context.surface!=='wizard'||context.output_port||context.input_port
    ||context.tid!==workflow_ref.prefix+';WizrdMCF'||owner&&JSON.stringify(context)!==owner)
    throw Error('The original Reference Node wizard is no longer owned');
   owner??=JSON.stringify(context);
   dispatchUncertain=!effect;
   const result=await page.evaluate(step,{...task,step:'select',check_only:effect});
   dispatchUncertain=false;
   if(result?.clicked)effect=true;
   if(result?.verified)return {status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:effect,
    node_context:context,source_node:result.source_node,source_port_guid:task.source_port_guid};
   await page.waitForTimeout(Math.min(100,Math.max(1,task.deadline-Date.now())));
  }
  throw Error('The Reference Node tree did not confirm one checked target within the original deadline');
 }catch(error){
  return {status:effect||dispatchUncertain?'AMBIGUOUS':'NOT_APPLIED',verified:false,cleanup_complete:false,
   effect_possible:effect||dispatchUncertain,error:String(error.message).slice(0,240)};
 }
}

// The wizard row is selected through its rendered checkbox. The graph path
// reads the committed engine target independently of the wizard selection.
export async function referenceBrowserStep(task){
 const need=(ok,message)=>{if(!ok)throw Error('Reference Node: '+message);};
 const one=(items,message)=>{need(items.length===1,message);return items[0];};
 const visible=e=>e&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
 const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')].filter(visible);
 const bg=globalThis.bg,app=bg?.app,prep=globalThis.__loginomDockPreparationV1,ref=task.workflow_ref;
 const main=app?.Application?.FInstance?.FMainForm,controller=main?.Items?.Workspace?.getActiveTab()?.Controller;
 const model=controller?.FController;
 const sameProxy=(a,b)=>a!=null&&b!=null&&(a===b||bg.ObjectEqualsCached?.(a,b)===true);
 need(Date.now()<task.deadline&&location.origin===task.origin&&app?.Version===task.build
  &&prep?.document===document&&prep.id===task.document_id,'prepared document changed');
 const records=[...prep.receipts.values()].filter(r=>r.phase==='verified'&&r.workflowId===ref.workflow_id&&r.nodeTargetWorkflowNode);
 const record=records[0],workflow=record?.nodeTargetWorkflowNode;
 const module=workflow?.ParentNode;
 const tab=one(exact(ref.tab_tid),'unique prepared tab required');
 need(workflow&&records.every(r=>r.nodeTargetWorkflowNode===workflow&&r.tab===record.tab&&r.packageNode===record.packageNode)
  &&tab===record.tab&&tab.classList.contains('x-tab-active')
  &&module?.FWorkflowNode===workflow&&module.ParentNode===record.packageNode,'prepared root workflow changed');
 const tree=controller.Node?.data?.node;
 const children=workflow.FSubNodes?.FItems;
 need(Array.isArray(children)&&children.length<=200,'root workflow inventory unavailable');
 const treeNode=id=>one(children.filter(n=>n.FGuid===id&&n.ParentNode===workflow&&n.FModelNode),'root node identity is missing or ambiguous');
 const uiBlocked=()=>[...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-mask,.x-mask-msg,.bg-mask-message')].some(visible);
 if(task.step==='select'){
  const owner=treeNode(task.node.node_id),source=treeNode(task.source_node.node_id);
  const root=one(exact(ref.prefix+';WizrdMCF'),'unique wizard root required');
  need(record.packageNode.ReadOnly===false&&(tree===owner||tree?.ParentNode===owner)
   &&model?.constructor?.name==='WizardModelComponentForm'&&model.FView?.el?.dom===root
   &&sameProxy(model.FModelNode,owner.FModelNode),'wrong wizard owner');
  if(uiBlocked())return null;
  const wizard=one((model.FWizardItems?.FItems??[]).map(item=>item.FWizard)
   .filter(w=>w?.constructor?.name==='ReferenceNodeComponentWizard'),'wrong wizard family');
  const panes=exact(ref.prefix+';WizrdMCF;ReferenceNodeComponentWizard;pnlNodesTree').filter(e=>root.contains(e));
  if(!panes.length)return null;
  const pane=one(panes,'ambiguous Reference Node tree owner');
  const panel=globalThis.Ext?.getCmp(pane.id)??wizard.Items?.pnlNodesTree;
  const isTree=c=>c?.getStore&&c?.getView&&visible(c.el?.dom)&&pane.contains(c.el.dom);
  const grid=panel?.el?.dom===pane&&(isTree(panel)?panel:one((panel.query?.('treepanel')??[]).filter(isTree),'ambiguous target tree'));
  const store=grid?.getStore(),rootRecord=store?.getRoot?.();
  if(!rootRecord||store.isLoading?.())return null;
  const filters=store.getFilters?.()?.getRange?.();
  const filtered=Array.isArray(filters)?filters.some(filter=>{
   const name=filter?.getProperty?.()??filter?._property??filter?.getId?.()??filter?._id;
   const value=filter?.getValue?.()??filter?._value;
   return !['text','description'].includes(name)||value!=null&&value!=='';
  }):store.isFiltered?.();
  need(!filtered,'clear the target tree filters before selecting a source by ID');
  const direct=rootRecord.childNodes??[];
  const wrapper=direct.length===1&&(direct[0].data?.hidden===true||direct[0].data?.root===true
   ||sameProxy(direct[0].data?.node,record.packageNode))?direct[0]:rootRecord;
  const branches=(wrapper.childNodes??[]).filter(r=>[r.data?.DisplayName,r.data?.text].includes('Текущий модуль'));
  if(wizard.FTreeViewPrepared===false&&!branches.length)return null;
  const branch=one(branches,'current module branch is missing or ambiguous');
  if(branch.isLoading?.())return null;
  if(branch.isExpanded?.()===false){
   if(!task.check_only)grid.expandNode(branch);
   return null;
  }
  const rows=branch.childNodes??[];
  need(rows.length<=200,'target tree exceeds the local inventory bound');
  const row=one(rows.filter(r=>sameProxy(r.data?.modelNode,source.FModelNode)),'source ID does not resolve to one selectable local row');
  need(typeof row.data.checked==='boolean','source row has no checkbox state');
  const checked=grid.getChecked();
  if(row.data.checked===true&&checked.length===1&&checked[0]===row)
   return {verified:true,source_node:{document_id:task.document_id,workflow_id:ref.workflow_id,node_id:source.FGuid}};
  if(task.check_only||row.data.checked)return null;
  const view=grid.getView(),rowDom=view.getNode(row);
  if(!rowDom||!visible(rowDom)){
   grid.ensureVisible(row,{select:false,focus:false});
   return null;
  }
  need(grid.el.dom.contains(rowDom)&&view.getRecord(rowDom)===row,'target row DOM does not own the source');
  const checkbox=one([...rowDom.querySelectorAll('[data-tid$=";TreeCheckbox"]')].filter(visible),'source checkbox missing or ambiguous');
  const rect=checkbox.getBoundingClientRect(),hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
  if(!checkbox.contains(hit)||checkbox.matches(':disabled,[aria-disabled="true"]'))return null;
  checkbox.click();
  return {clicked:true};
 }

 need(tree===workflow&&model instanceof app.ModelForm&&model.FDiagram?.FIsSubmodel!==true,'root workflow graph required');
 const diagram=model.FDiagram,graph=diagram?.FmxGraph;
 const canvas=one(exact(ref.prefix+';ModelForm;cmpDiagram'),'unique workflow canvas required');
 need(canvas===graph?.container&&!uiBlocked(),'owned quiet graph required');
 const nodes=diagram.FNodes?.FCollection;
 need(Array.isArray(nodes)&&nodes.length<=200,'native graph inventory unavailable');
 const scopedNode=id=>{
  const native=one(nodes.filter(n=>n.FGuid===id),'node missing or ambiguous in graph');
  need(sameProxy(native.data,treeNode(id).FModelNode),'node graph and workflow identities differ');
  return native;
 };
 const ports=n=>n.FPorts.flatMap(group=>group.FCollection).filter(p=>p.FSubType!==10&&!(p.FType===0&&p.FSubType===4));
 const output=n=>{
  const p=one(ports(n).filter(p=>p.FType===1),'exactly one output required');
  const e=graph.view.getState(p.FCell)?.shape?.node,tid=e?.getAttribute('data-tid'),images=e?.querySelectorAll('image');
  need(p.FSubType===1&&p.parent===n&&p.FCell.parent===n.FCell&&p.FGuid&&tid?.endsWith(';Output_Data-0')
   &&graph.container.contains(e)&&exact(tid).length===1&&images?.length===1,'table port 0 identity unavailable');
  const icon=(images[0].getAttribute('href')??images[0].getAttribute('xlink:href'))?.split('/').at(-1);
  return {guid:p.FGuid,active:['output_table_active.svg','output_table_active_no_automapping.svg'].includes(icon)};
 };
 const target=task.node&&scopedNode(task.node.node_id);
 let source=task.source_node&&scopedNode(task.source_node.node_id);
 if(target){
  need(target.FIconCls==='bg-vendor-icon-referencenode'&&ports(target).every(p=>p.FType===1),'invalid Reference Node ports');
  const component=await target.data.Component;
  need(bg.IBGReferenceNodeComponentEngine&&typeof globalThis.safeCast==='function','native reference engine unavailable');
  const engine=await globalThis.safeCast(await component.Engine,bg.IBGReferenceNodeComponentEngine);
  const selected=await engine?.ReferencedNode;
  need(prep===globalThis.__loginomDockPreparationV1&&main.Items.Workspace.getActiveTab()?.Controller===controller
   &&model===controller.FController&&canvas===graph.container&&nodes===diagram.FNodes.FCollection&&nodes.includes(target)&&!uiBlocked()
   &&Date.now()<task.deadline,'graph changed during native target read');
  if(!source)source=scopedNode(one(children.filter(n=>sameProxy(n.FModelNode,selected)),'saved source is not local').FGuid);
  need(nodes.includes(source)&&sameProxy(selected,source.data),'saved reference points to another node');
 }
 need(source?.FIconCls==='bg-vendor-icon-calcdata','source must be a same-workflow Calculator');
 const sourcePort=output(source),targetPort=target&&output(target);
 return {verified:true,reference:{
  source_node:{document_id:task.document_id,workflow_id:ref.workflow_id,node_id:source.FGuid},
  source_port_guid:sourcePort.guid,source_active:sourcePort.active,
  ...(targetPort?{reference_port_guid:targetPort.guid,reference_active:targetPort.active,input_port_count:0}:{}),
 }};
}

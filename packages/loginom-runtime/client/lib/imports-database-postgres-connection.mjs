import {readGraph} from './node-target-browser.mjs';
import {NODE_TYPES} from './node-contracts.mjs';
import {nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,nodePlacementGap,revealNodePlacement,samePlacementGraph} from './node-placement.mjs';
import {pollStudioUntil,studioBrowserRuntime} from './studio-ops/shared-browser.mjs';

export const POSTGRES_CONNECTION_ICON='bg-vendor-icon-postgresunidacdbconnection';

export function normalizePostgresGuid(value){
 const match=typeof value==='string'&&/^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
 return match&&Boolean(match[1])===Boolean(match[3])?match[2].toLowerCase():null;
}

async function postgresGuid(node,normalize){
 return normalize(await node?.Guid)??normalize(await node?.FConnectionNode?.Guid);
}

export async function selectPostgresConnection(rows,selector,linkedId,readId=node=>postgresGuid(node,normalizePostgresGuid),icon=POSTGRES_CONNECTION_ICON){
 const id=selector.connection_id?.replace(/[{}]/g,'').toLowerCase()??(selector.connection_label===undefined?linkedId:null);
 const matches=[];
 for(const row of rows){
  if(!id&&row.Title!==selector.connection_label)continue;
  const connectionId=await readId(row.Data??row);
  if(!id||connectionId===id)matches.push({row,connectionId});
 }
 if(matches.length!==1)throw Error(matches.length?'Connection selector is ambiguous':'Connection was not found in the current module');
 const [{row,connectionId}]=matches;
 if(row.IconCls!==icon||row.Group!=='PostgreSQL')throw Error('Selected connection is not PostgreSQL');
 if(!connectionId||linkedId&&connectionId!==linkedId)throw Error('Import already links to a different connection');
 if(typeof row.Title!=='string'||!row.Title.trim())throw Error('PostgreSQL connection label is empty');
 if(typeof row.ConnectionPath!=='string'||!row.ConnectionPath.trim())throw Error('PostgreSQL ConnectionPath is empty');
 if(row.ConnectionPath.length>2048||/[@;=\/\\\p{Cc}]/u.test(row.ConnectionPath))throw Error('PostgreSQL ConnectionPath is not a plain address');
 return {kind:'postgres',connection_id:connectionId,label:row.Title,connection_path:row.ConnectionPath};
}

export function makePostgresDatabaseConnectionCode(task){
 const deps=[readGraph,studioBrowserRuntime,pollStudioUntil,referenceErrorControl,readPostgresInventory,selectPostgresConnection,postgresGuid,
  nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,nodePlacementGap,revealNodePlacement,samePlacementGraph,
  visibleReferencePlacement,normalizePostgresGuid];
 return 'async page=>('+resolvePostgresDatabaseConnection.toString()+')(page,'+JSON.stringify(task)+','+
  [...deps.map(fn=>fn.toString()),JSON.stringify(NODE_TYPES),JSON.stringify(POSTGRES_CONNECTION_ICON)].join(',')+')';
}

// This procedure reads module cards and creates only a diagram reference.
async function resolvePostgresDatabaseConnection(page,t,read,runtime,poll,referenceErrorControl,inventory,select,readId,viewport,project,overflow,gap,reveal,sameGraph,visiblePlacement,normalize,types,icon){
 const guid=node=>readId(node,normalize);
 const need=(v,m)=>{if(!v)throw Error(m);};
 const remaining=()=>{const ms=t.deadline-Date.now();need(ms>0,'deadline elapsed');return ms;};
 const flow=t.workflow_ref, prefix=flow.prefix, graphTid=prefix+';ModelForm;cmpDiagram';
 const graphTask={request:{document_id:t.document_id,workflow_ref:flow},origin:t.origin,build:t.build,types};
 const find=tid=>page.locator('[data-tid='+JSON.stringify(tid)+']');
 const wait=(label,fn)=>poll(page,t.deadline,fn,{label});
 const quiet=()=>wait('quiet Studio surface',()=>page.evaluate('!('+runtime.toString()+')({}).classifyOverlays().hasBlockingOverlay'));
 const graph=()=>read(page,graphTask);
 const idle=g=>g.complete===true&&g.interaction_ready===true&&g.nodes.every(n=>n.locked===false);
 const same=(a,b)=>a&&idle(b)&&sameGraph({...a,dom_epoch:null},{...b,dom_epoch:null});
 const placementGraph=g=>{
  const connections=g.rest_connection_links??[];
  return {...g,nodes:g.nodes.map(({position,dom_epoch,...node})=>node),
   rest_connection_links:connections.map(({source,target,output,input})=>JSON.stringify([source,target,output,input])).sort(),
   foreign_links:g.foreign_links.filter(tid=>!connections.some(link=>link.tid===tid))};
 };
 const vendors=prefix+';ModelForm;pnlVendorsContainer;p.h;p.t';
 let owner,entryGraph,changed=false,navigating=false,palette=false,referenceRefused=false;
 try{
  owner=await page.evaluateHandle(({document_id,workflow_ref})=>{
   const prep=globalThis.__loginomDockPreparationV1;
   const r=[...(prep?.receipts.values()??[])].find(r=>r.phase==='verified'&&r.workflowId===workflow_ref.workflow_id&&r.nodeTargetWorkflowNode);
   const workflow=r?.nodeTargetWorkflowNode,module=workflow?.ParentNode;
   if(prep?.document!==document||prep.id!==document_id||!module?.FConnectionsNode||module.ParentNode!==r.packageNode)
    throw Error('Prepared module is unavailable');
   return {prep,workflow,module,connections:module.FConnectionsNode,pkg:r.packageNode,tab:r.tab};
  },t);
  const surface=async(expected)=>page.evaluate(({b,t,expected})=>{
   const app=globalThis.bg?.app, c=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab()?.Controller;
   const tabs=document.querySelectorAll('[data-tid='+JSON.stringify(t.workflow_ref.tab_tid)+']');
   if(globalThis.__loginomDockPreparationV1!==b.prep||b.prep.document!==document||b.pkg.ReadOnly!==false
    ||app.Version!==t.build||location.origin!==t.origin||tabs.length!==1||tabs[0]!==b.tab||!b.tab.classList.contains('x-tab-active'))
    throw Error('Prepared writable module changed');
   const node=c?.Node?.data?.node, view=c?.FController, kind=view?.constructor?.name;
   return (expected==='workflow'&&node===b.workflow&&kind==='ModelForm'
    ||expected==='module'&&node===b.module&&kind==='ListViewForm'
    ||expected==='connections'&&node===b.connections&&kind==='ConnectionsViewWizard'
    ||expected==='reference'&&node?.ParentNode===b.connections&&kind==='ConnectionsViewWizard')&&view.FView?.el?.dom?.isConnected===true;
  },{b:owner,t,expected});
  const ready=async expected=>{await wait(expected,()=>surface(expected));await quiet();};
  const click=async(tid,expected,double=false)=>{
   await quiet();need(await surface(expected),'Studio surface changed before navigation');
   const control=find(tid);
   need(await control.count()===1,'Studio control is missing or ambiguous');
   const timeout=remaining();
   if(double)await control.dblclick({timeout});else await control.click({timeout});
  };
  const entry=async label=>wait('module entry '+label,async()=>{
   const tids=await page.locator('[data-tid^='+JSON.stringify(prefix+';ListViewForm;cntTile;ListView;headercontainer;title_')+']:visible')
    .evaluateAll((els,name)=>els.filter(e=>e.textContent.trim()===name).map(e=>e.getAttribute('data-tid')),label);
   need(tids.length<=1,'Module entry is ambiguous');
   return tids[0];
  });
  const crumb=flow.navigation_path.at(-2)?.tid;
  const returnToWorkflow=async from=>{
   if(from!=='module'){await click(crumb,from);await ready('module');}
   await click(await entry(flow.navigation_path.at(-1).label),'module',true);
   await ready('workflow');navigating=false;
  };

  await ready('workflow');
  entryGraph=await graph();
  need(idle(entryGraph),'Complete idle graph required');
  let edge,linkedId,from='workflow';
  if(t.existing_target){
   const orphanError='Existing PostgreSQL link is orphaned. Use dock_connection_postgres_manage(action: "replace_reference").';
   const target=entryGraph.nodes.find(n=>n.ref.node_id===t.existing_target.node_id);
   need(target?.type==='imports.database'&&target.ref.document_id===t.document_id&&target.ref.workflow_id===flow.workflow_id,'Existing import identity changed');
   const edges=(entryGraph.rest_connection_links??[]).filter(e=>e.target===target.ref.node_id&&e.input==='connection:0');
   const tid=await page.evaluate(id=>{
    const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
    const node=d.FNodes.FCollection.find(n=>n.FGuid===id);
    return d.FmxGraph.view.getState(node?.FCell)?.shape?.node?.getAttribute('data-tid');
   },target.ref.node_id);
   need(tid?.startsWith(prefix+';Graph;'),'Existing import is not rendered');
   const suffix='|'+tid.slice((prefix+';Graph;').length)+'|Input_Connection-0';
   const occupied=entryGraph.foreign_links.filter(link=>link.endsWith(suffix));
   if(edges.length===0&&occupied.length===1&&occupied[0].startsWith(prefix+';Graph;')){
    const source=/^([^|]+)\|Output_Undefined-0\|[^|]+\|Input_Connection-0$/.exec(occupied[0].slice((prefix+';Graph;').length))?.[1];
    if(source&&await page.evaluate(({sourceTid,ids})=>{
     const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;
     return d.FNodes.FCollection.some(node=>ids.includes(node.FGuid)
      &&d.FmxGraph.view.getState(node.FCell)?.shape?.node?.getAttribute('data-tid')===sourceTid);
    },{sourceTid:prefix+';Graph;'+source,ids:entryGraph.nodes.filter(n=>n.type===icon).map(n=>n.ref.node_id)}))
     throw Error(orphanError);
   }
   need(occupied.length===edges.length&&edges.length<=1,'Existing connection input has an unrecognized or ambiguous link');
   edge=edges[0];
   if(edge){
    need(entryGraph.nodes.some(n=>n.ref.node_id===edge.source&&n.type===icon),'Existing connection is not PostgreSQL');
    const source=prefix+';Graph;'+edge.tid.slice((prefix+';Graph;').length).split('|')[0];
    navigating=true;
    const body=find(source);
    need(await body.count()===1,'Existing connection reference is ambiguous');
    const controls=find(source+';NodesControls').filter({visible:true});
    const hoverTarget=await controls.count()===1?controls:body;
    await hoverTarget.hover({timeout:remaining()});
    await click(source+';ReferenceInfo','workflow');
    const referenceOverlay=()=>page.evaluate('('+referenceErrorControl.toString()+')('+runtime.toString()+')');
    const end=Math.min(Date.now()+2200,t.deadline-350);
    let status;
    do{
     const overlay=await referenceOverlay();
     if(overlay.kind==='toast'||overlay.kind==='dialog'){
      const cleanupDeadline=Math.min(t.deadline,Date.now()+8000);
      if(overlay.kind==='dialog')
       await find(overlay.okTid).filter({visible:true}).click({timeout:Math.max(1,cleanupDeadline-Date.now())});
      await poll(page,cleanupDeadline,async()=>(await referenceOverlay()).kind==='clear',
       {label:'ReferenceInfo '+overlay.kind+' to disappear and Studio overlays to clear'});
      break;
     }
     if(overlay.kind==='clear'&&await surface('reference')){status='reference';break;}
     const delay=end-Date.now();
     if(delay>0)await page.waitForTimeout(Math.min(delay,80));
    }while(Date.now()<end);
    if(status!=='reference'){
     need((await referenceOverlay()).kind==='clear','ReferenceInfo left a visible Studio overlay');
     need(await surface('workflow'),'ReferenceInfo did not restore the original workflow');
     referenceRefused=true;
     throw Error(orphanError);
    }
    from='reference';await ready(from);
    linkedId=await page.evaluate('('+readId.toString()+')(bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.Node.data.node,'+normalize.toString()+')');
    if(!linkedId){
     await returnToWorkflow(from);
     throw Error('Existing reference does not identify a module connection');
    }
   }
  }

  navigating=true;
  await click(crumb,from);await ready('module');
  await click(await entry('Подключения'),'module',true);await ready('connections');
  let connection;
  try{
   connection=await page.evaluate('('+inventory.toString()+')('+select.toString()+','+'(node=>('+readId.toString()+')(node,'+normalize.toString()+')),'+JSON.stringify(t.connection)+','+JSON.stringify(linkedId??null)+','+JSON.stringify(icon)+')');
  }finally{await returnToWorkflow('connections');}
  need(same(entryGraph,await graph()),'Original graph changed during card lookup');

  let referenceId=edge?.source;
  if(!referenceId){
   const root=prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль';
   palette=true;
   const rows=page.locator('[data-tid^='+JSON.stringify(root+'>')+'][data-tid$=";TreeText"]:visible');
   try{
    if(!await find(root+';TreeText').isVisible())await click(prefix+';ModelForm;pnlConnectionsContainer;p.h;p.t','workflow');
    await wait('module connection palette',()=>find(root+';TreeText').isVisible());
    if(!await rows.count())await click(root+';TreeExpander','workflow');
    const sourceRow=await wait('unique connection palette item',async()=>{
     const entries=await rows.evaluateAll(async (els,exactGuid)=>{
      const controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;
      const render=controller.Items?.pnlConnections?.getView?.();
      return Promise.all(els.map(async el=>{
       const row=el.closest('[data-recordid]');
       const data=row&&render?.getRecord?.(row)?.data;
       const ids=exactGuid?[await data?.modelNode?.Guid]:data?await Promise.all([
        ...[data.modelNode,data.node,data.Data,data].flatMap(node=>[node?.Guid,node?.FConnectionNode?.Guid]),
        data.node,data.Data,data.guid,data.FGuid,data.connectionGuid,data.ConnectionGuid,data.objectGuid,data.nodeGuid,data.id,
       ]):[];
       return {ids:ids.filter(value=>typeof value==='string'),recordId:row?.getAttribute('data-recordid'),
        label:el.textContent.trim(),tid:el.getAttribute('data-tid')};
      }));
     },t.require_palette_guid===true);
     const ids=await Promise.all(entries.map(async entry=>{
      for(const value of entry.ids){
       const id=await guid({Guid:value});
       if(id)return id;
      }
      return null;
     }));
     const byGuid=t.require_palette_guid||ids.some(Boolean);
     const matches=entries.filter((entry,i)=>byGuid?ids[i]===connection.connection_id:entry.label===connection.label);
     need(matches.length<=1,byGuid?'Connection palette GUID is ambiguous':'Connection palette label is ambiguous');
     const [item]=matches;
     if(!item)return null;
     if(!byGuid)return rows.and(find(item.tid));
     need(item.recordId,'Connection palette record id is missing');
     return rows.and(page.locator('[data-recordid='+JSON.stringify(item.recordId)+'] [data-tid]'));
    });
    const canvas=find(graphTid);
    const guard=async()=>{remaining();await quiet();need(await surface('workflow')&&same(entryGraph,await graph()),'Graph changed before reference placement');};
    const requested={x:128,y:Math.max(64,...entryGraph.nodes.map(n=>n.position.y))+160};
    const placement=position=>page.evaluate('('+visiblePlacement.toString()+')('+JSON.stringify(graphTid)+','+JSON.stringify(position)+','+
     [viewport,project,overflow,gap].map(fn=>fn.toString()).join(',')+')');
    await guard();
    let {point,view,occupied}=await placement(requested);
    if(!point){
     const position=overflow(view,occupied,64,10000,64);
     need(position,'No free position for the connection reference');
     const shown=await reveal({page,root:canvas,position,prefix,guard,remaining,readViewport:viewport,project});
     need(shown.fully_visible,'Connection reference placement is outside the viewport');
     await guard();
     ({point}=await placement(position));
    }

    let previousBounds=null;
    const source=await wait('settled connection palette item',async()=>{
     const current=await sourceRow.isVisible()?await sourceRow.evaluate(e=>{
      if(e.closest('.x-tree-animator-wrap'))return null;
      e.scrollIntoView({block:'nearest'});
      const r=e.getBoundingClientRect();
      let left=Math.max(r.left,0),top=Math.max(r.top,0),right=Math.min(r.right,innerWidth),bottom=Math.min(r.bottom,innerHeight);
      for(let a=e.parentElement;a&&a!==document.documentElement;a=a.parentElement){
       const s=getComputedStyle(a),bounds=a.getBoundingClientRect();
       if(s.overflowX!=='visible'){left=Math.max(left,bounds.left);right=Math.min(right,bounds.right);}
       if(s.overflowY!=='visible'){top=Math.max(top,bounds.top);bottom=Math.min(bottom,bounds.bottom);}
      }
      if(right<=left||bottom<=top)return null;
      const x=(left+right)/2,y=(top+bottom)/2;
      return e.contains(document.elementFromPoint(x,y))?{x,y,bounds:[r.left,r.top,r.right,r.bottom]}:null;
     }):null;
     const settled=current&&previousBounds&&current.bounds.every((value,i)=>value===previousBounds[i]);
     previousBounds=current?.bounds??null;
     return settled?current:null;
    });
    await guard();
    remaining();
    need(point&&await sourceRow.evaluate((e,p)=>!e.closest('.x-tree-animator-wrap')&&e.contains(document.elementFromPoint(p.x,p.y)),source)
     &&await canvas.evaluate((e,p)=>e.contains(document.elementFromPoint(p.x,p.y)),point),'Connection drag controls are obscured');
    await page.mouse.move(source.x,source.y);
    changed=true;
    await page.mouse.down();
    try{await page.mouse.move(point.x,point.y,{steps:12});}finally{await page.mouse.up();}
    const added=await wait('PostgreSQL graph reference',async()=>{
     await quiet();
     const after=await graph();
     if(!idle(after))return null;
     const nodes=after.nodes.filter(n=>!entryGraph.nodes.some(old=>old.ref.node_id===n.ref.node_id));
     need(nodes.length<=1,'Unexpected graph additions');
     if(!nodes.length)return null;
     const [node]=nodes;
     need(node.type===icon,'Unexpected PostgreSQL reference or graph change');
     if(!node.other_ports.includes('Output_Connection-0'))return null;
     need(same(placementGraph(entryGraph),placementGraph({...after,nodes:after.nodes.filter(n=>n!==node)})),
      'Unexpected PostgreSQL reference or graph change');
     return node;
    });
    referenceId=added.ref.node_id;
   }finally{await click(vendors,'workflow');palette=false;await quiet();}
  }
  return {verified:true,cleanup_complete:true,effect_possible:changed,
   connection:{...connection,reference_node_id:referenceId},document_id:t.document_id,workflow_id:flow.workflow_id};
 }catch(error){
  if((!navigating||referenceRefused)&&!palette&&!changed&&entryGraph){
   const after=await graph().catch(()=>null);
   if(after&&same(entryGraph,after))return {verified:false,cleanup_complete:true,effect_possible:false,
    pre_target_checkpoint:{graph:after,postgres_refused:true},error:'PostgreSQL import: '+error.message};
   if(referenceRefused)error=Error('ReferenceInfo did not confirm the original graph');
  }
  return {verified:false,cleanup_complete:!entryGraph,effect_possible:changed||navigating||palette,error:'PostgreSQL import: '+String(error.message).slice(0,400)};
 }finally{await owner?.dispose();}
}

function referenceErrorControl(runtime){
 const ui=runtime({});
 const refusal='Невозможно найти исходный узел';
 const overlay=ui.classifyOverlays();
 const visibleDialogs=ui.all('[role="dialog"]');
 const [toast]=overlay.infoToasts;
 if(!overlay.hasBlockingOverlay&&overlay.infoToasts.length===1&&ui.text(toast).includes(refusal)
  &&visibleDialogs.every(el=>el===toast))return {kind:'toast'};
 if(!overlay.hasBlockingOverlay&&!overlay.infoToasts.length&&!visibleDialogs.length)return {kind:'clear'};

 const blocked={kind:'blocked'};
 const [dialog]=overlay.dialogs;
 if(overlay.dialogs.length!==1||overlay.infoToasts.length||visibleDialogs.some(el=>el!==dialog))return blocked;
 const controls=ui.all('[data-tid]',dialog);
 const ok=ui.one(controls.filter(el=>/^msgbox(?:-\d+)?;tlb;ok$/.test(el.getAttribute('data-tid'))),'MessageBox OK');
 const dialogTid=dialog.getAttribute('data-tid');
 if(!ok||(dialogTid!==null&&!/^msgbox(?:-\d+)?$/.test(dialogTid)))return blocked;
 const card=globalThis.bg?.app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab();
 const root=card?.el?.dom;
 const maskedRoot=root?.closest('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')??root;
 if(ui.classifyOverlays({expectedModal:dialog,ownedWizard:maskedRoot}).hasBlockingOverlay)return blocked;

 const okTid=ok.getAttribute('data-tid');
 const content=suffix=>controls.find(el=>el.getAttribute('data-tid')===okTid.replace('tlb;ok',suffix));
 const cfg=ui.native(dialog)?.cfg;
 const message=ui.text(content('cnt;cnt;cmp'))||ui.text(content('cnt;cnt'))||cfg?.message||cfg?.msg;
 if(message!==refusal||ui.text(ok)!=='OK'||!ui.hitPoint(ok)||ui.exact(okTid).length!==1)return blocked;
 return {kind:'dialog',okTid};
}

function visibleReferencePlacement(tid,requested,viewport,project,overflow,gap){
 const canvases=document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
 if(canvases.length!==1)throw Error('Connection canvas is missing or ambiguous');
 const [canvas]=canvases;
 const view=viewport(canvas);
 const occupied=[...canvas.querySelectorAll('[data-tid*=";Graph;"]')]
  .map(el=>el.getBoundingClientRect().toJSON()).filter(r=>r.width>0&&r.height>0);
 const free=p=>p.x>=Math.max(0,view.x)+72&&p.x<Math.min(view.x+view.width,view.viewportWidth)-96
  &&p.y>=Math.max(0,view.y)+56&&p.y<Math.min(view.y+view.height,view.viewportHeight)-72
  &&gap(view,p,occupied)&&canvas.contains(document.elementFromPoint(p.x,p.y));
 const position=overflow(view,occupied,64,10000,0,requested,free);
 return {point:position?project(view,position):null,view,occupied};
}

async function readPostgresInventory(select,readId,selector,linkedId,icon){
 const controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
 const view=controller.FController, store=bg.ext.GetStoreSource(view.Store), range=store?.getRange?.();
 if(view?.constructor?.name!=='ConnectionsViewWizard'||!Array.isArray(range)||range.length!==store.getCount?.()
  ||store.getTotalCount?.()>range.length||store.isLoading?.()||view.Store.isLoading?.()
  ||store.isBufferedStore||view.Store.isBufferedStore||view.Store.getRemoteFilter?.()||view.Store.getProxy?.()?.enablePaging)
  throw Error('Complete module connection inventory required');
 const selected=await select(range.map(r=>r.data),selector,linkedId,readId,icon);
 if(controller.FController!==view||bg.ext.GetStoreSource(view.Store)!==store||range.length!==store.getCount()
  ||!range.every((record,i)=>store.getAt(i)===record))throw Error('Module connections changed during lookup');
 return selected;
}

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

export async function readPostgresReferenceBinding(node,connectionsNode,guid,readId){
 const data=await node.GetData?.()??node.data;
 const component=await data?.Component;
 const cast=globalThis.bg?.IBGReferenceNodeComponent;
 if(component&&cast&&typeof globalThis.safeCast==='function'){
  const reference=await globalThis.safeCast(component,cast);
  const engine=await reference?.Engine;
  if(engine&&'ReferencedNode' in engine){
   // A deleted card can leave its old GUID on the canvas reference.
   const referenced=await engine.ReferencedNode;
   if(referenced==null)return {status:'orphan',connection_id:null};
   const connection_id=guid(referenced)??await readId(referenced);
   if(!connection_id)throw Error('PostgreSQL reference identity unavailable');
   const parent=await referenced.ParentNode;
   return {status:'live',connection_id,in_current_module:connectionsNode&&parent!=null?parent===connectionsNode:null};
  }
 }
 if(node.FConnectionNode===null||data?.FConnectionNode===null)return {status:'orphan',connection_id:null};
 const stored=guid(await node.FReferenceGuid)??guid(await node.FConnectionNode?.Guid)
  ??guid(await data?.FReferenceGuid)??guid(await data?.FConnectionNode?.Guid);
 if(stored)return {status:'known',connection_id:stored};
 const source=await (data?.SourceNode??node.SourceNode);
 const connection_id=guid(source)??await readId(source);
 if(!connection_id)throw Error('PostgreSQL reference identity unavailable');
 return {status:'known',connection_id};
}

export async function selectPostgresConnection(rows,selector,linkedId,readId=node=>postgresGuid(node,normalizePostgresGuid),icon=POSTGRES_CONNECTION_ICON){
 const id=selector.connection_id?.replace(/[{}]/g,'').toLowerCase()??(selector.connection_label===undefined?linkedId:null);
 if(linkedId&&id&&id!==linkedId)throw Error('Import already links to a different connection');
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
 const deps=[readGraph,studioBrowserRuntime,pollStudioUntil,readPostgresReferenceBinding,readPostgresInventory,selectPostgresConnection,postgresGuid,
  nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,nodePlacementGap,revealNodePlacement,samePlacementGraph,
  visibleReferencePlacement,normalizePostgresGuid];
 return 'async page=>('+resolvePostgresDatabaseConnection.toString()+')(page,'+JSON.stringify(task)+','+
  [...deps.map(fn=>fn.toString()),JSON.stringify(NODE_TYPES),JSON.stringify(POSTGRES_CONNECTION_ICON)].join(',')+')';
}

// This procedure reads module cards and creates only a diagram reference.
async function resolvePostgresDatabaseConnection(page,t,read,runtime,poll,readBinding,inventory,select,readId,viewport,project,overflow,gap,reveal,sameGraph,visiblePlacement,normalize,types,icon){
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
 let owner,entryGraph,changed=false,navigating=false,palette=false;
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
    ||expected==='connections'&&node===b.connections&&kind==='ConnectionsViewWizard')&&view.FView?.el?.dom?.isConnected===true;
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
  const orphanError='Existing PostgreSQL link is orphaned. Use dock_connection_postgres_manage(action: "replace_reference").';
  const otherModuleError='Existing PostgreSQL link belongs to another module';
  let edge,binding;
  if(t.existing_target){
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
    const readWorkflowBinding=(source,readBinding,normalize,readId)=>{
     const controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
     const nodes=controller.FController.FDiagram.FNodes.FCollection.filter(node=>node.FGuid===source);
     if(nodes.length!==1)throw Error('PostgreSQL reference identity unavailable');
     return readBinding(nodes[0],controller.Node.data.node.ParentNode?.FConnectionsNode,normalize,node=>readId(node,normalize));
    };
    binding=await page.evaluate('('+readWorkflowBinding.toString()+')('+
     [JSON.stringify(edge.source),readBinding,normalize,readId].join(',')+')');
    if(binding.status==='orphan')throw Error(orphanError);
    if(binding.status==='live'&&binding.in_current_module===false)throw Error(otherModuleError);
   }
  }

  navigating=true;
  await click(crumb,'workflow');await ready('module');
  await click(await entry('Подключения'),'module',true);await ready('connections');
  let connection;
  try{
   connection=await page.evaluate('('+inventory.toString()+')('+select.toString()+','+
    '(node=>('+readId.toString()+')(node,'+normalize.toString()+')),'+JSON.stringify(t.connection)+','+
    JSON.stringify(binding?.connection_id??null)+','+JSON.stringify(icon)+','+
    JSON.stringify(binding?.status==='live'?otherModuleError:orphanError)+')');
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
  if(!navigating&&!palette&&!changed&&entryGraph){
   const after=await graph().catch(()=>null);
   if(after&&same(entryGraph,after))return {verified:false,cleanup_complete:true,effect_possible:false,
    pre_target_checkpoint:{graph:after,postgres_refused:true},error:'PostgreSQL import: '+error.message};
  }
  return {verified:false,cleanup_complete:!entryGraph,effect_possible:changed||navigating||palette,error:'PostgreSQL import: '+String(error.message).slice(0,400)};
 }finally{await owner?.dispose();}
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

async function readPostgresInventory(select,readId,selector,linkedId,icon,missingLinkError){
 const controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
 const view=controller.FController, store=bg.ext.GetStoreSource(view.Store), range=store?.getRange?.();
 if(view?.constructor?.name!=='ConnectionsViewWizard'||!Array.isArray(range)||range.length!==store.getCount?.()
  ||store.getTotalCount?.()>range.length||store.isLoading?.()||view.Store.isLoading?.()
  ||store.isBufferedStore||view.Store.isBufferedStore||view.Store.getRemoteFilter?.()||view.Store.getProxy?.()?.enablePaging)
  throw Error('Complete module connection inventory required');
 const rows=range.map(r=>r.data);
 try{
  if(linkedId){
   const ids=await Promise.all(rows.map(row=>readId(row.Data??row)));
   if(!ids.includes(linkedId))throw Error(missingLinkError);
  }
  return await select(rows,selector,linkedId,readId,icon);
 }finally{
  if(controller.FController!==view||bg.ext.GetStoreSource(view.Store)!==store||range.length!==store.getCount()
   ||!range.every((record,i)=>store.getAt(i)===record))throw Error('Module connections changed during lookup');
 }
}

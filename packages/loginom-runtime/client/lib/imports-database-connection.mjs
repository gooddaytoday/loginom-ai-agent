import {observeLinkGraph,readGraph} from './node-target-browser.mjs';
import {NODE_TYPES} from './node-contracts.mjs';
import {nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,revealNodePlacement,samePlacementGraph} from './node-placement.mjs';
import {createdDatabaseTile,inspectDatabaseTiles,removeCreatedDatabaseTile} from './imports-database-tile-release.mjs';

// Fixed native UI procedure, invoked under the node operation's existing gate,
// journal and browser receipt. No connection RPC or Loginom mutation API is used.
export function makeDatabaseConnectionCode(task){return `async page=>(${databaseConnectionCapability.toString()})(page,${JSON.stringify(task)},${readGraph.toString()},${revealNodePlacement.toString()},${nodePlacementViewport.toString()},${nodePlacementPoint.toString()},${nodePlacementOverflow.toString()},${samePlacementGraph.toString()},${JSON.stringify(NODE_TYPES)},${createdDatabaseTile.toString()},${inspectDatabaseTiles.toString()},${removeCreatedDatabaseTile.toString()})`;}
export async function databaseConnectionCapability(page,t,readPlacementGraph=readGraph,reveal=revealNodePlacement,readViewport=nodePlacementViewport,project=nodePlacementPoint,overflow=nodePlacementOverflow,sameGraph=samePlacementGraph,types=NODE_TYPES,identifyTile=createdDatabaseTile,inspectTiles=inspectDatabaseTiles,removeTile=removeCreatedDatabaseTile){
 const need=(v,m)=>{if(!v)throw Error('Database connection: '+m);};
 // The deadline error names the wait that consumed it.
 let waiting=null;
 const remaining=()=>{const ms=t.deadline-Date.now();need(ms>0,'operation deadline exceeded'+(waiting?' while waiting for '+waiting:''));return ms;};
 // The scenario map, once opened, keeps a hidden second drawing of every node under the same names: look for graph parts on the canvas only.
 const find=tid=>page.locator((tid.startsWith(t.workflow_ref.prefix+';Graph;')?'[data-tid='+JSON.stringify(t.workflow_ref.prefix+';ModelForm;cmpDiagram')+'] ':'')+'[data-tid='+JSON.stringify(tid)+']');
 const owner=await page.evaluateHandle(t=>{
  const p=globalThis.__loginomDockPreparationV1;
  const r=[...(p?.receipts.values()??[])].find(r=>r.phase==='verified'&&r.workflowId===t.workflow_ref.workflow_id&&r.nodeTargetWorkflowNode);
  if(p?.document!==document||p.id!==t.document_id||!r)throw Error('Prepared workflow is unavailable');
  return {p,r,workflow:r.nodeTargetWorkflowNode,module:r.nodeTargetWorkflowNode.ParentNode,packageNode:r.packageNode,tab:r.tab};
 },t);
 let effect=false,placementNavigation,reusedReference,sourceConnectionId,deactivationLabel;
 const reportError=message=>deactivationLabel
  ?'SQLite connection '+JSON.stringify(deactivationLabel)+' may have been deactivated. Restoration of its prior activity is unconfirmed. '+message
  :message;
 try{
  const guard=async()=>{
   remaining();need(await page.evaluate(({b,t})=>{
    const p=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
    const active=app?.Application?.FInstance?.FMainForm?.Items?.Workspace?.getActiveTab();
    const tabs=document.querySelectorAll('[data-tid='+JSON.stringify(t.workflow_ref.tab_tid)+']');
    if(p!==b.p||p.document!==document||p.id!==t.document_id||location.origin!==t.origin||app.Version!==t.build||tabs.length!==1||tabs[0]!==b.tab||!b.tab.classList.contains('x-tab-active'))return false;
    let n=active?.Controller?.Node?.data?.node;let module=false,packageNode=false;
    for(let i=0;n&&i<32;i++,n=n.ParentNode){if(n===b.module)module=true;if(n===b.packageNode){packageNode=true;break;}}
    return module&&packageNode;
   },{b:owner,t}),'package, module or active tab changed');
  };
  const wait=async(label,read)=>{
   const outer=waiting;waiting=label;
   try{
    while(remaining()>0){await guard();const v=await read();if(v)return v;await page.waitForTimeout(Math.min(80,remaining()));}
    throw Error('Database connection: '+label+' did not settle');
   }finally{waiting=outer;}
  };
  const point=async locator=>{
   need(await locator.count()===1,'control is missing or ambiguous');
   // A long tree label can be wider than its clipping panel: aim at the centre
   // of the part visible in the viewport and every clipping ancestor. A fully
   // visible control keeps its own centre; the hit-test below is unchanged.
   return locator.evaluate(e=>{if(e.closest('.x-tree-animator-wrap'))throw Error('SQLite tree row is still animating');const r=e.getBoundingClientRect();
    let left=Math.max(r.left,0),top=Math.max(r.top,0),right=Math.min(r.right,innerWidth),bottom=Math.min(r.bottom,innerHeight);
    for(let a=e.parentElement;a&&a!==document.documentElement;a=a.parentElement){const s=getComputedStyle(a);if(s.overflowX==='visible'&&s.overflowY==='visible')continue;
     const c=a.getBoundingClientRect();if(s.overflowX!=='visible'){left=Math.max(left,c.left);right=Math.min(right,c.right);}if(s.overflowY!=='visible'){top=Math.max(top,c.top);bottom=Math.min(bottom,c.bottom);}}
    const x=(left+right)/2,y=(top+bottom)/2,hit=right>left&&bottom>top?document.elementFromPoint(x,y):null;
    if(r.width<=0||r.height<=0||right<=left||bottom<=top||x<0||y<0||x>=innerWidth||y>=innerHeight||!hit||!(hit===e||e.contains(hit))||e.closest('.x-item-disabled,.x-btn-disabled'))throw Error('SQLite control is not reachable: '+e.closest('[data-tid]')?.getAttribute('data-tid'));return {x,y};});
  };
  const quiet=()=>wait('loading mask',()=>page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible').count().then(n=>n===0));
  const click=async(tid,double=false)=>{await quiet();const p=await wait('reachable '+tid,async()=>{try{return await point(find(tid));}catch{return null;}});await guard();effect=true;
   // The accordion can move this small expander after the coordinate read.
   // Wait for its native click target to be stable before the sole expansion.
   if(tid.endsWith(';TreeExpander'))await find(tid).click({timeout:remaining()});
   else await page.mouse[double?'dblclick':'click'](p.x,p.y);};
  // Ext retains visible editor containers while their input is still hidden or
  // zero-sized. Wait for this exact input's hit-test before the sole fill.
  const reachableInput=tid=>wait('reachable input '+tid,async()=>{try{return await point(find(tid).locator('input'));}catch{return null;}});
  const fill=async(tid,value,key='Tab')=>{await quiet();await reachableInput(tid);await guard();const input=find(tid).locator('input');effect=true;await input.fill(value,{timeout:remaining()});await guard();await input.press(key,{timeout:remaining()});};
  const committed=(tid,value)=>wait('committed input '+tid,()=>find(tid).evaluate((e,value)=>{const control=Ext.getCmp(e.id);return control?.el?.dom===e&&control.value===value&&control.lastValue===value;},value));
  const openSettings=async()=>{
   const opening=await page.evaluateHandle(form=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
    const roots=document.querySelectorAll('[data-tid='+JSON.stringify(form)+']');
    if(c.FController.constructor.name!=='ConnectionsViewWizard'||roots.length!==1||c.FController.FView.el.dom!==roots[0])throw Error('Connection list owner differs');
    return {controller:c.FController,node:c.Node.data.node,root:roots[0]};},form);
   try{
    await click(form+';tbrActions;btnConfigConnection');
    const result=await wait('connection wizard or deactivation question',async()=>{
     if(await resolveFields()&&await find(fields+'pedDatabasePath;ValueControl').locator('input').isVisible())return 'wizard';
     return await page.locator('.x-window:visible').count()?'question':null;
    });
    if(result==='question'){
     const question=await page.evaluateHandle(({b,t})=>{
      const visible=e=>e.checkVisibility({checkVisibilityCSS:true}),normalize=s=>s.replace(/\s+/g,' ').trim();
      const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
      const dialogs=[...document.querySelectorAll('.x-window')].filter(visible),dialog=dialogs[0],native=dialog&&Ext.getCmp(dialog.id);
      const text='Loginom '+t.build+' Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет';
      if(c.FController!==b.controller||c.Node.data.node!==b.node||!b.root.isConnected||dialogs.length!==1||native?.el?.dom!==dialog||normalize(dialog.innerText)!==text)throw Error('Connection deactivation question differs');
      const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(t.workflow_ref.prefix+';cnrNaviMode;b.s_')+']')];
      const nodeElement=crumbs.at(-2),wizardElement=crumbs.at(-1),nc=nodeElement&&Ext.getCmp(nodeElement.id),wc=wizardElement&&Ext.getCmp(wizardElement.id);
      const node=nc?._node?.data?.node,wizardNode=wc?._node?.data?.node;
      if(normalize(nodeElement?.textContent??'')!==normalize(t.connection.name)||normalize(wizardElement?.textContent??'')!=='Настройка'||nc.el.dom!==nodeElement||wc.el.dom!==wizardElement||wizardNode.ParentNode!==node||node.ParentNode!==b.node)throw Error('Pending connection wizard owner differs');
      let yes;const boxes=new Set();
      for(const [key,label] of Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'})){
       // The shared MessageBox is numbered (msgbox-1) after Loginom's native error box took the plain tid; a hidden one never counts.
       const es=[...document.querySelectorAll('[data-tid^="msgbox"]')].filter(x=>new RegExp('^msgbox(?:-\\d+)?;tlb;'+key+'$').test(x.getAttribute('data-tid')??'')&&visible(x)),e=es[0],control=e&&Ext.getCmp(e.id);
       if(es.length!==1||!dialog.contains(e)||normalize(e.textContent)!==label||control?.el?.dom!==e||control.disabled)throw Error('Connection confirmation controls differ');
       boxes.add(e.getAttribute('data-tid').split(';')[0]);
       if(key==='yes')yes=e;
      }
      if(boxes.size!==1)throw Error('Connection confirmation controls differ');
      return {dialog,native,yes,yesTid:yes.getAttribute('data-tid'),nodeElement,wizardElement,node,wizardNode,text,controller:c.FController,tree:b.node};
     },{b:opening,t});
     try{
      const yesTid=await page.evaluate(q=>q.yesTid,question);need(/^msgbox(?:-\d+)?;tlb;yes$/.test(yesTid??''),'Connection confirmation controls differ');
      const p=await point(find(yesTid));await guard();
      need(await page.evaluate(q=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;return q.dialog.isConnected&&Ext.getCmp(q.dialog.id)===q.native&&q.native.el.dom===q.dialog&&q.dialog.innerText.replace(/\s+/g,' ').trim()===q.text&&q.yes.isConnected&&q.dialog.contains(q.yes)&&Ext.getCmp(q.yes.id)?.disabled!==true&&c.FController===q.controller&&c.Node.data.node===q.tree&&Ext.getCmp(q.nodeElement.id)?._node?.data?.node===q.node&&Ext.getCmp(q.wizardElement.id)?._node?.data?.node===q.wizardNode&&q.wizardNode.ParentNode===q.node;},question),'Connection confirmation changed before click');
      // Record the possible effect before dispatch, including a lost reply.
      deactivationLabel=t.connection.name;
      effect=true;await page.mouse.click(p.x,p.y);
     }finally{await question.dispose();}
    }
    await wait('SQLite connection fields',resolveFields);await reachableInput(fields+'pedDatabasePath;ValueControl');await quiet();
   }finally{await opening.dispose();}
  };
  const moduleCrumb=t.workflow_ref.navigation_path.at(-2),moduleTid=moduleCrumb.tid;
  const form=t.workflow_ref.prefix+';ConnectionsViewWizard',wizard=t.workflow_ref.prefix+';WizardModelConnectionForm';
  const graphTid=t.workflow_ref.prefix+';ModelForm;cmpDiagram';
  const graphTask={request:{document_id:t.document_id,workflow_ref:t.workflow_ref},origin:t.origin,build:t.build,types};
  const idleGraph=g=>g.complete===true&&g.interaction_ready===true&&g.document_id===t.document_id
   &&JSON.stringify(g.workflow_ref)===JSON.stringify(t.workflow_ref)&&g.nodes.every(n=>n.locked===false);
  const graphShape=({dom_epoch,nodes,...g})=>JSON.stringify({...g,nodes:nodes.map(({dom_epoch,...n})=>n)});
  const moduleEntry=label=>wait('module entry '+label,async()=>{
   const es=await page.locator('[data-tid^='+JSON.stringify(t.workflow_ref.prefix+';ListViewForm;cntTile;ListView;headercontainer;title_')+']').evaluateAll((es,label)=>es.filter(e=>e.textContent.trim()===label).map(e=>e.getAttribute('data-tid')),label);
   return es.length===1?es[0]:null;
  });
  const returnToWorkflow=async()=>{
   await click(await moduleEntry(t.workflow_ref.navigation_path.at(-1).label),true);
   await wait('original workflow graph',()=>find(graphTid).isVisible());await quiet();
  };
  await quiet();
  const entryGraph=await readPlacementGraph(page,graphTask);
  need(idleGraph(entryGraph),'complete idle graph required before opening connections');
  const refusalCheckpoint=async(checkpoint,error)=>{
   const graph=await readPlacementGraph(page,graphTask);
   need(idleGraph(graph)&&graphShape(entryGraph)===graphShape(graph),'original idle graph changed after connections refusal');
   if(deactivationLabel)throw Error(error);
   return {verified:false,cleanup_complete:true,effect_possible:true,pre_target_checkpoint:{graph,...checkpoint},error};
  };
  // The SQLite settings page tid is resolved from its own unique path field.
  let fields=null;
  const resolveFields=async()=>{
   const tids=await page.locator('[data-tid^='+JSON.stringify(wizard+';')+'][data-tid$=";pedDatabasePath;ValueControl"]').evaluateAll(es=>es.filter(e=>e.getBoundingClientRect().width>0).map(e=>e.getAttribute('data-tid')));
   if(tids.length!==1)return null;fields=tids[0].slice(0,-'pedDatabasePath;ValueControl'.length);return fields;
  };
  const sameSource=(a,b)=>!!a&&!!b&&a.Module===b.Module&&a.Instance===b.Instance;
  // The connection a reference on the canvas stands for: remembered from this session, or opened through the reference itself.
  const referenceSource=async node_id=>{
   const known=t.known_references?.find(k=>k.node_id===node_id);if(known)return {id:known.source};
   const tid=await page.evaluate(id=>{const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;const ns=d.FNodes.FCollection.filter(n=>n.FGuid===id);if(ns.length!==1||ns[0].FIconCls!=='bg-vendor-icon-sqliteunidacdbconnection')throw Error('SQLite connection reference changed');return d.FmxGraph.view.getState(ns[0].FCell)?.shape?.node?.getAttribute('data-tid');},node_id);
   need(tid?.startsWith(t.workflow_ref.prefix+';Graph;'),'existing SQLite reference is not rendered');
   await guard();
   // Imports of one file made earlier can have a reference each, all with one caption: take the element drawn for this one.
   const own=await find(tid).evaluateAll((es,id)=>{
    const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram,node=d.FNodes.FCollection.filter(n=>n.FGuid===id);
    return es.length===1?0:node.length===1?es.indexOf(d.FmxGraph.view.getState(node[0].FCell)?.shape?.node):-1;
   },node_id);
   need(own>=0,'existing SQLite reference is ambiguous');
   const middle=()=>find(tid).nth(own).evaluate(e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y),tid=e.getAttribute('data-tid'),part=hit?.closest('[data-tid]')?.getAttribute('data-tid');
    return r.width<=0||r.height<=0||x<0||y<0||x>=innerWidth||y>=innerHeight||!(part===tid||part?.startsWith(tid+';'))?null:{x,y};});
   let body=await middle();
   if(!body){
    await reveal({page,root:find(graphTid),nodeId:{node_id,body_only:true},position:entryGraph.nodes.find(n=>n.ref.node_id===node_id).position,prefix:t.workflow_ref.prefix,remaining,readViewport,project,
     guard:async()=>{await guard();need(sameGraph(entryGraph,await readPlacementGraph(page,graphTask)),'graph changed while the reference was brought into view');}})
     .catch(error=>{if(error.placement_navigation_unverified)effect=true;throw error;});
    body=await middle();
   }
   if(!body)return {};
   await page.mouse.move(body.x,body.y);
   // Its controls appear around the hovered body: the nearest one belongs to it.
   const info=await wait('controls of the hovered reference',()=>find(tid+';ReferenceInfo').evaluateAll((es,body)=>es.map(e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=r.width>0&&r.height>0?document.elementFromPoint(x,y):null;
    return hit&&(hit===e||e.contains(hit)||hit.closest('[data-tid]')?.getAttribute('data-tid')===e.getAttribute('data-tid'))?{x,y,far:Math.hypot(x-body.x,y-body.y)}:null;}).filter(p=>p&&p.far<120).sort((a,b)=>a.far-b.far)[0]??null,body));
   await guard();effect=true;await page.mouse.click(info.x,info.y);
   const id=await wait('existing reference source connection',()=>page.evaluate(b=>{
    const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller,n=c.Node.data.node;
    if(c.FController.constructor.name!=='ConnectionsViewWizard'||n.constructor.name!=='ConnectionTreeNode')return null;
    const id=n.FConnectionNode?.__ObjectId;
    if(n.ParentNode!==b.module.FConnectionsNode||typeof id?.Module!=='string'||!Number.isSafeInteger(id.Instance))throw Error('SQLite reference source owner differs');
    return {Module:id.Module,Instance:id.Instance};
   },owner));
   return {id,opened:true};
  };
  if(t.existing_target){
   need(t.existing_target.document_id===t.document_id&&t.existing_target.workflow_id===t.workflow_ref.workflow_id,'existing import owner differs');
   const graph=entryGraph;
   const targets=graph.nodes.filter(n=>n.ref.node_id===t.existing_target.node_id);
   need(targets.length===1&&targets[0].type==='imports.database'&&['document_id','workflow_id','node_id'].every(k=>targets[0].ref[k]===t.existing_target[k]),'existing SQLite identity differs');
   const edges=(graph.rest_connection_links??[]).filter(e=>e.target===t.existing_target.node_id&&e.input==='connection:0');
   need(edges.length<=1,'existing SQLite connection is ambiguous');
   if(edges.length){
    const edge=edges[0],sources=graph.nodes.filter(n=>n.ref.node_id===edge.source);
    need(sources.length===1&&sources[0].type==='bg-vendor-icon-sqliteunidacdbconnection','existing SQLite connection reference differs');
    sourceConnectionId=(await referenceSource(edge.source)).id;
    need(sourceConnectionId,'SQLite reference body is not reachable');
    reusedReference={node_id:edge.source,edge};
   }
  }
  // A reference to this file already on the canvas serves the new import too: one more would only crowd the scenario.
  const references=reusedReference?[]:entryGraph.nodes.filter(n=>n.type==='bg-vendor-icon-sqliteunidacdbconnection'&&n.label==='↶'+t.connection.name).map(n=>n.ref.node_id);
  const candidate=references.find(id=>t.known_references?.some(k=>k.node_id===id))??references[0];
  need(reusedReference||candidate||entryGraph.nodes.length<50,'a new connection fits a scenario of up to 49 nodes and this one has '+entryGraph.nodes.length
   +'. Nothing was changed. Collect finished steps into submodels first (dock_node_group), then repeat the request with a NEW operation_id');
  await click(moduleTid);
  const connections=await moduleEntry('Подключения');
  const opening=await page.evaluateHandle(({b,tid})=>{
   const controller=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
   const view=controller.FController,root=view?.FView?.el?.dom;
   const tiles=document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
   if(controller.Node.data.node!==b.module||view?.constructor?.name!=='ListViewForm'||!root?.isConnected
    ||tiles.length!==1||!root.contains(tiles[0]))throw Error('Module connections entry owner differs');
   const previousError=bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox?.cfg;
   return {module:b.module,controller,view,root,tile:tiles[0],previousError};
  },{b:owner,tid:connections});
  try{
   await click(connections,true);
   const errorText='При переходе на "'+moduleCrumb.label+'.Подключения" возникла ошибка.';
   const result=await wait('connections list',async()=>{
    if(await find(form+';cntTile;ListView;tbl').isVisible())return {opened:true};
    const handle=await page.evaluateHandle(({b,build,errorText})=>{
     const visible=e=>e.checkVisibility({checkVisibilityCSS:true});
     const windows=[...document.querySelectorAll('.x-window')].filter(visible);
     if(!windows.length)return null;
     const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
     const dialog=windows[0],native=bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
     const message=native?.msg?.el?.dom,button=native?.msgButtons?.ok,ok=button?.el?.dom;
     const tid=ok?.getAttribute('data-tid')?.match(/^(msgbox(?:-\d+)?);tlb;ok$/)?.[1];
     const titles=dialog.querySelectorAll('[data-tid='+JSON.stringify(tid+';p.h;p.t')+']');
     if(c!==b.controller||c.Node.data.node!==b.module||c.FController!==b.view||b.view.FView.el.dom!==b.root
      ||!b.root.isConnected||!b.tile.isConnected||!b.root.contains(b.tile)||windows.length!==1
      ||!tid||native?.el?.dom!==dialog||Ext.getCmp(dialog.id)!==native||!native.cfg||native.cfg===b.previousError
      ||titles.length!==1||titles[0].textContent.trim()!=='Loginom '+build
      ||!message||!dialog.contains(message)||message.innerText.trim()!==errorText
      ||!dialog.contains(ok)||Ext.getCmp(ok.id)!==button
      ||!visible(ok)||ok.textContent.trim()!=='OK'||button.disabled!==false)throw Error('Connections navigation dialog owner differs');
     return ok;
    },{b:opening,build:t.build,errorText});
    const button=handle.asElement();
    if(button)return {button};
    await handle.dispose();
    return null;
   });
   if(!result.opened){
    // The connection wizard never opened. Dismiss only this navigation error,
    // then prove that no graph effect preceded the refusal.
    try{await result.button.click({timeout:remaining()});}finally{await result.button.dispose();}
    await quiet();
    need(await page.evaluate(b=>{
     const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
     return c===b.controller&&c.Node.data.node===b.module&&c.FController===b.view&&b.view.FView.el.dom===b.root&&b.root.isConnected;
    },opening),'module owner changed after connections navigation refusal');
    await returnToWorkflow();
    return await refusalCheckpoint({navigation_refused:true},'Database connection: '+errorText);
   }
  }finally{await opening.dispose();}
  await quiet();
  const tiles=()=>page.locator('[data-tid^='+JSON.stringify(form+';cntTile;ListView;headercontainer;title_')+']').evaluateAll(es=>es.map(e=>({tid:e.getAttribute('data-tid'),name:e.textContent.replace(/^Метка:/,'').trim()})));
  // Only the list was looked at: nothing was added, opened or deactivated yet.
  const refuseUnchanged=async message=>{
   await click(moduleTid);await returnToWorkflow();
   return await refusalCheckpoint({unchanged:true},'Database connection: '+message);
  };
  const own=sourceConnectionId&&(await page.evaluate(inspectTiles,{owner,form}))?.rows.find(r=>r.Module===sourceConnectionId.Module&&r.Instance===sourceConnectionId.Instance);
  const otherReference='requested connection differs from the existing import reference: this import keeps '
   +(own?'the connection '+JSON.stringify(own.label)+' to '+JSON.stringify(own.path):'its own connection')+', nothing was changed. '
   +'To read another file: 1) dock_node_apply with these parameters, a NEW operation_id and target {kind:"new",type:"imports.database"} with a new label; '
   +'2) connect every step this import feeds to the new node: dock_node_apply on that existing step with inputs [{source,output:0,input,replace_existing:true}]; 3) dock_node_delete the old import';
  const before=await tiles();
  if(before.length>200)return await refuseUnchanged('connection inventory exceeds bound');
  const existing=before.filter(c=>c.name===t.connection.name);
  if(existing.length>1)return await refuseUnchanged('connection label is ambiguous: the module has '+existing.length+' connections named by this path; ask the user to rename or remove the extra ones');
  if(sourceConnectionId&&!existing.length)return await refuseUnchanged(otherReference);
  let tile=existing[0],nativeBefore;
  if(!tile){
   nativeBefore=(await page.evaluate(inspectTiles,{owner,form}))?.rows;
   const vendor=form+';pnlConnectionsTree;headercontainer;text_Источники_данных>Базы_данных>SQLite;TreeText';
   await click(vendor,true);
   tile=await wait('new connection tile',async()=>{const added=(await tiles()).filter(c=>!before.some(b=>b.tid===c.tid));need(added.length<=1,'unexpected added connections');return added[0];});
  }
  await click(tile.tid);
  const selected=await page.evaluate(({b,form,label})=>{
   const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller,view=c.FController;
   const roots=document.querySelectorAll('[data-tid='+JSON.stringify(form)+']');
   if(c.Node.data.node!==b.module.FConnectionsNode||view?.constructor?.name!=='ConnectionsViewWizard'
    ||roots.length!==1||view.FView.el.dom!==roots[0])return null;
   const rows=bg.ext.GetSelectedGridRecords(view.ListView);
   const row=rows?.length===1?rows[0].data:null,id=row?.Data?.__ObjectId;
   const status=bg.wizards?.connection?.ConnectionStatus;
   const inactive=typeof row?.ConnectionStatus==='number'&&[status?.Untested,status?.Tested,status?.Error].includes(row.ConnectionStatus);
   const active=typeof row?.ConnectionStatus==='number'&&row.ConnectionStatus===status?.Connected&&row.IconCls==='bg-vendor-icon-sqliteunidacdbconnection';
   return row?.Title===label&&typeof id?.Module==='string'&&Number.isSafeInteger(id.Instance)
    ?{Module:id.Module,Instance:id.Instance,path:row.ConnectionPath,inactive,active}:null;
  },{b:owner,form,label:tile.name});
  const added=nativeBefore&&await page.evaluate(inspectTiles,{owner,form});
  const addition=added?.selected;
  const created=addition?.label===tile.name&&sameSource(addition,selected)?identifyTile(nativeBefore,added.rows,addition):null;
  if(sourceConnectionId&&selected&&!sameSource(selected,sourceConnectionId))return await refuseUnchanged(otherReference);
  const active=existing.length>0&&selected?.active===true;
  if(active&&selected.path!==t.connection.database_path)
   return await refuseUnchanged('saved connection with this label points to another file: '+JSON.stringify(selected.path)+'; ask the user to rename or correct it, or use another file');
  const verifySettings=async()=>{
  // Loginom can suppress the deactivation question for an active connection.
  if(existing.length&&selected?.inactive!==true)deactivationLabel=tile.name;
  await openSettings();
  const connectionOwner=await page.evaluateHandle(b=>{
   const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
   return {wizard:c.FController,node:c.Node.data.node.ParentNode,connections:b.module.FConnectionsNode};
  },owner);
  if(sourceConnectionId)need(await page.evaluate(({b,id})=>{const actual=b.node.FConnectionNode?.__ObjectId;return actual?.Module===id.Module&&actual.Instance===id.Instance;},{b:connectionOwner,id:sourceConnectionId}),'requested connection differs from the existing import reference; use a new import target and operation_id');
  // The DB settings form binds its model node asynchronously after opening.
  // Wait for the same controller/tree owner and report which link differs.
  const ownerState=()=>page.evaluate(b=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller,n=c.Node?.data?.node;
   return {controller:c.FController===b.wizard,parent:n?.ParentNode===b.node,model:b.wizard.FModelNode===b.node.FConnectionNode,
    names:[c.FController?.constructor?.name,b.wizard?.constructor?.name,n?.constructor?.name,b.node?.constructor?.name,b.wizard?.FModelNode?.constructor?.name,b.node?.FConnectionNode?.constructor?.name].join('/')};},connectionOwner);
  const ownedWizard=async()=>{
   const until=Date.now()+10000;let s;
   while(Date.now()<until){await guard();s=await ownerState();if(s.controller&&s.parent&&s.model)return;await page.waitForTimeout(100);}
   throw Error('Database connection: connection wizard owner changed: '+JSON.stringify(s));
  };
  const flags=['pedInMemoryDB','pedCreateDBIfNotExists','pedUseEncryption','pedLoginPrompt'];
  // Settings live in several native sub-views; bind each control by its unique suffix.
  const tidOf=async suffix=>{
   const tids=await page.locator('[data-tid^='+JSON.stringify(wizard+';')+'][data-tid$='+JSON.stringify(';'+suffix)+']').evaluateAll(es=>es.map(e=>e.getAttribute('data-tid')));
   need(tids.length===1,'SQLite connection control is missing or ambiguous: '+suffix);return tids[0];
  };
  const read=async()=>{
   await ownedWizard();
   const value=async name=>find(await tidOf(name)).locator('input').inputValue();
   const checked={};for(const f of flags)checked[f]=await find(await tidOf(f+';ValueControl')).evaluate(e=>e.classList.contains('x-form-cb-checked'));
   return {name:await value('fldLabel'),database_path:await value('pedDatabasePath;ValueControl'),...checked};
  };
  const waitTestDialog=async(gesture,closing=false)=>{
   await ownedWizard();await quiet();
   const prior=await page.evaluateHandle(()=>({message:Ext.Msg?.cfg,error:bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox?.cfg}));
   try {
    await click(gesture);
    const result=await wait(closing?'connection wizard closure':'connection test result',async()=>{
     const handle=await page.evaluateHandle(({b,prior,closing,build,path,form})=>{
      const visible=e=>e?.checkVisibility({checkVisibilityCSS:true});
      const windows=[...document.querySelectorAll('.x-window')].filter(visible);
      const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
      if(!windows.length){
       if(!closing||c.Node.data.node!==b.connections||c.FController?.constructor?.name!=='ConnectionsViewWizard')return null;
       const roots=document.querySelectorAll('[data-tid='+JSON.stringify(form)+']');
       return roots.length===1&&c.FController.FView.el.dom===roots[0]&&visible(roots[0])?{closed:true}:null;
      }
      const dialog=windows[0],native=Ext.getCmp(dialog.id);
      const message=native?.msg?.el?.dom;
      const title=native?.cfg?.title;
      const text=message?.textContent.trim(),isMessage=native===Ext.Msg&&native.cfg!==prior.message;
      const isError=native===bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox&&native.cfg!==prior.error;
      const simpleResult=isMessage&&title==='Тестирование соединения'&&!!text;
      const detailedFailure=isError&&title==='Loginom '+build&&text==='Тестирование соединения';
      const passed=simpleResult&&text==='Тестирование соединения прошло успешно';
      const missingFile=detailedFailure&&dialog.innerText.includes('Файл "'+path+'" не найден');
      const close=isMessage&&title==='Подтвердить'&&text==='Вы действительно хотите закрыть мастер настройки?';
      const key=closing?'yes':'ok',button=native?.msgButtons?.[key],control=button?.el?.dom;
      const tid=control?.getAttribute('data-tid')?.match(/^msgbox(?:-\d+)?;tlb;(ok|yes)$/);
      if(windows.length!==1||native?.el?.dom!==dialog||!native.cfg||!message||!dialog.contains(message)
       ||c.FController!==b.wizard||c.Node.data.node?.ParentNode!==b.node||b.wizard.FModelNode!==b.node.FConnectionNode
       ||b.node.ParentNode!==b.connections||(closing?!close:!simpleResult&&!detailedFailure)||!control||!dialog.contains(control)
       ||Ext.getCmp(control.id)!==button||tid?.[1]!==key||!visible(control)
       ||control.textContent.trim()!==(closing?'Да':'OK')||button.disabled!==false)
       throw Error('Database connection '+(closing?'close confirmation':'test result')+' owner or message differs');
      const failure=closing||passed?null:((detailedFailure?dialog.innerText:text).replace(/\s+/g,' ').trim()||text).slice(0,400);
      return {control,failure,missingFile};
     },{b:connectionOwner,prior,closing,build:t.build,path:t.connection.database_path,form});
     const present=await handle.evaluate(value=>value!==null);
     if(present)return handle;
     await handle.dispose();return null;
    });
    try {
     const test=await result.evaluate(({closed,failure,missingFile})=>({closed,failure,missingFile}));
     if(test.closed)return test;
     const control=(await result.getProperty('control')).asElement();
     try{await control.click({timeout:remaining()});}finally{await control.dispose();}
     await wait('connection dialog closed',()=>page.locator('.x-window:visible').count().then(count=>count===0));
     return test;
    }finally{await result.dispose();}
   }finally{await prior.dispose();}
  };
  // Close the settings unsaved, remove the connection this step added and prove the original scenario.
  const discardSettings=async message=>{
   const ownsSelected=await page.evaluate(({b,s})=>{
    const id=b.node.FConnectionNode?.__ObjectId;
    return !!s&&id?.Module===s.Module&&id.Instance===s.Instance&&b.node.ParentNode===b.connections;
   },{b:connectionOwner,s:selected});
   need(ownsSelected,'refusal has no exact selected connection owner');
   await waitTestDialog(wizard+';btnClose',true);
   await wait('connection list restored',()=>find(form+';cntTile;ListView;tbl').isVisible());await quiet();
   const originalConnection=await page.evaluate(({b,s,form,label})=>{
    const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller,view=c.FController;
    const roots=document.querySelectorAll('[data-tid='+JSON.stringify(form)+']');
    if(c.Node.data.node!==b.connections||view?.constructor?.name!=='ConnectionsViewWizard'||roots.length!==1||view.FView.el.dom!==roots[0])return false;
    const records=view.ListView.getRecords(r=>r.Data?.__ObjectId?.Module===s.Module&&r.Data.__ObjectId.Instance===s.Instance,true);
    return records.length===1&&records[0].Title===label&&records[0].ConnectionPath===s.path;
   },{b:connectionOwner,s:selected,form,label:tile.name});
   need(originalConnection,'discarded connection settings could not be verified');
   const expectedTiles=existing.length?before:[...before,tile];
   const tilesById=values=>JSON.stringify([...values].sort((a,b)=>a.tid.localeCompare(b.tid)));
   need(tilesById(await tiles())===tilesById(expectedTiles),'connection inventory changed during refusal');
   let tileRemoved=false;
   if(created){
    await click(tile.tid);await quiet();
    try{
     tileRemoved=await removeTile(page,{owner,form,before:nativeBefore,expected:added.rows,tile:created,guard,wait,remaining},inspectTiles);
    }catch(error){
     throw Error('Deletion of SQLite connection '+JSON.stringify(tile.name)+' is unconfirmed: '+error.message);
    }
   }
   await connectionOwner.dispose();
   await click(moduleTid);await returnToWorkflow();
   return await refusalCheckpoint({connection_test_refused:{database_path:t.connection.database_path,tile_label:tile.name,tile_created:!existing.length,tile_removed:tileRemoved}},'Database connection: '+message);
  };
  let observed=await read();
  if(!flags.every(f=>observed[f]===false))return await discardSettings('only a plain file SQLite connection is supported: in-memory, create-if-missing, encryption and login prompt must be off; use a NEW database_path for another connection');
  if(existing.length&&observed.database_path!==t.connection.database_path)
   return await discardSettings('saved connection with this label points to another file: '+JSON.stringify(observed.database_path)+'; ask the user to rename or correct it, or use another file');
  const pathTid=await tidOf('pedDatabasePath;ValueControl'),labelTid=await tidOf('fldLabel');
  if(observed.database_path!==t.connection.database_path){await fill(pathTid,t.connection.database_path);await committed(pathTid,t.connection.database_path);}
  if((await read()).name!==t.connection.name){await fill(labelTid,t.connection.name);await committed(labelTid,t.connection.name);}
  observed=await read();
  need(observed.name===t.connection.name&&observed.database_path===t.connection.database_path&&flags.every(f=>observed[f]===false),'connection label or database path differs');
  // Native test: the file must exist in storage and open as SQLite.
  const connectionTest=await waitTestDialog(await tidOf('btnTestConnection'));
  if(connectionTest.failure)return await discardSettings(connectionTest.missingFile
   ?'SQLite file '+JSON.stringify(t.connection.database_path)+' was not found; take the exact path from the delivery receipt or the storage list'
   :'connection test failed: '+connectionTest.failure+'; the file may be damaged, encrypted or not SQLite: use another file');
  await click(wizard+';btnDone');await wait('connection wizard committed',()=>find(form+';cntTile;ListView;tbl').isVisible());await quiet();
  // Reopen the saved object and independently reread the visible settings.
  const saved=(await tiles()).filter(c=>c.name===t.connection.name);need(saved.length===1,'saved connection is not unique');
  await click(saved[0].tid);await openSettings();
  await page.evaluate(b=>{b.wizard=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;},connectionOwner);
  await ownedWizard();
  const persisted=await read();
  await connectionOwner.dispose();
  need(JSON.stringify(persisted)===JSON.stringify(observed),'saved connection readback differs');
  await click(wizard+';btnDone');await wait('connection readback closed',()=>find(form+';cntTile;ListView;tbl').isVisible());
  return {persisted};
  };
  // An active connection reads this very file already. Opening its settings would deactivate it together with the imports behind it.
  const checked=active?{persisted:{name:tile.name,database_path:selected.path}}:await verifySettings();
  if(!checked.persisted)return checked;
  const {persisted}=checked;
  await click(moduleTid);
  await returnToWorkflow();
  const connection={name:persisted.name,database_path:persisted.database_path,kind:'sqlite',connection_test:active?'active':'passed',...(selected?{source:{Module:selected.Module,Instance:selected.Instance}}:{})};
  if(candidate&&existing.length){
   const {id,opened}=await referenceSource(candidate);
   if(opened){await click(moduleTid);await returnToWorkflow();}
   if(sameSource(id,selected))reusedReference={node_id:candidate};
  }
  if(reusedReference){
   const graph=await readPlacementGraph(page,graphTask);
   need(idleGraph(graph)&&graph.nodes.some(n=>n.ref.node_id===reusedReference.node_id&&n.type==='bg-vendor-icon-sqliteunidacdbconnection'),'SQLite reference changed during readback');
   if(reusedReference.edge)need((graph.rest_connection_links??[]).filter(e=>e.target===t.existing_target.node_id&&e.input==='connection:0').length===1
    &&graph.rest_connection_links.some(e=>JSON.stringify(e)===JSON.stringify(reusedReference.edge)),'existing SQLite connection changed during readback');
   return {verified:true,cleanup_complete:true,effect_possible:effect,connection:{...connection,reference_node_id:reusedReference.node_id,...(reusedReference.edge?{linked:true}:{})},document_id:t.document_id,workflow_id:t.workflow_ref.workflow_id};
  }
  const header=t.workflow_ref.prefix+';ModelForm;pnlConnectionsContainer;p.h;p.t';
  const itemPrefix=t.workflow_ref.prefix+';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль';
  if(!await find(itemPrefix+';TreeText').isVisible()){
   await click(header);let refreshed=false;
   await wait('connection palette',async()=>{
    if(await find(itemPrefix+';TreeText').isVisible())return true;
    if(!refreshed){
     await guard();
     // With a slow server, Ext can retain loaded Root children without drawing
     // any rows after accordion expansion. Refresh only that owned empty view,
     // once; never repeat connection creation, expansion clicks or the drag.
     refreshed=await page.evaluate(({b,t})=>{
      const active=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab();
      const forms=document.querySelectorAll('[data-tid='+JSON.stringify(t.workflow_ref.prefix+';ModelForm')+']');
      const trees=document.querySelectorAll('[data-tid='+JSON.stringify(t.workflow_ref.prefix+';ModelForm;pnlConnections;tree')+']');
      if(globalThis.__loginomDockPreparationV1!==b.p||b.p.document!==document||b.p.id!==t.document_id
       ||active?.Controller?.Node?.data?.node!==b.workflow||active.Controller.FController?.constructor?.name!=='ModelForm'
       ||forms.length!==1||trees.length!==1||!forms[0].contains(trees[0]))throw Error('SQLite connection: connection palette owner changed');
      const tree=trees[0],view=Ext.getCmp(tree.id),store=view?.getStore?.(),root=store?.getRoot?.(),r=tree.getBoundingClientRect();
      if(!tree.isConnected||view?.el?.dom!==tree)throw Error('SQLite connection: connection palette view changed');
      if([...document.querySelectorAll('.x-mask,.x-mask-msg,.bg-mask-message,.x-window')].some(e=>e.checkVisibility({checkVisibilityCSS:true})))return false;
      if(r.width<=0||r.height<=0||!root?.data?.loaded||!root.data.expanded||!root.childNodes?.length
       ||tree.querySelector('[data-tid$=";TreeText"]'))return false;
      view.refresh();return true;
     },{b:owner,t});
    }
    return find(itemPrefix+';TreeText').isVisible();
   });
  }
  if(!await page.locator('[data-tid^='+JSON.stringify(itemPrefix+'>')+'][data-tid$=";TreeText"]').count())await click(itemPrefix+';TreeExpander');
  const item=await wait('saved connection palette item',async()=>{
   const es=await page.locator('[data-tid^='+JSON.stringify(itemPrefix+'>')+'][data-tid$=";TreeText"]').evaluateAll((es,name)=>es.filter(e=>e.textContent.trim()===name).map(e=>e.getAttribute('data-tid')),t.connection.name);return es.length===1?es[0]:null;
  });
  const beforeGraph=await page.evaluate(b=>{const m=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;if(m?.constructor.name!=='ModelForm')throw Error('Original graph is unavailable');return m.FDiagram.FNodes.FCollection.map(n=>({id:n.FGuid,y:n.FCell.geometry.y}));},owner);
  if(beforeGraph.length>=50){
   await click(t.workflow_ref.prefix+';ModelForm;pnlVendorsContainer;p.h;p.t');await quiet();
   return await refusalCheckpoint({connection:persisted},'Database connection: a new connection fits a scenario of up to 49 nodes; collect finished steps into submodels first (dock_node_group)');
  }
  const canvas=find(graphTid);
  const chooseTarget=()=>canvas.evaluate((e,y)=>{
   const m=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController,g=m.FDiagram.FmxGraph,r=e.getBoundingClientRect();
   if(g.container!==e||!Number.isFinite(g.view.scale)||g.view.scale<=0||![g.view.translate.x,g.view.translate.y,e.scrollLeft,e.scrollTop].every(Number.isFinite))throw Error('Native canvas transform unavailable');
   const drawn=[...e.querySelectorAll('[data-tid*=";Graph;"]')];
   let occupied=drawn.map(n=>n.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0),k=1;
   const project=(x,y)=>({x:r.x+(x+g.view.translate.x)*g.view.scale-e.scrollLeft,y:r.y+(y+g.view.translate.y)*g.view.scale-e.scrollTop});
   const free=p=>{
    if(p.x<Math.max(0,r.x)+72*k||p.x>=Math.min(r.right,innerWidth)-96*k||p.y<Math.max(0,r.y)+56*k||p.y>=Math.min(r.bottom,innerHeight)-72*k)return false;
    const hit=document.elementFromPoint(p.x,p.y);
    return !!hit&&(hit===e||e.contains(hit))&&!occupied.some(r=>p.x>r.left-72*k&&p.x<r.right+96*k&&p.y>r.top-56*k&&p.y<r.bottom+72*k);
   };
   // Prefer existing visible space; navigate only when that space is full.
   if(y<=10000&&free(project(128,y)))return project(128,y);
   // The box of a slanting link is mostly empty, and a small scale draws a small node: the last pass counts neither.
   for(const step of [128,32,16]){
    if(step===16){k=Math.min(1,Math.max(.5,g.view.scale));occupied=drawn.filter(n=>!n.getAttribute('data-tid').includes('|')).map(n=>n.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);}
    for(let py=Math.max(0,r.y)+80;py<Math.min(r.bottom,innerHeight)-80;py+=step)
     for(let px=Math.max(0,r.x)+80;px<Math.min(r.right,innerWidth)-96;px+=step===128?160:step){
     const x=Math.round(((px-r.x+e.scrollLeft)/g.view.scale-g.view.translate.x)/8)*8;
     const y=Math.round(((py-r.y+e.scrollTop)/g.view.scale-g.view.translate.y)/8)*8;
     if(x<64||y<64||x>10000||y>10000)continue;
     const p=project(x,y);if(free(p))return p;
    }
   }
   return null;
  },Math.max(64,...beforeGraph.map(n=>n.y))+150);
  let target=await chooseTarget(),placementGuard,placementCheckpoint;
  if(!target){
   const before=await readPlacementGraph(page,graphTask);
   need(before.complete===true&&before.interaction_ready===true,'complete idle graph required for placement');
   placementGuard=async()=>{await guard();need(sameGraph(before,await readPlacementGraph(page,graphTask)),'Graph changed during connection placement');};
   placementCheckpoint=async message=>{
    // Restore Components before a settled refusal, as on success. Connections
    // otherwise covers the next generated encoder's admitted palette row.
    await click(t.workflow_ref.prefix+';ModelForm;pnlVendorsContainer;p.h;p.t');
    // The connection settings were committed and reread; no reference drag
    // has started. Preserve these settled effects in the existing step receipt.
    await quiet();await placementGuard();
    const graph=await readPlacementGraph(page,graphTask);
    need(graph.complete===true&&graph.interaction_ready===true&&sameGraph(before,graph),
     'complete unchanged idle graph required for connection checkpoint');
    if(deactivationLabel)throw Error('Database connection: '+message);
    return {verified:false,cleanup_complete:true,effect_possible:true,
     pre_target_checkpoint:{graph,connection:persisted},placement_navigation:placementNavigation,
     error:'Database connection: '+message};
   };
   let initialViewport,totalZoomSteps=0;
   // A visible point alone may still leave no room for the connection's
   // footprint. Continue only settled view navigation, never the drag.
   for(let pass=0;!target&&pass<3;pass++){
    await placementGuard();const view=await canvas.evaluate(readViewport);initialViewport??=view;
    const occupied=await canvas.evaluate(e=>[...e.querySelectorAll('[data-tid*=";Graph;"]')].map(n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};}).filter(r=>r.width>0&&r.height>0));
    const position=overflow(view,occupied,64,10000);
    if(!position)return await placementCheckpoint('no free visible connection position or bounded model position');
    const navigation=await reveal({page,root:canvas,position,prefix:t.workflow_ref.prefix,remaining,readViewport,project,guard:placementGuard});
    totalZoomSteps+=navigation.zoom_steps;
    placementNavigation={...navigation,initial_viewport:initialViewport,passes:pass+1,total_zoom_steps:totalZoomSteps};
    await placementGuard();
    // Overflow is only a navigation hint, not the future reference's identity.
    // The last zoom may expose a different free point outside that hint.
    target=await chooseTarget();
    if(!target&&navigation.fully_visible!==true){
     return await placementCheckpoint('connection placement is not fully visible');
    }
   }
   if(!target)return await placementCheckpoint('no free visible connection position after navigation');
  }
  // The accordion slides the palette open after its header click. A row read
  // mid-slide has moved by the press, and the drag starts on the empty tree
  // (D4: second import of one file). Press only a row whose hit-tested centre
  // is equal in two reads, and hit-test it again just before the press.
  let previous=null;
  const settledRow=async()=>{let p;try{p=await point(find(item));}catch{previous=null;return null;}
   const settled=previous?.x===p.x&&previous.y===p.y;previous=p;return settled?p:null;};
  const source=await wait('settled connection palette item',settledRow);
  if(placementGuard){await placementGuard();target=await chooseTarget();if(!target)return await placementCheckpoint('no free visible connection position before drag');}
  await guard();need(await settledRow(),'connection palette item moved before the drag');
  effect=true;await page.mouse.move(source.x,source.y);await page.mouse.down();
  try{await page.mouse.move(target.x,target.y,{steps:12});}finally{await page.mouse.up();}
  // Loginom adds the reference at the drop. Without one after 20 s and no
  // loading mask, the drop made nothing: prove the original graph and refuse
  // instead of waiting for the operation deadline.
  const dropped=Date.now();
  const reference=await wait('connection graph reference',async()=>await page.evaluate(before=>{const m=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;const added=m.FDiagram.FNodes.FCollection.filter(n=>!before.some(b=>b.id===n.FGuid));if(added.length>1)throw Error('Unexpected graph additions');const n=added[0];if(!n)return null;const ports=(n.FPorts??[]).flatMap(p=>p.FCollection??[]);if(ports.length!==1)throw Error('New node is not a connection reference');const tid=m.FDiagram.FmxGraph.view.getState(ports[0].FCell)?.shape?.node?.getAttribute('data-tid');if(!tid)return null;if(!tid.endsWith(';Output_Connection-0'))throw Error('New node is not a connection reference');return {node_id:n.FGuid};},beforeGraph)
   ??(Date.now()-dropped>=20000&&!await page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible').count()?{missing:true}:null));
  if(reference.missing){
   const message='connection reference did not appear after the drag';
   if(placementCheckpoint)return await placementCheckpoint(message);
   await click(t.workflow_ref.prefix+';ModelForm;pnlVendorsContainer;p.h;p.t');await quiet();
   return await refusalCheckpoint({connection:persisted},'Database connection: '+message);
  }
  await click(t.workflow_ref.prefix+';ModelForm;pnlVendorsContainer;p.h;p.t');await quiet();
  return {verified:true,cleanup_complete:true,effect_possible:true,...(placementNavigation?{placement_navigation:placementNavigation}:{}),connection:{...connection,reference_node_id:reference.node_id},document_id:t.document_id,workflow_id:t.workflow_ref.workflow_id};
 }catch(error){return {verified:false,cleanup_complete:!effect,effect_possible:effect,...(placementNavigation?{placement_navigation:placementNavigation}:{}),error:reportError(String(error.message)).slice(0,1000)};}
 finally{await owner.dispose();}
}

// Brings the connection ports of a reference and of an import into one view before they are linked. The scenario does not change.
export const makeDatabaseConnectionViewCode=task=>`async page=>(${databaseConnectionView.toString()})(page,${JSON.stringify({...task,types:NODE_TYPES})},${readGraph.toString()},${revealNodePlacement.toString()},${nodePlacementViewport.toString()},${nodePlacementPoint.toString()},${samePlacementGraph.toString()},${observeLinkGraph.toString()})`;
export async function databaseConnectionView(page,t,readPlacementGraph,reveal,readViewport,project,sameGraph,observe){
 try{
  const task={request:{document_id:t.document_id,workflow_ref:t.workflow_ref},origin:t.origin,build:t.build,types:t.types},ids=[t.connection.reference_node_id,t.node.node_id];
  const remaining=()=>{const ms=t.deadline-Date.now();if(ms<=0)throw Error('Database connection: operation deadline exceeded');return ms;};
  // The import was created a moment ago, and Loginom may still be redrawing the scheme.
  const before=await observe(page,{...task,deadline:t.deadline},readPlacementGraph,{maskOnly:true}),reference=before.nodes.find(n=>n.ref.node_id===ids[0]);
  if(!before.complete||!before.interaction_ready||!reference||!before.nodes.some(n=>n.ref.node_id===ids[1]))throw Error('Database connection: complete idle graph with both nodes required before linking');
  const shown=await reveal({page,root:page.locator('[data-tid='+JSON.stringify(t.workflow_ref.prefix+';ModelForm;cmpDiagram')+']'),nodeId:ids.map(node_id=>({node_id,connection_only:true})),
   position:reference.position,prefix:t.workflow_ref.prefix,remaining,readViewport,project,
   guard:async()=>{remaining();if(!sameGraph(before,await readPlacementGraph(page,task)))throw Error('Database connection: graph changed before linking');}});
  return {verified:shown.fully_visible===true,cleanup_complete:true,effect_possible:false,zoom_steps:shown.zoom_steps,
   ...(shown.fully_visible===true?{}:{error:'Database connection: the import and its connection do not fit one view; move them closer (dock_node_apply with target.position) and repeat with a NEW operation_id'})};
 }catch(error){return {verified:false,cleanup_complete:error.placement_navigation_unverified!==true,effect_possible:error.placement_navigation_unverified===true,error:String(error.message).slice(0,1000)};}
}

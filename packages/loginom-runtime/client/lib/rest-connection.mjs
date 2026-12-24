import {readGraph} from './node-target-browser.mjs';
import {NODE_TYPES} from './node-contracts.mjs';
import {nodePlacementViewport,nodePlacementPoint,nodePlacementOverflow,revealNodePlacement,samePlacementGraph} from './node-placement.mjs';

// Fixed native UI procedure, invoked under the node operation's existing gate,
// journal and browser receipt. No connection RPC or Loginom mutation API is used.
export function makeRestConnectionCode(task,soapSettings){return `async page=>(${restConnectionCapability.toString()})(page,${JSON.stringify(task)},${readGraph.toString()},${revealNodePlacement.toString()},${nodePlacementViewport.toString()},${nodePlacementPoint.toString()},${nodePlacementOverflow.toString()},${samePlacementGraph.toString()},${JSON.stringify(NODE_TYPES)}${soapSettings?','+soapSettings.toString():''})`;}
export async function restConnectionCapability(page,t,readPlacementGraph=readGraph,reveal=revealNodePlacement,readViewport=nodePlacementViewport,project=nodePlacementPoint,overflow=nodePlacementOverflow,sameGraph=samePlacementGraph,types=NODE_TYPES,soapSettings){
 const protocol=soapSettings?'SOAP':'REST';
 const urlField=soapSettings?'pedWSDLSource;ValueControl':'pedURL;ValueControl';
 const targetType=soapSettings?'integration.soap_request':'integration.rest_request';
 const referenceIcon=soapSettings?'bg-vendor-icon-wsdlclientconnection':'bg-vendor-icon-restclientconnection';
 const need=(v,m)=>{if(!v)throw Error(protocol+' connection: '+m);};
 // The deadline error names the wait that consumed it.
 let waiting=null;
 const remaining=()=>{const ms=t.deadline-Date.now();need(ms>0,'operation deadline exceeded'+(waiting?' while waiting for '+waiting:''));return ms;};
 const find=tid=>{
  const selector='[data-tid='+JSON.stringify(tid)+']';
  // The scenario outline keeps a copy of graph test IDs even after closing.
  return soapSettings&&tid.startsWith(t.workflow_ref.prefix+';Graph;')
   ?page.locator('[data-tid='+JSON.stringify(t.workflow_ref.prefix+';ModelForm;cmpDiagram')+']').locator(selector)
   :page.locator(selector);
 };
 const owner=await page.evaluateHandle(t=>{
  const p=globalThis.__loginomDockPreparationV1;
  const r=[...(p?.receipts.values()??[])].find(r=>r.phase==='verified'&&r.workflowId===t.workflow_ref.workflow_id&&r.nodeTargetWorkflowNode);
  if(p?.document!==document||p.id!==t.document_id||!r)throw Error('Prepared workflow is unavailable');
  return {p,r,workflow:r.nodeTargetWorkflowNode,module:r.nodeTargetWorkflowNode.ParentNode,packageNode:r.packageNode,tab:r.tab};
 },t);
 let effect=false,placementNavigation,reusedReference,sourceConnectionId,edited=null,abandon=null,patience=Infinity;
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
   const outer=waiting,end=Date.now()+patience;waiting=label;
   try{
    while(remaining()>0&&Date.now()<end){await guard();const v=await read();if(v)return v;await page.waitForTimeout(Math.min(80,remaining()));}
    throw Error(protocol+' connection: '+label+' did not settle');
   }finally{waiting=outer;}
  };
  const point=async locator=>{
   need(await locator.count()===1,'control is missing or ambiguous');
   // A long connection label can be wider than its clipping palette panel:
   // aim at the centre of the part visible in the viewport and every clipping
   // ancestor. A fully visible control keeps its own centre; the hit-test
   // below is unchanged.
   return locator.evaluate(e=>{if(e.closest('.x-tree-animator-wrap'))throw Error('REST tree row is still animating');const r=e.getBoundingClientRect();
    let left=Math.max(r.x,0),top=Math.max(r.y,0),right=Math.min(r.x+r.width,innerWidth),bottom=Math.min(r.y+r.height,innerHeight);
    for(let a=e.parentElement;a&&a!==document.documentElement;a=a.parentElement){const s=getComputedStyle(a);if(s.overflowX==='visible'&&s.overflowY==='visible')continue;
     const c=a.getBoundingClientRect();if(s.overflowX!=='visible'){left=Math.max(left,c.x);right=Math.min(right,c.x+c.width);}if(s.overflowY!=='visible'){top=Math.max(top,c.y);bottom=Math.min(bottom,c.y+c.height);}}
    const x=(left+right)/2,y=(top+bottom)/2,hit=right>left&&bottom>top?document.elementFromPoint(x,y):null;
    if(r.width<=0||r.height<=0||right<=left||bottom<=top||x<0||y<0||x>=innerWidth||y>=innerHeight||!hit||!(hit===e||e.contains(hit))||e.closest('.x-item-disabled,.x-btn-disabled'))throw Error('REST control is not reachable: '+e.closest('[data-tid]')?.getAttribute('data-tid'));return {x,y};});
  };
  const quiet=()=>wait('loading mask',()=>page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible,.x-window:visible').count().then(n=>n===0));
  const click=async(tid,double=false)=>{await quiet();const p=await wait('reachable '+tid,async()=>{try{return await point(find(tid));}catch{return null;}});await guard();effect=true;
   // The accordion can move this small expander after the coordinate read.
   // Wait for its native click target to be stable before the sole expansion.
   if(tid.endsWith(';TreeExpander'))await find(tid).click({timeout:remaining()});
   else await page.mouse[double?'dblclick':'click'](p.x,p.y);};
  // Ext retains visible editor containers while their input is still hidden or
  // zero-sized. Wait for this exact input's hit-test before the sole fill.
  const reachableInput=(tid,selector='input')=>wait('reachable input '+tid,async()=>{try{return await point(find(tid).locator(selector));}catch{return null;}});
  const fill=async(tid,value,key='Tab',selector='input')=>{await quiet();await reachableInput(tid,selector);await guard();const input=find(tid).locator(selector);effect=true;await input.fill(value,{timeout:remaining()});await guard();await input.press(key,{timeout:remaining()});};
  const committed=(tid,value)=>wait('committed input '+tid,()=>find(tid).evaluate((e,value)=>{const control=Ext.getCmp(e.id);return control?.el?.dom===e&&control.value===value&&control.lastValue===value;},value));
  const openSettings=async(name=t.connection.name)=>{
   const opening=await page.evaluateHandle(form=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
    const roots=document.querySelectorAll('[data-tid='+JSON.stringify(form)+']');
    if(c.FController.constructor.name!=='ConnectionsViewWizard'||roots.length!==1||c.FController.FView.el.dom!==roots[0])throw Error('Connection list owner differs');
    return {controller:c.FController,node:c.Node.data.node,root:roots[0]};},form);
   try{
    await click(form+';tbrActions;btnConfigConnection');
    const result=await wait('connection wizard or deactivation question',async()=>{
     if(await find(fields+urlField).locator('input').isVisible())return 'wizard';
     return await page.locator('.x-window:visible').count()?'question':null;
    });
    if(result==='question'){
     const question=await page.evaluateHandle(({b,t,name,id})=>{
      const visible=e=>e.checkVisibility({checkVisibilityCSS:true}),normalize=s=>s.replace(/\s+/g,' ').trim();
      const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
      const dialogs=[...document.querySelectorAll('.x-window')].filter(visible),dialog=dialogs[0],native=dialog&&Ext.getCmp(dialog.id);
      const text='Loginom '+t.build+' Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет';
      if(c.FController!==b.controller||c.Node.data.node!==b.node||!b.root.isConnected||dialogs.length!==1||native?.el?.dom!==dialog||normalize(dialog.innerText)!==text)throw Error('Connection deactivation question differs');
      const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(t.workflow_ref.prefix+';cnrNaviMode;b.s_')+']')];
      const nodeElement=crumbs.at(-2),wizardElement=crumbs.at(-1),nc=nodeElement&&Ext.getCmp(nodeElement.id),wc=wizardElement&&Ext.getCmp(wizardElement.id);
      const node=nc?._node?.data?.node,wizardNode=wc?._node?.data?.node;
      if(normalize(nodeElement?.textContent??'')!==normalize(name)||normalize(wizardElement?.textContent??'')!=='Настройка'||nc.el.dom!==nodeElement||wc.el.dom!==wizardElement||wizardNode.ParentNode!==node||node.ParentNode!==b.node)throw Error('Pending connection wizard owner differs');
      const actual=node.FConnectionNode?.__ObjectId;
      if(id&&(actual?.Module!==id.Module||actual.Instance!==id.Instance))throw Error('Requested SOAP connection differs from the existing reference');
      let yes;const boxes=new Set();
      for(const [key,label] of Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'})){
       // The shared MessageBox is numbered (msgbox-1) after Loginom's native error box took the plain tid; a hidden one never counts.
       const es=[...document.querySelectorAll('[data-tid^="msgbox"]')].filter(x=>new RegExp('^msgbox(?:-\\d+)?;tlb;'+key+'$').test(x.getAttribute('data-tid')??'')&&visible(x)),e=es[0],control=e&&Ext.getCmp(e.id);
       if(es.length!==1||!dialog.contains(e)||normalize(e.textContent)!==label||control?.el?.dom!==e||control.disabled)throw Error('Connection confirmation controls differ');
       boxes.add(e.getAttribute('data-tid').split(';')[0]);
       if(key==='yes')yes=e;
      }
      if(boxes.size!==1)throw Error('Connection confirmation controls differ');
      return {dialog,native,yes,yesTid:yes.getAttribute('data-tid'),nodeElement,wizardElement,node,wizardNode,text,controller:c.FController,tree:b.node,id};
     },{b:opening,t,name,id:soapSettings?sourceConnectionId:undefined});
     try{
      const yesTid=await page.evaluate(q=>q.yesTid,question);need(/^msgbox(?:-\d+)?;tlb;yes$/.test(yesTid??''),'Connection confirmation controls differ');
      const p=await point(find(yesTid));await guard();
      need(await page.evaluate(q=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
       const actual=q.node.FConnectionNode?.__ObjectId;
       return (!q.id||actual?.Module===q.id.Module&&actual.Instance===q.id.Instance)&&q.dialog.isConnected&&Ext.getCmp(q.dialog.id)===q.native&&q.native.el.dom===q.dialog&&q.dialog.innerText.replace(/\s+/g,' ').trim()===q.text&&q.yes.isConnected&&q.dialog.contains(q.yes)&&Ext.getCmp(q.yes.id)?.disabled!==true&&c.FController===q.controller&&c.Node.data.node===q.tree&&Ext.getCmp(q.nodeElement.id)?._node?.data?.node===q.node&&Ext.getCmp(q.wizardElement.id)?._node?.data?.node===q.wizardNode&&q.wizardNode.ParentNode===q.node;},question),'Connection confirmation changed before click');
      effect=true;await page.mouse.click(p.x,p.y);
     }finally{await question.dispose();}
    }
    await reachableInput(fields+urlField);await quiet();
   }finally{await opening.dispose();}
  };
  const moduleTid=t.workflow_ref.navigation_path.at(-2).tid,form=t.workflow_ref.prefix+';ConnectionsViewWizard',wizard=t.workflow_ref.prefix+';WizardModelConnectionForm',fields=wizard+';ConnectionWizard;';
  if(t.existing_target){
   need(t.existing_target.document_id===t.document_id&&t.existing_target.workflow_id===t.workflow_ref.workflow_id,'existing '+protocol+' owner differs');
   const graph=await readPlacementGraph(page,{request:{document_id:t.document_id,workflow_ref:t.workflow_ref},origin:t.origin,build:t.build,types});
   need(graph.complete===true&&graph.interaction_ready===true&&graph.document_id===t.document_id&&JSON.stringify(graph.workflow_ref)===JSON.stringify(t.workflow_ref),'complete owned graph required for existing '+protocol);
   const targets=graph.nodes.filter(n=>n.ref.node_id===t.existing_target.node_id);
   need(targets.length===1&&targets[0].type===targetType&&['document_id','workflow_id','node_id'].every(k=>targets[0].ref[k]===t.existing_target[k]),'existing '+protocol+' identity differs');
   const edges=(graph.rest_connection_links??[]).filter(e=>e.target===t.existing_target.node_id&&e.input==='connection:0');
   need(edges.length<=1,'existing '+protocol+' connection is ambiguous');
   if(edges.length){
    const edge=edges[0],sources=graph.nodes.filter(n=>n.ref.node_id===edge.source);
    need(sources.length===1&&sources[0].type===referenceIcon,'existing '+protocol+' connection reference differs');
    const tid=await page.evaluate(value=>{const id=typeof value==='string'?value:value.id,icon=typeof value==='string'?'bg-vendor-icon-restclientconnection':value.icon;const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram;const ns=d.FNodes.FCollection.filter(n=>n.FGuid===id);if(ns.length!==1||ns[0].FIconCls!==icon)throw Error(typeof value==='string'?'REST connection reference changed':'SOAP connection reference changed');return d.FmxGraph.view.getState(ns[0].FCell)?.shape?.node?.getAttribute('data-tid');},soapSettings?{id:edge.source,icon:referenceIcon}:edge.source);
    need(tid?.startsWith(t.workflow_ref.prefix+';Graph;'),'existing '+protocol+' reference is not rendered');
    await guard();
    // Two REST nodes of one connection have two references with one caption: take the element the graph draws for this one.
    const twins=await find(tid).count(),own=twins===1?0:await find(tid).evaluateAll((es,id)=>{
     const d=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController.FDiagram,node=d.FNodes.FCollection.filter(n=>n.FGuid===id);
     return node.length===1?es.indexOf(d.FmxGraph.view.getState(node[0].FCell)?.shape?.node):-1;
    },edge.source);
    need(own>=0,'existing '+protocol+' reference is ambiguous');
    const body=await (twins===1?find(tid):find(tid).nth(own)).evaluate(e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y),tid=e.getAttribute('data-tid'),part=hit?.closest('[data-tid]')?.getAttribute('data-tid');
     if(r.width<=0||r.height<=0||x<0||y<0||x>=innerWidth||y>=innerHeight||!(part===tid||part?.startsWith(tid+';')))throw Error('REST reference body is not reachable');return {x,y};});
    await page.mouse.move(body.x,body.y);
    if(twins===1)await click(tid+';ReferenceInfo');
    else{
     // Its controls appear around the hovered body: the nearest one belongs to it.
     const p=await wait('controls of the hovered reference',()=>find(tid+';ReferenceInfo').evaluateAll((es,body)=>es.map(e=>{const r=e.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=r.width>0&&r.height>0?document.elementFromPoint(x,y):null;
      return hit&&(hit===e||e.contains(hit)||hit.closest('[data-tid]')?.getAttribute('data-tid')===e.getAttribute('data-tid'))?{x,y,far:Math.hypot(x-body.x,y-body.y)}:null;}).filter(p=>p&&p.far<120).sort((a,b)=>a.far-b.far)[0]??null,body));
     await guard();effect=true;await page.mouse.click(p.x,p.y);
    }
    const connected=await wait('existing reference source connection',()=>page.evaluate(b=>{
     const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller,n=c.Node.data.node;
     if(c.FController.constructor.name!=='ConnectionsViewWizard'||n.constructor.name!=='ConnectionTreeNode')return null;
     const id=n.FConnectionNode?.__ObjectId;
     if(n.ParentNode!==b.module.FConnectionsNode||typeof id?.Module!=='string'||!Number.isSafeInteger(id.Instance))throw Error('REST reference source owner differs');
     return {Module:id.Module,Instance:id.Instance,...(typeof n.FDisplayName==='string'?{name:n.FDisplayName}:{})};
    },owner)),{name:connectedName=null,...connectedId}=connected;
    sourceConnectionId=connectedId;
    // Another reference to the same connection carries the same caption.
    const caption=n=>(n?.label??'').trim(),shared=soapSettings?[]:(graph.rest_connection_links??[]).filter(e=>e.input==='connection:0'&&e.target!==t.existing_target.node_id
     &&(e.source===edge.source||caption(sources[0])&&caption(graph.nodes.find(n=>n.ref.node_id===e.source))===caption(sources[0]))).map(e=>e.target);
    reusedReference={node_id:edge.source,edge,shared,name:connectedName};
   }
  }
  await click(moduleTid);
  const connections=await wait('module connections entry',async()=>{
   const es=await page.locator('[data-tid^='+JSON.stringify(t.workflow_ref.prefix+';ListViewForm;cntTile;ListView;headercontainer;title_')+']').evaluateAll(es=>es.filter(e=>e.textContent.trim()==='Подключения').map(e=>e.getAttribute('data-tid')));return es.length===1?es[0]:null;
  });
  await click(connections,true);await wait('connections list',()=>find(form+';cntTile;ListView;tbl').isVisible());await quiet();
  const tiles=()=>page.locator('[data-tid^='+JSON.stringify(form+';cntTile;ListView;headercontainer;title_')+']').evaluateAll(es=>es.map(e=>({tid:e.getAttribute('data-tid'),name:e.textContent.replace(/^Метка:/,'').trim()})));
  const before=await tiles();need(before.length<=200,'connection inventory exceeds bound');
  let existing=before.filter(c=>c.name===t.connection.name);
  if(!existing.length&&soapSettings&&sourceConnectionId&&t.connection.label?.mode==='custom'){
   existing=before.filter(c=>c.name===t.connection.label.text.trim());
  }
  need(existing.length<=1,'connection name is ambiguous');
  const differentReference='requested connection differs from the existing '+protocol+' reference; use a new '+protocol+' target and operation_id';
  let tile=existing[0];
  const returnToWorkflow=async()=>{
   await click(moduleTid);
   const workflow=await wait('original workflow entry',async()=>{
    const es=await page.locator('[data-tid^='+JSON.stringify(t.workflow_ref.prefix+';ListViewForm;cntTile;ListView;headercontainer;title_')+']').evaluateAll((es,label)=>es.filter(e=>e.textContent.trim()===label).map(e=>e.getAttribute('data-tid')),t.workflow_ref.navigation_path.at(-1).label);return es.length===1?es[0]:null;
   });
   await click(workflow,true);const graphTid=t.workflow_ref.prefix+';ModelForm;cmpDiagram';await wait('original workflow graph',()=>find(graphTid).isVisible());await quiet();
   return graphTid;
  };
  // LAB-1904: a saved connection keeps its method, URL and query list. Refuse before any edit, close the
  // unchanged wizard and return to the workflow, so release settles from this checkpoint (#1408).
  const savedConnectionRefusal=async(saved,message,opened=true)=>{
   if(opened){await click(wizard+';btnDone');await wait('unchanged connection wizard closed',()=>find(form+';cntTile;ListView;tbl').isVisible());await quiet();}
   await returnToWorkflow();
   const graph=await readPlacementGraph(page,{request:{document_id:t.document_id,workflow_ref:t.workflow_ref},origin:t.origin,build:t.build,types});
   need(graph.complete===true&&graph.interaction_ready===true&&graph.document_id===t.document_id&&JSON.stringify(graph.workflow_ref)===JSON.stringify(t.workflow_ref),
    'complete idle workflow graph required for connection checkpoint');
   return {verified:false,cleanup_complete:true,effect_possible:true,pre_target_checkpoint:{graph,connection:{name:saved.name,base_url:saved.base_url},...(opened?{}:{own_connection:true})},
    error:protocol+' connection: '+message};
  };
  const customLabel=soapSettings&&t.connection.label?.mode==='custom'?t.connection.label.text.trim():null;
  if(customLabel)need(!before.some(other=>other.tid!==tile?.tid&&other.name===customLabel),'saved SOAP connection label would be ambiguous');
  // This REST works through one saved connection: another name asks for another connection, and nothing is opened or created for it.
  if(!soapSettings&&reusedReference?.name&&t.connection.name!==reusedReference.name)
   return await savedConnectionRefusal({name:reusedReference.name},'this REST uses the saved connection «'+reusedReference.name+'», not «'+t.connection.name+'». To change its method, URL or query list in place, repeat the request with a NEW operation_id and connection.name «'+reusedReference.name+'»',false);
  if(!tile){
   need(!soapSettings||!sourceConnectionId,differentReference);
   need(soapSettings?t.connection.wsdl??t.connection.wsdl_url:t.connection.base_url,soapSettings?'new connection requires wsdl or wsdl_url':'new connection requires base_url');
   const vendor=form+';pnlConnectionsTree;headercontainer;text_Источники_данных>Веб-сервисы>'+protocol+'-сервис;TreeText';
   await click(vendor,true);
   tile=await wait('new connection tile',async()=>{const added=(await tiles()).filter(c=>!before.some(b=>b.tid===c.tid));need(added.length<=1,'unexpected added connections');return added[0];});
  }
  const selectedName=soapSettings&&existing.length?tile.name:t.connection.name;
  await click(tile.tid);await openSettings(selectedName);
  const connectionOwner=await page.evaluateHandle(()=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;return {wizard:c.FController,node:c.Node.data.node.ParentNode};});
  if(sourceConnectionId)need(await page.evaluate(({b,id})=>{const actual=b.node.FConnectionNode?.__ObjectId;return actual?.Module===id.Module&&actual.Instance===id.Instance;},{b:connectionOwner,id:sourceConnectionId}),differentReference);
  const verifyConnectionOwner=async(b=connectionOwner)=>{
   await guard();need(await page.evaluate(b=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;return c.FController===b.wizard&&c.Node.data.node.ParentNode===b.node&&b.wizard.FModelNode===b.node.FConnectionNode;},b),'connection wizard owner changed');
  };
  const soapUi=soapSettings?{page,task:{...t,connection:{...t.connection,name:selectedName}},fields,find,click,fill,committed,wait,point,quiet,existing:existing.length>0}:null;
  const read=async()=>{
   await verifyConnectionOwner();
   const value=name=>find(fields+name).locator('input').inputValue();
   return {name:await value('fldLabel'),base_url:await value('pedURL;ValueControl'),method:await value('pedVerb;ValueControl'),url_mode:await value('pedFieldType;ValueControl'),authentication:await value('txtAuth'),ignore_certificate:await find(fields+'pedIgnoreCertificateErrors;ValueControl').evaluate(e=>e.classList.contains('x-form-cb-checked')),
    ...(t.connection.request_content_type!==undefined?{request_content_type:await find(fields+'pedRequestContentType;ValueControl').locator('input').count()?await value('pedRequestContentType;ValueControl'):null}:{}),
    ...(t.connection.response_content_type!==undefined?{response_content_type:await value('pedResponseContentType;ValueControl')}:{}),
    parameters:await find(fields+'grdParams;tbl').locator('[data-tid^='+JSON.stringify(fields+'colName_')+']').evaluateAll(es=>es.filter(e=>e.getBoundingClientRect().width>0).map(e=>({name:e.textContent.trim(),tid:e.getAttribute('data-tid'),type:e.parentElement.querySelector('[data-columnid="colDataType"]')?.textContent.trim()})))};
  };
  let observed,persisted;
  if(soapSettings)observed=await soapSettings({...soapUi,guard:verifyConnectionOwner});
  else{
  observed=await read();
  need(['GET','POST','PUT','PATCH','DELETE'].includes(observed.method)&&observed.url_mode==='Строка запроса'&&observed.authentication==='Не требуется'&&!observed.ignore_certificate,'only HTTP/query without authentication and with certificate verification is supported');
  const method=t.connection.method??(existing.length?observed.method:'GET');
  let keep=0;
  if(existing.length){
   // Reread once: the first read can still show an unmaterialized parameter row.
   const saved=await read(),names=list=>JSON.stringify(list.map(p=>p.name));
   const typed=saved.parameters.every(p=>p.type==='Строковый');
   const differs=saved.method!==method?'saved connection method differs; use a NEW connection name for another method'
    :t.connection.base_url&&saved.base_url!==t.connection.base_url?'saved connection URL differs; use a NEW connection name for another URL'
    :names(saved.parameters)!==names(t.query_parameters)||!typed
     ?'saved query parameters differ; use a NEW connection name for another query list':null;
   if(differs){
    // The settings of the REST being edited change in place, as a person changes them. A connection that another REST
    // works through stays as it is.
    if(!reusedReference||!typed)return await savedConnectionRefusal(saved,differs);
    if(reusedReference.shared.length)return await savedConnectionRefusal(saved,differs+': REST '+reusedReference.shared.join(', ')+' works through «'+saved.name+'» too');
    edited={method:saved.method,base_url:saved.base_url,query_parameters:saved.parameters.map(p=>p.name)};
    // Until Done the edit is a draft: a control that does not answer discards it, and the REST keeps what it had.
    patience=t.edit_step_ms??20000;
    abandon=async error=>{
     await click(wizard+';btnClose');
     // An unchanged draft closes without a question; only the question about closing the wizard is confirmed.
     const closed=()=>find(form+';cntTile;ListView;tbl').isVisible();
     const yes=await wait('discard question',async()=>{
      const asked=await page.locator('.x-window:visible').evaluateAll(es=>es.map(e=>({text:String(e.innerText??'').replace(/\s+/g,' ').trim(),yes:[...e.querySelectorAll('[data-tid^="msgbox"][data-tid$=";tlb;yes"]')].map(e=>e.getAttribute('data-tid'))})));
      if(!asked.length)return await closed()?'closed':null;
      need(asked.length===1&&asked[0].text==='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'&&asked[0].yes.length===1,'another question is open over the connection settings');
      return asked[0].yes[0];
     });
     if(yes!=='closed'){const p=await point(find(yes));await guard();await page.mouse.click(p.x,p.y);}
     await wait('discarded connection wizard closed',()=>find(form+';cntTile;ListView;tbl').isVisible());await quiet();
     return savedConnectionRefusal(saved,String(error.message).replace(/^REST connection: /,'').slice(0,600)+'; the saved connection was left unchanged',false);
    };
    while(keep<saved.parameters.length&&saved.parameters[keep].name===t.query_parameters[keep]?.name)keep++;
    for(const name of edited.query_parameters.slice(keep).reverse()){
     await click(fields+'colDelete_'+name);
     await wait('obsolete URL parameter removed',async()=>!(await read()).parameters.some(p=>p.name===name));
    }
    if(t.connection.base_url&&saved.base_url!==t.connection.base_url){
     await fill(fields+'pedURL;ValueControl',t.connection.base_url);await committed(fields+'pedURL;ValueControl',t.connection.base_url);
     // An automatic label follows the URL: the connection keeps its name.
     if((await read()).name!==saved.name){await fill(fields+'fldLabel',saved.name);await committed(fields+'fldLabel',saved.name);}
    }
   }
  }
  if(observed.method!==method){
   await click(fields+'pedVerb;ValueControl');
   await click(fields+'pedVerb;ValueControl;boundlist;'+method);
   await wait('selected HTTP method',async()=>await find(fields+'pedVerb;ValueControl').locator('input').inputValue()===method);
  }
  if(t.connection.request_content_type!==undefined&&(await read()).request_content_type!==t.connection.request_content_type)
   await fill(fields+'pedRequestContentType;ValueControl',t.connection.request_content_type);
  if(t.connection.response_content_type!==undefined&&observed.response_content_type!==t.connection.response_content_type)
   await fill(fields+'pedResponseContentType;ValueControl',t.connection.response_content_type);
  if(!existing.length||edited){
   if(!existing.length){
   need(observed.parameters.length===0,'new connection unexpectedly has parameters');
   // Ext buffers change events. Commit URL before its generated label, then
   // commit the requested label even when no parameter edits follow it.
   await fill(fields+'pedURL;ValueControl',t.connection.base_url);await committed(fields+'pedURL;ValueControl',t.connection.base_url);
   await fill(fields+'fldLabel',t.connection.name);await committed(fields+'fldLabel',t.connection.name);
   }
   for(const q of t.query_parameters.slice(keep)){
    const before=(await read()).parameters;await click(fields+'btnAdd');
    const added=await wait('new string URL parameter',async()=>{const next=(await read()).parameters.filter(q=>!before.some(b=>b.name===q.name));return next.length===1&&next[0].type==='Строковый'?next[0]:null;});
    need(added.type==='Строковый','new URL parameter must be string');
    await click(added.tid,true);
    await fill(fields+'grdParams;tbl;celleditor;txt',q.name,'Enter');
    await wait('URL name committed',async()=>(await read()).parameters.some(p=>p.name===q.name));
   }
  }
  observed=await read();
  need(observed.method===method,'request method differs');
  need(t.connection.request_content_type===undefined||observed.request_content_type===t.connection.request_content_type,'request Content-Type differs');
  need(t.connection.response_content_type===undefined||observed.response_content_type===t.connection.response_content_type,'allowed response Content-Type differs');
  need(observed.name===t.connection.name&&(!t.connection.base_url||observed.base_url===t.connection.base_url),'connection label or URL differs');
  need(JSON.stringify(observed.parameters.map(p=>p.name))===JSON.stringify(t.query_parameters.map(p=>p.name))&&observed.parameters.every(p=>p.type==='Строковый'),'saved query parameters differ');
  }
  const savedName=soapSettings?observed.name.trim():t.connection.name;
  if(soapSettings)need(savedName&&!before.some(other=>other.tid!==tile.tid&&other.name===savedName),'saved SOAP connection label would be ambiguous');
  abandon=null;patience=Infinity;
  await click(wizard+';btnDone');await wait('connection wizard committed',()=>find(form+';cntTile;ListView;tbl').isVisible());await quiet();
  // Reopen the saved object and independently reread the visible settings.
  const saved=(await tiles()).filter(c=>c.name===savedName);need(saved.length===1,'saved connection is not unique');
  await click(saved[0].tid);await openSettings(savedName);
  need(await page.evaluate(b=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;return c.Node.data.node.ParentNode===b.node&&c.FController.FModelNode===b.node.FConnectionNode;},connectionOwner),'saved connection owner differs');
  await connectionOwner.dispose();
  if(soapSettings){
   const reopened=await page.evaluateHandle(()=>{const c=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;return {wizard:c.FController,node:c.Node.data.node.ParentNode};});
   try{persisted=await soapSettings({...soapUi,readOnly:true,guard:()=>verifyConnectionOwner(reopened)});}
   finally{await reopened.dispose();}
  }else persisted={name:await find(fields+'fldLabel').locator('input').inputValue(),base_url:await find(fields+'pedURL;ValueControl').locator('input').inputValue(),method:await find(fields+'pedVerb;ValueControl').locator('input').inputValue(),url_mode:await find(fields+'pedFieldType;ValueControl').locator('input').inputValue(),authentication:await find(fields+'txtAuth').locator('input').inputValue(),ignore_certificate:await find(fields+'pedIgnoreCertificateErrors;ValueControl').evaluate(e=>e.classList.contains('x-form-cb-checked')),
   ...(t.connection.request_content_type!==undefined?{request_content_type:await find(fields+'pedRequestContentType;ValueControl').locator('input').inputValue()}:{}),
   ...(t.connection.response_content_type!==undefined?{response_content_type:await find(fields+'pedResponseContentType;ValueControl').locator('input').inputValue()}:{}),
   parameters:await find(fields+'grdParams;tbl').locator('[data-tid^='+JSON.stringify(fields+'colName_')+']').evaluateAll(es=>es.filter(e=>e.getBoundingClientRect().width>0).map(e=>({name:e.textContent.trim(),tid:e.getAttribute('data-tid'),type:e.parentElement.querySelector('[data-columnid="colDataType"]')?.textContent.trim()})))};
  need(JSON.stringify(persisted)===JSON.stringify(observed),'saved connection readback differs');
  await click(wizard+';btnDone');await wait('connection readback closed',()=>find(form+';cntTile;ListView;tbl').isVisible());
  const graphTid=await returnToWorkflow();
  const connection=soapSettings?persisted:{name:persisted.name,base_url:persisted.base_url,method:persisted.method,url_mode:'query',authentication:'none',verify_server_certificate:true,...(t.connection.request_content_type!==undefined?{request_content_type:persisted.request_content_type}:{}),...(t.connection.response_content_type!==undefined?{response_content_type:persisted.response_content_type}:{}),query_parameters:persisted.parameters.map(p=>p.name)};
  if(reusedReference){
   const graph=await readPlacementGraph(page,{request:{document_id:t.document_id,workflow_ref:t.workflow_ref},origin:t.origin,build:t.build,types});
   need(graph.complete===true&&graph.interaction_ready===true&&graph.document_id===t.document_id&&JSON.stringify(graph.workflow_ref)===JSON.stringify(t.workflow_ref)
    &&(graph.rest_connection_links??[]).filter(e=>e.target===t.existing_target.node_id&&e.input==='connection:0').length===1
    &&graph.rest_connection_links.some(e=>JSON.stringify(e)===JSON.stringify(reusedReference.edge)),'existing '+protocol+' connection changed during readback');
   return {verified:true,cleanup_complete:true,effect_possible:effect,connection:{...connection,reference_node_id:reusedReference.node_id},...(edited?{connection_edited:{before:edited}}:{}),document_id:t.document_id,workflow_id:t.workflow_ref.workflow_id};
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
       ||forms.length!==1||trees.length!==1||!forms[0].contains(trees[0]))throw Error('REST connection: connection palette owner changed');
      const tree=trees[0],view=Ext.getCmp(tree.id),store=view?.getStore?.(),root=store?.getRoot?.(),r=tree.getBoundingClientRect();
      if(!tree.isConnected||view?.el?.dom!==tree)throw Error('REST connection: connection palette view changed');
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
   const es=await page.locator('[data-tid^='+JSON.stringify(itemPrefix+'>')+'][data-tid$=";TreeText"]').evaluateAll((es,name)=>es.filter(e=>e.textContent.trim()===name).map(e=>e.getAttribute('data-tid')),savedName);return es.length===1?es[0]:null;
  });
  const beforeGraph=await page.evaluate(b=>{const m=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;if(m?.constructor.name!=='ModelForm')throw Error('Original graph is unavailable');return m.FDiagram.FNodes.FCollection.map(n=>({id:n.FGuid,y:n.FCell.geometry.y}));},owner);
  need(beforeGraph.length<50,'graph exceeds stage-1 bound');
  const canvas=find(graphTid);
  const chooseTarget=()=>canvas.evaluate((e,y)=>{
   const m=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController,g=m.FDiagram.FmxGraph,r=e.getBoundingClientRect();
   if(g.container!==e||!Number.isFinite(g.view.scale)||g.view.scale<=0||![g.view.translate.x,g.view.translate.y,e.scrollLeft,e.scrollTop].every(Number.isFinite))throw Error('Native canvas transform unavailable');
   const occupied=[...e.querySelectorAll('[data-tid*=";Graph;"]')].map(n=>n.getBoundingClientRect()).filter(r=>r.width>0&&r.height>0);
   const project=(x,y)=>({x:r.x+(x+g.view.translate.x)*g.view.scale-e.scrollLeft,y:r.y+(y+g.view.translate.y)*g.view.scale-e.scrollTop});
   const free=p=>{
    if(p.x<Math.max(0,r.x)+72||p.x>=Math.min(r.right,innerWidth)-96||p.y<Math.max(0,r.y)+56||p.y>=Math.min(r.bottom,innerHeight)-72)return false;
    const hit=document.elementFromPoint(p.x,p.y);
    return !!hit&&(hit===e||e.contains(hit))&&!occupied.some(r=>p.x>r.left-72&&p.x<r.right+96&&p.y>r.top-56&&p.y<r.bottom+72);
   };
   // Prefer existing visible space; navigate only when that space is full.
   if(y<=10000&&free(project(128,y)))return project(128,y);
   for(const step of [128,32])
    for(let py=Math.max(0,r.y)+80;py<Math.min(r.bottom,innerHeight)-80;py+=step)
     for(let px=Math.max(0,r.x)+80;px<Math.min(r.right,innerWidth)-96;px+=step===128?160:step){
     const x=Math.round(((px-r.x+e.scrollLeft)/g.view.scale-g.view.translate.x)/8)*8;
     const y=Math.round(((py-r.y+e.scrollTop)/g.view.scale-g.view.translate.y)/8)*8;
     if(x<64||y<64||x>10000||y>10000)continue;
     const p=project(x,y);if(free(p))return p;
    }
   return null;
  },Math.max(64,...beforeGraph.map(n=>n.y))+150);
  let target=await chooseTarget(),placementGuard,placementCheckpoint;
  if(!target){
   const graphTask={request:{document_id:t.document_id,workflow_ref:t.workflow_ref},origin:t.origin,build:t.build,types};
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
    return {verified:false,cleanup_complete:true,effect_possible:true,
     pre_target_checkpoint:{graph,connection:persisted},placement_navigation:placementNavigation,
     error:protocol+' connection: '+message};
   };
   let initialViewport,totalZoomSteps=0;
   // A visible point alone may still leave no room for the connection's
   // footprint. Continue only settled view navigation, never the drag.
   for(let pass=0;!target&&pass<3;pass++){
    await placementGuard();const view=await canvas.evaluate(readViewport);initialViewport??=view;
    const occupied=await canvas.evaluate(e=>[...e.querySelectorAll('[data-tid*=";Graph;"]')].map(n=>{const r=n.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height};}).filter(r=>r.width>0&&r.height>0));
    const position=overflow(view,occupied,64,10000);
    need(position,'no free visible connection position or bounded model position');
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
  // As in the database connection (D4): the accordion slides the palette open
  // after its header click, and a row read mid-slide has moved by the press.
  // Press only a row whose hit-tested centre is equal in two reads, and
  // hit-test it again just before the press.
  let previous=null;
  const settledRow=async()=>{let p;try{p=await point(find(item));}catch{previous=null;return null;}
   const settled=previous?.x===p.x&&previous.y===p.y;previous=p;return settled?p:null;};
  const source=await wait('settled connection palette item',settledRow);
  if(placementGuard){await placementGuard();target=await chooseTarget();if(!target)return await placementCheckpoint('no free visible connection position before drag');}
  await guard();need(await settledRow(),'connection palette item moved before the drag');
  effect=true;await page.mouse.move(source.x,source.y);await page.mouse.down();
  try{await page.mouse.move(target.x,target.y,{steps:12});}finally{await page.mouse.up();}
  // Loginom adds the reference at the drop. Without one after 20 s and no
  // loading mask the drop made nothing: refuse instead of waiting for the
  // operation deadline.
  const dropped=Date.now();
  const reference=await wait('connection graph reference',async()=>await page.evaluate(before=>{const m=bg.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.FController;const added=m.FDiagram.FNodes.FCollection.filter(n=>!before.some(b=>b.id===n.FGuid));if(added.length>1)throw Error('Unexpected graph additions');const n=added[0];if(!n)return null;const ports=(n.FPorts??[]).flatMap(p=>p.FCollection??[]);if(ports.length!==1)throw Error('New node is not a connection reference');const tid=m.FDiagram.FmxGraph.view.getState(ports[0].FCell)?.shape?.node?.getAttribute('data-tid');if(!tid)return null;if(!tid.endsWith(';Output_Connection-0'))throw Error('New node is not a connection reference');return {node_id:n.FGuid};},beforeGraph)
   ??(Date.now()-dropped>=20000&&!await page.locator('.x-mask:visible,.x-mask-msg:visible,.bg-mask-message:visible').count()?{missing:true}:null));
  need(!reference.missing,'connection reference did not appear after the drag');
  await click(t.workflow_ref.prefix+';ModelForm;pnlVendorsContainer;p.h;p.t');await quiet();
  return {verified:true,cleanup_complete:true,effect_possible:true,...(placementNavigation?{placement_navigation:placementNavigation}:{}),connection:{...connection,reference_node_id:reference.node_id},document_id:t.document_id,workflow_id:t.workflow_ref.workflow_id};
 }catch(error){
  if(abandon)try{return await abandon(error);}catch{}
  return {verified:false,cleanup_complete:!effect,effect_possible:effect,...(placementNavigation?{placement_navigation:placementNavigation}:{}),error:String(error.message).slice(0,1000)};}
 finally{await owner.dispose();}
}

import {NODE_TYPES} from '../node-contracts.mjs';
import {visualizerCardOp} from './visualizer-card.mjs';

const actionKey='visualizer.regression_report';
const unconfirmed='REGRESSION_REPORT_UNCONFIRMED';
const shape=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const guid={type:'string',pattern:'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'};
const {document_id,workflow_id,node_id}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id};
const text={type:'string',minLength:1,maxLength:160};
const numberText={...text,maxLength:48,pattern:/^[−+-]?\d+(?:[ \u00a0\u202f]\d{3})*(?:[.,]\d+)?(?:[Ee][−+-]?\d+)?$/.source};
const linearIcon=NODE_TYPES['datamining.lin_regression'].icon_class;

export const visualizerRegressionReportOp={
  tool:{
    name:'dock_visualizer_regression_report',
    description:'Read the intercept, named coefficients and ordinary R² in the Studio Linear Regression Report on Component of an active trained node. Uses the matching card or adds it to the working package if absent. Pass prepared document, workflow and observed node IDs, and view_guid if several cards match. Returns to the same scenario without execution or saving.',
    inputSchema:shape({operation_id:document_id,...identity,view_guid:guid},['operation_id',...Object.keys(identity)]),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:60_000,output_schema:shape({
    ...identity,port_guid:guid,view_guid:guid,intercept:{oneOf:[numberText,{const:null}]},
    coefficients:{type:'array',maxItems:32,items:shape({predictor:text,value:numberText})},
    r_squared:numberText,created:{type:'boolean'},returned_to_scenario:{const:true},
  })},
  enabled:visualizerCardOp.enabled,
  connectionGuard:'in-receipt',
  // May add a Linear Regression Report card to the working package when absent;
  // existing-card reads emit effect_possible: false so clean packages stay clean.
  mutates_package:true,
  prepare(request,context) {
    const prepared=visualizerCardOp.prepare(request,context);
    return {...prepared,checkpoint:{...prepared.checkpoint,workflowRef:prepared.checkpoint.workflow},
      browserTask:{...prepared.browserTask,actionKey,linearIcon,numberPattern:numberText.pattern,unconfirmed}};
  },
  browserCode:task=>`(${readRegressionReport})(page,${JSON.stringify(task)},${regressionSession})`,
  verifyCode:task=>`async page=>page.evaluate(${regressionSession},${JSON.stringify({...task,recovery:true})})`,
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    if (outcome.phase!=='verified' || outcome.effect_possible!==outcome.output.created || outcome.cleanup_complete!==true
      || Object.keys(identity).some(key=>outcome.output[key]!==parameters[key])
      || (parameters.view_guid && (outcome.output.view_guid!==parameters.view_guid || outcome.output.created)))
      throw Error('Regression report receipt differs from the admitted request');
  },
  uncertainCode:unconfirmed,
  inspectInstruction:'Inspect the original operation and verify the same scenario. Use observed-state recovery only when Dock has a readback from the original report.',
};

async function readRegressionReport(page,task,createSession) {
  let session,stage,launched=false,addStarted=false,returnStarted=false,returned=false;
  let selection,infoOpened=false,infoRestoreStarted=false;
  const receipt=(status,error=null,output={})=>({
    status,action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':status==='NOT_APPLIED'?'preconditions':'unverified',
    effect_possible:addStarted || status==='AMBIGUOUS',cleanup_complete:status!=='AMBIGUOUS',error,trace:[],output,
  });
  let deadline=task.deadline-5000;
  const remaining=()=>{
    const ms=deadline-Date.now();
    if (ms<=0) throw Error('timeout');
    return ms;
  };
  const read=(name,arg)=>{
    stage=name;
    return session.evaluate((s,input)=>s.step(input),{name,arg});
  };
  const wait=async(name,arg)=>{
    for (;;) {
      remaining();
      const value=await read(name,arg);
      if (value!==null) return value;
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  };
  const click=async(name,arg,{method='click',atPoint=false,beforeClick}={})=>{
    await wait(name,arg);
    const handle=await session.evaluateHandle((s,input)=>s.step(input),{name,arg,handle:true});
    try {
      const element=handle.asElement();
      if (!element) throw Error('control_changed');
      if (!atPoint) await element[method]({trial:true,timeout:remaining()});
      const current=await session.evaluate((s,input)=>s.step(input),{name,arg,expected:element});
      if (!current) throw Error('control_changed');
      const timeout=remaining();
      beforeClick?.();
      if (atPoint) await page.mouse.click(current.x,current.y);
      else await element[method]({timeout});
    } finally { await handle.dispose(); }
  };
  const restoreInfo=async()=>{
    if (!infoOpened) return;
    if (infoRestoreStarted) throw Error('info_restore_unconfirmed');
    infoRestoreStarted=true;
    if (await wait('info',selection)) {
      await click('hide_info',selection);
      await wait('info_hidden',selection);
    }
    infoOpened=false;
  };
  const restore=async(output)=>{
    returnStarted=true;
    deadline=task.deadline;
    await restoreInfo();
    if (output && !await read('keep_proof',{selection,output})) throw Error('report_changed');
    const navigation=await wait('return_control');
    await click(navigation.name,navigation.fromReport);
    if (navigation.name==='up' && navigation.fromReport) {
      if (await wait('after_up')==='cards') await click('up',false);
    }
    await wait('returned');
    returned=true;
  };
  try {
    session=await page.evaluateHandle(createSession,task);
    const preflight=await read('start');
    if (preflight.error) return receipt('NOT_APPLIED',preflight.error);
    let node=await wait('node',true);
    if (node.hover) {
      await page.mouse.move(node.point.x,node.point.y);
      node=await wait('node');
    }
    if (node.point) await click('node',undefined,{atPoint:true});
    await click('launch',undefined,{atPoint:true,beforeClick:()=>{launched=true;}});
    selection=await wait('card_inventory');
    if (selection.error) {
      await restore();
      return receipt('NOT_APPLIED',selection.error);
    }
    if (!selection.viewGuid) {
      await click('vendor',selection);
      await click('add',selection,{beforeClick:()=>{addStarted=true;}});
      selection.viewGuid=await wait('added',selection);
      selection.created=true;
    }
    await click('card',selection,{method:'dblclick'});
    if (!await wait('info',selection)) {
      await click('show_info',selection,{beforeClick:()=>{infoOpened=true;}});
    }
    const output=await wait('report',selection);
    await restore(output);
    return receipt('SUCCEEDED',null,output);
  } catch {
    const failedStage=stage;
    if (launched && !returnStarted) {
      try { await restore(); } catch {}
    }
    const uncertain=addStarted || (launched && !returned);
    return receipt(uncertain?'AMBIGUOUS':'NOT_APPLIED',{
      code:uncertain?task.unconfirmed:'REGRESSION_REPORT_UNAVAILABLE',
      message:`Studio could not verify the linear regression report step ${failedStage??'start'}.`,
    });
  } finally { await session?.dispose().catch(()=>{}); }
}

function regressionSession(task) {
  const request=task.parameters;
  const prefix=task.workflow.prefix, viewsTid=prefix+';ViewsForm';
  const graphTid=prefix+';ModelForm;cmpDiagram';
  const prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const record=prep?.receipts?.get(task.source);
  const workflow=record?.stepWorkflowNode??record?.nodeTargetWorkflowNode;
  const owner=record?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm;
  const workspace=main?.Items?.Workspace, tab=workspace?.getActiveTab();
  const tag=element=>element?.getAttribute('data-tid');
  const visible=element=>element?.isConnected && element.checkVisibility({checkVisibilityCSS:true});
  const exact=(tid,root=document)=>[...root.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const bound=(element,tid,root=document)=>visible(element) && exact(tid,root).length===1 && exact(tid,root)[0]===element;
  const blocked=()=>[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],.x-window,.x-mask-msg,.bg-mask-message')]
    .some(element=>{
      if (!visible(element)) return false;
      const box=element.getBoundingClientRect();
      return box.bottom>0 && box.right>0 && box.top<innerHeight && box.left<innerWidth;
    });
  const require=(condition,reason)=>{if (!condition) throw Error(reason);};
  const linearVendor=value=>value?.constructor?.name==='LinRegressReportViewVendor'
    || (typeof value==='function' && value.name==='LinRegressReportViewVendor');
  const vendor=view=>linearVendor(view?.Vendor);
  const guid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const refuse=(code,message)=>({error:{code,message}});
  const proofKey='visualizerRegressionReportProof';
  let graphTarget=task.recovery?prep?.[proofKey]?.graphTarget:null;
  let graphBefore,tabsBefore,node,nodeData,nodeCell,nodeTid,ports,views,inventory,component,panel,opened,stable;

  function workflowModule() {
    for (let child=workflow,depth=0;child && depth<32;child=child.ParentNode,depth++) {
      const parent=child.ParentNode;
      if (parent?.ParentNode===record.packageNode && parent.FWorkflowNode===child) return parent;
    }
    return null;
  }

  function surface() {
    const conn=main?.FMapTree?.FServerConnection, controller=tab?.Controller;
    require(Date.now()<task.deadline,'timeout');
    require(location.origin===task.origin && location.pathname===task.pathname && app?.Version===task.build
      && prep?.document===document && prep.id===request.document_id && prep.receipts.get(task.source)===record
      && record?.phase==='verified' && record.workflowId===request.workflow_id
      && JSON.parse(record.request).session===task.sessionId && !prep.stepActivation
      && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      && conn?.Connected===true && !!conn.Session && main.FReconnecting!==true && owner?.connection===conn
      && owner.nativeSession===conn.Session && owner.remote===conn.FRemoteSession && owner.local===conn.FSession
      && owner.account===task.account && conn.UserName===task.account && record.packageNode?.ReadOnly===false
      && workspace.getActiveTab()===tab && bound(record.tab,task.workflow.tab_tid)
      && record.tab.classList.contains('x-tab-active') && workflow,'owner_changed');
    const current=controller?.Node?.data?.node, model=controller?.FController;
    if (model instanceof app.ModelForm) {
      const root=model.FDiagram?.FmxGraph?.container;
      if (!bound(root,graphTid)) return null;
      if (current!==workflow) {
        // Up can restore ModelForm while leaving the report's model node current.
        if (!app.ModelNodeTreeNode || !(current instanceof app.ModelNodeTreeNode)
          || current.ParentNode!==workflow || current.FGuid!==request.node_id
          || (record.stepWorkflowNode??record.nodeTargetWorkflowNode)!==workflow
          || tab.tab?.el?.dom!==record.tab) return null;
        const module=workflowModule(), data=current.FModelNode, nodes=model.FDiagram.FNodes?.FCollection;
        if (!module || !data || !Array.isArray(nodes) || nodes.length>200 || (task.recovery && !graphTarget)) return null;
        const matches=nodes.filter(n=>n.FGuid===request.node_id || n.data===data);
        const [target]=matches;
        if (matches.length!==1 || target.FGuid!==request.node_id || target.FIconCls!==task.linearIcon
          || target.data!==data || (graphTarget && (graphTarget.model!==model || graphTarget.root!==root
            || graphTarget.module!==module || graphTarget.node!==target || graphTarget.data!==data))) return null;
      }
      return {kind:'graph',model,root};
    }
    if (model?.constructor?.name!=='ViewsForm' || (views && views!==model)) return null;
    for (let parent=current,depth=0;parent && parent!==workflow && depth<8;parent=parent.ParentNode,depth++) {
      if (parent.ParentNode!==workflow || parent.FGuid!==request.node_id || parent.FModelNode!==nodeData
        || model.FModelNode!==nodeData) continue;
      const root=model.FView?.el?.dom;
      return bound(root,viewsTid)?{kind:'views',model,root}:null;
    }
    return null;
  }

  function graphSignature(model) {
    const diagram=model.FDiagram, nodes=diagram.FNodes?.FCollection, links=diagram.FLinks?.FCollection;
    require(Array.isArray(nodes) && nodes.length<=200 && Array.isArray(links) && links.length<=400,'graph_unavailable');
    const sorted=rows=>rows.sort((a,b)=>String(a[0]).localeCompare(String(b[0])));
    return JSON.stringify([sorted(nodes.map(n=>{
      const geometry=n.FCell?.geometry;
      return [n.FGuid,n.FIconCls,n.FLabel?.FRawValue,geometry?.x,geometry?.y,geometry?.width,geometry?.height,
        n.FPorts?.flatMap(group=>group.FCollection.map(port=>[port.FGuid,port.FType,port.FSubType]))];
    })),sorted(links.map(link=>[link.FGuid,link.FSourcePort?.parent?.FGuid,link.FSourcePort?.FGuid,
      link.FTargetPort?.parent?.FGuid,link.FTargetPort?.FGuid]))]);
  }

  function targetAt(element,accepts) {
    const box=element?.getBoundingClientRect();
    if (!box || box.width<=0 || box.height<=0) return null;
    for (const dy of [0.5,0.25,0.35,0.75]) for (const dx of [0.5,0.25,0.75]) {
      const x=box.x+box.width*dx,y=box.y+box.height*dy;
      if (x<0 || y<0 || x>=innerWidth || y>=innerHeight) continue;
      const hit=document.elementFromPoint(x,y);
      if (hit && accepts(hit,x,y)) return {x,y};
    }
    return null;
  }

  function activeOutputs(s) {
    const diagram=s.model.FDiagram, graph=diagram.FmxGraph;
    const outputs=node.FPorts?.flatMap(group=>group.FCollection)
      .filter(port=>port.FType===1 && port.FSubType===1 && port.parent===node && port.FCell?.parent===nodeCell);
    if (outputs?.length!==2) return null;
    return [0,1].map(index=>{
      const tid=nodeTid+';Output_Data-'+index;
      const candidates=outputs.filter(port=>{
        const drawing=graph.view.getState(port.FCell)?.shape?.node;
        const [image,...others]=drawing?.querySelectorAll('image')??[];
        const icon=(image?.getAttribute('href')??image?.getAttribute('xlink:href'))?.split('/').at(-1);
        return image && !others.length && ['output_table_active.svg','output_table_active_no_automapping.svg'].includes(icon)
          && (bound(drawing,tid,s.root) || (!tag(drawing) && visible(drawing) && s.root.contains(drawing)
            && diagram.TestIdentifier?.GetId(port.FCell)===tid));
      });
      return candidates.length===1?candidates[0]:null;
    });
  }
  async function active() {
    if (node.FRunning || await nodeData.Status!==4 || !ports?.every(Boolean)) return false;
    const statuses=await Promise.all(ports.map(async port=>await (await port.data.Socket)?.Status));
    return statuses.every(status=>status===3) && !node.FRunning;
  }
  const sameTabs=before=>before?.length===workspace.items?.items?.length
    && before.every((item,index)=>workspace.items.items[index]===item);
  const inventoryMatches=()=>inventory?.length===Object.keys(views.FViewDescList??{}).length
    && inventory.every(([id,desc])=>views.FViewDescList[id]===desc);
  const componentMatches=({portGuid})=>component.Type===1 && views.FPortList?.[portGuid]===component
    && Object.values(views.FPortList).filter(item=>item.Type===1).length===1 && component.Panel===panel;
  const viewTid=(tid,name)=>tid?.startsWith(viewsTid+';'+name)
    && /^(?:-\d+)?$/.test(tid.slice(viewsTid.length+name.length+1));

  async function step({name,arg,handle,expected}) {
    const s=surface();
    const control=(element,point,admit)=>{
      if (!visible(element) || point===null) return null;
      if (handle) return element;
      if (expected && expected!==element) return false;
      if (expected) admit?.();
      return point??true;
    };
    if (name==='start') {
      if (s?.kind!=='graph' || blocked()) return refuse('REGRESSION_SCENARIO_REQUIRED','Open the prepared Studio scenario.');
      const candidates=s.model.FDiagram.FNodes?.FCollection?.filter(n=>n.FGuid===request.node_id);
      if (candidates?.length!==1 || candidates[0].FIconCls!==task.linearIcon)
        return refuse('REGRESSION_LINEAR_NODE_REQUIRED','Choose one observed Linear Regression node.');
      [node]=candidates;
      nodeData=node.data;
      nodeCell=node.FCell;
      graphTarget={model:s.model,root:s.root,module:workflowModule(),node,data:nodeData};
      nodeTid=tag(s.model.FDiagram.FmxGraph.view.getState(nodeCell)?.shape?.node);
      ports=nodeTid?.startsWith(prefix+';Graph;')?activeOutputs(s):null;
      if (!nodeTid?.startsWith(prefix+';Graph;') || !await active() || surface()?.model!==s.model)
        return refuse('REGRESSION_REPORT_INACTIVE','The Linear Regression node must already be trained and active.');
      graphBefore=graphSignature(s.model);
      const tabs=workspace.items?.items;
      require(Array.isArray(tabs) && tabs.includes(tab),'tabs_unavailable');
      tabsBefore=[...tabs];
      return {};
    }
    if (blocked()) return null;
    if (name==='returned') {
      if (s?.kind!=='graph') return null;
      require(graphSignature(s.model)===graphBefore && sameTabs(tabsBefore),'scenario_changed');
      return true;
    }
    if (name==='after_up') {
      if (s?.kind==='graph') return 'graph';
      return s?.kind==='views' && !s.model.FActiveViewGuid && inventoryMatches()?'cards':null;
    }
    if (name==='node' || name==='launch') {
      if (s?.kind!=='graph' || s.model!==graphTarget.model) return null;
      const diagram=s.model.FDiagram, graph=diagram.FmxGraph;
      if (expected) require(await active() && surface()?.model===s.model
        && diagram.FNodes.FCollection.filter(n=>n.FGuid===request.node_id).length===1
        && diagram.FNodes.FCollection.includes(node) && node.data===nodeData && node.FCell===nodeCell
        && node.FIconCls===task.linearIcon && graphSignature(s.model)===graphBefore && sameTabs(tabsBefore)
        && activeOutputs(s)?.every((port,index)=>port===ports[index]),'node_changed');
      const drawing=graph.view.getState(nodeCell)?.shape?.node;
      if (!bound(drawing,nodeTid,s.root)) return null;
      const interactive='button,a,input,select,textarea,[role="button"],[role="menuitem"]';
      const direct=(hit,element)=>element.contains(hit) && hit.closest('[data-tid]')===element
        && (!hit.closest(interactive) || hit.closest(interactive)===element);
      const atCell=(hit,x,y)=>{
        const hitOwner=hit.closest('[data-tid]');
        if (hit===s.root || !s.root.contains(hit) || (hitOwner && hitOwner!==s.root && hitOwner!==drawing)
          || hit.closest(interactive)) return null;
        const box=s.root.getBoundingClientRect();
        return graph.getCellAt?.(x-box.x+s.root.scrollLeft,y-box.y+s.root.scrollTop);
      };
      const choice=graph.getSelectionCells();
      const selected=choice.length===1 && choice[0]===nodeCell;
      const tid=nodeTid+';Visualizers', controls=exact(tid,s.root), [launcher]=controls;
      const launchPoint=selected && controls.length===1 && visible(launcher)?targetAt(launcher,(hit,x,y)=>{
        if (direct(hit,launcher)) return true;
        const cell=atCell(hit,x,y);
        return cell?.parent===nodeCell && diagram.TestIdentifier?.GetId(cell)===tid;
      }):null;
      if (name==='launch') return control(launcher,launchPoint);
      if (launchPoint) return {point:null};
      const point=targetAt(drawing,hit=>direct(hit,drawing));
      if (point) return handle || expected?control(drawing,point):{point};
      const hover=arg && selected && targetAt(drawing,(hit,x,y)=>atCell(hit,x,y)===nodeCell);
      return hover?{point:hover,hover:true}:null;
    }

    if (s?.kind!=='views') return null;
    views=s.model;
    if (['return_control','scenario','up'].includes(name)) {
      const activeGuid=views.FActiveViewGuid;
      if (activeGuid && (!opened || views.FViewDescList?.[activeGuid]!==opened)) return null;
      if (name==='up' && !!activeGuid!==arg) return null;
      if (!sameTabs(tabsBefore) || (inventory && !inventoryMatches())) return null;
      const crumb=task.workflow.navigation_path.at(-1), [element]=crumb?exact(crumb.tid):[];
      const cmp=element && globalThis.Ext?.getCmp(element.id);
      const scenario=cmp?._node?.data?.node===workflow && cmp.el?.dom===element && bound(element,crumb.tid)?element:null;
      if (name==='scenario') return control(scenario);
      if (name==='return_control' && scenario) return {name:'scenario',fromReport:!!activeGuid};
      const upTid=prefix+';up', [up]=exact(upTid);
      if (!bound(up,upTid)) return null;
      return name==='up'?control(up):{name:'up',fromReport:!!activeGuid};
    }
    if (name==='card_inventory') {
      if (!views.FCardsContextMenu) return null;
      require(!views.FActiveViewGuid && await active() && surface()?.model===views,'viewer_changed');
      inventory=Object.entries(views.FViewDescList??{});
      require(inventory.length<=100 && inventory.every(([id])=>guid(id)),'inventory_unavailable');
      const panels=Object.entries(views.FPortList??{}).filter(([,panel])=>panel.Type===1);
      if (panels.length!==1) return refuse('REGRESSION_REPORT_COMPONENT_REQUIRED','The report requires one Component port.');
      const [[portGuid,entry]]=panels;
      if (!guid(portGuid) || !bound(entry.Panel?.el?.dom,viewsTid+';cntPorts;'+portGuid,s.root)) return null;
      component=entry;
      panel=entry.Panel;
      const cards=inventory.filter(([,desc])=>desc.PortPanel===panel && vendor(desc));
      const candidates=request.view_guid?cards.filter(([id])=>id===request.view_guid):cards;
      if (candidates.length>1 || (request.view_guid && !candidates.length))
        return refuse('REGRESSION_REPORT_CARD_REQUIRED',candidates.length>1
        ?'Choose a matching report by view_guid: '+candidates.slice(0,8).map(([id])=>id).join(', ')
        :'No matching linear report card was found on the Component port.');
      return {portGuid,viewGuid:candidates[0]?.[0]??null,created:false};
    }
    if (name==='vendor' || name==='add') {
      if (expected) require(await active() && surface()?.model===views && !blocked()
        && inventoryMatches() && componentMatches(arg) && !views.FActiveViewGuid,'viewer_changed');
      if (!componentMatches(arg) || !inventoryMatches() || views.FActiveViewGuid) return null;
      const tree=views.Items?.pnlVendors, vendorRoot=tree?.el?.dom;
      if (!visible(vendorRoot) || !s.root.contains(vendorRoot)) return null;
      const icons=[...vendorRoot.querySelectorAll('.bg-vendor-icon-linregressreportview')].filter(visible);
      if (icons.length!==1) return null;
      if (name==='vendor') return control(icons[0]);
      const selected=tree.getSelectionModel?.().getSelection();
      const selectedData=selected?.[0]?.data;
      if (selected?.length!==1 || (!linearVendor(selectedData?.vendor)
        && selectedData?.iconCls!=='bg-vendor-icon-linregressreportview')) return null;
      const buttons=[...panel.el.dom.querySelectorAll('[data-tid]')].filter(el=>visible(el) && viewTid(tag(el),'ViewerAddCard'));
      return buttons.length===1?control(buttons[0]):null;
    }
    if (name==='added') {
      require(await active() && surface()?.model===views && componentMatches(arg) && !blocked(),'viewer_changed');
      const entries=Object.entries(views.FViewDescList??{});
      const additions=entries.filter(([id])=>!inventory.some(([previous])=>previous===id));
      require(additions.length<=1 && inventory.every(([id,desc])=>views.FViewDescList[id]===desc),'inventory_changed');
      if (!additions.length) return null;
      const [[id,desc]]=additions;
      require(guid(id) && desc.PortPanel===panel && vendor(desc),'card_changed');
      inventory=entries;
      return id;
    }
    if (name==='card') {
      const desc=views.FViewDescList?.[arg.viewGuid], element=desc?.ViewerCard?.FView?.el?.dom;
      if (expected) require(await active() && surface()?.model===views && !blocked()
        && inventoryMatches() && !views.FActiveViewGuid && componentMatches(arg)
        && desc?.PortPanel===panel && views.FViewDescList[arg.viewGuid]===desc,'viewer_changed');
      return vendor(desc) && componentMatches(arg) && desc.PortPanel===panel && panel.el.dom.contains(element) && viewTid(tag(element),'ViewerCard')
        && bound(element,tag(element),s.root)?control(element,undefined,()=>{opened=desc;}):null;
    }
    if (['info','info_hidden','show_info','hide_info','report','keep_proof'].includes(name)) {
      const {portGuid,viewGuid,created}=name==='keep_proof'?arg.selection:arg;
      require(inventoryMatches(),'inventory_changed');
      const base=opened?.BaseView, root=base?.FView?.el?.dom;
      if (views.FActiveViewGuid!==viewGuid || views.FViewDescList[viewGuid]!==opened
        || base?.constructor?.name!=='LinRegressReportView' || base.FStatus!==4
        || !viewTid(tag(root),'LinRegressReportView') || !bound(root,tag(root),s.root)) return null;
      const stillOwned=async()=>await active() && surface()?.model===views && !blocked()
        && opened.BaseView===base && views.FActiveViewGuid===viewGuid && inventoryMatches()
        && componentMatches({portGuid}) && opened.PortPanel===panel && sameTabs(tabsBefore);
      const info=base.Items?.grdModelInfo?.el?.dom, infoVisible=visible(info) && root.contains(info);
      if (name==='info' || name==='info_hidden') {
        if (infoVisible) return name==='info'?true:null;
        if (base.Items?.btnShowModelInfo?.pressed===false) return name==='info'?false:true;
        return null;
      }
      if (name==='show_info' || name==='hide_info') {
        const button=base.Items?.btnShowModelInfo, element=button?.el?.dom, hiding=name==='hide_info';
        if (expected) require(await stillOwned() && base.Items.btnShowModelInfo===button,'viewer_changed');
        return infoVisible===hiding && button?.pressed===hiding && root.contains(element) && !button.isDisabled?.()
          && !button.disabled?control(element):null;
      }
      if (name==='keep_proof') {
        require(await stillOwned(),'viewer_changed');
        prep[proofKey]={operationId:task.operationId,source:task.source,request:JSON.stringify(request),graphBefore,graphTarget,tabsBefore,
          output:arg.output};
        return true;
      }
      const values=snapshot(base,root);
      if (!values || !await stillOwned()) return null;
      const signature=JSON.stringify(values), same=stable===signature;
      stable=signature;
      if (!same) return null;
      return {document_id:request.document_id,workflow_id:request.workflow_id,node_id:request.node_id,
        port_guid:portGuid,view_guid:viewGuid,...values,created,returned_to_scenario:true};
    }
    throw Error('invalid_regression_report_step');
  }

  function snapshot(base,root) {
    const readRows=(id,ids,max)=>{
      const grid=base.Items?.[id], element=grid?.el?.dom, store=grid?.getStore?.();
      if (!visible(element) || !root.contains(element) || !store || store.isLoading?.()) return null;
      const columns=grid.getVisibleColumns?.()??grid.headerCt?.getGridColumns?.(), view=grid.getView?.();
      const matches=ids.map(names=>columns?.filter(col=>names.includes(col.getItemId?.()??col.itemId) && !col.hidden));
      if (!view || matches.some(list=>list?.length!==1)) return null;
      const rows=store.getRange?.();
      if (!Array.isArray(rows) || rows.length!==store.getCount() || rows.length>max) return null;
      const values=[];
      for (const row of rows) {
        const cells=matches.map(([col])=>{
          const cell=(col.getView?.()??view).getCell?.(row,col,true);
          return cell?.dom??cell;
        });
        if (cells.some(cell=>!visible(cell) || !element.contains(cell))) return null;
        values.push(cells.map(cell=>cell.textContent.trim()));
      }
      return values;
    };
    const info=readRows('grdModelInfo',[['colModelParam'],['colModelValue']],32);
    const factors=readRows('trpReport',[['colRepAttribute','colRepNode'],['colRepCoefficient']],33);
    if (!info || !factors) return null;
    const pattern=new RegExp(task.numberPattern);
    const numeric=value=>value.length<=48 && pattern.test(value);
    const r2=info.filter(([label])=>label==='Коэффициент детерминации');
    const constants=factors.filter(([label])=>label==='Константа');
    const intercept=constants[0]?.[1]||null;
    if (r2.length!==1 || !numeric(r2[0][1]) || constants.length>1 || (intercept!==null && !numeric(intercept))) return null;
    if (intercept===null && !info.some(([label,value])=>label==='Константа' && ['Выключена', 'Исключена'].includes(value))) return null;
    const coefficients=factors.filter(([label])=>label!=='Константа').map(([predictor,value])=>({predictor,value}));
    if (coefficients.length>32 || coefficients.some(({predictor,value})=>!predictor || predictor.length>160 || !numeric(value)))
      return null;
    return {intercept,coefficients,r_squared:r2[0][1]};
  }

  function recovery() {
    const proof=prep?.[proofKey], s=surface();
    require(proof?.operationId===task.operationId && proof.source===task.source && proof.request===JSON.stringify(request)
      && s?.kind==='graph' && !blocked() && sameTabs(proof.tabsBefore)
      && graphSignature(s.model)===proof.graphBefore,'original_report_proof_unavailable');
    return {status:'SUCCEEDED',action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,
      phase:'verified',effect_possible:proof.output.created,cleanup_complete:true,error:null,trace:[],output:proof.output};
  }

  return task.recovery?recovery():{step};
}

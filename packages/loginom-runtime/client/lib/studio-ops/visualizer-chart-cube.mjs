import {visualizerCardOp} from './visualizer-card.mjs';

const actionKey='visualizer.chart_cube';
const unconfirmed='VISUALIZER_CONFIGURATION_UNCONFIRMED';
const shape=(properties,required=Object.keys(properties))=>({type:'object',properties,required,additionalProperties:false});
const list=(items,maxItems)=>({type:'array',items,maxItems});
const field={type:'string',minLength:1,maxLength:200};
const guid={type:'string',pattern:'^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'};
const {document_id,workflow_id,node_id,output_port}=visualizerCardOp.tool.inputSchema.properties;
const identity={document_id,workflow_id,node_id,output_port,kind:{enum:['chart','cube']}};
const count={type:'integer',minimum:0};
const chart=shape({column:field,point_count:count,points:list(shape({x:count,y:{type:'number'}}),8)});
const cell={type:'string',maxLength:96};
const cube=shape({dimension:field,fact:field,aggregation:{const:'sum'},
  groups:list(shape({label:cell,value:cell}),8),total:{oneOf:[cell,{const:null}]}});
const recoveryInstruction='Inspect the original operation. Return to its scenario if needed and accept the observed state only when Dock can verify the original result.';

export const visualizerChartCubeOp={
  tool:{
    name:'dock_visualizer_chart_cube',
    description:'Open or add a Studio Chart or Cube on an already active tabular output. Use kind chart with column to plot one numeric series by row index, or kind cube with dimension and fact to group rows and sum a numeric field. Use exact technical field names and the graph port suffix, e.g. Output_Data-0. Pass view_guid if several matching cards exist. Verifies the rendered result and returns to the scenario without saving the package.',
    inputSchema:shape({operation_id:document_id,...identity,view_guid:guid,column:field,dimension:field,fact:field},
      ['operation_id',...Object.keys(identity)]),
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:60_000,
    output_schema:shape({...identity,port_guid:guid,view_guid:guid,created:{type:'boolean'},chart,cube,
      returned_to_scenario:{const:true}},[...Object.keys(identity),'port_guid','view_guid','created','returned_to_scenario'])},
  enabled:visualizerCardOp.enabled,
  connectionGuard:'in-receipt',
  prepare(request,context) {
    const {kind,column,dimension,fact}=request;
    if (kind==='chart'?(!column?.trim() || dimension!==undefined || fact!==undefined):
      (!dimension?.trim() || !fact?.trim() || dimension===fact || column!==undefined))
      throw Error('Use column for Chart, or distinct dimension and fact names for Cube.');
    const prepared=visualizerCardOp.prepare(request,context);
    return {...prepared,checkpoint:{...prepared.checkpoint,workflowRef:prepared.checkpoint.workflow},
      browserTask:{...prepared.browserTask,actionKey,unconfirmed}};
  },
  browserCode:task=>`(${configureVisualizer})(page,${JSON.stringify(task)},${visualizerSession})`,
  verifyCode:task=>`async page=>page.evaluate(${visualizerSession},${JSON.stringify({...task,recovery:true})})`,
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const {output}=outcome;
    if (outcome.phase!=='verified' || Object.keys(identity).some(key=>output[key]!==parameters[key])
      || (parameters.view_guid && (output.view_guid!==parameters.view_guid || output.created))
      || (parameters.kind==='chart'
        ?(!output.chart || output.cube || output.chart.column!==parameters.column || !output.chart.points.length
          || output.chart.point_count<output.chart.points.length)
        :(!output.cube || output.chart || output.cube.dimension!==parameters.dimension
          || output.cube.fact!==parameters.fact || !output.cube.groups.length)))
      throw Error('Visualizer configuration receipt differs from the admitted request');
  },
  uncertainCode:unconfirmed,
  inspectInstruction:recoveryInstruction,
};

async function configureVisualizer(page,task,createSession) {
  let session,port,viewGuid,created=false,effect=false,launchAttempted=false,opened=false;
  let stageName='start',deadline=task.deadline,finished=false,returning=false;
  const receipt=(status,error=null,output={})=>({
    status,action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':status==='NOT_APPLIED'?'preconditions':'unverified',
    effect_possible:effect,cleanup_complete:status!=='AMBIGUOUS',error,trace:[],output,
  });
  const remaining=()=>{
    const ms=deadline-Date.now();
    if (ms<=0) throw Error('timeout');
    return ms;
  };
  const read=(stage,arg)=>{
    stageName=stage;
    return session.evaluate((s,input)=>s.step(input),{stage,arg});
  };
  const wait=async(stage,arg)=>{
    for (;;) {
      remaining();
      const value=await read(stage,arg);
      if (value!==null) return value;
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  };
  const gesture=async(stage,arg,{method='click',mutates=false,atPoint=false}={})=>{
    const attempts=stage==='visualizers'?2:1;
    for (let attempt=0;attempt<attempts;attempt++) {
      await wait(stage,arg);
      const handle=await session.evaluateHandle((s,input)=>s.step(input),{stage,arg,handle:true});
      try {
        const element=handle.asElement();
        if (element && !atPoint) await element[method]({trial:true,timeout:remaining()});
        const current=element && await session.evaluate((s,input)=>s.step(input),{stage,arg,expected:element});
        if (!current) continue;
        const timeout=remaining();
        effect ||= mutates;
        if (stage==='visualizers') launchAttempted=true;
        if (stage==='card') opened=true;
        if (atPoint) await page.mouse.click(current.x,current.y);
        else await element[method]({timeout});
        return;
      } finally { await handle.dispose(); }
    }
    throw Error('control_changed');
  };
  const apply=async()=>{
    await gesture('apply',viewGuid,{mutates:true});
    await wait('apply_closed',viewGuid);
  };
  const returnToGraph=async()=>{
    returning=true;
    deadline=task.deadline;
    const location=await wait('return_surface');
    if (location==='views') {
      await gesture('scenario',opened?viewGuid:undefined);
      await wait('scenario_return');
    }
    finished=true;
  };
  const refuse=async(code,message)=>{
    if (launchAttempted) await returnToGraph();
    return receipt('NOT_APPLIED',{code,message});
  };
  try {
    session=await page.evaluateHandle(createSession,task);
    const surface=await read('start');
    if (surface!=='graph') return await refuse('VISUALIZER_SCENARIO_REQUIRED','Open the prepared scenario canvas.');
    port=await wait('port');
    if (port.refusal) return await refuse(port.refusal,port.message);
    const fields=await read('fields');
    if (fields.refusal) return await refuse(fields.refusal,fields.message);
    let selection=await wait('node',true);
    if (selection.hover) {
      remaining();
      await page.mouse.move(selection.point.x,selection.point.y);
      selection=await wait('node');
    }
    if (selection.point) {
      remaining();
      await page.mouse.click(selection.point.x,selection.point.y);
    }
    deadline-=5000;
    await gesture('visualizers',undefined,{atPoint:true});
    const views=await wait('views');
    if (task.parameters.view_guid && !views.matches.includes(task.parameters.view_guid))
      return await refuse('VISUALIZER_CARD_NOT_FOUND','The requested card is not on this output.');
    if (!task.parameters.view_guid && views.matches.length>1)
      return await refuse('VISUALIZER_CARD_REQUIRED','Choose one card by view_guid: '+views.matches.slice(0,8).join(', '));
    viewGuid=task.parameters.view_guid??views.matches[0];
    if (!viewGuid) {
      await gesture('vendor');
      await gesture('add',views.all,{mutates:true});
      viewGuid=await wait('added',views.all);
      created=true;
    }
    await gesture('card',viewGuid,{method:'dblclick'});
    const plan=await wait('plan',viewGuid);
    if (plan.refusal && !effect) return await refuse(plan.refusal,plan.message);
    if (plan.refusal) throw Error(plan.refusal);
    if (task.parameters.kind==='chart' && !plan.configured) {
      effect=true;
      await read('chart_drop',viewGuid);
      await apply();
    }
    if (task.parameters.kind==='cube') {
      if (!plan.rowConfigured) {
        effect=true;
        await read('cube_row',viewGuid);
        await wait('cube_row_ready',viewGuid);
      }
      if (!plan.configured) {
        await gesture('tune',viewGuid);
        const fact=await wait('case',viewGuid);
        if (!fact.present) {
          effect=true;
          await read('add_case',viewGuid);
        }
        await wait('sum_state',viewGuid);
        await read('set_sum',viewGuid);
        await apply();
      }
    }
    const snapshot=await wait('snapshot',viewGuid);
    const {column,dimension,fact,...identity}=task.parameters;
    const output={...identity,port_guid:port.guid,view_guid:viewGuid,created,...snapshot,returned_to_scenario:true};
    await read('retain_proof',{viewGuid,output,effect});
    await returnToGraph();
    return receipt('SUCCEEDED',null,output);
  } catch {
    const failedStage=stageName;
    if (launchAttempted && !finished && !returning) {
      try {
        if (opened) {
          deadline=task.deadline;
          if (await read('can_cancel',viewGuid)) await gesture('cancel',viewGuid);
        }
        await returnToGraph();
      } catch {}
    }
    const uncertain=effect || (launchAttempted && !finished);
    return receipt(uncertain?'AMBIGUOUS':'NOT_APPLIED',{
      code:uncertain?task.unconfirmed:'VISUALIZER_PREFLIGHT',
      message:`Studio could not verify the visualizer step ${failedStage}.`,
    });
  } finally { await session?.dispose().catch(()=>{}); }
}

// Use the prepared scenario, graph port and ViewsForm bindings from visualizer-card.mjs.
function visualizerSession(task) {
  const request=task.parameters;
  const [viewType,caption]=request.kind==='chart'?['ChartView','Диаграмма']:['CubeView','Куб'];
  const prefix=task.workflow.prefix;
  const viewTid=prefix+';ViewsForm';
  const graphTid=prefix+';ModelForm;cmpDiagram';
  const guid=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value);
  const bg=globalThis.bg, app=bg?.app;
  const prep=globalThis.__loginomDockPreparationV1;
  const receipt=prep?.receipts?.get(task.source);
  const workflow=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const owner=receipt?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm;
  const tab=main?.Items?.Workspace?.getActiveTab();
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const tag=element=>element?.getAttribute('data-tid');
  const visible=element=>element?.isConnected && element.checkVisibility({checkVisibilityCSS:true});
  const dialogs=()=>[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],.x-window')].filter(e=>{
    if (!visible(e)) return false;
    const box=e.getBoundingClientRect();
    return box.bottom>0 && box.right>0 && box.top<innerHeight && box.left<innerWidth;
  });
  const bound=(element,tid,root)=>element?.isConnected && tag(element)===tid && (!root || root.contains(element))
    && exact(tid).filter(e=>!root || root.contains(e)).length===1;
  const matches=(element,tid,root)=>visible(element) && bound(element,tid,root);
  const require=(ok,reason)=>{
    if (!ok) throw Error(reason);
  };
  function hitPoint(element,accepts,ys=[0.5,0.25,0.75]) {
    if (!element?.isConnected || getComputedStyle(element).visibility==='hidden') return null;
    const box=element.getBoundingClientRect();
    if (box.width<=0 || box.height<=0) return null;
    for (const dy of ys) for (const dx of [0.5,0.25,0.75]) {
      const x=box.x+box.width*dx, y=box.y+box.height*dy;
      if (x<0 || y<0 || x>=innerWidth || y>=innerHeight) continue;
      const hit=document.elementFromPoint(x,y);
      if (hit && accepts(hit,x,y)) return {x,y};
    }
    return null;
  }
  const interactiveSelector='button,a,input,select,textarea,[role="button"],[role="menuitem"]';
  const graphPoint=(element,ys)=>hitPoint(element,hit=>{
    const interactive=hit.closest(interactiveSelector);
    return element.contains(hit) && hit.closest('[data-tid]')===element && (!interactive || interactive===element);
  },ys);
  let graphBinding, graphNode, nodeData, nodeCell, nodeTid, port, viewsForm, portPanel, openedCard;
  let launchCommitted=false;
  const launchPending=()=>launchCommitted && !viewsForm;
  let addAttempted=false, modalStarted=false, appliedForm, chartOpening=false, initialGraph;
  let chartFailure=false, tunePanel, cubeRowStarted=false, caseAdded=false, verifiedSnapshot;
  const proofKey='visualizerConfigurationProof';

  function surface() {
    const conn=main?.FMapTree?.FServerConnection, controller=tab?.Controller;
    require(Date.now()<task.deadline,'timeout');
    require(location.origin===task.origin && location.pathname===task.pathname
      && app?.Version===task.build && prep?.document===document && prep.id===request.document_id
      && prep.receipts.get(task.source)===receipt && receipt?.phase==='verified'
      && receipt.workflowId===request.workflow_id && JSON.parse(receipt.request).session===task.sessionId
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      && conn?.Connected===true && !!conn.Session && main.FReconnecting!==true && owner?.connection===conn
      && owner.nativeSession===conn.Session && owner.remote===conn.FRemoteSession && owner.local===conn.FSession
      && owner.account===task.account && conn.UserName===task.account && receipt.packageNode?.ReadOnly===false
      && main.Items.Workspace.getActiveTab()===tab
      && matches(receipt.tab,task.workflow.tab_tid) && receipt.tab.classList.contains('x-tab-active')
      && workflow,'owner_changed');

    const current=controller.Node?.data?.node, model=controller.FController;
    if (model instanceof app.ModelForm && current===workflow) {
      const root=model.FDiagram?.FmxGraph?.container;
      return matches(root,graphTid)?{kind:'graph',model,root}:null;
    }
    if (model?.constructor?.name==='ViewsForm') {
      let parent=current;
      for (let depth=0;parent && parent!==workflow && depth<8;depth++,parent=parent.ParentNode) {
        if (parent.ParentNode===workflow && parent.FGuid===request.node_id && parent.FModelNode===model.FModelNode) {
          require((!nodeData || nodeData===model.FModelNode) && (!viewsForm || viewsForm===model),
            'owner_changed');
          const root=model.FView?.el?.dom;
          return matches(root,viewTid)?{kind:'views',model,root}:null;
        }
      }
    }
    return null;
  }

  async function requireActive(model,socket=port.socket,modal) {
    require(await active(nodeData,socket) && !graphNode.FRunning,'port_changed');
    require(surface()?.model===model,'owner_changed');
    const open=dialogs();
    require(modal?open.length===1 && open[0]===modal:!open.length,'dialog_open');
  }

  const masked=()=>[...document.querySelectorAll('.x-mask-msg,.bg-mask-message')].some(visible);
  const nativeForm=base=>request.kind==='chart'?base.FSerieCreator:base.FCasesTunePanel;

  function cardTid(tid,name) {
    const base=viewTid+';'+name;
    return tid?.startsWith(base) && /^(?:-[0-9]+)?$/.test(tid.slice(base.length));
  }
  async function active(node,socket) {
    const [nodeStatus,portStatus]=await Promise.all([node.Status,socket?.Status]);
    return nodeStatus===4 && portStatus===3;
  }

  async function step({stage,arg,handle,expected}) {
    const s=surface();
    const control=(element,onClick,point)=>{
      if (point===null || (point===undefined && !visible(element))) return null;
      if (handle) return element;
      if (expected) {
        if (expected!==element) return false;
        onClick?.();
      }
      return point??true;
    };
    const openDialogs=dialogs();
    if (stage==='apply_closed') {
      require(appliedForm && s?.kind==='views' && s.model===viewsForm && s.model.FActiveViewGuid===arg
        && s.model.FViewDescList?.[arg]===openedCard && openedCard.BaseView===appliedForm.base,'card_changed');
      const {base,modal,root}=appliedForm;
      require(openDialogs.every(dialog=>dialog===root),'foreign_dialog');
      if (!visible(root)) return true;
      const currentForm=nativeForm(base);
      require(!currentForm || currentForm===modal,'foreign_dialog');
      return null;
    }
    if (stage==='start') {
      require(s,'owner_changed');
      initialGraph=s.kind==='graph'?s.model:null;
      require(!openDialogs.length,'dialog_open');
      return s.kind;
    }
    if (stage==='return_surface') {
      require(!openDialogs.length,'dialog_open');
      if (s?.kind==='views' && (!viewsForm || s.model===viewsForm)) { viewsForm=s.model; return 'views'; }
      return s?.kind==='graph' && !masked() && !launchPending()?'graph':null;
    }
    if (stage==='scenario') {
      require(!openDialogs.length,'dialog_open');
      if (s?.kind!=='views') return null;
      if (s.model!==viewsForm || (s.model.FActiveViewGuid
        && (s.model.FActiveViewGuid!==arg || s.model.FViewDescList?.[arg]!==openedCard))) return null;
      const crumb=task.workflow.navigation_path.at(-1), [element]=crumb?exact(crumb.tid):[];
      const cmp=element&&globalThis.Ext?.getCmp(element.id);
      return cmp?._node?.data?.node===workflow && cmp.el?.dom===element && matches(element,crumb.tid)?control(element):null;
    }
    if (stage==='scenario_return') {
      require(!openDialogs.length,'dialog_open');
      return s?.kind==='graph' && !masked()?true:null;
    }
    if (stage==='fields') return await portFields(s);
    if (s?.kind==='graph') require(!openDialogs.length,'dialog_open');
    if (['port','node','visualizers'].includes(stage)) {
      if (s?.kind!=='graph') return null;
      const diagram=s.model.FDiagram, graph=diagram.FmxGraph;
      const natives=diagram.FNodes?.FCollection?.filter(n=>n.FGuid===request.node_id);
      require(natives?.length===1 && (!graphNode || graphNode===natives[0]),'owner_changed');
      const node=natives[0];
      if (stage!=='port') {
        require(s.model===graphBinding.model && diagram===graphBinding.diagram && graph===graphBinding.graph
          && s.root===graphBinding.root && node===graphNode && node.data===nodeData && node.FCell===nodeCell,'owner_changed');
        if (stage==='visualizers' && expected) {
          await requireActive(s.model,(await port.data.Socket)??null);
          const current=diagram.FNodes.FCollection.filter(n=>n.FGuid===request.node_id);
          const outputDrawing=graph.view.getState(port.cell)?.shape?.node;
          require(s.model.FDiagram===diagram && diagram.FmxGraph===graph && graph.container===s.root
            && current.length===1 && current[0]===node && node.data===nodeData && node.FCell===nodeCell,'owner_changed');
          require(node.FPorts.some(list=>list.FCollection.includes(port.native)) && port.native.parent===node
            && port.native.FGuid===port.guid && port.native.data===port.data
            && port.native.FCell===port.cell && port.cell.parent===nodeCell
            && (outputDrawing?.isConnected && s.root.contains(outputDrawing)
              || diagram.TestIdentifier?.GetId(port.cell)===nodeTid+';'+request.output_port),
          'port_changed');
        }
        const selected=graph.getSelectionCells(), nodeSelected=selected.length===1 && selected[0]===nodeCell;
        const drawing=graph.view.getState(nodeCell)?.shape?.node;
        const tagged=[...s.root.querySelectorAll('[data-tid]')];
        const drawingBound=drawing?.isConnected && tag(drawing)===nodeTid && s.root.contains(drawing)
          && tagged.filter(e=>tag(e)===nodeTid).length===1;
        const tid=nodeTid+';Visualizers';
        const controls=tagged.filter(e=>tag(e)===tid);
        const [element]=controls;
        const overlayCell=(hit,x,y)=>{
          const owner=hit.closest('[data-tid]');
          if (hit===s.root || !s.root.contains(hit) || (owner && owner!==s.root && owner!==drawing)
            || hit.closest(interactiveSelector)) return null;
          const box=s.root.getBoundingClientRect();
          return graph.getCellAt?.(x-box.x+s.root.scrollLeft,y-box.y+s.root.scrollTop)??null;
        };
        const launchPoint=drawingBound && nodeSelected && controls.length===1?(graphPoint(element)??hitPoint(element,(hit,x,y)=>{
          const cell=overlayCell(hit,x,y);
          return cell?.parent===nodeCell && diagram.TestIdentifier?.GetId(cell)===tid;
        })):null;
        if (stage==='visualizers') return control(element,()=>{launchCommitted=true;},launchPoint);
        if (launchPoint) return {point:null};
        if (!drawingBound) return null;
        const ys=[0.25,0.35,0.5,0.75];
        const point=graphPoint(drawing,ys);
        if (point) return {point};
        const hover=arg && nodeSelected && hitPoint(drawing,(hit,x,y)=>overlayCell(hit,x,y)===nodeCell,ys);
        return hover?{point:hover,hover:true}:null;
      }
      const drawing=graph.view.getState(node.FCell)?.shape?.node;
      const tid=tag(drawing);
      const tagged=[...s.root.querySelectorAll('[data-tid]')];
      require(tid?.startsWith(prefix+';Graph;') && visible(drawing) && s.root.contains(drawing)
        && tagged.filter(e=>tag(e)===tid).length===1,'owner_changed');
      const variable=request.output_port.startsWith('Output_Var-');
      const outputTid=tid+';'+request.output_port;
      const targets=tagged.filter(e=>tag(e)===outputTid);
      const sockets=node.FPorts.flatMap(list=>list.FCollection).filter(p=>{
        if (p.parent!==node || p.FCell.parent!==node.FCell || p.FType!==1) return false;
        if (variable && p.FSubType===3 && diagram.TestIdentifier?.GetId(p.FCell)===outputTid) return true;
        const shape=graph.view.getState(p.FCell)?.shape?.node;
        return visible(shape) && s.root.contains(shape) && (targets.length===1 && targets[0]===shape
          || targets.length===0 && !tag(shape) && diagram.TestIdentifier?.GetId(p.FCell)===outputTid);
      });
      require(sockets.length===1 && guid(sockets[0].FGuid) && (!variable || sockets[0].FSubType===3),
        'port_changed');
      const refusal=(refusal,message)=>({refusal,message});
      if (variable)
        return refusal('VISUALIZER_VARIABLE_PORT','Studio hides variable outputs in ViewsForm.');
      if (request.output_port.startsWith('Output_DataTree-'))
        return refusal('VISUALIZER_TREE_PORT','Use an active tabular output.');
      const candidate=sockets[0], socket=await candidate.data.Socket;
      if (!await active(node.data,socket) || node.FRunning || surface()?.model!==s.model)
        return refusal('VISUALIZER_INACTIVE','The node and output must already be active. Activate them explicitly if appropriate.');
      graphBinding={model:s.model,diagram,graph,root:s.root};
      graphNode=node;
      nodeData=node.data;
      nodeCell=node.FCell;
      nodeTid=tid;
      port={guid:candidate.FGuid,socket,native:candidate,data:candidate.data,cell:candidate.FCell};
      return {guid:port.guid};
    }

    if (s?.kind!=='views' || !port) return null;
    const model=s.model;
    const panel=model.FPortList?.[port.guid];
    if (panel?.Type!==0 || !bound(panel.Panel?.el?.dom,viewTid+';cntPorts;'+port.guid,s.root))
      return null;
    if (viewsForm) require(viewsForm===model && portPanel===panel.Panel,'port_changed');
    viewsForm=model;
    portPanel=panel.Panel;
    const inventory=Object.entries(model.FViewDescList??{});
    require(inventory.length<=100 && inventory.every(([id])=>guid(id)),'inventory_changed');
    const cards=inventory.filter(([,d])=>d.PortPanel===portPanel && d.Vendor?.constructor?.name===viewType+'Vendor');
    const view=cards.find(([id])=>id===(stage==='retain_proof'?arg.viewGuid:arg))?.[1];
    if (['views','vendor','add','added','card'].includes(stage)) require(!openDialogs.length,'dialog_open');
    if (stage==='views') {
      // The context menu is installed after the native card inventory has finished loading.
      if (!model.FCardsContextMenu || !visible(model.Items?.pnlVendors?.el?.dom)) return null;
      return {all:inventory.map(([id])=>id),matches:cards.map(([id])=>id)};
    }
    if (stage==='vendor') {
      const tid=viewTid+';colVendors_Визуализаторы>Табличное_представление>'+caption.replaceAll(' ','_')+';TreeText';
      const [element]=exact(tid);
      return matches(element,tid,s.root) && s.root.contains(element)?control(element):null;
    }
    if (stage==='add') {
      require(!addAttempted && inventory.length===arg.length && inventory.every(([id])=>arg.includes(id)),
        'inventory_changed');
      const tree=model.Items?.pnlVendors, selected=tree?.getSelectionModel().getSelection();
      if (selected?.length!==1 || selected[0].data.text!==caption || !selected[0].data.vendor) return null;
      const targets=[...portPanel.el.dom.querySelectorAll('[data-tid]')].filter(e=>cardTid(tag(e),'ViewerAddCard'));
      if (targets.length!==1) return null;
      if (expected) {
        await requireActive(model);
        require(tree.getSelectionModel().getSelection()[0]===selected[0]
          && Object.keys(model.FViewDescList).length===arg.length
          && Object.keys(model.FViewDescList).every(id=>arg.includes(id)),'inventory_changed');
      }
      return control(targets[0],()=>{addAttempted=true;});
    }
    if (stage==='added') {
      const added=inventory.filter(([id])=>!arg.includes(id));
      require(added.length<=1 && arg.every(id=>Object.hasOwn(model.FViewDescList,id)),'inventory_changed');
      if (!added.length) return null;
      require(cards.some(([id])=>id===added[0][0]),'inventory_changed');
      return added[0][0];
    }
    require(view,'card_changed');
    if (stage==='card') {
      const element=view.ViewerCard?.FView?.el?.dom;
      if (expected) {
        await requireActive(model);
        require(model.FViewDescList[arg]===view,'card_changed');
      }
      return portPanel.el.dom.contains(element) && cardTid(tag(element),'ViewerCard')
        ?control(element,()=>{openedCard=view;}):null;
    }

    const base=view.BaseView, root=base?.FView?.el?.dom;
    if (view!==openedCard || model.FActiveViewGuid!==(stage==='retain_proof'?arg.viewGuid:arg) || base?.constructor?.name!==viewType || !s.root.contains(root)
      || !cardTid(tag(root),viewType) || !matches(root,tag(root),s.root) || base.FStatus!==4) return null;
    const chart=request.kind==='chart';
    const modal=chart?base.FSerieCreator:tunePanel;
    const modalRoot=modal?.View?.el?.dom;
    const ownsModal=modalStarted && visible(modalRoot) && openDialogs.length===1 && openDialogs[0]===modalRoot;
    if (stage==='can_cancel') {
      return !!(ownsModal && !appliedForm && !caseAdded && buttonElement(modal.Items?.btnCancel,modalRoot));
    }
    if (['apply','cancel','case','add_case','sum_state','set_sum'].includes(stage)) {
      if (openDialogs.length) require(ownsModal,'foreign_dialog');
      if (!ownsModal) return null;
      if (stage==='apply' || stage==='cancel') {
        if (stage==='cancel' && (appliedForm || caseAdded)) return null;
        if (expected) {
          await verifyView(false);
          require(nativeForm(base)===modal && modal.View?.el?.dom===modalRoot,'foreign_dialog');
        }
        if (chart && stage==='apply' && !chartSeries(base)) return null;
        const button=buttonElement(modal.Items?.[stage==='apply'?'btnApply':'btnCancel'],modalRoot);
        return control(button,()=>{
          if (stage==='apply') appliedForm={base,modal,root:modalRoot};
        });
      }
      require(!chart && tunePanel.FCachedCubeView===base.FCachedCubeView
        && tunePanel.Items?.pnlCases?.getStore()===tunePanel.FCaseStore,'case_panel_changed');
      const caseRoot=tunePanel.FCaseStore.getRoot();
      if (!Array.isArray(caseRoot?.childNodes)) return null;
      const records=caseRoot.childNodes.filter(record=>record.data.NodeType===1 && record.data.SourceName===request.fact);
      require(records.length<=1,'case_changed');
      const record=records[0];
      if (stage==='case') return {present:!!record};
      if (stage==='add_case') {
        require(!record && !caseAdded,'case_changed');
        const field=uiField(base,request.fact);
        require(field && typeof tunePanel.OnAddMenuSelect==='function','case_field_unavailable');
        await verifyView(false);
        require(uiField(base,request.fact)===field && tunePanel.FCaseStore.getRoot()===caseRoot
          && !caseRoot.childNodes.some(r=>r.data.SourceName===request.fact),'case_changed');
        caseAdded=true;
        await tunePanel.OnAddMenuSelect(null,field);
        return true;
      }
      if (!record) return null;
      const sum=record.childNodes.find(row=>row.data.NodeType===4 && row.data.iconCls==='bg-TBGCubeFunctionType-cfSum');
      const leaf=sum?.childNodes.find(row=>row.data.NodeType===5 && row.data.iconCls==='bg-TBGCubeSubFunctionType-csfValue');
      require(leaf,'sum_unavailable');
      if (stage==='sum_state') return true;
      await verifyView(false);
      require(tunePanel.FCaseStore.getRoot()===caseRoot && caseRoot.childNodes.includes(record)
        && record.childNodes.includes(sum) && sum.childNodes.includes(leaf),'case_changed');
      if (!leaf.data.checked || !sum.data.checked || !record.data.checked) {
        leaf.set('checked',true);
        tunePanel.Items.pnlCases.fireEvent('checkchange',leaf,true);
      }
      require(leaf.data.checked && sum.data.checked && record.data.checked,'sum_unconfirmed');
      return true;
    }

    require(!openDialogs.length,'dialog_open');
    if (masked() || (chart && (base.FLoading || base.FModalWindowOpened))) return null;
    if (chartFailure) throw Error('chart_series_dialog_failed');
    if (stage==='retain_proof') {
      require(verifiedSnapshot===JSON.stringify(arg.output[request.kind]),'snapshot_unavailable');
      await verifyView(true,arg.viewGuid);
      prep[proofKey]={operationId:task.operationId,source:task.source,request:JSON.stringify(request),
        output:arg.output,effect:arg.effect};
      return true;
    }
    if (stage==='plan') {
      if (chart) {
        const input=uiField(base,request.column);
        if (!input || !base.FSeries?.Store || !base.FParametresLinks) return null;
        if (base.FParametresLinks.XDataColumnName || base.FParametres?.Data?.Inverted)
          return {refusal:'VISUALIZER_CHART_LAYOUT_UNSUPPORTED',message:'Use a Chart with the default row-index X axis and orientation.'};
        return {configured:!!chartSeries(base)};
      }
      const state=await cubeLayout(base);
      if (!state || !uiField(base,request.dimension) || !uiField(base,request.fact)) return null;
      const rowConfigured=state.rows.length===1 && state.rows[0]===request.dimension;
      if (state.columns.length || (!rowConfigured && (state.rows.length || !uiField(base,request.dimension).data.IsFreeColumn)))
        return {refusal:'VISUALIZER_CUBE_LAYOUT_UNSUPPORTED',message:'Use a Cube with no columns and either no row dimension or the requested dimension.'};
      return {rowConfigured,configured:!!state.caseName && !!cubeMeasure(base,state.caseName)};
    }
    if (stage==='chart_drop') {
      const field=uiField(base,request.column);
      require(field && !chartSeries(base) && !base.FParametresLinks.XDataColumnName
        && !base.FParametres?.Data?.Inverted && typeof base.OnDropSerie==='function','chart_changed');
      await verifyView();
      require(uiField(base,request.column)===field && !chartSeries(base)
        && !base.FParametresLinks.XDataColumnName && !base.FParametres?.Data?.Inverted,'chart_changed');
      modalStarted=true;
      // This is the handler used by the Y-axis drop target. The promise settles when its modal closes.
      chartOpening=true;
      Promise.resolve(base.OnDropSerie(field)).catch(()=>{chartFailure=true;}).then(()=>{chartOpening=false;});
      return true;
    }
    if (stage==='cube_row') {
      const field=uiField(base,request.dimension), zone=base.Items?.cntRowDropZone;
      const state=await cubeLayout(base);
      await verifyView();
      require(state && !state.rows.length && !state.columns.length && !cubeRowStarted
        && field===uiField(base,request.dimension) && field?.data.IsFreeColumn
        && zone===base.Items.cntRowDropZone && root.contains(zone?.el?.dom)
        && typeof base.FDDController?.EmulateDropFromColumnGrid==='function','cube_row_changed');
      cubeRowStarted=true;
      base.FDDController.EmulateDropFromColumnGrid(field,zone);
      return true;
    }
    if (stage==='cube_row_ready') {
      const state=await cubeLayout(base);
      return state?.rows.length===1 && state.rows[0]===request.dimension?true:null;
    }
    if (stage==='tune') {
      const button=buttonElement(base.Items?.btnTuneCase,root);
      if (expected) {
        await verifyView();
        require(!modalStarted && base.FCasesTunePanel?.FCachedCubeView===base.FCachedCubeView,'case_panel_changed');
      }
      return control(button,()=>{tunePanel=base.FCasesTunePanel;modalStarted=true;});
    }
    if (stage==='snapshot') {
      if (chartOpening) return null;
      const result=chart?chartSnapshot(base,root):await cubeSnapshot(base,root);
      if (!result) return null;
      await verifyView();
      const signature=JSON.stringify(result);
      const stable=verifiedSnapshot===signature;
      verifiedSnapshot=signature;
      return stable?{[request.kind]:result}:null;
    }
    throw Error('invalid_visualizer_step');

    async function verifyView(noModal=true,id=arg) {
      await requireBoundPort(model,noModal?undefined:modalRoot);
      require(model.FActiveViewGuid===id && model.FViewDescList[id]===openedCard && openedCard===view
        && view.BaseView===base && base.FView?.el?.dom===root && matches(root,tag(root),s.root)
        && (!appliedForm || appliedForm.base===base)
        && !masked() && (noModal?!dialogs().length:dialogs().length===1 && dialogs()[0]===modalRoot),'card_changed');
    }
  }

  async function requireBoundPort(model,modal) {
    await requireActive(model,await port.data.Socket,modal);
    require(graphBinding.model.FDiagram===graphBinding.diagram && graphBinding.diagram.FmxGraph===graphBinding.graph
      && graphBinding.graph.container===graphBinding.root
      && graphBinding.diagram.FNodes.FCollection.filter(node=>node.FGuid===request.node_id).length===1
      && graphBinding.diagram.FNodes.FCollection.includes(graphNode) && graphNode.data===nodeData
      && graphNode.FCell===nodeCell && graphNode.FPorts.some(list=>list.FCollection.includes(port.native))
      && port.native.parent===graphNode && port.native.FGuid===port.guid && port.native.data===port.data
      && port.native.FCell===port.cell && port.cell.parent===nodeCell,'port_changed');
  }

  async function portFields(s) {
    require(s?.model===initialGraph && port,'port_changed');
    const names=request.kind==='chart'?[request.column]:[request.dimension,request.fact];
    const found=new Map();
    const proxies=[];
    try {
      await requireBoundPort(s.model);
      const output=await port.data.get_Output();
      proxies.push(output);
      const source=await output.QueryInterface(bg.IBGDataSource);
      proxies.push(source);
      require(source.$S===port.data.$S && output.$S===source.$S,'port_source_changed');
      const columns=await source.get_Columns();
      proxies.push(columns);
      const size=await columns.get_Count();
      require(Number.isSafeInteger(size) && size>=0 && size<=10000,'column_count');
      for (let index=0;index<size;index++) {
        require(surface()?.model===s.model,'owner_changed');
        const column=await columns.getItem(index);
        try {
          const name=await column.get_Name();
          if (!names.includes(name)) continue;
          require(!found.has(name),'duplicate_column');
          found.set(name,await column.get_DataType());
        } finally { await column.dispose(); }
      }
    } finally {
      let released=true;
      for (const proxy of proxies.reverse()) {
        try { await proxy?.dispose(); } catch { released=false; }
      }
      require(released,'port_source_release_failed');
    }
    await requireBoundPort(s.model);
    const value=found.get(names.at(-1)), types=bg.TBGDataType;
    if (names.some(name=>!found.has(name)) || (value!==types.dtFloat && value!==types.dtInteger))
      return {refusal:'VISUALIZER_FIELD_UNAVAILABLE',message:'Use exact output field names and a numeric Chart series or Cube fact.'};
    return true;
  }

  function buttonElement(button,root) {
    const element=button?.el?.dom;
    return visible(element) && root.contains(element) && !button.isDisabled?.() && !button.disabled?element:null;
  }

  function uiField(base,name) {
    const grid=base.Items?.[request.kind==='chart'?'grdFields':'grdColumns'];
    const store=request.kind==='chart'?base.FGridColumnsController?.GridColumnsStore:base.FColumnsStore;
    const gridStore=grid?.getStore?.();
    if (!store || (gridStore!==store && gridStore?.getSource?.()!==store) || store.isLoading?.()) return null;
    const records=store.getRange().filter(record=>record.data.Name===name);
    return records.length===1?records[0]:null;
  }

  function chartSeries(base) {
    const series=base.FSeries?.Store?.getRange().filter(record=>record.data.SerieLinks?.YDataColumnName===request.column
      && !record.data.Deleted);
    require(!series || series.length<=1,'duplicate_series');
    return series?.[0]??null;
  }

  function chartSnapshot(base,root) {
    const series=chartSeries(base), chart=base.FChart, plot=chart?.View?.el?.dom;
    if (!series || !visible(plot) || !root.contains(plot) || base.FParametresLinks.XDataColumnName
      || base.FParametres?.Data?.Inverted || !Array.isArray(plot._fullData)) return null;
    const traces=plot._fullData.filter((trace,index)=>trace.visible===true && trace.type==='scatter'
      && chart.FSeriesControler?.GetSerieByTraceIndex(index)===series);
    if (traces.length!==1) return null;
    const trace=traces[0];
    const rendered=[...plot.querySelectorAll('svg .scatterlayer .trace')].some(element=>
      element.classList.contains('trace'+trace.uid) && element.querySelector('path[d]:not([d=""])'));
    if (!rendered || !Number.isSafeInteger(trace.y?.length) || !trace.y.length) return null;
    const points=[];
    for (let i=0;i<Math.min(trace.y.length,8);i++) {
      const x=trace.x?.[i]??i, y=trace.y[i];
      if (x!==i) return null;
      if (Number.isFinite(y)) points.push({x,y});
    }
    return points.length?{column:request.column,point_count:trace.y.length,points}:null;
  }

  async function cubeLayout(base) {
    const cache=base.FCachedCubeView;
    if (!cache?.RowsDimensions || !cache.ColsDimensions || !cache.Cases) return null;
    const collect=async(collection,selector)=>{
      let values;
      (await bg.selectAllAsync(collection,selector))(items=>{
        require(Number.isSafeInteger(items.Count) && items.Count>=0 && items.Count<=1000,'cube_inventory');
        values=Array.from({length:items.Count},(_,index)=>items.Items(index));
      });
      return values;
    };
    const [rows,columns,cases]=await Promise.all([
      collect(cache.RowsDimensions,row=>[row.SourceName]),
      collect(cache.ColsDimensions,row=>[row.SourceName]),
      collect(cache.Cases,record=>[record.SourceName,record.Name,record.IsCustomCase]),
    ]);
    const facts=cases.filter(record=>!record.IsCustomCase && record.SourceName===request.fact);
    require(facts.length<=1,'duplicate_fact');
    return {rows:rows.map(row=>row.SourceName),columns:columns.map(row=>row.SourceName),caseName:facts[0]?.Name};
  }

  function cubeMeasure(base,caseName) {
    const store=base.FPivotDataSource?.CaseStore;
    return store?.SubFunctions?.find(f=>f.CaseName===caseName && f.DisplayFunctionType===bg.TBGCubeFunctionType.cfSum
      && f.Type===bg.TBGCubeSubFunctionType.csfValue);
  }

  async function cubeSnapshot(base,root) {
    const layout=await cubeLayout(base);
    if (!layout?.caseName || layout.columns.length || layout.rows.length!==1 || layout.rows[0]!==request.dimension) return null;
    const measure=cubeMeasure(base,layout.caseName), grid=base.FPivotGrid;
    const elements=grid?.Elements, rows=grid?.FRowHeadersRaw, columns=grid?.FColHeadersRaw;
    const cells=elements?.CellsContentEl, rowTable=elements?.RowHeaderTableEl;
    if (!measure || !Array.isArray(rows) || !Array.isArray(columns) || !visible(cells)
      || !root.contains(cells) || !visible(rowTable) || !root.contains(rowTable)
      || grid.FCellEls?.length!==rows.length) return null;
    const clip=text=>String(text).trim().slice(0,96);
    const groups=[];
    let total=null;
    for (const [index,row] of rows.entries()) {
      const matches=columns.flatMap((column,i)=>(row.at(-1)?.CaseNode??column.at(-1)?.CaseNode)===measure?[i]:[]);
      if (matches.length!==1) continue;
      const cell=grid.FCellEls[index]?.[matches[0]];
      if (!cell?.isConnected || !cells.contains(cell)) continue;
      const value=clip(cell.textContent);
      if (!value) continue;
      if (grid.FRowTotalIdx?.[index]) {
        total=value;
        continue;
      }
      const header=row.find(part=>part.Level>=0);
      if (groups.length<8 && typeof header?.Caption==='string') groups.push({label:clip(header.Caption),value});
    }
    return groups.length?{dimension:request.dimension,fact:request.fact,aggregation:'sum',groups,total}:null;
  }

  async function recovery() {
    const proof=prep?.[proofKey], s=surface();
    require(proof?.operationId===task.operationId && proof.source===task.source && proof.request===JSON.stringify(request)
      && s?.kind==='graph' && !dialogs().length && !masked(),
    'original_visualizer_proof_unavailable');
    const admitted=await step({stage:'port'});
    require(admitted?.guid===proof.output.port_guid,'original_port_changed');
    return {status:'SUCCEEDED',action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,
      phase:'verified',effect_possible:proof.effect,cleanup_complete:true,error:null,trace:[],output:proof.output};
  }

  return task.recovery?recovery():{step};
}

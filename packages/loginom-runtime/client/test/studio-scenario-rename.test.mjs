import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {readGraph} from '../lib/node-target-browser.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const request = {
  operation_id:'rename', document_id:'doc', workflow_id:'flow', node_id:'grouping',
  current_label:'Группировка', label:'Сводка',
};
const workflow_ref = {workflow_id:'flow', prefix:'MF;TF', tab_tid:'tab', navigation_path:[]};

function fixture({afterRename, afterOpen, beforeConfirm, loseReply = false, withRestLink = false, initialState = 0} = {}) {
  const origin='https://studio.example';
  const metadata={workspaceReady:true, sessionId:'session', workflowRef:workflow_ref,
    workspacePreparation:{operation_id:'open', state:{status:'READY', document_id:'doc', workflow_ref,
      loginom_account:'worker', package_ref:{read_only:false}, target:{loginom_build:'7.4.2'}}}};
  const gestures=[];
  let editor, focused, editedCell, keyboardValue, selectAll, clock=Date.now();
  const element=tid=>({tid, isConnected:true, getAttribute:()=>tid,
    getBoundingClientRect:()=>({width:100,height:20,left:10,top:10,right:110,bottom:30})});
  const tab={...element('tab'),classList:{contains:cls=>cls==='x-tab-active'}};
  const canvas=element('MF;TF;ModelForm;cmpDiagram');
  const states=new Map();
  const drawings=()=>[...states.values()].map(state=>state.shape?.node??state.text.node);
  canvas.contains=drawing=>drawings().includes(drawing) || drawing===editor;
  canvas.querySelectorAll=selector=>selector==='textarea'?(editor?[editor]:[]):drawings();

  const addNode=(id,label,icon,x,direction)=>{
    const node={FGuid:id,FIconCls:icon,FCell:{geometry:{x,y:168}},data:{}};
    const port={FGuid:id+'-port',FCell:{parent:node.FCell,visible:true},parent:node,data:{},
      FType:direction==='Output'?1:0,FSubType:1};
    node.FPorts=[{FCollection:[port]}];
    node.FLabel={parent:node,FCell:{parent:node.FCell,visible:true},FRawValue:label};
    const redraw=(value)=>{
      const tid='MF;TF;Graph;'+value;
      node.FLabel.FRawValue=value;
      states.set(node.FCell,{shape:{node:element(tid)}});
      states.set(port.FCell,{shape:{node:element(tid+';'+direction+'_Data-0')}});
      const drawing={...element(tid+';Label;Label'),dispose:async()=>{}};
      states.set(node.FLabel.FCell,{text:{node:drawing}});
      return drawing;
    };
    return {node,port,redraw,drawing:redraw(label)};
  };
  const source=addNode('source','Источник',NODE_TYPES['imports.text'].icon_class,120,'Output');
  const grouping=addNode('grouping','Группировка',
    withRestLink ? 'bg-vendor-icon-restclient' : NODE_TYPES['transform.group_data'].icon_class,680,'Input');
  grouping.node.FState=initialState;
  grouping.node.FStatus=0;
  grouping.node.FRunning=false;
  const link={FGuid:'existing',FCell:{source:source.port.FCell,target:grouping.port.FCell}};
  const drawLink=label=>states.set(link.FCell,{shape:{node:element('MF;TF;Graph;Источник|Output_Data-0|'+label+'|Input_Data-0')}});
  drawLink(request.current_label);
  const allNodes=[grouping.node,source.node];
  const allLinks=[link];
  let drawRestLink;
  if (withRestLink) {
    const restConn=addNode('rest-conn','REST-подключение','bg-vendor-icon-restclientconnection',120,'Output');
    restConn.port.FSubType=2;
    restConn.port.FCell.edges=[];
    const restInPort={FGuid:'grouping-conn-in',FCell:{parent:grouping.node.FCell,visible:true,edges:[]},
      parent:grouping.node,data:{},FType:0,FSubType:2};
    grouping.node.FPorts[0].FCollection.push(restInPort);
    const prevRedrawConn=restConn.redraw;
    restConn.redraw=value=>{
      const d=prevRedrawConn(value);
      states.set(restConn.port.FCell,{shape:{node:element('MF;TF;Graph;'+value+';Output_Connection-0')}});
      return d;
    };
    restConn.redraw('REST-подключение');
    const prevRedrawGrouping=grouping.redraw;
    grouping.redraw=value=>{
      const d=prevRedrawGrouping(value);
      states.set(restInPort.FCell,{shape:{node:element('MF;TF;Graph;'+value+';Input_Connection-0')}});
      return d;
    };
    grouping.drawing=grouping.redraw(request.current_label);
    const restEdge={source:restConn.port.FCell,target:restInPort.FCell};
    restConn.port.FCell.edges.push(restEdge);
    restInPort.FCell.edges.push(restEdge);
    const restLink={FGuid:'rest-link-1',FCell:restEdge};
    drawRestLink=label=>states.set(restEdge,{shape:{node:element('MF;TF;Graph;REST-подключение|Output_Connection-0|'+label+'|Input_Connection-0')}});
    drawRestLink(request.current_label);
    allNodes.push(restConn.node);
    allLinks.push(restLink);
  }

  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  const pkg=Object.assign(new PackageTreeNode(),{ReadOnly:false});
  const workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:pkg});
  const diagram={FNodes:{FCollection:allNodes}, FLinks:{FCollection:allLinks},
    FmxGraph:{container:canvas,view:{getState:cell=>states.get(cell)},
      cellEditor:{get textarea(){return editor;},getEditingCell:()=>editedCell}}};
  const model=Object.assign(new ModelForm(),{FDiagram:diagram,FCreateDraggedNodeStarted:false,FDraggingOverGraph:false});
  const card={Controller:{Node:{data:{node:workflow}},FController:model}};
  const connection={Connected:true,UserName:'worker',Session:{}};
  const app={Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:{
    Items:{Workspace:{getActiveTab:()=>card}}, FMapTree:{FServerConnection:connection}}}}};
  let wizard;
  const document={querySelectorAll:query=>query.includes('[data-tid$=";WizrdMCF"]') && wizard ? [wizard] :
    [tab,canvas,...drawings()].filter(drawing=>query==='[data-tid='+JSON.stringify(drawing.tid)+']'),
    get activeElement(){return focused;}};
  const receipt={phase:'verified', workflowId:'flow', tab, packageNode:pkg,
    request:JSON.stringify({session:'session'}), stepWorkflowNode:workflow,
    stepSession:{account:'worker', connection, nativeSession:connection.Session}};
  const preparation={id:'doc',document,receipts:new Map([['open',receipt]])};
  grouping.drawing.dblclick=async()=>{
    gestures.push('edit label');
    keyboardValue=grouping.node.FLabel.FRawValue;
    selectAll=false;
    editor={...element('editor'),value:keyboardValue,
      fill:async value=>{editor.value=value;}, press:async key=>{
        if (key==='ControlOrMeta+A') {
          selectAll=true;
          return;
        }
        assert.equal(key,'Enter');
        gestures.push('commit label');
        const label=keyboardValue;
        grouping.redraw(label);
        drawLink(label);
        drawRestLink?.(label);
        editor=null;
        focused=null;
        editedCell=null;
        afterRename?.({link,node:grouping.node,showWizard:()=>{wizard=element('MF;TF;WizrdMCF');}});
      },dispose:async()=>{}};
    focused=editor;
    editedCell=grouping.node.FLabel.FCell;
    afterOpen?.({connection,node:grouping.node});
  };

  const browser={Date:{now:()=>clock},location:{origin,pathname:'/app/'},document,innerWidth:1000,innerHeight:1000,
    getComputedStyle:()=>({display:'block',visibility:'visible'}),bg:{app},__loginomDockPreparationV1:preparation};
  const page={
    evaluate:async (fn,args)=>runInNewContext('('+fn.toString()+')',browser)(args),
    locator:selector=>({
      locator:inner=>page.locator(inner),
      elementHandle:async()=>selector==='textarea:visible'?editor:document.querySelectorAll(selector)[0],
    }),
    keyboard:{type:async text=>{
      keyboardValue=selectAll?text:keyboardValue+text;
      editor.value=keyboardValue;
      selectAll=false;
      beforeConfirm?.({
        changeCell:()=>{editedCell=source.node.FLabel.FCell;},
        moveFocus:()=>{focused=canvas;},
      });
    }},
    waitForTimeout:async ms=>{clock+=ms;},
  };
  const runtime=createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()},
    studioWorkspace:{metadata, loginomUrl:origin+'/app/'},
    execute:async code=>{
      const result=await runInNewContext(code,{Date:{now:()=>clock}})(page);
      if (loseReply && !code.includes('"receipt_read":true')) throw Error('Lost original reply');
      return structuredClone(result);
    },
  });
  const graph=async()=>structuredClone(await readGraph(page,{request:{document_id:'doc',workflow_ref},
    types:NODE_TYPES,origin,build:'7.4.2',track_link_guids:true}));
  const nodeState=()=>({state:grouping.node.FState,status:grouping.node.FStatus});
  return {runtime,graph,gestures,nodeState};
}

test('SCN-05 completes a label-only change on the existing Grouping and preserves the graph', async()=>{
  const op = findStudioOp('dock_scenario_rename');
  assert.ok(op?.enabled({userProfile:true}), 'user profile has no rename-only Studio operation');
  const {runtime,graph,gestures,nodeState} = fixture();
  const before = await graph();
  const beforeState = nodeState();
  assert.equal(before.nodes[0].type,'transform.group_data');
  assert.equal(before.links[0].native_link_guid,'existing');
  const result = await runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.node_id,'grouping');
  assert.equal(result.output.label,'Сводка');
  const after = await graph();
  assert.deepEqual(nodeState(),beforeState);
  assert.notEqual(after.nodes[0].dom_epoch,before.nodes[0].dom_epoch);
  assert.deepEqual({...after,nodes:[{...after.nodes[0],dom_epoch:before.nodes[0].dom_epoch},after.nodes[1]]},
    {...before,nodes:[{...before.nodes[0],label:'Сводка'},before.nodes[1]]});
  assert.equal((await runtime.inspect({operationId:'rename'})).output.state,'resolved');
  assert.deepEqual(await runtime.runStudioOp(op,request),result);
  assert.deepEqual(gestures,['edit label','commit label']);
  assert.equal(runtime.hasUnsettledWork(),false);
});

test('SCN-05 refuses a stale label with no editor or mutation', async()=>{
  const {runtime,gestures}=fixture();
  const result=await runtime.runStudioOp(findStudioOp('dock_scenario_rename'),{...request,current_label:'Другая метка'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.deepEqual(gestures,[]);
  assert.equal(runtime.hasUnsettledWork(),false);
});

test('SCN-05 reports uncertainty if a native link identity changes, and blocks repeat mutation', async()=>{
  const {runtime,graph,gestures}=fixture({afterRename:({link})=>{link.FGuid='replacement';}});
  const op=findStudioOp('dock_scenario_rename');
  const result=await runtime.runStudioOp(op,request);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.equal((await graph()).nodes[0].label,'Сводка');
  assert.equal((await runtime.inspect({operationId:'rename'})).output.state,'pending');
  await assert.rejects(runtime.runStudioOp(op,{...request,operation_id:'another'}),/pending Dock operation/);
  assert.deepEqual(gestures,['edit label','commit label']);
});

test('SCN-05 sends no editor input if the Studio connection changes after opening it', async()=>{
  const {runtime,gestures}=fixture({afterOpen:({connection})=>{connection.Session={};}});
  const result=await runtime.runStudioOp(findStudioOp('dock_scenario_rename'),request);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.deepEqual(gestures,['edit label']);
});

test('SCN-05 reports uncertainty if the renamed node changes execution status', async()=>{
  const {runtime,graph}=fixture({afterRename:({node})=>{node.FStatus=1;}});
  const result=await runtime.runStudioOp(findStudioOp('dock_scenario_rename'),request);
  assert.equal((await graph()).nodes[0].label,'Сводка');
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.match(result.error.message,/node state changed/);
});

test('SCN-05 succeeds when opening the inline label editor changes transient canvas FState (1 -> 0)', async()=>{
  const {runtime,graph}=fixture({initialState:1, afterOpen:({node})=>{node.FState=0;}});
  const result=await runtime.runStudioOp(findStudioOp('dock_scenario_rename'),request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal((await graph()).nodes[0].label,'Сводка');
});

for (const change of ['changeCell','moveFocus']) {
  test(`SCN-05 withholds Enter when the editor loses ${change==='changeCell'?'its target cell':'focus'}`, async()=>{
    const {runtime,graph,gestures}=fixture({beforeConfirm:controls=>controls[change]()});
    const op=findStudioOp('dock_scenario_rename');
    const result=await runtime.runStudioOp(op,request);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.match(result.error.message,/original inline label editor is not active/);
    assert.equal((await graph()).nodes[0].label,'Группировка');
    await assert.rejects(runtime.runStudioOp(op,{...request,operation_id:'another'}),/pending Dock operation/);
    assert.deepEqual(gestures,['edit label']);
  });
}

test('SCN-05 inspects the original receipt after losing the reply to the committed edit', async()=>{
  const {runtime,gestures}=fixture({loseReply:true});
  const op=findStudioOp('dock_scenario_rename');
  assert.equal((await runtime.runStudioOp(op,request)).status,'AMBIGUOUS');
  const inspection=await runtime.inspect({operationId:'rename'});
  assert.equal(inspection.output.state,'resolved',JSON.stringify(inspection));
  assert.equal(inspection.output.outcome.status,'SUCCEEDED');
  assert.equal((await runtime.runStudioOp(op,request)).status,'SUCCEEDED');
  assert.deepEqual(gestures,['edit label','commit label']);
});

test('SCN-05 requires the diagram to be free of a wizard after the label changes', async()=>{
  const {runtime,graph,gestures}=fixture({afterRename:({showWizard})=>showWizard()});
  const result=await runtime.runStudioOp(findStudioOp('dock_scenario_rename'),request);
  assert.equal((await graph()).nodes[0].label,'Сводка');
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.match(result.error.message,/blocked by a Studio window/);
  assert.deepEqual(gestures,['edit label','commit label']);
});

test('SCN-05 succeeds when renaming a node updates the TID of an unchanged REST connection link', async()=>{
  const {runtime,graph,gestures}=fixture({withRestLink:true});
  const before=await graph();
  assert.equal(before.rest_connection_links?.length,1);
  assert.equal(before.rest_connection_links[0].native_link_guid,'rest-link-1');
  const result=await runtime.runStudioOp(findStudioOp('dock_scenario_rename'),request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const after=await graph();
  assert.equal(after.rest_connection_links?.length,1);
  assert.equal(after.rest_connection_links[0].native_link_guid,'rest-link-1');
  assert.match(after.rest_connection_links[0].tid,/\|Сводка\|Input_Connection-0$/);
  assert.deepEqual(gestures,['edit label','commit label']);
});

import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const op = findStudioOp('dock_scenario_ports_order');

test('SCN-30/31 share one recoverable Dock operation', () => {
  assert.ok(op);
  assert.equal(op.enabled({userProfile:true}),true);
  assert.equal(typeof op.verifyCode,'function');
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema))<3000);
  assert.ok(Buffer.byteLength(op.tool.description)<1000);
});

const origin='https://scenario.test', prefix='MF;TF-1', document_id='document', workflow_id='workflow';
const workflowRef={workflow_id,document_id,prefix,tab_tid:'scenario-tab',navigation_path:[]};
const build='7.4.2';
const request=(operation_id,mode,fields)=>({operation_id,document_id,workflow_id,mode,...fields});
const label=(fields={})=>({node_id:'a',port:'Output_Data-0',label:'Продажи',...fields});
const pair=(fields={})=>({source_node_id:'a',target_node_id:'b',...fields});
const executablePath=process.env.LOGINOM_DOCK_TEST_BROWSER??chromium.executablePath();
const skip=existsSync(executablePath)?false:'Pinned Chromium is unavailable';

async function fixture(t, options={}) {
  const browser=await chromium.launch({executablePath,chromiumSandbox:true,args:['--no-proxy-server']});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:950,height:500}});
  await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html>
    <div class="x-tab-active" data-tid="${workflowRef.tab_tid}">Draft</div>
    <div data-tid="${prefix};ModelForm">
      <div data-tid="${prefix};ModelForm;tlbModel">
        <button id="counts">Counts</button><button id="order">Order</button><button id="remove">Remove</button>
        <button id="save">Save</button><button id="saveAs">Save As</button>
      </div>
      <div id="canvas" data-tid="${prefix};ModelForm;cmpDiagram" style="width:650px;height:220px;overflow:auto">
        <svg id="drawing" width="1600" height="300"></svg>
      </div>
    </div>
    <div id="menu" hidden><button id="edit">Редактирование метки порта...</button></div>
    <div id="message" role="dialog" hidden>
      <span data-tid="msgbox;cnt;cnt;cmp"></span>
      <input id="label" /><button id="ok">OK</button><button id="yes">Да</button>
      <button id="no" data-tid="msgbox;tlb;no" hidden>Нет</button>
    </div>
    <button id="avatar" data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">Account</button>
    <div id="account-menu" hidden>
      <span data-tid="MF;AppMenuForm;p.h;p.t">worker</span>
      <button id="logout" data-tid="MF;AppMenuForm;btnLogOut">Log out</button>
    </div>
    <div id="login" data-tid="LoginForm;Login;edtUsername" hidden><input /></div>`}));
  await page.goto(origin+'/app/');
  await page.evaluate(({document_id,workflowRef,build,options})=>{
    const el=id=>document.getElementById(id), root=el('canvas'), svg=el('drawing');
    const events=[], matched=new Map(), selections=[], links=[], labels=[];
    let counts=options.initialCounts??false, showing=options.orderMode??false, currentState=null, selectedPort=null;
    const record=value=>events.push(value);
    const drawPane=document.createElementNS(svg.namespaceURI,'g');
    svg.append(drawPane);
    const addDrawing=(name,attrs,cell)=>{
      const element=document.createElementNS(svg.namespaceURI,name);
      for (const [k,v] of Object.entries(attrs)) element.setAttribute(k,v);
      drawPane.append(element);
      matched.set(cell,element);
      return element;
    };
    const position={a:110,b:options.far?1370:375,c:560};
    const nodes=Object.entries(position).map(([id,x])=>{
      const FCell={id,visible:true};
      const tid=workflowRef.prefix+';Graph;'+id;
      addDrawing('rect',{x,y:75,width:65,height:80,'data-tid':tid,fill:'lightblue'},FCell);
      const n={FGuid:id,FCell,FPorts:[{FCollection:[]}],GetNodeName:()=>({then(resolve){record('await node');resolve(id);}})};
      const port=(type,subtype,kind,px,y,visible)=>{
        const id=n.FGuid+'-'+type+'-'+kind;
        const FCell={id,visible,parent:n.FCell};
        const p={FGuid:id,FCell,FType:type,FSubType:subtype,parent:n,data:{},FDisplayName:'Ordinary port',
          IsSource:type===1,IsTarget:type===0,FStatus:options.inactive?0:1};
        const portTid=tid+';'+(type?'Output_':'Input_')+kind;
        const shape=addDrawing('circle',{cx:px,cy:y,r:6,'data-tid':portTid,fill:'green'},FCell);
        p.show=value=>{p.FCell.visible=value; shape.style.display=value?'':'none';};
        p.show(visible);
        if (subtype===9) {
          shape.addEventListener('pointerenter',()=>shape.removeAttribute('data-tid'));
          return p;
        }
        n.FPorts[0].FCollection.push(p);
        if (type===1) {
          const labelCell={visible:counts};
          const text=addDrawing('text',{x:px+10,y,'data-tid':portTid+';PortLabel;Label',visibility:counts?'visible':'hidden'},labelCell);
          text.textContent=options.counterText??'24';
          if (!options.noNativeLabel) p.Label={FCell:labelCell};
          labels.push({labelCell,text});
        }
        shape.addEventListener('contextmenu',event=>{
          event.preventDefault();
          selectedPort=p;
          model.FCurrentPortMenu=p;
          el('menu').hidden=false;
        });
        return p;
      };
      const input=port(0,9,'Order',x-11,100,showing), output=port(1,9,'Order',x+76,100,showing);
      n.GetOrderInputPort=()=>input;
      n.GetOrderOutputPort=()=>output;
      port(0,1,'Data-0',x-11,132,true);
      port(1,1,'Data-0',x+76,132,true);
      return n;
    });
    const [a,b,c]=nodes;
    const overlayPane=document.createElementNS(svg.namespaceURI,'g');
    svg.append(overlayPane);
    const addLink=(from,to,id='order-link')=>{
      links.push({FGuid:id,FSourcePort:from,FTargetPort:to,FCell:{source:from.FCell,target:to.FCell}});
      from.show?.(true);
      to.show?.(true);
    };
    if (options.cycle) addLink(b.FPorts[0].FCollection[1],a.FPorts[0].FCollection[0],'data-link');
    if (options.occupied) addLink(c.GetOrderOutputPort(),b.GetOrderInputPort(),'existing-order');
    if (options.duplicate) addLink(a.GetOrderOutputPort(),b.GetOrderInputPort());
    if (options.incompatible) b.GetOrderInputPort().FSubType=1;
    if (options.limit) for (let i=0;i<400;i++) addLink(b.FPorts[0].FCollection[1],c.FPorts[0].FCollection[0],'data-'+i);

    const loc=(element,x,y)=>{
      if (!element) return false;
      const rect=element.getBoundingClientRect();
      return rect.width>0 && rect.height>0 && x>=rect.left && x<=rect.right && y>=rect.top && y<=rect.bottom;
    };
    const cellAt=(x,y)=>[...matched].reverse().find(([,e])=>loc(e,x,y))?.[0];
    const canvasPoint=(x,y)=>{
      const bounds=root.getBoundingClientRect();
      return {x:x-bounds.left+root.scrollLeft,y:y-bounds.top+root.scrollTop};
    };
    const delegation={FMouseDown:false};
    const handler={marker:{},reset(){
      this.first=null; this.previous=null; this.marker.validState=null; currentState=null;
    }};
    const view={scale:1,translate:{x:0,y:0},getDrawPane:()=>drawPane,
      getState(cell){
        const element=matched.get(cell);
        const rect=element?.getBoundingClientRect();
        return rect && {cell,...canvasPoint(rect.x,rect.y),width:rect.width,height:rect.height,
          shape:{node:element},text:{node:element}};
      },
      setScale(scale) {this.scale=scale; svg.style.zoom=scale; record('zoom');},
      scaleAndTranslate(scale,x,y) {this.setScale(scale);this.translate={x,y};}};
    const graph={container:root,view,connectionHandler:handler,
      getCellAt(x,y){const offset=canvasPoint(0,0);return cellAt(x-offset.x,y-offset.y);},
      setSelectionCell(cell){selections.splice(0,selections.length,cell);},
      getSelectionCells:()=>selections,getModel:()=>({contains:cell=>links.some(link=>link.FCell===cell)})};
    globalThis.mxUtils={convertPoint:(_root,x,y)=>canvasPoint(x,y)};
    root.addEventListener('pointerdown',event=>{
      if(event.button!==0) return;
      const cell=cellAt(event.clientX,event.clientY);
      currentState=nodes.map(n=>n.GetOrderOutputPort()).find(port=>port.FCell===cell);
      if(!currentState) return;
      graph.isMouseDown=delegation.FMouseDown=true;
      handler.first={}; handler.previous={cell};
    });
    root.addEventListener('pointermove',event=>{
      const cell=cellAt(event.clientX,event.clientY);
      const target=nodes.map(n=>n.GetOrderInputPort()).find(port=>port.FCell===cell);
      if (options.coverOrderPort==='foreign cell' && cell===a.GetOrderOutputPort().FCell) {
        const shape=matched.get(a.GetOrderOutputPort().FCell);
        const foreign=matched.get(c.FCell);
        foreign.setAttribute('x',Number(shape.getAttribute('cx'))-8);
        drawPane.append(foreign);
        record('foreign cell');
      }
      if (options.coverOrderPort==='dialog' && currentState && target && !overlayPane.childElementCount) {
        const overlay=matched.get(cell).cloneNode();
        overlay.setAttribute('role','dialog');
        overlayPane.append(overlay);
        record('dialog');
      }
      if (options.hoverOverlay) {
        const hovered=currentState?target:cell===a.GetOrderOutputPort().FCell?a.GetOrderOutputPort():null;
        const shape=matched.get(hovered?.FCell);
        if (shape && shape!==overlayPane.hoveredShape) {
          shape.removeAttribute('data-tid');
          const overlay=shape.cloneNode();
          overlayPane.replaceChildren(overlay);
          overlayPane.hoveredShape=shape;
          if (document.elementFromPoint(event.clientX,event.clientY)!==overlay)
            throw Error('Fixture hover overlay did not take the pointer hit');
          record(hovered.FType===1?'hover output':'hover input');
        }
      }
      if(!currentState) return;
      handler.marker.validState=target&&!options.rejectDrop?{cell}:null;
    });
    root.addEventListener('pointerup',()=>{
      if (!currentState) return;
      const target=nodes.map(n=>n.GetOrderInputPort()).find(p=>p.FCell===handler.marker.validState?.cell);
      if(target) {record('link');addLink(currentState,target);}
      graph.isMouseDown=delegation.FMouseDown=false;
      handler.reset();
    });
    const component=id=>({el:{dom:el(id)},disabled:false});
    const Items={btnExecutionOrder:{...component('order'),pressed:showing},
      btnSocketItemCountToggle:{...component('counts'),pressed:counts},btnRemoveSelected:component('remove')};
    const diagram={FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:graph,
      FHandlers:{FConnectionHandler:{FDelegationHandler:delegation}},IsShowingOrderPorts:()=>showing};
    class ModelForm { FDiagram=diagram; Items=Items; FPortContextMenu={el:{dom:el('menu')},
      getComponent:()=>component('edit'),hide(){el('menu').hidden=true;}}; }
    const model=new ModelForm();
    const message=el('message'), text=message.querySelector('span'), field=el('label');
    const dialog={el:{dom:message},msg:{el:{dom:text}},getTitle:()=>message.title,
      textField:{inputEl:{dom:field},setValue:value=>{field.value=value;},getValue:()=>field.value},
      down:selector=>component(selector.slice(1)),close(){message.hidden=true;}};
    const showDialog=(title,body,prompt)=>{
      message.title=title; text.textContent=body; message.hidden=false;
      field.hidden=el('ok').hidden=!prompt; el('yes').hidden=prompt;
    };
    el('edit').onclick=()=>{
      el('menu').hidden=true; field.value=selectedPort.FDisplayName;
      showDialog('Редактирование метки порта','Метка:',true);
    };
    el('ok').onclick=()=>{
      record('label');
      selectedPort.FDisplayName=field.value;
      if (options.labelRedraw && selectedPort.FType===1) {
        matched.get(selectedPort.FCell).removeAttribute('data-tid');
        if (options.labelRedraw==='both') {
          const text=matched.get(selectedPort.Label.FCell);
          text.removeAttribute('data-tid');
          if (options.lingeringCount) text.setAttribute('visibility','visible');
        }
      }
      dialog.close();
    };
    el('counts').onclick=()=>{
      record('counts');counts=Items.btnSocketItemCountToggle.pressed=!counts;
      for(const {text,labelCell} of labels) {
        labelCell.visible=counts;text.setAttribute('visibility',counts?'visible':'hidden');
      }
    };
    const refreshPorts=()=>{
      for(const n of nodes) for(const port of [n.GetOrderInputPort(),n.GetOrderOutputPort()])
        port.show(showing||links.some(l=>l.FSourcePort===port||l.FTargetPort===port));
    };
    el('order').onclick=()=>{record('order');showing=Items.btnExecutionOrder.pressed=!showing;refreshPorts();};
    el('remove').onclick=()=>showDialog('Loginom','Удалить выделенную связь?',false);
    el('yes').onclick=()=>{
      record('remove'); links.splice(links.findIndex(l=>l.FCell===selections[0]),1); refreshPorts(); dialog.close();
    };
    el('save').onclick=el('saveAs').onclick=()=>record('Save');
    root.scrollLeft=options.initialScroll??40;
    const tab=document.querySelector('.x-tab-active'), workflow={};
    const packageNode={ReadOnly:false,DisplayName:'Draft',Package:{},HasRunningNodes:()=>false};
    const connection={Connected:true,UserName:'worker',Session:{IsPackageModified:async()=>true}};
    const activeTab={Controller:{FController:model,Node:{data:{node:workflow}}}};
    const packageNodes={Count:1,Items:()=>packageNode};
    const main={Items:{Workspace:{getActiveTab:()=>activeTab}},
      FMapTree:{FServerConnection:connection,PackageNodes:packageNodes,HasRunningNodes:()=>false,
        ClosePackage(target) {
          if(target!==packageNode)return false;
          record('close package');
          showDialog('Loginom','Сохранить изменения в пакете Draft?',false);
          el('yes').onclick=el('save').onclick;
          el('yes').setAttribute('data-tid','msgbox;tlb;yes');
          el('no').hidden=false;
          return new Promise(resolve=>{
            el('no').onclick=()=>{
              record('discard');
              dialog.close();
              packageNodes.Count=0;
              tab.remove();
              resolve(true);
            };
          });
        }}};
    el('avatar').onclick=()=>{el('account-menu').hidden=false;};
    el('logout').onclick=()=>{
      record('logout'); el('avatar').hidden=el('account-menu').hidden=true; el('login').hidden=false;
    };
    globalThis.Ext={Msg:dialog};
    globalThis.bg={UserStorage:{getItem:()=>counts?'true':null},
      app:{Version:build,ModelForm,Application:{FInstance:{FMainForm:main}}}};
    globalThis.__loginomDockPreparationV1={id:document_id,document,receipts:new Map([['prepare',{
      phase:'verified',workflowId:workflowRef.workflow_id,stepWorkflowNode:workflow,tab,
      request:JSON.stringify({session:'session',intent:'new_draft'}),packageInventoryBefore:0,
      packageNode,stepSession:{account:'worker',nativeSession:connection.Session,connection},
    }]])};
    globalThis.fixtureState=()=>({events,labels:a.FPorts[0].FCollection.map(p=>p.FDisplayName),
      counts:labels.filter(({text})=>text.getAttribute('visibility')==='visible').length,
      links:links.map(l=>[l.FGuid,l.FSourcePort.FGuid,l.FTargetPort.FGuid]),
      order:[a.GetOrderOutputPort().FCell.visible,b.GetOrderInputPort().FCell.visible],
      viewport:[view.scale,view.translate.x,view.translate.y,root.scrollLeft,root.scrollTop],down:!!graph.isMouseDown});
  },{document_id,workflowRef,build,options});
  const metadata={sessionId:'session',client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),
    targetIdentity:{loginom_build:build},workspaceReady:true,workflowRef,workspacePreparation:{
    operation_id:'prepare',state:{status:'READY',document_id,workflow_ref:workflowRef,loginom_account:'worker',
      package_ref:{read_only:false},target:{loginom_build:build}},
  }};
  let failProof=options.failProof, failRestore=options.failRestore, loseReceipt=options.loseReceipt;
  const observe=()=>({status:'SUCCEEDED',action_key:'workspace.observe',action_revision:'1',
    operation_id:'observe',phase:'observed',effect_possible:false,error:null,trace:[],
    output:{origin,loginom_build:build,authenticated:true,workflow_ref:workflowRef,ui:{elements:[]}}});
  const execute=async code=>{
    if(code.includes('function workspaceUiCapability('))return observe();
    const wrapped=new Proxy(page,{get(target,key){
      if(key==='evaluate')return (fn,arg)=>{
        if(arg?.phase==='restore' && failRestore) {
          failRestore=false;
          throw Error('Viewport restore interrupted before evaluation');
        }
        if(arg?.phase==='verify' && !arg.task.verifyOnly && failProof) {
          failProof=false;
          throw Error('Readback interrupted after confirmation');
        }
        return target.evaluate(fn,arg);
      };
      const value=Reflect.get(target,key);
      return typeof value==='function'?value.bind(target):value;
    }});
    const value=await runInNewContext(code)(wrapped);
    if(loseReceipt && code.includes('function runPortsOrder(') && code.includes('function browserReceipt(')) {
      loseReceipt=false;
      throw Error('MCP reply lost');
    }
    return structuredClone(value);
  };
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'},execute});
  const run=async (id,mode,fields)=>runtime.runStudioOp(op,request(id,mode,fields));
  return {browser,metadata,execute,runtime,run,state:()=>page.evaluate(()=>fixtureState())};
}

test('SCN-30 edits each direction, verifies the native label, and enables and disables rendered counts', {skip}, async t=>{
  const f=await fixture(t,{noNativeLabel:true,labelRedraw:'port',counterText:'0'});
  for (const port of ['Input_Data-0','Output_Data-0']) {
    const result=await f.run(port,'set_port_label',label({port}));
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
  }
  assert.deepEqual((await f.state()).labels,['Продажи','Продажи']);
  assert.deepEqual((await f.state()).events,['await node','label','await node','label']);
  for (const enabled of [true,false]) {
    const result=await f.run('counts-'+enabled,'set_output_counts',{enabled});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.counters,enabled?['a','b','c'].map(node_id=>({
      node_id,tid:prefix+';Graph;'+node_id+';Output_Data-0;PortLabel;Label',count:0,
    })):[]);
    assert.equal((await f.state()).counts,enabled?3:0);
  }
  assert.deepEqual((await f.state()).labels,['Продажи','Продажи']);
  assert.equal((await f.run('counts-noop','set_output_counts',{enabled:false})).effect_possible,false);
  assert.equal((await f.state()).events.includes('Save'),false);
});

for (const labelRedraw of ['port','both']) {
  test('SCN-30 verifies counts after editing a port label removes the TID from '+labelRedraw, {skip}, async t=>{
    const f=await fixture(t,{labelRedraw,counterText:'3'});
    const renamed=await f.run('rename','set_port_label',label());
    assert.equal(renamed.status,'SUCCEEDED',JSON.stringify(renamed));
    for (const enabled of [true,false]) {
      const result=await f.run('counts-'+enabled,'set_output_counts',{enabled});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(result.output.counters,enabled?['a','b','c'].map(node_id=>({
        node_id,tid:prefix+';Graph;'+node_id+';Output_Data-0;PortLabel;Label',count:3,
      })):[]);
      assert.equal(result.output.package_saved,false);
      assert.equal((await f.state()).counts,enabled?3:0);
    }
    const renamedAgain=await f.run('rename-again','set_port_label',label({label:'Новые продажи'}));
    assert.equal(renamedAgain.status,'SUCCEEDED',JSON.stringify(renamedAgain));
    assert.equal((await f.state()).labels[1],'Новые продажи');
    assert.equal((await f.state()).events.includes('Save'),false);
  });
}

test('SCN-30 refuses to enable counts without an active output', {skip}, async t=>{
  const f=await fixture(t,{inactive:true});
  const result=await f.run('no-active-output','set_output_counts',{enabled:true});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.deepEqual((await f.state()).events,[]);
});

test('SCN-30 does not attest disabled counts while native count text without a TID is visible', {skip}, async t=>{
  const f=await fixture(t,{labelRedraw:'both',lingeringCount:true});
  assert.equal((await f.run('rename','set_port_label',label())).status,'SUCCEEDED');
  assert.equal((await f.state()).counts,1);
  const result=await f.run('lingering-count','set_output_counts',{enabled:false});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.deepEqual((await f.state()).events,['await node','label']);
});

test('SCN-30 does not attest a pressed toggle with nonnumeric native port text after a redraw', {skip}, async t=>{
  const f=await fixture(t,{initialCounts:true,labelRedraw:'both',counterText:'Продажи'});
  assert.equal((await f.run('rename','set_port_label',label())).status,'SUCCEEDED');
  const result=await f.run('missing-count','set_output_counts',{enabled:true});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.deepEqual((await f.state()).events,['await node','label']);
});

test('SCN-31 binds redrawn ports through native cells, restores the view and hides the unlinked ports', {skip}, async t=>{
  const f=await fixture(t,{far:true});
  const before=await f.state();
  const phases=[
    ['show','set_order_ports',{enabled:true}],
    ['add','add_order_link',pair()],
    ['hide','set_order_ports',{enabled:false}],
    ['delete','remove_order_link',pair()],
  ];
  for (const [id,mode,fields] of phases) {
    const result=await f.run(id,mode,fields);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    const state=await f.state();
    assert.deepEqual(state.viewport,before.viewport);
    assert.deepEqual(state.order,id==='delete'?[false,false]:[true,true]);
    assert.deepEqual(state.links,['add','hide'].includes(id)?[['order-link','a-1-Order','b-0-Order']]:[]);
  }
  assert.deepEqual((await f.state()).events,['order','zoom','link','zoom','order','remove']);
});

for (const [name,mode,fields,options] of [
  ['missing node','set_port_label',label({node_id:'missing'}),{}],
  ['missing port','set_port_label',label({port:'Input_Data-7'}),{}],
  ['self-link','add_order_link',pair({target_node_id:'a'}),{}],
  ['cycle through a data link','add_order_link',pair(),{cycle:true}],
  ['occupied order port','add_order_link',pair(),{occupied:true}],
  ['duplicate order link','add_order_link',pair(),{duplicate:true}],
  ['incompatible order port','add_order_link',pair(),{incompatible:true}],
  ['400-link limit','add_order_link',pair(),{limit:true}],
  ['missing order link','remove_order_link',pair(),{}],
]) test('preflight refuses '+name+' before mutation', {skip}, async t=>{
  const f=await fixture(t,{orderMode:true,...options}), before=await f.state();
  const outcome=await f.run('refuse',mode,fields);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.effect_possible,false);
  const {events,...state}=await f.state();
  assert.ok(events.every(event=>event==='await node'));
  assert.deepEqual(state,{labels:before.labels,counts:before.counts,links:before.links,
    order:before.order,viewport:before.viewport,down:before.down});
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('rejected drag cancels the exact held port and restores zoom and scroll', {skip}, async t=>{
  const f=await fixture(t,{far:true,orderMode:true,rejectDrop:true}), before=await f.state();
  const result=await f.run('refused-drop','add_order_link',pair());
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  const after=await f.state();
  assert.deepEqual(after.viewport,before.viewport);
  assert.deepEqual(after.events,['zoom','zoom']);
  assert.deepEqual(after.links,[]);
  assert.equal(after.down,false);
});

for (const coverOrderPort of ['dialog','foreign cell']) {
  test('SCN-31 refuses an order-link gesture covered by '+coverOrderPort, {skip}, async t=>{
    const f=await fixture(t,{orderMode:true,coverOrderPort}), before=await f.state();
    const result=await f.run('covered-port','add_order_link',pair());
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(f.runtime.hasUnsettledWork(),false);
    const after=await f.state();
    assert.deepEqual(after.links,[]);
    assert.deepEqual(after.events,[coverOrderPort]);
    assert.deepEqual(after.viewport,before.viewport);
    assert.equal(after.down,false);
  });
}

test('lost browser transport confirmation is inspected without repeating the mutation', {skip}, async t=>{
  const f=await fixture(t,{loseReceipt:true});
  assert.equal((await f.run('lost-reply','set_port_label',label())).status,'AMBIGUOUS');
  const inspection=await f.runtime.inspect({operationId:'lost-reply'});
  assert.equal(inspection.output.state,'resolved',JSON.stringify(inspection));
  assert.equal(inspection.output.outcome.status,'SUCCEEDED');
  assert.deepEqual((await f.state()).events,['await node','label']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for (const {interrupted,mode,fields,options,editEvents} of [
  {mode:'add_order_link',fields:pair(),options:{hoverOverlay:true},
    editEvents:['order','hover output','hover input','link','remove','order','await node','label','counts','counts']},
  {interrupted:'postcondition',mode:'add_order_link',fields:pair(),options:{failProof:true,orderMode:true},editEvents:['link']},
  {interrupted:'counter readback',mode:'set_output_counts',fields:{enabled:true},options:{failProof:true},editEvents:['counts']},
  {interrupted:'viewport restore',mode:'set_port_label',fields:label(),options:{failRestore:true,initialScroll:260},
    editEvents:['await node','label']},
]) test(interrupted?'MCP accept_observed_state settles an interrupted '+interrupted+' and permits managed CLI shutdown'
  :'SCN-30/31 run all modes and discard the unsaved draft on managed CLI shutdown', {skip}, async t=>{
  const f=await fixture(t,options), before=await f.state();
  const directory=await mkdtemp(join(tmpdir(),'studio-ports-order-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const preparation=f.metadata.workspacePreparation;
  Object.assign(preparation,{attempted:true,identity:JSON.stringify({intent:'new_draft'})});
  Object.assign(preparation.state,{created_draft:true,package_ref:{read_only:false,persisted:false,path:null}});
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const server=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  let cleanup;
  server.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const code=params.arguments.code;
    const receipt=await f.execute(code);
    if (code.includes('function closeOwnedPackage(')) cleanup={receipt,events:(await f.state()).events};
    return {content:[{type:'text',text:JSON.stringify(receipt)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'ports-order-fixture',version:'1'});
  let bridge;
  try {
    await server.connect(serverTransport);
    bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
      loginomUrl:origin+'/app/',stateDir:directory,closeSavedPackageOnShutdown:true,
      actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
      {directory,metadata:f.metadata,artifactStore:await createArtifactStore({directory:join(directory,'inputs')}),save:async()=>{}},
      {browserTransport});
    const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
    const call=async (name,args)=>JSON.parse((await client.callTool({name,arguments:args})).content[0].text);
    const change=async (id,mode,fields)=>{
      const result=await call(op.tool.name,request(id,mode,fields));
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.package_saved,false);
      return result.output;
    };
    if (!interrupted) await change('show-order','set_order_ports',{enabled:true});
    const operation_id='edit';
    const first=await call(op.tool.name,request(operation_id,mode,fields));
    if (!interrupted) {
      assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
      assert.equal(first.output.package_saved,false);
      assert.deepEqual((await f.state()).links,[['order-link','a-1-Order','b-0-Order']]);
      await change('delete-hovered','remove_order_link',pair());
      assert.deepEqual((await f.state()).links,[]);
      await change('hide-order','set_order_ports',{enabled:false});
      await change('label-data','set_port_label',label());
      const shown=await change('show-counts','set_output_counts',{enabled:true});
      assert.deepEqual(shown.counters.map(({count})=>count),[24,24,24]);
      await change('hide-counts','set_output_counts',{enabled:false});
    } else {
      assert.equal(first.status,'AMBIGUOUS',JSON.stringify(first));
      assert.equal(bridge.hasUnsettledWork(),true);
      const applied=await f.state();
      assert.deepEqual(applied.events,editEvents);
      if (options.failRestore) {
        assert.equal(applied.labels[1],fields.label);
        assert.notDeepEqual(applied.viewport,before.viewport);
      }
      const inspected=await call('dock_operation_inspect',{operation_id});
      assert.deepEqual(inspected.output.recovery_options,['accept_observed_state'],JSON.stringify(inspected));
      const observed=await call('dock_workspace_observe',{});
      const settled=await call('dock_operation_recover',{operation_id,strategy:'accept_observed_state',
        recovery_operation_id:'prove-edit',observation_id:observed.output.observation_id});
      assert.equal(settled.status,'SUCCEEDED',JSON.stringify(settled));
      assert.equal(settled.cleanup_complete,true);
      if (mode==='set_output_counts') assert.deepEqual(settled.output.counters.map(({count})=>count),[24,24,24]);
      const recovered=await f.state();
      assert.deepEqual(recovered.viewport,before.viewport);
      assert.deepEqual(recovered.labels,applied.labels);
      assert.deepEqual(recovered.links,applied.links);
      assert.deepEqual(recovered.events,editEvents);
    }
    assert.equal(bridge.hasUnsettledWork(),false);
    await closeManagedResources({client,bridge,browser:f.browser},[]);
    assert.equal(cleanup.receipt.package_closed,true);
    assert.equal(cleanup.receipt.logged_out,true);
    assert.equal(cleanup.receipt.unsaved_mutations_discarded,true);
    assert.deepEqual(cleanup.events,[...editEvents,'close package','discard','logout']);
    assert.equal(f.browser.isConnected(),false);
  } finally {
    if (cleanup?.receipt.status==='BLOCKED') t.diagnostic(JSON.stringify(cleanup));
    await client.close();
    await bridge?.close();
    await server.close();
  }
});

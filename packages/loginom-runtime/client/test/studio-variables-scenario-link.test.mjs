import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function linkFixture({control=false,free=false,interruptDrop=false,validation='ready',
  oldDrawing,changeNeighbor=false,cover,rename}={}) {
  const ui = createStudioFixture();
  const {workspaceContext,page,document,addElement,globals,controller} = ui;
  globals.DOMPoint = class {
    constructor(x,y) { Object.assign(this,{x,y}); }
    matrixTransform() { return this; }
  };
  const ref = workspaceContext.studioWorkspace.metadata.workflowRef;
  ref.navigation_path = [];
  workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref = ref;
  const canvas = addElement(document.body,'div',{tid:ref.prefix+';ModelForm;cmpDiagram'});
  canvas.rect = {x:0,y:0,width:900,height:700};
  canvas.scrollLeft = canvas.scrollTop = 0;
  const elements = new Map(), nodes = [], links = [], events = [];
  const draw = (tid,x,y,options={}) => {
    const element = addElement(canvas,'g',{tid,...options});
    element.rect = {x,y,width:18,height:18};
    return element;
  };
  function endpoint(id,x,y,type,index,subtype=3) {
    const key = ref.prefix+';Graph;'+id;
    const nodeCell = {geometry:{x,y}};
    const node = {FGuid:id,FCell:nodeCell,FLocked:false,data:{},FIconCls:'fixture'};
    const label = {parent:node,FCell:{parent:nodeCell},FRawValue:id};
    const portCell = {id:id+'-cell',parent:nodeCell,visible:true,edges:[]};
    const port = {FGuid:id+'-port',FType:type,FSubType:subtype,FPortIndex:index,FCell:portCell,parent:node,data:{}};
    const token = subtype===4?'Input_ControlVar':(type?'Output':'Input')+'_Var-'+index;
    node.FLabel = label;
    node.FPorts = [{FCollection:[port]}];
    elements.set(nodeCell,draw(key,x,y));
    elements.set(portCell,draw(key+';'+token,x+20,y));
    port.token = token;
    nodes.push(node);
    return port;
  }
  function edge(id,from,to,y) {
    const cell = {id:id+'-cell',edge:true,source:from.FCell,target:to.FCell};
    const link = {FGuid:id,FCell:cell,FSourcePort:from,FTargetPort:to};
    const shape = draw(ref.prefix+';Graph;'+[from.parent.FGuid,from.token,to.parent.FGuid,to.token].join('|'),200,y);
    shape.getTotalLength = ()=>10;
    shape.getScreenCTM = ()=>({});
    shape.getPointAtLength = ()=>({x:209,y:y+9});
    elements.set(cell,shape);
    for (const port of [from,to]) port.FCell.edges.push(cell);
    links.push(link);
    return link;
  }
  let pendingDrawing;
  function remove(link) {
    links.splice(links.indexOf(link),1);
    const undraw = ()=>{
      elements.get(link.FCell).remove();
      elements.delete(link.FCell);
    };
    if (link===current && oldDrawing) pendingDrawing = undraw;
    else undraw();
    for (const port of [link.FSourcePort,link.FTargetPort])
      port.FCell.edges.splice(port.FCell.edges.indexOf(link.FCell),1);
    if (link===current && changeNeighbor) remove(links.find(edge=>edge.FGuid==='other'));
  }
  const old = endpoint('old',40,100,1,4);
  const next = endpoint('next',40,200,1,0);
  const target = endpoint('target',400,200,0,0,control?4:3);
  const neighbor = endpoint('neighbor',400,300,0,0);
  const current = free?null:edge('current',old,target,150);
  const other = edge('other',old,neighbor,250);
  const renameNode = ()=>{
    if (rename) nodes.find(node=>node.FGuid===rename).FLabel.FRawValue = 'Automatic label';
  };
  function duplicatePort(guid,{sameNode=false}={}) {
    const port = [old,next,target,neighbor].find(port=>port.FGuid===guid);
    assert.ok(port);
    if (sameNode) {
      const cell = {id:'hidden-peer-cell',parent:port.parent.FCell,visible:false,edges:[]};
      port.parent.FPorts.push({FCollection:[{...port,FCell:cell}]});
      return;
    }
    const peer = endpoint('peer',400,400,port.FType,port.FPortIndex,port.FSubType);
    peer.FGuid = port.FGuid;
    return peer;
  }
  function moveNeighbor(targetPort) {
    const cell = other.FCell;
    const oldEdges = other.FTargetPort.FCell.edges;
    oldEdges.splice(oldEdges.indexOf(cell),1);
    targetPort.FCell.edges.push(cell);
    cell.target = targetPort.FCell;
    other.FTargetPort = targetPort;
    elements.get(cell).setAttribute('data-tid',ref.prefix+';Graph;'+
      [old.parent.FGuid,old.token,targetPort.parent.FGuid,targetPort.token].join('|'));
  }
  let selected = [];
  const canvasHit = document.elementFromPoint.bind(document);
  const graph = {container:canvas,view:{getState:cell=>({shape:{node:elements.get(cell)}})},
    getCellAt(x,y) {
      const hit = canvasHit(x,y);
      return [...elements].find(([,el])=>el===hit)?.[0];
    },
    getSelectionCells:()=>selected,
    getModel:()=>({contains:cell=>links.some(link=>link.FCell===cell)}),
  };
  const compatibility = {[neighbor.FCell.id]:true};
  const delegation = {FMouseDown:false};
  graph.connectionHandler = {marker:{}};
  const diagram = {FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:graph,
    FValidatedConnectionsCache:{FCache:{[next.FCell.id]:compatibility}},
    FHandlers:{FConnectionHandler:{FDelegationHandler:delegation}}};
  Object.assign(controller.FController,{FDiagram:diagram,
    FCreateDraggedNodeStarted:false,FDraggingOverGraph:false});
  const toolbar = addElement(document.body,'div',{tid:ref.prefix+';ModelForm;tlbModel'});
  toolbar.rect = {x:610,y:95,width:200,height:45};
  const removeButton = addElement(toolbar,'button',{tid:ref.prefix+';ModelForm;btnRemoveSelected',ext:{}});
  removeButton.rect = {x:620,y:100,width:120,height:28};
  removeButton.click = ()=>{
    events.push('open prompt');
    const {mask,dialog,yesButton} = ui.showCloseConfirm(null);
    const message = dialog.children[0];
    message.setAttribute('data-tid','msgbox;cnt;cnt;cmp');
    message.textContent = 'Удалить выделенную связь?';
    yesButton.textContent = 'Удалить';
    yesButton.rect = {x:21,y:30,width:28,height:10};
    const no = addElement(dialog,'button',{tid:'msgbox;tlb;no',text:'Нет',ext:{}});
    no.rect = {x:52,y:30,width:28,height:10};
    const close = ()=>{
      mask.remove();
      dialog.remove();
    };
    no.click = ()=>{events.push('cancel');renameNode();close();};
    yesButton.click = ()=>{
      events.push('remove');
      remove(current);
      renameNode();
      selected = [];
      close();
    };
  };
  target.data.defaultValue = 17;
  let down;
  const gestures = [];
  const handler = graph.connectionHandler;
  if (cover) {
    const icon = addElement(canvas,'g'), preview = addElement(canvas,'g');
    const marker = addElement(canvas,'g'), foreign = addElement(canvas,'g');
    handler.selectedIcon = {node:icon};
    handler.shape = {node:preview};
    handler.marker.highlight = {shape:{node:marker}};
    document.elementsFromPoint = (x,y)=>{
      const hit = canvasHit(x,y);
      if (cover==='source' && handler.currentState?.cell===next.FCell && hit===elements.get(next.FCell))
        return [icon,hit];
      if (hit===elements.get(target.FCell)) {
        if (cover==='bind') return [foreign,hit];
        if (graph.isMouseDown) return cover==='foreign'
          ? [marker,foreign,hit] : [marker,preview,icon,hit];
      }
      return [hit];
    };
    document.elementFromPoint = (x,y)=>document.elementsFromPoint(x,y)[0];
  }
  const clearDrag = ()=>{
    graph.isMouseDown = delegation.FMouseDown = false;
    handler.first = handler.marker.validState = null;
  };
  page.keyboard = {
    async press(key) {
      assert.equal(key,'Escape');
      gestures.push('escape');
      clearDrag();
    },
  };
  const wait = page.waitForTimeout;
  page.waitForTimeout = async ms=>{
    if (graph.isMouseDown && validation==='delayed') {
      compatibility[target.FCell.id] = true;
      elements.get(target.FCell).rect.width += 8;
      gestures.push('validation settled');
    }
    if (graph.isMouseDown && validation==='cancelled') clearDrag();
    if (graph.isMouseDown && validation==='foreign') graph.connectionHandler = {...handler};
    await wait.call(page,ms);
    if (pendingDrawing && oldDrawing==='delayed') {
      pendingDrawing();
      pendingDrawing = null;
      events.push('old SVG removed');
    }
  };
  page.mouse = {
    async click(x,y) {
      selected = [graph.getCellAt(x,y)];
    },
    async move(x,y) {
      page.pointer = [x,y];
      handler.currentState = {cell:graph.getCellAt(x,y)};
      if (!graph.isMouseDown) return;
      const box = elements.get(target.FCell).rect;
      if (graph.getCellAt(x,y)!==target.FCell) return;
      if (validation==='ready' || validation==='marker') compatibility[target.FCell.id] = true;
      if (validation==='rejected') compatibility[target.FCell.id] = false;
      handler.marker.validState = compatibility[target.FCell.id]===true &&
        x===box.x+box.width/2 && y===box.y+box.height/2 ? {cell:target.FCell} : null;
      if (validation==='marker') handler.marker.validState = {cell:neighbor.FCell};
    },
    async down() {
      down = graph.getCellAt(...page.pointer);
      graph.isMouseDown = delegation.FMouseDown = true;
      handler.first = {};
      handler.previous = {cell:down};
      gestures.push('down');
    },
    async up() {
      gestures.push('up');
      const drop = graph.isMouseDown && down===next.FCell &&
        handler.marker.validState?.cell===target.FCell && compatibility[target.FCell.id]===true;
      clearDrag();
      if (drop) {
        if (current) remove(current);
        edge('replaced',next,target,150);
        renameNode();
        events.push('replace');
        if (interruptDrop) throw Error('browser reply lost after pointer release');
      }
    },
  };
  async function run(fields,verifyOnly=false,budget=2400) {
    const op = findStudioOp('dock_variables_scenario_link');
    assert.ok(op);
    const request = {operation_id:'link',document_id:'doc-1',workflow_id:'wf-1',...fields};
    validateActionParameters(op.tool.inputSchema,request);
    const {browserTask,parameters} = op.prepare(request,workspaceContext);
    const task = {...browserTask,operationId:'link',deadline:Date.now()+budget};
    const code = verifyOnly?'('+op.verifyCode(task)+')(page)':op.browserCode(task);
    const result = await runInNewContext(code,{page});
    if (result.status==='SUCCEEDED') {
      validateActionParameters(op.action.output_schema,result.output);
      op.validateReceipt({parameters},result);
    }
    return result;
  }
  return {run,events,links,target,gestures,page,workspaceContext,duplicatePort,moveNeighbor};
}

const replacement = {change:'replace',link_guid:'current',target_port_guid:'target-port',
  previous_source_port_guid:'old-port',source_port_guid:'next-port'};

test('Dock replaces the identified occupied variable input and keeps the second consumer', async () => {
  const fixture = linkFixture();
  const result = await fixture.run(replacement);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.link_guid,'replaced');
  assert.deepEqual(fixture.events,['replace']);
  assert.deepEqual(fixture.links.map(link=>[link.FGuid,link.FTargetPort.FGuid]),[
    ['other','neighbor-port'],['replaced','target-port'],
  ]);
});


test('Dock refuses a stale prior source before dragging', async () => {
  const fixture = linkFixture();
  const result = await fixture.run({...replacement,previous_source_port_guid:'neighbor-port'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.deepEqual(fixture.events,[]);
});

for (const change of ['cancel_remove','remove']) {
  test('Dock '+change+' uses the exact single-link prompt and preserves the control input default', async () => {
    const fixture = linkFixture({control:true});
    const cancel = change==='cancel_remove';
    const result = await fixture.run({change,target_port_guid:'target-port',source_port_guid:'old-port'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.changed,!cancel);
    assert.deepEqual(fixture.events,['open prompt',cancel?'cancel':'remove']);
    assert.deepEqual(fixture.links.map(link=>link.FGuid),cancel?['current','other']:['other']);
    assert.equal(fixture.target.data.defaultValue,17);
  });
}

const removal = {change:'remove',link_guid:'current',target_port_guid:'target-port',source_port_guid:'old-port'};

const connection = {change:'connect',source_port_guid:'next-port',target_port_guid:'target-port'};

for (const request of [connection,replacement]) {
  for (const cover of ['source','target']) {
    test('Dock '+request.change+' reaches the '+cover+' under its own drag overlays', async () => {
      const ui = linkFixture({free:request.change==='connect',cover});
      const result = await ui.run(request,false,1200);
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.deepEqual(ui.gestures,['down','up']);
      assert.deepEqual(ui.links.map(link=>link.FGuid),['other','replaced']);
    });
  }
}

for (const cover of ['bind','foreign']) {
  test('Dock refuses a foreign overlay on the target during '+(cover==='bind'?'bind':'validation'), async () => {
    const ui = linkFixture({cover});
    const result = await ui.run(replacement,false,1200);
    if (cover==='bind') assertRefusedBeforeGesture(ui,result);
    else {
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'VARIABLE_SCENARIO_LINK_REFUSED');
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.deepEqual(ui.gestures,['down','escape','up']);
      assert.deepEqual(ui.links.map(link=>link.FGuid),['current','other']);
    }
    assert.ok(result.error.message.includes(cover==='bind'
      ? '[stage=bind reason=The variable ports are not reachable]'
      : '[stage=validation reason=Timed out waiting for validation]'));
  });
}

for (const request of [connection,replacement,removal]) {
  test('Dock '+request.change+' accepts the target automatic label', async () => {
    const ui = linkFixture({free:request.change==='connect',rename:'target'});
    const result = await ui.run(request);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(ui.target.parent.FLabel.FRawValue,'Automatic label');
    assert.deepEqual(ui.links.map(link=>link.FGuid),request.change==='remove'?['other']:['other','replaced']);
  });
}

for (const [request,rename] of [[connection,'neighbor'],[connection,'next'],[{...removal,change:'cancel_remove'},'target']]) {
  test('Dock '+request.change+' flags an unexpected label change on '+rename, async () => {
    const ui = linkFixture({free:request.change==='connect',rename});
    const result = await ui.run(request);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'VARIABLE_SCENARIO_LINK_UNCONFIRMED');
    assert.ok(result.error.message.includes('[stage=read_after reason=A neighboring node, port or edge changed]'));
  });
}

test('Dock omits arbitrary browser error text from a refusal', async () => {
  const ui = linkFixture();
  const sensitive = 'Synthetic package label from an arbitrary browser error';
  ui.page.evaluate = async ()=>{throw Error(sensitive);};
  const result = await ui.run(replacement);
  assertRefusedBeforeGesture(ui,result);
  assert.ok(result.error.message.includes('[stage=read_before reason=unknown]'));
  assert.ok(!result.error.message.includes(sensitive));
});

for (const request of [connection,replacement,removal,{...removal,change:'cancel_remove'}]) {
  test('Dock '+request.change+' tolerates a template GUID shared by neighboring inputs', async () => {
    const ui = linkFixture({free:request.change==='connect'});
    ui.duplicatePort('neighbor-port');
    const other = ui.links.find(link=>link.FGuid==='other');
    const neighbor = other.FTargetPort;
    const result = await ui.run(request);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.package_saved,false);
    assert.ok(ui.links.includes(other));
    assert.equal(other.FTargetPort,neighbor);
  });
}

function assertRefusedBeforeGesture(ui,result) {
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLE_SCENARIO_LINK_REFUSED');
  assert.equal(result.phase,'preconditions');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(ui.gestures,[]);
  assert.deepEqual(ui.events,[]);
  assert.deepEqual(ui.links.map(link=>link.FGuid),['current','other']);
}

for (const field of ['source_port_guid','target_port_guid','previous_source_port_guid']) {
  test('Dock refuses an ambiguous '+field+' before the gesture', async () => {
    const ui = linkFixture();
    ui.duplicatePort(replacement[field]);
    assertRefusedBeforeGesture(ui,await ui.run(replacement));
  });
  test('Dock refuses a missing '+field+' before the gesture', async () => {
    const ui = linkFixture();
    assertRefusedBeforeGesture(ui,await ui.run({...replacement,[field]:'missing-port'}));
  });
}

test('Dock refuses a duplicate template GUID within one node', async () => {
  const ui = linkFixture();
  ui.duplicatePort('neighbor-port',{sameNode:true});
  assertRefusedBeforeGesture(ui,await ui.run(replacement));
});

test('Dock detects a neighboring link moved to a different owner before dragging', async () => {
  const ui = linkFixture();
  const peer = ui.duplicatePort('neighbor-port');
  const move = ui.page.mouse.move;
  ui.page.mouse.move = async (...point)=>{
    await move(...point);
    ui.moveNeighbor(peer);
  };
  const result = await ui.run(replacement);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.deepEqual(ui.gestures,[]);
  assert.deepEqual(ui.events,[]);
  assert.equal(ui.links.find(link=>link.FGuid==='other').FTargetPort,peer);
});

test('Dock detects a neighboring link moved to a different owner during replacement', async () => {
  const ui = linkFixture();
  const peer = ui.duplicatePort('neighbor-port');
  const up = ui.page.mouse.up;
  ui.page.mouse.up = async ()=>{
    await up();
    ui.moveNeighbor(peer);
  };
  const result = await ui.run(replacement);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLE_SCENARIO_LINK_UNCONFIRMED');
  assert.equal(result.effect_possible,true);
  assert.deepEqual(ui.events,['replace']);
  assert.equal(ui.links.find(link=>link.FGuid==='other').FTargetPort,peer);
});


for (const request of [removal,replacement]) {
  test('Dock waits for the old SVG after native link '+request.change, async () => {
    const ui = linkFixture({oldDrawing:'delayed'});
    const result = await ui.run(request);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(ui.events, request.change==='remove'
      ? ['open prompt','remove','old SVG removed'] : ['replace','old SVG removed']);
    assert.deepEqual(ui.links.map(link=>link.FGuid),request.change==='remove'?['other']:['other','replaced']);
  });
}

test('Dock refuses a graph with a neighboring change while the old SVG is visible', async () => {
  const ui = linkFixture({oldDrawing:'delayed',changeNeighbor:true});
  const result = await ui.run(removal);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.deepEqual(ui.events,['open prompt','remove']);
});

test('Dock cannot confirm removal with the old SVG still visible at the deadline', async () => {
  const ui = linkFixture({oldDrawing:'stuck'});
  const result = await ui.run(removal,false,1300);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,false);
  assert.deepEqual(ui.events,['open prompt','remove']);
});

test('Dock connects a free input and refuses the same request when the input is occupied', async () => {
  const request = connection;
  const free = linkFixture({free:true});
  assert.equal((await free.run(request)).status,'SUCCEEDED');
  const occupied = linkFixture();
  assert.equal((await occupied.run(request)).status,'NOT_APPLIED');
  assert.deepEqual(occupied.events,[]);
});

test('inspecting an interrupted replacement proves the original result without another drag', async () => {
  const fixture = linkFixture({interruptDrop:true});
  assert.equal((await fixture.run(replacement)).status,'AMBIGUOUS');
  const verified = await fixture.run(replacement,true);
  assert.equal(verified.status,'SUCCEEDED',JSON.stringify(verified));
  assert.equal(verified.output.previous_link_guid,'current');
  assert.equal(verified.output.link_guid,'replaced');
  assert.deepEqual(fixture.events,['replace']);
});

for (const free of [false,true]) test('Dock waits for the exact compatibility and recenters the held '+(free?'connect':'replace'), async () => {
  const ui = linkFixture({free,validation:'delayed'});
  const request = free?connection:replacement;
  const result = await ui.run(request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(ui.gestures,['down','validation settled','up']);
  assert.deepEqual(ui.links.map(link=>link.FGuid),['other','replaced']);
});

test('a rejected replacement settles the Dock operation and releases the mouse without changing either edge', async () => {
  const ui = linkFixture({validation:'rejected'});
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:ui.workspaceContext.studioWorkspace,
    execute:code=>runInNewContext(code)(ui.page),
  });
  const op = findStudioOp('dock_variables_scenario_link');
  const request = {operation_id:'rejected-link',document_id:'doc-1',workflow_id:'wf-1'};
  const refused = await runtime.runStudioOp(op,{...request,...replacement});
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.effect_possible,false);
  assert.equal(refused.cleanup_complete,true);
  assert.deepEqual(ui.gestures,['down','escape','up']);
  assert.deepEqual(ui.links.map(link=>link.FGuid),['current','other']);
  assert.equal(runtime.hasUnsettledWork(),false);
  const next = await runtime.runStudioOp(op,{...request,operation_id:'check-link',change:'cancel_remove',
    target_port_guid:'target-port',source_port_guid:'old-port',link_guid:'current'});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
});

for (const validation of ['pending','cancelled','foreign','marker']) test(
  'Dock releases an unconfirmed held replacement after '+validation, async () => {
    const ui = linkFixture({validation});
    const result = await ui.run(replacement,false,800);
    const foreign = validation==='foreign';
    assert.equal(result.status,foreign?'AMBIGUOUS':'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,!foreign);
    assert.deepEqual(ui.gestures,['down',...(['pending','marker'].includes(validation)?['escape']:[]),'up']);
    assert.deepEqual(ui.links.map(link=>link.FGuid),['current','other']);
    if (foreign) assert.deepEqual(ui.page.pointer,[-1,-1]);
  },
);

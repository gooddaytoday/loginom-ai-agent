import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const tool = 'dock_connection_xsd_scenario';
const ids = {document_id:'doc-1',workflow_id:'wf-1'};

async function run(fixture, action, args = {}, {budgetMs=3000} = {}) {
  const op = findStudioOp(tool);
  assert.ok(op, 'The XSD scenario tool is available through Dock');
  const operationId = action + '-' + (fixture.sequence = (fixture.sequence ?? 0) + 1);
  fixture.globals.Date = Date;
  const page = {...fixture.page,evaluate:async expression=>{
    fixture.evaluations = (fixture.evaluations ?? 0) + 1;
    const result = await runInNewContext(expression,fixture.globals);
    return structuredClone(result);
  }};
  const runtime = createActionRuntime({...fixture.workspaceContext,pinned:{actions:new Map(),selectors:new Map()},
    now:()=>Date.now()-60_000+budgetMs,execute:code=>runInNewContext(code,{Date})(page)});
  return runtime.runStudioOp(op,{...ids,operation_id:operationId,action,...args});
}

test('inspect_nodes reads the active nested XSD diagram in a read-only package', async () => {
  const fixture = createStudioFixture({readOnly:true});
  fixture.controller.Node.data.node = {ParentNode:fixture.workflow};
  const model = fixture.controller.FController;
  const canvas = fixture.addElement(fixture.document.body,'div',{tid:'MF;TF-1;ModelForm;cmpDiagram'});
  const shape = fixture.addElement(canvas,'div',{tid:'MF;TF-1;Graph;Schema;Output_Connection-0'});
  const node = {FGuid:'schema-ref', FIconCls:'bg-vendor-icon-xsdfilesconnection',
    FLabel:{FRawValue:'Schema'}, FCell:{}, data:{Status:2}};
  const port = {FGuid:'schema-port',parent:node,FType:1,FSubType:6,FPortIndex:0,FCell:{parent:node.FCell}};
  node.FPorts = [{FCollection:[port]}];
  model.FDiagram = {FNodes:{FCollection:[node]},FLinks:{FCollection:[]},
    FmxGraph:{container:canvas,view:{getState:cell=>cell===port.FCell?{shape:{node:shape}}:null}}};
  fixture.globals.bg.TBGModelNodeStatus = {mnsInactive:2};

  const result = await run(fixture,'inspect_nodes');
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.output.package_saved,false);
  assert.partialDeepStrictEqual(result.output.nodes,[{node_id:'schema-ref',label:'Schema',
    node_kind:'reference',status:{value:2,name:'configured'},ports:['Output_Connection-0']}]);
});


class InheritedNode {}

function scenario(options) {
  const ui = createStudioFixture(options);
  const model = ui.controller.FController, nodes = [], links = [], shapes = new Map();
  const canvas = ui.addElement(ui.document.body,'div',{tid:'MF;TF-1;ModelForm;cmpDiagram'});
  canvas.rect = {x:5,y:5,width:900,height:550};
  let selection = [];
  const graph = {container:canvas,view:{getState:cell=>({shape:{node:shapes.get(cell)}})},
    getSelectionCells:()=>selection,setSelectionCells:cells=>{selection=cells;},
  };
  const diagram = {FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:graph};
  model.FDiagram = diagram;
  const draw = (item,tid) => {
    const element = ui.addElement(canvas,'div',{tid});
    element.rect = {x:50+shapes.size*25,y:120,width:20,height:20};
    shapes.set(item.FCell,element);
    return element;
  };
  const makeNode = (id,kind='reference',icon='bg-vendor-icon-xsdfilesconnection')=>{
    const node = {FGuid:id,FCell:{id},FPorts:[{FCollection:[]}],FIconCls:icon,
      FLabel:{FRawValue:id},data:{Status:2}};
    draw(node,'MF;TF-1;Graph;'+id);
    nodes.push(node);
    const port = (token,name,type,subtype,i=0)=>{
      const FGuid = id+'-'+name;
      const p = {FGuid,FName:name,FType:type,FSubType:subtype,FPortIndex:i,parent:node,FCell:{id:FGuid,parent:node.FCell}};
      node.FPorts[0].FCollection.push(p);
      draw(p,'MF;TF-1;Graph;'+id+';'+token);
      return p;
    };
    if (icon==='bg-vendor-icon-xsdfilesconnection') port('Output_Connection-0','Connection',1,6).FStatus=0;
    if (kind==='derived') {
      Object.setPrototypeOf(node,InheritedNode.prototype);
      port('Input_ControlVar','ControlVariables',0,4);
    }
    return {node,port};
  };
  ui.globals.bg.TBGModelNodeStatus = {mnsInactive:2};
  return {...ui,model,graph,canvas,diagram,nodes,links,shapes,makeNode};
}

function connect(ui,from,to) {
  const edge = {FGuid:'edge-'+from.FGuid+'-'+to.FGuid,FCell:{edge:true},FSourcePort:from,FTargetPort:to};
  ui.links.push(edge);
  return edge;
}

function wireUi(ui) {
  const hitTest = ui.document.elementFromPoint.bind(ui.document);
  const hit = (x,y)=>[...ui.shapes].find(([,el])=>el===hitTest(x,y))?.[0];
  const port = cell=>ui.nodes.flatMap(node=>node.FPorts[0].FCollection).find(port=>port.FCell===cell);
  const handler = {marker:{}};
  ui.graph.connectionHandler = handler;
  ui.diagram.FValidatedConnectionsCache = {FCache:{}};
  const validation = (from,to)=>ui.diagram.FValidatedConnectionsCache.FCache[from.FCell.id]?.[to.FCell.id];
  const validate = (from,to)=>{
    const cache = ui.diagram.FValidatedConnectionsCache.FCache;
    (cache[from.FCell.id]??={})[to.FCell.id] = true;
    handler.marker.validState = {cell:to.FCell};
  };
  ui.validateConnection = validate;
  const moves = [], presses = [], releases = [];
  let hover, source;
  ui.page.mouse = {
    async move(x,y) {
      moves.push({x,y});
      hover=port(hit(x,y));
      handler.marker.validState = null;
      if (source && hover && source!==hover) ui.validateConnection(source,hover);
    },
    async down() {
      source=hover;
      presses.push(source);
      ui.graph.isMouseDown = true;
      handler.first = {x:0,y:0};
      handler.previous = {cell:source.FCell};
    },
    async up() {
      releases.push({port:hover,validation:source && hover && validation(source,hover),marker:handler.marker.validState});
      if (source && hover && source!==hover && validation(source,hover)===true
        && handler.marker.validState?.cell===hover.FCell) {
        const previous = ui.links.find(link=>link.FTargetPort===hover);
        if (previous) ui.links.splice(ui.links.indexOf(previous),1);
        connect(ui,source,hover);
      }
      source = undefined;
      ui.graph.isMouseDown = false;
      handler.first = null;
      handler.previous = null;
    },
  };
  const escapes = [];
  ui.page.keyboard = {async press(key) {
    if (ui.graph.isMouseDown) handler.marker.validState = null;
    escapes.push(key);
  }};
  return {handler,validate,moves,presses,releases,escapes};
}

test('link_xsd connects only the named input on each of the four XML consumers', async () => {
  const ui = scenario();
  const {presses} = wireUi(ui);
  const from = ui.makeNode('schema','derived').node.FPorts[0].FCollection[0];
  const before = [...ui.links];
  for (const [label,icon,index] of [
    ['xml-import','importxml',1],['xml-export','exportxml',1],
    ['xml-parse','extractxml',0],['xml-build','datatoxml',0],
  ]) {
    const target = ui.makeNode(label,'xml','bg-vendor-icon-'+icon);
    if (index) target.port('Input_Connection-0','Connection',0,6);
    const inputName = 'Input_Connection-'+index;
    const to = target.port(inputName,'XSDConnection',0,6,index);
    target.port('Input_Data-0','Data',0,1);
    const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:label});
    assert.partialDeepStrictEqual(result,{status:'SUCCEEDED',output:{
      linked:true,package_saved:false,link:{source_node_id:'schema',target_node_id:label,target_port:inputName},
    }});
    const edge = ui.links.at(-1);
    assert.equal(edge.FSourcePort,from);
    assert.equal(edge.FTargetPort,to);
    before.push(edge);
    assert.deepEqual(ui.links,before);
  }
  assert.deepEqual(presses,[from,from,from,from]);
  const inspected = await run(ui,'inspect_nodes');
  assert.deepEqual(inspected.output.nodes[0].outgoing_xsd.map(link=>link.link_id),before.map(edge=>edge.FGuid));
});

test('the XML export schema link leaves the storage and data inputs connected', async () => {
  const ui = scenario();
  const {presses} = wireUi(ui);
  const schema = ui.makeNode('schema').node.FPorts[0].FCollection[0];
  const storage = ui.makeNode('storage', 'connection', 'storage').port('Output_Connection-0', 'Connection', 1, 6);
  const data = ui.makeNode('table', 'data', 'table').port('Output_Data-0', 'Data', 1, 1);
  const target = ui.makeNode('xml-export', 'xml', 'bg-vendor-icon-exportxml');
  const storageInput = target.port('Input_Connection-0', 'Connection', 0, 6);
  const dataInput = target.port('Input_Data-1', 'DataSource', 0, 1, 1);
  target.port('Input_Var-2', 'ControlVariables', 0, 3, 2);
  target.port('Input_Connection-3', 'XSDConnection', 0, 6, 3);
  const original = [connect(ui, storage, storageInput), connect(ui, data, dataInput)];
  const request = {source_node_id:'schema', target_node_id:'xml-export'};

  const wrongPort = await run(ui, 'link_xsd', {...request, target_port_tid:'Input_Connection-0'});
  assert.partialDeepStrictEqual(wrongPort, {
    status:'NOT_APPLIED', effect_possible:false, error:{code:'XSD_INCOMPATIBLE_PORT'},
  });
  assert.deepEqual(ui.links, original);
  assert.deepEqual(presses, []);

  const result = await run(ui, 'link_xsd', {...request, target_port_tid:'Input_Connection-3'});
  assert.partialDeepStrictEqual(result, {status:'SUCCEEDED', output:{linked:true, package_saved:false}});
  const inspection = await run(ui, 'inspect_nodes');
  assert.equal(inspection.status, 'SUCCEEDED');
  assert.partialDeepStrictEqual(inspection.output.nodes, [{node_id:'schema', outgoing_xsd:[{
    source_node_id:'schema', target_node_id:'xml-export', target_port:'Input_Connection-3',
  }]}]);
  assert.deepEqual(ui.links.slice(0, -1), original);
  assert.deepEqual(presses, [schema]);
});

test('link_xsd connects when a hover layer covers the source after mouse move', async () => {
  const ui = scenario();
  const {presses} = wireUi(ui);
  const from = ui.makeNode('schema').node.FPorts[0].FCollection[0];
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const {x,y,width,height} = ui.shapes.get(from.FCell).rect;
  const move = ui.page.mouse.move;
  ui.page.mouse.move = async (mouseX,mouseY,options)=>{
    await move(mouseX,mouseY,options);
    if (mouseX===x+width/2 && mouseY===y+height/2) {
      const hover = ui.addElement(ui.canvas,'div');
      hover.rect = {x,y,width,height};
      assert.equal(ui.document.elementFromPoint(mouseX,mouseY),hover);
    }
  };

  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.deepEqual(presses,[from]);
  assert.equal(ui.links.length,1);
  assert.equal(ui.links[0].FTargetPort,to);
});

test('link_xsd rehovers after a cold drag validation cache warms up',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), {handler,releases} = wireUi(ui);
  const from = ui.makeNode('schema','derived').node.FPorts[0].FCollection[0];
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const {x,y,width,height} = ui.shapes.get(to.FCell).rect;
  const target = {x:x+width/2,y:y+height/2};
  const cache = ui.diagram.FValidatedConnectionsCache.FCache;
  const dragMoves = [];
  const move = ui.page.mouse.move;
  ui.page.mouse.move = async (x,y,options)=>{
    if (ui.graph.isMouseDown) dragMoves.push({x,y,steps:options?.steps,at:Date.now()});
    await move(x,y);
  };
  ui.validateConnection = ()=>{
    if (dragMoves.length===1) {
      assert.equal(cache[from.FCell.id]?.[to.FCell.id],undefined);
      handler.error = '';
      return;
    }
    const [away,back] = dragMoves.slice(-2);
    if (cache[from.FCell.id]?.[to.FCell.id]===true && away.x===target.x+1 && back.x===target.x) {
      handler.error = null;
      handler.marker.validState = {cell:to.FCell};
    }
  };
  ui.page.waitForTimeout = async wait=>{
    if (dragMoves.length===1 && !cache[from.FCell.id]) {
      assert.equal(handler.error,'');
      assert.equal(handler.marker.validState,null);
      cache[from.FCell.id] = {[to.FCell.id]:true};
    }
    t.mock.timers.tick(wait);
  };

  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'});

  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(dragMoves.map(({x,y,steps})=>({x,y,steps})),[
    {...target,steps:10},{x:target.x+1,y:target.y,steps:1},{...target,steps:2},
  ]);
  assert.ok(dragMoves[1].at-dragMoves[0].at>=250);
  assert.deepEqual(releases,[{port:to,validation:true,marker:{cell:to.FCell}}]);
  assert.equal(ui.links.length,1);
  assert.equal(ui.links[0].FSourcePort,from);
  assert.equal(ui.links[0].FTargetPort,to);
});

test('link_xsd cancels after three rehovers when the handler still rejects the drag',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), {handler,releases} = wireUi(ui);
  const from = ui.makeNode('schema','derived').node.FPorts[0].FCollection[0];
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const cache = ui.diagram.FValidatedConnectionsCache.FCache;
  const rehoverTimes = [], cleanup = [];
  ui.validateConnection = ()=>{
    handler.error = '';
    if (cache[from.FCell.id]?.[to.FCell.id]===true) handler.marker.validState = {cell:to.FCell};
  };
  const {move,up} = ui.page.mouse;
  const press = ui.page.keyboard.press;
  ui.page.mouse.move = async (x,y,options)=>{
    if (options?.steps===1) rehoverTimes.push(Date.now());
    await move(x,y);
  };
  ui.page.keyboard.press = async key=>{
    cleanup.push(key);
    await press(key);
  };
  ui.page.mouse.up = async ()=>{
    cleanup.push('mouse up');
    await up();
    ui.graph.isMouseDown = true;
  };
  ui.page.waitForTimeout = async wait=>{
    cache[from.FCell.id] = {[to.FCell.id]:true};
    if (cleanup.at(-1)==='mouse up') {
      cleanup.push('drag idle');
      ui.graph.isMouseDown = false;
    }
    t.mock.timers.tick(wait);
  };

  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'},{budgetMs:5000});

  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',
    error:{code:'XSD_SCENARIO_UNCONFIRMED',message:'XSD_SCENARIO_UNCONFIRMED (drag_guard)'},
    cleanup_complete:true,effect_possible:false});
  assert.equal(rehoverTimes.length,3);
  assert.ok(rehoverTimes.slice(1).every((time,i)=>time-rehoverTimes[i]>=250));
  assert.deepEqual(cleanup,['Escape','mouse up','drag idle']);
  assert.deepEqual(releases,[{port:to,validation:true,marker:null}]);
  assert.deepEqual(ui.links,[]);
});

test('link_xsd can resolve an unnamed port by exact rendering and native compatibility',async ()=>{
  const ui = scenario();
  wireUi(ui);
  const {node} = ui.makeNode('schema');
  const target = ui.makeNode('import','xml','bg-vendor-icon-importxml');
  const file = target.port('Input_Connection-0','Connection',0,6);
  const schema = target.port('Input_Connection-1','XSDConnection',0,6,1);
  delete schema.FName;
  const from = node.FPorts[0].FCollection[0];
  ui.diagram.FValidatedConnectionsCache = {FCache:{[from.FCell.id]:{[file.FCell.id]:false,[schema.FCell.id]:true}}};
  const linked = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'import',target_port_tid:'Input_Connection-1'});
  assert.equal(linked.status,'SUCCEEDED');
  assert.equal(ui.links[0].FTargetPort,schema);
});

test('link_xsd refuses a table port and an input with two XSD ports before mouse down', async () => {
  const ui = scenario();
  const {presses} = wireUi(ui);
  ui.makeNode('schema');
  const xml = ui.makeNode('xml','xml','bg-vendor-icon-exportxml');
  xml.port('Input_Connection-1','XSDConnection',0,6,1);
  xml.port('Input_Data-0','Data',0,1);
  const target = {source_node_id:'schema',target_node_id:'xml'};
  const incompatible = {status:'NOT_APPLIED',error:{code:'XSD_INCOMPATIBLE_PORT'},effect_possible:false};
  assert.partialDeepStrictEqual(await run(ui,'link_xsd',{...target,target_port_tid:'Input_Data-0'}),incompatible);
  xml.port('Input_Connection-2','XSDConnection',0,6,2);
  assert.partialDeepStrictEqual(await run(ui,'link_xsd',{...target,target_port_tid:'Input_Connection-1'}),incompatible);
  assert.deepEqual(presses,[]);
  assert.deepEqual(ui.links,[]);
});

test('link_xsd skips an identical link and refuses a different source before mouse down', async () => {
  const ui = scenario();
  const {presses} = wireUi(ui);
  const from = ui.makeNode('original').node.FPorts[0].FCollection[0];
  const other = ui.makeNode('other').node.FPorts[0].FCollection[0];
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const edge = connect(ui,from,to);
  ui.diagram.FValidatedConnectionsCache.FCache[other.FCell.id] = {[to.FCell.id]:false};
  const target = {target_node_id:'xml'};
  const existing = await run(ui,'link_xsd',{...target,source_node_id:'original'});
  assert.partialDeepStrictEqual(existing,{status:'SUCCEEDED',effect_possible:false,output:{linked:true,link:{link_id:edge.FGuid}}});
  const refused = await run(ui,'link_xsd',{...target,source_node_id:'other'});
  assert.partialDeepStrictEqual(refused,{status:'NOT_APPLIED',effect_possible:false,
    cleanup_complete:true,error:{code:'XSD_SCENARIO_UNAVAILABLE'}});
  const evaluations = ui.evaluations;
  await assert.rejects(run(ui,'link_xsd',{...target,source_node_id:'other',retarget:true}),/retarget/);
  assert.equal(ui.evaluations,evaluations);
  assert.deepEqual(presses,[]);
  assert.deepEqual(ui.links,[edge]);
  assert.equal(ui.links[0],edge);
});

for (const fault of ['mouse down','mouse move','stuck drag']) {
  test('link_xsd settles safely after '+fault, async t => {
    t.mock.timers.enable({apis:['Date']});
    const ui = scenario();
    const {presses,releases,escapes} = wireUi(ui);
    const from = ui.makeNode('schema').node.FPorts[0].FCollection[0];
    ui.makeNode('xml','xml','bg-vendor-icon-datatoxml').port('Input_Connection-0','XSDConnection',0,6);
    const {down,move,up} = ui.page.mouse;
    if (fault==='mouse down') ui.page.mouse.down = async ()=>{
      await down();
      throw Error('Native mouse down failed');
    };
    if (fault!=='mouse down') ui.page.mouse.move = async (x,y,options)=>{
      await move(x,y,options);
      if (ui.graph.isMouseDown) throw Error('Native mouse move failed');
    };
    const stuck = fault==='stuck drag';
    if (stuck) ui.page.mouse.up = async ()=>{
      await up();
      ui.graph.isMouseDown = true;
    };
    ui.page.waitForTimeout = async wait=>t.mock.timers.tick(wait);
    const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'});
    assert.partialDeepStrictEqual(result,{
      status:stuck?'AMBIGUOUS':'NOT_APPLIED',effect_possible:stuck,cleanup_complete:!stuck,
      error:{code:'XSD_SCENARIO_UNCONFIRMED'},
    });
    assert.deepEqual(presses,[from]);
    assert.deepEqual(escapes,['Escape']);
    assert.equal(releases.length,1);
    assert.deepEqual(ui.links,[]);
  });
}

test('link_xsd confirms the new link alongside a service line with no parent GUIDs', async () => {
  const ui = scenario();
  wireUi(ui);
  const {node} = ui.makeNode('schema','derived');
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const serviceLine = connect(ui,{FGuid:'inheritance-source'},{FGuid:'inheritance-target',parent:{}});

  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(ui.links.length,2);
  assert.equal(ui.links[0],serviceLine);
  assert.equal(ui.links[1].FSourcePort,node.FPorts[0].FCollection[0]);
  assert.equal(ui.links[1].FTargetPort,to);
});

test('link_xsd confirms the new link when the XML node auto-resizes', async () => {
  const ui = scenario();
  wireUi(ui);
  ui.makeNode('schema');
  const xml = ui.makeNode('xml','xml','bg-vendor-icon-importxml');
  const to = xml.port('Input_Connection-1','XSDConnection',0,6,1);
  xml.node.FCell.geometry = {width:100};
  const up = ui.page.mouse.up;
  ui.page.mouse.up = async ()=>{
    await up();
    xml.node.FCell.geometry.width = 120;
  };

  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(ui.links[0].FTargetPort,to);
});

test('link_xsd does not confirm success if the gesture also changes another line', async () => {
  const ui = scenario();
  wireUi(ui);
  const from = ui.makeNode('schema').node.FPorts[0].FCollection[0];
  const existing = ui.makeNode('import','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  connect(ui,from,existing);
  const to = ui.makeNode('export','xml','bg-vendor-icon-exportxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const up = ui.page.mouse.up;
  ui.page.mouse.up = async ()=>{
    await up();
    ui.links.shift();
  };
  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'export'});
  assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',effect_possible:true,error:{code:'XSD_SCENARIO_UNCONFIRMED'}});
  assert.equal(ui.links[0].FTargetPort,to);
});

test('inspect_nodes maps unknown native errors and redacts paths and titles in logs', async () => {
  const ui = scenario();
  const {node} = ui.makeNode('schema');
  Object.defineProperty(node.data,'Status',{get(){throw Error('Studio rejected XSD_FAKE_CODE');}});
  const result = await run(ui,'inspect_nodes');
  assert.partialDeepStrictEqual(result,{
    status:'NOT_APPLIED',cleanup_complete:true,
    error:{code:'XSD_SCENARIO_UNCONFIRMED',message:'XSD_SCENARIO_UNCONFIRMED (inspect)'},
  });
  assert.deepEqual(findStudioOp(tool).redactForLog({output:{
    nodes:[{node_id:'schema',label:'Private caption',title:'Private title',path:'sample.xsd'}],
    target_port_tid:'Graph;Private caption;Input_Connection-1',
  }}),{output:{
    nodes:[{node_id:'schema',label:'[redacted]',title:'[redacted]',path:'[redacted]'}],
    target_port_tid:'[redacted]',
  }});
});

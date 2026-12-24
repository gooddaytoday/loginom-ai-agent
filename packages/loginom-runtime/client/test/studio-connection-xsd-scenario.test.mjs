import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const tool = 'dock_connection_xsd_scenario';
const ids = {document_id:'doc-1',workflow_id:'wf-1'};
class InheritedNode {}
class ConnectionReference {}

async function run(fixture, action, args = {}, {budgetMs=3000} = {}) {
  const op = findStudioOp(tool);
  assert.ok(op, 'The XSD scenario tool is available through Dock');
  const operationId = action + '-' + (fixture.sequence = (fixture.sequence ?? 0) + 1);
  fixture.globals.Date = Date;
  const page = {...fixture.page,evaluate:async expression=>{
    fixture.evaluations = (fixture.evaluations ?? 0) + 1;
    const result = await runInNewContext(expression,fixture.globals);
    if (result?.blocked) fixture.paletteBlocks?.push(result.blocked);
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

function scenario(options) {
  const ui = createStudioFixture(options);
  const model = ui.controller.FController, nodes = [], links = [], shapes = new Map();
  const canvas = ui.addElement(ui.document.body,'div',{tid:'MF;TF-1;ModelForm;cmpDiagram'});
  canvas.rect = {x:5,y:5,width:900,height:550};
  let selection = [];
  const graph = {container:canvas,view:{getState:cell=>({shape:{node:shapes.get(cell)}})},
    getSelectionCells:()=>selection,setSelectionCells:cells=>{selection=cells;},
    isCellMovable:()=>true,moveCells:([cell],dx,dy)=>{
      cell.geometry.x+=dx;
      cell.geometry.y+=dy;
    }};
  const diagram = {FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:graph,
    SelectItems:(selectedNodes,selectedLinks)=>{selection=[...selectedNodes,...selectedLinks].map(item=>item.FCell);}};
  model.FDiagram = diagram;
  const draw = (item,tid) => {
    const element = ui.addElement(canvas,'div',{tid});
    element.rect = {x:50+shapes.size*25,y:120,width:20,height:20};
    shapes.set(item.FCell,element);
    return element;
  };
  const makeNode = (id,kind='reference',icon='bg-vendor-icon-xsdfilesconnection')=>{
    const node = {FGuid:id,FCell:{id,geometry:{x:120,y:80,width:40,height:30}},FPorts:[{FCollection:[]}],FIconCls:icon,
      FLabel:{FRawValue:id},data:{Status:2}};
    const element = draw(node,'MF;TF-1;Graph;'+id);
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
    if (kind==='studio-derived') {
      Object.setPrototypeOf(node,InheritedNode.prototype);
      port('Input_Var-0','Variables',0,3);
    }
    if (kind==='reference') Object.setPrototypeOf(node,ConnectionReference.prototype);
    return {node,element,port};
  };
  function button(root,tid,text,click,{disabled=false}={}) {
    const el = ui.addElement(root,'button',{tid,text,ext:{disabled}});
    el.click = click;
    return el;
  }
  function menu(tid, commands) {
    const root = ui.addElement(ui.document.body,'div',{tid,className:'x-menu',ext:{hide:()=>root.remove()}});
    for (const [command,handler] of Object.entries(commands)) {
      const item = button(root,tid+';'+command,command,()=>{root.remove();handler();});
      Object.assign(ui.components.get(item.id),{handler,scope:model});
    }
    return root;
  }
  const mouse = {async click(x,y,options) {
    const el = ui.document.elementFromPoint(x,y);
    if (options?.button==='right') el.contextmenu?.();
    else if (options?.clickCount===2) el.dblclick?.();
    else el.click?.();
  }};
  ui.globals.mx = {Graph:{
    IsInheritanceNode:node=>node instanceof InheritedNode,
    IsConnectionReferenceNode:node=>node instanceof ConnectionReference,
  }};
  ui.globals.bg.TBGModelNodeStatus = {mnsInactive:2,mnsInactiveError:3,mnsActive:4,mnsVendorMalfunction:1};
  ui.page.mouse = mouse;
  ui.page.keyboard = {async press(key) {
    assert.equal(key,'Escape');
    ui.document.querySelectorAll('.x-menu').forEach(element=>element.remove());
  }};
  return {...ui,model,graph,canvas,diagram,nodes,links,shapes,makeNode,button,menu};
}

function palette(ui, resolveCard=record=>record.data.modelNode??{Guid:record.data.connection_id}) {
  const icon = 'bg-vendor-icon-xsdfilesconnection';
  function record(data, children = []) {
    const r = {data:{...data,loaded:true},childNodes:children,isExpanded:()=>r.data.expanded===true,
      expand:()=>{r.data.expanded=true;},collapse:()=>{r.data.expanded=false;}};
    children.forEach(child=>{child.parentNode=r;});
    return r;
  }
  const local = record({text:'Schema',IconCls:icon,connection_id:'11111111-2222-4333-8444-555555555555'});
  const external = record({text:'Schema',IconCls:icon});
  external.data.modelNode = {};
  const current = record({text:'Текущий модуль'},[local]);
  const module = record({text:'Shared module'},[external]);
  const base = record({text:'Base package'},[module]);
  const root = record({text:'Root',expanded:true},[current,base]);
  const treeElement = ui.addElement(ui.document.body,'div',{tid:'MF;TF-1;ModelForm;pnlConnections'});
  treeElement.rect = {x:8,y:265,width:160,height:150};
  let selected = [];
  const rows = new Map();
  for (const [i,r] of [local,external].entries()) {
    const row = ui.addElement(treeElement,'div',{tid:'palette-row-'+i,text:r.data.text});
    row.rect = {x:10,y:280+i*25,width:120,height:20};
    row.click = ()=>{selected = [r];};
    row.contextmenu = ()=>{
      const add = derived=>{
        const {node} = derived?ui.makeNode('derived-'+i,'studio-derived'):ui.makeNode('reference-'+i);
        const parent = {get ParentNode(){return resolveCard(r);}};
        const port = {GetData:()=>({InputLink:{SourcePort:{Parent:parent}}})};
        node[derived?'GetInheritanceInputPort':'GetReferenceInputPort'] = ()=>port;
      };
      ui.menu('mn-3',{
        mniAddConnectionReferenceNode:()=>add(false),
        mniAddConnectionInheritedNode:()=>add(true),
      });
    };
    rows.set(r,row);
  }
  const section = {collapsed:true,expand(){this.collapsed=false;},collapse(){this.collapsed=true;}};
  const layout = {animate:true};
  const accordion = {...section,collapsed:'left',getLayout:()=>layout};
  const other = {collapsed:false,expand(){this.collapsed=false;},collapse(){this.collapsed=true;}};
  ui.model.Items = {pnlConnectionsContainer:section,pnlVendorsAccordeon:accordion,pnlVendorsContainer:other,
    pnlConnections:{el:{dom:treeElement},getStore:()=>({getRoot:()=>root,isLoading:()=>false}),
      getView:()=>({el:{dom:treeElement},getNode:r=>rows.get(r),getRecord:row=>[...rows].find(([,el])=>el===row)?.[0]}),
      getSelectionModel:()=>({getSelection:()=>selected})}};
  const restored = ()=>{
    assert.equal(Boolean(accordion.collapsed),true);
    assert.equal(section.collapsed,true);
    assert.equal(other.collapsed,false);
    assert.ok([current,base,module].every(r=>!r.isExpanded()));
  };
  ui.globals.innerWidth = ui.document.body.rect.width;
  ui.globals.innerHeight = ui.document.body.rect.height;
  return {local,external,current,module,section,other,accordion,layout,rows,restored};
}

for (const action of ['add_reference','add_derived','missing']) test(`collapsed palette disables animation throughout ${action}`,async ()=>{
  const ui = scenario(), {local,current,layout,restored} = palette(ui);
  const tree = ui.model.Items.pnlConnections, view = {...tree.getView(),animate:true};
  tree.getView = ()=>view;
  let filter = 'original', idle;
  ui.model.Items.txtConnectionFilterField = {getValue:()=>filter,setValue:value=>{
    assert.equal(view.animate,false);
    assert.equal(layout.animate,false);
    filter = value;
  }};
  const expand = current.expand;
  current.expand = recursive=>{
    assert.equal(view.animate,false);
    current.data.loading = true;
    idle = ()=>{
      assert.equal(view.animate,false);
      current.data.loading = false;
      expand(recursive);
    };
  };
  tree.ensureVisible = ()=>assert.equal(view.animate,false);
  ui.page.waitForTimeout = async ()=>idle?.();
  const result = await run(ui,action==='missing'?'add_reference':action,
    action==='missing'?{label:'Missing'}:{connection_id:local.data.connection_id});
  if (action==='missing') assert.equal(result.error?.code,'XSD_PALETTE_NOT_FOUND');
  else assert.equal(result.status,'SUCCEEDED',result.error?.code);
  assert.equal(result.cleanup_complete,true);
  assert.equal(view.animate,true);
  assert.equal(layout.animate,true);
  assert.equal(filter,'original');
  restored();
});

test('read-only palette cleanup failure preserves the original refusal and has no effect',async ()=>{
  const ui = scenario({readOnly:true}), {module,layout} = palette(ui);
  const tree = ui.model.Items.pnlConnections, view = {...tree.getView(),animate:true};
  tree.getView = ()=>view;
  module.collapse = ()=>{throw Error('TreeView collapse failed');};
  const expand = module.expand;
  module.expand = recursive=>{
    expand(recursive);
    throw Error('XSD_SCENARIO_UNAVAILABLE');
  };
  const result = await run(ui,'list_palette');
  assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',effect_possible:false,cleanup_complete:false,
    error:{code:'XSD_SCENARIO_UNAVAILABLE'}});
  assert.equal(view.animate,true);
});

for (const [action,kind] of [['add_derived','reference'],['add_reference','xml']]) {
  test(`${action} refuses a newly added XSD node of the wrong native type`,async ()=>{
    const ui = scenario(), {local,restored} = palette(ui);
    const make = ui.makeNode;
    ui.makeNode = id=>make(id,kind);
    const result = await run(ui,action,{connection_id:local.data.connection_id});
    assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',error:{code:'XSD_SCENARIO_UNCONFIRMED'}});
    restored();
  });
}

test('palette restores an animated tree and reopens the original accordion section once',async ()=>{
  const ui = scenario(), {current,section,other,restored} = palette(ui);
  const tree = ui.model.Items.pnlConnections, view = {...tree.getView(),animate:true};
  tree.getView = ()=>view;
  const collapse = current.collapse;
  current.collapse = recursive=>{
    assert.equal(view.animate,false);
    collapse(recursive);
  };
  const collapseSection = section.collapse.bind(section);
  let reopening = false;
  section.collapse = ()=>{
    assert.equal(reopening,false,'the accordion already owns the collapse');
    collapseSection();
  };
  section.expand = ()=>{section.collapsed=false;other.collapsed=true;};
  other.expand = ()=>{
    reopening = true;
    other.collapsed = false;
    // ExtJS may update the collapsed flag after the expand command returns.
  };
  ui.page.waitForTimeout = async ()=>{if (reopening) collapseSection();};

  assert.equal((await run(ui,'list_palette')).status,'SUCCEEDED');
  assert.equal(view.animate,true);
  restored();
});

test('palette restores animation even when a branch collapse throws',async ()=>{
  const ui = scenario(), {module,layout} = palette(ui);
  const tree = ui.model.Items.pnlConnections, view = {...tree.getView(),animate:true};
  tree.getView = ()=>view;
  const duringCollapse = [];
  module.collapse = ()=>{
    duringCollapse.push([view.animate,layout.animate]);
    throw Error('TreeView collapse failed');
  };
  const result = await run(ui,'list_palette');
  assert.equal(result.status,'AMBIGUOUS');
  assert.deepEqual(duringCollapse,[[false,false],[false,false]]);
  assert.equal(view.animate,true);
  assert.equal(layout.animate,true);
});

test('palette lists and adds a reference after ExtJS opens the accordion and then the section',async ()=>{
  const ui = scenario(), {local,accordion,section,other,rows} = palette(ui);
  const {pnlConnections:tree} = ui.model.Items;
  const viewport = tree.getView().el.dom;
  viewport.rect.height = ui.globals.innerHeight - viewport.rect.y + 1;
  const label = local.data.text = 'QA XSD first';
  const connection_id = local.data.connection_id;
  const row = rows.get(local), expandedY = {viewport:viewport.rect.y,row:row.rect.y};
  let openingAccordion = 0, openingSection = 0;
  let mask;
  ui.paletteBlocks = [];
  const sectionExpandCalls = [];
  function collapseSection() {
    section.collapsed = 'top';
    viewport.rect.y = 1134;
    row.rect.y = 1157;
  }
  collapseSection();
  accordion.expand = ()=>{
    openingAccordion = 3;
    mask = ui.addElement(ui.document.body,'div',{className:'x-mask'});
  };
  accordion.collapse = ()=>{accordion.collapsed = 'left';};
  accordion.el = {getActiveAnimation:()=>openingAccordion || null};
  section.expand = animate=>{
    sectionExpandCalls.push([accordion.collapsed,openingAccordion,animate]);
    // ExtJS ignores a child expand while the parent is collapsed.
    if (accordion.collapsed===false) openingSection = 2;
  };
  other.expand = ()=>{
    other.collapsed = false;
    collapseSection();
  };
  ui.page.waitForTimeout = async ()=>{
    mask.remove();
    if (openingAccordion && --openingAccordion===1) accordion.collapsed = false;
    if (openingSection && --openingSection===0) {
      section.collapsed = false;
      other.collapsed = 'top';
      viewport.rect.y = expandedY.viewport;
      row.rect.y = expandedY.row;
    }
  };
  function assertRestored() {
    assert.equal(accordion.collapsed,'left');
    assert.equal(section.collapsed,'top');
    assert.equal(other.collapsed,false);
    assert.equal(viewport.rect.y,1134);
  }

  const listed = await run(ui,'list_palette');
  assert.partialDeepStrictEqual(listed,{
    status:'SUCCEEDED',effect_possible:false,cleanup_complete:true,output:{package_saved:false},
  });
  assert.deepEqual(listed.output.connections.find(row=>row.label===label),
    {label,scope:'current_module',connection_id});
  assert.deepEqual(ui.paletteBlocks,['clear','animation','animation','section_collapsed','section_collapsed']);
  assertRestored();

  const reference = await run(ui,'add_reference',{label});
  assert.equal(reference.status,'SUCCEEDED',JSON.stringify(reference.error));
  assert.partialDeepStrictEqual(reference,{cleanup_complete:true,output:{
    node_id:'reference-0',node_kind:'reference',port:'Output_Connection-0',package_saved:false,
  }});
  const port = ui.nodes[0].GetReferenceInputPort().GetData();
  assert.equal(port.InputLink.SourcePort.Parent.ParentNode.Guid,connection_id);
  assertRestored();
  assert.deepEqual(sectionExpandCalls,[[false,0,false],[false,0,false]]);
});

for (const accordionClosed of [false,true]) test(
  `palette waits for ExtJS transitions between A1 and A2 (${accordionClosed?'closed':'open'} accordion)`,
  async ()=>{
    const ui = scenario(), {local,accordion,section,other} = palette(ui);
    const connection_id = local.data.connection_id;
    const expandCalls = [];
    let collapseTicks = 0;
    accordion.collapsed = accordionClosed?'left':false;
    accordion.expand = animate=>{
      expandCalls.push(['accordion',section.isCollapsingOrExpanding,animate]);
      accordion.collapsed = false;
      return accordion;
    };
    accordion.collapse = ()=>{accordion.collapsed = 'left';};
    section.collapsed = 'top';
    section.el = {getActiveAnimation:()=>null};
    section.isCollapsingOrExpanding = 0;
    section.expand = animate=>{
      expandCalls.push(['section',section.isCollapsingOrExpanding,animate]);
      if (!section.isCollapsingOrExpanding && accordion.collapsed===false) {
        section.collapsed = false;
        other.collapsed = 'top';
      }
      return section;
    };
    section.collapse = ()=>{
      section.collapsed = 'top';
      section.isCollapsingOrExpanding = 1;
      collapseTicks = 3;
    };
    other.expand = ()=>{
      other.collapsed = false;
      section.collapse();
    };
    ui.page.waitForTimeout = async ()=>{
      if (collapseTicks && --collapseTicks===0) section.isCollapsingOrExpanding = 0;
    };
    const expectedExpands = accordionClosed?[['accordion',0,false],['section',0,false]]:[['section',0,false]];
    function assertRestored() {
      assert.equal(section.isCollapsingOrExpanding,0,'cleanup must wait for the collapse transition');
      assert.equal(section.collapsed,'top');
      assert.equal(accordion.collapsed,accordionClosed?'left':false);
      assert.equal(other.collapsed,false);
      assert.deepEqual(expandCalls,expectedExpands);
    }

    const listed = await run(ui,'list_palette');
    assert.partialDeepStrictEqual(listed,{
      status:'SUCCEEDED',effect_possible:false,cleanup_complete:true,output:{package_saved:false},
    });
    assert.deepEqual(listed.output.connections.find(row=>row.connection_id===connection_id),
      {label:local.data.text,scope:'current_module',connection_id});
    assertRestored();

    // A user can also start a collapse immediately before the next Dock call.
    section.collapse();
    expandCalls.length = 0;
    ui.paletteBlocks = [];
    const reference = await run(ui,'add_reference',{connection_id});
    assert.partialDeepStrictEqual(reference,{status:'SUCCEEDED',cleanup_complete:true,output:{
      node_id:'reference-0',node_kind:'reference',port:'Output_Connection-0',package_saved:false,
    }},JSON.stringify(reference.error));
    assert.deepEqual(ui.paletteBlocks.slice(0,3),['animation','animation','animation']);
    const port = ui.nodes[0].GetReferenceInputPort().GetData();
    assert.equal(port.InputLink.SourcePort.Parent.ParentNode.Guid,connection_id);
    assertRestored();
  },
);

for (const stage of ['palette_tree','palette_store']) test(`palette listing reports a timeout at ${stage}`,async ()=>{
  const ui = scenario(), {restored} = palette(ui);
  const tree = ui.model.Items.pnlConnections;
  if (stage==='palette_tree') tree.el.dom.style.display = 'none';
  if (stage==='palette_store') tree.getStore().getRoot().data.loaded = false;

  const result = await run(ui,'list_palette');
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
    output:{package_saved:false},error:{code:'XSD_SCENARIO_UNCONFIRMED',
      message:`XSD_SCENARIO_UNCONFIRMED (${stage})`}});
  restored();
});

for (const stage of ['palette_row','viewport','hit_point','palette_menu'])
  test(`palette reports a refusal at ${stage}`,async ()=>{
    const ui = scenario(), {local,rows,restored} = palette(ui);
    const tree = ui.model.Items.pnlConnections, view = tree.getView(), row = rows.get(local);
    if (stage==='palette_row') tree.getView = ()=>({...view,getNode:()=>null});
    if (stage==='viewport') {
      view.el.dom.rect.y = ui.globals.innerHeight - 50;
      row.rect.y = ui.globals.innerHeight - 15;
    }
    if (stage==='hit_point') ui.addElement(ui.document.body,'div').rect = {...row.rect};
    if (stage==='palette_menu') row.contextmenu = ()=>{};
    const click = ui.page.mouse.click;
    let clicks = 0;
    ui.page.mouse.click = async (...args)=>{
      clicks++;
      await click(...args);
    };

    const result = await run(ui,'add_reference',{connection_id:local.data.connection_id});
    assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
      output:{package_saved:false},error:{code:'XSD_SCENARIO_UNCONFIRMED',
        message:`XSD_SCENARIO_UNCONFIRMED (${stage})`}});
    assert.equal(clicks,stage==='palette_menu'?2:0);
    assert.equal(ui.nodes.length,0);
    restored();
  });

test('palette waits for animation, a visible hit, and two stable coordinates before clicking',async ()=>{
  const ui = scenario(), {local,accordion,section,rows} = palette(ui);
  const row = rows.get(local);
  const obstruction = ui.addElement(ui.document.body,'div');
  row.rect.y = 420;
  accordion.collapsed = false;
  let mask;
  let polls = 0, scrolls = 0;
  ui.paletteBlocks = [];
  ui.model.Items.pnlConnections.ensureVisible = ()=>{
    mask = ui.addElement(ui.document.body,'div',{className:'x-mask'});
    accordion.collapsed = 'left';
    section.collapsed = 'top';
  };
  section.el = {getActiveAnimation:()=>null};
  row.scrollIntoView = ({block})=>{assert.equal(block,'nearest');scrolls++;};
  ui.page.waitForTimeout = async ()=>{
    switch (++polls) {
      case 1:
        mask.remove();
        break;
      case 2:
        accordion.collapsed = false;
        break;
      case 3:
        section.collapsed = false;
        section.isCollapsingOrExpanding = 1;
        break;
      case 4:
        section.isCollapsingOrExpanding = 0;
        break;
      case 5:
        row.rect.y = 330;
        obstruction.rect = {...row.rect};
        break;
      case 6:
        obstruction.remove();
        break;
      case 7:
        row.rect.y = 352;
        break;
    }
  };
  const clicks = [];
  const click = ui.page.mouse.click;
  ui.page.mouse.click = async (x,y,options)=>{
    clicks.push({x,y,polls,button:options?.button});
    await click(x,y,options);
  };
  const result = await run(ui,'add_reference',{connection_id:local.data.connection_id});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.ok(scrolls>0);
  assert.deepEqual(ui.paletteBlocks,[
    'clear','accordion_collapsed','section_collapsed','animation','viewport','hit_point',
    'point_unstable','point_unstable','point_unstable',
  ]);
  assert.deepEqual(clicks,[{x:70,y:362,polls:8,button:undefined},{x:70,y:362,polls:9,button:'right'}]);
});

for (const action of ['add_reference','add_derived']) test(`palette confirms the source card for ${action}`,async ()=>{
  let source;
  const ui = scenario(), {external} = palette(ui,()=>source);
  const guid = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  delete external.data.modelNode;
  external.data.remoteNode = {Guid:guid};
  ui.page.waitForTimeout = async ()=>{if (ui.nodes.length && !source) source={Guid:'{'+guid.toUpperCase()+'}'};};
  const args = {connection_id:guid};
  const accepted = await run(ui,action,args);
  assert.equal(accepted.status,'SUCCEEDED');
  source = {Guid:'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee'};
  const rejected = await run(ui,action,args);
  assert.partialDeepStrictEqual(rejected,{status:'AMBIGUOUS',cleanup_complete:true,
    error:{code:'XSD_SCENARIO_UNCONFIRMED'}});
});

for (const shadow of [true,false]) test(`palette ${shadow?'deduplicates the current module shadow':'keeps a different GUID with the same label'}`,async ()=>{
  const ui = scenario(), {local,external,restored} = palette(ui);
  const localId = local.data.connection_id, externalId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  delete local.data.connection_id;
  local.data.modelNode = {Guid:Promise.resolve(localId)};
  external.data.modelNode = {Guid:Promise.resolve(shadow?localId:externalId)};

  const listed = await run(ui,'list_palette');
  const expected = [{label:'Schema',scope:'current_module',connection_id:localId}];
  if (!shadow) expected.push({label:'Schema',scope:'external_package',connection_id:externalId,
    package_name:'Base package',module_name:'Shared module'});
  assert.deepEqual(listed.output.connections,expected);
  const reference = await run(ui,'add_reference',{label:'Schema'});
  if (shadow) {
    assert.equal(reference.status,'SUCCEEDED');
    assert.equal(reference.output.node_id,'reference-0');
    const derived = await run(ui,'add_derived',{connection_id:localId});
    assert.equal(derived.status,'SUCCEEDED');
    assert.equal(derived.output.node_id,'derived-0');
    assert.equal(derived.output.has_control_variables_port,true);
  } else {
    assert.equal(reference.status,'NOT_APPLIED');
    assert.equal(reference.error.code,'XSD_PALETTE_AMBIGUOUS');
    assert.equal(ui.nodes.length,0);
  }
  restored();
});

test('palette lists current and external XSD cards and restores its original expansion',async ()=>{
  const ui = scenario({readOnly:true}), {restored} = palette(ui);
  const result = await run(ui,'list_palette');
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(result.output.connections,[
    {label:'Schema',scope:'current_module',connection_id:'11111111-2222-4333-8444-555555555555'},
    {label:'Schema',scope:'external_package',package_name:'Base package',module_name:'Shared module'},
  ]);
  restored();
});

test('palette reads the external connection GUID from remoteNode without modelNode',async ()=>{
  const ui = scenario({readOnly:true}), {external} = palette(ui);
  const connection_id = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
  delete external.data.modelNode;
  external.data.remoteNode = {Guid:Promise.resolve(connection_id)};

  const result = await run(ui,'list_palette');

  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(result.output.connections.find(row=>row.scope==='external_package'),{
    label:'Schema',scope:'external_package',connection_id,package_name:'Base package',module_name:'Shared module',
  });
});

test('palette selects by ID or package and refuses ambiguous captions',async ()=>{
  const ui = scenario(), {local,restored} = palette(ui);
  ui.controller.Node.data.node = {ParentNode:{ParentNode:ui.workflow}};
  assert.equal((await run(ui,'add_reference',{label:'Schema'})).error?.code,'XSD_PALETTE_AMBIGUOUS');
  assert.equal((await run(ui,'add_derived',{label:'Missing'})).error?.code,'XSD_PALETTE_NOT_FOUND');
  restored();
  const reference = await run(ui,'add_reference',{connection_id:local.data.connection_id});
  assert.equal(reference.status,'SUCCEEDED');
  assert.partialDeepStrictEqual(reference.output,{node_id:'reference-0',node_kind:'reference',port:'Output_Connection-0'});
  const derived = await run(ui,'add_derived',{label:'Schema',package_name:'Base package',module_name:'Shared module'});
  assert.equal(derived.status,'SUCCEEDED');
  assert.partialDeepStrictEqual(derived.output,{node_id:'derived-1',node_kind:'derived',has_control_variables_port:true});
  assert.equal(ui.nodes[0].FCell.geometry.x,120);
  assert.ok(ui.nodes[1].FCell.geometry.x>160);
  restored();
});

for (const {start,obstacle,expected} of [
  {start:{x:120,y:0},expected:{x:192,y:64}},
  {start:{x:0,y:80},obstacle:{x:9999,y:80},expected:{x:64,y:144}},
  {start:{x:0,y:0},obstacle:{x:9999,y:9999}},
]) test(`palette relocates an overlapping node from (${start.x}, ${start.y}) within the placement bounds`,async ()=>{
  const ui = scenario(), {local,restored} = palette(ui);
  const existing = ui.makeNode('existing').node;
  Object.assign(existing.FCell.geometry,start);
  if (obstacle) Object.assign(ui.makeNode('obstacle').node.FCell.geometry,obstacle);
  const makeNode = ui.makeNode;
  ui.makeNode = (...args)=>{
    const added = makeNode(...args);
    Object.assign(added.node.FCell.geometry,start);
    return added;
  };
  const result = await run(ui,'add_reference',{connection_id:local.data.connection_id});
  const geometry = ui.nodes.at(-1).FCell.geometry;
  assert.partialDeepStrictEqual(geometry,expected??start);
  assert.partialDeepStrictEqual(existing.FCell.geometry,start);
  if (expected) assert.equal(result.status,'SUCCEEDED');
  else {
    assert.equal(result.status,'AMBIGUOUS');
    assert.equal(result.error.code,'XSD_SCENARIO_UNCONFIRMED');
  }
  restored();
});

function connect(ui,from,to) {
  const edge = {FGuid:'edge-'+from.FGuid+'-'+to.FGuid,FCell:{edge:true},FSourcePort:from,FTargetPort:to};
  ui.links.push(edge);
  return edge;
}

function showConfirmation(ui,message,title,onYes,{tid='msgbox-1',caption='Да',fault,onClose}={}) {
  const prior = ui.globals.Ext.Msg?.cfg;
  const root = ui.addElement(ui.document.body,'div',{className:'x-window x-message-box',ext:{}});
  const mask = ui.addElement(ui.document.body,'div',{className:'x-mask'});
  const cmp = ui.components.get(root.id), manager = ui.globals.Ext.WindowManager;
  const body = ui.addElement(root,'div',{tid:tid+';cnt;cnt;cmp',
    text:fault==='question'?message+' другое':message,ext:{}});
  const finish = answer=>{
    onClose?.(answer);
    root.remove();
    mask.remove();
    manager.front = manager.mask = null;
    if (answer==='yes') onYes();
  };
  const yes = ui.button(root,tid+';tlb;'+(fault==='id'?'no':'yes'),fault==='button'?'OK':caption,()=>finish('yes'));
  const no = ui.button(root,tid+';tlb;no','Нет',()=>finish('no'));
  Object.assign(cmp,{YESNO:6,title,cfg:fault==='stale'?prior:{title:fault==='title'?'Другое окно':title,
    buttons:fault==='cfg'?4:6},msg:ui.components.get(body.id),
    msgButtons:{yes:ui.components.get(yes.id),no:ui.components.get(no.id)}});
  ui.globals.Ext.Msg = cmp;
  manager.front = cmp;
  manager.mask = {dom:mask};
  if (fault==='mask') ui.addElement(ui.document.body,'div',{className:'x-mask-msg'});
  if (fault==='extra-backdrop') ui.addElement(ui.document.body,'div',{className:'x-mask'});
  if (fault==='detached') {
    yes.remove();
    ui.document.body.appendChild(yes);
  }
}

function wireUi(ui, dialogTid='msgbox-9', confirmation={}) {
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
  Object.assign(ui.page.mouse,{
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
  });
  const escape = ui.page.keyboard.press;
  ui.page.keyboard.press = async key=>{
    if (ui.graph.isMouseDown) handler.marker.validState = null;
    await escape(key);
  };
  const modelForm = ui.addElement(ui.document.body,'div',{tid:'MF;TF-1;ModelForm'});
  ui.canvas.remove();
  modelForm.appendChild(ui.canvas);
  ui.model.FView = {el:{dom:modelForm}};
  const diagramBlock = ()=>modelForm.classList.add('bg-mask-message');
  const unblock = ()=>modelForm.classList.remove('bg-mask-message');
  const dialog = ui.button(ui.document.body,'MF;TF-1;ModelForm;btnRemoveSelected','Удалить',()=>{
    const [cell] = ui.graph.getSelectionCells();
    assert.equal(ui.graph.getSelectionCells().length,1);
    const message = cell.edge?'Удалить выделенную связь?':'Удалить выделенный узел?';
    diagramBlock();
    showConfirmation(ui,message,'Loginom '+ui.globals.bg.app.Version,()=>{
      const node = ui.nodes.find(node=>node.FCell===cell);
      for (const edge of [...ui.links]) if (edge.FCell===cell || edge.FSourcePort.parent===node || edge.FTargetPort.parent===node)
        ui.links.splice(ui.links.indexOf(edge),1);
      if (node) ui.nodes.splice(ui.nodes.indexOf(node),1);
    },{tid:dialogTid,caption:'Удалить',fault:confirmation.fault,onClose:answer=>{
      unblock();
      confirmation.onClose?.(answer);
    }});
  });
  dialog.rect = {x:940,y:80,width:90,height:25};
  return {handler,validate,moves,presses,releases};
}

for (const mode of ['stationary','shifted','shifted without a marker','stationary under the drag icon',
  'shifted under the drag icon']) test(`link_xsd waits for the exact marker on a ${mode} target`,async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), {handler,validate,moves,presses,releases} = wireUi(ui);
  const {node} = ui.makeNode('schema');
  const from = node.FPorts[0].FCollection[0];
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const center = port=>{
    const {x,y,width,height} = ui.shapes.get(port.FCell).rect;
    return {x:x+width/2,y:y+height/2};
  };
  const start = center(from), original = center(to);
  const shifted = mode.startsWith('shifted'), missingMarker = mode==='shifted without a marker';
  if (mode.endsWith('drag icon')) {
    const icon = ui.addElement(ui.canvas,'div',{});
    icon.rect = {x:0,y:0,width:0,height:0};
    handler.selectedIcon = {node:icon};
    const hit = ui.document.elementFromPoint.bind(ui.document);
    ui.document.elementFromPoint = (x,y)=>{
      const current = center(to);
      return ui.graph.isMouseDown && x===current.x && y===current.y ? icon : hit(x,y);
    };
  }
  ui.validateConnection = ()=>{};
  let polls = 0;
  ui.page.waitForTimeout = async wait=>{
    if (!ui.graph.isMouseDown) return;
    assert.equal(releases.length,0);
    if (++polls===2) {
      validate(from,to);
      if (shifted) ui.shapes.get(to.FCell).rect.x+=24;
      handler.marker.validState = shifted?null:{cell:from.FCell};
    } else if (polls>2 && !missingMarker) {
      const {x,y} = center(to);
      if (moves.at(-1).x===x && moves.at(-1).y===y) handler.marker.validState = {cell:to.FCell};
    }
    t.mock.timers.tick(wait);
  };
  const linked = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'});
  assert.equal(linked.status,missingMarker?'NOT_APPLIED':'SUCCEEDED',JSON.stringify({linked,polls,moves,pressed:presses.length,released:releases.length}));
  assert.deepEqual(presses,[from]);
  const initialMoves = [start,original,...(shifted?[center(to)]:[])];
  assert.deepEqual(missingMarker?moves.slice(0,initialMoves.length):moves,initialMoves);
  if (missingMarker) {
    assert.deepEqual(releases.map(release=>release.port),[to]);
    assert.deepEqual(ui.links,[]);
    assert.equal(linked.error.code,'XSD_SCENARIO_UNCONFIRMED');
    assert.equal(linked.effect_possible,false);
    assert.equal(linked.cleanup_complete,true);
    return;
  }
  assert.deepEqual(releases,[{port:to,validation:true,marker:{cell:to.FCell}}]);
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

  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',error:{code:'XSD_SCENARIO_UNCONFIRMED'},
    cleanup_complete:true,effect_possible:false});
  assert.equal(rehoverTimes.length,3);
  assert.ok(rehoverTimes.slice(1).every((time,i)=>time-rehoverTimes[i]>=250));
  assert.deepEqual(cleanup,['Escape','mouse up','drag idle']);
  assert.deepEqual(releases,[{port:to,validation:true,marker:null}]);
  assert.deepEqual(ui.links,[]);
});

for (const rejection of [true,false]) test(`link_xsd cancels without revisiting the source when validation ${rejection?'rejects':'times out'}`,async ()=>{
  const ui = scenario(), {releases} = wireUi(ui);
  const {node} = ui.makeNode('schema');
  const from = node.FPorts[0].FCollection[0];
  const oldSource = ui.makeNode('previous').node.FPorts[0].FCollection[0];
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  const previous = connect(ui,oldSource,to);
  ui.validateConnection = ()=>{};
  let polls = 0;
  ui.page.waitForTimeout = async wait=>{
    if (!ui.graph.isMouseDown) return;
    assert.equal(releases.length,0);
    if (rejection && ++polls===2) {
      ui.shapes.get(from.FCell).rect.x+=40;
      ui.diagram.FValidatedConnectionsCache.FCache[from.FCell.id] = {[to.FCell.id]:false};
    }
    if (!rejection) await new Promise(resolve=>setTimeout(resolve,wait));
  };
  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml',retarget:true});
  assert.deepEqual(releases.map(release=>release.port),[to]);
  assert.deepEqual(ui.links,[previous]);
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,rejection?'XSD_INCOMPATIBLE_PORT':'XSD_SCENARIO_UNCONFIRMED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
});

for (const fault of ['mouse.down','mouse.move','stuck']) test(`link_xsd releases after ${fault} and verifies idle drag state`,async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), {validate,handler,releases} = wireUi(ui);
  const from = ui.makeNode('schema').node.FPorts[0].FCollection[0];
  const to = ui.makeNode('xml','xml','bg-vendor-icon-importxml').port('Input_Connection-1','XSDConnection',0,6,1);
  ui.validateConnection = ()=>{
    validate(from,to);
    handler.marker.validState = {cell:to.FCell};
  };
  const {down,move,up} = ui.page.mouse;
  ui.page.mouse.down = async ()=>{
    await down();
    if (fault==='mouse.down') throw Error('Lost mouse-down reply');
  };
  ui.page.mouse.move = async (x,y)=>{
    await move(x,y);
    if (fault==='mouse.move' && ui.graph.isMouseDown) throw Error('Lost mouse-move reply');
  };
  ui.page.mouse.up = async ()=>{
    await up();
    if (fault==='stuck') ui.graph.isMouseDown = true;
  };
  ui.page.waitForTimeout = async wait=>t.mock.timers.tick(wait);
  const result = await run(ui,'link_xsd',{source_node_id:'schema',target_node_id:'xml'});
  assert.equal(releases.length,1);
  assert.equal(ui.links.length,fault==='stuck'?1:0);
  assert.partialDeepStrictEqual(result,fault==='stuck'
    ? {status:'AMBIGUOUS',cleanup_complete:false} : {status:'NOT_APPLIED',cleanup_complete:true});
});

test('link_xsd finds the named inputs for all four XML consumers and replaces only the selected edge',async ()=>{
  const ui = scenario();
  wireUi(ui);
  const a = ui.makeNode('schema-a'), b = ui.makeNode('schema-b','derived');
  for (const [label,icon,index] of [
    ['xml-import','bg-vendor-icon-importxml',1],['xml-export','bg-vendor-icon-exportxml',1],
    ['xml-parse','bg-vendor-icon-extractxml',0],['xml-build','bg-vendor-icon-datatoxml',0],
  ]) {
    const target = ui.makeNode(label,'xml',icon);
    if (index) target.port('Input_Connection-0','Connection',0,6);
    target.port('Input_Connection-'+index,'XSDConnection',0,6,index);
    target.port('Input_Data-0','Data',0,1);
    const endpoints = {source_node_id:a.node.FGuid,target_node_id:label};
    const incompatible = await run(ui,'link_xsd',{...endpoints,target_port_tid:'Input_Data-0'});
    assert.equal(incompatible.status,'NOT_APPLIED');
    assert.equal(incompatible.error.code,'XSD_INCOMPATIBLE_PORT');
    const linked = await run(ui,'link_xsd',endpoints);
    assert.equal(linked.status,'SUCCEEDED');
    assert.ok(linked.output.target_port_tid.endsWith(';Input_Connection-'+index));
  }
  const otherEdges = ui.links.filter(link=>link.FTargetPort.parent.FGuid!=='xml-import');
  const endpoints = {source_node_id:b.node.FGuid,target_node_id:'xml-import'};
  assert.equal((await run(ui,'link_xsd',endpoints)).error?.code,'XSD_SCENARIO_UNAVAILABLE');
  const replaced = await run(ui,'link_xsd',{...endpoints,retarget:true});
  assert.equal(replaced.status,'SUCCEEDED');
  assert.equal(replaced.output.retargeted,true);
  assert.equal(ui.links.length,4);
  assert.ok(otherEdges.every(edge=>ui.links.includes(edge)));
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

test('delete_node does not answer a message box outside the numeric msgbox namespace',async ()=>{
  const ui = scenario();
  wireUi(ui,'msgbox-unrelated');
  const {node} = ui.makeNode('schema');
  const result = await run(ui,'delete_node',{node_id:node.FGuid,confirm_delete:true});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'XSD_SCENARIO_UNCONFIRMED');
  assert.ok(ui.nodes.includes(node));
  assert.equal(ui.document.querySelectorAll('.x-message-box').length,1);
});

test('delete_node leaves both buttons untouched when the positive caption is wrong',async ()=>{
  const ui = scenario(), answers = [];
  wireUi(ui,'msgbox-9',{fault:'button',onClose:answer=>answers.push(answer)});
  const {node} = ui.makeNode('schema');
  const result = await run(ui,'delete_node',{node_id:node.FGuid,confirm_delete:true});
  assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',cleanup_complete:false});
  assert.deepEqual(answers,[]);
  assert.ok(ui.nodes.includes(node));
});

test('cold inspection and linking recognize Studio InheritedNode and Input_Var-0',async ()=>{
  const ui = scenario();
  wireUi(ui);
  const {node} = ui.makeNode('derived','studio-derived');
  ui.makeNode('reference');
  const hidden = ui.makeNode('inherited-without-control');
  Object.setPrototypeOf(hidden.node,InheritedNode.prototype);
  const variables = ui.makeNode('package-vars','variables','bg-vendor-icon-modelvariables');
  variables.port('Output_Var-3','PackageVariables',1,3,3);
  const inspection = await run(ui,'inspect_nodes');
  assert.partialDeepStrictEqual(inspection.output.nodes,[
    {node_id:'derived',node_kind:'derived',ports:['Output_Connection-0','ControlVariables']},
    {node_id:'reference',node_kind:'reference',ports:['Output_Connection-0']},
    {node_id:'inherited-without-control',node_kind:'derived',ports:['Output_Connection-0']},
  ]);
  const result = await run(ui,'link_control_variables',{source_node_id:'package-vars',target_node_id:node.FGuid});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.link.target_port,'Input_Var-0');
});

test('ControlVariables can be shown and linked, and exact XSD removals require the selected answer',async ()=>{
  const ui = scenario();
  wireUi(ui);
  const source = ui.makeNode('derived','derived'), neighbor = ui.makeNode('reference');
  const control = source.node.FPorts[0].FCollection[1];
  ui.shapes.get(control.FCell).style.display='none';
  source.element.contextmenu = ()=>{
    ui.diagram.SelectItems([source.node],[]);
    ui.menu('mn-7',{
      mniShowControlVariablesPort:()=>{ui.shapes.get(control.FCell).style.display='block';},
    });
  };
  const variables = ui.makeNode('package-vars','variables','bg-vendor-icon-modelvariables');
  for (let i=0;i<5;i++) variables.port('Output_Var-'+i,i===3?'PackageVariables':'Variables'+i,1,3,i);
  const target = ui.makeNode('xml','xml','bg-vendor-icon-importxml');
  const xsd = target.port('Input_Connection-1','XSDConnection',0,6,1);
  const other = ui.makeNode('other','xml','bg-vendor-icon-extractxml');
  const keeper = connect(ui,neighbor.node.FPorts[0].FCollection[0],other.port('Input_Connection-0','XSDConnection',0,6));
  const outgoing = connect(ui,source.node.FPorts[0].FCollection[0],xsd);
  const names = {source_node_id:'derived',target_node_id:'xml'};
  assert.equal((await run(ui,'link_control_variables',{source_node_id:'package-vars',target_node_id:'derived'})).status,'SUCCEEDED');
  const inspection = await run(ui,'inspect_nodes');
  const [derived] = inspection.output.nodes;
  assert.equal(derived.incoming_control_variables.length,1);
  assert.equal(derived.incoming_control_variables[0].source_port,'Output_Var-3');
  assert.equal(derived.outgoing_xsd.length,1);
  assert.equal((await run(ui,'unlink_xsd',{...names,cancel:true})).output.cancelled,true);
  assert.ok(ui.links.includes(outgoing));
  const unlinked = await run(ui,'unlink_xsd',{...names,confirm:true});
  assert.equal(unlinked.status,'SUCCEEDED');
  assert.equal(unlinked.output.linked,false);
  assert.ok(!ui.links.includes(outgoing));
  assert.equal((await run(ui,'unlink_xsd',{...names,confirm:true})).error?.code,'XSD_LINK_NOT_FOUND');
  connect(ui,source.node.FPorts[0].FCollection[0],xsd);
  const cancelled = await run(ui,'delete_node',{node_id:'derived',cancel:true});
  assert.equal(cancelled.status,'SUCCEEDED');
  assert.equal(cancelled.effect_possible,false);
  assert.equal(ui.links.length,3);
  assert.equal((await run(ui,'delete_node',{node_id:'derived',confirm_delete:true})).output.deleted,true);
  assert.ok(!ui.nodes.includes(source.node));
  assert.deepEqual(ui.links,[keeper]);
  assert.equal((await run(ui,'delete_node',{node_id:'reference',confirm_delete:true})).output.deleted,true);
  assert.equal(ui.links.length,0);
  assert.ok(ui.nodes.includes(other.node) && ui.nodes.includes(target.node));
});

test('showing an already linked control port does not start a second drag',async ()=>{
  const ui = scenario(), {presses} = wireUi(ui);
  const target = ui.makeNode('derived','studio-derived');
  const control = target.node.FPorts[0].FCollection[1];
  ui.shapes.get(control.FCell).style.display='none';
  target.element.contextmenu = ()=>ui.menu('mn-7',{
    mniShowControlVariablesPort:()=>{ui.shapes.get(control.FCell).style.display='block';},
  });
  const source = ui.makeNode('package-vars','variables','bg-vendor-icon-modelvariables');
  const edge = connect(ui,source.port('Output_Var-3','PackageVariables',1,3,3),control);
  const result = await run(ui,'link_control_variables',{source_node_id:'package-vars',target_node_id:'derived'});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.link.link_id,edge.FGuid);
  assert.deepEqual(presses,[]);
  assert.deepEqual(ui.links,[edge]);
});

function wizard(ui, useBase, onExecute, {
  hidePicker=false,draftOnly=false,fileQueue,confirmation,busyStore,onOpen,onDone,modelQueue,onPicker,onView,
}={}) {
  const xsd = ui.makeNode('derived','derived'), {node,element} = xsd;
  const settings = {label_mode:'auto',title:'Derived schema',comment:'',files:[{path:'base.xsd',path_mode:'relative'}]};
  const scenarioTree = {ParentNode:ui.workflow};
  ui.controller.Node.data.node = scenarioTree;
  const ownerTree = {FGuid:node.FGuid,ParentNode:scenarioTree,FModelNode:node.data};
  const wizardTree = {ParentNode:ownerTree};
  const wizardTid = 'MF;TF-1;WizrdMCF';
  let modified = false, base = [{path:'base.xsd',path_mode:'relative'}];
  if (modelQueue) ui.model.GetUserFormView = ()=>ui.model.FView;
  if (modelQueue) ui.model.FView[Symbol('LockQueues')] = {[Symbol('ModelFormQueue')]:modelQueue};
  ui.model.OnResetConfiguration = ()=>{
    if (modelQueue && !modelQueue.IsEmpty) return;
    return Promise.resolve().then(()=>{settings.files=structuredClone(base);});
  };
  ui.model.OnUpdateConfiguration = ()=>{
    if (modelQueue && !modelQueue.IsEmpty) return;
    return Promise.resolve().then(()=>{
      settings.files=structuredClone(base);
      node.FPorts[0].FCollection[0].FStatus=0;
      modified=false;
    });
  };
  const moves = [], ignoredClicks = [];
  let openings = 0;
  function replaceBase(files) {
    base = structuredClone(files);
    modified = true;
  }
  element.contextmenu = ()=>{
    ui.diagram.SelectItems([node],[]);
    const commands = {mniResetConfiguration:ui.model.OnResetConfiguration};
    if (modified) commands.mniUpdateConfiguration=ui.model.OnUpdateConfiguration;
    ui.menu('mn-4',commands);
  };
  function field(root,id,value,onChange) {
    const el = ui.addElement(root,'input',{tid:root.getAttribute('data-tid')+';'+id,ext:{
      getValue:()=>value,setValue:newValue=>{value=newValue;onChange?.(value);},
    }});
    return ui.components.get(el.id);
  }
  function showWizard() {
    const draft = structuredClone(settings);
    const root = ui.addWizard();
    const number = ++openings;
    const leave = ()=>{
      root.remove();
      ui.controller.FController = ui.model;
      ui.controller.Node.data.node = scenarioTree;
    };
    ui.controller.FController = {FModelNode:node.data,FView:{el:{dom:root}},constructor:{name:'WizardModelComponentForm'}};
    ui.controller.Node.data.node = wizardTree;
    field(root,'cbxConnectionTitleMode',draft.label_mode==='auto',value=>{draft.label_mode=value?'auto':'custom';});
    const label = field(root,'fldLabel',draft.title,value=>{draft.title=value;});
    const comment = field(root,'fldDescription',draft.comment,value=>{draft.comment=value;});
    if (draftOnly) comment.disabled = true;
    ui.button(root,wizardTid+';trg_trgReturnDefaultConnectionTitle','Сброс',()=>label.setValue('Derived schema'));
    let selected;
    const columns = [];
    const gridRoot = ui.addElement(root,'div',{tid:wizardTid+';XSDFilesConnectionWizard;grdXsdFiles'});
    let rows = [];
    const store = {
      getData:()=>({items:rows}),getCount:()=>rows.length,getTotalCount:()=>rows.length,isLoaded:()=>true,
    };
    const sel = {select:row=>{selected=row;},getSelection:()=>[selected]};
    const grid = ui.addElement(gridRoot,'div',{tid:gridRoot.getAttribute('data-tid')+';tbl',ext:{
      getStore:()=>store,getColumnManager:()=>({getColumns:()=>columns}),getSelectionModel:()=>sel,
      getView:()=>({getNode:row=>row.el,getRecord:el=>rows.find(row=>row.el===el),
        getCell:(row,column)=>column.itemId==='colRemoveFile'?row.removeCell:null}),
    }});
    if (busyStore) {
      if (busyStore.source) ui.globals.bg.ext = {GetStoreSource:()=>({updating:busyStore.updating})};
      else Object.defineProperty(store,'updating',{get:()=>busyStore.updating});
    }
    if (fileQueue) ui.components.get(grid.id).ownerCt = {[Symbol('LockQueue')]:fileQueue};
    root.rect = gridRoot.rect = grid.rect = {x:400,y:50,width:300,height:230};
    const head = ui.addElement(grid,'div',{tid:gridRoot.getAttribute('data-tid')+';colFileName',text:'Имя файла',
      className:useBase?'bg-gridheader-icon bg-usebasefilestorage-before':''});
    columns.push({itemId:'colFileName',text:'Имя файла',dataIndex:'FileName',el:{dom:head}});
    columns.push({itemId:'colRemoveFile'});
    ui.page.mouse.move = async (x,y)=>{
      const hit = ui.document.elementFromPoint(x,y);
      for (const row of rows) row.removeIcon.style.visibility = row.el.contains(hit)?'visible':'hidden';
    };
    function renderRow(row, index, y) {
      const el = ui.addElement(grid,'div',{tid:'row-'+index});
      el.rect = {x:415,y,width:270,height:24};
      const removeCell = ui.addElement(el,'td');
      removeCell.rect = {x:660,y,width:25,height:24};
      const removeIcon = ui.button(removeCell,null,'Удалить',()=>{draft.files.splice(index,1);sync();});
      removeIcon.rect = removeCell.rect;
      removeIcon.className = 'x-action-col-icon bg-hidable-gridicon';
      removeIcon.style.visibility = 'hidden';
      el.scrollIntoView = ()=>{
        const bottom = grid.rect.y + grid.rect.height;
        if (y + el.rect.height <= bottom) return;
        el.remove();
        renderRow(row,index,bottom-el.rect.height);
      };
      Object.assign(row,{el,removeCell,removeIcon});
    }
    function sync() {
      for (const row of rows) row.el.remove();
      rows = draft.files.map(({path,path_mode},index)=>{
        const row = {data:{FileName:path,PathKind:path_mode==='absolute'?0:1}};
        renderRow(row,index,75+index*26);
        return row;
      });
    }
    const picker = index=>{
      const dialog = ui.addElement(ui.document.body,'div',{tid:'OpenDialogForm',className:'x-window',
        ext:{isVisible:()=>dialog.style.display!=='none'}});
      const manager = ui.globals.Ext.WindowManager;
      if (fileQueue) manager.front = ui.components.get(dialog.id);
      const saved = index===undefined?null:draft.files[index];
      const pathKind = field(dialog,'cbbPathKind',draftOnly || saved?.path_mode==='absolute'?0:1);
      const filename = field(dialog,'edtFileName',saved?.path??'');
      if (draftOnly) {
        pathKind.disabled = true;
        if (saved) filename.disabled = true;
      }
      field(dialog,'cbxFileType','xsd');
      const closePicker = ()=>{if (hidePicker) dialog.style.display='none'; else dialog.remove();};
      ui.button(dialog,'OpenDialogForm;btnOpen','Открыть',()=>{
        const value = {path:filename.getValue(),path_mode:Number(pathKind.getValue())===0?'absolute':'relative'};
        if (index===undefined) draft.files.push(value);
        else draft.files[index]=value;
        closePicker();
        sync();
        if (fileQueue) {
          fileQueue.IsEmpty = false;
          if (!hidePicker) manager.front = null;
        }
      });
      ui.button(dialog,'OpenDialogForm;btnCancel','Отмена',closePicker);
      onPicker?.(dialog,closePicker);
    };
    const set = (id,text,handler)=>ui.button(root,wizardTid+';'+id,text,()=>{
      if (fileQueue && ['btnAdd','btnEdit','btnUp','btnDown','btnDone','btnClose'].includes(id)
        && (!fileQueue.IsEmpty || ui.globals.Ext.WindowManager.getActive())) {
        ignoredClicks.push(id);
        return;
      }
      handler();
    });
    set('btnAdd','Добавить',()=>picker());
    set('btnEdit','Изменить',()=>picker(rows.indexOf(selected)));
    for (const [command,delta] of [['btnUp',-1],['btnDown',1]])
      set(command,command,()=>{
        const i = rows.indexOf(selected);
        moves.push(command);
        [draft.files[i],draft.files[i+delta]]=[draft.files[i+delta],draft.files[i]];
        sync();
      });
    set('btnDone','Готово',()=>{
      Object.assign(settings,draft);
      if (onDone) return onDone(settings,leave);
      leave();
    });
    set('btnExecute','Выполнить',()=>{
      Object.assign(settings,draft);
      if (onExecute) return onExecute(node,leave);
      node.data.Status=ui.globals.bg.TBGModelNodeStatus.mnsActive;
      node.FPorts[0].FCollection[0].FStatus=1;
      leave();
    });
    const showViews = ()=>{
      leave();
      const views = ui.addElement(ui.document.body,'div',{tid:'MF;TF-1;ViewsForm'});
      ui.controller.FController = {FModelNode:node.data,FView:{el:{dom:views}},constructor:{name:'ViewsForm'}};
      ui.controller.Node.data.node = {ParentNode:ownerTree};
      const crumb = ui.button(ui.document.body,'MF;TF-1;cnrNaviMode;b.s_Сценарий','Сценарий',()=>{
        crumb.remove();views.remove();leave();
      });
      ui.components.get(crumb.id)._node = {data:{node:scenarioTree}};
    };
    set('btnView','Просмотр',()=>onView ? onView(root,showViews) : showViews());
    set('btnClose','Закрыть',()=>{
      if (!confirmation) return leave();
      if (fileQueue) fileQueue.IsEmpty = false;
      root.classList.add('bg-mask-message');
      showConfirmation(ui,'Вы действительно хотите закрыть мастер настройки?','Подтвердить',()=>{
        if (fileQueue) fileQueue.IsEmpty = true;
        leave();
      },confirmation);
    });
    sync();
    if (busyStore?.unloaded) {
      const loaded = rows;
      rows = [];
      const source = {...store,isLoaded:()=>busyStore.loaded===true,getRange:()=>rows};
      Object.assign(store,{isLoaded:()=>false,getRange:()=>rows});
      ui.globals.bg.ext = {GetStoreSource:()=>source};
      busyStore.complete = ()=>{rows=loaded;busyStore.loaded=true;};
    }
    if (busyStore?.updating) {
      const loaded = rows;
      rows = [];
      busyStore.complete = ()=>{rows=loaded;busyStore.updating=false;};
    }
    onOpen?.(number,root);
  }
  ui.globals.bg.app.MapTreeNodeType = {Wizard:10};
  ui.controller.NodeMapping = modelNode=>modelNode===node.data?{MapNode:ownerTree,Node:{data:{node:ownerTree}}}:null;
  ui.controller.SetNode = (record,type)=>{
    assert.equal(record.data.node,ownerTree);
    assert.equal(type,10);
    showWizard();
  };
  return {node,settings,replaceBase,moves,ignoredClicks};
}

for (const mode of ['file_ops','settings.files']) test(`update_node refuses over 400 steps from ${mode}`,async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), {settings,moves} = wizard(ui,false);
  const original = Array.from({length:30},(_,index)=>({path:`schema-${index}.xsd`,path_mode:'relative'}));
  settings.files = original;
  const args = mode==='file_ops'
    ? {file_ops:Array.from({length:14},()=>({op:'move',index:0,to_index:29}))}
    : {settings:{files:original.toReversed()}};
  const result = await run(ui,'update_node',{node_id:'derived',...args});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'XSD_SCENARIO_UNAVAILABLE');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.strictEqual(settings.files,original);
  assert.deepEqual(moves,[]);
  if (mode==='file_ops') assert.equal(ui.evaluations??0,0);
});

for (const [action,state] of [
  ['read_node','mnsActive'],['update_node','mnsActive'],
  ['read_node','mnsVendorMalfunction'],['update_node','mnsVendorMalfunction'],
]) test(`${action} refuses ${state} before SetNode`,async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), {node} = wizard(ui,false);
  ui.page.waitForTimeout = async wait=>t.mock.timers.tick(wait);
  const {TBGModelNodeStatus:statuses} = ui.globals.bg;
  node.data.Status = Promise.resolve(statuses[state]);
  const originalSetNode = ui.controller.SetNode;
  let openings = 0;
  ui.controller.SetNode = (...args)=>{
    openings++;
    return originalSetNode(...args);
  };
  const args = action==='update_node'?{finish:'execute'}:{};
  const result = await run(ui,action,{node_id:'derived',...args});
  assert.equal(openings,0);
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
    error:{code:'XSD_SCENARIO_UNAVAILABLE'}});
});

test('read_node waits for a transient NodeMapping mask before opening the wizard once',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario();
  wizard(ui,false);
  const map = ui.controller.NodeMapping, setNode = ui.controller.SetNode;
  let mask, polls = 0, openings = 0;
  ui.controller.NodeMapping = data=>{
    if (!mask) mask = ui.addElement(ui.document.body,'div',{className:'x-mask'});
    return map(data);
  };
  ui.page.waitForTimeout = async wait=>{
    if (++polls===2) mask.remove();
    t.mock.timers.tick(wait);
  };
  ui.controller.SetNode = (...args)=>{
    assert.equal(mask.isConnected,false);
    openings++;
    return setNode(...args);
  };

  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.package_saved,false);
  assert.equal(openings,1);
});

test('read_node times out before SetNode when the NodeMapping mask persists',{timeout:1000},async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario();
  wizard(ui,false);
  const map = ui.controller.NodeMapping;
  let mask, polls = 0, openings = 0;
  ui.controller.NodeMapping = data=>{
    mask ??= ui.addElement(ui.document.body,'div',{className:'x-mask'});
    return map(data);
  };
  ui.page.waitForTimeout = async wait=>{
    polls++;
    t.mock.timers.tick(wait);
  };
  ui.controller.SetNode = ()=>{openings++;};

  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.ok(polls>1);
  assert.equal(openings,0);
  assert.equal(mask.isConnected,true);
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
    error:{code:'XSD_SCENARIO_UNAVAILABLE'}});
});

test('WizrdMCF ignores hidden file pickers when adding and editing again',async ()=>{
  const ui = scenario(), {settings} = wizard(ui,false,undefined,{hidePicker:true});
  const result = await run(ui,'update_node',{node_id:'derived',file_ops:[
    {op:'add',path:'add.xsd',path_mode:'relative'},
    {op:'edit',index:0,path:'edited.xsd',path_mode:'relative'},
  ]});
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(settings.files,[
    {path:'edited.xsd',path_mode:'relative'},{path:'add.xsd',path_mode:'relative'},
  ]);
  assert.equal(ui.document.querySelectorAll('[data-tid="OpenDialogForm"]').filter(el=>el.style.display==='none').length,2);
});

test('WizrdMCF waits for the file queue and hidden picker between two edits and before Done',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), fileQueue = {IsEmpty:true};
  const {settings,ignoredClicks} = wizard(ui,false,undefined,{fileQueue,hidePicker:true});
  const manager = ui.globals.Ext.WindowManager;
  ui.page.waitForTimeout = async wait=>{
    if (!fileQueue.IsEmpty) fileQueue.IsEmpty = true;
    else if (manager.getActive()?.isVisible()===false) manager.front = null;
    t.mock.timers.tick(wait);
  };
  const additions = ['first.xsd','second.xsd'].map(path=>({path,path_mode:'relative'}));
  const expected = [...settings.files,...additions];
  const result = await run(ui,'update_node',{node_id:'derived',
    file_ops:additions.map(file=>({op:'add',...file}))});
  assert.deepEqual(ignoredClicks,[]);
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(result.output.settings.files,expected);
  assert.deepEqual(settings.files,expected);
});

test('WizrdMCF leaves a busy draft open when the file queue never releases',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), fileQueue = {IsEmpty:true};
  const {settings,ignoredClicks} = wizard(ui,false,undefined,{fileQueue});
  ui.page.waitForTimeout = async wait=>t.mock.timers.tick(wait);
  const original = settings.files;
  const result = await run(ui,'update_node',{node_id:'derived',
    file_ops:[{op:'add',path:'pending.xsd',path_mode:'relative'}]});
  assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',cleanup_complete:false});
  assert.deepEqual(ignoredClicks,[]);
  assert.strictEqual(settings.files,original);
  assert.equal(fileQueue.IsEmpty,false);
  assert.equal(ui.document.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF"]').length,1);
});

test('read_node confirms an untagged Ext.Msg while the close holds the wizard queue',async ()=>{
  const ui = scenario(), fileQueue = {IsEmpty:true}, answers = [];
  wizard(ui,false,undefined,{fileQueue,confirmation:{onClose:answer=>{
    assert.equal(fileQueue.IsEmpty,false);
    answers.push(answer);
  }}});
  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.partialDeepStrictEqual(result,{status:'SUCCEEDED',cleanup_complete:true,effect_possible:false});
  assert.deepEqual(answers,['yes']);
  assert.equal(ui.controller.FController,ui.model);
});

for (const fault of ['stale','cfg','question','title','button','mask','extra-backdrop','id','detached']) {
  test(`read_node leaves an unverified ${fault} confirmation untouched`,async ()=>{
    const ui = scenario(), answers = [];
    ui.globals.Ext.Msg = {cfg:{title:'Подтвердить',buttons:6}};
    wizard(ui,false,undefined,{confirmation:{fault,onClose:answer=>answers.push(answer)}});
    const result = await run(ui,'read_node',{node_id:'derived'});
    assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',cleanup_complete:false,effect_possible:false});
    assert.deepEqual(answers,[]);
    assert.equal(ui.document.querySelectorAll('.x-message-box').length,1);
  });
}

test('settle waits for a busy wizard queue before attempting exactly one btnClose',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario(), fileQueue = {IsEmpty:true}, answers = [];
  const {settings,ignoredClicks} = wizard(ui,false,undefined,{fileQueue,
    confirmation:{onClose:answer=>answers.push(answer)}});
  let elapsed = 0;
  ui.page.waitForTimeout = async wait=>{
    elapsed += wait;
    if (elapsed>=1000) fileQueue.IsEmpty = true;
    t.mock.timers.tick(wait);
  };
  const result = await run(ui,'update_node',{node_id:'derived',
    file_ops:[{op:'add',path:'pending.xsd',path_mode:'relative'}]});
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
  assert.deepEqual(ignoredClicks,[]);
  assert.deepEqual(answers,['yes']);
  assert.equal(ui.controller.FController,ui.model);
  assert.deepEqual(settings.files,[{path:'base.xsd',path_mode:'relative'}]);
});

for (const source of [false,true]) test(`WizrdMCF waits for ${source?'source':'store'} endUpdate before returning files`,async ()=>{
  const ui = scenario(), busyStore = {updating:true,source};
  const {settings} = wizard(ui,false,undefined,{busyStore});
  ui.page.waitForTimeout = async ()=>busyStore.complete();
  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(result.output.settings.files,settings.files);
});

test('update_node waits for Done and returns the reopened wizard state',async ()=>{
  const ui = scenario();
  let complete;
  wizard(ui,false,undefined,{onDone:(_settings,leave)=>{complete=leave;},onOpen:(number,root)=>{
    if (number===2) root.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF;btnView"]')[0].disabled = true;
  }});
  ui.page.waitForTimeout = async ()=>complete?.();
  const result = await run(ui,'update_node',{node_id:'derived',settings:{comment:'Applied'}});
  assert.partialDeepStrictEqual(result,{status:'SUCCEEDED',cleanup_complete:true,
    output:{settings:{comment:'Applied'},enabled:{view:false}}});
  assert.equal(ui.controller.FController,ui.model);
});

test('update_node waits for both locks and NodeMapping after Done before reopening',async ()=>{
  const ui = scenario();
  let returning = false, polls = 0, openings = 0;
  const {node} = wizard(ui,false,undefined,{onDone:(_settings,leave)=>{
    returning = node.FLocked = node.data.Locked = true;
    leave();
  },onOpen:()=>{openings++;}});
  const map = ui.controller.NodeMapping;
  ui.controller.NodeMapping = data=>returning && polls<3?null:map(data);
  ui.page.waitForTimeout = async ()=>{
    assert.equal(openings,1);
    if (++polls===1) node.FLocked = false;
    if (polls===2) node.data.Locked = false;
  };
  const result = await run(ui,'update_node',{node_id:'derived',finish:'done'});
  assert.partialDeepStrictEqual(result,{status:'SUCCEEDED',cleanup_complete:true});
  assert.equal(openings,2);
  assert.equal(polls,3);
});

test('read_node refuses an externally locked node before opening its wizard',async ()=>{
  const ui = scenario();
  const {node} = wizard(ui,false,undefined,{onOpen:()=>assert.fail('Opened a locked node')});
  node.data.Locked = true;
  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
    error:{code:'XSD_SCENARIO_UNAVAILABLE'}});
});

for (const [mode,title,vendor,availability,expected] of [
  ['auto','Generated','Derived schema','hidden','SUCCEEDED'],
  ['custom','Derived schema','Derived schema','hidden','SUCCEEDED'],
  ['custom','Different','Derived schema','hidden','NOT_APPLIED'],
  ['custom','Derived schema','Derived schema','disabled','NOT_APPLIED'],
]) test(`refresh_title in ${mode} mode with a ${availability} trigger and title "${title}"`,async ()=>{
  const ui = scenario(), {settings} = wizard(ui,false,undefined,{onOpen:(_number,root)=>{
    const trigger = root.querySelectorAll('[data-tid="MF;TF-1;WizrdMCF;trg_trgReturnDefaultConnectionTitle"]')[0];
    if (availability==='hidden') trigger.style.display = 'none';
    else trigger.disabled = true;
    ui.controller.FController.FActiveWizard = {FVendorCaption:vendor};
  }});
  Object.assign(settings,{label_mode:mode,title});
  const result = await run(ui,'update_node',{node_id:'derived',finish:'done',refresh_title:true});
  assert.partialDeepStrictEqual(result,{status:expected,cleanup_complete:true});
  if (expected==='SUCCEEDED') assert.equal(result.output.settings.title,title);
  else assert.equal(result.error.code,'XSD_SCENARIO_UNAVAILABLE');
});

test('update_node closes the second wizard after detecting a settings mismatch',async ()=>{
  const ui = scenario(), answers = [];
  let openings = 0;
  wizard(ui,false,undefined,{confirmation:{onClose:answer=>answers.push(answer)},
    onDone:(settings,leave)=>{settings.comment='Different';leave();},
    onOpen:number=>{openings=number;}});
  const result = await run(ui,'update_node',{node_id:'derived',settings:{comment:'Requested'}});
  assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',cleanup_complete:true,effect_possible:true,
    error:{code:'XSD_SCENARIO_UNCONFIRMED'}});
  assert.equal(openings,2);
  assert.deepEqual(answers,['yes']);
  assert.equal(ui.controller.FController,ui.model);
});

test('WizrdMCF leaves unchanged disabled fields alone on an absolute-path draft',async ()=>{
  const ui = scenario(), {settings} = wizard(ui,false,undefined,{draftOnly:true});
  const file = {path:'/schema.xsd',path_mode:'absolute'};
  const result = await run(ui,'update_node',{node_id:'derived',settings:{comment:''},file_ops:[
    {op:'add',...file},{op:'edit',index:1,...file},
  ]});
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(settings.files,[{path:'base.xsd',path_mode:'relative'},file]);
});

test('WizrdMCF removes a file using the icon revealed by hovering its row',async ()=>{
  const ui = scenario(), {settings} = wizard(ui,false);
  settings.files.push({path:'keep.xsd',path_mode:'relative'});
  const result = await run(ui,'update_node',{node_id:'derived',file_ops:[{op:'remove',index:0}]});
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(settings.files,[{path:'keep.xsd',path_mode:'relative'}]);
});

test('WizrdMCF removes the twelfth file after scrolling to its rerendered row',async ()=>{
  const ui = scenario(), {settings} = wizard(ui,false);
  const retained = Array.from({length:11},(_,index)=>({path:`keep-${index}.xsd`,path_mode:'relative'}));
  settings.files = [...retained,{path:'remove.xsd',path_mode:'relative'}];
  const elementFromPoint = ui.document.elementFromPoint;
  ui.document.elementFromPoint = (x,y)=>{
    const hit = elementFromPoint.call(ui.document,x,y);
    const grid = hit?.closest('[data-tid="MF;TF-1;WizrdMCF;XSDFilesConnectionWizard;grdXsdFiles;tbl"]');
    return grid && y > grid.rect.y + grid.rect.height ? null : hit;
  };

  const result = await run(ui,'update_node',{node_id:'derived',file_ops:[{op:'remove',index:11}]});

  assert.equal(result.status,'SUCCEEDED',result.error?.code);
  assert.deepEqual(result.output.settings.files,retained);
  assert.deepEqual(settings.files,retained);
});

for (const [value,name] of [[0,'configured'],[1,'active'],[2,'partially_configured'],[3,'unconfigured'],[99,null]]) {
  test(`WizrdMCF reads visual port status ${value} and callable Studio node statuses`,async ()=>{
    const ui = scenario();
    wizard(ui,false,(node,leave)=>{
      node.data.Status=value===0?1:4;
      node.FPorts[0].FCollection[0].FStatus=value;
      leave();
    });
    ui.globals.bg.TBGModelNodeStatus = Object.defineProperties(function NodeStatus(value){},{
      mnsInactive:{value:2},mnsActive:{value:4},mnsVendorMalfunction:{value:1},
    });
    const result = await run(ui,'update_node',{node_id:'derived',finish:'execute'});
    if (name===null) {
      assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',error:{code:'XSD_SCENARIO_UNCONFIRMED'}});
    } else {
      assert.equal(result.status,'SUCCEEDED');
      assert.deepEqual(result.output.status,value===0?{value:1,name:'error'}:{value:4,name:'active'});
      assert.deepEqual(result.output.output_status,{value,name});
    }
  });
}

for (const missing of ['mnsActive','mnsVendorMalfunction']) test(`WizrdMCF refuses to open when ${missing} is unknown`,async ()=>{
  const ui = scenario();
  wizard(ui,false);
  delete ui.globals.bg.TBGModelNodeStatus[missing];
  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
    error:{code:'XSD_SCENARIO_UNAVAILABLE'}});
});

for (const visible of [true,false]) test('read_node reports the real base-storage header icon '+visible,async ()=>{
  const ui = scenario();
  wizard(ui,visible);
  const read = await run(ui,'read_node',{node_id:'derived'});
  assert.equal(read.status,'SUCCEEDED');
  assert.equal(read.effect_possible,false);
  assert.equal(read.output.use_base_file_storage_icon,visible);
  assert.deepEqual(read.output.enabled,{done:true,execute:true,view:true});
  assert.deepEqual(read.output.settings.files,[{path:'base.xsd',path_mode:'relative'}]);
  assert.equal(ui.controller.FController,ui.model);
});

test('derived wizard stages edits, reorders with buttons, returns from ViewsForm, and executes',async ()=>{
  const ui = scenario(), {settings,moves} = wizard(ui,true);
  const node_id = 'derived';
  const patch = await run(ui,'update_node',{node_id,refresh_title:true,settings:{label_mode:'custom',comment:'Local'},
    file_ops:[
      {op:'add',path:'%PackageFilePath%/same.xsd',path_mode:'relative'},
      {op:'edit',index:0,path:'%DerivedPackageFilePath%/kid.xsd',path_mode:'absolute'},
      {op:'move',index:0,to_index:1},
      {op:'add',path:'remove.xsd',path_mode:'relative'},
      {op:'remove',index:2},
    ]});
  assert.equal(patch.status,'SUCCEEDED');
  const expected = [{path:'%PackageFilePath%/same.xsd',path_mode:'relative'},
    {path:'%DerivedPackageFilePath%/kid.xsd',path_mode:'absolute'}];
  assert.deepEqual(patch.output.settings.files,expected);
  assert.deepEqual(settings.files,expected);
  assert.deepEqual(moves,['btnDown']);
  const view = await run(ui,'view_node',{node_id});
  assert.equal(view.status,'SUCCEEDED');
  assert.equal(view.output.viewed,true);
  assert.equal(ui.controller.FController,ui.model);
  const execute = await run(ui,'update_node',{node_id,finish:'execute'});
  assert.equal(execute.status,'SUCCEEDED');
  assert.deepEqual(execute.output.output_status,{value:1,name:'active'});
});

for (const [id,nodeStatus,outputStatus] of [
  ['XSD-96',{value:4,name:'active'},{value:1,name:'active'}],
  ['XSD-245',{value:2,name:'configured'},{value:0,name:'configured'}],
]) test(`${id} waits for execution to start after the wizard closes`,async ()=>{
  const ui = scenario();
  const mask = 'bg-mask-message';
  let polls = 0, started = false, finished = false;
  let tick;
  ui.page.waitForTimeout = async ()=>tick?.();
  const {node: derived} = wizard(ui,false,(node,leave)=>{
    leave();
    tick = ()=>{
      switch (++polls) {
        case 3:
          started = true;
          node.FRunning = true;
          break;
        case 4:
          node.data.Status = nodeStatus.value;
          node.FPorts[0].FCollection[0].FStatus = outputStatus.value;
          node.FRunning = false;
          ui.canvas.classList.add(mask);
          break;
        case 5:
          ui.canvas.classList.remove(mask);
          finished = true;
          break;
      }
    };
  });
  if (id==='XSD-245') activationError(ui,derived,()=>finished?100:null);
  const result = await run(ui,'update_node',{node_id:'derived',finish:'execute',
    settings:{files:[{path:id==='XSD-245'?'%MissingPeer%':'schema.xsd',path_mode:'relative'}]}});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(started,true);
  assert.equal(finished,true);
  assert.deepEqual(result.output.status,nodeStatus);
  assert.deepEqual(result.output.output_status,outputStatus);
  assert.equal(result.output.package_saved,false);
  assert.equal(result.cleanup_complete,true);
});

for (const [nodeStatus,outputStatus] of [
  [{value:4,name:'active'},{value:1,name:'active'}],
  [{value:3,name:'error'},{value:0,name:'configured'}],
]) test(`finish execute reports a fast ${nodeStatus.name} result without a running poll`,async ()=>{
  const ui = scenario();
  wizard(ui,false,(node,leave)=>{
    leave();
    node.data.Status = nodeStatus.value;
    node.FPorts[0].FCollection[0].FStatus = outputStatus.value;
  });
  let polls = 0;
  ui.page.waitForTimeout = async ()=>{polls++;};
  const result = await run(ui,'update_node',{node_id:'derived',finish:'execute'});
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(result.output.status,nodeStatus);
  assert.deepEqual(result.output.output_status,outputStatus);
  assert.equal(polls,0);
});

const activationFailure = 'Ошибка при загрузке XSD-файлов';
const innerFailure = 'Не удалось прочитать файл';
const leafFailure = 'No such file or directory';
const activationException = {Message:activationFailure,InnerExceptions:{
  Count:1,Items:()=>({Message:innerFailure,InnerExceptions:{
    get_Count:()=>1,getItem:()=>({Message:leafFailure,InnerExceptions:[]}),
  }}),
}};
function activationError(ui,node,time,rendered=()=>true) {
  ui.globals.Out = class {};
  node.Label = {GetValue:()=>node.FLabel.FRawValue};
  node.GetErrorMsg = ()=>time()===null || !rendered()?'':node.FLabel.FRawValue+': '+activationFailure;
  node.Info = {FStatus:{get FError(){return time()===null || !rendered()?null:activationException;}}};
  node.data.GetLastActivateExceptionInfo = async (ref,when)=>{
    when.$ = time();
    if (when.$===null) return false;
    ref.value = activationException;
    return true;
  };
}

function errorToast(ui,label,message,onClose) {
  const toast = ui.addElement(ui.document.body,'div',{tid:'toast',className:'x-window bg-notify-msg-color-error',
    ext:{$className:'Ext.window.Toast',title:'Ошибка',iconCls:'bg-icon-info-negative',modal:false}});
  ui.addElement(toast,'div',{tid:'toast;cnt;cnt;cmp',text:label+':'});
  const messages = ui.addElement(toast,'div',{tid:'toast;cnt;cnt;MessagesView',className:'bg-error-messages'});
  const list = ui.addElement(messages,'ul',{className:'bg-error-list'});
  const outer = ui.addElement(list,'li',{className:'bg-error-item',text:message});
  const inner = ui.addElement(outer,'li',{className:'bg-error-item',text:'1. '+innerFailure});
  const leaf = ui.addElement(inner,'li',{className:'bg-error-item',text:'1. '+leafFailure});
  Object.defineProperty(messages,'textContent',{get:()=>outer.textContent+inner.textContent+leaf.textContent});
  ui.button(toast,'toast;p.h;close','',()=>{toast.remove();onClose();});
  return toast;
}

for (const fault of [null,'double-space label','delayed','hidden','caption','message','multiple','stale','old','modal','mask']) {
  test(`XSD-245 verifies execution and only dismisses a fresh owned toast (${fault??'valid'})`,async t=>{
    t.mock.timers.enable({apis:['Date']});
    const ui = scenario();
    let time = 100, clicks = 0, polls = 0, reveal;
    ui.page.waitForTimeout = async wait=>{
      if (++polls===1 && fault==='delayed') time++;
      if (polls===3) reveal?.();
      t.mock.timers.tick(wait);
    };
    const label = fault==='double-space label'?'Схема  заказа':'derived';
    const show = (caption=label,message=activationFailure)=>errorToast(ui,caption,message,()=>{clicks++;});
    const old = fault==='old'?show():null;
    if (old) old.style.display='none';
    const {node,settings} = wizard(ui,false,(_node,leave)=>{
      leave();
      if (!['stale','delayed'].includes(fault)) time++;
      if (old) {
        old.style.display='block';
        return;
      }
      if (fault==='modal') {
        const box = ui.addElement(ui.document.body,'div',{className:'x-window x-message-box',text:'Переход запрещен'});
        ui.button(box,'msgbox;tlb;ok','OK',()=>{clicks++;box.remove();});
        return;
      }
      const toast = show(fault==='caption'?'Other node':label,fault==='message'?'Other error':activationFailure);
      if (fault==='delayed') {
        const close = toast.querySelectorAll('[data-tid="toast;p.h;close"]')[0];
        close.style.display = 'none';
        reveal = ()=>{close.style.display = 'block';};
      }
      if (fault==='hidden') show().style.display = 'none';
      if (fault==='multiple') show();
      if (fault==='mask') ui.addElement(ui.document.body,'div',{className:'x-mask-msg'});
    });
    if (fault==='double-space label') Object.assign(settings,{label_mode:'custom',title:label});
    node.FLabel.FRawValue = label;
    activationError(ui,node,()=>time,()=>fault!=='delayed' || polls>=2);
    const result = await run(ui,'update_node',{node_id:'derived',finish:'execute',
      settings:{files:[{path:'%MissingPeer%.xsd',path_mode:'relative'}]}});
    if (fault && !['double-space label','delayed','hidden'].includes(fault)) {
      assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',cleanup_complete:false});
      assert.equal(clicks,0);
      assert.ok(ui.document.querySelectorAll('.x-window').length);
    } else {
      assert.partialDeepStrictEqual({...result,close_clicks:clicks},{status:'SUCCEEDED',cleanup_complete:true,close_clicks:1,
        output:{output_status:{value:0,name:'configured'}}});
      assert.equal(ui.document.querySelectorAll('.x-window').length,fault==='hidden'?1:0);
      if (fault==='delayed') assert.ok(polls>=3);
    }
  });
}

test('finish execute reports an error that arrives while reading its activation time',async ()=>{
  const ui = scenario();
  let executed = false;
  const {node} = wizard(ui,false,(_node,leave)=>{
    executed = true;
    leave();
  });
  activationError(ui,node,()=>executed?100:null);
  const getError = node.data.GetLastActivateExceptionInfo;
  node.data.GetLastActivateExceptionInfo = async (ref,time)=>{
    if (!executed) return false;
    await Promise.resolve();
    node.data.Status = ui.globals.bg.TBGModelNodeStatus.mnsInactiveError;
    return getError(ref,time);
  };

  const result = await run(ui,'update_node',{node_id:'derived',finish:'execute'});
  assert.equal(result.status,'SUCCEEDED');
  assert.deepEqual(result.output.status,{value:3,name:'error'});
  assert.deepEqual(result.output.output_status,{value:0,name:'configured'});
});

test('finish execute waits for a new activation error on an already erroneous node',async ()=>{
  const ui = scenario();
  let errorTime = 100, polls = 0;
  const {node} = wizard(ui,false,(_node,leave)=>leave());
  node.data.Status = ui.globals.bg.TBGModelNodeStatus.mnsInactiveError;
  activationError(ui,node,()=>errorTime);
  ui.page.waitForTimeout = async ()=>{
    if (++polls===3) errorTime++;
  };
  const result = await run(ui,'update_node',{node_id:'derived',finish:'execute'});
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(polls,3);
  assert.deepEqual(result.output.status,{value:3,name:'error'});
  assert.deepEqual(result.output.output_status,{value:0,name:'configured'});
});

test('finish execute does not accept a blocking mask as execution evidence',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario();
  const mask = 'bg-mask-message';
  let polls = 0;
  wizard(ui,false,(_node,leave)=>leave());
  ui.page.waitForTimeout = async wait=>{
    if (++polls===3) ui.canvas.classList.add(mask);
    if (polls===4) ui.canvas.classList.remove(mask);
    t.mock.timers.tick(wait);
  };
  const result = await run(ui,'update_node',{node_id:'derived',finish:'execute'});
  assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false});
  assert.ok(polls>4);
});

test('finish execute times out when the wizard closes but execution never starts',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario();
  let close, closedAt, polls = 0;
  wizard(ui,false,(_node,leave)=>{close = leave;});
  ui.page.waitForTimeout = async wait=>{
    if (++polls===3) {
      close();
      assert.equal(ui.controller.FController,ui.model);
      closedAt = Date.now();
    }
    t.mock.timers.tick(wait);
  };
  const result = await run(ui,'update_node',{node_id:'derived',finish:'execute'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'XSD_SCENARIO_UNCONFIRMED');
  assert.equal(result.effect_possible,true);
  assert.ok(closedAt<Date.now() && polls>3);
  assert.equal(ui.controller.FController,ui.model);
});

test('finish execute leaves an unexpected error dialog for inspection',async ()=>{
  const ui = scenario();
  let dialog, polls = 0;
  ui.page.waitForTimeout = async ()=>{
    assert.equal(++polls,1);
  };
  wizard(ui,false,(_node,leave)=>{
    leave();
    dialog = ui.addElement(ui.document.body,'div',{tid:'msgbox-4',className:'x-window x-message-box'});
  });
  const result = await run(ui,'update_node',{node_id:'derived',finish:'execute'});
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.error.code,'XSD_SCENARIO_UNCONFIRMED');
  assert.equal(result.cleanup_complete,false);
  assert.equal(dialog.isConnected,true);
  assert.equal(polls,0);
});

test('restore and refresh reread native configuration, and unavailable refresh has no effect',async ()=>{
  const ui = scenario(), {settings,replaceBase} = wizard(ui,false);
  const node_id = 'derived';
  const unavailable = await run(ui,'refresh_node',{node_id});
  assert.equal(unavailable.status,'NOT_APPLIED');
  assert.equal(unavailable.error.code,'XSD_SCENARIO_UNAVAILABLE');
  settings.files = [{path:'local.xsd',path_mode:'relative'}];
  assert.deepEqual((await run(ui,'restore_node',{node_id})).output.files,[{path:'base.xsd',path_mode:'relative'}]);
  replaceBase([{path:'replacement.xsd',path_mode:'relative'}]);
  const refreshed = await run(ui,'refresh_node',{node_id});
  assert.equal(refreshed.status,'SUCCEEDED');
  assert.deepEqual(refreshed.output.files,[{path:'replacement.xsd',path_mode:'relative'}]);
  assert.equal(refreshed.output.output_status.value,0);
});

for (const action of ['restore_node','refresh_node']) test(`${action} waits for ModelFormQueue to accept the command`,async ()=>{
  const ui = scenario(), modelQueue = {IsEmpty:false};
  const {replaceBase} = wizard(ui,false,undefined,{modelQueue});
  const files = [{path:'new-base.xsd',path_mode:'relative'}];
  replaceBase(files);
  ui.page.waitForTimeout = async ()=>{
    assert.equal(ui.document.querySelectorAll('.x-menu').length,1);
    modelQueue.IsEmpty = true;
  };
  const result = await run(ui,action,{node_id:'derived'});
  assert.partialDeepStrictEqual(result,{status:'SUCCEEDED',cleanup_complete:true,output:{files}});
});

for (const action of ['restore_node','refresh_node']) test(`${action} waits for the queue and dispatches once even when the handler returns undefined`,async ()=>{
  const ui = scenario(), modelQueue = {IsEmpty:false};
  const {replaceBase} = wizard(ui,false,undefined,{modelQueue});
  replaceBase([{path:'replacement.xsd',path_mode:'relative'}]);
  const method = action==='restore_node'?'OnResetConfiguration':'OnUpdateConfiguration';
  const calls = [];
  ui.model[method] = ()=>{calls.push(modelQueue.IsEmpty);};
  let polls = 0;
  ui.page.waitForTimeout = async ()=>{
    modelQueue.IsEmpty = true;
    if (++polls>2) ui.document.querySelectorAll('.x-menu').forEach(element=>element.remove());
  };
  const result = await run(ui,action,{node_id:'derived'});
  assert.deepEqual(calls,[true]);
  assert.partialDeepStrictEqual(result,{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,
    error:{code:'XSD_SCENARIO_UNCONFIRMED'}});
});

test('settle clicks Cancel once while the file picker closes',async ()=>{
  const ui = scenario();
  let cancels = 0, polls = 0, close;
  wizard(ui,false,undefined,{onPicker:(dialog,closePicker)=>{
    dialog.querySelectorAll('[data-tid="OpenDialogForm;btnOpen"]')[0].disabled = true;
    dialog.querySelectorAll('[data-tid="OpenDialogForm;btnCancel"]')[0].click = ()=>{
      cancels++;
      close = closePicker;
    };
  }});
  ui.page.waitForTimeout = async ()=>{if (++polls===3) close?.();};
  const result = await run(ui,'update_node',{node_id:'derived',file_ops:[{op:'add',path:'add.xsd',path_mode:'relative'}]});
  assert.equal(cancels,1);
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',cleanup_complete:true});
});

test('settle returns from a ViewsForm that appears after dismiss',async t=>{
  t.mock.timers.enable({apis:['Date']});
  const ui = scenario();
  let started, views, returned = 0;
  wizard(ui,false,undefined,{onView:(root,show)=>{root.style.display='none';views=show;started=Date.now();}});
  ui.page.waitForTimeout = async wait=>{
    t.mock.timers.tick(wait);
    if (views && Date.now()-started>850) {
      views();
      views = null;
      const crumb = ui.document.querySelectorAll('[data-tid="MF;TF-1;cnrNaviMode;b.s_Сценарий"]')[0];
      const click = crumb.click;
      crumb.click = ()=>{returned++;click();};
    }
  };
  const result = await run(ui,'view_node',{node_id:'derived'});
  assert.equal(returned,1);
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',cleanup_complete:true});
});

for (const empty of [false,true]) test(`read_node waits for empty uninitialized storage (${empty?'ends empty':'populates'})`,async ()=>{
  const ui = scenario(), busyStore = {unloaded:true};
  const {settings} = wizard(ui,false,undefined,{busyStore});
  if (empty) settings.files = [];
  let polls = 0;
  ui.page.waitForTimeout = async ()=>{polls++;busyStore.complete();};
  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.ok(polls>0);
  assert.partialDeepStrictEqual(result,{status:'SUCCEEDED',output:{settings:{files:settings.files}}});
});

test('XSD scenario maps unrecognized native error codes to XSD_SCENARIO_UNCONFIRMED',async ()=>{
  const ui = scenario(), {node} = wizard(ui,false);
  Object.defineProperty(node.data,'Status',{get(){throw Error('Studio rejected XSD_FAKE_CODE');}});
  const result = await run(ui,'read_node',{node_id:'derived'});
  assert.partialDeepStrictEqual(result,{status:'NOT_APPLIED',error:{code:'XSD_SCENARIO_UNCONFIRMED'}});
});

test('blocked external and duplicate paths leave the original files unchanged and are redacted',async ()=>{
  const ui = scenario(), {settings} = wizard(ui,false);
  const node_id = 'derived';
  for (const path of ['https://example.invalid/schema.xsd','//example.invalid/share/schema.xsd',
    String.raw`\\example.invalid\share\schema.xsd`]) {
    const refused = await run(ui,'update_node',{node_id,file_ops:[{op:'add',path,path_mode:'relative'}]});
    assert.equal(refused.status,'NOT_APPLIED');
    assert.equal(refused.error.code,'XSD_EXTERNAL_PATH_BLOCKED');
    assert.equal(refused.effect_possible,false);
  }
  const duplicate = await run(ui,'update_node',{node_id,file_ops:[{op:'add',path:'./base.xsd',path_mode:'relative'}]});
  assert.equal(duplicate.error.code,'XSD_DUPLICATE_PATH');
  assert.equal(duplicate.cleanup_complete,true);
  assert.deepEqual(settings.files,[{path:'base.xsd',path_mode:'relative'}]);
  const op = findStudioOp(tool);
  assert.deepEqual(op.redactForLog({output:{settings:{comment:'private',files:[{path:'personal.xsd',path_mode:'relative'}]}}}),
    {output:{settings:{comment:'[redacted]',files:[{path:'[redacted]',path_mode:'relative'}]}}});
});

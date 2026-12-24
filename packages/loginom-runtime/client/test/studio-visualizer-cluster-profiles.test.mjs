import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('Cluster Profiles rejects inverted ranges before touching Studio', () => {
  const op = findStudioOp('dock_visualizer_cluster_profiles');
  const f = createStudioFixture();
  const request = {operation_id:'op-1', document_id:'doc-1', workflow_id:'wf-1', node_id:'node-1',
    action:'filter', range:{target:'cell',enabled:true,min:0,max:10}};
  assert.equal(op?.prepare(request, f.workspaceContext).parameters.range.min, 0);
  assert.throws(()=>op.prepare({...request,range:{...request.range,min:11}},f.workspaceContext),/INVALID_RANGE/);
});

async function clusterFixture() {
  const {runInNewContext} = await import('node:vm');
  const op = findStudioOp('dock_visualizer_cluster_profiles');
  const f = createStudioFixture();
  const view_id = '11111111-1111-4111-8111-111111111111';
  const port_id = '22222222-2222-4222-8222-222222222222';
  const tid = 'MF;TF-1;ViewsForm';
  const root = f.addElement(f.document.body,'div',{tid});
  const scope = f.addElement(root,'div',{tid:tid+';ClusterProfilesView'});
  const port = f.addElement(root,'div',{tid:tid+';cntPorts;'+port_id});
  const node = {FGuid:'node-1',data:{}};
  const panel = {el:{dom:port}};
  const dom = el=>({el:{dom:el}});
  class ViewsForm {}
  class ClusterProfilesViewVendor {}
  class ClusterProfilesView {}
  let sequence = 0;
  const control = (id,ext={})=>{
    const el = f.addElement(scope,'div',{tid:tid+';ClusterProfilesView;'+id,ext});
    el.rect = {x:38+30*sequence++,y:60,width:25,height:25};
    return f.components.get(el.id);
  };
  root.rect = scope.rect = {x:25,y:50,width:600,height:50};
  port.rect = {x:25,y:110,width:600,height:25};
  const toggle = (id,pressed)=>{
    const button = control(id,{pressed});
    button.el.dom.click = ()=>{button.pressed = !button.pressed;};
    return button;
  };
  const disabled = toggle('btnFilterCell',true);
  const editor = (id,initial)=>{
    let value = initial;
    return control(id,{getValue:()=>value,setValue:next=>{
      assert.equal(disabled.pressed,false);
      value = next;
    },isDisabled:()=>disabled.pressed,isValid:()=>true});
  };
  const min = editor('edtFilterCellMin',0);
  const max = editor('edtFilterCellMax',100);
  const column = control('column-1',{dataIndex:'DisplayName'});
  const header = column.el.dom;
  header.querySelector = query=>header.querySelectorAll(query)[0] ?? null;
  const store = f.makeStore([{data:{Index:1,DisplayName:'One'}}]);
  const sorters = [];
  store.getSorters = ()=>({items:sorters});
  const grid = control('grdInRows',{getStore:()=>store,getColumns:()=>[column]});
  const base = Object.assign(new ClusterProfilesView(),{FView:dom(scope),FStatus:4,Items:{
    grdInRows:grid,btnClusterGridPosition:{activeItem:{itemId:'cgpRows'}},btnFilter:toggle('btnFilter',false),
    btnFilterCell:disabled,edtFilterCellMin:min,edtFilterCellMax:max,
  }});
  const scenario = f.controller.FController;
  f.controller.FController = Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FActiveViewGuid:view_id,
    FPortList:{[port_id]:{Type:1,Panel:panel}},
    FViewDescList:{[view_id]:{PortPanel:panel,Vendor:new ClusterProfilesViewVendor(),BaseView:base}},
  });
  f.prepReceipt.chartManageBinding = {node,session:{controller:f.controller}};
  f.page.evaluate = async code=>structuredClone(await runInNewContext(code,f.globals));
  f.page.mouse = {click:async (x,y)=>f.document.elementFromPoint(x,y).click()};
  f.page.waitForTimeout = async ()=>assert.fail('The observed controls should settle synchronously');
  const run = async (options,{Date:clock = Date,timeout = 15000} = {})=>{
    const admitted = op.prepare({operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
      view_guid:view_id,return_to_scenario:false,...options},f.workspaceContext);
    const task = {...admitted.browserTask,operationId:admitted.parameters.operation_id,deadline:clock.now()+timeout};
    const receipt = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page,Date:clock}));
    op.validateReceipt(admitted,receipt);
    return receipt;
  };
  return {f,base,header,column,sorters,control,run,root,scope,scenario};
}

test('Cluster Profiles enables the range editor by releasing the pressed filter button', async () => {
  const ui = await clusterFixture();
  const receipt = await ui.run({action:'filter',range:{target:'cell',enabled:true,min:2,max:30}});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.data.ranges.cell.enabled,true);
  assert.deepEqual(receipt.output.data.ranges.cell.limits.map(l=>[l.value,l.disabled]),[[2,false],[30,false]]);
});

for (const [mode,gridId,offscreen] of [
  ['dtBrowse','EmbeddedBrowseView-1;grdData'],
  ['dtForm','EmbeddedBrowseForm-2;grdDataDetail'],
  ['dtStatistics','EmbeddedStatView-3;grdStatisticsInColumns'],
  ['dtStatistics','EmbeddedStatView-3;grdStatisticsInRows'],
  ['dtStatistics','EmbeddedStatView-3;grdStatisticsInColumns',true],
]) test('Cluster Profiles compares then reads fresh '+gridId+' data'+(offscreen ? ' with an offscreen grid' : ''), async ()=>{
  const {f,base,control,run} = await clusterFixture();
  const panel = base.Items.pnlDetailing = control('pnlDetailing');
  base.Items.btnDetailing = {pressed:true};
  base.Items.btnComparison = {pressed:true};
  base.Items.btnDetailingType = {activeItem:{itemId:mode}};
  const cell = control('matrix-cell').el.dom;
  cell.click = ()=>cell.classList.add('bg-clusterprofiles-selection-1');
  base.Items.grdInRows.getView = ()=>({getCell:()=>cell});
  const proxy = {FRequiredPrepareViewData:false,FViewDataInvalid:false};
  let rows = [{data:{Value:-1}}], waits = 0;
  const grid = control('pnlDetailing;'+gridId,{
    FBrowseViewDataProxyController:proxy,getStore:()=>f.makeStore(rows,{loaded:false}),
    getColumns:()=>[{dataIndex:'Value'}],
  });
  panel.el.dom.appendChild(grid.el.dom);
  panel.el.dom.classList.add('bg-mask-message');
  if (offscreen) {
    const hidden = control('pnlDetailing;EmbeddedStatView-4;grdStatisticsInColumns').el.dom;
    hidden.classList.add('x-hidden-offsets');
    panel.el.dom.appendChild(hidden);
  }
  const compare = await run({action:'compare',cells:[{row:1,column:'DisplayName'}]});
  assert.equal(compare.status,'SUCCEEDED',JSON.stringify(compare));
  proxy.FViewDataInvalid = true;
  f.page.waitForTimeout = async ()=>{
    assert.ok(++waits <= 3);
    if (waits === 1) proxy.FViewDataInvalid = false;
    if (waits === 2) rows = [];
    if (waits === 3) rows = [{data:{Value:{Value:17,ValueText:'17'}}}];
  };
  const receipt = await run({action:'detail',mode});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.data.detail_mode,mode);
  assert.deepEqual(receipt.output.data.detailing,{rows:[{Value:17}],row_count:1,row_offset:0,rows_truncated:false});

  f.page.waitForTimeout = async ()=>assert.fail('Loaded detailing should be available without polling');
  const repeated = await run({action:'detail'});
  assert.equal(repeated.status,'SUCCEEDED',JSON.stringify(repeated));
  assert.equal(repeated.output.data.detail_mode,mode);
  assert.deepEqual(repeated.output.data.detailing,receipt.output.data.detailing);
});

async function clusterDetailModesFixture() {
  const {f,base,control,run} = await clusterFixture();
  const panel = base.Items.pnlDetailing = control('pnlDetailing');
  base.Items.btnDetailing = {pressed:true};
  base.Items.btnComparison = {pressed:true};
  const button = base.Items.btnDetailingType = control('btnDetailingType',{activeItem:{itemId:'dtBrowse'}});
  const menu = f.addElement(f.document.body,'div',{className:'x-menu'});
  menu.style.display = 'none';
  button.menu = {el:{dom:menu},items:{items:[]}};
  button.showMenu = ()=>{menu.style.display = '';};
  const grids = new Map([
    ['dtBrowse','EmbeddedBrowseView-1;grdData'],
    ['dtForm','EmbeddedBrowseForm-2;grdDataDetail'],
    ['dtStatistics','EmbeddedStatView-3;grdStatisticsInColumns'],
  ].map(([mode,id],index)=>{
    const grid = control('pnlDetailing;'+id,{getColumns:()=>[{dataIndex:'Value'}]});
    grid.store = f.makeStore([{data:{Value:'C1'}}]);
    panel.el.dom.appendChild(grid.el.dom);
    grid.el.dom.style.display = mode === 'dtBrowse' ? '' : 'none';
    const item = f.addElement(menu,'div',{tid:'MF;mn;'+mode,ext:{itemId:mode}});
    item.rect = {x:38,y:150+30*index,width:100,height:25};
    button.menu.items.items.push(f.components.get(item.id));
    item.click = ()=>{
      for (const [gridMode,cmp] of grids) cmp.el.dom.style.display = gridMode === mode ? '' : 'none';
      button.activeItem.itemId = mode;
      menu.style.display = 'none';
    };
    return [mode,grid];
  }));
  const detail = async (mode,value,options)=>{
    const receipt = await run({action:'detail',mode},options);
    assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
    assert.equal(receipt.output.data.detail_mode,mode ?? button.activeItem.itemId);
    assert.deepEqual(receipt.output.data.detailing.rows,[{Value:value}]);
  };
  return {f,base,control,run,grids,detail};
}

test('Cluster Profiles switches between loaded detail modes for the same cluster', async ()=>{
  const {f,detail} = await clusterDetailModesFixture();
  let now = Date.now(), waits = 0;
  const clock = class extends Date { static now() { return now; } };
  f.page.waitForTimeout = async ()=>{waits++; now += 101;};
  for (const mode of ['dtBrowse','dtForm','dtBrowse',undefined,'dtBrowse']) {
    await detail(mode,'C1',{Date:clock,timeout:5100});
  }
  assert.equal(waits,0);
});

test('Cluster Profiles reopens an owned cycle menu that stays hidden on the third switch', async ()=>{
  const {f,base,detail} = await clusterDetailModesFixture();
  const button = base.Items.btnDetailingType;
  const showMenu = button.showMenu;
  let openings = 0, now = Date.now();
  button.showMenu = ()=>{
    if (++openings !== 3) showMenu();
  };
  const clock = class extends Date { static now() { return now; } };
  f.page.waitForTimeout = async ()=>{now += 80;};
  for (const mode of ['dtBrowse','dtForm','dtStatistics','dtBrowse','dtForm']) {
    await detail(mode,'C1',{Date:clock,timeout:5320});
  }
  assert.equal(openings,5);
  assert.equal(button.menu.el.dom.style.display,'none');
});

function clusterScenario({f,root,scenario}) {
  const views = f.controller.FController;
  views.FCardsContextMenu = {};
  const {node} = f.prepReceipt.chartManageBinding;
  node.FCell = {};
  const body = f.document.body;
  const graph = f.addElement(body,'div',{tid:'MF;TF-1;ModelForm;cmpDiagram'});
  const drawing = f.addElement(graph,'div',{tid:'MF;TF-1;Graph;node-1'});
  const launch = f.addElement(graph,'div',{tid:'MF;TF-1;Graph;node-1;Visualizers'});
  drawing.rect = {x:38,y:150,width:25,height:25};
  launch.rect = {x:68,y:150,width:25,height:25};
  graph.style.display = 'none';
  launch.click = ()=>{
    graph.style.display = 'none';
    body.appendChild(root);
    views.FActiveViewGuid = undefined;
    f.controller.FController = views;
  };
  scenario.FDiagram = {FNodes:{FCollection:[node]},FmxGraph:{
    container:graph,getSelectionCells:()=>[node.FCell],
    view:{getState:()=>({shape:{node:drawing}})},
  }};
  const crumb = f.addElement(root,'div',{tid:'MF;TF-1;Navigation>Сценарий',ext:{_node:{data:{node:f.workflow}}}});
  crumb.rect = {x:38,y:185,width:25,height:25};
  crumb.click = ()=>{
    root.remove();
    graph.style.display = '';
    f.controller.FController = scenario;
  };
  return {launch,crumb};
}

for (const text of [
  'При переходе на "Кластериз.: X, Y.Визуализаторы" возникла ошибка.',
  "Cannot read properties of undefined (reading 'query')",
]) test('Cluster Profiles stops polling inventory when Studio reports '+text, async ()=>{
  const ui = await clusterFixture();
  const {launch,crumb} = clusterScenario(ui);
  const {f,run} = ui;
  crumb.click();
  let modal, waits = 0, now = Date.now();
  launch.click = ()=>{
    modal = f.addElement(f.document.body,'div',{tid:'msgbox-1',className:'x-message-box',text});
  };
  const clock = class extends Date { static now() { return now; } };
  f.page.waitForTimeout = async ms=>{waits++; now += ms;};
  const result = await run({action:'read'},{Date:clock,timeout:5800});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.message,'ML_VISUALIZER_UNCONFIRMED (stage=ml_inventory)');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,false);
  assert.equal(modal.parentElement,f.document.body);
  assert.equal(waits,0);
});

test('Cluster Profiles closes its cycle menu after preflight times out so inventory can reopen', async ()=>{
  const ui = await clusterFixture();
  const {f,base,control,run,scenario} = ui;
  clusterScenario(ui);
  const body = f.document.body;
  const menu = f.addElement(body,'div',{className:'x-menu x-cycle-menu'});
  menu.style.display = 'none';
  const item = f.addElement(menu,'div',{ext:{itemId:'cgpColumns',disabled:true}});
  let openings = 0, now = Date.now();
  base.Items.btnClusterGridPosition = control('btnClusterGridPosition',{
    activeItem:{itemId:'cgpRows'},
    showMenu:()=>{openings++; menu.style.display = '';},
    menu:{el:{dom:menu},items:{items:[f.components.get(item.id)]},hide:()=>{menu.style.display = 'none';}},
  });
  const clock = class extends Date { static now() { return now; } };
  f.page.waitForTimeout = async ()=>{now += 80;};
  const refusal = await run({action:'layout',axis:'cgpColumns'},{Date:clock,timeout:5320});
  assert.equal(refusal.status,'NOT_APPLIED',JSON.stringify(refusal));
  assert.equal(refusal.error.message,'VISUALIZER_PREFLIGHT (stage=detail_menu_point)');
  assert.equal(refusal.cleanup_complete,true);
  assert.equal(openings,1);
  assert.equal(menu.style.display,'none');
  assert.equal(f.controller.FController,scenario);

  const op = findStudioOp('dock_visualizer_ml_manage');
  const admitted = op.prepare({operation_id:'op-2',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
    action:'cards_list'},f.workspaceContext);
  const task = {...admitted.browserTask,operationId:'op-2',deadline:now+5320};
  const {runInNewContext} = await import('node:vm');
  const inventory = await runInNewContext(op.browserCode(task),{page:f.page,Date:clock});
  assert.equal(inventory.status,'SUCCEEDED',JSON.stringify(inventory));
  assert.equal(inventory.output.data.cards[0].kind,'cluster_profiles');
  assert.equal(inventory.output.returned_to_scenario,true);
});

test('Cluster Profiles waits for a stale hidden form after changing the selected cluster', async ()=>{
  const {f,base,control,run,grids,detail} = await clusterDetailModesFixture();
  const matrix = base.Items.grdInRows;
  const first = {data:{Index:1,DisplayName:'One'}};
  const second = {data:{Index:2,DisplayName:'Two'}};
  matrix.getStore = ()=>f.makeStore([first,second]);
  const c1 = control('matrix-cell-1').el.dom;
  const c2 = control('matrix-cell-2').el.dom;
  const selected = 'bg-clusterprofiles-selection-1';
  c1.classList.add(selected);
  matrix.getView = ()=>({getCell:row=>row === first ? c1 : c2});
  c2.click = ()=>{
    c1.classList.remove(selected);
    c2.classList.add(selected);
    grids.get('dtBrowse').store = f.makeStore([{data:{Value:'C2'}}]);
  };

  await detail('dtBrowse','C1');
  const compare = await run({action:'compare',cells:[{row:2,column:'DisplayName'}]});
  assert.equal(compare.status,'SUCCEEDED',JSON.stringify(compare));
  assert.deepEqual(compare.output.data.detailing.rows,[{Value:'C2'}]);
  await detail('dtBrowse','C2');

  let waits = 0;
  f.page.waitForTimeout = async ()=>{
    assert.equal(++waits,1);
    grids.get('dtForm').store = f.makeStore([{data:{Value:'C2'}}]);
  };
  await detail('dtForm','C2');
  assert.equal(waits,1);
  await detail('dtBrowse','C2');
  assert.equal(waits,1);
});

test('Cluster Profiles waits for the hidden form after two cluster changes', async ()=>{
  const {f,base,control,run,grids,detail} = await clusterDetailModesFixture();
  const matrix = base.Items.grdInRows;
  const rows = ['One','Two','Three'].map((DisplayName,index)=>({data:{Index:index+1,DisplayName}}));
  const cells = rows.map(({data})=>control('matrix-cell-'+data.Index).el.dom);
  const selected = 'bg-clusterprofiles-selection-1';
  const browse = grids.get('dtBrowse');
  const form = grids.get('dtForm');
  matrix.getStore = ()=>f.makeStore(rows);
  matrix.getView = ()=>({getCell:row=>cells[row.data.Index-1]});
  cells[0].classList.add(selected);
  cells.slice(1).forEach((cell,index)=>{
    cell.click = ()=>{
      cells[index].classList.remove(selected);
      cell.classList.add(selected);
      browse.store = f.makeStore([{data:{Value:'C'+(index+2)}}]);
    };
  });

  await detail('dtBrowse','C1');
  for (const row of [2,3]) {
    const compare = await run({action:'compare',cells:[{row,column:'DisplayName'}]});
    assert.equal(compare.status,'SUCCEEDED',JSON.stringify(compare));
    assert.deepEqual(compare.output.data.detailing.rows,[{Value:'C'+row}]);
    if (row === 2) form.store = f.makeStore([{data:{Value:'C2'}}]);
  }

  let waits = 0;
  f.page.waitForTimeout = async ()=>{
    assert.equal(++waits,1);
    form.store = f.makeStore([{data:{Value:'C3'}}]);
  };
  await detail('dtForm','C3');
  assert.equal(waits,1);
});

test('Cluster Profiles confirms navigation in a suffixed record form', async ()=>{
  const {f,base,control,run} = await clusterFixture();
  const panel = base.Items.pnlDetailing = control('pnlDetailing');
  base.Items.btnDetailing = {pressed:true};
  base.Items.btnDetailingType = {activeItem:{itemId:'dtForm'}};
  const form = 'pnlDetailing;EmbeddedBrowseForm-2;';
  let record = 1, clicks = 0;
  const grid = control(form+'grdDataDetail',{
    getStore:()=>f.makeStore([{data:{Value:record}}]),
    getColumns:()=>[{dataIndex:'Value'}],
  });
  panel.el.dom.appendChild(grid.el.dom);
  const next = control(form+'btnSelectNext');
  panel.el.dom.appendChild(next.el.dom);
  next.el.dom.click = ()=>{clicks++;};
  f.page.waitForTimeout = async ()=>{assert.equal(clicks,1); record = 2;};
  const receipt = await run({action:'detail',mode:'dtForm',record:'next'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.deepEqual(receipt.output.data.detailing.rows,[{Value:2}]);
  assert.equal(clicks,1);
  panel.el.dom.appendChild(control(form+'btnSelectLast',{disabled:true}).el.dom);
  const last = await run({action:'detail',mode:'dtForm',record:'last'});
  assert.equal(last.status,'SUCCEEDED',JSON.stringify(last));
  assert.equal(last.effect_possible,false);
  assert.deepEqual(last.output.data.detailing.rows,[{Value:2}]);
});

test('Cluster Profiles navigates a local detail form through its nested toolbar', async ()=>{
  const {f,base,control,run} = await clusterFixture();
  const panel = base.Items.pnlDetailing = control('pnlDetailing');
  base.Items.btnDetailing = {pressed:true};
  base.Items.btnDetailingType = {activeItem:{itemId:'dtForm'}};
  const formId = 'pnlDetailing;EmbeddedBrowseForm-2';
  const form = control(formId).el.dom;
  panel.el.dom.appendChild(form);
  const rows = [{data:{Name:'revenue',DisplayName:'Revenue'}}];
  const store = {...f.makeStore(rows),getTotalCount:()=>0};
  const grid = control(formId+';grdDataDetail',{
    getStore:()=>store,getColumns:()=>[{itemId:'colDetailName'},{itemId:'colDetailValue'}],
  });
  form.appendChild(grid.el.dom);
  const browse = {
    FBrowseViewDataGrid:{FCurrentSelectedCell:[0,0]},
    FBrowseViewDataSourceController:{FDataStore:{getAt:index=>({data:{revenue:{Value:index+10}}})}},
  };
  base.FDetailingController = {FViewManagers:[{}, {FBrowseManager:{FController:browse}}]};
  const toolbar = control(formId+';tlbTop').el.dom;
  const next = control(formId+';tlbTop;btnSelectNext').el.dom;
  form.appendChild(toolbar);
  toolbar.appendChild(next);
  let clicks = 0;
  next.click = ()=>{clicks++; browse.FBrowseViewDataGrid.FCurrentSelectedCell = [1,0];};

  const initial = await run({action:'detail',mode:'dtForm'});
  assert.equal(initial.status,'SUCCEEDED',JSON.stringify(initial));
  const detailing = Value=>({rows:[{Name:'revenue',DisplayName:'Revenue',Value}],
    row_count:1,row_offset:0,rows_truncated:false});
  assert.deepEqual(initial.output.data.detailing,detailing(10));
  const moved = await run({action:'detail',mode:'dtForm',record:'next'});
  assert.equal(moved.status,'SUCCEEDED',JSON.stringify(moved));
  assert.deepEqual(moved.output.data.detailing,detailing(11));
  assert.equal(clicks,1);
});

test('Cluster Profiles waits for its own panel and scenario crumb after the operation times out', async ()=>{
  const {f,base,control,run,root,scope,scenario} = await clusterFixture();
  const panel = base.Items.pnlDetailing = control('pnlDetailing');
  const toggle = base.Items.btnDetailing = control('btnDetailing',{pressed:true});
  base.Items.btnDetailingType = {activeItem:{itemId:'dtBrowse'}};
  const canvas = f.addElement(f.document.body,'div',{tid:'MF;TF-1;ModelForm;cmpDiagram'});
  canvas.style.display = 'none';
  scenario.FDiagram = {FmxGraph:{container:canvas}};
  const crumb = f.addElement(root,'div',{tid:'MF;TF-1;Navigation>Сценарий',ext:{_node:{data:{node:f.workflow}}}});
  crumb.style.display = 'none';
  const actions = [];
  let now = Date.now(), waits = 0;
  const clock = class extends Date { static now() { return now; } };
  toggle.el.dom.click = ()=>actions.push('panel');
  crumb.click = ()=>{
    actions.push('scenario');
    root.remove();
    canvas.style.display = '';
    f.controller.FController = scenario;
  };
  scope.classList.add('bg-mask-message');
  f.page.waitForTimeout = async ()=>{
    switch (++waits) {
      case 1: now += 101; break;
      case 2: assert.deepEqual(actions,['panel']); panel.collapsed = true; break;
      case 3: assert.deepEqual(actions,['panel']); crumb.style.display = ''; break;
      default: assert.fail('Unexpected poll at '+waits);
    }
  };
  const receipt = await run({action:'detail',mode:'dtBrowse'},{Date:clock,timeout:5100});
  assert.equal(receipt.cleanup_complete,true,JSON.stringify(receipt));
  assert.deepEqual(actions,['panel','scenario']);
  assert.match(receipt.error.message,/stage=detail_snapshot/);
});

for (const command of ['ascItem','lockItem']) {
  test('Cluster Profiles opens the header menu after hover for '+command, async ()=>{
    const {f,header,column,sorters,run} = await clusterFixture();
    const trigger = f.addElement(header,'div',{className:'x-column-header-trigger'});
    trigger.rect = {...header.rect,x:header.rect.x+15,width:10};
    trigger.style.display = 'none';
    f.page.mouse.move = async (x,y)=>{
      assert.equal(f.document.elementFromPoint(x,y),header);
      trigger.style.display = '';
    };
    trigger.click = ()=>{
      const menu = f.addElement(f.document.body,'div',{className:'x-menu'});
      const item = f.addElement(menu,'div',{tid:'MF;mn;'+command});
      item.click = ()=>{
        if (command === 'ascItem') sorters.push({property:'DisplayName',direction:'ASC'});
        else column.locked = true;
        menu.remove();
      };
    };
    const receipt = await run({action:'layout',column_menu:{column:'DisplayName',command}});
    assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
    if (command === 'ascItem') assert.equal(sorters[0].direction,'ASC');
    else assert.equal(receipt.output.data.columns[0].locked,true);
  });
}

for (const [missing,returnToScenario,useActiveController,hasComparisonSync,name] of [
  [true,false,true,true,'refuses a missing second cell before changing the comparison'],
  [false,false,true,true,'keeps the selection after a refused comparison until an explicit return'],
  [false,true,true,true,'awaits comparison synchronization after the snapshot and before returning'],
  [false,true,false,false,'notifies the grid for the current axis when comparison synchronization is unavailable'],
]) test('Cluster Profiles '+name, async ()=>{
  const {f,base,column,control,run,root,scenario} = await clusterFixture();
  const matrix = base.Items.grdInRows;
  const rows = [...matrix.getStore().getData().items,{data:{Index:2,DisplayName:'Two'}}];
  const store = f.makeStore(rows);
  matrix.getStore = ()=>store;
  const canvas = f.addElement(f.document.body,'div',{tid:'MF;TF-1;ModelForm;cmpDiagram'});
  canvas.style.display = 'none';
  scenario.FDiagram = {FmxGraph:{container:canvas}};
  const crumb = f.addElement(root,'div',{tid:'MF;TF-1;Navigation>Сценарий',ext:{_node:{data:{node:f.workflow}}}});
  crumb.rect = {x:38,y:185,width:25,height:25};
  const events = [];
  crumb.click = ()=>{
    events.push('scenario');
    root.remove();
    canvas.style.display = '';
    f.controller.FController = scenario;
  };
  const comparison = control('btnComparison',{pressed:!missing});
  comparison.el.dom.click = ()=>{comparison.pressed = true;};
  base.Items.btnComparison = comparison;
  base.Items.pnlComparison = control('pnlComparison');
  base.Items.grdIndicators = control('grdIndicators',{
    getStore:()=>{
      events.push('snapshot');
      return store;
    },
    getColumns:()=>[{dataIndex:'DisplayName'}],
  });
  const cells = rows.map((row,i)=>{
    const cell = control('comparison-cell-'+row.data.Index).el.dom;
    cell.rect = {x:540,y:80+15*i,width:24,height:15};
    return cell;
  });
  if (missing) cells[1].remove();
  matrix.getView = ()=>({getCell:row=>cells[rows.indexOf(row)]});
  const hit = f.document.elementFromPoint.bind(f.document);
  f.document.elementFromPoint = (x,y)=>x >= 540 && y >= 100 ? f.document.body : hit(x,y);
  let scrolls = 0;
  cells[1].scrollIntoView = ()=>{
    scrolls++;
    for (const cell of cells) cell.rect.y -= 15;
  };
  let controlHeld = false;
  f.page.keyboard = {
    down:async key=>{assert.equal(key,'Control'); controlHeld = true;},
    up:async key=>{assert.equal(key,'Control'); controlHeld = false;},
  };
  const clicks = [];
  const selection = [];
  const controller = {
    FSelectedCellData:selection,
    RemoveCellFromSelection(index) {
      events.push('remove '+index);
      selection.splice(index,1)[0].className = '';
    },
    FireSelectionChangeEvent() {
      events.push('notify');
    },
  };
  if (hasComparisonSync) {
    base.UpdateComparisonSelection = async cells=>{
      events.push('sync started');
      assert.deepEqual([...cells],[]);
      assert.equal(selection.length,0);
      await new Promise(resolve=>setImmediate(resolve));
      events.push('synchronized');
    };
  }
  if (useActiveController) base.FActiveGridController = controller;
  else base.FClustersInRowsGridController = controller;
  for (const [i,cell] of cells.entries()) cell.click = ()=>{
    clicks.push([rows[i].data.Index,controlHeld]);
    selection.push(cell);
    cell.classList.add('bg-clusterprofiles-selection-'+clicks.length);
  };
  const addresses = rows.map(row=>({row:row.data.Index,column:'DisplayName'}));
  const result = await run({action:'compare',cells:addresses,return_to_scenario:returnToScenario});
  assert.deepEqual(clicks,missing ? [] : [[1,false],[2,true]],JSON.stringify(result));
  assert.equal(scrolls,missing ? 0 : 1);
  if (missing) {
    assert.equal(comparison.pressed,false);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'CLUSTER_CELL_UNAVAILABLE');
    assert.equal(result.effect_possible,false);
  } else {
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.data.selected_cells,addresses);
    assert.deepEqual(result.output.data.comparison.indicators.rows,[{DisplayName:'One'},{DisplayName:'Two'}]);
    assert.equal(result.output.returned_to_scenario,returnToScenario);
    const notification = hasComparisonSync ? ['sync started','synchronized'] : ['notify'];
    assert.deepEqual(events,returnToScenario ? ['snapshot','remove 1','remove 0',...notification,'scenario'] : ['snapshot']);
    assert.equal(selection.length,returnToScenario ? 0 : cells.length);
  }

  if (missing || returnToScenario) return;
  const secondField = control('column-2',{dataIndex:'Col2'});
  matrix.getColumns = ()=>[column,secondField];
  const refused = await run({operation_id:'op-2',action:'compare',
    cells:[addresses[0],{...addresses[1],column:'Col2'}],return_to_scenario:false});
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'CLUSTER_COMPARE_ONE_FIELD');
  assert.equal(refused.effect_possible,false);
  assert.equal(refused.cleanup_complete,true);
  assert.deepEqual(events,['snapshot']);
  assert.deepEqual(selection,cells);
  assert.equal(canvas.style.display,'none');

  const read = await run({operation_id:'op-3',action:'read',return_to_scenario:true});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.equal(read.output.returned_to_scenario,true);
  assert.deepEqual(selection,[]);
  assert.deepEqual(events,['snapshot','snapshot','remove 1','remove 0','sync started','synchronized','scenario']);
});

test('Cluster Profiles addresses visible columns in both halves of a locking grid', async ()=>{
  const {f,base,column,sorters,control,run} = await clusterFixture();
  const x = control('column-x',{dataIndex:'Col2',text:'X',locked:false});
  const y = control('column-y',{dataIndex:'Col3',text:'Y'});
  const header = x.el.dom;
  header.querySelector = query=>header.querySelectorAll(query)[0] ?? null;
  const trigger = f.addElement(header,'div',{className:'x-column-header-trigger'});
  trigger.rect = {...header.rect,x:header.rect.x+15,width:10};
  trigger.style.display = 'none';
  const matrix = base.Items.grdInRows;
  const store = matrix.getStore();
  Object.assign(store.getData().items[0].data,{Col2:25,Col3:36});
  store.indexOf = row=>store.getData().items.indexOf(row);
  const cell = control('normal-cell').el.dom;
  cell.click = ()=>cell.classList.add('bg-clusterprofiles-selection-1');
  const locked = [column], normal = [x,y];
  matrix.getColumnManager = ()=>({getColumns:()=>locked});
  matrix.lockedGrid = {headerCt:{getGridColumns:()=>locked}};
  matrix.normalGrid = {headerCt:{getGridColumns:()=>normal},getView:()=>({
    getCellByPosition:({row,column})=>row === 0 && column === 0 ? cell : null,
  })};
  base.Items.btnComparison = {pressed:true};

  const read = await run({action:'read'});
  assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
  assert.deepEqual(read.output.data.columns.map(col=>col.id),['DisplayName','Col2','Col3']);
  assert.deepEqual(read.output.data.matrix.rows,[{Index:1,DisplayName:'One',Col2:25,Col3:36}]);
  const compare = await run({action:'compare',cells:[{row:1,column:'Col2'}]});
  assert.equal(compare.status,'SUCCEEDED',JSON.stringify(compare));
  f.page.mouse.move = async (x,y)=>{
    assert.equal(f.document.elementFromPoint(x,y),header);
    trigger.style.display = '';
  };
  for (const command of ['ascItem','lockItem']) {
    trigger.click = ()=>{
      const menu = f.addElement(f.document.body,'div',{className:'x-menu'});
      const item = f.addElement(menu,'div',{tid:'MF;mn;'+command});
      item.click = ()=>{
        if (command === 'ascItem') sorters.push({property:'Col2',direction:'ASC'});
        else locked.push(normal.shift());
        menu.remove();
        trigger.style.display = 'none';
      };
    };
    const result = await run({action:'layout',column_menu:{column:'Col2',command}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.data.columns.find(col=>col.id === 'Col2').locked,command === 'lockItem');
  }
});

test('Cluster Profiles resolves normal headers by ID or unique label on either axis', async ()=>{
  const {base,column,control,run} = await clusterFixture();
  const rows = base.Items.grdInRows;
  base.Items.grdInColumns = control('grdInColumns',{getStore:rows.getStore,getColumns:()=>[column]});
  base.Items.btnComparison = {pressed:true};
  const cell = control('normal-cell').el.dom;
  cell.click = ()=>cell.classList.add('bg-clusterprofiles-selection-1');
  for (const [gridId,axis] of [['grdInRows','cgpRows'],['grdInColumns','cgpColumns']]) {
    const matrix = base.Items[gridId];
    base.Items.btnClusterGridPosition.activeItem.itemId = axis;
    const prefix = gridId+';grd-1;normalHeaderCt;';
    const x = control(prefix+'Col1',{dataIndex:null,text:'X'});
    const y = control(prefix+'Col2',{dataIndex:null,text:'Y'});
    const number = control(prefix+'Col0',{xtype:'rownumberer',text:'#'});
    matrix.lockedGrid = {headerCt:{getGridColumns:()=>[column]}};
    matrix.normalGrid = {headerCt:{getGridColumns:()=>[number,x,y]},getView:()=>({
      getCell:(row,col)=>col === x ? cell : null,
    })};
    const read = await run({action:'read'});
    assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
    assert.deepEqual(read.output.data.columns.slice(1),[
      {id:'Col1',label:'X',locked:false},{id:'Col2',label:'Y',locked:false},
    ]);
    for (const id of ['Col1','X']) {
      const result = await run({action:'compare',cells:[{row:1,column:id}]});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    }
  }
});

for (const [row,column] of [[1,'Col1'],[1,'Col2'],[2,'Col1']]) test(
  'Cluster Profiles verifies row and minor selection for '+row+'/'+column, async ()=>{
    const {f,base,control,run} = await clusterFixture();
    base.Items.btnComparison = {pressed:true};
    const records = [1,2].map(Index=>({data:{Index}}));
    const grid = base.Items.grdInRows;
    const columns = ['Col1','Col2'].map(dataIndex=>control(dataIndex,{dataIndex}));
    grid.getStore = ()=>f.makeStore(records);
    grid.getColumns = ()=>columns;
    const cells = records.map((record,i)=>{
      const tr = f.addElement(f.document.body,'tr',{className:i ? '' : 'bg-clusterprofiles-selection-1'});
      return columns.map((col,j)=>{
        const td = f.addElement(tr,'td',{className:j ? '' : 'bg-clusterprofiles-selection-minor'});
        td.rect = {x:400+30*j,y:70+25*i,width:25,height:20};
        td.click = ()=>{};
        return td;
      });
    });
    grid.getView = ()=>({getCell:(record,col)=>cells[records.indexOf(record)][columns.indexOf(col)]});
    let waits = 0;
    f.page.waitForTimeout = async ()=>{
      assert.equal(++waits,1);
      const target = cells[row-1][column === 'Col1' ? 0 : 1];
      target.classList.add('bg-clusterprofiles-selection-minor');
      target.closest('tr').classList.add('bg-clusterprofiles-selection-1');
    };
    const result = await run({action:'compare',cells:[{row,column}]});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(waits,row === 1 && column === 'Col1' ? 0 : 1);
  });

test('Cluster Profiles verifies sorting and locking on a header without a data index', async ()=>{
  const {f,base,column,sorters,control,run} = await clusterFixture();
  const x = control('grdInRows;grd-1;normalHeaderCt;Col1',{dataIndex:null,text:'X'});
  const header = x.el.dom;
  header.querySelector = selector=>header.querySelectorAll(selector)[0] ?? null;
  const trigger = f.addElement(header,'div',{className:'x-column-header-trigger'});
  trigger.rect = {...header.rect,x:header.rect.x+15,width:10};
  const grid = base.Items.grdInRows;
  const locked = [column], normal = [x];
  grid.lockedGrid = {headerCt:{getGridColumns:()=>locked}};
  grid.normalGrid = {headerCt:{getGridColumns:()=>normal}};
  sorters.push({direction:'ASC'});
  for (const command of ['ascItem','descItem','clearItem','lockItem','unlockItem']) {
    trigger.style.display = 'none';
    f.page.mouse.move = async (x,y)=>{
      assert.equal(f.document.elementFromPoint(x,y),header);
      trigger.style.display = '';
    };
    trigger.click = ()=>{
      const menu = f.addElement(f.document.body,'div',{className:'x-menu'});
      const item = f.addElement(menu,'div',{tid:'MF;mn;'+command});
      item.click = ()=>{
        if (command === 'ascItem') {
          x.sortState = 'ASC';
          header.classList.add('x-column-header-sort-ASC');
        }
        if (command === 'descItem') {
          x.sortState = null;
          header.classList.remove('x-column-header-sort-ASC');
          header.classList.add('x-column-header-sort-DESC');
        }
        if (command === 'clearItem') header.classList.remove('x-column-header-sort-DESC');
        if (command === 'lockItem') locked.push(normal.pop());
        if (command === 'unlockItem') normal.push(locked.pop());
        menu.remove();
        trigger.style.display = 'none';
      };
    };
    const result = await run({action:'layout',column_menu:{column:'Col1',command}});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.data.columns.find(col=>col.id === 'Col1').locked,command === 'lockItem');
  }
});

function bufferedDetailStore(rows,count = 12,total = count) {
  return {
    isLoading:()=>false,isLoaded:()=>false,getRange:()=>[],getCount:()=>count,
    getTotalCount:()=>total,getAt:index=>rows[index],
  };
}

test('Cluster Profiles waits for a buffered browse window and reads the unloaded tail', async ()=>{
  const {f,grids,run} = await clusterDetailModesFixture();
  const rows = Array.from({length:12},(_,Value)=>({data:{Value}}));
  const pending = rows[4];
  rows[4] = undefined;
  grids.get('dtBrowse').store = bufferedDetailStore(rows,12,16);
  let waits = 0;
  f.page.waitForTimeout = async ()=>{
    assert.equal(++waits,1);
    rows[4] = pending;
  };
  const read = (offset,limit)=>run({action:'detail',mode:'dtBrowse',row_offset:offset,max_rows:limit});
  const result = await read(3,2);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(waits,1);
  assert.deepEqual(result.output.data.detailing,{
    rows:[{Value:3},{Value:4}],row_offset:3,row_count:16,rows_truncated:true,
  });
  const tail = await read(13,2);
  assert.equal(tail.status,'SUCCEEDED',JSON.stringify(tail));
  assert.deepEqual(tail.output.data.detailing,{rows:[],row_offset:13,row_count:16,rows_truncated:true});
});

async function bufferedClusterChange(compareWindow, nextCount = 12) {
  const {f,base,control,run,grids,detail} = await clusterDetailModesFixture();
  const browse = grids.get('dtBrowse');
  const buffered = (cluster,count = 12)=>Array.from({length:count},(_,i)=>({data:{Value:cluster+'-'+i}}));
  browse.store = bufferedDetailStore(buffered('C1'));
  const matrix = base.Items.grdInRows;
  const records = [{data:{Index:1}},{data:{Index:2}}];
  matrix.getStore = ()=>f.makeStore(records);
  const cell = control('matrix-cell').el.dom;
  matrix.getView = ()=>({getCell:row=>row === records[1] ? cell : null});
  cell.click = ()=>{
    cell.classList.add('bg-clusterprofiles-selection-1');
    grids.get('dtForm').store = f.makeStore([{data:{Value:'C2'}}]);
  };

  await detail('dtForm','C1');
  const compare = await run({action:'compare',cells:[{row:2,column:'DisplayName'}],...compareWindow});
  assert.equal(compare.status,'SUCCEEDED',JSON.stringify(compare));
  let waits = 0;
  f.page.waitForTimeout = async ()=>{
    assert.equal(++waits,1);
    browse.store = bufferedDetailStore(buffered('C2',nextCount),nextCount);
  };
  return async (detailWindow,expected)=>{
    const receipt = await run({action:'detail',mode:'dtBrowse',...detailWindow});
    assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
    assert.deepEqual(receipt.output.data.detailing,expected);
    assert.equal(waits,1);
  };
}

const shortBrowseWindow = {row_offset:3,max_rows:2};
const shortBrowseResult = {
  rows:[{Value:'C2-3'},{Value:'C2-4'}],row_offset:3,row_count:12,rows_truncated:true,
};

test('Cluster Profiles rejects a stale hidden buffered window after a cluster change in form mode', async ()=>{
  const browse = await bufferedClusterChange(shortBrowseWindow);
  await browse(shortBrowseWindow,shortBrowseResult);
});

test('Cluster Profiles waits for the new buffered cluster when the browse window changes', async t=>{
  await t.test('default window to offset 3 and limit 2', async ()=>{
    const browse = await bufferedClusterChange({});
    await browse(shortBrowseWindow,shortBrowseResult);
  });
  await t.test('offset 3 and limit 2 to the default window', async ()=>{
    const browse = await bufferedClusterChange(shortBrowseWindow);
    await browse({},{
      rows:Array.from({length:10},(_,i)=>({Value:'C2-'+i})),
      row_offset:0,row_count:12,rows_truncated:true,
    });
  });
});

test('Cluster Profiles waits for the new buffered cluster when the old tail page is empty', async t=>{
  const tail = {row_offset:13,max_rows:2};
  const expected = {rows:[{Value:'C2-13'}],row_offset:13,row_count:14,rows_truncated:true};
  await t.test('compare with the tail offset', async ()=>{
    const browse = await bufferedClusterChange(tail,14);
    await browse(tail,expected);
  });
  await t.test('compare with the default window', async ()=>{
    const browse = await bufferedClusterChange({},14);
    await browse(tail,expected);
  });
});

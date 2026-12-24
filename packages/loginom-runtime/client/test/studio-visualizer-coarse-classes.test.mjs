import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('Coarse Classes admits actual statistics only for the statistics action', () => {
  const op = findStudioOp('dock_visualizer_coarse_classes');
  const f = createStudioFixture();
  const request = {operation_id:'op-1', document_id:'doc-1', workflow_id:'wf-1', node_id:'node-1',
    action:'statistics', sample:'actual'};
  assert.equal(op?.prepare(request, f.workspaceContext).parameters.sample, 'actual');
  assert.throws(()=>op.prepare({...request,action:'read'},f.workspaceContext),/INVALID_ACTION_OPTIONS/);
});

async function coarseFixture() {
  const {runInNewContext} = await import('node:vm');
  const op = findStudioOp('dock_visualizer_coarse_classes');
  const f = createStudioFixture();
  const view_id = '11111111-1111-4111-8111-111111111111';
  const port_id = '22222222-2222-4222-8222-222222222222';
  const tid = 'MF;TF-1;ViewsForm';
  const root = f.addElement(f.document.body,'div',{tid});
  const scope = f.addElement(root,'div',{tid:tid+';CoarseClassesView'});
  const nested = f.addElement(scope,'div',{tid:tid+';CoarseClassesView;CoarseClassesViewer'});
  const port = f.addElement(root,'div',{tid:tid+';cntPorts;'+port_id});
  const node = {FGuid:'node-1',data:{}};
  const field = {data:{DisplayName:'Field',TotalIV:0.9,ActualTotalIV:0.8,Significance:0.4,IsLocked:true}};
  const bin = {data:{Index:-1,Mark:'NULL',ActualTotal:0}};
  const panel = {el:{dom:port}};
  const dom = el=>({el:{dom:el}});
  class ViewsForm {}
  class CoarseClassesViewVendor {}
  class CoarseClassesView {}
  const sidebar = f.addElement(nested,'div');
  const intervals = f.addElement(nested,'div');
  const viewer = {FView:dom(nested),ActualStatLoaded:false,Items:{
    grdUsedColumns:{el:dom(sidebar).el,getStore:()=>f.makeStore([field]),
      getSelectionModel:()=>({getSelection:()=>[field]})},
    grdBinning:{el:dom(intervals).el,getStore:()=>f.makeStore([bin]),getColumns:()=>[{dataIndex:'ActualTotal'}]},
    btnClassParamsViewMode:{activeItem:{itemId:'mniActual'}},
  }};
  const base = Object.assign(new CoarseClassesView(),{FView:dom(scope),FStatus:4,Items:{cntView:{}},
    FCoarseClassViewer:viewer});
  const scenario = f.controller.FController;
  f.controller.FController = Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FActiveViewGuid:view_id,
    FPortList:{[port_id]:{Type:1,Panel:panel}},
    FViewDescList:{[view_id]:{PortPanel:panel,Vendor:new CoarseClassesViewVendor(),BaseView:base}},
  });
  f.prepReceipt.chartManageBinding = {node,session:{controller:f.controller}};
  const canvas = f.addElement(f.document.body,'div',{tid:'MF;TF-1;ModelForm;cmpDiagram'});
  canvas.style.display = 'none';
  const crumb = f.addElement(root,'div',{tid:'MF;TF-1;Navigation>Сценарий',ext:{_node:{data:{node:f.workflow}}}});
  crumb.click = ()=>{
    root.remove();
    canvas.style.display = '';
    f.controller.FController = scenario;
  };
  scenario.FDiagram = {FmxGraph:{container:canvas}};
  f.page.evaluate = async code=>structuredClone(await runInNewContext(code,f.globals));
  f.page.mouse = {click:async (x,y)=>f.document.elementFromPoint(x,y).click()};
  const run = async (options,clock=Date)=>{
    const admitted = op.prepare({operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
      view_guid:view_id,return_to_scenario:false,...options},f.workspaceContext);
    const task = {...admitted.browserTask,operationId:'op-1',deadline:clock.now()+15000};
    const receipt = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page,Date:clock}));
    op.validateReceipt(admitted,receipt);
    return receipt;
  };
  return {f,viewer,bin,nested,run};
}

test('Coarse Classes reads the nested viewer after actual statistics finish loading', async ()=>{
  const {f,viewer,bin,run} = await coarseFixture();
  let waits = 0;
  f.page.waitForTimeout = async ()=>{
    assert.equal(++waits,1);
    bin.data.ActualTotal = 10;
    viewer.ActualStatLoaded = true;
  };
  const receipt = await run({action:'statistics',sample:'actual'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(waits,1);
  assert.equal(receipt.output.data.actual_stat_loaded,true);
  assert.deepEqual(receipt.output.data.intervals.rows,[{Index:-1,Mark:'NULL',ActualTotal:10}]);
  assert.equal(receipt.output.data.fields.rows[0].IsLocked,true);
});

for (const local of [false,true]) test('Coarse Classes waits for new intervals and repaint'+
  (local ? ' with a suffixed viewer and local field store' : ''), async ()=>{
  const {f,viewer,nested,run} = await coarseFixture();
  const disc = {data:{DisplayName:'Disc'}}, continuous = {data:{DisplayName:'ContFloat'}};
  const oldBin = {data:{Index:0,Mark:'[A]',Total:12}};
  const newBin = {data:{Index:1,Mark:'(0, 10]',LowBorder:0,HighBorder:10,Total:11}};
  const node = f.addElement(nested,'div',{text:'[A] 12'});
  const summary = f.addElement(nested,'div',{
    tid:nested.getAttribute('data-tid')+';grdBinning;summaryBar',text:'12',
  });
  let selected = disc, rows = [oldBin], waits = 0;
  const {grdUsedColumns,grdBinning,btnClassParamsViewMode} = viewer.Items;
  btnClassParamsViewMode.activeItem.itemId = 'mniTrained';
  if (local) nested.setAttribute('data-tid',nested.getAttribute('data-tid')+'-1');
  grdUsedColumns.getStore = ()=>({...f.makeStore([disc,continuous],{loaded:!local}),getRange:()=>[disc,continuous]});
  grdUsedColumns.getSelectionModel = ()=>({getSelection:()=>[selected],select:field=>{selected = field;}});
  grdBinning.getStore = ()=>f.makeStore(rows);
  grdBinning.getColumns = ()=>[{dataIndex:'Total'}];
  grdBinning.getView = ()=>({getNodes:()=>[node]});
  f.page.waitForTimeout = async ()=>{
    assert.ok(++waits <= 5,'Expected the new grid to settle');
    if (waits === 1) rows = [newBin];
    if (waits === 2) {
      node.textContent = '(0, 10] 11';
      summary.textContent = '11';
    }
  };
  const receipt = await run({action:'field',field:'ContFloat'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.data.selected_field,'ContFloat');
  assert.deepEqual(receipt.output.data.fields.rows,[disc.data,continuous.data]);
  assert.deepEqual(receipt.output.data.intervals.rows,[newBin.data]);
  assert.equal(receipt.output.data.summary,'11');
  assert.equal(waits,3);
});

test('Coarse Classes refuses a collapsed fine picker before recording any effect', async ()=>{
  const {f,viewer,run} = await coarseFixture();
  const choice = viewer.Items.grdUsedColumns.getSelectionModel().getSelection()[0];
  const combo = f.addElement(viewer.FView.el.dom,'div',{tid:'cbbUsedColumns',ext:{
    getStore:()=>f.makeStore([choice]),select:()=>assert.fail('The hidden picker was used'),
  }});
  combo.style.display = 'none';
  const result = await run({action:'field',field:'Field',field_source:'fine_chart'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.error.code,'COARSE_FIELD_PICKER_UNAVAILABLE');
});

test('Coarse Classes reports no selected field when the expanded picker has no selection', async ()=>{
  const {f,viewer,nested,run} = await coarseFixture();
  const {grdUsedColumns,btnClassParamsViewMode} = viewer.Items;
  btnClassParamsViewMode.activeItem.itemId = 'mniTrained';
  grdUsedColumns.getSelectionModel().getSelection()[0].data.DisplayName = 'Z';
  grdUsedColumns.el.dom.style.display = 'none';
  f.addElement(nested,'div',{tid:'cbbUsedColumns',ext:{getSelection:()=>null,getRawValue:()=>''}});
  const result = await run({action:'read'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.selected_field,null);
});

for (const [valueField,plot,staleField,manualCollapse] of [
  ['DisplayName','layers'],['text','text'],['DisplayName','empty'],['text','unchanged labels'],
  ['text','unchanged labels',true],['text','unchanged labels',false,true],
]) test(
  staleField ? 'Coarse Classes refuses a stale fine picker even after the intervals refresh'
    : manualCollapse ? 'Coarse Classes follows the sidebar after a manual fine chart collapse'
    : 'Coarse Classes verifies the fine chart, intervals and sidebar after selecting W with '+plot, async ()=>{
  const {f,viewer,nested,run} = await coarseFixture();
  const [z,w] = ['Z','W'].map(DisplayName=>({data:{DisplayName}}));
  const {grdUsedColumns,grdBinning} = viewer.Items;
  viewer.Items.btnClassParamsViewMode.activeItem.itemId = 'mniTrained';
  const options = valueField === 'text' ? ['Z','W'].map(text=>({data:{text}})) : [z,w];
  let selected = z, option = options[0], rows = [{data:{Index:0,Mark:'Z range'}}], dispatched = 0, waits = 0;
  let collapsing = false;
  grdUsedColumns.getStore = ()=>f.makeStore([z,w]);
  grdUsedColumns.getSelectionModel = ()=>({
    getSelection:()=>[selected],
    select:field=>{
      selected = field;
      rows = [{data:{Index:0,Mark:field.data.DisplayName+' range'}}];
    },
  });
  grdBinning.getStore = ()=>f.makeStore(rows);
  const control = (parent,id,ext={})=>{
    const el = f.addElement(parent,'div',{tid:id,ext});
    el.rect = {x:150+25*parent.children.length,y:70,width:20,height:20};
    return el;
  };
  const chart = control(nested,'cntFineClassesChart');
  const svg = f.addElement(chart,'svg',{className:'main-svg'});
  const tick = plot === 'layers' && f.addElement(svg,'g',{className:'xtick'});
  const unchanged = plot === 'unchanged labels';
  const axesLabels = ['Доля','WoE','IV','Начальный класс'];
  const hasExtraAxes = plot === 'layers' || plot === 'empty';
  const label = plot === 'empty' || unchanged ? null : f.addElement(tick || svg,'text',{text:'Z'});
  if (unchanged) for (const text of axesLabels) f.addElement(svg,'text',{text});
  if (hasExtraAxes) {
    const axes = f.addElement(chart,'svg',{className:'main-svg'});
    f.addElement(axes,'text',{text:'Начальный класс'});
    f.addElement(chart,'svg',{className:'main-svg'});
    grdBinning.el.dom.style.display = 'none';
    const stale = f.addElement(grdBinning.el.dom,'div',{text:'Z range'});
    grdBinning.getView = ()=>({getNodes:()=>[stale]});
  }
  const trace = plot === 'layers' && f.addElement(svg,'g',{className:'trace'});
  const bar = trace && f.addElement(trace,'path');
  if (bar) {
    bar.setAttribute('d','M0,1');
    const queryAll = svg.querySelectorAll.bind(svg);
    svg.querySelectorAll = query=>{
      if (query === '.xtick text') return [label];
      if (query.startsWith('g.trace path')) return [bar];
      return queryAll(query);
    };
  }
  chart.querySelector = query=>chart.querySelectorAll(query)[0];
  const status = control(nested,'lblStatus');
  status.style.display = 'none';
  const combo = control(nested,'cbbUsedColumns',{
    valueField,displayField:valueField,getValue:()=>option?.data[valueField],getSelection:()=>option,
    getStore:()=>f.makeStore(options),select:value=>{option = value;},
    fireEvent:(event,cmp,value)=>{
      assert.equal(event,'select');
      assert.equal(value,options[1]);
      dispatched++;
      status.style.display = '';
    },
  });
  const expand = control(nested,'btnExpandFineChart'), collapse = control(nested,'btnCollapseFineChart');
  combo.style.display = collapse.style.display = 'none';
  expand.click = ()=>{
    grdUsedColumns.el.dom.style.display = 'none';
    expand.style.display = 'none';
    combo.style.display = collapse.style.display = '';
  };
  collapse.click = ()=>{
    collapsing = true;
    grdUsedColumns.el.dom.style.display = '';
    combo.style.display = collapse.style.display = 'none';
    expand.style.display = '';
  };
  f.page.mouse = {click:async (x,y)=>f.document.elementFromPoint(x,y).click()};
  let now = Date.now();
  const clock = class extends Date { static now() { return now; } };
  f.page.waitForTimeout = async ()=>{
    assert.equal(dispatched,1);
    now += 1000;
    if (collapsing) { selected = w; return; }
    if (++waits === 1) {
      status.style.display = 'none';
      if (staleField) option = options[0];
    }
    if (waits === 3) rows = [{data:{Index:1,Mark:'W range'}}];
    if (waits === 4 && label) {
      label.textContent = 'W';
      if (bar) bar.setAttribute('d','M0,2');
    }
  };
  const layout = expanded=>run({action:'layout',chart:{kind:'fine',expanded}},clock);
  assert.equal((await layout(true)).status,'SUCCEEDED');
  const result = await run({action:'field',field:'W',field_source:'fine_chart'},clock);
  if (staleField) {
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'ML_VISUALIZER_UNCONFIRMED');
    assert.match(result.error.message,/stage=detail_snapshot/);
    assert.deepEqual(result.output,{});
    return;
  }
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.selected_field,'W');
  assert.equal(selected,z);
  assert.equal(result.output.data.viewer_ready,true);
  assert.deepEqual(result.output.data.intervals.rows,[{Index:1,Mark:'W range'}]);
  assert.deepEqual(result.output.data.charts.fine.labels,unchanged ? axesLabels : [
    ...(label ? ['W'] : []),...(hasExtraAxes ? ['Начальный класс'] : []),
  ]);
  assert.equal(waits,label ? 5 : 4);
  if (manualCollapse) {
    collapse.click();
    await f.page.waitForTimeout();
    assert.equal(selected,w);
    grdUsedColumns.getSelectionModel().select(z);
    for (const request of [{action:'read'},{action:'statistics',sample:'trained'}]) {
      const followup = await run(request,clock);
      assert.equal(followup.status,'SUCCEEDED',JSON.stringify(followup));
      assert.deepEqual(followup.output.data.intervals.rows,[{Index:0,Mark:'Z range'}]);
      assert.equal(followup.output.data.selected_field,'Z',request.action);
    }
    option = null;
    expand.click();
    const reopened = await run({action:'read'},clock);
    assert.equal(reopened.status,'SUCCEEDED',JSON.stringify(reopened));
    assert.equal(reopened.output.data.selected_field,null);
    return;
  }
  if (unchanged) {
    for (const request of [{action:'read'},{action:'statistics',sample:'trained'}]) {
      const followup = await run(request,clock);
      assert.equal(followup.status,'SUCCEEDED',JSON.stringify(followup));
      assert.deepEqual(followup.output.data.intervals.rows,[{Index:1,Mark:'W range'}]);
      assert.equal(followup.output.data.selected_field,'W',request.action);
    }
    combo.style.display = 'none';
    option = options[0];
    const pickerUnavailable = await run({action:'read'},clock);
    assert.equal(pickerUnavailable.status,'SUCCEEDED',JSON.stringify(pickerUnavailable));
    assert.equal(pickerUnavailable.output.data.selected_field,'W');
    assert.deepEqual(pickerUnavailable.output.data.intervals.rows,[{Index:1,Mark:'W range'}]);
  }
  const collapsed = await layout(false);
  assert.equal(collapsed.status,'SUCCEEDED',JSON.stringify(collapsed));
  assert.equal(collapsed.output.data.selected_field,'W');
  assert.deepEqual(collapsed.output.data.intervals.rows,[{Index:1,Mark:'W range'}]);
  assert.equal(selected,w);
});

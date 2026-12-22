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
  const viewer = {FView:dom(nested),ActualStatLoaded:false,Items:{
    grdUsedColumns:{el:dom(sidebar).el,getStore:()=>f.makeStore([field]),
      getSelectionModel:()=>({getSelection:()=>[field]})},
    grdBinning:{getStore:()=>f.makeStore([bin]),getColumns:()=>[{dataIndex:'ActualTotal'}]},
    btnClassParamsViewMode:{activeItem:{itemId:'mniActual'}},
  }};
  const base = Object.assign(new CoarseClassesView(),{FView:dom(scope),FStatus:4,Items:{cntView:{}},
    FCoarseClassViewer:viewer});
  f.controller.FController = Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FActiveViewGuid:view_id,
    FPortList:{[port_id]:{Type:1,Panel:panel}},
    FViewDescList:{[view_id]:{PortPanel:panel,Vendor:new CoarseClassesViewVendor(),BaseView:base}},
  });
  f.prepReceipt.chartManageBinding = {node,session:{controller:f.controller}};
  f.page.evaluate = async code=>structuredClone(await runInNewContext(code,f.globals));
  const run = async options=>{
    const admitted = op.prepare({operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
      view_guid:view_id,return_to_scenario:false,...options},f.workspaceContext);
    const task = {...admitted.browserTask,operationId:'op-1',deadline:Date.now()+15000};
    const receipt = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page}));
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
});

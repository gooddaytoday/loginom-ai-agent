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
  f.controller.FController = Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(root),FActiveViewGuid:view_id,
    FPortList:{[port_id]:{Type:1,Panel:panel}},
    FViewDescList:{[view_id]:{PortPanel:panel,Vendor:new ClusterProfilesViewVendor(),BaseView:base}},
  });
  f.prepReceipt.chartManageBinding = {node,session:{controller:f.controller}};
  f.page.evaluate = async code=>structuredClone(await runInNewContext(code,f.globals));
  f.page.mouse = {click:async (x,y)=>f.document.elementFromPoint(x,y).click()};
  f.page.waitForTimeout = async ()=>assert.fail('The observed controls should settle synchronously');
  const run = async options=>{
    const admitted = op.prepare({operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
      view_guid:view_id,return_to_scenario:false,...options},f.workspaceContext);
    const task = {...admitted.browserTask,operationId:'op-1',deadline:Date.now()+15000};
    const receipt = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page}));
    op.validateReceipt(admitted,receipt);
    return receipt;
  };
  return {f,base,header,column,sorters,control,run};
}

test('Cluster Profiles enables the range editor by releasing the pressed filter button', async () => {
  const ui = await clusterFixture();
  const receipt = await ui.run({action:'filter',range:{target:'cell',enabled:true,min:2,max:30}});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.data.ranges.cell.enabled,true);
  assert.deepEqual(receipt.output.data.ranges.cell.limits.map(l=>[l.value,l.disabled]),[[2,false],[30,false]]);
});

for (const [mode,gridId] of [
  ['dtBrowse','EmbeddedBrowseView-1;grdData'],
  ['dtForm','EmbeddedBrowseForm-2;grdDataDetail'],
  ['dtStatistics','EmbeddedStatView-3;grdStatisticsInColumns'],
]) test('Cluster Profiles reads '+mode+' from a suffixed grid with local rows', async ()=>{
  const {f,base,control,run} = await clusterFixture();
  const panel = base.Items.pnlDetailing = control('pnlDetailing');
  base.Items.btnDetailing = {pressed:true};
  base.Items.btnDetailingType = {activeItem:{itemId:mode}};
  const grid = control('pnlDetailing;'+gridId,{
    getStore:()=>f.makeStore([{data:{Value:{Value:17,ValueText:'17'}}}],{loaded:false,totalCount:3}),
    getColumns:()=>[{dataIndex:'Value'}],
  });
  panel.el.dom.appendChild(grid.el.dom);
  const receipt = await run({action:'detail',mode});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.data.detail_mode,mode);
  assert.deepEqual(receipt.output.data.detailing,{rows:[{Value:17}],row_count:3,row_offset:0,rows_truncated:true});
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

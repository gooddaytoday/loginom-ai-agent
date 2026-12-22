import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

test('Dock admits the six ML vendors through the prepared scenario', () => {
  const op = findStudioOp('dock_visualizer_ml_manage');
  assert.equal(op?.action.action_key, 'visualizer.ml.manage');
  assert.deepEqual(op.tool.inputSchema.properties.kind.enum, [
    'duplicates', 'cluster_profiles', 'coarse_classes', 'lin_regression_report',
    'log_regression_report', 'binary_classification',
  ]);
  const request = {operation_id:'op-1', document_id:'doc-1', workflow_id:'wf-1', node_id:'node-1', action:'catalog'};
  assert.equal(op.prepare(request, createStudioFixture().workspaceContext).parameters.return_to_scenario, true);
  assert.throws(() => op.prepare(request, createStudioFixture({readOnly:true}).workspaceContext));
});

test('Delete All confirms on the selected node and verifies both port inventories are empty', async () => {
  const ui = managementFixture();
  const result = await ui.run('card_delete_all',{confirm_all:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.deleted_total,2);
  assert.deepEqual(result.output.data.affected_ports,[
    {port_guid:ui.component,deleted_total:1},{port_guid:ui.table,deleted_total:1},
  ]);
  assert.equal(result.output.returned_to_scenario,true);
  assert.equal(result.output.wizard+result.output.save+result.output.save_as,0);
  assert.deepEqual(Object.keys(ui.views.FViewDescList),[]);
});

test('Copy and Cut readiness use the exact buffer and restore a consumed Cut', async () => {
  const ui = managementFixture();
  const result = await ui.run('card_cut',{view_guid:ui.cardId});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.cut,true);
  assert.equal(ui.buffer()?.Cut,true);
  assert.deepEqual(ui.warmed(),[ui.f.workflow]);
  assert.ok(ui.views.FViewDescList[ui.cardId]);
});

test('Adding an ML vendor to the tabular port verifies Studio’s incompatibility dialog', async () => {
  const ui = managementFixture();
  const result = await ui.run('card_add',{port:ui.table,kind:'duplicates'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.compatible,false);
  assert.equal(result.effect_possible,false);
  assert.equal(Object.keys(ui.views.FViewDescList).length,2);
});

for (const action of ['report_show','report_reload']) {
  test(action+' returns from ReportsForm to the scenario', async ()=>{
    const ui = managementFixture({withReport:true});
    const result = await ui.run(action,{view_guid:ui.cardId,return_to_scenario:true});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.returned_to_scenario,true);
    assert.equal(result.output.data.in_reports,true);
    assert.equal(ui.f.controller.Node.data.node,ui.f.workflow);
    if (action === 'report_reload') assert.equal(result.output.data.reloaded,true);
  });
}

test('Duplicates create_if_missing opens a card from the collapsed Common catalog', async ()=>{
  const ui = managementFixture({emptyComponent:true});
  const result = await ui.run('read',{create_if_missing:true,allow_untrained:true,return_to_scenario:false},
    'dock_visualizer_duplicates');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.created,true);
  assert.equal(result.output.data.view_guid,ui.cardId);
  assert.equal(ui.views.FActiveViewGuid,ui.cardId);
});

function managementFixture({emptyComponent=false,withReport=false}={}) {
  const f = createStudioFixture();
  const prefix = 'MF;TF-1';
  const base = prefix+';ViewsForm';
  const graphTid = prefix+';ModelForm;cmpDiagram';
  const nodeTid = prefix+';Graph;node-1';
  const component = '11111111-1111-4111-8111-111111111111';
  const table = '22222222-2222-4222-8222-222222222222';
  const cardId = '33333333-3333-4333-8333-333333333333';
  const tableId = '44444444-4444-4444-8444-444444444444';
  const scenario = f.controller.FController;
  const body = f.document.body;
  let index = 0, selected = null, vendorSelected = [], buffer, waits = 0;
  const warmed = [];
  const dom = el=>({el:{dom:el}});
  const element = (parent,tid,click,text='',ext={})=>{
    const el = f.addElement(parent,'div',{tid,ext,text});
    el.rect = {x:20+index++*28,y:80,width:24,height:22};
    el.click = click;
    el.querySelector = query=>el.querySelectorAll(query)[0] ?? null;
    return el;
  };
  const graph = element(body,graphTid);
  const viewsRoot = element(body,base);
  const viewsCrumb = prefix+';Navigation>Сценарий';
  element(viewsRoot,viewsCrumb,()=>{
    viewsRoot.remove();
    body.appendChild(graph);
    f.controller.FController = scenario;
  },'Сценарий',{_node:{data:{node:f.workflow}}});
  f.workspaceContext.studioWorkspace.metadata.workflowRef.navigation_path = [{tid:viewsCrumb}];
  const node = {FGuid:'node-1',FCell:{},data:{}};
  const drawing = element(graph,nodeTid,()=>{ selected = node.FCell; });
  class ViewsForm {}
  class DuplicatesViewVendor {}
  class BrowseViewVendor {}
  const port = element(viewsRoot,base+';cntPorts;'+component);
  const tabular = element(viewsRoot,base+';cntPorts;'+table);
  const componentPanel = dom(port);
  const tablePanel = dom(tabular);
  const sourceCard = element(port,base+';ViewerCard-1');
  const sourceName = element(sourceCard,base+';ViewerCard-1;dspViewerDisplayName',()=>{},'Дубликаты');
  const dataCard = element(tabular,base+';ViewerCard-2');
  element(dataCard,base+';ViewerCard-2;dspViewerDisplayName',()=>{},'Таблица');
  const tree = element(viewsRoot,base+';pnlVendors');
  const row = element(tree,base+';vendor-row');
  row.className = 'x-grid-item';
  const record = {data:{iconCls:'bg-vendor-icon-duplicatesview',vendor:{}}};
  element(row,base+';vendor;TreeText',()=>{vendorSelected = [record];},'Дубликаты и противоречия');
  const button = (tid,fn)=>f.components.get(element(viewsRoot,base+';'+tid,fn).id);
  const views = Object.assign(new ViewsForm(),{
    FModelNode:node.data,FView:dom(viewsRoot),FCardsContextMenu:{},
    FPortList:{[component]:{Type:1,Panel:componentPanel},[table]:{Type:0,Panel:tablePanel}},
    FViewDescList:{
      [cardId]:{PortPanel:componentPanel,Vendor:new DuplicatesViewVendor(),ViewerCard:{FView:dom(sourceCard)}},
      [tableId]:{PortPanel:tablePanel,Vendor:new BrowseViewVendor(),ViewerCard:{FView:dom(dataCard)}},
    },
    Items:{pnlVendors:{el:{dom:tree},getView:()=>({getRecord:()=>record}),
      getSelectionModel:()=>({getSelection:()=>vendorSelected})}},
  });
  const confirm = (kind,message,done)=>{
    const modal = element(body,'msgbox',undefined,message,{modal:true});
    modal.className = 'x-message-box';
    element(modal,'msgbox;tlb;'+kind,()=>{ modal.remove(); done?.(); });
  };
  if (emptyComponent) {
    class DuplicatesView {}
    delete views.FViewDescList[cardId];
    sourceCard.remove();
    row.remove();
    const common = {isExpanded:()=>row.parentElement === tree,expand:()=>tree.appendChild(row)};
    views.Items.pnlVendors.getRootNode = ()=>({findChild:()=>({findChild:()=>common})});
    const add = element(port,base+';ViewerAddCard-1',()=>{
      port.appendChild(sourceCard);
      add.remove();
      views.FViewDescList[cardId] = {PortPanel:componentPanel,Vendor:new DuplicatesViewVendor(),
        ViewerCard:{FView:dom(sourceCard)}};
    });
    sourceCard.click = ()=>{
      views.FActiveViewGuid = cardId;
      views.FViewDescList[cardId].BaseView = Object.assign(new DuplicatesView(),{
        FView:dom(element(viewsRoot,base+';DuplicatesView')),FStatus:2,
      });
    };
  }
  if (withReport) {
    class ReportsForm {}
    const reportsNode = {activeNodeCls:'ReportsTreeNode',ParentNode:f.pkg};
    const reportTid = prefix+';ReportsForm';
    const root = element(body,reportTid);
    const card = element(root,reportTid+';ReportAnalyticCard');
    const entry = {FId:'report-1',FStatus:4,FDisplayName:'Дубликаты',FView:dom(card),view_guid:cardId};
    const report = Object.assign(new ReportsForm(),{FView:dom(root),FReportCards:{'report-1':entry}});
    const showMenu = (id,action)=>{
      const menu = element(body,prefix+';mn');
      menu.className = 'x-menu';
      element(menu,prefix+';mn;'+id,()=>{menu.remove(); action();});
    };
    sourceName.click = ()=>showMenu('ShowInReportsItemId',()=>{
      viewsRoot.remove();
      body.appendChild(root);
      f.controller.Node.data.node = reportsNode;
      f.controller.FController = report;
    });
    element(card,reportTid+';ReportAnalyticCard;dspViewerDisplayName',()=>{
      showMenu('btnReloadViewData',()=>{
        entry.FStatus = 3;
        confirm('yes','Перечитать отчет?',()=>{entry.FStatus = 4;});
      });
    },'Дубликаты');
    element(root,viewsCrumb,()=>{
      root.remove();
      body.appendChild(graph);
      f.controller.Node.data.node = f.workflow;
      f.controller.FController = scenario;
    },'Сценарий',{_node:{data:{node:f.workflow}}});
    root.remove();
  }
  element(tabular,base+';ViewerAddCard-8',()=>confirm('ok','Выбран несовместимый с портом визуализатор'));
  views.Items.btnDeleteAll = button('btnDeleteAll',
    ()=>confirm('yes','Удалить все визуализаторы?',()=>{ views.FViewDescList = {}; }));
  views.Items.btnCut = button('btnCut',()=>{
    buffer = {Cut:true,WorkFlow:f.workflow,Nodes:[{get_Guid:()=>cardId}]};
  });
  f.globals.bg.viewers = {common:{ModelViewsClipboard:{
    GetBuffer() { const value = buffer; if (value?.Cut) buffer = null; return value; },
    SetBuffer:value=>{ buffer = value; },
  }}};
  f.globals.bg.objectId = ()=>'fake-object';
  f.globals.bg.selectAsyncValue = (workflow,selector,ready)=>{
    warmed.push(workflow);
    selector(workflow);
    ready();
  };
  element(graph,nodeTid+';Visualizers',()=>{
    graph.remove();
    body.appendChild(viewsRoot);
    f.controller.FController = views;
  });
  viewsRoot.remove();
  scenario.FDiagram = {FNodes:{FCollection:[node]},FmxGraph:{
    container:graph,getSelectionCells:()=>selected ? [selected] : [],
    view:{getState:()=>({shape:{node:drawing}})},
  }};
  f.page.evaluate = async code=>structuredClone(await runInNewContext(code,f.globals));
  f.page.mouse = {click:async (x,y)=>f.document.elementFromPoint(x,y).click?.()};
  f.page.waitForTimeout = async ()=>{ if (++waits > 10) throw Error('Fixture could not settle'); };
  return {
    component,table,cardId,views,f,warmed:()=>warmed,buffer:()=>buffer,
    async run(action,patch,tool='dock_visualizer_ml_manage') {
      const op = findStudioOp(tool);
      const prepared = op.prepare({operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
        action,...patch},f.workspaceContext);
      const task = {...prepared.browserTask,operationId:'op-1',deadline:Date.now()+15000};
      const result = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page}));
      op.validateReceipt(prepared,result);
      return result;
    },
  };
}

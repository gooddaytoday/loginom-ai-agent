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

test('Group paste returns both GUIDs when Studio adds the cards across two polls', async () => {
  const ui = managementFixture({withPaste:true});
  const result = await ui.run('card_paste',{port:ui.component});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.data.pasted_view_guids,ui.pasted);
});

test('Group paste returns the accepted GUID after a partial paste settles', async () => {
  const ui = managementFixture({withPaste:true,partialPaste:true});
  const result = await ui.run('card_paste',{port:ui.component});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.data.pasted_view_guids,ui.pasted.slice(0,1));
  assert.ok(ui.waits() >= 5);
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

for (const reloadMenu of ['enabled','disabled','hidden']) {
  test('Report reload checks execution before opening a '+reloadMenu+' command', async ()=>{
    const ui = managementFixture({withReport:true,nodeStatus:2,reloadMenu});
    const result = await ui.run('report_reload',{view_guid:ui.cardId});
    assert.equal(result.error?.code,'ML_REPORT_RELOAD_REQUIRES_EXECUTION',JSON.stringify(result));
    assert.equal(result.status,'NOT_APPLIED');
    assert.equal(result.effect_possible,false);
    assert.equal(ui.reportsOpened(),0);
    assert.equal(ui.waits(),0);
  });
}

for (const reloadMenu of ['disabled','loading','enabled-with-missing-entry']) {
  test('Report reload refuses '+reloadMenu+' without opening the report or polling the menu', async ()=>{
    const ui = managementFixture({withReport:true,reloadMenu});
    const result = await ui.run('report_reload',{view_guid:ui.cardId});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.message,'VISUALIZER_PREFLIGHT (stage=report_command)');
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,false);
    assert.deepEqual(ui.reportSteps,['menu']);
    assert.equal(ui.waits(),0);
  });
}

for (const group_path of [[],['G']]) {
  test('Report reload opens an unready report once and reloads in '+JSON.stringify(group_path), async ()=>{
    const ui = managementFixture({withReport:true,unopenedReport:true,groupPath:group_path});
    const result = await ui.run('report_reload',{view_guid:ui.cardId,group_path});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.data.reloaded,true);
    assert.deepEqual(result.output.data.group_path,group_path);
    assert.deepEqual(ui.reportSteps,['menu','hide','enter','ready','menu','reload']);
  });
}

test('Report reload refuses a command still disabled after one report opening', async ()=>{
  const ui = managementFixture({withReport:true,unopenedReport:true,reloadMenu:'disabled'});
  const result = await ui.run('report_reload',{view_guid:ui.cardId});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.message,'VISUALIZER_PREFLIGHT (stage=report_command)');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(ui.reportSteps,['menu','hide','enter','ready','menu','hide']);
  assert.equal(ui.waits(),1);
});

for (const reportOnReturn of ['removed','replaced','inactive']) {
  test('Report reload refuses after reopening the group with the report '+reportOnReturn, async ()=>{
    const ui = managementFixture({withReport:true,unopenedReport:true,groupPath:['G'],reportOnReturn});
    const result = await ui.run('report_reload',{view_guid:ui.cardId,group_path:['G']});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,{
      removed:'CHART_REPORT_NOT_FOUND',replaced:'VISUALIZER_PREFLIGHT',inactive:'ML_REPORT_RELOAD_REQUIRES_EXECUTION',
    }[reportOnReturn]);
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(ui.reportSteps,['menu','hide','enter','ready']);
  });
}

test('Report reload refuses when the node becomes inactive while opening the report', async ()=>{
  const ui = managementFixture({withReport:true,unopenedReport:true,deactivateOnOpen:true});
  const result = await ui.run('report_reload',{view_guid:ui.cardId});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.message,'ML_REPORT_RELOAD_REQUIRES_EXECUTION (stage=ml_report_opened)');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(ui.reportSteps,['menu','hide','enter']);
  assert.equal(ui.waits(),0);
});

test('Report reload bounds the wait for an opened report to become ready', async ()=>{
  const ui = managementFixture({withReport:true,unopenedReport:true,reportNeverReady:true});
  const result = await ui.run('report_reload',{view_guid:ui.cardId});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.message,'VISUALIZER_PREFLIGHT (stage=ml_report_opened)');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(ui.reportSteps,['menu','hide','enter']);
  assert.equal(ui.waits(),125);
});

test('Report reload cancels the confirmation after the node becomes inactive', async () => {
  const ui = managementFixture({withReport:true,deactivateOnConfirm:true});
  const result = await ui.run('report_reload',{view_guid:ui.cardId});
  assert.equal(result.error.code,'ML_REPORT_RELOAD_REQUIRES_EXECUTION');
  assert.match(result.error.message,/stage=reload_yes/);
  assert.equal(ui.reloadConfirmed(),false);
  assert.equal(ui.reportsOpened(),1);
  assert.equal(ui.f.controller.Node.data.node,ui.f.workflow);
});

test('A second report reload with no refresh returns unchanged after the quiet window', async ()=>{
  const ui = managementFixture({withReport:true,refreshOnce:true});
  const first = await ui.run('report_reload',{view_guid:ui.cardId});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.output.data.reloaded,true);
  assert.equal(ui.waits(),0);
  const result = await ui.run('report_reload',{view_guid:ui.cardId});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.reloaded,false);
  assert.equal(result.output.data.unchanged,true);
  assert.equal(result.effect_possible,true);
  assert.equal(result.cleanup_complete,true);
  assert.equal(ui.waits()*80,2800);
});

for (const [reload,outcome] of [
  ['synchronous','reloaded'],['heartbeat','unchanged'],['resource','unchanged'],['foreign-card','unchanged'],
  ['native-sync','reloaded'],['native-async','reloaded'],['native-rejection','failed'],['native-other','unchanged'],
  ['native-status','reloaded'],['ajax','reloaded'],['ajax-command','unchanged'],['node-status','unchanged'],
  ['other-group-card','unchanged'],['exception','failed'],['notification','failed'],
  ['card-not-ready','failed'],['node-not-ready','failed'],['pending','failed'],
]) {
  test('Report reload settles and removes its observers after '+reload, async ()=>{
    const ui = managementFixture({withReport:true,reload,
      skipReload:['heartbeat','resource','foreign-card','native-other','ajax-command',
        'node-status','other-group-card'].includes(reload)});
    const descriptor = Object.getOwnPropertyDescriptor(ui.reportEntry(),'FStatus');
    const model = ui.reportModel();
    const methods = ['UpdateVisualizerAsync','DoReportStatusChanged'].map(key=>
      [key,model[key],Object.getOwnPropertyDescriptor(model,key)]);
    const result = await ui.run('report_reload',{view_guid:ui.cardId,return_to_scenario:false});
    assert.equal(result.status,outcome === 'failed' ? 'AMBIGUOUS' : 'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    if (outcome === 'failed') assert.match(result.error.message,/stage=report_reloaded/);
    else {
      assert.equal(result.output.data.reloaded,outcome === 'reloaded');
      assert.equal(result.output.data.unchanged,outcome === 'unchanged' ? true : undefined);
    }
    assert.deepEqual(Object.getOwnPropertyDescriptor(ui.reportEntry(),'FStatus'),
      {...descriptor,value:reload === 'card-not-ready' ? 2 : 4});
    assert.deepEqual(Object.getOwnPropertyDescriptor(ui.reportEntry(),'FView'),ui.viewDescriptor());
    assert.equal(ui.ajaxListeners(),0);
    for (const [key,method,own] of methods) {
      assert.equal(model[key],method);
      assert.deepEqual(Object.getOwnPropertyDescriptor(model,key),own);
    }
    if (['native-async','native-rejection'].includes(reload)) {
      assert.equal(ui.nativeResult(),ui.nativePromise());
      assert.ok(ui.waits() > 0);
    }
  });
}

test('Card open waits for an executed node’s visualizer to become ready', async () => {
  const ui = managementFixture({transientReady:true,nodeStatus:4});
  const result = await ui.run('card_open_check',{view_guid:ui.cardId,return_to_scenario:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.ready,true);
});

test('Duplicates reads the trained card after its transient empty state', async ()=>{
  const ui = managementFixture({transientReady:true});
  const result = await ui.run('read',{view_guid:ui.cardId,allow_untrained:true,return_to_scenario:false},
    'dock_visualizer_duplicates');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.ready,true);
  assert.equal(result.output.data.table.row_count,1);
});

test('Duplicates create_if_missing opens a card from the collapsed Common catalog', async ()=>{
  const ui = managementFixture({emptyComponent:true});
  const result = await ui.run('read',{create_if_missing:true,allow_untrained:true,return_to_scenario:false},
    'dock_visualizer_duplicates');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.created,true);
  assert.equal(result.output.data.view_guid,ui.cardId);
  assert.equal(ui.views.FActiveViewGuid,ui.cardId);
});

test('Duplicates adds and opens a card in a 1280 × 800 viewport after vendor selection settles', async ()=>{
  const ui = managementFixture({emptyComponent:true,compactViewport:true});
  const result = await ui.run('read',{create_if_missing:true,allow_untrained:true,return_to_scenario:false},
    'dock_visualizer_duplicates');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.data.created,true);
  assert.equal(result.output.data.view_guid,ui.cardId);
  assert.equal(ui.views.FActiveViewGuid,ui.cardId);
  assert.equal(ui.waits(),1);
});

function managementFixture({emptyComponent=false,withReport=false,withPaste=false,partialPaste=false,
  transientReady=false,nodeStatus=4,reloadMenu='enabled',deactivateOnConfirm=false,skipReload=false,reload,
  refreshOnce=false,compactViewport=false,unopenedReport=false,groupPath=[],reportOnReturn,
  deactivateOnOpen=false,reportNeverReady=false}={}) {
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
  const pasted = ['55555555-5555-4555-8555-555555555555','66666666-6666-4666-8666-666666666666'];
  let pendingPaste = [], pendingReady, pendingReload, pendingVendor, reloadConfirmed = false, reportsOpened = 0;
  const reportSteps = [];
  let reportEntry, reportModel, viewDescriptor, nativePromise, nativeResult, settleNative;
  const listeners = new Map(), resources = [];
  if (reload) {
    f.globals.Ext.Ajax = {
      on:(event,listener)=>listeners.set(event,listener),
      un:(event,listener)=>{if (listeners.get(event) === listener) listeners.delete(event);},
    };
    f.globals.performance = {now:()=>100,getEntriesByType:()=>resources};
  }
  const dom = el=>({el:{dom:el}});
  const element = (parent,tid,click,text='',ext={})=>{
    const el = f.addElement(parent,'div',{tid,ext,text});
    el.rect = {x:20+index++*28,y:80,width:24,height:22};
    el.click = click;
    el.querySelector = query=>el.querySelectorAll(query)[0] ?? null;
    return el;
  };
  const offscreen = el=>{
    const position = {...el.rect};
    el.rect.y = 810;
    el.scrollIntoView = ()=>{el.rect = position;};
  };
  if (compactViewport) {
    const hit = f.document.elementFromPoint.bind(f.document);
    f.document.elementFromPoint = (x,y)=>x < 1280 && y < 800 ? hit(x,y) : null;
  }
  const graph = element(body,graphTid);
  const viewsRoot = element(body,base);
  const viewsCrumb = prefix+';Navigation>Сценарий';
  element(viewsRoot,viewsCrumb,()=>{
    viewsRoot.remove();
    body.appendChild(graph);
    f.controller.FController = scenario;
  },'Сценарий',{_node:{data:{node:f.workflow}}});
  f.workspaceContext.studioWorkspace.metadata.workflowRef.navigation_path = [{tid:viewsCrumb}];
  const node = {FGuid:'node-1',FCell:{},data:{Status:emptyComponent ? 2 : nodeStatus}};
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
  const vendor = element(row,base+';vendor;TreeText',()=>{
    if (compactViewport) pendingVendor = [record];
    else vendorSelected = [record];
  },'Дубликаты и противоречия');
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
    if (kind === 'yes') element(modal,'msgbox;tlb;no',()=>modal.remove());
  };
  if (emptyComponent) {
    class DuplicatesView {}
    delete views.FViewDescList[cardId];
    sourceCard.remove();
    row.remove();
    const common = {isExpanded:()=>row.parentElement === tree,expand:()=>tree.appendChild(row)};
    views.Items.pnlVendors.getRootNode = ()=>({findChild:()=>({findChild:()=>common})});
    const add = element(port,base+';ViewerAddCard-1',()=>{
      assert.deepEqual(vendorSelected,[record]);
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
    if (compactViewport) [vendor,add,sourceCard].forEach(offscreen);
  }
  if (transientReady) {
    class DuplicatesView {}
    sourceCard.click = ()=>{
      views.FActiveViewGuid = cardId;
      pendingReady = views.FViewDescList[cardId].BaseView = Object.assign(new DuplicatesView(),{
        FView:dom(element(viewsRoot,base+';DuplicatesView')),FStatus:2,
        Items:{grdData:{getStore:()=>f.makeStore([{data:{Key:'trained'}}]),getColumns:()=>[{dataIndex:'Key'}]}},
      });
    };
  }
  if (withPaste) {
    const started = Date.now();
    f.globals.Date = class extends Date { static now() { return started + 80*waits; } };
    buffer = {WorkFlow:f.workflow,Nodes:[cardId,tableId].map(id=>({get_Guid:()=>id}))};
    const paste = views.Items.btnPaste = button('btnPaste');
    paste.showMenu = ()=>{
      const menu = element(body,base+';btnPasteMenu');
      menu.className = 'x-menu';
      const target = element(menu,base+';btnPasteMenu;'+component,()=>{
        menu.remove();
        views.FViewDescList[pasted[0]] = {...views.FViewDescList[cardId]};
        if (!partialPaste) pendingPaste = pasted.slice(1);
      });
      paste.menu = {items:{items:[dom(target)]}};
    };
  }
  if (withReport) {
    class ReportsForm {}
    class ReportsView {}
    const reportsNode = {activeNodeCls:'ReportsTreeNode',ParentNode:f.pkg};
    const groupNode = {activeNodeCls:'ReportsGroupTreeNode',ParentNode:reportsNode,FDisplayName:groupPath[0]};
    const reportTid = prefix+';ReportsForm';
    const root = element(body,reportTid);
    const card = element(root,reportTid+';ReportAnalyticCard');
    const entry = {FId:'report-1',FStatus:unopenedReport ? 2 : 4,FDisplayName:'Дубликаты',FView:dom(card),view_guid:cardId};
    reportEntry = entry;
    viewDescriptor = Object.getOwnPropertyDescriptor(entry,'FView');
    const report = Object.assign(new ReportsForm(),{FView:dom(root),FReportCards:{'report-1':entry}});
    reportModel = report;
    const other = {FId:'report-2',view_guid:tableId};
    if (['foreign-card','native-other'].includes(reload)) {
      const otherCard = element(root,reportTid+';ReportAnalyticCard-2');
      element(otherCard,reportTid+';ReportAnalyticCard-2;dspViewerDisplayName',()=>{},'Таблица');
      other.FView = dom(otherCard);
      report.FReportCards[other.FId] = other;
    }
    if (reload === 'native-sync') ReportsForm.prototype.UpdateVisualizerAsync = ()=>true;
    if (reload === 'native-status') report.DoReportStatusChanged = ()=>{};
    if (['native-async','native-rejection','native-other'].includes(reload)) {
      report.UpdateVisualizerAsync = ()=>{
        nativePromise = new Promise((resolve,reject)=>{
          settleNative = ()=>reload === 'native-rejection' ? reject(Error('Refresh failed')) : resolve();
        });
        nativePromise.catch(()=>{});
        return nativePromise;
      };
    }
    const showMenu = (id,action,visibility='enabled')=>{
      const menu = element(body,prefix+';mn');
      menu.className = 'x-menu';
      f.globals.Ext.menu = {Manager:{hideAll:()=>{
        if (unopenedReport && id === 'btnReloadViewData' && menu.parentElement) reportSteps.push('hide');
        menu.remove();
      }}};
      if (visibility === 'hidden') return;
      const item = element(menu,prefix+';mn;'+id,()=>{menu.remove(); action();},'',{disabled:visibility !== 'enabled'});
      if (visibility === 'loading') {
        entry.FStatus = 3;
        pendingReload = ()=>{
          entry.FStatus = 4;
          f.components.get(item.id).disabled = false;
        };
      }
    };
    const returnToGraph = surface=>{
      surface.remove();
      body.appendChild(graph);
      f.controller.Node.data.node = f.workflow;
      f.controller.FController = scenario;
    };
    const enterGroup = ()=>{
      groupCard.remove();
      root.appendChild(card);
      f.controller.Node.data.node = groupNode;
      report.FReportCards = {[entry.FId]:entry};
      if (reportsOpened > 1) {
        if (reportOnReturn === 'removed') {
          card.remove();
          report.FReportCards = {};
        }
        if (reportOnReturn === 'replaced')
          report.FReportCards = {'replacement':{...entry,FId:'replacement'}};
        if (reportOnReturn === 'inactive') node.data.Status = 2;
      }
    };
    const groupCard = groupPath.length && element(root,reportTid+';ReportGroupCard',enterGroup);
    if (groupCard) report.FGroupCards = {g:{FDisplayName:groupPath[0],FView:dom(groupCard)}};
    sourceName.click = ()=>showMenu('ShowInReportsItemId',()=>{
      reportsOpened++;
      viewsRoot.remove();
      body.appendChild(root);
      f.controller.Node.data.node = reportsNode;
      f.controller.FController = report;
      if (groupCard) {
        card.remove();
        root.appendChild(groupCard);
        report.FReportCards = {};
      }
    });
    card.click = ()=>{
      reportSteps.push('enter');
      root.remove();
      const reportView = element(body,prefix+';ReportsView');
      f.controller.Node.data.node = {activeNodeCls:'ReportViewTreeNode',
        ParentNode:f.controller.Node.data.node};
      f.controller.FController = Object.assign(new ReportsView(),{FView:dom(reportView)});
      element(reportView,viewsCrumb,()=>returnToGraph(reportView),'Сценарий',{_node:{data:{node:f.workflow}}});
      if (deactivateOnOpen) node.data.Status = Promise.resolve(2);
      if (!reportNeverReady) pendingReload = ()=>{
        entry.FStatus = 4;
        reportSteps.push('ready');
      };
    };
    element(card,reportTid+';ReportAnalyticCard;dspViewerDisplayName',()=>{
      reportSteps.push('menu');
      if (reloadMenu === 'enabled-with-missing-entry') delete report.FReportCards[entry.FId];
      showMenu('btnReloadViewData',()=>{
        reportSteps.push('reload');
        if (!skipReload && !reload && (!refreshOnce || !reloadConfirmed)) entry.FStatus = 3;
        if (deactivateOnConfirm) node.data.Status = 2;
        confirm('yes',nodeStatus === 4 ? 'Для обновления отчёта перевыполнить узел?' : 'Обновить отчёт?',()=>{
          reloadConfirmed = true;
          if (['synchronous','exception','native-rejection'].includes(reload)) entry.FStatus = 2;
          entry.FStatus = reload === 'card-not-ready' ? 2 : 4;
          if (reload === 'node-not-ready') node.data.Status = 2;
          const options = {
            ajax:{url:'/rpc',params:{id:entry.FId}},
            pending:{url:'/rpc',params:{id:entry.FId}},
            'ajax-command':{url:'/rpc',jsonData:{command:'ReloadViewData'}},
            'node-status':{url:'/rpc/NodeStatus',params:{node:node.FGuid}},
            'other-group-card':{url:'/rpc/ReloadViewData',jsonData:{id:'report-other-group'}},
            exception:{url:'/rpc',rawData:JSON.stringify({id:entry.FId})},
            heartbeat:{url:'/heartbeat'},
            'foreign-card':{url:'/rpc/ReloadViewData',params:{id:other.FId,node:node.FGuid}},
          }[reload];
          if (options) {
            const ajax = f.globals.Ext.Ajax;
            listeners.get('beforerequest')?.(ajax,options);
            if (reload !== 'pending') {
              listeners.get(reload === 'exception' ? 'requestexception' : 'requestcomplete')
                ?.(ajax,{status:reload === 'exception' ? 500 : 200},options);
            }
          }
          if (report.UpdateVisualizerAsync)
            nativeResult = report.UpdateVisualizerAsync(reload === 'native-other' ? other : entry);
          if (report.DoReportStatusChanged) report.DoReportStatusChanged(entry.FId);
          if (reload === 'resource')
            resources.push({name:f.globals.location.origin+'/heartbeat',startTime:101,initiatorType:'xmlhttprequest',responseStatus:200});
          if (reload === 'notification') f.addElement(body,'div',{className:'bg-notify-msg-color-error'});
        });
      },unopenedReport && entry.FStatus === 2 ? 'disabled' : reloadMenu.replace('-with-missing-entry',''));
    },'Дубликаты');
    element(root,viewsCrumb,()=>returnToGraph(root),'Сценарий',{_node:{data:{node:f.workflow}}});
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
  f.page.waitForTimeout = async ()=>{
    if (++waits > 150) throw Error('Fixture could not settle');
    settleNative?.();
    const next = pendingPaste.shift();
    if (next) views.FViewDescList[next] = {...views.FViewDescList[cardId]};
    if (pendingReady) pendingReady.FStatus = 4;
    if (pendingVendor) vendorSelected = pendingVendor;
    pendingReload?.();
    pendingReload = undefined;
  };
  return {
    component,table,cardId,views,f,pasted,waits:()=>waits,warmed:()=>warmed,buffer:()=>buffer,reloadConfirmed:()=>reloadConfirmed,reportsOpened:()=>reportsOpened,
    reportEntry:()=>reportEntry,reportSteps,viewDescriptor:()=>viewDescriptor,ajaxListeners:()=>listeners.size,
    reportModel:()=>reportModel,nativeResult:()=>nativeResult,nativePromise:()=>nativePromise,
    async run(action,patch,tool='dock_visualizer_ml_manage') {
      const op = findStudioOp(tool);
      const prepared = op.prepare({operation_id:'op-1',document_id:'doc-1',workflow_id:'wf-1',node_id:'node-1',
        action,...patch},f.workspaceContext);
      const start = Date.now() - 80*waits;
      const clock = withReport ? class extends Date {
        static now() { return start + 80*waits; }
      } : Date;
      if (withReport) f.globals.Date = clock;
      const task = {...prepared.browserTask,operationId:'op-1',deadline:clock.now()+(reportNeverReady ? 20000 : 8500)};
      const result = structuredClone(await runInNewContext(op.browserCode(task),{page:f.page,Date:clock}));
      op.validateReceipt(prepared,result);
      return result;
    },
  };
}
